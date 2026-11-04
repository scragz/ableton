# Amalgama: Mutual Masking Mixer — Spec

Oct 29, 2026 · @Jaycee Lydian

## Overview

A Max for Live device that plays two long files (10–60 min) at once, where each file gives up spectral space to the other, band by band, based on precomputed descriptors. Every design fork from the brainstorm is a user switch. Live input can join as an optional third participant. Working title: **MMM** (mutual masking mixer).

**Goals**

- Load two 10–60 min files, analyze each once, and cache the result in a sidecar directory.
- Negotiate per-band, per-frame gain between sources, with lookahead that costs no latency.
- Expose every A/B design choice as a switch, not a hardcoded decision.
- Show ownership in three tenses: what happened, what is happening, and what is about to happen.
- Output a contention signal for modulation and the modular rig.

**Non-goals**

- More than two files. The third file is scrapped.
- Timbre transfer or vocoding.
- Transient-accurate gating. Gains move at a 5 ms control rate and are smoothed.
- A standalone VST/AU in v1.

## Architecture

Three threads, one rule: only `gen~` touches audio. Node does everything slow, and the UI only reads.

&#91;embedded content: architecture · 3 threads, 11 components\]

Node writes sidecars and runs the forecast. `gen~` reads descriptors at the playhead plus lookahead, computes gains, and applies them in the same sample clock as playback. Parameters and curves flow from the UI into `gen~` as ordinary Live parameters (not drawn).

| Thread | Does | Never does |
| --- | --- | --- |
| Node (`node.script`) | Decode, analyze, sidecar I/O, forecast, contention map | Touch audio buffers being played |
| `gen~` (audio) | Playback, live follower, engine core, band bank, mix | File I/O, allocation, drawing |
| UI (main thread) | Draw from the state buffer, edit params and curves | Read audio signals, compute the engine |

## Analysis and sidecar format

Each file gets a sidecar of about 6 MB per 60 min, written once next to the file and keyed by content. Analysis runs in `node.script`, outside the audio thread.

### Analysis parameters

| Parameter | Value | Notes |
| --- | --- | --- |
| Channels | Mono sum | Descriptors only. Playback stays stereo. |
| Hop | 20 ms | Defined in time, not samples, so file and Live sample rates can differ. |
| Window / FFT | 4096 Hann | 93 ms at 44.1 kHz. Low bands need it. Smears highs; see open questions. |
| Bands | 32, ERB-spaced | 40 Hz–16 kHz. Edges stored in `meta.json`. |
| Band energy | 10·log10(Σ power + ε) | Rectangular bin sum per band. |
| Quantization | int8, 0.5 dB steps | dB = (q + 128) × 0.5 − 120. Range −120 to +7.5 dBFS. |
| LTAS | Per-band p50 and p90 | Over non-silent frames only (frame RMS > −70 dBFS). Median, not mean, so a few loud events don't define the file. |

### Directory layout

```
song.wav
song.wav.mm/
  meta.json   schema version, key, sr, hop_ms, nbands, nframes, band_edges[], ltas_p50[], ltas_p90[], duration_s
  bands.i8    nframes × nbands, row-major (frame-major)
  rms.i8      nframes, broadband frame RMS, same quantization (overview strip + silence gate)
  cand.u32    (v2) onset-aligned candidate frames for active playheads
  shape.i8    (v2) ncand × nbands, mean-removed unit-norm band shape per candidate
```

This replaces the earlier `nn.u32` idea. Active mode queries against an arbitrary target shape, so a precomputed frame-to-frame neighbor table is the wrong index. A brute-force scan over onset-aligned candidates (roughly 5–20k per hour) is cheap enough.

### Cache key and validation

- **Key:** file size + xxh64 of the first 1 MB and last 1 MB. Mtime is not in the key, because copying across drives changes it and would force reanalysis.
- **Valid when:** `meta.v` equals the current schema, the key matches, and `bands.i8` length equals nframes × nbands.
- **Invalid:** rebuild in the background. The old sidecar is replaced only after the new one validates.
- **Escape hatch:** a Reanalyze button, for the rare same-size edit in the middle of a file.

### Writing

- Write to `song.wav.mm.tmp-<pid>/`, then rename to `song.wav.mm/`. A killed analysis never leaves a directory that looks valid.
- If the source directory isn't writable (network share, locked volume), fall back to `~/Library/Application Support/MMM/cache/<key>/` on macOS or `%APPDATA%\MMM\cache\<key>\` on Windows, same layout.
- Never delete or modify the source audio.

### Decoding

- v1 reads WAV and AIFF (PCM 16/24/32, float32) natively in Node.
- Other formats go through `ffmpeg` if it's on PATH. Otherwise the device refuses the file with a clear message.
- Analysis reports progress to the UI. It never blocks device load: playback can start before analysis finishes, with masking disabled for that source until its sidecar exists.

## Masking engine

The engine turns band energies into one gain per source per band, every 5 ms. The pipeline is score → spread → hysteresis → allocate → clamp → smooth → apply. Sources are A, B and optionally L (live). Bands are b = 1…32.

### 1. Read

The engine reads E\_i(b) for each file source at `playhead + lookahead`, interpolating linearly in dB between 20 ms frames. Live input energy comes from the realtime follower (see Live input).

### 2. Score

```latex
S_i(b) = \begin{cases} \mathrm{clamp}\big(E_i(b) - \mathrm{LTAS}_i(b),\ -24,\ +24\big) & \text{mode = prominence} \\ E_i(b) & \text{mode = absolute} \end{cases}
```

If E\_i(b) is below `floor`, source i doesn't compete in band b: it neither ducks the other nor takes ownership. This stops quiet passages and noise floors from fighting.

### 3. Spread (switch)

A cheap psychoacoustic spread as a max-convolution with a slope in dB per band. Masking spreads further upward than downward, so the upward slope is 0.6 × the downward slope.

```latex
S'_i(b) = \max_k \big( S_i(k) - s(b,k)\,|b-k| \big), \quad s = \begin{cases} 0.6\,\sigma & k < b \\ \sigma & k > b \end{cases}
```

With spread off, S' = S.

### 4. Hysteresis (switch)

Each band has an owner o(b) ∈ {A, B, none}. The current owner gets a bonus of H/2 dB on its score. A challenger takes the band only when its biased score wins for at least `holdMs`. With hysteresis off, H = 0 and holdMs = 0.

### 5. Allocate

**Open (independent ducking).** Each source is ducked by how far the others' scores exceed the threshold θ, weighted by the influence curves c. A negative curve value boosts instead of ducking.

```latex
d_i(b) = \sum_{j \ne i} c_{j \to i}(b)\, \max\big(0,\ S'_j(b) - \theta\big), \qquad G_i(b) = -\,\mathrm{depth} \cdot d_i(b)
```

**Closed (zero-sum, constant power per band).** A softmax over scores, normalized so equal scores give unity gain and full ownership gives +3 dB to the owner (for two sources).

```latex
w_i(b) = \frac{e^{\beta(b)\, S'_i(b) + \kappa_i(b)}}{\sum_j e^{\beta(b)\, S'_j(b) + \kappa_j(b)}}, \qquad G_i(b) = \mathrm{depth} \cdot 20\log_{10}\sqrt{N\, w_i(b)}
```

In closed mode, the two influence curves are reinterpreted. Their mean sets per-band sharpness β(b) = β × mean(c\_AB, c\_BA). Their difference sets per-band favoritism κ, added to A's logit and subtracted from B's. With mirror on, κ = 0. A negative mean makes β negative, which inverts ownership: the less prominent source gets the band. That's a deliberate feature.

### 6. Clamp and smooth

- Clamp G\_i(b) to \[−maxCut, +maxBoost\].
- Smooth each gain in dB with a one-pole: `attack` when the gain is falling, `release` when it's rising.
- Interpolate linearly across each audio block so there's no zipper noise.

### 7. Apply (xover switch)

| Mode | Method | Flat sum | Latency | Cost |
| --- | --- | --- | --- | --- |
| LR | Linkwitz-Riley LR4 crossover tree, allpass-compensated | Magnitude flat, phase rotated | 0 | Higher |
| FFT | `pfft~` 2048, overlap 4, sqrt-Hann analysis and synthesis; per-bin gain interpolated from band gains in log-frequency | Flat | 2048 samples | Lower |

FFT latency doesn't matter for the file sources, since the engine controls their playheads. It only shows up against live input and other tracks, because M4L devices can't report latency for delay compensation.

### Lookahead (switch)

Descriptors are precomputed, so the engine reads them `lookMs` ahead of the playhead and ducking starts before the event arrives. Nothing is delayed. This works for file sources only; live input is always reactive.

## Switches and parameters

All switches and knobs are `live.*` parameters and automatable unless marked otherwise. Knobs that only matter under a switch grey out when it's off.

One correction to the earlier `mono16` switch: `buffer~` is always float32 in RAM, so 16-bit saves nothing. It's split into `mono` (halves RAM) and `stream` (disk streaming, near-zero RAM).

### Switches

| Switch | Off | On | Default | Automatable |
| --- | --- | --- | --- | --- |
| `mode` | Prominence | Absolute | Prominence | Yes |
| `alloc` | Open | Closed | Open | Yes |
| `spread` | None | Max-convolution spread | On | Yes |
| `hyst` | Off | Owner bonus + hold | On | Yes |
| `look` | Reactive | Lookahead | On | Yes |
| `mirror` | Independent curves | Curves linked (symmetric) | On | Yes |
| `play` | Passive | Active (v2) | Passive | No |
| `xover` | LR bank | FFT | LR | No (rebuilds DSP) |
| `mono` | Stereo | Mono | Off | No (reloads) |
| `stream` | RAM (`buffer~`) | Disk (`sfplay~`) | Off below 20 min, on above | No (reloads) |
| `live` | Off | Live input participates | Off | Yes |
| `liveRole` | Masker | Participant | Masker | Yes |
| `follow` | Free | Follow Live transport | On | Yes |

### Engine knobs

| Knob | Range | Default | Active when |
| --- | --- | --- | --- |
| `depth` | 0–100% | 60% | Always |
| `maxCut` | 0–48 dB | 24 dB | Always |
| `maxBoost` | 0–6 dB | 3 dB | Always |
| `threshold` θ | −12 to +24 dB | 0 dB | `alloc` = Open |
| `beta` β | 0.05–4 per dB | 0.5 | `alloc` = Closed |
| `floor` | −90 to −30 dBFS | −70 dBFS | Always |
| `spreadSlope` σ | 3–24 dB/band | 9 dB/band | `spread` |
| `hystDb` H | 0–12 dB | 3 dB | `hyst` |
| `holdMs` | 0–500 ms | 60 ms | `hyst` |
| `lookMs` | 0–200 ms | 40 ms | `look` |
| `attack` | 1–100 ms | 10 ms | Always |
| `release` | 20–3000 ms | 300 ms | Always |
| `engineBands` | 16 / 32 | 32 | Always; 16 halves LR cost by merging band pairs |

### Transport knobs (per file)

| Knob | Range | Default |
| --- | --- | --- |
| `rateA`, `rateB` | 0.25–4× (varispeed) | 1× |
| `startA`, `startB` | 0–file length | 0 |
| `loopA`, `loopB` | Off / On | On |
| `gainA`, `gainB` | −inf to +6 dB | 0 dB |
| `soloA`, `soloB` | Off / On | Off |

### Live knobs

| Knob | Range | Default | Active when |
| --- | --- | --- | --- |
| `liveDepth` | 0–100% | 50% | `live` |
| `liveMemory` | 1–60 s | 10 s | `live` and `mode` = Prominence |
| `liveDry` | −inf to 0 dB | 0 dB | `live` and `liveRole` = Masker |

### Curves

Influence curves are 32-point arrays in −1…+1, stored in hidden parameter-enabled `multislider`s so they save with the Live set. They aren't automatable. There are two curves (A→B, B→A), plus two more when `live` is on (L→files, files→L).

## Playheads

Passive playheads ship in v1. Active playheads are v2, and the sidecar already reserves space for them.

### Passive

- Each file plays at its own rate, from its own start offset, looping or not.
- Position is tracked by integrating rate inside the engine, not read back from the player. That keeps descriptor lookups sample-aligned in both RAM and stream modes. Seeks reset the integrator.
- With `follow` on, Live's transport starts, stops and resets both playheads to their start offsets. With it off, the device's own Play button runs them.
- Different file lengths and rates mean the A/B pairing drifts over time. That drift is the main source of variety in passive mode.

### Active (v2)

A source's playhead jumps to the point in its own file whose spectral shape best fills the holes the other source is about to leave.

1. At each decision tick (`jumpRate`, 0.05–2 Hz), one source is eligible to jump. Sources alternate turns so they can't chase each other.
2. Target = the other source's upcoming band shape at `playhead + lookMs`, mean-removed and unit-normalized.
3. Candidate score = cosine similarity between the candidate's `shape.i8` row and the negated target, minus `explore` × the candidate's coverage-heatmap value.
4. Candidates within `dwellMin` seconds of the current position are excluded.
5. Jump with `jumpProb` probability to the best candidate, with an equal-power crossfade of `xfadeMs`.
6. Carving still runs on top. Selection does the coarse work; subtraction cleans up.

In stream mode, a jump needs a second `sfplay~` voice cued at the target. Lookahead gives that cue time for free.

| Active knob | Range | Default |
| --- | --- | --- |
| `jumpRate` | 0.05–2 Hz | 0.25 Hz |
| `jumpProb` | 0–100% | 50% |
| `dwellMin` | 1–120 s | 8 s |
| `explore` | 0–1 | 0.3 |
| `xfadeMs` | 30–2000 ms | 250 ms |
| `activeOn` | A / B / both | both |

## Live input

With `live` on, the track's input joins the negotiation as source L. Play into it and the two files reorganize around you.

- **Band follower:** the same 32 bands, measured in real time with an envelope follower per band (LR bank or FFT, matching `xover`), feeding the engine at the 5 ms control rate.
- **Prominence without an LTAS:** a live source has no precomputed average, so it uses a running one: a slow per-band EMA with time constant `liveMemory`. A sustained note loses prominence after roughly that long. That's useful (a drone stops bullying the files) but can surprise; set `mode` = Absolute if it doesn't fit.
- **No lookahead:** live input is always reactive, governed by `attack`. Delaying the files to fake lookahead would desync them from the set, so it isn't offered.
- **Curves:** L→files is one curve applied to both A and B. files→L exists only in Participant role.

| `liveRole` | Live ducks files | Files duck live | Live audio path |
| --- | --- | --- | --- |
| Masker | Yes | No | Dry pass-through at `liveDry` |
| Participant | Yes | Yes | Through the band bank; picks up FFT latency in FFT mode |

**Feedback risk:** if the device output is routed back into its own input, L and the files form a loop. The device detects strong input/output correlation and shows a warning; it doesn't block it, since that loop may be the point.

## UI

The M4L device strip is 169 px tall, which can't hold the full UI. So there are two surfaces: a compact strip in the device chain, and an expanded window opened with an Expand button. All drawing runs at about 30 fps on the UI thread, reading state buffers; nothing draws from the audio signal.

### Views

| View | Strip | Window | What it shows | Built with |
| --- | --- | --- | --- | --- |
| Ownership ribbon | Yes, 120 px | Yes, large | Bands on Y, time on X, colored by owner. Playhead at 1/3; the right side is the predicted future | `jit.matrix` → `jit.pwindow` |
| Prominence plane | Yes, 120 × 120 | Yes, large | One dot per band at (S'\_A, S'\_B), trails, the contested diagonal | `v8ui` + mgraphics |
| Influence curves | No | Yes | Two (or four) drawable curves over log frequency, LTAS underlay | `v8ui` + mgraphics |
| Whole-file contention map | No | Yes, top strip | Predicted contention and ownership share across the whole file; click to seek | `jit.matrix`, computed in Node |
| Contention trace | Yes, small | Yes | Scrolling contention scalar | `live.scope~`-style trace |
| File status | Yes | Yes | Name, duration, sidecar state (cached / analyzing 43% / stale / error), Reanalyze | `live.text`, `textedit` |

### Ownership ribbon

- Color: A = hue 1, B = hue 2, L = hue 3, and contested bands (scores within H of each other) desaturate toward gray. Brightness = combined band level.
- Left of the playhead is history: what the engine actually did. Right of it is the forecast: the engine run forward on a copy of its state, over the next 2–10 s of descriptors.
- The forecast is exact in passive mode, except for live input. In active mode it runs only up to the next decision tick, then fades out.
- With `live` on, the live input's band energy draws as a line over the ribbon.

### Prominence plane

- X = A's score, Y = B's score, one dot per band, colored low → high frequency.
- The diagonal is the contested line. Above it B owns the band, below it A does.
- With `hyst` on, a shaded corridor of width H runs along the diagonal. Dots stick on one side, then jump.
- In closed mode, the corridor instead shows the softmax transition width, about 1/β.
- Hover a dot for band frequency and scores. Click a dot to audition that band solo; click again to release.

### Influence curve editor

- X: 40 Hz–16 kHz, log. Y: +1 = full duck at top, −1 = full boost at bottom, 0 = no influence.
- Drag to draw. Shift-drag draws smoothed. Alt-click resets to flat.
- `mirror` links A→B and B→A. Unlink to create hierarchy.
- Both files' LTAS curves draw faintly underneath, so you can see where each file lives.
- In closed mode, the editor relabels its axes as sharpness (mean) and favoritism (difference).

### Whole-file contention map

- Computed in Node from both sidecars, the current settings, rates and offsets. It runs over one length of A's timeline, debounced 500 ms after any change.
- Click to seek. Both playheads move, keeping their relative offset.
- In active mode, the future isn't knowable, so the map shows each file's coverage heatmap instead.

## Outputs and modulation

The device outputs the stereo mix plus four control signals, each mappable to Live parameters and sendable as CV.

| Output | Range | Definition |
| --- | --- | --- |
| Audio | Stereo | Processed A + B (+ L per `liveRole`), through a soft clipper at −0.3 dBFS |
| `contention` | 0–1 | Energy-weighted mean over bands where both sources are above `floor` of 1 − \|S'\_A − S'\_B\| / 24 |
| `shareA` | 0–1 | Energy-weighted fraction of bands owned by A (B's share = 1 − shareA − unowned) |
| `flipRate` | 0–1 | Ownership changes per second across all bands, normalized to 32 flips/s. Regime-change detector |
| `liveShare` | 0–1 | Fraction of bands L owns (`live` on only) |

**Mapping inside Live:** each control signal gets a Map button that targets a parameter via `live.remote~`. Live 12's native modulation route may be cleaner; that needs checking (open questions).

**CV out:** an M4L audio effect has only one stereo output, which the mix uses. A companion device, **MMM CV**, receives the four signals via `send~`/`receive~` and outputs any two as DC audio. Route its track to a DC-coupled interface output to drive the modular rig, the same way Ableton's CV Tools works.

## Max implementation

The engine, playback and band processing all live in one `gen~`, so playheads, descriptor reads and gains share one sample clock. Node handles anything slow; the UI only reads.

### Patch structure

```
MMM.amxd                      device: live.* params, strip UI, Expand button
├── p engine                  gen~ mmm.engine  (playback, follower, engine core, band bank)
├── p fft                     pfft~ mmm.fft 2048 4  (xover = FFT path)
├── p stream                  2 × sfplay~ per file (current + cue voice)
├── node.script mmm-node.js   decode, analyze, sidecar I/O, contention map, forecast
├── p ui                      v8ui plane + curves, jit ribbon, contention map
└── p window                  expanded view (pcontrol / thispatcher)
mmm_engine.genexpr            engine core, shared by codebox
mmm-engine.js                 JS port of engine core for forecast + map
```

### Buffers

| `buffer~` | Contents | Written by | Read by |
| --- | --- | --- | --- |
| `---audioA`, `---audioB` | Audio, RAM mode | `replace` on load | `gen~` `peek`, cubic interpolation |
| `---descA`, `---descB` | Band dB, float, length nframes × 32, frame-major | Node, via file → `buffer~` import | `gen~` `peek` at frame × 32 + b |
| `---state` | Per source per band: score, gain, owner; plus scalars | `gen~` `poke` every control tick | UI via `jit.buffer~`, 30 fps |
| `---hist` | Ribbon history ring | UI | UI |

The `---` prefix gives each device instance unique buffer names.

### Engine core

- Written once in GenExpr (`mmm_engine.genexpr`), runs every 220 samples (5 ms at 44.1 kHz) inside a `codebox` counter.
- `Data` objects hold per-band smoothed gains, owners and hold timers.
- Gains are linearly interpolated per sample into the LR bank, or written to a `buffer~` that the `pfft~` reads per frame.

### Forecast parity

The ribbon forecast and contention map run the engine in JS (`mmm-engine.js`), not in `gen~`. Two implementations will drift, so a golden test harness feeds the same descriptor slices and settings to both and checks that gains agree within 0.5 dB. That test gates every engine change.

### Persistence

- Parameters and curves save with the Live set.
- File paths are stored in a parameter-enabled `pattr` and resolved on load. If a file moved, the device shows a relink prompt.
- Live's Collect All and Save won't gather these files or their sidecars. See open questions.

## Performance and memory budget

Audio RAM is the only real constraint: two 60 min stereo files cost 2.5 GB in RAM mode, so `stream` defaults on above 20 min. Descriptors are negligible.

### Memory per file (44.1 kHz)

| Item | 10 min | 30 min | 60 min |
| --- | --- | --- | --- |
| Audio, RAM, stereo float32 | 212 MB | 635 MB | 1.27 GB |
| Audio, RAM, mono float32 | 106 MB | 318 MB | 635 MB |
| Audio, stream | \~2 MB | \~2 MB | \~2 MB |
| Descriptors in RAM (float32) | 3.8 MB | 11.5 MB | 23 MB |
| Sidecar on disk (int8) | 1.0 MB | 2.9 MB | 5.8 MB |

At 48 kHz, audio figures are about 9% higher.

### CPU (estimates, to be measured in Phase 1)

- **LR bank, 32 bands:** 31 LR4 splits × 4 biquads ≈ 124 biquads per channel, plus allpass compensation. Two stereo files is roughly 500–1000 biquads per sample. The guess is 5–10% of one core; `engineBands` = 16 halves it.
- **FFT mode:** 2048-point, overlap 4, per channel per source. Likely cheaper than LR at 32 bands.
- **Engine core:** 32 bands × 3 sources every 5 ms. Negligible.
- **Analysis:** decode-bound. Target under 60 s per 60 min file on an M-series Mac. No measured figure yet.
- **Forecast:** up to 10 s × 50 frames/s × 32 bands per UI frame in JS. Cap at 15 fps if it shows up in profiling.

## Failure modes and mitigations

| Failure | Cause | Mitigation |
| --- | --- | --- |
| Swiss-cheese / musical noise | Isolated bands flipping independently | Gate 32 bands, never FFT bins; spread; per-bin gains interpolated across band edges |
| Pumping | Fast release on broadband events | Asymmetric attack/release; lookahead so ducks start early and recover slower |
| Ownership flicker | Near-equal scores | Hysteresis bonus + `holdMs` |
| Quiet-passage blowup | Prominence of noise floors | `floor`: sources below it don't compete |
| Level creep / clipping | Closed mode gives owners +3 dB; boosts stack | `maxBoost` clamp; soft clipper at −0.3 dBFS |
| Sample-rate mismatch | File sr ≠ Live sr | Descriptors indexed by time (hop in ms); playback resamples |
| Stale sidecar | Same-size edit mid-file | Reanalyze button |
| Read-only source folder | Network share, locked drive | Application Support cache fallback |
| Half-written sidecar | Analysis killed | Temp dir + atomic rename; validation on load |
| Load stall | 60 min analysis | Analysis in Node; playback starts before masking is ready |
| RAM exhaustion | Two 60 min stereo files in RAM | `stream` default above 20 min; warn before loading over 2 GB |
| Active-mode chase | Both playheads jumping to escape each other | Turn-taking; `dwellMin` |
| Engine/forecast drift | Two implementations | Golden parity test, 0.5 dB tolerance |
| Self-feedback | Output routed to own input with `live` on | Correlation detector, warning only |
| Lost files on Collect All | M4L-referenced files aren't collected | Relink prompt; see open questions |

## Build phases and acceptance criteria

Five phases. Each one ends with a playable device, and each gate below is a pass/fail check.

### Phase 0 — Analysis and sidecar

- [ ] Node analyzes a 60 min WAV in under 60 s and writes a valid `.mm/` directory.
- [ ] A killed analysis leaves no valid-looking sidecar.
- [ ] A copied file (new mtime, same content) reuses its sidecar.
- [ ] A read-only source folder falls back to the Application Support cache.
- [ ] Descriptors plotted in Python match a librosa reference within 1 dB per band.

### Phase 1 — MVP engine

Passive playheads, RAM mode, LR bank, `mode`, `alloc`, `spread`, `hyst`, `look`, flat curves with `depth`.

- [ ] With depth = 0, output nulls against a plain sum to below −90 dB (LR magnitude flat, phase compensated).
- [ ] Every switch is audible on a reference pair (drone + speech).
- [ ] No zipper noise at attack = 1 ms.
- [ ] CPU measured and recorded for 16 and 32 bands.

### Phase 2 — UI and outputs

Ribbon with forecast, prominence plane, curve editor with mirror, contention outputs, MMM CV.

- [ ] Forecast and `gen~` agree within 0.5 dB on the golden test set.
- [ ] UI holds 30 fps with two 60 min files loaded.
- [ ] Curves save and recall with the Live set.

### Phase 3 — Live, FFT, stream

`live` + `liveRole`, `xover` = FFT, `stream`, `mono`, whole-file contention map.

- [ ] Stream mode plays two 60 min files using under 50 MB of device RAM.
- [ ] FFT mode nulls against a plain sum at depth = 0, latency-aligned.
- [ ] Contention map recomputes within 2 s of a settings change.

### Phase 4 — Active playheads

`cand.u32` + `shape.i8` in the sidecar (schema v2), decision loop, coverage heatmap, cued jumps in stream mode.

- [ ] Over 30 min, active mode visits at least 70% of each file at `explore` = 0.5.
- [ ] No two consecutive jumps by the same source when `activeOn` = both.
- [ ] Jumps in stream mode land within 5 ms of target.

## Open questions

- **Name.** MMM is a placeholder.
- **Device type.** Audio effect (gets live input, sits on an audio track) or instrument (MIDI-triggerable, no input)? The spec assumes audio effect.
- **Stereo descriptors.** Mono-sum analysis can't see a file that's loud only on one side. Per-channel descriptors double the sidecar and the engine. Worth it?
- **Low-band resolution.** A 4096 window smears highs; a 1024 window can't resolve bands below \~150 Hz. A two-resolution analysis (4096 below 300 Hz, 1024 above) is better but complicates the format. v1 or v2?
- **Live 12 modulation.** Is there a native modulation-routing object that beats `live.remote~` for the Map buttons? Needs checking against current Max docs.
- **Engine in gen\~ vs. a C++ external.** If forecast parity becomes painful, one compiled core (min-devkit) used by both audio and forecast removes the drift problem, at the cost of build tooling.
- **Portability.** Collect All won't gather the files or sidecars. Options: a "Collect into project" button that copies both files and sidecars into the Live project folder, or accept manual relinking.
- **Quantized regimes.** Should ownership flips optionally snap to Live's beat grid, for use in rhythmic contexts?
