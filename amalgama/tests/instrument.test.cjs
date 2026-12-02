// Instrument layer (Spectraphon-inspired additions) through the offline gen~ harness: Out (kept / removed
// complement), Reveal on the output, ownership Pan (LR and the FFT L/R unpack), the read-head Bus, Link,
// capture arrays (clocked capture, playback, row stepping, focus contrast), modulation sources, Keys.
const test = require('node:test');
const assert = require('node:assert');
const { SR, source, rig, rms, db, S, G } = require('./rig.cjs');

const drone = () => source('idrone', 3, 2, (i, c) => S.drone(SR)(i) * (c ? 0.9 : 1));
const speech = () => source('ispeech', 3, 2, (() => { const f = S.speech(SR, 7); let last = -1, v = 0; return (i, c) => { if (i !== last) { v = f(i); last = i; } return v * (c ? 0.8 : 1); }; })());
const ARR = 16 * 32800;

for (const xover of [0, 1]) {
    test(`Out (${xover ? 'FFT' : 'LR'}): kept + removed = the depth-0 output (complementary per band)`, async () => {
        const A = await drone(), B = await speech();
        const base = { p_xover: xover, p_gainA: -12, p_gainB: -12, p_maxBoost: 0, p_depth: 1 };
        const n = Math.round(SR * 0.6);
        const kept = rig({ A, B, P: Object.assign({}, base, { p_resid: 0 }) }).run(n);
        const removed = rig({ A, B, P: Object.assign({}, base, { p_resid: 1 }) }).run(n);
        const dry = rig({ A, B, P: Object.assign({}, base, { p_depth: 0 }) }).run(n);
        const res = kept.L.map((v, i) => v + removed.L[i] - dry.L[i]);
        const rel = db(rms(res, 4096) / rms(dry.L, 4096));
        assert.ok(rel < -80, 'complement residual ' + rel.toFixed(1) + ' dB');
        assert.ok(db(rms(removed.L, 4096) / rms(dry.L, 4096)) > -40, 'removed part is audible');
    });
}

test('Reveal 0 silences a file on the output (and the engine stops hearing it)', async () => {
    const A = await drone(), B = await speech();
    const n = Math.round(SR * 0.5);
    const r = rig({ A, B, P: { p_xover: 0, p_depth: 0, p_revealA: 0, p_gainB: -70 } });
    const o = r.run(n);
    assert.ok(db(rms(o.L, 2000)) < -100, 'A revealed 0 is silent: ' + db(rms(o.L, 2000)));
    // the engine sees A at the -120 dB reveal floor, i.e. inactive
    assert.ok(r.h.data.eng.a[0 * 28 + 9] < 0.5);
    const half = rig({ A, B, P: { p_xover: 0, p_depth: 0, p_revealB: 0.3, p_gainA: -70 } }).run(n);
    const full = rig({ A, B, P: { p_xover: 0, p_depth: 0, p_gainA: -70 } }).run(n);
    const rh = db(rms(half.L, 2000) / rms(full.L, 2000));
    assert.ok(rh < -0.5 && rh > -40, 'half reveal is in between: ' + rh.toFixed(1));
});

for (const xover of [0, 1]) {
    test(`Pan (${xover ? 'FFT' : 'LR'}): bands owned by A lean left, owned by B lean right`, async () => {
        const A = await drone(), B = await speech();
        const n = Math.round(SR * 0.8), from = Math.round(SR * 0.4);
        const run = (pan, gA, gB) => rig({ A, B, P: { p_xover: xover, p_depth: 0, p_pan: pan, p_gainA: gA, p_gainB: gB } }).run(n);
        const c = run(0, 0, 0), p = run(1, 0, 0);
        const balC = db(rms(c.R, from) / rms(c.L, from)), balP = db(rms(p.R, from) / rms(p.L, from));
        // the drone is loud in its bands (A owns them): right drops; speech bands (B) keep the right side
        assert.ok(balP < balC - 1, `pan moved the balance: ${balC.toFixed(2)} -> ${balP.toFixed(2)} dB`);
    });
}

test('Bus: B modulates A\'s read head in RAM mode; no effect in Disk mode', async () => {
    const A = await drone(), B = await speech();
    const n = Math.round(SR * 0.5);
    const off = rig({ A, B, P: { p_xover: 0, p_depth: 0, p_gainB: -70 } }).run(n);
    const on = rig({ A, B, P: { p_xover: 0, p_depth: 0, p_gainB: -70, p_busA: 1, p_busTone: 20000 } }).run(n);
    const diff = db(rms(on.L.map((v, i) => v - off.L[i]), 2000) / rms(off.L, 2000));
    assert.ok(diff > -30, 'bus changes A: ' + diff.toFixed(1) + ' dB');
    // Disk: A comes from the sfplay~ inlets, the bus can't touch it
    const ins = (i) => [0, 0, A.audio.a[(i % A.frames) * 2], A.audio.a[(i % A.frames) * 2 + 1], i / SR * 1000, 0, 0, 0, 0, 0];
    const d0 = rig({ A, B, P: { p_xover: 0, p_depth: 0, p_gainB: -70, p_streamA: 1 } }).run(n, ins);
    const d1 = rig({ A, B, P: { p_xover: 0, p_depth: 0, p_gainB: -70, p_streamA: 1, p_busA: 1 } }).run(n, ins);
    assert.ok(rms(d1.L.map((v, i) => v - d0.L[i])) < 1e-12, 'disk unaffected');
});

test('Link: B runs at A\'s rate x Rate B', async () => {
    const A = await drone(), B = await speech();
    const r = rig({ A, B, P: { p_link: 1, p_rateA: 1.5, p_rateB: 2 } });
    r.run(Math.round(SR * 0.1));
    assert.ok(Math.abs(r.state(658) - 3) < 1e-9, 'effective rate B ' + r.state(658));
    const pa = r.state(388), pb = r.state(389);
    assert.ok(Math.abs(pb / pa - 2) < 0.02, 'B moved twice as far as A: ' + (pb / pa));
});

test('Arrays: clocked capture writes one row per clock edge, count in the header', async () => {
    const A = await drone(), B = await speech();
    const r = rig({ A, B, P: { p_xover: 0, p_depth: 1, p_capClkA: 1 } });
    r.h.setBuffer('arrA', G.buffer(ARR, 1));
    r.run(Math.round(SR * 0.2));
    r.P.p_capA = 1; r.run(300); // start
    for (let k = 1; k <= 5; k++) { r.P.p_clknA = k; r.run(300); }
    const arr = r.h.buffers().arrA;
    assert.strictEqual(Math.round(arr.a[0] * 1024), 5, 'rows written ' + arr.a[0] * 1024);
    assert.strictEqual(r.state(661), 1, 'still capturing');
    // rows hold A's smoothed gains (dB) at the time of the edge: plausible, not all zero
    let nz = 0; for (let b = 0; b < 32; b++) if (arr.a[32 + 4 * 32 + b] * 64 < -0.5) nz++;
    assert.ok(nz > 4, 'gains captured ' + nz);
    r.P.p_capA = 2; r.run(300);
    assert.strictEqual(r.state(661), 0, 'stopped');
    // free-running capture: every 2 ticks
    const r2 = rig({ A, B, P: { p_xover: 0, p_depth: 1, p_slotA: 3 } });
    r2.h.setBuffer('arrA', G.buffer(ARR, 1));
    r2.P.p_capA = 1;
    r2.run(Math.round(SR * 0.2));
    const rows = Math.round(r2.h.buffers().arrA.a[3 * 32800] * 1024);
    assert.ok(Math.abs(rows - 20) <= 1, 'about 20 rows in 200 ms: ' + rows);
});

test('Arrays: playback replaces the file\'s gains; Slide / clock pick the row; Focus shapes the cut', async () => {
    const A = await drone(), B = await speech();
    const arr = G.buffer(ARR, 1);
    arr.a[0] = 3 / 1024;
    for (let row = 0; row < 3; row++) for (let b = 0; b < 32; b++) arr.a[32 + row * 32 + b] = -3 * row / 64;
    const tgt = (r) => r.h.data.eng.a[5 * 28 + 22];
    const r = rig({ A, B, P: { p_xover: 0, p_depth: 1, p_srcA: 2, p_slideA: 0.5 } });
    r.h.setBuffer('arrA', arr);
    r.run(Math.round(SR * 0.05));
    assert.ok(Math.abs(tgt(r) + 3) < 1e-9, 'row 1 at slide 0.5: ' + tgt(r));
    assert.strictEqual(r.state(669), 3);
    r.P.p_slideA = 0.75; r.run(300);
    assert.ok(Math.abs(tgt(r) + 4.5) < 1e-9, 'between rows 1 and 2: ' + tgt(r));
    // clock: one edge = one row
    r.P.p_slideA = 0; r.P.p_clknA = 1; r.run(300);
    assert.ok(Math.abs(tgt(r) + 3) < 1e-9, 'stepped to row 1: ' + tgt(r));
    r.P.p_clrA = 1; r.run(300);
    assert.ok(Math.abs(tgt(r)) < 1e-9, 'reset to row 0: ' + tgt(r));
    // focus -1: u = 3/24 -> u^0.25 of 24 dB
    r.P.p_slideA = 0.5; r.P.p_focusA = -1; r.run(300);
    assert.ok(Math.abs(tgt(r) + 24 * Math.pow(3 / 24, 0.25)) < 1e-9, 'focus contrast ' + tgt(r));
    // empty slot passes the file
    r.P.p_slotA = 4; r.P.p_focusA = 0; r.run(300);
    assert.ok(Math.abs(tgt(r)) < 1e-9);
});

test('Mod sources: tri / ramp / S&H in -1..1, env 0..1 follows the other file; mod moves the scan position', async () => {
    const A = await drone(), B = await speech();
    for (const [m, lo, hi] of [[5, -1, 1], [6, -1, 1], [3, -1, 1], [4, -1, 1], [1, 0, 1], [2, 0, 1]]) {
        const r = rig({ A, B, P: { p_xover: 0, p_depth: 1, p_modA: m, p_mrateA: 8, p_srcA: 1, p_slideA: 0.5, p_mslA: 0.2 } });
        let mn = 9, mx = -9, pmn = 9, pmx = -9, last = -1;
        r.run(Math.round(SR * 0.5), null, () => {
            const tn = r.state(392); if (tn === last) return; last = tn;
            const v = r.state(667); mn = Math.min(mn, v); mx = Math.max(mx, v);
            const pf = r.state(665); pmn = Math.min(pmn, pf); pmx = Math.max(pmx, pf);
        });
        assert.ok(mn >= lo - 1e-9 && mx <= hi + 1e-9 && mx - mn > 0.3, `mod ${m}: ${mn.toFixed(2)}..${mx.toFixed(2)}`);
        assert.ok(pmx - pmn > 0.05, `mod ${m} moved the scan position ${pmn.toFixed(2)}..${pmx.toFixed(2)}`);
    }
});

test('Keys: a note position replaces Slide in Scan mode', async () => {
    const A = await drone(), B = await speech();
    const r = rig({ A, B, P: { p_srcA: 1, p_slideA: 0.9, p_keyA: 0.25 } });
    r.run(Math.round(SR * 0.05));
    assert.ok(Math.abs(r.state(665) - 0.25) < 1e-9);
    assert.ok(Math.abs(r.state(677) - 0.25 * A.frames / SR) < 1e-9, 'descriptor read at the key position');
});

test('Drive makeup restores level; silence in the other file still gates', async () => {
    const A = await drone(), B = await speech();
    const n = Math.round(SR * 1.2), from = Math.round(SR * 0.8);
    const dry = rig({ A, B, P: { p_xover: 1, p_depth: 0 } }).run(n);
    const r = rig({ A, B, P: { p_xover: 1, p_depth: -1 } });
    const dr = r.run(n);
    const lvl = db(rms(dr.L, from) / rms(dry.L, from));
    assert.ok(r.state(679) > 1 || r.state(680) > 1, 'makeup engaged ' + r.state(679) + ' ' + r.state(680));
    assert.ok(lvl > -12, 'drive level vs dry ' + lvl.toFixed(1) + ' dB');
    // B playing silence: A has no shared bands, no makeup -> gated hard (Spectraphon SAM: no input, no output)
    const Z = await source('isilent', 3, 2, () => 0);
    const dryA = rig({ A, B: Z, P: { p_xover: 1, p_depth: 0 } }).run(n);
    const g = rig({ A, B: Z, P: { p_xover: 1, p_depth: -1 } });
    const go = g.run(n);
    assert.ok(Math.abs(g.state(679)) < 1e-9);
    assert.ok(db(rms(go.L, from) / rms(dryA.L, from)) < -15, 'gated by a silent partner');
    // B not playing at all: Drive passes A (one loaded file is not silenced)
    const p1 = rig({ A, B, P: { p_xover: 1, p_depth: -1, p_runB: 0 } }).run(n);
    assert.ok(Math.abs(db(rms(p1.L, from) / rms(dryA.L, from))) < 0.5, 'passes without a partner');
});
