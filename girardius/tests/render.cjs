// node tests/render.cjs [name] -- offline audition renders of the generated GenExpr into tests/renders/.
// These are the harness's approximation of gen~ (seeded noise, linear delay reads), for listening
// before loading Live; they are not native renders. Build first.
const path = require('path'), fs = require('fs');
const { run, stats, writeWav } = require('./harness.cjs');
const mtof = n => 440 * Math.pow(2, (n - 69) / 12);
let count = [0, 0, 0, 0];
const hit = (t, v, n, vel = 0.9, gate = 0) => { count[v - 1]++; return [t, { [`n${v}`]: mtof(n), [`v${v}`]: vel, [`s${v}`]: count[v - 1], [`g${v}`]: gate }]; };
const SCENES = {
  '01-great-bell': [24, { tower: 0.6, dstn: 0.25, decay: 30, warble: 0.5 }, [hit(0.1, 1, 36, 1)]],
  '02-rounds': [16, { tower: 0.55, dstn: 0.35, decay: 14 },
    [0, 1, 2, 3, 4, 5].flatMap(round => [60, 59, 57, 55].map((n, i) => hit(0.2 + round * 2.2 + i * 0.5, i + 1, n, 0.8)))],
  '03-toll': [24, { toll: 1, depth: 0.6, swrate: 0.33, tower: 0.7, dstn: 0.4, decay: 25 }, [hit(0.1, 1, 41, 0.9, 1), [20, { g1: 0 }]]],
  '04-profiles': [16, { tower: 0.35, decay: 10 }, [0, 1, 2, 3, 4, 5].flatMap(p => [[p * 2.6 + 0.05, { prof: p }], hit(p * 2.6 + 0.1, 1 + (p % 4), 55, 0.85)])],
  '05-zvon': [18, { prof: 2, tower: 0.5, dstn: 0.2, warble: 0.7, hard: 0.8, clang: 0.6 },
    [hit(0.1, 1, 38, 1), hit(1.0, 2, 62, 0.7), hit(1.4, 3, 66, 0.6), hit(1.8, 4, 69, 0.6), hit(2.2, 2, 62, 0.7), hit(2.6, 3, 66, 0.6), hit(4.5, 1, 38, 1)]],
  '06-across-the-valley': [20, { dstn: 1, tower: 0.85, decay: 30 }, [hit(0.1, 1, 43, 1), hit(3.1, 2, 38, 1)]],
  '07-temple-bloom': [30, { prof: 3, bloom: 0.85, warble: 0.9, decay: 50, hard: 0.2, clang: 0.1, tower: 0.5 }, [hit(0.1, 1, 33, 1)]],
  '08-tubular': [12, { prof: 5, hard: 0.85, clang: 0.4, tower: 0.4, decay: 8 }, [67, 64, 60, 55, 60, 64, 67, 72].map((n, i) => hit(0.1 + i * 0.6, 1 + (i % 4), n, 0.8))],
};
const dir = path.join(__dirname, 'renders'); fs.mkdirSync(dir, { recursive: true });
for (const [name, [secs, params, events]] of Object.entries(SCENES)) {
  if (process.argv[2] && !name.startsWith(process.argv[2])) continue;
  count = [0, 0, 0, 0];
  const t0 = Date.now(), r = run(params, secs, { events }), s = stats(r.out);
  writeWav(path.join(dir, name + '.wav'), r.out, r.sr);
  console.log(name.padEnd(22), `rms ${s.rmsDb.toFixed(1)} dB  peak ${s.peakDb.toFixed(1)} dB  side ${s.sideDb.toFixed(1)} dB  ${s.nan ? 'NAN ' : ''}(${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}
