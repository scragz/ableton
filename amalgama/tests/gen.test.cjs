// gen~ engine through the offline harness: null tests (LR + FFT), switches, zipper bound, output bound,
// Disk-mode inputs, transport, audition, live routing.
const test = require('node:test');
const assert = require('node:assert');
const { SR, source, rig, rms, db, S, Core } = require('./rig.cjs');

const NF = 2048;
const drone = () => source('drone', 6, 2, (i, c) => S.drone(SR)(i) * (c ? 0.9 : 1));
const speech = () => source('speech', 6, 2, (() => { const f = S.speech(SR, 5); let last = -1, v = 0; return (i, c) => { if (i !== last) { v = f(i); last = i; } return v * (c ? 0.8 : 1); }; })());
const noiseSrc = () => source('noise', 4, 2, (() => { const n = S.noise(21, 0.25); let last = -1, v = [0, 0]; return (i, c) => { if (i !== last) { v = [n(), n()]; last = i; } return v[c]; }; })());

// The exact envelope the device applies on start (declick), for references
function envAt(n) { let e = 0; const out = new Float64Array(n); for (let i = 0; i < n; i++) { e = e + (1 - e) * 0.005; out[i] = e; } return out; }

// Allpass cascade at every engine edge (what LP^2 + HP^2 sums to, edge by edge)
function allpassRef(x, nb) {
    const z0 = Core.erbNum(40), z1 = Core.erbNum(16000);
    let y = Float64Array.from(x);
    for (let e = 1; e < nb; e++) {
        const fe = Core.erbHz(z0 + (z1 - z0) * e / nb), w0 = 2 * Math.PI * Math.min(fe, SR * 0.45) / SR, cw = Math.cos(w0);
        const al = Math.sin(w0) / (2 * Math.SQRT1_2), a0 = 1 + al;
        const b0 = (1 - al) / a0, b1 = -2 * cw / a0, b2 = 1, a1 = -2 * cw / a0, a2 = (1 - al) / a0;
        let z1s = 0, z2s = 0;
        const o = new Float64Array(y.length);
        for (let i = 0; i < y.length; i++) { const v = y[i], r = b0 * v + z1s; z1s = b1 * v - a1 * r + z2s; z2s = b2 * v - a2 * r; o[i] = r; }
        y = o;
    }
    return y;
}

for (const nb of [32, 16]) {
    test(`LR, ${nb} bands: depth 0 nulls against the allpass-compensated plain sum below -90 dB`, async () => {
        const A = await noiseSrc(), B = await drone();
        // -6 dB on both files keeps the sum under the soft clipper's knee (0.75)
        const r = rig({ A, B, P: { p_depth: 0, p_nb: nb, p_xover: 0, p_gainA: -6, p_gainB: -6 } });
        const n = SR, g = Math.pow(10, -6 / 20);
        const o = r.run(n);
        const env = envAt(n);
        const sumL = new Float64Array(n), sumR = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            const ia = (i + 1) % A.frames, ib = (i + 1) % B.frames;
            sumL[i] = g * env[i] * (A.audio.a[ia * 2] + B.audio.a[ib * 2]);
            sumR[i] = g * env[i] * (A.audio.a[ia * 2 + 1] + B.audio.a[ib * 2 + 1]);
        }
        const refL = allpassRef(sumL, nb), refR = allpassRef(sumR, nb);
        const resL = o.L.map((v, i) => v - refL[i]), resR = o.R.map((v, i) => v - refR[i]);
        const rel = db(rms(resL, 2000) / rms(refL, 2000)), relR = db(rms(resR, 2000) / rms(refR, 2000));
        assert.ok(rel < -90 && relR < -90, `residual L ${rel.toFixed(1)} dB, R ${relR.toFixed(1)} dB`);
        // and the bank really is magnitude flat: level matches the plain sum within 0.05 dB
        assert.ok(Math.abs(db(rms(o.L, 2000) / rms(sumL, 2000))) < 0.05);
    });
}

test('FFT: depth 0 nulls against the plain sum, latency-aligned (RAM sources read ahead by 2048)', async () => {
    const A = await noiseSrc(), B = await drone();
    const r = rig({ A, B, P: { p_depth: 0, p_xover: 1, p_gainA: -6, p_gainB: -6 } });
    const n = SR, g = Math.pow(10, -6 / 20);
    const o = r.run(n);
    // The STFT input at sample t is the source at playhead + 2048 (with the envelope of time t);
    // it comes out 2048 samples later, i.e. on the playhead, carrying the envelope of t - 2048.
    const env = envAt(n);
    let num = 0, den = 0;
    for (let i = NF + 2048; i < n; i++) {
        const e = env[i - NF];
        const ia = (i - NF + 1 + NF) % A.frames, ib = (i - NF + 1 + NF) % B.frames;
        const ref = g * e * (A.audio.a[ia * 2] + B.audio.a[ib * 2]);
        num += (o.L[i] - ref) ** 2; den += ref * ref;
    }
    const rel = 10 * Math.log10(num / den);
    assert.ok(rel < -90, 'FFT residual ' + rel.toFixed(1) + ' dB');
});

test('FFT: live input in Participant role comes out 2048 samples late; Masker passes it dry at Live Dry', async () => {
    const live = S.noise(5, 0.2);
    const inp = new Float64Array(SR); for (let i = 0; i < SR; i++) inp[i] = live();
    const r = rig({ P: { p_depth: 0, p_xover: 1, p_live: 1, p_liveRole: 1 } });
    const o = r.run(SR, i => [inp[i], inp[i]]);
    const env = envAt(SR);
    let num = 0, den = 0;
    for (let i = NF + 3000; i < SR; i++) { const ref = env[i] * inp[i - NF]; num += (o.L[i] - ref) ** 2; den += ref * ref; }
    assert.ok(10 * Math.log10(num / den) < -90);
    const m = rig({ P: { p_xover: 1, p_live: 1, p_liveRole: 0, p_liveDry: -6 } });
    const om = m.run(4000, i => [inp[i], inp[i]]);
    const g = Math.pow(10, -6 / 20);
    for (let i = 3000; i < 4000; i++) assert.ok(Math.abs(om.L[i] - envAt(4000)[i] * inp[i] * g) < 1e-9);
});

test('live input is muted when Live is off', async () => {
    const r = rig({ P: { p_live: 0 } });
    const o = r.run(3000, () => [0.5, 0.5]);
    assert.ok(o.L.every(v => v === 0));
});

// Run a drone (A) + speech (B) pair with given params; return output L
async function pair(P, seconds, curves) {
    const A = await drone(), B = await speech();
    const r = rig({ A, B, P: Object.assign({ p_xover: 0 }, P), curves });
    return r.run(Math.round((seconds || 2) * SR));
}
function diffDb(a, b, from) { const d = a.L.map((v, i) => v - b.L[i]); return db(rms(d, from) / rms(a.L, from)); }

test('every switch is audible on a reference pair (drone + speech)', async () => {
    // defaults (32 bands, sigma 9 dB/band, H 3 dB / 60 ms, look 40 ms) at full depth
    const base = { p_depth: 1, p_maxCut: 24 };
    const ref = await pair(base, 2);
    const from = 4410;
    const cases = {
        mode: { p_mode: 1, p_threshold: -40 },
        alloc: { p_alloc: 1 },
        spread: { p_spread: 0 },
        hyst: { p_hyst: 0 },
        look: { p_look: 0 },
        nb: { p_nb: 16 }
    };
    for (const [k, v] of Object.entries(cases)) {
        const o = await pair(Object.assign({}, base, v), 2);
        const d = diffDb(ref, o, from);
        assert.ok(d > -40, `${k}: change only ${d.toFixed(1)} dB`);
    }
    // mirror off = independent curves: B no longer ducks A
    const asym = await pair(base, 2, i => (i >= 32 && i < 64 ? 0 : 1));
    assert.ok(diffDb(ref, asym, from) > -40, 'mirror');
    // depth 0 vs depth 1 is the biggest change of all
    const d0 = await pair(Object.assign({}, base, { p_depth: 0 }), 2);
    assert.ok(diffDb(ref, d0, from) > -20, 'depth');
});

test('no zipper at attack = 1 ms: band gains move at most one tick-step per sample', async () => {
    const A = await drone(), B = await speech();
    const r = rig({ A, B, P: { p_attack: 1, p_release: 20, p_depth: 1, p_nb: 32 } });
    const gl = r.h.data.gl;
    const prev = new Float64Array(32 * 3);
    let worst = 0, worstTick = 0;
    const tickLen = Math.round(SR * 0.005);
    r.run(SR, null, (i) => {
        for (let b = 0; b < 32; b++) for (let s = 0; s < 2; s++) {
            const g = gl.a[b * 9 + 3 * s + 2];
            if (i > 0) {
                const d = Math.abs(g - prev[b * 3 + s]);
                worst = Math.max(worst, d);
                const tickJump = Math.abs(gl.a[b * 9 + 3 * s + 1] - gl.a[b * 9 + 3 * s]);
                worstTick = Math.max(worstTick, tickJump);
            }
            prev[b * 3 + s] = g;
        }
    });
    assert.ok(worst <= worstTick / tickLen * 1.0001 + 1e-12, `per-sample step ${worst} vs tick jump ${worstTick}`);
    assert.ok(worst < 0.01, 'largest per-sample gain step ' + worst);
});

test('output never exceeds -0.3 dBFS, even with hot sources, boosts and both gains at +6 dB', async () => {
    const hot = await source('hot', 1, 2, (i, c) => 0.99 * Math.sign(Math.sin(2 * Math.PI * (c ? 97 : 101) * i / SR)));
    const r = rig({ A: hot, B: hot, P: { p_gainA: 6, p_gainB: 6, p_alloc: 1, p_maxBoost: 6, p_depth: 1 } });
    const o = r.run(SR / 2);
    const ceil = Math.pow(10, -0.3 / 20);
    const pk = Math.max(...o.L.map(Math.abs), ...o.R.map(Math.abs));
    assert.ok(pk <= ceil + 1e-12, 'peak ' + pk);
    assert.ok(o.L.every(Number.isFinite));
});

test('masking: speech bursts (prominent) duck the stationary drone; absolute mode lets the louder drone duck speech', async () => {
    const A = await drone(), B = await speech();
    const r = rig({ A, B, P: { p_depth: 1, p_nb: 32 } });
    let maxCont = 0, minShare = 1, maxShare = 0;
    r.run(SR * 2, null, (i, o) => { maxCont = Math.max(maxCont, o[2]); minShare = Math.min(minShare, o[3]); maxShare = Math.max(maxShare, o[3]); for (let k = 2; k < 6; k++) assert.ok(o[k] >= 0 && o[k] <= 1); });
    assert.ok(maxCont > 0.1, 'contention ' + maxCont);
    assert.ok(maxShare > minShare, 'shareA moves');
    // prominence: a stationary drone sits at its own LTAS (score ~0), speech syllables rise above theirs
    let cutA = 0;
    for (let b = 0; b < 32; b++) cutA = Math.min(cutA, r.state(96 + b));
    assert.ok(cutA < -3, 'A gain under speech ' + cutA);
    // absolute: scores are band dBFS against threshold (-12..+24 per the spec), so only a hot source
    // ducks in Open + Absolute; a -1 dBFS drone does (see README: spec issues)
    const hotDrone = await source('hotdrone', 3, 2, (i) => 0.9 * Math.sin(2 * Math.PI * 55 * i / SR) + 0.5 * Math.sin(2 * Math.PI * 110 * i / SR));
    const ab = rig({ A: hotDrone, B, P: { p_depth: 1, p_nb: 32, p_mode: 1, p_threshold: -12 } });
    let cutB = 0;
    ab.run(SR, null, () => { for (let b = 0; b < 10; b++) cutB = Math.min(cutB, ab.state(128 + b)); });
    assert.ok(cutB < -3, 'B low-band gain in absolute mode ' + cutB);
    assert.ok(r.state(392) > 0, 'ticks counted'); assert.strictEqual(r.state(393), 32);
});

test('Disk mode: audio comes from the sfplay~ inputs and descriptors follow the reported position', async () => {
    const A = await drone();
    const r = rig({ A, P: { p_streamA: 1, p_framesA: A.frames, p_depth: 0 } });
    r.BUF.audioA = null;
    r.h.setBuffer('audioA', null);
    const o = r.run(SR / 2, i => [0, 0, 0.25, -0.25, (i / SR) * 1000, 0, 0, 0, 0, 0]);
    // LR at depth 0: a magnitude-flat allpass of the constant inputs -> settles to +/-0.25
    assert.ok(Math.abs(o.L[SR / 2 - 1] - 0.25) < 1e-3 && Math.abs(o.R[SR / 2 - 1] + 0.25) < 1e-3);
    assert.ok(Math.abs(r.state(388) - (SR / 2 - 1) / SR) < 0.01, 'heard position from sfplay~ ' + r.state(388));
    assert.strictEqual(r.state(394), 1, 'masking active for the disk source');
});

test('transport: non-loop stops at the end; seek moves the playheads; stopped sources do not compete', async () => {
    const A = await drone();
    const r = rig({ A, P: { p_loopA: 0, p_depth: 0 } });
    r.P.p_seekA = A.frames - 1000; r.P.p_seeknA = 1;
    r.run(3000);
    assert.strictEqual(r.state(390), 0, 'stopped at end');
    assert.strictEqual(r.state(394), 0, 'a stopped source does not compete');
    r.P.p_seekA = 1000; r.P.p_seeknA = 2;
    r.run(1000);
    assert.strictEqual(r.state(390), 1);
    assert.ok(Math.abs(r.state(388) - (1000 + 1000) / SR) < 0.006);
    r.P.p_runA = 0;
    const o = r.run(3000);
    assert.ok(Math.abs(o.L[2999]) < 1e-3, 'declicked to silence when stopped');
});

test('audition: only the chosen band passes', async () => {
    const A = await noiseSrc();
    const r = rig({ A, P: { p_depth: 0, p_nb: 16, p_audition: 3 } });
    const o = r.run(SR / 2);
    const full = rig({ A, P: { p_depth: 0, p_nb: 16 } }).run(SR / 2);
    const ratio = db(rms(o.L, 4000) / rms(full.L, 4000));
    assert.ok(ratio < -6 && ratio > -40, 'one band of 16 ' + ratio.toFixed(1) + ' dB');
});

test('live Participant in LR: ducked by the files; Masker: never processed, only ducks', async () => {
    const A = await drone();
    const live = S.drone(SR);
    const inp = new Float64Array(SR); for (let i = 0; i < SR; i++) inp[i] = 0.8 * live(i + 12345);
    const p = rig({ A, P: { p_live: 1, p_liveRole: 1, p_liveDepth: 1, p_depth: 1, p_nb: 16, p_mode: 1, p_threshold: -60 } });
    p.run(SR, i => [inp[i], inp[i]]);
    let gl = 0; for (let b = 0; b < 16; b++) gl = Math.min(gl, p.state(160 + b));
    assert.ok(gl < -1, 'live gain cut in Participant ' + gl);
    const m = rig({ A, P: { p_live: 1, p_liveRole: 0, p_liveDepth: 1, p_depth: 1, p_nb: 16, p_mode: 1, p_threshold: -60 } });
    m.run(SR, i => [inp[i], inp[i]]);
    let glm = 0, gam = 0; for (let b = 0; b < 16; b++) { glm = Math.min(glm, m.state(160 + b)); gam = Math.min(gam, m.state(96 + b)); }
    assert.strictEqual(glm, 0, 'Masker: live never cut');
    assert.ok(gam < -1, 'Masker: live ducks the file ' + gam);
    assert.ok(m.state(387) > 0, 'liveShare > 0');
});

// ---- varispeed warp and attraction
const N = require('../src/amalgama-node.js');
const fs = require('fs'), os = require('os'), pathm = require('path');

// A broad resonance (600 Hz, 400 Hz wide) over a noise floor: a dense spectrum. Sparse partials (a
// harmonic drone) smear across the bands their range straddles, because the descriptors only know a
// band's energy, not where in the band a partial sits (README: warp limits).
const broad = () => source('broad', 6, 1, (() => { const n = S.noise(3, 1); let y1 = 0, y2 = 0; const R = Math.exp(-Math.PI * 400 / SR), c = 2 * R * Math.cos(2 * Math.PI * 600 / SR); return () => { const x = n(); const y = (1 - R) * x + c * y1 - R * R * y2; y2 = y1; y1 = y; return 0.6 * y + 0.01 * x; }; })());

for (const rate of [2, 0.7]) {
    test(`varispeed ${rate}x: the warped descriptors match an analysis of what was actually played`, async () => {
        const A = await broad();
        const r = rig({ A, P: { p_depth: 0, p_xover: 1, p_rateA: rate, p_look: 0 } });
        const n = Math.round(SR * 2.5);
        const sumE = new Float64Array(32); let k = 0, last = 0;
        const o = r.run(n, null, (i) => {
            const tn = r.state(392);
            if (tn !== last && i > SR) { last = tn; k++; for (let b = 0; b < 32; b++) sumE[b] += Math.pow(10, r.state(224 + b) / 10); }
        });
        const dir = fs.mkdtempSync(pathm.join(os.tmpdir(), 'amalgama-warp-'));
        const f = pathm.join(dir, 'out.wav');
        S.writeWavF32(f, n, 1, SR, (i) => 0.5 * (o.L[i] + o.R[i]));
        const an = await N.analyzeFile(f, N.readAudioInfo(f));
        fs.rmSync(dir, { recursive: true, force: true });
        // what the device played, from 1.1 s on (after the 2048 latency and the declick)
        const f0 = Math.ceil(1.1 * 1000 / an.hopMs), f1 = an.nframes - 3, meas = new Float64Array(32);
        for (let fr = f0; fr < f1; fr++) for (let b = 0; b < 32; b++) meas[b] += Math.pow(10, Core.dequant(an.bands[fr * 32 + b]) / 10) / (f1 - f0);
        const nat = new Float64Array(32);
        for (let fr = 50; fr < A.nframes - 50; fr++) for (let b = 0; b < 32; b++) nat[b] += Math.pow(10, A.desc.a[32 + fr * 32 + b] / 10) / (A.nframes - 100);
        const dW = [], dN = [];
        for (let b = 1; b < 32; b++) { // band 0 at 2x maps below 40 Hz, where there are no descriptors
            const m = 10 * Math.log10(meas[b] + 1e-14);
            if (m < -50) continue;
            dW.push(Math.abs(10 * Math.log10(sumE[b] / k + 1e-14) - m));
            dN.push(Math.abs(10 * Math.log10(nat[b] + 1e-14) - m));
        }
        const med = a => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
        assert.ok(dW.length > 15, 'bands compared ' + dW.length);
        assert.ok(med(dW) < 1, 'warped vs played, median |diff| ' + med(dW).toFixed(2) + ' dB');
        assert.ok(med(dN) > 3 * med(dW), 'unwarped (the old behaviour) is clearly worse: ' + med(dN).toFixed(2) + ' dB');
    });
}

// One resonant peak (800 Hz, 150 Hz wide) over a low noise floor: a single overlap maximum, so the
// direction of attraction is unambiguous (a harmonic drone has several: B's 5th on A's 6th is also a collision).
function peakFn(f0, bw, seed) {
    const n = S.noise(seed, 1); let y1 = 0, y2 = 0;
    const R = Math.exp(-Math.PI * bw / SR), c = 2 * R * Math.cos(2 * Math.PI * f0 / SR);
    return () => { const x = n(); const y = (1 - R) * x + c * y1 - R * R * y2; y2 = y1; y1 = y; return 0.6 * y + 0.003 * x; };
}
const peak = () => source('peak', 6, 1, (() => { const g = peakFn(800, 150, 3); return () => g(); })());

// Mean contention (second half) and final separation; A and B are the same file (Absolute mode, where
// contention sees a spectral shift)
async function attractRun(P, seconds, src) {
    const A = await (src || peak)();
    const r = rig({ A, B: A, P: Object.assign({ p_depth: 1, p_mode: 1, p_threshold: -40, p_xover: 1 }, P) });
    const n = Math.round(SR * seconds);
    let cs = 0, cn = 0, last = 0, steps = [], prevPos = -1;
    const tickLen = Math.round(SR * 0.005);
    r.run(n, null, (i) => {
        const tn = r.state(392);
        if (tn === last) return;
        last = tn;
        const p = r.state(388);
        if (prevPos >= 0) steps.push((p - prevPos) * SR / tickLen); // file samples per output sample = effective rate
        prevPos = p;
        if (i > n / 2) { cs += r.state(384); cn++; }
    });
    return { cont: cs / cn, sep: r.state(656), effA: r.state(657), effB: r.state(658), steps, r };
}

test('attraction +: identical decks are pushed apart in rate and contention falls; 0 leaves them at 1x', async () => {
    const R = 4 / 12;
    const off = await attractRun({ p_attraction: 0 }, 3);
    const on = await attractRun({ p_attraction: 1, p_attRange: R, p_attTime: 0.4 }, 3);
    assert.strictEqual(off.sep, 0);
    // equilibrium |sep| = attraction x range x contention: inside the range, not parked on it
    assert.ok(Math.abs(on.sep) > 0.1 && Math.abs(on.sep) < R * 0.95, 'separation ' + on.sep);
    assert.ok(Math.abs(on.effA * on.effB - 1) < 1e-9, 'symmetric detune: A x B = 1');
    assert.ok(on.cont < off.cont - 0.08, `contention ${off.cont.toFixed(3)} -> ${on.cont.toFixed(3)}`);
    const half = await attractRun({ p_attraction: 0.5, p_attRange: R, p_attTime: 0.4 }, 3);
    assert.ok(Math.abs(half.sep) < Math.abs(on.sep), 'strength scales the detune');
    // integrated, not stepped: position advances at the effective rate, rate moves in tiny steps
    let jump = 0;
    for (let i = 1; i < on.steps.length; i++) jump = Math.max(jump, Math.abs(on.steps[i] - on.steps[i - 1]));
    assert.ok(jump < 0.005, 'largest tick-to-tick rate change ' + jump);
});

test('attraction -: a deck transposed 3 st away is pulled toward the collision; contention rises', async () => {
    const st3 = Math.pow(2, 3 / 12);
    const off = await attractRun({ p_attraction: 0, p_rateB: st3 }, 4);
    const on = await attractRun({ p_attraction: -1, p_attRange: 7 / 12, p_attTime: 0.4, p_rateB: st3 }, 4);
    // A up / B down closes a 3 st gap at sep = +1/4 octave; the leak toward 1x keeps it a little short
    assert.ok(on.sep > 0.1 && on.sep < 0.3, 'separation toward the collision ' + on.sep);
    assert.ok(on.cont > off.cont + 0.05, `contention ${off.cont.toFixed(3)} -> ${on.cont.toFixed(3)}`);
});

test('attraction relaxes back to 1x when switched off', async () => {
    const A = await peak();
    const r = rig({ A, B: A, P: { p_depth: 1, p_mode: 1, p_threshold: -40, p_xover: 1, p_attraction: 1, p_attRange: 4 / 12, p_attTime: 0.3 } });
    r.run(SR * 2);
    const pushed = Math.abs(r.state(656));
    r.P.p_attraction = 0;
    r.run(SR * 1.5);
    assert.ok(pushed > 0.02 && Math.abs(r.state(656)) < pushed * 0.05, `${pushed} -> ${r.state(656)}`);
});

test('known limit: in Prominence mode stationary decks keep contention ~1 when detuned, so + attraction sits at full Range', async () => {
    const R = 4 / 12;
    const on = await attractRun({ p_mode: 0, p_threshold: 0, p_attraction: 1, p_attRange: R, p_attTime: 0.3 }, 3, drone);
    assert.ok(on.cont > 0.97 && Math.abs(on.sep) > 0.9 * R, `contention ${on.cont.toFixed(3)}, separation ${on.sep}`);
});
