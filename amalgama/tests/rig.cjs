// Test rig: synthetic files -> real analysis (src/amalgama-node.js) -> gen~ buffers, plus a harnessed
// gen~ instance wired the way the device wires it (params, curves, state buffer).
const fs = require('fs'), os = require('os'), path = require('path');
const G = require('./genharness.cjs');
const N = require('../src/amalgama-node.js');
const Core = require('../src/amalgama-core.js');
const S = require('./synth.cjs');

const SR = 44100;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amalgama-rig-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const cache = {};

// Analyze a signal (fn(i, c)), return { audio: gen buffer, desc: gen buffer, core: core descriptor, frames }.
async function source(name, seconds, ch, fn) {
    const key = name + ':' + seconds + ':' + ch;
    if (cache[key]) return cache[key];
    const file = path.join(dir, name + '.wav');
    const frames = Math.round(seconds * SR);
    S.writeWavF32(file, frames, ch, SR, fn);
    const info = N.readAudioInfo(file);
    const r = await N.analyzeFile(file, info);
    const audio = G.buffer(frames, ch);
    const raw = fs.readFileSync(file);
    for (let i = 0; i < frames * ch; i++) audio.a[i] = raw.readFloatLE(info.offset + 4 * i);
    const d = new Float64Array((r.nframes + 1) * 32);
    for (let b = 0; b < 32; b++) d[b] = r.ltas.p50[b];
    for (let i = 0; i < r.nframes * 32; i++) d[32 + i] = Core.dequant(r.bands[i]);
    const out = {
        audio, frames, nframes: r.nframes, hopMs: r.hopMs,
        desc: { n: d.length, c: 1, a: d },
        core: { bands: r.bands, nframes: r.nframes, hopMs: r.hopMs, ltas: Float64Array.from(r.ltas.p50), quantized: true }
    };
    cache[key] = out;
    return out;
}

function curvesBuf(vals) {
    const b = G.buffer(128, 1);
    for (let i = 0; i < 128; i++) b.a[i] = typeof vals === 'function' ? vals(i) : (vals === undefined ? 1 : vals);
    return b;
}

// opts: { A, B: sources (or null), P: param overrides, curves }
function rig(opts) {
    const P = Object.assign({}, opts.P || {});
    const BUF = { curves: curvesBuf(opts.curves), stbuf: G.buffer(1024, 1) };
    for (const s of ['A', 'B']) {
        const src = opts[s];
        if (!src) continue;
        BUF['audio' + s] = src.audio;
        BUF['desc' + s] = src.desc;
        Object.assign(P, {
            ['p_ready' + s]: 1, ['p_sr' + s]: SR, ['p_frames' + s]: src.frames, ['p_dready' + s]: 1, ['p_nf' + s]: src.nframes,
            ['p_hop' + s]: src.hopMs, ['p_run' + s]: 1, ['p_ch' + s]: src.audio.c
        }, opts.P || {});
    }
    const h = G.make({ P, BUF, sr: SR });
    return {
        h, P, BUF,
        // run n samples; inputs(i) -> [in1..in10]; returns outs as arrays
        run(n, inputs, each) {
            const L = new Float64Array(n), R = new Float64Array(n), C = [new Float64Array(n), new Float64Array(n), new Float64Array(n), new Float64Array(n)];
            for (let i = 0; i < n; i++) {
                const ins = inputs ? inputs(i) : null;
                const o = ins ? h.step(...ins) : h.step(0, 0);
                L[i] = o[0]; R[i] = o[1]; C[0][i] = o[2]; C[1][i] = o[3]; C[2][i] = o[4]; C[3][i] = o[5];
                if (each) each(i, o);
            }
            return { L, R, C };
        },
        state(i) { return BUF.stbuf.a[i]; }
    };
}

function rms(a, from, to) { let s = 0; from = from || 0; to = to || a.length; for (let i = from; i < to; i++) s += a[i] * a[i]; return Math.sqrt(s / Math.max(1, to - from)); }
function db(x) { return 20 * Math.log10(Math.max(1e-30, x)); }

module.exports = { SR, source, rig, curvesBuf, rms, db, S, Core, G };
