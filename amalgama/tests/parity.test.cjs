// Golden parity: the gen~ engine (src/amalgama.genexpr through the harness) and the JS core
// (src/amalgama-core.js, which drives the ribbon forecast and the contention map) are fed the same
// descriptor slices and settings; smoothed gains must agree within 0.5 dB and ownership must match.
// This gates every engine change (spec: Forecast parity).
const test = require('node:test');
const assert = require('node:assert');
const { SR, source, rig, S, Core } = require('./rig.cjs');

const drone = () => source('pdrone', 3, 2, (i, c) => S.drone(SR)(i) * (c ? 0.9 : 1));
const speech = () => source('pspeech', 3, 2, (() => { const f = S.speech(SR, 9); let last = -1, v = 0; return (i) => { if (i !== last) { v = f(i); last = i; } return v; }; })());

async function parity(P, curves, seconds, liveFn) {
    const A = await drone(), B = await speech();
    const r = rig({ A, B, P: Object.assign({ p_xover: 1 }, P), curves });
    const eng = r.h.data.eng;
    const nb = (P.p_nb || 32) > 24 ? 32 : 16;
    const cp = {
        mode: r.P.p_mode, alloc: r.P.p_alloc, spread: r.P.p_spread, hyst: r.P.p_hyst, look: r.P.p_look,
        depth: r.P.p_depth, maxCut: r.P.p_maxCut, maxBoost: r.P.p_maxBoost, threshold: r.P.p_threshold, beta: r.P.p_beta,
        floor: r.P.p_floor, sigma: r.P.p_sigma, hystDb: r.P.p_hystDb, holdMs: r.P.p_holdMs, lookMs: r.P.p_lookMs,
        attack: r.P.p_attack, release: r.P.p_release, nb, live: r.P.p_live, liveRole: r.P.p_liveRole,
        liveDepth: r.P.p_liveDepth, liveMemory: r.P.p_liveMemory,
        attraction: r.P.p_attraction, attRange: r.P.p_attRange, attTime: r.P.p_attTime,
        focusA: r.P.p_focusA, focusB: r.P.p_focusB, revealA: r.P.p_revealA, revealB: r.P.p_revealB,
        srcA: r.P.p_srcA, srcB: r.P.p_srcB, slideA: r.P.p_slideA, slideB: r.P.p_slideB
    };
    const cv = Float64Array.from(r.BUF.curves.a);
    const st = Core.newState(), x = Core.newScratch();
    const E = [new Float64Array(nb), new Float64Array(nb), new Float64Array(nb)];
    const L = [new Float64Array(nb), new Float64Array(nb)];
    const tmp = new Float64Array(32), tmpE = new Float64Array(nb), tmpL = new Float64Array(nb);
    const wr = new Float64Array(32), wl = new Float64Array(32), row = new Float64Array(32), lt = new Float64Array(32);
    const e32 = r.h.data.e32;
    let prevEff = [r.P.p_rateA, r.P.p_rateB], warpWorst = 0, sepWorst = 0, sepMax = 0;
    const tickLen = Math.round(SR * 0.005), dt = tickLen * 1000 / SR;
    let lastTick = 0, worst = 0, ownMismatch = 0, readWorst = 0, ticks = 0, contWorst = 0;
    const col = (b, c) => eng.a[b * 28 + c];
    r.run(Math.round(SR * (seconds || 1)), liveFn ? (i) => { const v = liveFn(i); return [v, v]; } : null, () => {
        const tn = r.state(392);
        if (tn === lastTick) return;
        lastTick = tn;
        ticks++;
        // the descriptor read: gen's native row vs the core's readFrame at the same time (A; B is the
        // same code), then the warp: gen's warped engine bands vs Core.warpRow at gen's effective rate
        const rEff = prevEff;
        if (r.state(394)) {
            cp.scanA = r.state(665);
            const heard = r.state(388) + (r.P.p_xover > 0.5 ? 1024 * rEff[0] / SR : 0);
            const t = Core.readTime(cp, 0, heard, cp.look ? cp.lookMs * 0.001 : 0, rEff[0], A.frames / SR);
            Core.readFrame(A.core, t, true, tmp);
            for (let b = 0; b < 32; b++) { row[b] = e32.a[b * 6]; lt[b] = e32.a[b * 6 + 2]; readWorst = Math.max(readWorst, Math.abs(tmp[b] - row[b])); }
            Core.warpRow(row, lt, rEff[0], wr, wl);
            Core.toEngineBands(wr, nb, tmpE); Core.toEngineBands(wl, nb, tmpL);
            for (let b = 0; b < nb; b++) warpWorst = Math.max(warpWorst, Math.abs(tmpE[b] + Core.revealDb(cp.revealA, b, nb, 0) - col(b, 0)), Math.abs(tmpL[b] - col(b, 20)));
        }
        prevEff = [r.state(657), r.state(658)];
        // the engine: same inputs into the core
        for (let b = 0; b < nb; b++) { E[0][b] = col(b, 0); E[1][b] = col(b, 1); E[2][b] = col(b, 2); L[0][b] = col(b, 20); L[1][b] = col(b, 21); }
        const av = [!!r.state(394), !!r.state(395), !!r.state(396)];
        Core.tick(st, cp, E, av, L, cv, dt, x);
        Core.attract(st, cp, x, E, av, dt);
        sepWorst = Math.max(sepWorst, Math.abs(st.sep - r.state(656)));
        sepMax = Math.max(sepMax, Math.abs(st.sep));
        for (let b = 0; b < nb; b++) {
            for (let s = 0; s < 3; s++) worst = Math.max(worst, Math.abs(st.gsm[s][b] - col(b, 15 + s)));
            if (st.owner[b] !== col(b, 12)) ownMismatch++;
        }
        contWorst = Math.max(contWorst, Math.abs(x.contention - r.state(384)), Math.abs(x.shareA - r.state(385)), Math.abs(x.flipRate - r.state(386)), Math.abs(x.liveShare - r.state(387)));
    });
    return { worst, ownMismatch, readWorst, ticks, contWorst, warpWorst, sepWorst, sepMax };
}

const grid = [];
for (const mode of [0, 1]) for (const alloc of [0, 1]) for (const spread of [0, 1]) for (const hyst of [0, 1])
    grid.push({ p_mode: mode, p_alloc: alloc, p_spread: spread, p_hyst: hyst, p_depth: 1, p_threshold: mode ? -40 : 0 });

for (const nb of [32, 16]) {
    test(`parity, ${nb} bands: mode x alloc x spread x hyst within 0.5 dB, identical ownership`, async () => {
        for (const g of grid) {
            const r = await parity(Object.assign({ p_nb: nb }, g), undefined, 0.6);
            const tag = JSON.stringify(g);
            assert.ok(r.ticks > 100, tag);
            assert.ok(r.worst < 0.5, tag + ' gain diff ' + r.worst);
            assert.strictEqual(r.ownMismatch, 0, tag + ' ownership');
            assert.ok(r.readWorst < 1e-6, tag + ' descriptor read ' + r.readWorst);
            assert.ok(r.contWorst < 1e-9, tag + ' outputs ' + r.contWorst);
            assert.ok(r.warpWorst < 1e-6 && r.sepWorst < 1e-9, tag + ' warp / sep ' + r.warpWorst + ' ' + r.sepWorst);
        }
    });
}

test('parity: asymmetric curves, negative curves (boost / inverted closed mode), odd settings', async () => {
    const curves = (i) => i < 32 ? 1 : i < 64 ? (i - 48) / 16 : i < 96 ? 0.5 : -0.5;
    for (const g of [
        { p_alloc: 0, p_depth: 0.8, p_maxBoost: 6, p_threshold: -6 },
        { p_alloc: 1, p_beta: 2, p_depth: 1 },
        { p_alloc: 1, p_beta: 0.05, p_depth: 0.3, p_hystDb: 12, p_holdMs: 500 },
        { p_alloc: 0, p_look: 0, p_attack: 1, p_release: 20, p_sigma: 3, p_floor: -40 },
        { p_alloc: 1, p_mode: 1, p_nb: 16, p_threshold: -40 }
    ]) {
        const r = await parity(g, curves, 0.6);
        assert.ok(r.worst < 0.5 && r.ownMismatch === 0, JSON.stringify(g) + ' ' + JSON.stringify(r));
    }
});

test('parity with live input (Participant and Masker, prominence EMA)', async () => {
    const live = S.speech(SR, 33);
    const buf = new Float64Array(SR); for (let i = 0; i < SR; i++) buf[i] = live(i);
    for (const g of [
        { p_live: 1, p_liveRole: 1, p_alloc: 0, p_liveMemory: 1 },
        { p_live: 1, p_liveRole: 1, p_alloc: 1 },
        { p_live: 1, p_liveRole: 0, p_alloc: 1, p_mode: 1, p_threshold: -40 },
        { p_live: 1, p_liveRole: 0, p_alloc: 0, p_nb: 16 }
    ]) {
        const r = await parity(Object.assign({ p_depth: 1 }, g), undefined, 0.8, (i) => buf[i]);
        assert.ok(r.worst < 0.5 && r.ownMismatch === 0 && r.contWorst < 1e-9, JSON.stringify(g) + ' ' + JSON.stringify(r));
    }
});

test('parity: varispeed (descriptor warp) and attraction, both signs, both crossovers', async () => {
    for (const g of [
        { p_rateA: 2, p_rateB: 1 },
        { p_rateA: 0.5, p_rateB: 1.5, p_nb: 16 },
        { p_rateA: 1.3, p_rateB: 0.8, p_xover: 0 },
        { p_attraction: 1, p_attRange: 0.25, p_attTime: 0.3 },
        { p_attraction: -1, p_attRange: 0.25, p_attTime: 0.3, p_rateB: 1.12 },
        { p_attraction: 0.6, p_attRange: 0.5, p_attTime: 0.2, p_alloc: 1, p_nb: 16, p_rateA: 0.7 }
    ]) {
        const r = await parity(Object.assign({ p_depth: 1 }, g), undefined, 1);
        const tag = JSON.stringify(g) + ' ' + JSON.stringify(r);
        assert.ok(r.worst < 0.5 && r.ownMismatch === 0 && r.contWorst < 1e-9, tag);
        assert.ok(r.readWorst < 1e-6 && r.warpWorst < 1e-6 && r.sepWorst < 1e-9, tag);
        if (g.p_attraction) assert.ok(r.sepMax > 0.005, 'attraction moved the decks ' + tag);
    }
});

test('parity: instrument layer - drive (negative depth), focus, reveal, follow offset, scan, link', async () => {
    const curves = (i) => i < 32 ? 1 : i < 64 ? 0.6 : i < 96 ? 0.5 : -0.5;
    for (const g of [
        { p_depth: -1 },
        { p_depth: -0.6, p_alloc: 1, p_focusA: -1, p_focusB: 0.7 },
        { p_depth: 1, p_focusA: -0.8, p_focusB: 1, p_maxCut: 36 },
        { p_depth: 1, p_revealA: 0.45, p_revealB: 0.8 },
        { p_depth: -1, p_revealA: 0.3, p_nb: 16, p_focusB: -0.5 },
        { p_depth: 1, p_slideA: 0.9, p_slideB: 0.2 },
        { p_depth: 1, p_srcA: 1, p_slideA: 0.37, p_srcB: 1, p_slideB: 0.8, p_alloc: 1 },
        { p_depth: 0.8, p_link: 1, p_rateA: 1.25, p_rateB: 1.5 },
        { p_depth: -0.8, p_attraction: 0.8, p_attRange: 0.25, p_attTime: 0.3, p_revealB: 0.6 }
    ]) {
        const r = await parity(g, curves, 0.8);
        const tag = JSON.stringify(g) + ' ' + JSON.stringify(r);
        assert.ok(r.ticks > 100, tag);
        assert.ok(r.worst < 0.5 && r.ownMismatch === 0 && r.contWorst < 1e-9, tag);
        assert.ok(r.readWorst < 1e-6 && r.warpWorst < 1e-6 && r.sepWorst < 1e-9, tag);
    }
});
