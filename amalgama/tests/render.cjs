// Offline audition: real analysis + the real GenExpr (through the harness) -> a stereo WAV.
//   node tests/render.cjs <a.wav> <b.wav|-> [seconds] ['{"p_depth":1,"p_xover":1}']
// Writes tests/render-<timestamp>.wav (32-bit float). LR at 32 bands runs ~5x slower than real time
// in the harness; FFT mode is much faster. Inputs must be 44.1 kHz WAV/AIFF.
const fs = require('fs'), path = require('path');
const N = require('../src/amalgama-node.js');
const Core = require('../src/amalgama-core.js');
const G = require('./genharness.cjs');

async function load(file) {
    const info = N.readAudioInfo(file);
    if (!info) throw new Error('WAV / AIFF only: ' + file);
    if (info.sr !== 44100) throw new Error('44.1 kHz only in the offline render: ' + file);
    const r = await N.analyzeFile(file, info);
    const audio = G.buffer(info.frames, info.ch);
    const fd = fs.openSync(file, 'r');
    const tmp = new Float32Array(1 << 16);
    for (let c = 0; c < info.ch; c++) {
        // per channel: read the interleaved block and pick the channel
        for (let a = 0; a < info.frames; a += tmp.length) {
            const n = Math.min(tmp.length, info.frames - a), bps = info.bits / 8, stride = bps * info.ch;
            const b = Buffer.alloc(n * stride);
            fs.readSync(fd, b, 0, b.length, info.offset + a * stride);
            for (let i = 0; i < n; i++) {
                const o = i * stride + c * bps;
                let v;
                if (info.float) v = info.big ? b.readFloatBE(o) : b.readFloatLE(o);
                else if (info.bits === 16) v = (info.big ? b.readInt16BE(o) : b.readInt16LE(o)) / 32768;
                else if (info.bits === 24) v = (info.big ? b.readIntBE(o, 3) : b.readIntLE(o, 3)) / 8388608;
                else v = (info.big ? b.readInt32BE(o) : b.readInt32LE(o)) / 2147483648;
                audio.a[(a + i) * info.ch + c] = v;
            }
        }
    }
    fs.closeSync(fd);
    const d = new Float64Array((r.nframes + 1) * 32);
    for (let b = 0; b < 32; b++) d[b] = r.ltas.p50[b];
    for (let i = 0; i < r.nframes * 32; i++) d[32 + i] = Core.dequant(r.bands[i]);
    return { audio, frames: info.frames, nframes: r.nframes, hopMs: r.hopMs, desc: { n: d.length, c: 1, a: d } };
}

(async () => {
    const [fa, fb, secs, json] = process.argv.slice(2);
    if (!fa) { console.log('usage: node tests/render.cjs <a.wav> <b.wav|-> [seconds] [params json]'); process.exit(1); }
    const A = await load(fa), B = fb && fb !== '-' ? await load(fb) : null;
    const P = {};
    const BUF = { curves: G.buffer(128, 1, () => 1), stbuf: G.buffer(1024, 1), audioA: A.audio, descA: A.desc };
    Object.assign(P, { p_readyA: 1, p_srA: 44100, p_framesA: A.frames, p_dreadyA: 1, p_nfA: A.nframes, p_hopA: A.hopMs, p_runA: 1 });
    if (B) {
        BUF.audioB = B.audio; BUF.descB = B.desc;
        Object.assign(P, { p_readyB: 1, p_srB: 44100, p_framesB: B.frames, p_dreadyB: 1, p_nfB: B.nframes, p_hopB: B.hopMs, p_runB: 1 });
    }
    Object.assign(P, JSON.parse(json || '{}'));
    const h = G.make({ P, BUF, sr: 44100 });
    const n = Math.round((Number(secs) || 10) * 44100);
    const out = Buffer.alloc(44 + n * 8);
    out.write('RIFF', 0); out.writeUInt32LE(36 + n * 8, 4); out.write('WAVE', 8); out.write('fmt ', 12); out.writeUInt32LE(16, 16);
    out.writeUInt16LE(3, 20); out.writeUInt16LE(2, 22); out.writeUInt32LE(44100, 24); out.writeUInt32LE(44100 * 8, 28); out.writeUInt16LE(8, 32);
    out.writeUInt16LE(32, 34); out.write('data', 36); out.writeUInt32LE(n * 8, 40);
    const t0 = Date.now();
    for (let i = 0; i < n; i++) {
        const o = h.step(0, 0);
        out.writeFloatLE(o[0], 44 + i * 8); out.writeFloatLE(o[1], 48 + i * 8);
    }
    const file = path.join(__dirname, 'render-' + Date.now() + '.wav');
    fs.writeFileSync(file, out);
    console.log(`wrote ${file} (${(n / 44100).toFixed(1)} s in ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
})().catch(e => { console.error(e.message); process.exit(1); });
