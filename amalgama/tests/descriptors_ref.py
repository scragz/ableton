"""Independent numpy reference for the Phase 0 descriptor gate.

Usage: python3 tests/descriptors_ref.py <audio.wav> [<sidecar dir>]
Recomputes band energies (mono sum, 4096 periodic Hann, 20 ms hop, frames centred at k*hop,
32 ERB bands 40 Hz-16 kHz, rectangular bin sums, power normalised to mean square) with numpy's
rfft and compares them with bands.i8 in the sidecar. Pass: every band within 1 dB in at least
99.9% of frames above -100 dB (quantisation alone is +-0.25 dB).

librosa is not installed here; its STFT is the same numpy FFT with the same window, so this is
the equivalent check. Exits non-zero on failure."""
import json
import sys
import wave
from pathlib import Path

import numpy as np

N = 4096


class Reader:
    """Random access to the mono sum of a 16-bit PCM WAV (zero outside the file); memory stays small."""

    def __init__(self, p):
        self.w = wave.open(str(p), 'rb')
        self.ch, sw, self.sr, self.n = self.w.getnchannels(), self.w.getsampwidth(), self.w.getframerate(), self.w.getnframes()
        if sw != 2:
            raise SystemExit('reference reader handles 16-bit PCM only')

    def mono(self, start, count):
        out = np.zeros(count)
        a, e = max(0, start), min(self.n, start + count)
        if e > a:
            self.w.setpos(a)
            x = np.frombuffer(self.w.readframes(e - a), dtype='<i2').astype(np.float64) / 32768.0
            out[a - start:e - start] = x.reshape(-1, self.ch).mean(axis=1)
        return out


def erb(f):
    return 21.4 * np.log10(1 + 0.00437 * f)


def ierb(z):
    return (10 ** (z / 21.4) - 1) / 0.00437


def main():
    audio = Path(sys.argv[1])
    side = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(str(audio) + '.mm')
    meta = json.loads((side / 'meta.json').read_text())
    bands = np.fromfile(side / 'bands.i8', dtype=np.int8).reshape(meta['nframes'], 32)
    rd = Reader(audio)
    sr = rd.sr
    hop = int(round(sr * 0.02))
    assert hop == meta['hop_samples'], (hop, meta['hop_samples'])
    nfr = rd.n // hop + 1
    assert nfr == meta['nframes'], (nfr, meta['nframes'])
    edges = ierb(np.linspace(erb(40), erb(16000), 33))
    lo = np.maximum(1, np.ceil(edges[:-1] * N / sr)).astype(int)
    hi = np.minimum(N // 2, np.ceil(edges[1:] * N / sr)).astype(int)
    hi = np.where(hi <= lo, np.minimum(N // 2, lo + 1), hi)
    w = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(N) / N)
    norm = 2 / (N * np.sum(w * w))
    worst, bad, total = 0.0, 0, 0
    step = max(1, nfr // 4000)  # sample frames on long files
    for k in range(0, nfr, step):
        seg = rd.mono(k * hop - N // 2, N) * w
        P = np.abs(np.fft.rfft(seg)) ** 2
        ref = np.array([10 * np.log10(P[lo[b]:hi[b]].sum() * norm + 1e-14) for b in range(32)])
        got = (bands[k].astype(np.float64) + 128) * 0.5 - 120
        m = ref > -100
        d = np.abs(np.clip(ref, -120, 7.5) - got)[m]
        if d.size:
            worst = max(worst, d.max())
            bad += int((d > 1.0).sum())
            total += d.size
    frac = bad / max(1, total)
    print(f'frames checked {len(range(0, nfr, step))}, band values {total}, worst {worst:.3f} dB, >1 dB: {frac * 100:.4f}%')
    if frac > 0.001:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
