// node --test tests/dsp.test.cjs -- offline checks of the generated GenExpr (device/moirai.genexpr)
// through tests/harness.cjs. Build first. Logic, pitch, levels and stability only: it does not replace
// loading the device in Live and listening.
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { run, stats, tones, sine } = require('./harness.cjs');
const { check } = require('./scope.cjs');
const CEIL = 0.97 + 1e-6, SR = 44100;

// Windowed single-bin DFT magnitude of the mono sum.
function bin(out, f, t0, len, sr = SR) {
  const a = Math.round(t0 * sr), n = Math.round(len * sr), c = 2 * Math.cos(2 * Math.PI * f / sr);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < n; i++) {
    const x = (out[2 * (a + i)] + out[2 * (a + i) + 1]) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / n));
    const s = x + c * s1 - s2; s2 = s1; s1 = s;
  }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / n;
}
const db = x => 20 * Math.log10(x + 1e-15);
// Only Clotho, clean tape, no sends, no dry: a bare loop to measure.
const bare = (extra = {}) => Object.assign({
  dry: -70, scl: 0, sla: 0, l_lvl: -70, a_lvl: -70, l_rec: 0, a_rec: 0, l_intk: 0, a_intk: 0, c_wow: 0, c_flut: 0, c_drv: 0, c_age: 0,
  c_tone: 0, c_pan: 0, c_lvl: 0, outdb: 0, width: 1, c_scan: 0, c_pos: 0, c_win: 120000, c_shr: 0, c_iner: 0.005,
  c_spd: 1, c_per: 0, c_intk: 1, c_len: 500,
}, extra);

test('codebox: no functions, braces on every for, block scoping holds (tests/scope.cjs)', () => {
  const code = fs.readFileSync(path.join(__dirname, '../device/moirai.genexpr'), 'utf8');
  assert.ok(!/^\w+\([\w ,]*\)\s*\{/m.test(code));
  assert.deepStrictEqual(check(code), []);
});

test('read before write: the tape is silent until the loop comes round, then plays the last pass', () => {
  const r = run(bare(), 1.4, { source: sine(1000, 4) });
  assert.ok(stats(r.out, 0.02, 0.48).peak < 1e-4, 'nothing during the first pass');
  const a = db(bin(r.out, 1000, 0.6, 0.3));
  assert.ok(a > -20, `the recorded sine plays back (${a.toFixed(1)} dB)`);
});

test('varispeed: material recorded at 1x plays an octave down at 0.5x and a fifth up at 1.5x', () => {
  for (const [spd, f] of [[0.5, 500], [1.5, 1500]]) {
    const r = run(bare({ c_len: 400 }), 2.2, { source: sine(1000, 4), events: [[0.45, { c_rec: 0, c_spd: spd }]] });
    const t0 = 1.2, on = db(bin(r.out, f, t0, 0.5)), off = db(bin(r.out, 1000, t0, 0.5));
    assert.ok(on > -20 && on - off > 25, `${spd}x: ${f} Hz ${on.toFixed(1)} dB vs 1 kHz ${off.toFixed(1)} dB`);
  }
});

test('writes stay continuous from 0.25x to 4x: recorded and played at the same speed, a sine comes back clean', () => {
  for (const spd of [0.25, 0.6, 1, 2.3, 4]) {
    const len = 300, pass = len / 1000 / spd;
    const r = run(bare({ c_len: len, c_spd: spd }), pass * 2.5 + 0.2, { source: sine(440, 8) });
    const t0 = pass * 1.3, w = Math.min(0.5, pass * 0.9);
    const s = bin(r.out, 440, t0, w), tot = Math.sqrt(stats(r.out, t0, t0 + w).rmsDb > -200 ? Math.pow(10, stats(r.out, t0, t0 + w).rmsDb / 10) : 0);
    // Hann-windowed bin of a sine of amplitude A is A/2 per channel sum... compare against the RMS instead:
    const sig = s * 2 / Math.SQRT2, ratio = db(sig) - db(tot);
    assert.ok(ratio > -1.5, `${spd}x: tone ${db(sig).toFixed(1)} dB vs total ${db(tot).toFixed(1)} dB`);
  }
});

test('Persist is applied once per index per pass, so the decay per pass is the same at 0.25x and 1x', () => {
  const per = 0.5, out = [];
  for (const spd of [1, 0.25]) {
    const len = 200, pass = len / 1000 / spd;
    const r = run(bare({ c_len: len, c_spd: spd, c_per: per }), pass * 5.2, { source: sine(300, 8),
      events: [[pass * 1.05, { c_intk: 0 }]] });
    const a = stats(r.out, pass * 2.1, pass * 2.9).rmsDb, b = stats(r.out, pass * 3.1, pass * 3.9).rmsDb;
    out.push(b - a);
  }
  for (const d of out) assert.ok(Math.abs(d - 20 * Math.log10(per)) < 1.2, `decay per pass ${out.map(x => x.toFixed(2))} dB`);
});

test('Stop brakes over Inertia and stops writing; the head stands still', () => {
  const r = run(bare({ c_iner: 0.5 }), 1.6, { source: sine(1000, 4), probes: ['c_v', 'c_h'], every: 441,
    events: [[0.6, { c_stop: 1 }]] });
  const at = t => r.probes[Math.round(t * 100)];
  assert.ok(Math.abs(at(0.85).c_v - 0.5) < 0.05, `half way at 0.25 s: ${at(0.85).c_v}`);
  assert.ok(at(1.2).c_v === 0 && at(1.5).c_h === at(1.2).c_h, 'stopped');
});

test('Shears: Jump / Stutter / Reverse / Drop fade, so the output never steps', () => {
  for (let mode = 0; mode <= 4; mode++) {
    const r = run(bare({ c_len: 800, c_shr: 0.6, c_smod: mode, c_cut: 1 / 32 }), 2.5, { source: sine(200, 4), probes: ['c_fl'], every: 64 });
    let mx = 0, pk = 0;
    for (let i = Math.round(0.9 * SR); i < r.out.length / 2 - 1; i++) { mx = Math.max(mx, Math.abs(r.out[2 * i + 2] - r.out[2 * i])); pk = Math.max(pk, Math.abs(r.out[2 * i])); }
    assert.ok(r.probes.some(p => p.c_fl > 0.9), `mode ${mode}: no shear fired`);
    assert.ok(pk > 0.05, `mode ${mode}: silent`);
    // a hard splice would step by up to 2x the peak; 2 ms crossfades between unrelated phases stay near 2-3x the sine slope
    assert.ok(mx < pk * 0.1, `mode ${mode}: step ${mx.toFixed(4)} vs peak ${pk.toFixed(3)}`);
  }
});

test('sends: Lachesis records Clotho (Chain), and a fate muted at the output still feeds the next', () => {
  const p = bare({ scl: 1, l_lvl: 0, l_rec: 1, l_per: 0, l_intk: 0, l_spd: 1, l_len: 300, l_wow: 0, l_flut: 0, l_drv: 0, l_age: 0,
    l_iner: 0.005, l_m1s: 0, l_m1a: 0, c_mute: 1, c_len: 300 });
  const r = run(p, 1.2, { source: sine(1000, 4) });
  assert.ok(db(bin(r.out, 1000, 0.75, 0.3)) > -25, 'heard through Lachesis after two passes');
  assert.ok(stats(r.out, 0.02, 0.58).peak < 1e-3, 'Clotho muted, Lachesis has nothing yet');
});

test('extremes: Braid at 100 %, Persist 100 %, Drive, Age, 4x, Shear, every mod at full depth: finite and under the ceiling', () => {
  const hard = { weave: 1, outdb: 6, width: 2, dry: 0 };
  for (const f of ['c', 'l', 'a']) Object.assign(hard, {
    [f + '_per']: 1, [f + '_drv']: 1, [f + '_age']: 1, [f + '_intk']: 1, [f + '_lvl']: 6, [f + '_wow']: 1, [f + '_flut']: 1,
    [f + '_shr']: 1, [f + '_len']: 60, [f + '_spd']: f === 'a' ? -4 : 4, [f + '_iner']: 0, [f + '_tone']: 1,
    [f + '_m1s']: 4, [f + '_m1d']: 1, [f + '_m1a']: 1, [f + '_m2s']: 1, [f + '_m2d']: 2, [f + '_m2a']: -1,
    [f + '_m3s']: 3, [f + '_m3d']: 13, [f + '_m3a']: 1, [f + '_m4s']: 9, [f + '_m4d']: 4, [f + '_m4a']: 1,
    [f + '_pmd']: 1, [f + '_spray']: 1, [f + '_scan']: 2,
  });
  Object.assign(hard, { o1r: 20, o1s: 4, o2r: 20, o2d: 1, o3r: 20, o3s: 3 });
  for (const a of 'cla') for (const b of 'cla') hard['s' + a + b] = 1;
  const r = run(hard, 6, { source: tones() });
  const s = stats(r.out);
  assert.ok(!s.nan, 'nan'); assert.ok(s.peak <= CEIL, `peak ${s.peak}`);
  for (const tp of r.tapes) { let m = 0; for (const v of tp.a) { assert.ok(isFinite(v)); m = Math.max(m, Math.abs(v)); } assert.ok(m <= 2.01, `tape ${m}`); }
  // and a ring running on its own with no source at all stays bounded too
  const r2 = run(Object.assign({}, hard, { c_intk: 0, l_intk: 0, a_intk: 0 }), 3, { source: tones(), events: [[1, { srcok: 0 }]] });
  assert.ok(!stats(r2.out).nan && stats(r2.out).peak <= CEIL);
});

test('no sample, no input: (almost) silence; tape hiss from Age stays far down', () => {
  const r = run({}, 20);
  const s = stats(r.out, 1, 20);
  assert.ok(!s.nan && s.peakDb < -50, `peak ${s.peakDb.toFixed(1)} dBFS`);
});

test('Live input: the input is spun instead of the sample', () => {
  const r = run(bare({ srcmode: 1 }), 1.2, { input: (i, ch) => 0.3 * Math.sin(2 * Math.PI * 700 * i / SR) });
  assert.ok(db(bin(r.out, 700, 0.6, 0.4)) > -20);
});

test('mono sample, and a 48 k file in a 44.1 k engine plays at its own pitch', () => {
  const src = sine(1000, 4, 48000);
  const r = run(bare({ dry: 0, c_lvl: -70 }), 0.6, { source: src });
  const on = db(bin(r.out, 1000, 0.1, 0.4)), off = db(bin(r.out, 1088.4, 0.1, 0.4));
  assert.ok(on > -20 && on - off > 20, `1 kHz ${on.toFixed(1)} vs ${off.toFixed(1)} dB`);
});

test('unknown file rate (srcsr 0): plays at the device rate with the window in device-rate ms', () => {
  const r = run(bare({ dry: 0, c_lvl: -70, srcsr: 0, c_win: 300 }), 0.8, { source: sine(1000, 4), probes: ['c_wl'], every: 4410 });
  assert.ok(Math.abs(r.probes[5].c_wl - 0.3 * SR) < 1, `window ${r.probes[5].c_wl}`);
  assert.ok(db(bin(r.out, 1000, 0.1, 0.25)) > -20);
});

test('Scan moves the window between passes without shifting the pitch', () => {
  const r = run(bare({ dry: 0, c_lvl: -70, c_scan: 0.5, c_win: 200 }), 1.2, { source: sine(1000, 8) });
  const on = db(bin(r.out, 1000, 0.3, 0.8)), off = db(bin(r.out, 1500, 0.3, 0.8));
  assert.ok(on > -20 && on - off > 25, `1 kHz ${on.toFixed(1)} vs 1.5 kHz ${off.toFixed(1)} dB`);
});

test('NaN guard: a NaN on the live input is zeroed and counted, the output stays clean', () => {
  const r = run(bare({ srcmode: 1 }), 0.8, { input: (i) => (i === 2000 ? NaN : 0.3 * Math.sin(i * 0.1)), probes: ['c_nsrc'], every: 4410 });
  assert.ok(!stats(r.out).nan);
  assert.strictEqual(r.probes[r.probes.length - 1].c_nsrc, 1);
});

test('Feedback (the matrix diagonal) keeps a loop alive with Persist and the input at 0, and stays bounded', () => {
  const base = bare({ c_len: 300, c_per: 0, c_tone: 0 });
  const ev = [[0.35, { c_intk: 0 }]];
  const dead = run(base, 2, { source: sine(500, 4), events: ev });
  const fed = run(Object.assign({}, base, { scc: 0.6 }), 2, { source: sine(500, 4), events: ev });
  assert.ok(stats(dead.out, 1.4, 2).peak < 1e-3, 'Persist 0 and no feedback: gone');
  assert.ok(db(bin(fed.out, 500, 1.4, 0.5)) > -40, `feedback keeps it: ${db(bin(fed.out, 500, 1.4, 0.5)).toFixed(1)} dB`);
  const hot = run(Object.assign({}, base, { scc: 1, c_per: 1, c_drv: 1 }), 3, { source: sine(500, 4) });
  assert.ok(!stats(hot.out).nan && stats(hot.out).peak <= CEIL);
  for (const v of hot.tapes[0].a) assert.ok(Math.abs(v) <= 2.01);
});

test('Pos Mod is followed smoothly: the read head stays within 20 ms + one 30 ms crossfade of target travel, at the file pitch, without clicks', () => {
  const p = bare({ dry: 0, c_lvl: -70, c_win: 4000, c_pmd: 0.3, c_pml: 2, o3r: 0.1, o3s: 0, c_scan: 0 });
  const src = { frames: 441000 * 2, ch: 1, sr: 44100, data: new Float32Array(882000).map((_, i) => 0.3 * Math.sin(2 * Math.PI * 1000 * i / 44100)) };
  const r = run(p, 3, { source: src, probes: ['c_pt', 'c_rp', 'c_ws'], every: 64 });
  const N = 882000;
  let worst = 0;
  for (const q of r.probes.slice(20)) { let d = Math.abs(q.c_pt - q.c_rp); d = Math.min(d, N - d); worst = Math.max(worst, d); }
  // target speed peaks at depth / 2 x file x 2 pi x rate = 0.15 x 20 s x 2 pi x 0.1 Hz = 1.9 s/s
  const lag = 0.02 + 1.9 * 0.03 + 0.005;
  assert.ok(worst < lag * 44100, `head ${(worst / 44.1).toFixed(1)} ms behind its target (allowed ${(lag * 1000).toFixed(0)})`);
  assert.ok(new Set(r.probes.map(q => Math.round(q.c_ws / 4410))).size > 20, 'the window start moved continuously');
  assert.ok(db(bin(r.out, 1000, 0.5, 2)) - db(bin(r.out, 1100, 0.5, 2)) > 20, 'pitch held');
  let mx = 0; for (let i = 22050; i < r.out.length / 2 - 1; i++) mx = Math.max(mx, Math.abs(r.out[2 * i + 2] - r.out[2 * i]));
  // a 1 kHz sine at 0.3 moves 0.043 per sample; an equal-power crossfade of two phases peaks at ~1.41x that
  assert.ok(mx < 0.07, `step ${mx.toFixed(4)}`);
  const off = run(Object.assign({}, p, { c_pmd: 0 }), 1.5, { source: src, probes: ['c_ws'], every: 441 });
  assert.strictEqual(new Set(off.probes.map(q => Math.round(q.c_ws))).size, 1, 'depth 0: still');
});

test('LFO Drift blends the shape toward a smooth random walk', () => {
  const r0 = run({ o1r: 1, o1s: 0, o1d: 0 }, 3, { probes: ['o1_v'], every: 64 });
  const r1 = run({ o1r: 1, o1s: 0, o1d: 1 }, 3, { probes: ['o1_v'], every: 64 });
  const corr = (a, b) => { let s = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; x += a[i] ** 2; y += b[i] ** 2; } return s / Math.sqrt(x * y); };
  const sine = r0.probes.map(p => p.o1_v), walk = r1.probes.map(p => p.o1_v);
  assert.ok(Math.max(...sine) > 0.99 && Math.min(...sine) < -0.99);
  assert.ok(Math.abs(corr(sine, walk)) < 0.6 && Math.max(...walk.map(Math.abs)) > 0.05);
  for (let i = 1; i < walk.length; i++) assert.ok(Math.abs(walk[i] - walk[i - 1]) < 0.05, 'smooth');
});

test('Moving Position drops Scan\'s accumulated drift: the window starts where the dial points', () => {
  const src = { frames: 44100 * 120, ch: 1, sr: 44100, data: new Float32Array(44100 * 120) };
  const r = run({ c_pos: 0.5, c_scan: 0.5, c_win: 1000 }, 12, { source: src, events: [[10, { c_pos: 0 }]], probes: ['c_ws'], every: 4410 });
  assert.ok(r.probes[95].c_ws > 44100 * 63, `drifted to ${(r.probes[95].c_ws / 44100).toFixed(1)} s`);
  assert.strictEqual(r.probes[102].c_ws, 0, 'back at the start after the dial moves to 0');
});

test('Clear dips the fate within 10 ms; Rewind brings every head back to the start', () => {
  const r = run(bare({ c_len: 300 }), 1.2, { source: sine(1000, 4), events: [[0.7, { c_clr: 1 }], [0.95, { rwd: 1 }]],
    probes: ['c_cgg', 'c_h', 'l_h', 'a_h', 'c_Li', 'l_Li', 'a_Li'], every: 44 });
  const at = t => r.probes[Math.round(t * SR / 44)];
  assert.ok(at(0.712).c_cgg < 0.2, `dip ${at(0.712).c_cgg}`);
  assert.ok(at(0.85).c_cgg > 0.95, 'back after 90 ms');
  // distance round the loop: Atropos runs backwards, so it is just before the start
  for (const f of ['c', 'l', 'a']) { const p = at(0.958), h = p[f + '_h'], L = p[f + '_Li']; assert.ok(Math.min(h, L - h) < 0.01 * SR, `${f}_h ${h} of ${L}`); }
});

test('96 kHz: loop lengths in seconds and pitch hold', () => {
  const sr = 96000;
  const r = run(bare({ c_len: 400 }), 1.0, { sr, source: sine(1000, 4, sr), probes: ['c_Li'], every: 960 });
  assert.ok(Math.abs(r.probes[50].c_Li - 0.4 * sr) < 2);
  assert.ok(db(bin(r.out, 1000, 0.5, 0.3, sr)) > -20);
});
