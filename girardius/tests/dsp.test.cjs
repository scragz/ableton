// node --test tests/dsp.test.cjs -- offline checks of the generated GenExpr (device/girardius.genexpr)
// through tests/harness.cjs. Build first. Logic and stability only: it does not replace loading the
// device in Live and listening.
const test = require('node:test'), assert = require('node:assert');
const { run, stats } = require('./harness.cjs');
const CEIL = 0.97 + 1e-6;
const dry = { warble: 0, tower: 0, dstn: 0, clang: 0 };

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
const db = x => 20 * Math.log10(x + 1e-15);
const all = (t, v, notes) => [[t, Object.assign({}, ...notes.map((n, i) => ({ [`n${i + 1}`]: n, [`v${i + 1}`]: v, [`s${i + 1}`]: 1, [`g${i + 1}`]: 1 })))]];

test('silent until struck', () => {
  assert.strictEqual(stats(run({ toll: 1, depth: 1, tower: 1, dstn: 1 }, 1.5).out).peak, 0);
});

test('every profile at the extremes, all four bells held and tolling: finite and under the ceiling', () => {
  const hard = { decay: 60, warble: 1, l0: 2, l1: 2, l2: 2, l3: 2, l4: 2, l5: 2, taper: 0, bloom: 1, hard: 1, clang: 1,
    velsens: 0, tower: 1, dstn: 1, depth: 1, toll: 1, swrate: 2, width: 1, outdb: 6 };
  for (let prof = 0; prof < 6; prof++) for (const stretch of [-1, 1]) {
    const r = run(Object.assign({ prof, stretch }, hard), 3, { events: all(0.01, 1, [40, 2000, 6000, 11000]) });
    const s = stats(r.out);
    assert.ok(!s.nan, `nan profile ${prof} stretch ${stretch}`);
    assert.ok(s.peak <= CEIL, `peak ${s.peak} profile ${prof}`);
  }
});

test('Church: hum, prime, tierce, quint and nominal sit where a minor-third bell puts them', () => {
  const r = run(dry, 1, { events: [[0.02, { s1: 1, n1: 220, v1: 0.8 }]] });
  const on = [110, 220, 261.8, 330, 440].map(f => db(bin(r.out, f, 0.1, 0.5)));
  const off = [160, 240, 300, 390, 500].map(f => db(bin(r.out, f, 0.1, 0.5)));
  for (const v of on) assert.ok(v > Math.max(...off) + 20, `partials ${on.map(Math.round)} vs gaps ${off.map(Math.round)}`);
});

test('the hum outlasts the nominal (the stages decay in order)', () => {
  const r = run(dry, 4, { events: [[0.02, { s1: 1, n1: 220 }]] });
  const early = db(bin(r.out, 110, 0.1, 0.3)) - db(bin(r.out, 440, 0.1, 0.3));
  const late = db(bin(r.out, 110, 3.2, 0.5)) - db(bin(r.out, 440, 3.2, 0.5));
  assert.ok(late - early > 20, `hum over nominal: ${early.toFixed(1)} dB early, ${late.toFixed(1)} dB late`);
});

test('Stretch moves the partials: +100 % puts the hum at 0.5^1.25 of the strike note', () => {
  const r = run(Object.assign({}, dry, { stretch: 1 }), 1, { events: [[0.02, { s1: 1, n1: 220 }]] });
  const f = 220 * Math.pow(0.5, 1.25);
  assert.ok(db(bin(r.out, f, 0.1, 0.6)) > db(bin(r.out, 110, 0.1, 0.6)) + 15);
});

test('Warble beats the doublets: the hum envelope wobbles with Warble up and not at zero', () => {
  const wobble = (warble) => {
    const r = run(Object.assign({}, dry, { warble, decay: 60, prof: 3 }), 8, { events: [[0.02, { s1: 1, n1: 220 }]] });
    const v = []; for (let t = 1; t < 7.5; t += 0.25) v.push(db(bin(r.out, 110, t, 0.25)) + (t - 1) * 60 / 60);
    return Math.max(...v) - Math.min(...v);
  };
  const flat = wobble(0), beat = wobble(1);
  assert.ok(beat > flat + 6, `wobble ${flat.toFixed(1)} -> ${beat.toFixed(1)} dB`);
});

test('Bloom holds the hum back after a fresh strike', () => {
  const hum = (bloom) => db(bin(run(Object.assign({}, dry, { bloom }), 0.3, { events: [[0.01, { s1: 1, n1: 220 }]] }).out, 110, 0.02, 0.2));
  assert.ok(hum(0) - hum(1) > 12, `bloom 0 ${hum(0).toFixed(1)}, bloom 1 ${hum(1).toFixed(1)}`);
});

test('velocity and hardness shape the strike', () => {
  const hit = (p) => run(Object.assign({}, dry, p), 0.5, { events: [[0.02, Object.assign({ s1: 1, n1: 220 }, p.ev || {})]] }).out;
  const soft = stats(hit({ velsens: 1, ev: { v1: 0.2 } }), 0, 0.5), loud = stats(hit({ velsens: 1, ev: { v1: 1 } }), 0, 0.5);
  assert.ok(loud.rmsDb - soft.rmsDb > 12, `velocity range ${(loud.rmsDb - soft.rmsDb).toFixed(1)}`);
  const bright = (o) => db(bin(o, 4.17 * 220, 0.03, 0.15)) - db(bin(o, 220, 0.03, 0.15));
  assert.ok(bright(hit({ hard: 1 })) > bright(hit({ hard: 0 })) + 10, 'hard clapper should excite the upper partials');
});

test('Toll re-strikes a held bell twice per swing, and stops when the key is up', () => {
  const count = (events, secs) => {
    const r = run(Object.assign({}, dry, { toll: 1, swrate: 1 }), secs, { events, probes: ['pc1'], every: 32 });
    let n = 0; for (let i = 1; i < r.probes.length; i++) if (r.probes[i].pc1 < r.probes[i - 1].pc1) n++;
    return n;
  };
  // Voice 1 swings at 0.97 x Rate: a toll every 0.515 s after the strike.
  assert.strictEqual(count([[0.02, { s1: 1, n1: 220, g1: 1 }]], 3.2), 1 + 6, 'held for 3 swings');
  assert.strictEqual(count([[0.02, { s1: 1, n1: 220, g1: 1 }], [1.2, { g1: 0 }]], 3.1), 1 + 2, 'released after 1.2 swings');
  assert.strictEqual(count([[0.02, { s1: 1, n1: 220, g1: 0 }]], 3.1), 1, 'Strike button: no gate, no toll');
});

test('a ringing bell retuned to a new note is choked first, then rings at the new pitch', () => {
  const r = run(dry, 2, { events: [[0.02, { s1: 1, n1: 220 }], [1, { s1: 2, n1: 330 }]] });
  assert.ok(db(bin(r.out, 330, 1.05, 0.3)) > db(bin(r.out, 220, 1.05, 0.3)) + 20, 'old prime should be choked');
  let jump = 0; for (let n = 44100 - 100; n < 44100 + 400; n++) jump = Math.max(jump, Math.abs(r.out[2 * n] - r.out[2 * n - 2]));
  assert.ok(jump < 0.05, `click at the choke: ${jump}`);
});

test('the same note re-strikes without a choke and adds to the ring', () => {
  const r = run(dry, 1.2, { events: [[0.02, { s1: 1, n1: 220 }], [0.6, { s1: 2, n1: 220 }]], probes: ['ck1'], every: 16 });
  assert.ok(r.probes.every(p => p.ck1 === 0));
});

test('96 kHz: bounded, and the partials land on the same frequencies', () => {
  const r = run(dry, 1, { sr: 96000, events: [[0.02, { s1: 1, n1: 220 }]] });
  assert.ok(stats(r.out, 0, Infinity, 96000).peak <= CEIL);
  assert.ok(db(bin(r.out, 261.8, 0.1, 0.5, 96000)) > db(bin(r.out, 240, 0.1, 0.5, 96000)) + 20);
});

test('Swing Depth moves level and brightness with the swing phase', () => {
  const r = run(Object.assign({}, dry, { depth: 1, swrate: 0.5, decay: 60, taper: 0 }), 4, { events: [[0.02, { s1: 1, n1: 220 }]] });
  const lv = [0.4, 1.4, 2.4, 3.4].map(t => db(bin(r.out, 440, t, 0.2)));
  // Facing the listener at phase 0 and 1 (t 0 / 2 s), away at 0.5 (t 1 / 3 s).
  assert.ok(Math.abs((lv[0] - lv[1]) - (lv[2] - lv[3])) < 10 && lv[2] - lv[1] > 0, `nominal ${lv.map(v => v.toFixed(1))}`);
});

test('voices with nothing left to ring are skipped (CPU) and come back on the next strike', () => {
  const r = run(Object.assign({}, dry, { decay: 0.5 }), 6, { events: [[0.02, { s1: 1, n1: 880 }], [5, { s1: 2 }]], probes: ['act1'], every: 441 });
  const at = t => r.probes[Math.round(t * 100)].act1;
  assert.ok(at(0.1) && !at(4.5) && at(5.05));
});
