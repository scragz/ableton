// node --test tests/dsp.test.cjs -- offline checks of the generated GenExpr (device/pneuma.genexpr)
// through tests/harness.cjs. Build first. Logic, levels and stability only: it does not replace
// loading the device in Live and listening.
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { run, stats } = require('./harness.cjs');
const { check } = require('./scope.cjs');
const CEIL = 0.97 + 1e-6;
const only = (layer, extra = {}) => Object.assign({ alv: 0, hlv: 0, blv: 0, hdust: 0, samt: 0, outdb: 0, swid: 1 },
  { air: { alv: 1 }, hiss: { hlv: 1 }, breath: { blv: 1 }, dust: { hdust: 1 } }[layer], extra);

// Windowed single-bin DFT magnitude of the mono sum.
function bin(out, f, t0, len, sr = 44100) {
  const a = Math.round(t0 * sr), n = Math.round(len * sr), c = 2 * Math.cos(2 * Math.PI * f / sr);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < n; i++) {
    const x = (out[2 * (a + i)] + out[2 * (a + i) + 1]) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / n));
    const s = x + c * s1 - s2; s2 = s1; s1 = s;
  }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / n;
}
// Average power around f over several windows (noise needs averaging).
function band(out, f, t0, t1, sr = 44100) {
  let p = 0, n = 0;
  for (let t = t0; t + 0.1 <= t1; t += 0.1) { p += bin(out, f, t, 0.1, sr) ** 2; n++; }
  return 10 * Math.log10(p / n + 1e-30);
}
const db = x => 20 * Math.log10(x + 1e-15);

test('codebox: no functions, braces on every for, block scoping holds (tests/scope.cjs)', () => {
  const code = fs.readFileSync(path.join(__dirname, '../device/pneuma.genexpr'), 'utf8');
  assert.ok(!/^\w+\([\w ,]*\)\s*\{/m.test(code));
  assert.deepStrictEqual(check(code), []);
});

test('calibration: each layer near its target level at 100 % and Output 0 dB', () => {
  const rms = (p, s = 8) => stats(run(p, s).out, 1, s).rmsDb;
  const air = rms(only('air')), hiss = rms(only('hiss'));
  assert.ok(Math.abs(air + 14) < 2, `Air ${air.toFixed(1)} dBFS`);
  assert.ok(Math.abs(hiss + 22) < 1.5, `Hiss ${hiss.toFixed(1)} dBFS`);
  // Breath at the exhale peak, for every vowel.
  for (const bvow of [0, 0.25, 0.5, 0.75, 1]) {
    const r = run(only('breath', { bvary: 0, bvow }), 7, { probes: ['brL', 'benv', 'bst'], every: 16 });
    let a = 0, n = 0; for (const p of r.probes) if (p.bst === 2 && p.benv > 0.8) { a += p.brL * p.brL; n++; }
    const lv = 10 * Math.log10(a / n);
    assert.ok(Math.abs(lv + 14) < 1.5, `Breath vowel ${bvow}: ${lv.toFixed(1)} dBFS`);
  }
});

test('everything at the extremes, four resonators held: finite and under the ceiling', () => {
  const hard = { alv: 1, hlv: 1, blv: 1, hdust: 1, agust: 1, agr: 2, hflut: 1, brasp: 1, bvary: 1, brate: 40,
    ramt: 1, rring: 10, rtune: 24, samt: 1, sdamp: 0, swid: 1, outdb: 6, kany: 1, bvel: 1 };
  for (const acol of [-1, 1]) for (const rfoc of [0, 1]) {
    const notes = { k1: 1, k2: 1, k3: 1, k4: 1, fq1: 30, fq2: 400, fq3: 5000, fq4: 12000 };
    const s = stats(run(Object.assign({ acol, rfoc }, hard, notes), 4).out);
    assert.ok(!s.nan, `nan color ${acol} focus ${rfoc}`);
    assert.ok(s.peak <= CEIL, `peak ${s.peak}`);
  }
});

test('Color tilts the spectrum: brown is dark, white is bright, at a steady level', () => {
  const tilt = acol => { const o = run(only('air', { agust: 0, acol }), 4).out; return band(o, 4000, 1, 4) - band(o, 200, 1, 4); };
  const brown = tilt(-1), pink = tilt(0), white = tilt(1);
  assert.ok(pink - brown > 12 && white - pink > 8, `4 kHz over 200 Hz: brown ${brown.toFixed(1)}, pink ${pink.toFixed(1)}, white ${white.toFixed(1)}`);
  const lv = [-1, 0, 1].map(acol => stats(run(only('air', { agust: 0, acol }), 4).out, 1, 4).rmsDb);
  assert.ok(Math.max(...lv) - Math.min(...lv) < 4, `levels ${lv.map(v => v.toFixed(1))}`);
});

test('Gust makes the wind move: level swings with Gust up and not at zero', () => {
  const swing = agust => {
    const o = run(only('air', { agust, agr: 0.5 }), 12).out, v = [];
    for (let t = 1; t < 12; t += 0.25) v.push(stats(o, t, t + 0.25).rmsDb);
    v.sort((a, b) => a - b); return v[v.length - 3] - v[2];
  };
  const calm = swing(0), gusty = swing(1);
  assert.ok(calm < 2.5 && gusty > 8, `level spread calm ${calm.toFixed(1)} dB, gusty ${gusty.toFixed(1)} dB`);
});

test('Hiss Tone is a high-pass corner', () => {
  const o = run(only('hiss', { htone: 4000 }), 3).out;
  assert.ok(band(o, 8000, 0.5, 3) - band(o, 1000, 0.5, 3) > 18);
});

test('Dust is sparse crackle: peaky, and silent at zero', () => {
  const s = stats(run(only('dust', { hdust: 0.4 }), 4).out, 0.5, 4);
  assert.ok(s.peakDb - s.rmsDb > 18, `crest ${(s.peakDb - s.rmsDb).toFixed(1)} dB`);
  assert.strictEqual(stats(run(only('dust', { hdust: 0 }), 1).out).peak, 0);
});

test('Auto breathes at Rate: one inhale per cycle, inhale share as set', () => {
  const r = run(only('breath', { brate: 20, binh: 0.4, bvary: 0 }), 12.1, { probes: ['bst'], every: 32 });
  let starts = 0, inh = 0, exh = 0;
  for (let i = 1; i < r.probes.length; i++) {
    const s = r.probes[i].bst;
    if (s === 1 && r.probes[i - 1].bst !== 1) starts++;
    if (s === 1) inh++; else if (s === 2) exh++;
  }
  assert.strictEqual(starts, 4, '20 breaths a minute -> 4 in 12 s');
  assert.ok(Math.abs(inh / (inh + exh) - 0.4) < 0.02, `inhale share ${(inh / (inh + exh)).toFixed(3)}`);
});

test('the inhale peaks at 0.55 of the exhale', () => {
  const r = run(only('breath', { brate: 8, binh: 0.5, bvary: 0, bvow: 0.5 }), 7.5, { probes: ['bst', 'benv', 'brL', 'cF1k'], every: 8 });
  let ei = 0, ee = 0;
  for (const p of r.probes) { if (p.bst === 1) ei = Math.max(ei, p.benv); if (p.bst === 2) ee = Math.max(ee, p.benv); }
  assert.ok(Math.abs(ei / ee - 0.55) < 0.05, `inhale / exhale peak ${(ei / ee).toFixed(2)}`);
});

test('Keys: silent breath until a key, breathes while held, finishes the breath after release', () => {
  const p = only('breath', { bmode: 1, brate: 30, bvary: 0 });
  const r = run(p, 8, { events: [[1, { kany: 1, bvel: 1 }], [3.05, { kany: 0 }]], probes: ['bst'], every: 64 });
  const at = t => r.probes[Math.round(t * 44100 / 64)].bst;
  assert.strictEqual(at(0.9), 0, 'idle before the key');
  assert.strictEqual(at(1.05), 1, 'inhale on the note-on');
  // 2 s per breath: breaths start at 1, 3 (pause ends 3.0, key still up) -> the one at 3 finishes by ~5.
  assert.ok(at(4) > 0, 'still finishing after the release');
  assert.strictEqual(at(7), 0, 'idle once the breath is done');
  assert.strictEqual(stats(run(p, 1).out).peak, 0, 'nothing at all without a key');
});

test('Keys: velocity sets the depth of the breath', () => {
  const peak = bvel => {
    const r = run(only('breath', { bmode: 1, bvary: 0, brate: 20 }), 3, { events: [[0.05, { kany: 1, bvel }]], probes: ['benv'], every: 32 });
    return Math.max(...r.probes.map(q => q.benv));
  };
  assert.ok(peak(1) / peak(0.1) > 2.5);
});

test('Breathe starts a breath in Keys mode without a gate, and is never replayed on load', () => {
  const r = run(only('breath', { bmode: 1, brate: 20 }), 2, { events: [[0.5, { btrig: 1 }]], probes: ['bst'], every: 64 });
  assert.strictEqual(r.probes[Math.round(0.4 * 44100 / 64)].bst, 0);
  assert.strictEqual(r.probes[Math.round(0.6 * 44100 / 64)].bst, 1);
  assert.strictEqual(stats(run(only('breath', { bmode: 1, btrig: 7 }), 1).out).peak, 0);
});

test('Vowel moves the formants: Oo is low, Ee has a high F2, Ss is sibilant', () => {
  const sp = bvow => { const o = run(only('breath', { bvow, bvary: 0, brate: 6 }), 9).out; return [300, 870, 2250, 6000].map(f => band(o, f, 3.5, 8)); };
  const oo = sp(0), ee = sp(0.75), ss = sp(1);
  assert.ok(oo[0] - oo[3] > 15, `Oo ${oo.map(v => v.toFixed(0))}`);
  // F2: Oo puts it at 870 Hz, Ee at 2250 Hz.
  assert.ok((ee[2] - ee[1]) - (oo[2] - oo[1]) > 10, `Ee ${ee.map(v => v.toFixed(0))} / Oo ${oo.map(v => v.toFixed(0))}`);
  assert.ok(ss[3] - ss[0] > 10, `Ss ${ss.map(v => v.toFixed(0))}`);
});

test('Resonance: held notes ring at their pitch (and Tune), Amount crossfades, silence without notes', () => {
  const base = only('air', { agust: 0, acol: 0, ramt: 1, rfoc: 0.8 });
  const o = run(base, 3, { events: [[0.1, { fq1: 220, k1: 1 }]] }).out;
  assert.ok(band(o, 220, 1, 3) - band(o, 300, 1, 3) > 20, 'peak at the note');
  const t = run(Object.assign({}, base, { rtune: 7 }), 3, { events: [[0.1, { fq1: 220, k1: 1 }]] }).out;
  assert.ok(band(t, 220 * Math.pow(2, 7 / 12), 1, 3) - band(t, 220, 1, 3) > 15, 'Tune moves it');
  // Amount 100 % and no note: the dry atmosphere stays.
  const dry = stats(run(base, 2).out, 0.5, 2), plain = stats(run(only('air', { agust: 0, acol: 0 }), 2).out, 0.5, 2);
  assert.ok(Math.abs(dry.rmsDb - plain.rmsDb) < 0.5);
  // Level steady across Focus (sqrt(Q) gain): within 8 dB from Focus 0 to 100 %.
  const lv = rfoc => stats(run(Object.assign({}, base, { rfoc }), 3, { events: [[0.1, { fq1: 440, k1: 1 }]] }).out, 1.5, 3).rmsDb;
  assert.ok(Math.abs(lv(0) - lv(1)) < 8, `Focus 0 ${lv(0).toFixed(1)} / 100 % ${lv(1).toFixed(1)} dB`);
});

test('Ring is the resonator release time (to -60 dB); a released voice goes idle', () => {
  const r = run(only('air', { agust: 0, ramt: 1, rring: 0.5 }), 4, { events: [[0.1, { fq1: 330, k1: 1 }], [1, { k1: 0 }]], probes: ['renv1'], every: 441 });
  const at = t => r.probes[Math.round(t * 100)].renv1;
  assert.ok(at(0.9) > 0.99, `held ${at(0.9)}`);
  assert.ok(at(1.25) > 0.01 && at(1.25) < 0.1, `half the Ring: ${at(1.25)}`);
  assert.ok(at(1.5) < 0.0012, `one Ring: ${at(1.5)}`);
  assert.ok(at(3.9) < 0.00001);
});

test('Space: bounded at 100 %, adds a tail after the source stops', () => {
  const tail = samt => {
    const r = run(only('breath', { bmode: 1, bvary: 0, brate: 30, samt, sdamp: 0.2 }), 5, { events: [[0.05, { btrig: 1 }]] });
    return stats(r.out, 2.4, 3.4).rmsDb;
  };
  assert.ok(tail(1) - tail(0) > 30, `tail ${tail(0).toFixed(1)} -> ${tail(1).toFixed(1)} dB`);
});

test('Width 0 is mono; Output -70 dB is silence', () => {
  const s = stats(run({ swid: 0, samt: 0 }, 3).out, 1, 3);
  assert.ok(s.sideDb < -90, `side ${s.sideDb.toFixed(1)}`);
  assert.ok(stats(run({ outdb: -70 }, 1).out, 0.5, 1).peak < 1e-4);
});

test('96 kHz: bounded, and the breath keeps its tempo', () => {
  const r = run(only('breath', { brate: 20, bvary: 0, samt: 1 }), 6.1, { sr: 96000, probes: ['bst'], every: 64 });
  assert.ok(stats(r.out, 0, Infinity, 96000).peak <= CEIL);
  let starts = 0; for (let i = 1; i < r.probes.length; i++) if (r.probes[i].bst === 1 && r.probes[i - 1].bst !== 1) starts++;
  assert.strictEqual(starts, 2);
});
