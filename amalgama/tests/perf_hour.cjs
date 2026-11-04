// Phase 0 timing gate: analyze a long WAV (spec: 60 min in under 60 s on an M-series Mac), write the
// sidecar to a temp dir (never next to the source), print timing, then check the descriptors against
// the numpy reference (tests/descriptors_ref.py, sampled frames).
//   node tests/perf_hour.cjs <long.wav>
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const N = require('../src/amalgama-node.js');

(async () => {
    const file = process.argv[2];
    if (!file) { console.log('usage: node tests/perf_hour.cjs <long.wav>'); process.exit(1); }
    const info = N.readAudioInfo(file);
    const t0 = Date.now();
    const key = N.cacheKey(file);
    const tKey = Date.now() - t0;
    const r = await N.analyzeFile(file, info);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amalgama-perf-'));
    const side = path.join(dir, 'side.mm');
    N.writeSidecar(side, N.makeMeta(key, info, r, file), r.bands, r.rms);
    const total = (Date.now() - t0) / 1000;
    const mins = info.frames / info.sr / 60;
    console.log(`${path.basename(file)}: ${mins.toFixed(1)} min, ${info.ch} ch, ${info.bits}-bit, ${r.nframes} frames`);
    console.log(`key ${tKey} ms, analysis ${r.seconds.toFixed(1)} s on ${Math.max(1, Math.min(8, os.cpus().length - 1))} workers, total ${total.toFixed(1)} s`);
    console.log(`sidecar ${(fs.statSync(path.join(side, 'bands.i8')).size / 1048576).toFixed(2)} MB bands + ${(fs.statSync(path.join(side, 'rms.i8')).size / 1048576).toFixed(2)} MB rms`);
    console.log(`scaled to 60 min: ${(r.seconds * 60 / mins).toFixed(1)} s (gate: < 60 s)`);
    if (info.bits === 16 && !info.float) {
        const ref = cp.spawnSync('python3', [path.join(__dirname, 'descriptors_ref.py'), file, side], { encoding: 'utf8' });
        process.stdout.write((ref.stdout || '') + (ref.stderr || ''));
        if (ref.status !== 0) console.log('reference check failed (status ' + ref.status + (ref.signal ? ', ' + ref.signal : '') + ')');
    }
    fs.rmSync(dir, { recursive: true, force: true });
})();
