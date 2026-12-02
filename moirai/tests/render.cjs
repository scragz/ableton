// node tests/render.cjs -- offline audition WAVs into tests/renders/ (build first). The harness, not Max:
// listen for the shape of the thing, not for Live's exact sound.
const fs = require('fs'), path = require('path');
const { run, stats, writeWav, tones } = require('./harness.cjs');
const dir = path.join(__dirname, 'renders');
fs.mkdirSync(dir, { recursive: true });
if (!fs.existsSync(path.join(dir, '.gitignore'))) fs.writeFileSync(path.join(dir, '.gitignore'), '*.wav\n*.png\n');
const cases = {
  'defaults': [{}, 45],
  'ring': [{ scl: 0.6, sla: 0.6, sac: 0.6, a_intk: 0, c_per: 0.8, l_per: 0.8, a_per: 0.8 }, 45],
  'disintegration': [{ c_per: 1, c_age: 0.8, c_drv: 0.5, c_len: 4000, c_scan: 0, scl: 0, sla: 0, l_lvl: -70, a_lvl: -70,
    _events: [[8, { c_intk: 0 }]] }, 50],
  'shears': [{ a_shr: 0.8, a_smod: 4, a_cut: 1 / 16, c_lvl: -70, l_lvl: -12, dry: -70 }, 40],
  'tape-stop': [{ c_iner: 2, _events: [[20, { c_stop: 1, l_stop: 1, a_stop: 1 }], [28, { c_stop: 0, l_stop: 0, a_stop: 0 }]] }, 36],
};
for (const [name, [p, secs]] of Object.entries(cases)) {
  const r = run(p, secs, { source: tones(8), events: p._events || [] }), s = stats(r.out);
  writeWav(path.join(dir, name + '.wav'), r.out, r.sr);
  console.log(name.padEnd(16), 'rms', s.rmsDb.toFixed(1), 'peak', s.peakDb.toFixed(1), 'nan', s.nan);
}
