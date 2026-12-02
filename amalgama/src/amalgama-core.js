// Amalgama engine core (plain JS, no Max). Used three ways:
//   - by the Node process for the ribbon forecast and the whole-file contention map,
//   - by the tests as the reference the GenExpr engine (src/amalgama.genexpr, tick block) must
//     match within 0.5 dB (golden parity, tests/parity.test.cjs),
//   - by the analysis code for the band layout.
// Keep this and the GenExpr tick block in lockstep: same order of operations, same constants.
'use strict';

const MAXB = 32;               // descriptor bands (analysis resolution)
const F_LO = 40, F_HI = 16000; // band range
const SCORE_CLAMP = 24;        // prominence clamp, dB
const UP_SPREAD = 0.6;         // upward masking slope relative to downward
const NEG = -1e9;

function erbNum(f) { return 21.4 * Math.log10(1 + 0.00437 * f); }
function erbHz(z) { return (Math.pow(10, z / 21.4) - 1) / 0.00437; }

// nb + 1 edges, ERB-spaced from F_LO to F_HI. The 16-band layout is every other 32-band edge.
function bandEdges(nb) {
    nb = nb || MAXB;
    const z0 = erbNum(F_LO), z1 = erbNum(F_HI), out = [];
    for (let i = 0; i <= nb; i++) out.push(erbHz(z0 + (z1 - z0) * i / nb));
    return out;
}
// Band centres (ERB midpoint), in Hz.
function bandCenters(nb) {
    nb = nb || MAXB;
    const z0 = erbNum(F_LO), z1 = erbNum(F_HI), out = [];
    for (let i = 0; i < nb; i++) out.push(erbHz(z0 + (z1 - z0) * (i + 0.5) / nb));
    return out;
}

// int8 <-> dB, 0.5 dB steps: dB = (q + 128) * 0.5 - 120, range -120 .. +7.5.
function quant(db) {
    let q = Math.round((db + 120) / 0.5) - 128;
    return q < -128 ? -128 : q > 127 ? 127 : q;
}
function dequant(q) { return (q + 128) * 0.5 - 120; }

function powSum2(a, b) { return 10 * Math.log10(Math.pow(10, a / 10) + Math.pow(10, b / 10)); }

const DEFAULTS = {
    mode: 0,          // 0 prominence, 1 absolute
    alloc: 0,         // 0 open, 1 closed
    spread: 1, hyst: 1, look: 1,
    depth: 0.6, maxCut: 24, maxBoost: 3, threshold: 0, beta: 0.5, floor: -70,
    sigma: 9, hystDb: 3, holdMs: 60, lookMs: 40, attack: 10, release: 300,
    nb: 32,
    live: 0, liveRole: 0, liveDepth: 0.5, liveMemory: 10,
    attraction: 0,    // -1..1: + pushes the decks apart in rate while they collide, - makes them seek collisions
    attRange: 1 / 12, // maximum separation, octaves (A at +sep/2, B at -sep/2)
    attTime: 2,       // seconds
    // instrument layer (depth is bipolar: - drives, each file shaped by the other's spectral envelope)
    focusA: 0, focusB: 0,     // -1..1: mask contrast exponent 4^focus on cuts, mask times x 8^focus
    revealA: 1, revealB: 1,   // 0..1: band window low -> high (odd / even staggered, mirrored A / B)
    srcA: 0, srcB: 0,         // 0 follow (playhead + slide offset), 1 scan (position), 2 array (gen~ only)
    slideA: 0.5, slideB: 0.5, // follow: cubic offset +-10 s; scan: position (the forecast uses scanA / scanB)
    scanA: 0.5, scanB: 0.5    // scan position actually in use (gen~ state 665 / 666: slide + clock / keys)
};
const DRIVE_FLOOR = 48;    // drive: dB below the other file's loudest band where the floor sits

// Follow offset in file seconds for a Slide value (0.5 = none, cubic, +-10 s).
function followOffset(slide) { const u = 2 * Math.max(0, Math.min(1, slide)) - 1; return u * u * u * 10; }
// Reveal amplitude of engine band b (side 0 = A: odd bands trail; side 1 = B: even bands trail).
function revealAmp(R, b, nb, side) {
    const ph = (side === 0 ? b % 2 : (b + 1) % 2) * 0.75;
    return Math.max(0, Math.min(1, (R * (nb + 1.5) - b - ph) / 1.5));
}
function revealDb(R, b, nb, side) { return Math.max(-120, 20 * Math.log10(Math.max(1e-12, revealAmp(R, b, nb, side)))); }
const EDGES32 = bandEdges(MAXB);
const OVERLAP_SOFT = 0.02; // soft sign on the overlap slope
const ATT_C_MS = 150, ATT_G_MS = 100, ATT_SEEK_LEAK = 0.2;

function newState() {
    return {
        owner: new Int8Array(MAXB).fill(-1),
        chal: new Int8Array(MAXB).fill(-1),
        hold: new Float64Array(MAXB),
        gsm: [new Float64Array(MAXB), new Float64Array(MAXB), new Float64Array(MAXB)], // smoothed gain dB
        ema: new Float64Array(MAXB),
        emaOn: new Uint8Array(MAXB),
        flipEma: 0,
        sep: 0, cEma: 0, gEma: 0 // attraction: separation (octaves), smoothed contention, smoothed overlap slope
    };
}
function cloneState(s) {
    return {
        owner: Int8Array.from(s.owner), chal: Int8Array.from(s.chal), hold: Float64Array.from(s.hold),
        gsm: s.gsm.map(g => Float64Array.from(g)), ema: Float64Array.from(s.ema), emaOn: Uint8Array.from(s.emaOn),
        flipEma: s.flipEma, sep: s.sep, cEma: s.cEma, gEma: s.gEma
    };
}

// Scratch for one tick; also the result handed back (display scores, targets, scalars).
function newScratch() {
    const f = () => [new Float64Array(MAXB), new Float64Array(MAXB), new Float64Array(MAXB)];
    return { act: [new Uint8Array(MAXB), new Uint8Array(MAXB), new Uint8Array(MAXB)], s: f(), sp: f(), sb: f(), t: f(),
        contention: 0, shareA: 0, flipRate: 0, liveShare: 0, flips: 0 };
}

// Merge 32-band dB values to the engine resolution (power sum of pairs for 16 bands).
function toEngineBands(src32, nb, out) {
    if (nb === MAXB) { for (let b = 0; b < MAXB; b++) out[b] = src32[b]; return out; }
    for (let j = 0; j < 16; j++) out[j] = powSum2(src32[2 * j], src32[2 * j + 1]);
    return out;
}
// Curves are stored at 32 points; 16 bands average the pairs.
function curveAt(curves, which, b, nb) {
    if (nb === MAXB) return curves[which * MAXB + b];
    return 0.5 * (curves[which * MAXB + 2 * b] + curves[which * MAXB + 2 * b + 1]);
}

// Varispeed transposes: at rate r, native frequency f sounds at r * f. Physical band b therefore holds
// the native energy in [edge_b / r, edge_b+1 / r]. Remap a 32-band native row (and its LTAS) by
// integrating a piecewise-constant power density over that range on the ERB scale: power-conserving,
// interpolates between bands, and empty (-120 dB) where the range falls outside 40 Hz - 16 kHz.
function warpRow(row, lt, r, outRow, outLt) {
    let b, k;
    if (Math.abs(r - 1) < 1e-9) { for (b = 0; b < MAXB; b++) { outRow[b] = row[b]; outLt[b] = lt[b]; } return; }
    const z0 = erbNum(F_LO), dz = (erbNum(F_HI) - z0) / MAXB;
    for (b = 0; b < MAXB; b++) {
        const ua = (erbNum(EDGES32[b] / r) - z0) / dz, ub = (erbNum(EDGES32[b + 1] / r) - z0) / dz;
        const k0 = Math.max(0, Math.floor(ua)), k1 = Math.min(MAXB - 1, Math.floor(ub));
        let p = 0, pl = 0;
        for (k = k0; k <= k1; k++) {
            const o = Math.min(ub, k + 1) - Math.max(ua, k);
            if (o > 0) { p += Math.pow(10, row[k] / 10) * o; pl += Math.pow(10, lt[k] / 10) * o; }
        }
        outRow[b] = p > 0 ? Math.max(-120, 10 * Math.log10(p)) : -120;
        outLt[b] = pl > 0 ? Math.max(-120, 10 * Math.log10(pl)) : -120;
    }
}
// Effective rates: the base rates detuned apart by the attraction separation.
function effectiveRates(st, base) { return [base[0] * Math.pow(2, st.sep * 0.5), base[1] * Math.pow(2, -st.sep * 0.5)]; }
// Native rows -> warped engine-band E and LTAS for the files. raw: { rows: [rowA, rowB], lts: [ltA, ltB] }
// (32-band native dB; a missing row stays as is). Returns the effective rates used.
const _w = [new Float64Array(MAXB), new Float64Array(MAXB)];
function prepare(st, P, raw, base, E, L) {
    const nb = P.nb === 16 ? 16 : 32, r = effectiveRates(st, base);
    for (let i = 0; i < 2; i++) {
        if (!raw.rows[i]) continue;
        warpRow(raw.rows[i], raw.lts[i], r[i], _w[0], _w[1]);
        toEngineBands(_w[0], nb, E[i]);
        toEngineBands(_w[1], nb, L[i]);
        // the engine hears the revealed spectrum
        const R = i === 0 ? P.revealA : P.revealB;
        if (R !== undefined) for (let b = 0; b < nb; b++) E[i][b] += revealDb(R, b, nb, i);
    }
    return r;
}
// Spectral overlap of A (shifted up by `sh` engine bands, linear interpolation) with B; 0..1.
function overlap(pA, pB, nb, sh, norm) {
    let o = 0;
    for (let b = 0; b < nb; b++) {
        if (pB[b] <= 0) continue;
        const u = b - sh;
        if (u < 0 || u > nb - 1) continue;
        const lo = Math.floor(u), f = u - lo, hi = Math.min(nb - 1, lo + 1);
        const a = pA[lo] + (pA[hi] - pA[lo]) * f;
        if (a > 0) o += Math.sqrt(a * pB[b]);
    }
    return o / norm;
}
// Attraction: contention -> separation -> rates -> spectral shift -> contention. Runs after tick().
//   + : move down the overlap slope as hard as the decks collide, relax toward 1x at 1/T. Equilibrium
//       |sep| = attraction * range * contention(sep): bounded by attraction x range, back at 1x as
//       contention falls, and stable because contention falls as the decks separate.
//   - : move up the overlap slope, harder the less they collide; a weak leak (0.2/T) toward 1x.
// The direction comes from the slope of A/B overlap against relative shift on the warped rows
// (contention alone is symmetric in the sign of the detune). sep is integrated, never stepped.
const _pa = new Float64Array(MAXB), _pb = new Float64Array(MAXB);
function attract(st, P, x, E, avail, dt) {
    const nb = P.nb === 16 ? 16 : 32;
    let sA = 0, sB = 0, g = 0;
    for (let b = 0; b < nb; b++) {
        _pa[b] = x.act[0][b] ? Math.pow(10, E[0][b] / 10) : 0;
        _pb[b] = x.act[1][b] ? Math.pow(10, E[1][b] / 10) : 0;
        sA += _pa[b]; sB += _pb[b];
    }
    if (sA > 0 && sB > 0) {
        const norm = Math.sqrt(sA * sB);
        g = overlap(_pa, _pb, nb, 0.5, norm) - overlap(_pa, _pb, nb, -0.5, norm);
    }
    st.gEma += (g - st.gEma) * (1 - Math.exp(-dt / ATT_G_MS));
    st.cEma += (x.contention - st.cEma) * (1 - Math.exp(-dt / ATT_C_MS));
    const a = P.attraction, R = Math.max(0, P.attRange), T = Math.max(0.05, P.attTime);
    let v = 0, k = 1;
    if (avail[0] && avail[1] && Math.abs(a) > 1e-6 && R > 0) {
        const sg = st.gEma / (Math.abs(st.gEma) + OVERLAP_SOFT);
        if (a > 0) { v = -sg * a * st.cEma; k = 1; }
        else { v = sg * -a * (1 - st.cEma); k = ATT_SEEK_LEAK; }
    }
    let sep = st.sep + dt * 0.001 * ((R / T) * v - st.sep * k / T);
    st.sep = Math.max(-R, Math.min(R, sep));
}

// One control tick.
//   st: engine state (mutated), P: settings, E: [EA, EB, EL] engine-band dB (Float64Array nb),
//   avail: [a, b, l] booleans (source participates at all), ltas: [LA, LB] engine-band dB,
//   curves: Float64Array(128) = cAB | cBA | cLf | cfL at 32 points, dt: tick length ms.
// Returns scratch x with x.t[i][b] (clamped target dB), st.gsm smoothed, scalar outputs.
function tick(st, P, E, avail, ltas, curves, dt, x) {
    x = x || newScratch();
    const nb = P.nb === 16 ? 16 : 32;
    const sc = 32 / nb;
    const liveOn = P.live > 0.5 && avail[2];
    const part = P.liveRole > 0.5;
    let b, i;

    // 1-2. activity and score
    const emaK = 1 - Math.exp(-dt / (Math.max(1, P.liveMemory) * 1000));
    for (i = 0; i < 3; i++) {
        const on = i < 2 ? !!avail[i] : liveOn;
        for (b = 0; b < nb; b++) {
            const e = E[i][b];
            const a = on && e >= P.floor ? 1 : 0;
            x.act[i][b] = a;
            let s;
            if (i < 2) s = P.mode < 0.5 ? Math.max(-SCORE_CLAMP, Math.min(SCORE_CLAMP, e - ltas[i][b])) : e;
            else {
                if (a && !st.emaOn[b]) { st.ema[b] = e; st.emaOn[b] = 1; }
                s = P.mode < 0.5 ? Math.max(-SCORE_CLAMP, Math.min(SCORE_CLAMP, e - st.ema[b])) : e;
                if (a) st.ema[b] += (e - st.ema[b]) * emaK;
            }
            x.s[i][b] = s;
        }
    }
    // 3. spread (max-convolution; upward slope 0.6 x downward). Searched outward from each band and
    // stopped once no farther band could beat the running maximum: same result as the full scan
    // the GenExpr does, a fraction of the work for the forecast and the map.
    const slUp = UP_SPREAD * P.sigma * sc, slDn = P.sigma * sc;
    for (i = 0; i < 3; i++) {
        let smax = NEG;
        for (b = 0; b < nb; b++) if (x.act[i][b] && x.s[i][b] > smax) smax = x.s[i][b];
        for (b = 0; b < nb; b++) {
            if (!x.act[i][b]) { x.sp[i][b] = NEG; continue; }
            let m = x.s[i][b];
            if (P.spread > 0.5) {
                for (let d = 1; d < nb; d++) {
                    const lo = b - d, hi = b + d;
                    if (lo < 0 && hi >= nb) break;
                    if (smax - slUp * d <= m && smax - slDn * d <= m) break;
                    if (lo >= 0 && x.act[i][lo]) { const v = x.s[i][lo] - slUp * d; if (v > m) m = v; }
                    if (hi < nb && x.act[i][hi]) { const v = x.s[i][hi] - slDn * d; if (v > m) m = v; }
                }
            }
            x.sp[i][b] = m;
        }
    }
    // 4. ownership with hysteresis
    const H = P.hyst > 0.5 ? P.hystDb : 0;
    const holdMs = P.hyst > 0.5 ? P.holdMs : 0;
    let flips = 0;
    for (b = 0; b < nb; b++) {
        let o = st.owner[b];
        if (o >= 0 && !x.act[o][b]) { o = -1; flips++; st.chal[b] = -1; st.hold[b] = 0; }
        let best = -1, bv = NEG;
        for (i = 0; i < 3; i++) {
            if (!x.act[i][b]) continue;
            const v = x.sp[i][b] + (o === i ? H * 0.5 : 0);
            if (v > bv) { bv = v; best = i; }
        }
        if (best < 0) { st.chal[b] = -1; st.hold[b] = 0; }
        else if (o < 0) { o = best; flips++; st.chal[b] = -1; st.hold[b] = 0; }
        else if (best === o) { st.chal[b] = -1; st.hold[b] = 0; }
        else {
            if (st.chal[b] !== best) { st.chal[b] = best; st.hold[b] = 0; }
            st.hold[b] += dt;
            if (st.hold[b] >= holdMs) { o = best; flips++; st.chal[b] = -1; st.hold[b] = 0; }
        }
        st.owner[b] = o;
        for (i = 0; i < 3; i++) x.sb[i][b] = x.act[i][b] ? x.sp[i][b] + (o === i ? H * 0.5 : 0) : NEG;
    }
    // 5. allocate. Depth is bipolar: + carves, - drives (each file follows the other's spectral envelope:
    // dB below its loudest active band, floored at -48; inactive bands sit at the floor; live still carves)
    const dep = Math.max(0, P.depth), dd = Math.max(0, -P.depth), ld = P.liveDepth, thr = P.threshold;
    const foA = P.focusA || 0, foB = P.focusB || 0, gmA = Math.pow(4, foA), gmB = Math.pow(4, foB);
    const mcut = Math.max(1e-6, P.maxCut);
    let mxA = NEG, mxB = NEG;
    for (b = 0; b < nb; b++) {
        if (x.act[0][b] && E[0][b] > mxA) mxA = E[0][b];
        if (x.act[1][b] && E[1][b] > mxB) mxB = E[1][b];
    }
    for (b = 0; b < nb; b++) {
        const cAB = curveAt(curves, 0, b, nb), cBA = curveAt(curves, 1, b, nb);
        const cLf = curveAt(curves, 2, b, nb), cfL = curveAt(curves, 3, b, nb);
        const aA = x.act[0][b], aB = x.act[1][b], aL = liveOn ? x.act[2][b] : 0;
        let tA = 0, tB = 0, tL = 0;
        if (dd > 0) {
            const xA = aA ? Math.max(0, x.sb[0][b] - thr) : 0;
            const xB = aB ? Math.max(0, x.sb[1][b] - thr) : 0;
            const xL = aL ? Math.max(0, x.sb[2][b] - thr) : 0;
            const rA = aA ? Math.max(-DRIVE_FLOOR, E[0][b] - mxA) : -DRIVE_FLOOR;
            const rB = aB ? Math.max(-DRIVE_FLOOR, E[1][b] - mxB) : -DRIVE_FLOOR;
            tA = (avail[1] ? dd * cBA * rB : 0) - ld * cLf * xL;
            tB = (avail[0] ? dd * cAB * rA : 0) - ld * cLf * xL;
            tL = -(ld * cfL * (xA + xB));
        } else if (P.alloc < 0.5) {
            const xA = aA ? Math.max(0, x.sb[0][b] - thr) : 0;
            const xB = aB ? Math.max(0, x.sb[1][b] - thr) : 0;
            const xL = aL ? Math.max(0, x.sb[2][b] - thr) : 0;
            tA = -(dep * cBA * xB + ld * cLf * xL);
            tB = -(dep * cAB * xA + ld * cLf * xL);
            tL = -(ld * cfL * (xA + xB));
        } else {
            const bb = P.beta * 0.5 * (cAB + cBA);
            const kap = cAB - cBA, kapL = cLf - cfL;
            const zA = bb * x.sb[0][b] + kap, zB = bb * x.sb[1][b] - kap, zL = bb * x.sb[2][b] + kapL;
            // two-way (files only)
            let gA2 = 0, gB2 = 0;
            if (aA && aB) {
                const m = Math.max(zA, zB), eA = Math.exp(zA - m), eB = Math.exp(zB - m), sum = eA + eB;
                gA2 = dep * 10 * Math.log10(Math.max(1e-12, 2 * eA / sum));
                gB2 = dep * 10 * Math.log10(Math.max(1e-12, 2 * eB / sum));
            }
            tA = gA2; tB = gB2;
            if (aL) {
                let n = 1, m = zL;
                if (aA) { n++; if (zA > m) m = zA; }
                if (aB) { n++; if (zB > m) m = zB; }
                if (n >= 2) {
                    const eA = aA ? Math.exp(zA - m) : 0, eB = aB ? Math.exp(zB - m) : 0, eL = Math.exp(zL - m);
                    const sum = eA + eB + eL;
                    const gA3 = aA ? dep * 10 * Math.log10(Math.max(1e-12, n * eA / sum)) : 0;
                    const gB3 = aB ? dep * 10 * Math.log10(Math.max(1e-12, n * eB / sum)) : 0;
                    const gL3 = dep * 10 * Math.log10(Math.max(1e-12, n * eL / sum));
                    tA = gA2 + (gA3 - gA2) * ld;
                    tB = gB2 + (gB3 - gB2) * ld;
                    tL = gL3 * ld;
                }
            }
        }
        if (!avail[0]) tA = 0;
        if (!avail[1]) tB = 0;
        if (!(liveOn && part)) tL = 0;
        // (Array sources replace tA / tB here in gen~; not modelled: forecast and map show ownership only)
        // Focus contrast on cuts: u = cut / maxCut -> u^(4^focus)
        if (tA < 0) tA = -mcut * Math.pow(Math.min(1, -tA / mcut), gmA);
        if (tB < 0) tB = -mcut * Math.pow(Math.min(1, -tB / mcut), gmB);
        // 6. clamp
        x.t[0][b] = Math.max(-P.maxCut, Math.min(P.maxBoost, tA));
        x.t[1][b] = Math.max(-P.maxCut, Math.min(P.maxBoost, tB));
        x.t[2][b] = Math.max(-P.maxCut, Math.min(P.maxBoost, tL));
    }
    // 6b. smooth in dB: attack while falling, release while rising; the files' times scale by 8^focus
    const kAtt = Math.exp(-dt / Math.max(0.1, P.attack)), kRel = Math.exp(-dt / Math.max(0.1, P.release));
    const kA = [Math.exp(-dt / Math.max(0.1, P.attack * Math.pow(8, foA))), Math.exp(-dt / Math.max(0.1, P.attack * Math.pow(8, foB))), kAtt];
    const kR = [Math.exp(-dt / Math.max(0.1, P.release * Math.pow(8, foA))), Math.exp(-dt / Math.max(0.1, P.release * Math.pow(8, foB))), kRel];
    for (i = 0; i < 3; i++) for (b = 0; b < nb; b++) {
        const g = st.gsm[i][b], t = x.t[i][b];
        st.gsm[i][b] = t + (g - t) * (t < g ? kA[i] : kR[i]);
    }
    // outputs
    let cn = 0, cd = 0, tot = 0, ownA = 0, ownL = 0;
    for (b = 0; b < nb; b++) {
        const pA = x.act[0][b] ? Math.pow(10, E[0][b] / 10) : 0;
        const pB = x.act[1][b] ? Math.pow(10, E[1][b] / 10) : 0;
        const pL = liveOn && x.act[2][b] ? Math.pow(10, E[2][b] / 10) : 0;
        if (x.act[0][b] && x.act[1][b]) {
            const w = pA + pB;
            cn += w * (1 - Math.min(1, Math.abs(x.sp[0][b] - x.sp[1][b]) / SCORE_CLAMP));
            cd += w;
        }
        const w = pA + pB + pL;
        tot += w;
        if (st.owner[b] === 0) ownA += w;
        if (st.owner[b] === 2) ownL += 1;
    }
    x.contention = cd > 0 ? cn / cd : 0;
    x.shareA = tot > 0 ? ownA / tot : 0;
    x.liveShare = liveOn ? ownL / nb : 0;
    const inst = flips / (dt * 0.001) / 32;
    st.flipEma += (inst - st.flipEma) * (1 - Math.exp(-dt / 500));
    x.flipRate = Math.min(1, st.flipEma);
    x.flips = flips;
    return x;
}

// Descriptor access shared by forecast / map / tests. A source descriptor is
// { bands: Int8Array(nframes*32) | Float32Array, nframes, hopMs, ltas: Float64Array(32), quantized: bool }.
// Frame k is centred at k * hop. Returns 32 dB values at time tSec (linear in dB between frames).
function readFrame(desc, tSec, loop, out32) {
    const nf = desc.nframes;
    let fi = tSec * 1000 / desc.hopMs;
    if (loop) { fi = fi % nf; if (fi < 0) fi += nf; }
    else if (fi < 0) fi = 0; else if (fi > nf - 1) fi = nf - 1;
    let lo = Math.floor(fi);
    const fr = fi - lo;
    let hi = lo + 1;
    if (hi >= nf) hi = loop ? 0 : nf - 1;
    if (lo >= nf) lo = nf - 1;
    const B = desc.bands, q = desc.quantized;
    for (let b = 0; b < MAXB; b++) {
        const a = q ? dequant(B[lo * MAXB + b]) : B[lo * MAXB + b];
        const c = q ? dequant(B[hi * MAXB + b]) : B[hi * MAXB + b];
        out32[b] = a + (c - a) * fr;
    }
    return out32;
}

// Descriptor read time (file seconds) for source i: Scan reads its position (no lookahead), Follow the heard
// position + lookahead + the Slide offset, Array the heard position + lookahead (mirrors the gen~ read).
function readTime(P, i, heard, lookS, r, dur) {
    const src = Math.round((i === 0 ? P.srcA : P.srcB) || 0);
    if (src === 1) { const sc = i === 0 ? P.scanA : P.scanB; return (sc === undefined ? 0.5 : sc) * dur; }
    const sl = i === 0 ? P.slideA : P.slideB;
    return heard + lookS * r + (src === 0 ? followOffset(sl === undefined ? 0.5 : sl) : 0);
}

// Pack one ribbon column: per band owner (0 none, 1 A, 2 B, 3 L) + 4 * contested + 8 * level (0..15).
function packColumn(st, x, E, P, nb, out) {
    const H = P.hyst > 0.5 ? Math.max(0.5, P.hystDb) : 1.5;
    for (let b = 0; b < nb; b++) {
        const o = st.owner[b] + 1;
        const both = x.act[0][b] && x.act[1][b];
        const contested = both && Math.abs(x.sp[0][b] - x.sp[1][b]) < H ? 1 : 0;
        let p = 0;
        for (let i = 0; i < 3; i++) if (x.act[i][b]) p += Math.pow(10, E[i][b] / 10);
        const db = p > 0 ? 10 * Math.log10(p) : -200;
        const lvl = Math.max(0, Math.min(15, Math.round((db - P.floor) / 60 * 15)));
        out[b] = o + 4 * contested + 8 * lvl;
    }
    return out;
}

// Run the engine forward from a copy of the live state.
//   src: [descA|null, descB|null]; pos: heard positions in seconds; rate: [rA, rB]; loop: [lA, lB];
//   running: [bool, bool]; horizon seconds; colMs per column. Live input is treated as absent.
function forecast(state, P, src, curves, pos, rate, loop, running, horizon, colMs, dt) {
    dt = dt || 5;
    const st = cloneState(state), nb = P.nb === 16 ? 16 : 32;
    const ticksPerCol = Math.max(1, Math.round(colMs / dt));
    const cols = Math.floor(horizon * 1000 / colMs);
    const out = new Int16Array(cols * nb);
    const x = newScratch();
    const E = [new Float64Array(nb), new Float64Array(nb), new Float64Array(nb).fill(-200)];
    const L = [new Float64Array(nb), new Float64Array(nb)];
    const P2 = Object.assign({}, P, { live: 0 });
    const rows = [new Float64Array(MAXB), new Float64Array(MAXB)], raw = { rows: [null, null], lts: [null, null] };
    const col = new Int16Array(nb);
    const lookS = P.look > 0.5 ? P.lookMs / 1000 : 0;
    const p = [pos[0], pos[1]];
    for (let c = 0; c < cols; c++) {
        for (let t = 0; t < ticksPerCol; t++) {
            const avail = [false, false, false];
            const r0 = effectiveRates(st, rate);
            for (let i = 0; i < 2; i++) {
                const d = src[i];
                raw.rows[i] = null;
                if (!d || !running[i]) continue;
                const dur = d.nframes * d.hopMs / 1000;
                if (!loop[i] && p[i] >= dur) continue;
                avail[i] = true;
                readFrame(d, readTime(P, i, p[i], lookS, r0[i], dur), loop[i], rows[i]);
                raw.rows[i] = rows[i]; raw.lts[i] = d.ltas;
            }
            prepare(st, P2, raw, rate, E, L);
            tick(st, P2, E, avail, L, curves, dt, x);
            attract(st, P2, x, E, avail, dt);
            const r1 = effectiveRates(st, rate);
            for (let i = 0; i < 2; i++) if (running[i]) p[i] += r1[i] * dt / 1000;
        }
        packColumn(st, x, E, P2, nb, col);
        out.set(col, c * nb);
    }
    return { cols, nb, data: out };
}

// Whole-file contention map over one length of A's timeline. B's position follows from the
// current pairing (posA, posB) and the rate ratio. Coarse steps (stepMs) keep it fast.
function contentionMap(P, src, curves, posNow, rate, loop, columns, stepMs) {
    const A = src[0], B = src[1];
    const nb = P.nb === 16 ? 16 : 32;
    const out = { columns, contention: new Float32Array(columns), shareA: new Float32Array(columns), shareB: new Float32Array(columns) };
    if (!A) return out;
    stepMs = stepMs || 100;
    const durA = A.nframes * A.hopMs / 1000, durB = B ? B.nframes * B.hopMs / 1000 : 0;
    const steps = Math.max(columns, Math.floor(durA * 1000 / stepMs));
    const st = newState(), x = newScratch();
    const E = [new Float64Array(nb), new Float64Array(nb), new Float64Array(nb).fill(-200)];
    const L = [new Float64Array(nb), new Float64Array(nb)];
    const rows = [new Float64Array(MAXB), new Float64Array(MAXB)], raw = { rows: [rows[0], null], lts: [A.ltas, B ? B.ltas : null] };
    const P2 = Object.assign({}, P, { live: 0 });
    const lookS = P.look > 0.5 ? P.lookMs / 1000 : 0;
    const sums = new Float64Array(columns * 4);
    // A's timeline is swept in equal steps; the wall-clock time of each step follows A's effective rate,
    // and B advances by that time at its own effective rate (attraction moves both).
    let tB = posNow[1] - posNow[0] * (rate[0] > 0 ? rate[1] / rate[0] : 1);
    const stepS = durA / steps;
    for (let s = 0; s < steps; s++) {
        const tA = stepS * s;
        const r0 = effectiveRates(st, rate);
        const dtEff = stepS / Math.max(1e-6, r0[0]) * 1000; // wall-clock ms for this step
        const avail = [true, false, false];
        readFrame(A, readTime(P, 0, tA, lookS, r0[0], durA), true, rows[0]);
        raw.rows[1] = null;
        if (B) {
            let tb = tB;
            if (loop[1]) { tb %= durB; if (tb < 0) tb += durB; avail[1] = true; }
            else avail[1] = tb >= 0 && tb < durB;
            if (avail[1]) { readFrame(B, readTime(P, 1, tb, lookS, r0[1], durB), loop[1], rows[1]); raw.rows[1] = rows[1]; }
        }
        prepare(st, P2, raw, rate, E, L);
        tick(st, P2, E, avail, L, curves, dtEff, x);
        attract(st, P2, x, E, avail, dtEff);
        tB += dtEff / 1000 * effectiveRates(st, rate)[1];
        const c = Math.min(columns - 1, Math.floor(s * columns / steps));
        let tot = 0, oa = 0, ob = 0;
        for (let b = 0; b < nb; b++) {
            let w = 0;
            for (let i = 0; i < 2; i++) if (x.act[i][b]) w += Math.pow(10, E[i][b] / 10);
            tot += w;
            if (st.owner[b] === 0) oa += w; else if (st.owner[b] === 1) ob += w;
        }
        sums[c * 4] += x.contention; sums[c * 4 + 1] += tot > 0 ? oa / tot : 0; sums[c * 4 + 2] += tot > 0 ? ob / tot : 0; sums[c * 4 + 3] += 1;
    }
    for (let c = 0; c < columns; c++) {
        const n = Math.max(1, sums[c * 4 + 3]);
        out.contention[c] = sums[c * 4] / n; out.shareA[c] = sums[c * 4 + 1] / n; out.shareB[c] = sums[c * 4 + 2] / n;
    }
    return out;
}

const Core = { MAXB, F_LO, F_HI, SCORE_CLAMP, UP_SPREAD, DEFAULTS, DRIVE_FLOOR, EDGES32, erbNum, erbHz, bandEdges, bandCenters, quant, dequant,
    followOffset, revealAmp, revealDb, readTime,
    powSum2, newState, cloneState, newScratch, toEngineBands, curveAt, warpRow, effectiveRates, prepare, overlap, attract, tick,
    readFrame, packColumn, forecast, contentionMap };
if (typeof module !== 'undefined' && module.exports) module.exports = Core;
