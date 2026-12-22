// Amalgama Node engine (Node for Max). Everything slow lives here; nothing touches audio being played.
//
//   - decode (WAV / RF64 / AIFF / AIFC natively; anything else through ffmpeg, or afconvert on macOS)
//   - analysis on worker threads: mono sum, 4096 Hann, 20 ms hop, 32 ERB bands 40 Hz - 16 kHz,
//     int8 0.5 dB, broadband frame RMS, LTAS p50 / p90 over non-silent frames
//   - the `<file>.mm/` sidecar (meta.json, bands.i8, rms.i8), keyed by size + xxh64 of the first
//     and last MB, written to a temp dir and renamed into place; Application Support fallback
//   - descriptor hand-off to gen~ (a float32 WAV that buffer~ `replace`s), mono copies for Mono mode
//   - ribbon forecast and whole-file contention map, using the shared engine core
//
// The build prepends src/amalgama-core.js as AMALGAMA_CORE, so the frozen device carries one file.
// This same file is also the worker script (worker_threads) and, under node --test, a module.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
/* global AMALGAMA_CORE */
const Core = (typeof AMALGAMA_CORE !== 'undefined') ? AMALGAMA_CORE : require('./amalgama-core.js');

const SCHEMA = 1;
const NFFT = 4096;
const HOP_MS = 20;
const NB = 32;
const SILENT_DB = -70;          // frame RMS gate for LTAS
const STREAM_AUTO_S = 20 * 60;  // Auto stream mode at or above 20 min
const RAM_WARN = 2 * 1024 * 1024 * 1024;
const APP = 'Amalgama';

// ---------------------------------------------------------------- xxh64 (BigInt; ~2 MB per file)
const M64 = (1n << 64n) - 1n;
const P1 = 11400714785074694791n, P2 = 14029467366897019727n, P3 = 1609587929392839161n,
    P4 = 9650029242287828579n, P5 = 2870177450012600261n;
const rotl = (x, r) => ((x << BigInt(r)) | (x >> BigInt(64 - r))) & M64;
const xround = (acc, inp) => (rotl((acc + inp * P2) & M64, 31) * P1) & M64;
const xmerge = (acc, v) => ((((acc ^ xround(0n, v)) & M64) * P1 + P4) & M64);
function xxh64(buf, seed) {
    seed = BigInt(seed || 0);
    const len = buf.length;
    let p = 0, h;
    if (len >= 32) {
        let v1 = (seed + P1 + P2) & M64, v2 = (seed + P2) & M64, v3 = seed & M64, v4 = (seed - P1) & M64;
        const lim = len - 32;
        while (p <= lim) {
            v1 = xround(v1, buf.readBigUInt64LE(p)); v2 = xround(v2, buf.readBigUInt64LE(p + 8));
            v3 = xround(v3, buf.readBigUInt64LE(p + 16)); v4 = xround(v4, buf.readBigUInt64LE(p + 24));
            p += 32;
        }
        h = (rotl(v1, 1) + rotl(v2, 7) + rotl(v3, 12) + rotl(v4, 18)) & M64;
        h = xmerge(h, v1); h = xmerge(h, v2); h = xmerge(h, v3); h = xmerge(h, v4);
    } else h = (seed + P5) & M64;
    h = (h + BigInt(len)) & M64;
    while (p + 8 <= len) {
        h ^= xround(0n, buf.readBigUInt64LE(p));
        h = (rotl(h, 27) * P1 + P4) & M64;
        p += 8;
    }
    if (p + 4 <= len) {
        h ^= (BigInt(buf.readUInt32LE(p)) * P1) & M64;
        h = (rotl(h, 23) * P2 + P3) & M64;
        p += 4;
    }
    while (p < len) {
        h ^= (BigInt(buf[p]) * P5) & M64;
        h = (rotl(h, 11) * P1) & M64;
        p++;
    }
    h ^= h >> 33n; h = (h * P2) & M64; h ^= h >> 29n; h = (h * P3) & M64; h ^= h >> 32n;
    return h.toString(16).padStart(16, '0');
}

// Cache key: size + xxh64 of the first and last MB. Mtime is deliberately not part of it.
function cacheKey(file) {
    const st = fs.statSync(file), n = Math.min(1 << 20, st.size);
    const fd = fs.openSync(file, 'r');
    try {
        const a = Buffer.alloc(n), b = Buffer.alloc(n);
        fs.readSync(fd, a, 0, n, 0);
        fs.readSync(fd, b, 0, n, Math.max(0, st.size - n));
        return st.size.toString(16) + '-' + xxh64(a) + xxh64(b);
    } finally { fs.closeSync(fd); }
}

// ---------------------------------------------------------------- audio files
function readAudioInfo(file) {
    const fd = fs.openSync(file, 'r');
    try {
        const st = fs.fstatSync(fd);
        const head = Buffer.alloc(12);
        fs.readSync(fd, head, 0, 12, 0);
        const id = head.toString('ascii', 0, 4), form = head.toString('ascii', 8, 12);
        if ((id === 'RIFF' || id === 'RF64') && form === 'WAVE') return wavInfo(fd, st.size, id === 'RF64');
        if (id === 'FORM' && (form === 'AIFF' || form === 'AIFC')) return aiffInfo(fd, st.size, form === 'AIFC');
        return null;
    } finally { fs.closeSync(fd); }
}
function chunks(fd, size, start, big) {
    const out = [], h = Buffer.alloc(8);
    let pos = start;
    while (pos + 8 <= size) {
        fs.readSync(fd, h, 0, 8, pos);
        const id = h.toString('ascii', 0, 4);
        let len = big ? h.readUInt32BE(4) : h.readUInt32LE(4);
        out.push({ id, pos: pos + 8, len });
        if (id === 'data' || id === 'SSND') { if (len === 0xffffffff || pos + 8 + len > size) len = size - pos - 8; out[out.length - 1].len = len; }
        pos += 8 + len + (len & 1);
    }
    return out;
}
function wavInfo(fd, size, rf64) {
    const list = chunks(fd, size, 12, false);
    const fmt = list.find(c => c.id === 'fmt '), data = list.find(c => c.id === 'data');
    if (!fmt || !data) throw new Error('WAV without fmt/data chunk');
    const b = Buffer.alloc(Math.min(fmt.len, 40));
    fs.readSync(fd, b, 0, b.length, fmt.pos);
    let tag = b.readUInt16LE(0);
    const ch = b.readUInt16LE(2), sr = b.readUInt32LE(4), bits = b.readUInt16LE(14);
    if (tag === 0xfffe && b.length >= 26) tag = b.readUInt16LE(24);
    let dataLen = data.len;
    if (rf64) {
        const ds = list.find(c => c.id === 'ds64');
        if (ds) { const d = Buffer.alloc(16); fs.readSync(fd, d, 0, 16, ds.pos); dataLen = Number(d.readBigUInt64LE(8)); }
    }
    dataLen = Math.min(dataLen, size - data.pos);
    if (tag !== 1 && tag !== 3) throw new Error('Unsupported WAV encoding (' + tag + ')');
    if (tag === 3 && bits !== 32 && bits !== 64) throw new Error('Unsupported float WAV (' + bits + ' bit)');
    if (tag === 1 && [8, 16, 24, 32].indexOf(bits) < 0) throw new Error('Unsupported WAV bit depth ' + bits);
    return { format: 'wav', sr, ch, bits, float: tag === 3, big: false, offset: data.pos, frames: Math.floor(dataLen / ((bits / 8) * ch)) };
}
function ext80(b, o) {
    const exp = ((b[o] & 0x7f) << 8) | b[o + 1];
    const hi = b.readUInt32BE(o + 2), lo = b.readUInt32BE(o + 6);
    if (exp === 0 && hi === 0 && lo === 0) return 0;
    return (hi * Math.pow(2, exp - 16383 - 31) + lo * Math.pow(2, exp - 16383 - 63)) * ((b[o] & 0x80) ? -1 : 1);
}
function aiffInfo(fd, size, aifc) {
    const list = chunks(fd, size, 12, true);
    const comm = list.find(c => c.id === 'COMM'), ssnd = list.find(c => c.id === 'SSND');
    if (!comm || !ssnd) throw new Error('AIFF without COMM/SSND chunk');
    const b = Buffer.alloc(Math.min(comm.len, 26));
    fs.readSync(fd, b, 0, b.length, comm.pos);
    const ch = b.readUInt16BE(0), frames = b.readUInt32BE(2), bits = b.readUInt16BE(6), sr = Math.round(ext80(b, 8));
    let float = false, big = true;
    if (aifc) {
        const c = b.toString('ascii', 18, 22);
        if (c === 'sowt') big = false;
        else if (c === 'fl32' || c === 'FL32' || c === 'fl64' || c === 'FL64') float = true;
        else if (c !== 'NONE' && c !== 'twos') throw new Error('Unsupported AIFC compression ' + c);
    }
    const off = Buffer.alloc(4);
    fs.readSync(fd, off, 0, 4, ssnd.pos);
    const avail = Math.floor((ssnd.len - 8 - off.readUInt32BE(0)) / ((bits / 8) * ch));
    return { format: aifc ? 'aifc' : 'aiff', sr, ch, bits, float, big, offset: ssnd.pos + 8 + off.readUInt32BE(0), frames: Math.min(frames, avail) };
}
function readSample(b, o, info) {
    if (info.float) {
        if (info.bits === 32) return info.big ? b.readFloatBE(o) : b.readFloatLE(o);
        return info.big ? b.readDoubleBE(o) : b.readDoubleLE(o);
    }
    switch (info.bits) {
        case 8: return info.format === 'wav' ? (b[o] - 128) / 128 : b.readInt8(o) / 128;
        case 16: return (info.big ? b.readInt16BE(o) : b.readInt16LE(o)) / 32768;
        case 24: return (info.big ? b.readIntBE(o, 3) : b.readIntLE(o, 3)) / 8388608;
        case 32: return (info.big ? b.readInt32BE(o) : b.readInt32LE(o)) / 2147483648;
    }
    throw new Error('Unsupported bit depth ' + info.bits);
}
// Mono sum of sample frames [s0, s1) into dst (zero outside the file). Reuses `scratch` when big enough.
function readMono(fd, info, s0, s1, dst, scratch) {
    dst.fill(0, 0, s1 - s0);
    const a = Math.max(0, s0), e = Math.min(info.frames, s1);
    if (e <= a) return scratch;
    const bps = info.bits / 8, stride = bps * info.ch, n = e - a, bytes = n * stride, g = 1 / info.ch;
    if (!scratch || scratch.length < bytes) scratch = Buffer.alloc(bytes);
    fs.readSync(fd, scratch, 0, bytes, info.offset + a * stride);
    const off = a - s0;
    if (!info.float && info.bits === 16 && !info.big) {
        const ch = info.ch;
        for (let i = 0; i < n; i++) {
            let s = 0;
            for (let c = 0; c < ch; c++) s += scratch.readInt16LE((i * ch + c) * 2);
            dst[off + i] = s * g / 32768;
        }
    } else {
        for (let i = 0; i < n; i++) {
            let s = 0;
            for (let c = 0; c < info.ch; c++) s += readSample(scratch, i * stride + c * bps, info);
            dst[off + i] = s * g;
        }
    }
    return scratch;
}

// ---------------------------------------------------------------- DSP
class FFT { // in-place iterative radix-2 complex FFT (forward, sign -1)
    constructor(n) {
        this.n = n;
        const bits = Math.round(Math.log2(n));
        this.rev = new Uint32Array(n);
        for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); this.rev[i] = r; }
        this.c = new Float64Array(n / 2); this.s = new Float64Array(n / 2);
        for (let i = 0; i < n / 2; i++) { this.c[i] = Math.cos(2 * Math.PI * i / n); this.s[i] = Math.sin(2 * Math.PI * i / n); }
    }
    forward(re, im) {
        const n = this.n, rev = this.rev, C = this.c, S = this.s;
        for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
        for (let size = 2; size <= n; size <<= 1) {
            const half = size >> 1, step = n / size;
            for (let i = 0; i < n; i += size) {
                for (let j = i, k = 0; j < i + half; j++, k += step) {
                    const l = j + half, c = C[k], s = S[k];
                    const tr = re[l] * c + im[l] * s, ti = im[l] * c - re[l] * s;
                    re[l] = re[j] - tr; im[l] = im[j] - ti; re[j] += tr; im[j] += ti;
                }
            }
        }
    }
}

// Geometry for a file: hop in samples (20 ms), bin ranges per band (rectangular, [edge_b, edge_b+1)).
function geometry(sr) {
    const hop = Math.max(1, Math.round(sr * HOP_MS / 1000));
    const edges = Core.bandEdges(NB), lo = new Int32Array(NB), hi = new Int32Array(NB);
    for (let b = 0; b < NB; b++) {
        lo[b] = Math.max(1, Math.ceil(edges[b] * NFFT / sr));
        hi[b] = Math.min(NFFT / 2, Math.ceil(edges[b + 1] * NFFT / sr)); // exclusive
        if (hi[b] <= lo[b]) hi[b] = Math.min(NFFT / 2, lo[b] + 1);
    }
    return { hop, hopMs: hop * 1000 / sr, edges, lo, hi };
}
function nFramesFor(frames, hop) { return Math.floor(frames / hop) + 1; }

// Analyze frames [f0, f1) of `file` into bands (Int8, nframes*32) and rms (Int8, nframes).
// Frame k is centred at sample k * hop (zero padding outside the file). Two real frames share one
// complex FFT. progress(fractionOfRange) is called now and then; cancelled() can stop it.
function analyzeRange(file, info, f0, f1, bands, rms, progress, cancelled) {
    const g = geometry(info.sr), N = NFFT, H = g.hop, half = N / 2;
    const win = new Float64Array(N);
    let wsum2 = 0;
    for (let n = 0; n < N; n++) { win[n] = 0.5 - 0.5 * Math.cos(2 * Math.PI * n / N); wsum2 += win[n] * win[n]; }
    const norm = 2 / (N * wsum2);
    const fft = new FFT(N), re = new Float64Array(N), im = new Float64Array(N);
    const BF = 1024; // frames per read block
    const mono = new Float32Array(BF * H + N + H);
    let scratch = null;
    const fd = fs.openSync(file, 'r');
    try {
        for (let a = f0; a < f1; a += BF) {
            if (cancelled && cancelled()) return false;
            const b = Math.min(f1, a + BF);
            const s0 = a * H - half, s1 = (b - 1) * H + half;
            scratch = readMono(fd, info, s0, s1, mono, scratch);
            for (let f = a; f < b; f += 2) {
                const two = f + 1 < b;
                const o1 = f * H - half - s0, o2 = o1 + H;
                let e1 = 0, e2 = 0;
                for (let n = 0; n < N; n++) {
                    const x1 = mono[o1 + n] * win[n], x2 = two ? mono[o2 + n] * win[n] : 0;
                    re[n] = x1; im[n] = x2; e1 += x1 * x1; e2 += x2 * x2;
                }
                fft.forward(re, im);
                for (let k = 0; k < NB; k++) {
                    let p1 = 0, p2 = 0;
                    for (let j = g.lo[k]; j < g.hi[k]; j++) {
                        const ar = re[j], ai = im[j], br = re[N - j], bi = im[N - j];
                        // A = (X[j] + conj X[N-j]) / 2, B = (X[j] - conj X[N-j]) / 2i
                        const xr = ar + br, xi = ai - bi, yr = ar - br, yi = ai + bi;
                        p1 += (xr * xr + xi * xi) * 0.25;
                        p2 += (yr * yr + yi * yi) * 0.25;
                    }
                    bands[f * NB + k] = Core.quant(10 * Math.log10(p1 * norm + 1e-14));
                    if (two) bands[(f + 1) * NB + k] = Core.quant(10 * Math.log10(p2 * norm + 1e-14));
                }
                rms[f] = Core.quant(10 * Math.log10(e1 / wsum2 + 1e-14));
                if (two) rms[f + 1] = Core.quant(10 * Math.log10(e2 / wsum2 + 1e-14));
            }
            if (progress) progress((b - f0) / Math.max(1, f1 - f0));
        }
    } finally { fs.closeSync(fd); }
    return true;
}

// LTAS: per-band p50 / p90 over frames whose RMS is above -70 dBFS (all frames if none are).
function ltas(bands, rms, nframes) {
    const hist = new Uint32Array(NB * 256);
    let n = 0;
    const gate = Core.quant(SILENT_DB);
    for (let pass = 0; pass < 2 && n === 0; pass++) {
        for (let f = 0; f < nframes; f++) {
            if (pass === 0 && rms[f] <= gate) continue;
            n++;
            for (let b = 0; b < NB; b++) hist[b * 256 + bands[f * NB + b] + 128]++;
        }
    }
    const pct = (b, q) => {
        const target = Math.max(1, Math.ceil(q * n));
        let acc = 0;
        for (let v = 0; v < 256; v++) { acc += hist[b * 256 + v]; if (acc >= target) return Core.dequant(v - 128); }
        return Core.dequant(127);
    };
    const p50 = [], p90 = [];
    for (let b = 0; b < NB; b++) { p50.push(pct(b, 0.5)); p90.push(pct(b, 0.9)); }
    return { p50, p90, voiced: n };
}

// ---------------------------------------------------------------- workers
function workerCount() { return Math.max(1, Math.min(8, (os.cpus() || []).length - 1)); }
function runWorkers(job, count, onProgress, token) {
    return new Promise((resolve, reject) => {
        const workers = [], done = new Float64Array(count);
        let finished = 0, failed = false;
        const per = Math.ceil(job.nframes / count / 2) * 2;
        for (let w = 0; w < count; w++) {
            const f0 = w * per, f1 = Math.min(job.nframes, f0 + per);
            if (f1 <= f0) { if (++finished === count) resolve(); continue; }
            // execArgv: [] keeps Node for Max's --import loader (which needs process.send) out of workers.
            const wk = new Worker(__filename, { workerData: Object.assign({}, job, { f0, f1 }), execArgv: [] });
            workers.push(wk);
            wk.on('message', m => {
                if (m.progress !== undefined) { done[w] = m.progress * (f1 - f0); if (onProgress) onProgress(done.reduce((a, b) => a + b, 0) / job.nframes); }
                else if (m.done) { if (++finished === count) resolve(); }
            });
            wk.on('error', e => { if (!failed) { failed = true; workers.forEach(x => x.terminate()); reject(e); } });
            wk.on('exit', code => { if (code !== 0 && !failed && finished < count) { failed = true; workers.forEach(x => x.terminate()); reject(new Error(token && token.cancelled ? 'cancelled' : 'worker exit ' + code)); } });
        }
        if (token) token.kill = () => workers.forEach(x => x.terminate());
    });
}
function workerMain() {
    const d = workerData;
    analyzeRange(d.file, d.info, d.f0, d.f1, new Int8Array(d.bands), new Int8Array(d.rms),
        p => parentPort.postMessage({ progress: p }));
    parentPort.postMessage({ done: true });
}
async function analyzeFile(file, info, onProgress, token) {
    const g = geometry(info.sr), nframes = nFramesFor(info.frames, g.hop);
    const bandsBuf = new SharedArrayBuffer(nframes * NB), rmsBuf = new SharedArrayBuffer(nframes);
    const job = { file, info, nframes, bands: bandsBuf, rms: rmsBuf };
    const t0 = Date.now();
    try { await runWorkers(job, workerCount(), onProgress, token); }
    catch (e) {
        if (token && token.cancelled) throw new Error('cancelled');
        // in-process fallback, chunked so messages still get through
        const bands = new Int8Array(bandsBuf), rms = new Int8Array(rmsBuf);
        for (let a = 0; a < nframes; a += 4096) {
            if (token && token.cancelled) throw new Error('cancelled');
            const b = Math.min(nframes, a + 4096);
            analyzeRange(file, info, a, b, bands, rms);
            if (onProgress) onProgress(b / nframes);
            await new Promise(r => setImmediate(r));
        }
    }
    if (token && token.cancelled) throw new Error('cancelled');
    const bands = new Int8Array(bandsBuf), rms = new Int8Array(rmsBuf);
    return { nframes, hop: g.hop, hopMs: g.hopMs, bands, rms, ltas: ltas(bands, rms, nframes), seconds: (Date.now() - t0) / 1000 };
}

// ---------------------------------------------------------------- sidecar
function appDir() {
    if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), APP);
    if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', APP);
    return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), APP);
}
function sidecarDir(file) { return file + '.mm'; }
function fallbackDir(key) { return path.join(appDir(), 'cache', key); }
function writable(dir) { try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch (e) { return false; } }

// Valid when: schema matches, key matches, and bands.i8 holds nframes * nbands bytes.
function readSidecar(dir, key) {
    try {
        const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
        if (meta.v !== SCHEMA) return { stale: true, why: 'schema' };
        if (meta.key !== key) return { stale: true, why: 'key' };
        const bf = path.join(dir, 'bands.i8'), rf = path.join(dir, 'rms.i8');
        if (fs.statSync(bf).size !== meta.nframes * meta.nbands) return { stale: true, why: 'size' };
        if (fs.statSync(rf).size !== meta.nframes) return { stale: true, why: 'rms size' };
        const bb = fs.readFileSync(bf), rb = fs.readFileSync(rf);
        const bands = new Int8Array(bb.buffer, bb.byteOffset, bb.length), rms = new Int8Array(rb.buffer, rb.byteOffset, rb.length);
        return { meta, bands, rms };
    } catch (e) { return null; }
}
function writeSidecar(dir, meta, bands, rms) {
    const tmp = dir + '.tmp-' + process.pid;
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    fs.writeFileSync(path.join(tmp, 'bands.i8'), Buffer.from(bands.buffer, bands.byteOffset, bands.byteLength));
    fs.writeFileSync(path.join(tmp, 'rms.i8'), Buffer.from(rms.buffer, rms.byteOffset, rms.byteLength));
    fs.writeFileSync(path.join(tmp, 'meta.json'), JSON.stringify(meta, null, 1));
    const fd = fs.openSync(path.join(tmp, 'meta.json'), 'r'); fs.fsyncSync(fd); fs.closeSync(fd);
    const check = readSidecar(tmp, meta.key);
    if (!check || check.stale) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error('Sidecar did not validate'); }
    let old = null;
    if (fs.existsSync(dir)) { old = dir + '.old-' + process.pid; fs.rmSync(old, { recursive: true, force: true }); fs.renameSync(dir, old); }
    fs.renameSync(tmp, dir);
    if (old) fs.rmSync(old, { recursive: true, force: true });
}
function makeMeta(key, info, res, file) {
    return {
        v: SCHEMA, key, sr: info.sr, hop_ms: HOP_MS, hop_samples: res.hop, fft: NFFT, nbands: NB, nframes: res.nframes,
        band_edges: Core.bandEdges(NB).map(x => +x.toFixed(3)), ltas_p50: res.ltas.p50, ltas_p90: res.ltas.p90,
        duration_s: info.frames / info.sr, channels: info.ch, source: path.basename(file), analyzed_s: res.seconds,
        written: new Date().toISOString()
    };
}

// ---------------------------------------------------------------- files for Max
function wavHeader(frames, ch, sr) {
    const data = frames * ch * 4, h = Buffer.alloc(58);
    h.write('RIFF', 0); h.writeUInt32LE(50 + data, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(18, 16); h.writeUInt16LE(3, 20); h.writeUInt16LE(ch, 22);
    h.writeUInt32LE(sr, 24); h.writeUInt32LE(sr * ch * 4, 28); h.writeUInt16LE(ch * 4, 32); h.writeUInt16LE(32, 34); h.writeUInt16LE(0, 36);
    h.write('fact', 38); h.writeUInt32LE(4, 42); h.writeUInt32LE(frames, 46);
    h.write('data', 50); h.writeUInt32LE(data, 54);
    return h;
}
function writeFloatWav(file, samples, sr) {
    const tmp = file + '.tmp-' + process.pid;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = fs.openSync(tmp, 'w');
    try {
        fs.writeSync(fd, wavHeader(samples.length, 1, sr || 44100));
        fs.writeSync(fd, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
}
// Descriptors for gen~: row 0 = LTAS p50, rows 1..nframes = band dB, frame-major, 32 per row.
function descWav(key, desc) {
    const file = path.join(appDir(), 'desc', key + '.f32.wav');
    try { if (fs.statSync(file).size === 58 + (desc.nframes + 1) * NB * 4) return file; } catch (e) {}
    const out = new Float32Array((desc.nframes + 1) * NB);
    for (let b = 0; b < NB; b++) out[b] = desc.ltas[b];
    for (let i = 0; i < desc.nframes * NB; i++) out[NB + i] = Core.dequant(desc.bands[i]);
    writeFloatWav(file, out, 44100);
    return file;
}
// Mono copy for Mono mode (buffer~ always loads every channel of a file).
async function monoWav(key, audio, info, progress, cancelled) {
    const file = path.join(appDir(), 'mono', key + '.wav');
    try { if (fs.statSync(file).size === 58 + info.frames * 4) return file; } catch (e) {}
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp-' + process.pid;
    const fdIn = fs.openSync(audio, 'r'), fdOut = fs.openSync(tmp, 'w');
    try {
        fs.writeSync(fdOut, wavHeader(info.frames, 1, info.sr));
        const block = 1 << 20, buf = new Float32Array(block);
        let scratch = null;
        for (let a = 0; a < info.frames; a += block) {
            if (cancelled && cancelled()) throw new Error('cancelled');
            const n = Math.min(block, info.frames - a);
            scratch = readMono(fdIn, info, a, a + n, buf, scratch);
            fs.writeSync(fdOut, Buffer.from(buf.buffer, 0, n * 4));
            if (progress) progress(a / info.frames);
            await new Promise(r => setImmediate(r));
        }
    } finally { fs.closeSync(fdIn); fs.closeSync(fdOut); }
    fs.renameSync(tmp, file);
    return file;
}
function findTool(name, extra) {
    const dirs = (process.env.PATH || '').split(path.delimiter).concat(extra || []);
    for (const d of dirs) {
        if (!d) continue;
        const p = path.join(d, process.platform === 'win32' ? name + '.exe' : name);
        try { fs.accessSync(p, fs.constants.X_OK); return p; } catch (e) {}
    }
    return null;
}
// Formats we don't parse: ffmpeg if available (PATH, Homebrew, /usr/local), else macOS afconvert.
// Analysis and playback then both use the same converted float WAV.
function convertedCopy(file, key) {
    const out = path.join(appDir(), 'decoded', key + '.wav');
    if (fs.existsSync(out)) return out;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const tmp = out + '.tmp-' + process.pid + '.wav';
    const ff = findTool('ffmpeg', ['/opt/homebrew/bin', '/usr/local/bin']);
    let r = null;
    if (ff) r = childProcess.spawnSync(ff, ['-v', 'error', '-y', '-i', file, '-vn', '-acodec', 'pcm_f32le', '-f', 'wav', tmp]);
    else if (process.platform === 'darwin' && fs.existsSync('/usr/bin/afconvert')) r = childProcess.spawnSync('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEF32', file, tmp]);
    else throw new Error('Only WAV / AIFF without ffmpeg');
    if (!r || r.status !== 0) { try { fs.unlinkSync(tmp); } catch (e) {} throw new Error('Could not decode ' + path.basename(file)); }
    fs.renameSync(tmp, out);
    return out;
}
// Max hands us either POSIX paths or Max-style "Volume:/path" ones. On Windows the "volume" is a
// drive letter ("C:/Users/..."), which Node already accepts as-is.
function posixPath(p) {
    p = String(p || '').trim();
    if (process.platform === 'win32') return p.replace(/\\/g, '/');
    const m = /^([^/:]+):(\/.*)$/.exec(p);
    if (!m) return p;
    if (fs.existsSync(m[2])) return m[2];
    return path.join('/Volumes', m[1], m[2]);
}

// ---------------------------------------------------------------- Max glue
function startMax(Max) {
    const P = Object.assign({}, Core.DEFAULTS);
    const curves = new Float64Array(128).fill(1);
    const opts = { mono: 0, stream: 0 }; // stream: 0 Auto, 1 RAM, 2 Disk
    const slots = { A: null, B: null };
    const jobs = { A: 0, B: 0 }, tokens = { A: null, B: null }, pending = { A: null, B: null };
    let dicts = { fc: null, map: null };
    let fstate = null, mapTimer = null, fcBusy = false;
    let pos = { A: 0, B: 0 }, run = { A: 0, B: 0 }, rate = { A: 1, B: 1 }, loop = { A: 1, B: 1 };
    const out = (...a) => Max.outlet(...a);
    const status = (s, code, text) => out('ctl', 'status', s, code, text || '');

    function srcOf(s) { const S = slots[s]; return S && S.desc ? S.desc : null; }

    async function load(s, raw, force) {
        if (tokens[s]) { tokens[s].cancelled = true; if (tokens[s].kill) tokens[s].kill(); }
        const my = ++jobs[s], tk = tokens[s] = { cancelled: false };
        const cancelled = () => tk.cancelled || my !== jobs[s];
        const file = posixPath(raw);
        slots[s] = null;
        out('ctl', 'clear', s);
        if (!file) { status(s, 'empty', ''); return; }
        if (!fs.existsSync(file)) { status(s, 'missing', 'Missing · relink: ' + path.basename(file)); return; }
        try {
            status(s, 'checking', 'Checking');
            const key = cacheKey(file);
            let audio = file, info = readAudioInfo(file);
            if (!info) { status(s, 'checking', 'Decoding'); audio = convertedCopy(file, key); info = readAudioInfo(audio); }
            if (!info || !info.frames) throw new Error('Unreadable audio file');
            if (info.ch > 2) throw new Error(info.ch + ' channels: mono or stereo only');
            if (cancelled()) return;
            const dur = info.frames / info.sr;
            const disk = opts.stream === 2 || (opts.stream === 0 && dur >= STREAM_AUTO_S);
            const S = slots[s] = { file, audio, info, key, dur, disk, desc: null, where: '', dir: '' };
            out('ctl', 'fileinfo', s, dur, info.sr, info.ch, path.basename(file));
            // audio first: playback can start before analysis finishes (masking stays off for this source)
            let play = audio, mode = disk ? 'disk' : 'ram';
            if (!disk && opts.mono && info.ch > 1) {
                status(s, 'checking', 'Mono copy');
                play = await monoWav(key, audio, info, f => status(s, 'checking', 'Mono copy ' + Math.round(f * 100) + '%'), cancelled);
                mode = 'mono';
            }
            if (cancelled()) return;
            out('ctl', 'file', s, mode, info.frames, info.sr, mode === 'mono' ? 1 : info.ch, play);
            ramCheck();
            // sidecar
            const primary = sidecarDir(file), fb = fallbackDir(key);
            let sc = null, where = '', dir = '', stale = false, cachedNote = '';
            if (!force) {
                for (const [d, w] of [[primary, 'sidecar'], [fb, 'cache']]) {
                    const r = readSidecar(d, key);
                    if (r && !r.stale) { sc = r; where = w; dir = d; break; }
                    if (r && r.stale) stale = true;
                }
            }
            let meta, bands, rms;
            if (sc) { meta = sc.meta; bands = sc.bands; rms = sc.rms; cachedNote = 'Cached'; }
            else {
                const verb = stale ? 'Stale · analyzing' : 'Analyzing';
                status(s, 'analyzing', verb + ' 0%');
                let last = -1;
                const res = await analyzeFile(audio, info, f => {
                    const pc = Math.floor(f * 100);
                    if (pc !== last) { last = pc; status(s, 'analyzing', verb + ' ' + pc + '%'); out('ctl', 'progress', s, f); }
                }, tk);
                if (cancelled()) return;
                meta = makeMeta(key, info, res, file); bands = res.bands; rms = res.rms;
                try {
                    if (!writable(path.dirname(file))) throw new Error('read-only');
                    writeSidecar(primary, meta, bands, rms); where = 'sidecar'; dir = primary;
                } catch (e) {
                    fs.mkdirSync(path.dirname(fb), { recursive: true });
                    writeSidecar(fb, meta, bands, rms); where = 'cache'; dir = fb;
                }
                cachedNote = 'Analyzed ' + res.seconds.toFixed(1) + ' s';
            }
            if (cancelled()) return;
            S.desc = { bands, rms, nframes: meta.nframes, hopMs: meta.hop_samples * 1000 / meta.sr, ltas: Float64Array.from(meta.ltas_p50),
                p90: meta.ltas_p90, quantized: true };
            S.where = where; S.dir = dir;
            const dw = descWav(key, S.desc);
            out('ctl', 'desc', s, meta.nframes, S.desc.hopMs, dw);
            out('ctl', 'ltas', s, ...meta.ltas_p50.map(v => +v.toFixed(2)), ...meta.ltas_p90.map(v => +v.toFixed(2)));
            out('ctl', 'overview', s, ...overview(S.desc));
            status(s, 'ready', cachedNote + (where === 'cache' ? ' · cache folder' : ''));
            scheduleMap();
        } catch (e) {
            if (cancelled() || /cancelled/.test(e.message)) return;
            slots[s] = null;
            status(s, 'error', e.message);
        }
    }
    // 200-bin broadband level overview (dB above -70, 0..1) for the file display.
    function overview(d) {
        const bins = 200, outv = [];
        for (let i = 0; i < bins; i++) {
            const a = Math.floor(i * d.nframes / bins), e = Math.max(a + 1, Math.floor((i + 1) * d.nframes / bins));
            let m = -128;
            for (let f = a; f < e && f < d.nframes; f++) if (d.rms[f] > m) m = d.rms[f];
            outv.push(+Math.max(0, Math.min(1, (Core.dequant(m) + 70) / 70)).toFixed(3));
        }
        return outv;
    }
    function ramCheck() {
        let bytes = 0;
        for (const s of ['A', 'B']) { const S = slots[s]; if (S && !S.disk) bytes += S.info.frames * (opts.mono ? 1 : S.info.ch) * 4; }
        if (bytes > RAM_WARN) out('ctl', 'ramwarn', +(bytes / (1 << 30)).toFixed(2));
        else out('ctl', 'ramwarn', 0);
    }

    // ---- forecast: run on demand from the latest engine state the control script relays
    function doForecast() {
        if (!fstate || !dicts.fc || fcBusy) return;
        const A = srcOf('A'), B = srcOf('B');
        if (!A && !B) return;
        fcBusy = true;
        try {
            const st = Core.newState();
            for (let b = 0; b < 32; b++) { st.owner[b] = fstate.owner[b]; st.chal[b] = fstate.chal[b]; st.hold[b] = fstate.hold[b]; }
            st.sep = fstate.sep; st.cEma = fstate.cEma; st.gEma = fstate.gEma;
            const r = Core.forecast(st, P, [A, B], curves, [fstate.posA, fstate.posB], [rate.A, rate.B], [loop.A, loop.B],
                [!!(fstate.runA && A), !!(fstate.runB && B)], 10, 40, 10); // 10 ms steps: half the work, same columns
            const packed = [];
            for (let c = 0; c < r.cols; c++) for (let b = 0; b < r.nb; b += 4) {
                let v = 0;
                for (let j = 0; j < 4 && b + j < r.nb; j++) v |= (r.data[c * r.nb + b + j] & 127) << (7 * j);
                packed.push(v);
            }
            Promise.resolve(Max.setDict(dicts.fc, { cols: r.cols, nb: r.nb, colms: 40, t: fstate.t, data: packed }))
                .then(() => out('ribbon', 'forecast', dicts.fc))
                .catch(e => Max.post('amalgama: forecast dict ' + e.message))
                .then(() => { fcBusy = false; });
        } catch (e) { fcBusy = false; Max.post('amalgama: forecast ' + e.message); }
    }
    function scheduleMap() {
        clearTimeout(mapTimer);
        mapTimer = setTimeout(doMap, 500);
    }
    function doMap() {
        const A = srcOf('A'), B = srcOf('B');
        if (!dicts.map) return;
        if (!A) { Promise.resolve(Max.setDict(dicts.map, { columns: 0 })).then(() => out('map', 'mapdata', dicts.map)); return; }
        const t0 = Date.now();
        const r = Core.contentionMap(P, [A, B], curves, [pos.A, pos.B], [rate.A, rate.B], [loop.A, loop.B], 600, 100);
        const durA = A.nframes * A.hopMs / 1000;
        const r3 = a => Array.from(a, v => +v.toFixed(3));
        Promise.resolve(Max.setDict(dicts.map, { columns: r.columns, durA, ms: Date.now() - t0, contention: r3(r.contention), shareA: r3(r.shareA), shareB: r3(r.shareB) }))
            .then(() => out('map', 'mapdata', dicts.map))
            .catch(e => Max.post('amalgama: map dict ' + e.message));
    }

    const MAPKEYS = { mode: 1, alloc: 1, spread: 1, hyst: 1, look: 1, depth: 1, maxCut: 1, maxBoost: 1, threshold: 1, beta: 1, floor: 1,
        sigma: 1, hystDb: 1, holdMs: 1, lookMs: 1, attack: 1, release: 1, nb: 1, attraction: 1, attRange: 1, attTime: 1,
        srcA: 1, srcB: 1, slideA: 1, slideB: 1, revealA: 1, revealB: 1 };
    const handlers = {
        dicts: (fc, map) => { dicts = { fc: String(fc), map: String(map) }; },
        load: (s, ...p) => {
            s = String(s);
            if (!(s in slots)) return;
            pending[s] = p.join(' ');
            setTimeout(() => { if (pending[s] !== null) { const q = pending[s]; pending[s] = null; load(s, q); } }, 50);
        },
        unload: (s) => { s = String(s); if (tokens[s]) tokens[s].cancelled = true; slots[s] = null; out('ctl', 'clear', s); status(s, 'empty', ''); scheduleMap(); },
        reanalyze: (s) => { s = String(s); const S = slots[s]; if (S) load(s, S.file, true); },
        reveal: (s) => {
            const S = slots[String(s)], d = S && S.dir;
            if (d && fs.existsSync(d)) childProcess.spawn(process.platform === 'win32' ? 'explorer' : 'open', process.platform === 'win32' ? [d] : ['-R', d], { detached: true });
        },
        opts: (mono, stream) => {
            const m = Number(mono) ? 1 : 0, st = Math.round(Number(stream)) || 0;
            const changed = m !== opts.mono || st !== opts.stream;
            opts.mono = m; opts.stream = st;
            if (!changed) return;
            for (const s of ['A', 'B']) if (slots[s]) load(s, slots[s].file);
        },
        param: (k, v) => {
            k = String(k); v = Number(v);
            if (k === 'rateA') rate.A = v; else if (k === 'rateB') rate.B = v;
            else if (k === 'loopA') loop.A = v > 0.5; else if (k === 'loopB') loop.B = v > 0.5;
            else if (k in P) P[k] = v;
            else return;
            if (MAPKEYS[k] || /^(rate|loop)/.test(k)) scheduleMap();
        },
        curves: (...a) => { for (let i = 0; i < 128 && i < a.length; i++) curves[i] = Number(a[i]); scheduleMap(); },
        // fstate t posA posB runA runB owner*32 chal*32 hold*32 [sep cEma gEma] [scanA scanB]
        fstate: (...a) => {
            a = a.map(Number);
            if (a.length < 5 + 96) return;
            fstate = { t: a[0], posA: a[1], posB: a[2], runA: a[3], runB: a[4], owner: a.slice(5, 37), chal: a.slice(37, 69), hold: a.slice(69, 101),
                sep: a[101] || 0, cEma: a[102] || 0, gEma: a[103] || 0 };
            if (a.length >= 106) { P.scanA = a[104]; P.scanB = a[105]; }
            const moved = Math.abs(fstate.posA - pos.A) > 2 || Math.abs(fstate.posB - pos.B) > 2;
            pos.A = fstate.posA; pos.B = fstate.posB; run.A = fstate.runA; run.B = fstate.runB;
            doForecast();
            if (moved) scheduleMap(); // a seek changes the A/B pairing
        },
        seeked: (pa, pb) => { pos.A = Number(pa); pos.B = Number(pb); scheduleMap(); },
        remap: () => scheduleMap()
    };
    Max.addHandler(Max.MESSAGE_TYPES.ALL, (...all) => {
        if (typeof all[0] === 'boolean') all.shift();
        const name = String(all.shift()), args = all;
        const h = handlers[name];
        if (h) { try { h(...args); } catch (e) { Max.post('amalgama: ' + name + ': ' + e.stack); } }
    });
    out('ctl', 'hello', SCHEMA);
    // capture arrays live beside the cache (like Spectraphon's SD card): one file per side
    try {
        const ad = path.join(appDir(), 'arrays');
        fs.mkdirSync(ad, { recursive: true });
        const ex = s => fs.existsSync(path.join(ad, 'amalgama-arrays-' + s + '.wav')) ? 1 : 0;
        out('ctl', 'arrays', ad, ex('A'), ex('B'));
    } catch (e) { Max.post('amalgama: arrays folder ' + e.message); }
}

if (!isMainThread) workerMain();
else {
    let Max = null;
    try { Max = require('max-api'); } catch (e) { Max = null; }
    if (Max) startMax(Max);
}

if (typeof module !== 'undefined' && module.exports && isMainThread) {
    module.exports = { SCHEMA, NFFT, HOP_MS, NB, xxh64, cacheKey, readAudioInfo, readMono, FFT, geometry, nFramesFor, analyzeRange,
        analyzeFile, ltas, readSidecar, writeSidecar, makeMeta, sidecarDir, fallbackDir, appDir, descWav, monoWav, wavHeader,
        writeFloatWav, convertedCopy, posixPath, startMax };
}
