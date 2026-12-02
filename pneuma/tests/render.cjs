// node tests/render.cjs [name] -- offline audition renders of the generated GenExpr into tests/renders/.
// These are the harness's approximation of gen~ (seeded noise, linear delay reads), for listening
// before loading Live; they are not native renders. Build first.
const path = require('path'), fs = require('fs');
const { run, stats, writeWav } = require('./harness.cjs');
const mtof = n => 440 * Math.pow(2, (n - 69) / 12);
const chord = (t, notes, on = 1) => [t, Object.assign({ kany: on, bvel: 0.8 }, ...notes.map((n, i) => ({ [`fq${i + 1}`]: mtof(n), [`k${i + 1}`]: on })))];
const SCENES = {
  '01-defaults': [16, {}, []],
  '02-night-wind': [24, { alv: 0.9, acol: -0.6, agust: 0.9, agr: 0.1, blv: 0, hlv: 0.2, hdust: 0.05, samt: 0.6 }, []],
  '03-breathing-room': [24, { alv: 0.35, hlv: 0.15, blv: 0.85, brate: 9, bvow: 0.5, brasp: 0.2, samt: 0.45 }, []],
  '04-tape-and-dust': [16, { alv: 0.3, acol: 0.4, agust: 0.1, hlv: 0.8, htone: 3500, hflut: 0.6, hdust: 0.55, blv: 0, samt: 0.15 }, []],
  '05-keys': [20, { bmode: 1, alv: 0.25, hlv: 0.1, blv: 0.9, brate: 16, bvary: 0.5, samt: 0.5 },
    [chord(0.5, [48]), chord(4.5, [48], 0), [6, { bvel: 0.4 }], chord(8, [55]), chord(13, [55], 0)]],
  '06-wind-harp': [24, { alv: 0.9, agust: 0.8, agr: 0.2, acol: 0.1, blv: 0.4, hlv: 0.1, ramt: 0.85, rfoc: 0.75, rring: 4, samt: 0.7 },
    [chord(1, [45, 52, 57, 64]), chord(10, [45, 52, 57, 64], 0), chord(11, [41, 48, 53, 60]), chord(19, [41, 48, 53, 60], 0)]],
  '07-vowels': [24, { alv: 0.1, hlv: 0.05, blv: 1, brate: 12, bvary: 0, bvow: 0, samt: 0.3 },
    [0, 0.25, 0.5, 0.75, 1].map((bvow, i) => [i * 5 + 0.1, { bvow }])],
};
const dir = path.join(__dirname, 'renders'); fs.mkdirSync(dir, { recursive: true });
for (const [name, [secs, params, events]] of Object.entries(SCENES)) {
  if (process.argv[2] && !name.startsWith(process.argv[2])) continue;
  const t0 = Date.now(), r = run(params, secs, { events }), s = stats(r.out);
  writeWav(path.join(dir, name + '.wav'), r.out, r.sr);
  console.log(name.padEnd(20), `rms ${s.rmsDb.toFixed(1)} dB  peak ${s.peakDb.toFixed(1)} dB  side ${s.sideDb.toFixed(1)} dB  ${s.nan ? 'NAN ' : ''}(${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}
