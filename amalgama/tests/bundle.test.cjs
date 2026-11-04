// The embedded engine is a bundle (core + node, scripts/build.py). Check the built file on its own,
// from a directory that has no amalgama-core.js next to it: it loads, analyzes on worker threads
// started from itself, and answers the Max messages. Run scripts/build.py first.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const S = require('./synth.cjs');

test('built amalgama-node.js runs standalone (workers spawn from the bundle)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amalgama-bundle-'));
    try {
        const copy = path.join(dir, 'amalgama-node-test.js');
        fs.copyFileSync(path.join(__dirname, '..', 'device', 'amalgama-node.js'), copy);
        const src = fs.readFileSync(copy, 'utf8');
        assert.ok(/const AMALGAMA_CORE = \(function/.test(src));
        const N = require(copy);
        process.env.XDG_DATA_HOME = path.join(dir, 'appdata');
        S.writeWav16(path.join(dir, 'x.wav'), 44100 * 4, 2, 44100, S.speech(44100, 2));
        const info = N.readAudioInfo(path.join(dir, 'x.wav'));
        const r = await N.analyzeFile(path.join(dir, 'x.wav'), info);
        assert.strictEqual(r.nframes, Math.floor(44100 * 4 / 882) + 1);
        assert.ok(r.bands.some(v => v > -100));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
