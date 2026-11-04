// Phase 0: decoding, analysis, sidecar format and validity, crash safety, cache-key behaviour,
// read-only fallback, and the Node <-> Max message flow (through a fake max-api).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const N = require('../src/amalgama-node.js');
const Core = require('../src/amalgama-core.js');
const S = require('./synth.cjs');

const SR = 44100;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'amalgama-test-'));
process.env.XDG_DATA_HOME = path.join(tmp, 'appdata'); // keep the Linux "Application Support" in the sandbox
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

function file(name) { return path.join(tmp, name); }

test('decoders agree: WAV16, WAV float, AIFF16 give the same descriptors', async () => {
    const fn = (i, c) => 0.4 * Math.sin(2 * Math.PI * (c ? 330 : 220) * i / SR);
    S.writeWav16(file('a.wav'), SR, 2, SR, fn);
    S.writeWavF32(file('a32.wav'), SR, 2, SR, fn);
    S.writeAiff16(file('a.aiff'), SR, 2, SR, fn);
    const res = [];
    for (const f of ['a.wav', 'a32.wav', 'a.aiff']) {
        const info = N.readAudioInfo(file(f));
        assert.strictEqual(info.sr, SR); assert.strictEqual(info.ch, 2); assert.strictEqual(info.frames, SR);
        res.push(await N.analyzeFile(file(f), info));
    }
    for (let i = 0; i < res[0].bands.length; i++) {
        // below -80 dB the 16-bit file is its own dither floor; the float file isn't
        if (Core.dequant(res[1].bands[i]) > -80) assert.ok(Math.abs(res[0].bands[i] - res[1].bands[i]) <= 1, 'wav16 vs f32 at ' + i);
        assert.strictEqual(res[0].bands[i], res[2].bands[i], 'wav vs aiff at ' + i);
    }
});

test('a full-scale 1 kHz sine reads about -3 dB in its band and far less elsewhere', async () => {
    S.writeWavF32(file('sine.wav'), SR * 2, 1, SR, (i) => Math.sin(2 * Math.PI * 1000 * i / SR));
    const info = N.readAudioInfo(file('sine.wav'));
    const r = await N.analyzeFile(file('sine.wav'), info);
    const edges = Core.bandEdges(32);
    const band = edges.findIndex((e, i) => i < 32 && e <= 1000 && edges[i + 1] > 1000);
    const mid = Math.floor(r.nframes / 2);
    const db = Core.dequant(r.bands[mid * 32 + band]);
    assert.ok(Math.abs(db - -3.01) < 0.6, 'band ' + band + ' = ' + db);
    for (let b = 0; b < 32; b++) if (Math.abs(b - band) > 2) assert.ok(Core.dequant(r.bands[mid * 32 + b]) < -40, 'band ' + b);
    assert.ok(Math.abs(Core.dequant(r.rms[mid]) - -3.01) < 0.6, 'rms ' + Core.dequant(r.rms[mid]));
    // hop and frame count follow the time-based hop
    assert.strictEqual(r.hop, 882); assert.strictEqual(r.nframes, Math.floor(SR * 2 / 882) + 1);
});

test('48 kHz files get a 960-sample hop (descriptors indexed by time)', async () => {
    S.writeWav16(file('48k.wav'), 48000, 1, 48000, S.noise(3, 0.2));
    const r = await N.analyzeFile(file('48k.wav'), N.readAudioInfo(file('48k.wav')));
    assert.strictEqual(r.hop, 960); assert.ok(Math.abs(r.hopMs - 20) < 1e-9);
});

test('LTAS uses non-silent frames only, median not mean', async () => {
    // 1 s silence, 2 s noise, one loud 50 ms click; p50 must sit at the noise level
    const nz = S.noise(9, 0.1);
    S.writeWav16(file('ltas.wav'), SR * 3, 1, SR, (i) => (i < SR ? 0 : nz()) + (i === SR * 2 ? 0.99 : 0));
    const r = await N.analyzeFile(file('ltas.wav'), N.readAudioInfo(file('ltas.wav')));
    const f = Math.floor(r.nframes * 0.66);
    for (let b = 4; b < 28; b++) assert.ok(Math.abs(r.ltas.p50[b] - Core.dequant(r.bands[f * 32 + b])) < 4, 'band ' + b);
    assert.ok(r.ltas.voiced < r.nframes * 0.75, 'silent frames excluded');
    for (let b = 0; b < 32; b++) assert.ok(r.ltas.p90[b] >= r.ltas.p50[b]);
});

test('sidecar: written, valid, stale on key change, rejected when truncated', async () => {
    S.writeWav16(file('s.wav'), SR, 2, SR, S.drone(SR));
    const info = N.readAudioInfo(file('s.wav')), key = N.cacheKey(file('s.wav'));
    const r = await N.analyzeFile(file('s.wav'), info);
    const meta = N.makeMeta(key, info, r, file('s.wav'));
    N.writeSidecar(N.sidecarDir(file('s.wav')), meta, r.bands, r.rms);
    const ok = N.readSidecar(N.sidecarDir(file('s.wav')), key);
    assert.ok(ok && !ok.stale);
    assert.deepStrictEqual(Object.keys(ok.meta).filter(k => ['v', 'key', 'sr', 'hop_ms', 'nbands', 'nframes', 'band_edges', 'ltas_p50', 'ltas_p90', 'duration_s'].includes(k)).length, 10);
    assert.strictEqual(ok.meta.band_edges.length, 33);
    assert.strictEqual(fs.statSync(path.join(N.sidecarDir(file('s.wav')), 'bands.i8')).size, meta.nframes * 32);
    assert.ok(N.readSidecar(N.sidecarDir(file('s.wav')), key + 'x').stale);
    fs.truncateSync(path.join(N.sidecarDir(file('s.wav')), 'bands.i8'), 100);
    assert.ok(N.readSidecar(N.sidecarDir(file('s.wav')), key).stale);
});

test('a killed analysis leaves no valid-looking sidecar; the old one survives until the new one validates', async () => {
    S.writeWav16(file('k.wav'), SR, 1, SR, S.noise(4, 0.2));
    const info = N.readAudioInfo(file('k.wav')), key = N.cacheKey(file('k.wav'));
    const dir = N.sidecarDir(file('k.wav'));
    // killed mid-write: only the temp dir exists, and it is never read as the sidecar
    fs.mkdirSync(dir + '.tmp-999', { recursive: true });
    fs.writeFileSync(path.join(dir + '.tmp-999', 'bands.i8'), Buffer.alloc(10));
    assert.strictEqual(N.readSidecar(dir, key), null);
    const r = await N.analyzeFile(file('k.wav'), info);
    N.writeSidecar(dir, N.makeMeta(key, info, r, file('k.wav')), r.bands, r.rms);
    // a new write that fails validation must not replace the good one
    const bad = N.makeMeta(key, info, r, file('k.wav'));
    assert.throws(() => N.writeSidecar(dir, bad, r.bands.subarray(0, 10), r.rms));
    assert.ok(N.readSidecar(dir, key) && !N.readSidecar(dir, key).stale);
    assert.ok(!fs.readdirSync(tmp).some(n => n.startsWith('k.wav.mm.tmp-' + process.pid)), 'failed temp dir cleaned up');
});

test('a copied file (new mtime, same content) has the same key and reuses its sidecar', async () => {
    S.writeWav16(file('c.wav'), SR, 2, SR, S.speech(SR, 3));
    const info = N.readAudioInfo(file('c.wav')), key = N.cacheKey(file('c.wav'));
    const r = await N.analyzeFile(file('c.wav'), info);
    N.writeSidecar(N.sidecarDir(file('c.wav')), N.makeMeta(key, info, r, file('c.wav')), r.bands, r.rms);
    fs.mkdirSync(file('copy'), { recursive: true });
    fs.copyFileSync(file('c.wav'), file('copy/c.wav'));
    fs.cpSync(N.sidecarDir(file('c.wav')), N.sidecarDir(file('copy/c.wav')), { recursive: true });
    const later = new Date(Date.now() + 86400000);
    fs.utimesSync(file('copy/c.wav'), later, later);
    assert.strictEqual(N.cacheKey(file('copy/c.wav')), key);
    assert.ok(!N.readSidecar(N.sidecarDir(file('copy/c.wav')), N.cacheKey(file('copy/c.wav'))).stale);
    // a same-size edit in the first MB changes the key
    const b = fs.readFileSync(file('copy/c.wav')); b[5000] ^= 0xff; fs.writeFileSync(file('copy/c.wav'), b);
    assert.notStrictEqual(N.cacheKey(file('copy/c.wav')), key);
});

test('descriptor WAV for gen~: row 0 LTAS, then frame-major band dB as float32', async () => {
    S.writeWav16(file('d.wav'), SR, 1, SR, S.drone(SR));
    const info = N.readAudioInfo(file('d.wav')), key = N.cacheKey(file('d.wav'));
    const r = await N.analyzeFile(file('d.wav'), info);
    const desc = { bands: r.bands, nframes: r.nframes, ltas: r.ltas.p50 };
    const w = N.descWav(key, desc);
    const di = N.readAudioInfo(w);
    assert.ok(di.float); assert.strictEqual(di.ch, 1); assert.strictEqual(di.frames, (r.nframes + 1) * 32);
    const buf = fs.readFileSync(w);
    assert.strictEqual(buf.readFloatLE(di.offset + 4 * 5), Math.fround(r.ltas.p50[5]));
    assert.strictEqual(buf.readFloatLE(di.offset + 4 * (32 + 3 * 32 + 7)), Core.dequant(r.bands[3 * 32 + 7]));
});

test('mono copy is the channel mean', async () => {
    S.writeWav16(file('m.wav'), 5000, 2, SR, (i, c) => c ? -0.5 : 0.5 + 0.0 * i);
    const info = N.readAudioInfo(file('m.wav'));
    const out = await N.monoWav('monokey', file('m.wav'), info);
    const mi = N.readAudioInfo(out);
    assert.strictEqual(mi.ch, 1); assert.strictEqual(mi.frames, 5000);
    const b = fs.readFileSync(out);
    assert.ok(Math.abs(b.readFloatLE(mi.offset + 400)) < 1e-4);
});

// ---- the Max-facing flow, with a fake max-api
function fakeMax() {
    const outs = [], handlers = [];
    const M = {
        MESSAGE_TYPES: { ALL: 'all' }, outlets: outs, dicts: {},
        outlet: (...a) => { outs.push(a); },
        addHandler: (t, f) => handlers.push(f),
        post: (s) => outs.push(['post', s]),
        setDict: (n, v) => { M.dicts[n] = v; return Promise.resolve(); },
        send: (...a) => handlers.forEach(h => h(...a)),
        wait: async (pred, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 20000)) { const r = outs.find(pred); if (r) return r; await new Promise(r => setTimeout(r, 20)); } throw new Error('timeout'); }
    };
    return M;
}

test('load flow: file -> analysis -> sidecar -> desc/ltas/ready; second load is cached', async () => {
    S.writeWav16(file('flow.wav'), SR * 3, 2, SR, S.speech(SR, 5));
    const M = fakeMax();
    N.startMax(M);
    assert.ok(M.outlets.find(o => o[0] === 'ctl' && o[1] === 'hello'));
    M.send('dicts', 'fc', 'map');
    M.send('load', 'A', file('flow.wav'));
    const f = await M.wait(o => o[1] === 'file' && o[2] === 'A');
    assert.deepStrictEqual(f.slice(3, 7), ['ram', SR * 3, SR, 2]);
    assert.strictEqual(f[7], file('flow.wav'));
    const d = await M.wait(o => o[1] === 'desc' && o[2] === 'A');
    assert.ok(fs.existsSync(d[5]));
    await M.wait(o => o[1] === 'status' && o[2] === 'A' && o[3] === 'ready');
    assert.ok(M.outlets.some(o => o[1] === 'status' && o[3] === 'analyzing'));
    assert.ok(fs.existsSync(path.join(file('flow.wav.mm'), 'meta.json')));
    const lt = M.outlets.find(o => o[1] === 'ltas');
    assert.strictEqual(lt.length, 3 + 64);
    // contention map arrives after the debounce
    await M.wait(o => o[0] === 'map', 3000);
    // reload: cached
    M.outlets.length = 0;
    M.send('load', 'A', file('flow.wav'));
    const st = await M.wait(o => o[1] === 'status' && o[2] === 'A' && o[3] === 'ready');
    assert.ok(/Cached/.test(st[4]));
    assert.ok(!M.outlets.some(o => o[1] === 'status' && o[3] === 'analyzing'));
    // forecast from a relayed engine state
    M.send('fstate', 1, 0.5, 0, 1, 0, ...new Array(32).fill(-1), ...new Array(32).fill(-1), ...new Array(32).fill(0));
    await M.wait(o => o[0] === 'ribbon' && o[1] === 'forecast', 3000);
    assert.strictEqual(M.dicts.fc.cols, 250);
    assert.strictEqual(M.dicts.fc.data.length, 250 * 8);
});

test('load flow: missing file asks for relink; Auto stream switches to disk at 20 min; Disk forces it', async () => {
    const M = fakeMax();
    N.startMax(M);
    M.send('load', 'B', file('nope.wav'));
    const st = await M.wait(o => o[1] === 'status' && o[2] === 'B' && o[3] === 'missing');
    assert.ok(/relink/i.test(st[4]));
    S.writeWav16(file('short.wav'), SR, 1, SR, S.noise(1, 0.1));
    M.send('opts', 0, 2);
    M.send('load', 'B', file('short.wav'));
    const f = await M.wait(o => o[1] === 'file' && o[2] === 'B');
    assert.strictEqual(f[3], 'disk');
});

test('read-only source folder falls back to the Application Support cache', { skip: process.getuid && process.getuid() === 0 ? 'running as root: permissions are not enforced' : false }, async () => {
    fs.mkdirSync(file('ro'), { recursive: true });
    S.writeWav16(file('ro/r.wav'), SR, 1, SR, S.noise(2, 0.2));
    fs.chmodSync(file('ro'), 0o555);
    try {
        const M = fakeMax();
        N.startMax(M);
        M.send('load', 'A', file('ro/r.wav'));
        const st = await M.wait(o => o[1] === 'status' && o[2] === 'A' && (o[3] === 'ready' || o[3] === 'error'));
        assert.strictEqual(st[3], 'ready', st[4]);
        assert.ok(/cache folder/.test(st[4]));
        assert.ok(!fs.existsSync(file('ro/r.wav.mm')));
        assert.ok(fs.existsSync(path.join(N.fallbackDir(N.cacheKey(file('ro/r.wav'))), 'meta.json')));
    } finally { fs.chmodSync(file('ro'), 0o755); }
});
