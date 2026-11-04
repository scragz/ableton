// Test material: deterministic WAV writers and signals (drone, speech-like bursts, noise, sweeps).
const fs = require('fs');

function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

// frames: number, ch: 1|2, fn(i, c) -> [-1, 1]
function writeWav16(file, frames, ch, sr, fn) {
    const data = frames * ch * 2, b = Buffer.alloc(44 + data);
    b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(ch, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * ch * 2, 28); b.writeUInt16LE(ch * 2, 32);
    b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(data, 40);
    for (let i = 0; i < frames; i++) for (let c = 0; c < ch; c++) {
        const v = Math.max(-1, Math.min(1, fn(i, c)));
        b.writeInt16LE(Math.round(v * 32767), 44 + (i * ch + c) * 2);
    }
    fs.writeFileSync(file, b);
}
function writeWavF32(file, frames, ch, sr, fn) {
    const data = frames * ch * 4, b = Buffer.alloc(44 + data);
    b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(3, 20); b.writeUInt16LE(ch, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * ch * 4, 28); b.writeUInt16LE(ch * 4, 32);
    b.writeUInt16LE(32, 34); b.write('data', 36); b.writeUInt32LE(data, 40);
    for (let i = 0; i < frames; i++) for (let c = 0; c < ch; c++) b.writeFloatLE(fn(i, c), 44 + (i * ch + c) * 4);
    fs.writeFileSync(file, b);
}
function writeAiff16(file, frames, ch, sr, fn) {
    const data = frames * ch * 2;
    const comm = Buffer.alloc(26), ssnd = Buffer.alloc(16 + data);
    comm.write('COMM', 0); comm.writeUInt32BE(18, 4); comm.writeUInt16BE(ch, 8); comm.writeUInt32BE(frames, 10); comm.writeUInt16BE(16, 14);
    // 80-bit extended sample rate
    let e = 16383 + 31, m = sr; while (m < 0x80000000) { m *= 2; e--; }
    comm.writeUInt16BE(e, 16); comm.writeUInt32BE(m >>> 0, 18); comm.writeUInt32BE(0, 22);
    ssnd.write('SSND', 0); ssnd.writeUInt32BE(8 + data, 4); ssnd.writeUInt32BE(0, 8); ssnd.writeUInt32BE(0, 12);
    for (let i = 0; i < frames; i++) for (let c = 0; c < ch; c++) ssnd.writeInt16BE(Math.round(Math.max(-1, Math.min(1, fn(i, c))) * 32767), 16 + (i * ch + c) * 2);
    const form = Buffer.alloc(12); form.write('FORM', 0); form.writeUInt32BE(4 + comm.length + ssnd.length, 4); form.write('AIFF', 8);
    fs.writeFileSync(file, Buffer.concat([form, comm, ssnd]));
}

// A low drone: a few harmonics of 55 Hz with slow amplitude drift.
function drone(sr) {
    return (i) => { const t = i / sr; let v = 0; for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * 55 * h * t + h) / h; return 0.25 * v * (0.8 + 0.2 * Math.sin(2 * Math.PI * 0.1 * t)); };
}
// Speech-like: bursts of band-limited noise and formant tones at ~4 Hz syllable rate.
function speech(sr, seed) {
    const r = rng(seed || 7); let lp = 0, bp1 = 0, bp2 = 0;
    return (i) => {
        const t = i / sr, syl = Math.max(0, Math.sin(2 * Math.PI * 3.7 * t)) ** 2 * (Math.sin(2 * Math.PI * 0.31 * t) > -0.6 ? 1 : 0);
        const n = r() * 2 - 1; lp += (n - lp) * 0.3;
        const f1 = 700 + 300 * Math.sin(2 * Math.PI * 1.3 * t), f2 = 1800 + 600 * Math.sin(2 * Math.PI * 0.9 * t);
        bp1 = Math.sin(2 * Math.PI * f1 * t); bp2 = Math.sin(2 * Math.PI * f2 * t);
        const pitch = 0.5 * Math.sin(2 * Math.PI * 140 * t) + 0.3 * bp1 + 0.2 * bp2;
        return 0.5 * syl * (0.7 * pitch + 0.3 * lp);
    };
}
function noise(seed, amp) { const r = rng(seed); return () => (r() * 2 - 1) * (amp || 0.3); }
function sine(sr, f, amp) { return (i) => (amp || 0.5) * Math.sin(2 * Math.PI * f * i / sr); }

module.exports = { rng, writeWav16, writeWavF32, writeAiff16, drone, speech, noise, sine };
