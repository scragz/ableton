# Amalgama

Max for Live **Instrument**: a mutual masking mixer. Two long files (10–60 min) play at once and
give up spectral space to each other band by band, driven by descriptors analyzed once and cached in a
sidecar. Live input can join as a third participant: any track, picked in the **Source** menu (the
device's extra audio input, `plugin~ 3 4`, routed through the Live API's DeviceIO and saved with the device). Every design fork in the spec is a switch.
Spec: `docs/amalgama-spec.md` (working title MMM).

Build: `python3 scripts/build.py` → `device/Amalgama.amxd` (frozen, single file) plus the editable
`device/Amalgama.maxpat`, `device/amalgama.gendsp` and loose deps.

## Scope of this build

Phases 0–3 of the spec: analysis + sidecar, the full engine with every Phase 1 switch, LR bank,
UI (ribbon with forecast, prominence plane, curve editor, contention trace and map), the four control
outputs with Map buttons, live input (Masker / Participant), FFT crossover, Disk streaming, Mono.

Not built: **Phase 4** (active playheads, `cand.u32` / `shape.i8`, the `play` switch and its knobs:
there is no Passive/Active switch until it does something) and the **MMM CV** companion device (a
single .amxd was asked for). The four control signals already go out on `send~ amalgama.contention`,
`amalgama.shareA`, `amalgama.flipRate`, `amalgama.liveShare` for a future companion.

## Instrument layer (2026-11-16, after Make Noise / soundhack Spectraphon)

The masking engine alone is a dynamic EQ: it can only subtract. This layer makes the conflict playable.
Everything below is exact in the JS core where it touches ownership (parity-gated) and gen~-only where it is
output stage.

**Face.** Left to right: File A | Source A | Mod A | File B | Source B | Mod B | **Bus** | **Output**
(1530 px; B is A shifted by `SIDE_DX`; a mirrored layout was tried first and dropped). The **Engine** toggle
(File A) swaps Source, Mod, the Bus knobs and Output for the policy controls (mode / alloc / spread / hyst /
look / mirror, cut / boost / floor / threshold / beta / attack / release / slope / hyst / hold / look), Live,
Signals and System. Files, ribbon, trace, tuning beacon and Link stay on both pages. The Prominence plane is
only in the Expand window. Pages hide / show widgets by name (`Maxobj.hidden`), so every control stays a
top-level parameter wired to the control script; engine-page widgets are built hidden. **Expand** is on File B.

| Control | What it does |
| --- | --- |
| **Depth** (−100…+100 %) | + carves (the masking engine, unchanged). − **drives**: each file follows the other's spectral envelope (dB below its loudest active band, floor −48 dB, scaled by the curves): spectral AM / cross-gating, always "open"; live input still carves. An automatic makeup (each file's power-weighted mean cut, inverted, 0–24 dB, × drive × the other file's presence, 300 ms) restores the level on the kept output; a silent partner still gates (no input, no output), a partner that isn't playing at all passes the file. |
| **Focus** (per side, ±100 %) | Mask contrast and speed. Cuts become `maxCut · u^(4^focus)` (u = cut / maxCut): − hard / gated, + soft. Attack and release × 8^focus. Applies to arrays too. |
| **Reveal** (per side, 0–100 %) | Spectraphon's Partials: opens bands low → high (each over 1.5 bands of the knob), A's odd bands trail by 0.75, B's even bands. Scales what is played *and* what the engine hears (a hidden band doesn't compete). |
| **Source** (per side) | Where the file's descriptors come from. **Follow**: playhead + Slide offset (cubic, ±10 s of file time, 50 % = none; the mask can come from the file's future or past). **Scan**: Slide (or a Keys note) + clock steps pick a position across the file (no lookahead). **Array**: the file's gains come from a captured array, scanned the same way. |
| **Slot / Capture / Step / Clock** | 16 array slots per side. **Capture** toggles: records the file's smoothed gains (what it heard), 1024 rows of 32 bands — free-running every 2 ticks (10.24 s), or one row per clock edge if a clock fired in the last 3 s (Spectraphon's rule). The row count updates as it goes, so a stopped capture is usable. **Clock**: Off / Notes (any MIDI note-on steps) / Keys (the note picks the position, C1…C6) / 1/32…1 Bar (tempo-synced metros, run with Live's transport). A step moves one row (Array) or 1/1024 of the file (Scan). The offset resets on transport start and Source / Clock changes. |
| **Mod** (per side) | Off / Env (the *other* file's level, −60…0 dB → 0…1) / Contention / S&H / Smooth / Tri / Ramp, Rate 0.02–20 Hz, into Slide, Focus, Reveal (tick rate, 5 ms). |
| **Bus A / Bus B / Tone** | Spectraphon's FM bus as a tape head: the other file's low-passed mono (Tone 20 Hz–20 kHz) offsets the read position by up to ±25 ms × index² — phase modulation, positions and descriptors untouched, both directions at once without feedback. RAM only (dimmed for Disk sources: sfplay~ has no per-sample read offset). |
| **Link** (Off / Link / Just) | B's rate = A's rate × Rate B (Rate B becomes a ratio). Just snaps the ratio to the nearest just interval (1, 16/15, 9/8, 6/5, 5/4, 4/3, 45/32, 3/2, 8/5, 5/3, 9/5, 15/8, by octaves). The **beacon** reads the effective rates (attraction included): line-two colour for unison / octave, fifth, fourth; handle-two colour for thirds and sixths (within 12 cents), with the interval and cents. |
| **Pan** | Ownership as space: each band leans toward its owner (A left, B right), 60 ms smoothing, cos balance. FFT path unpacks the packed L/R spectrum per bin pair to apply separate L / R gains. |
| **Out** | Kept → Removed per band: `(1 − r)·g + r·(1 − g)` (Reveal included in g, makeup on the kept part only), applied per band in LR and per bin in FFT, so the halves are exactly complementary (tested < −80 dB). |

**Arrays on disk.** `~/Library/Application Support/Amalgama/arrays/amalgama-arrays-{A,B}.wav`, one per side
(like Spectraphon's SD card, shared across Sets). Mono, 16 × 32800 samples: per slot a 32-sample header
(row count / 1024) and 1024 rows × 32 band gains stored as dB / 64, so the data survives whatever sample
format buffer~ writes. Written (`samptype float32`, `writewave`) when a capture ends; read at load if present.

**Not modelled in the forecast / map**: Array gains (they change gains, not ownership) and modulation. Scan
positions are relayed from gen~ (state 665/666) so the ribbon forecast follows Slide / Keys / clock.

**Found while testing.** Drive on material that alternates in time (call and response) is mostly silence: each
file is gated by the other's absence. That is Spectraphon's SAM behaviour; on continuous long files both are
active nearly all the time. The two 20 s scratch files are this case (renders in `.scratch/renders/instrument/`).

## Attraction and the varispeed warp (beyond the spec)

**Varispeed warp (fixes a spec gap).** Varispeed transposes: at rate r, native frequency f sounds at
r·f, but the spec reads the unshifted descriptors. Every tick, each file's 32-band row and its LTAS are
remapped before scoring: physical band b collects the native energy in [edge_b / r, edge_b+1 / r],
integrated over a piecewise-constant power density on the ERB scale (power-conserving, interpolates
between bands, −120 dB where the range leaves 40 Hz–16 kHz), then merged to 16 bands if needed. Rate 1
is an exact identity. The lookahead read position already scaled with rate. Live input isn't warped.
Measured against an analysis of what the device actually played: median 0.3–0.4 dB on a dense spectrum
at 2× and 0.7×. **Limit:** sparse partials smear. The descriptors know a band's energy, not where in the
band a partial sits, so a drone's harmonic gets spread over the bands its range straddles (median 2.5 dB
for a 6-harmonic drone at 2×, single bands off by 20 dB). Wow / flutter would ride the same warp.

**Attraction.** Contention drives a temporary detune: contention → rate → spectral shift → contention.
The decks move apart symmetrically: separation `sep` in octaves, A at base × 2^(+sep/2), B at
base × 2^(−sep/2). `sep` is integrated every tick and the positions integrate the rate, so it nudges
instead of seeking.

- **Attraction** (−100…+100 %): sign and strength. **Range** (0–12 st, default 3): the most separation.
  **Time** (0.1–20 s, default 2): the time constant. Range and Time dim while Attraction is 0.
- **+ (repel):** `dsep/dt = (R/T)·a·C·(−dir) − sep/T`. Equilibrium |sep| = attraction × range ×
  contention(sep), so attraction × range is the most it will ever detune, it slides back to 1× as contention
  falls, and the fixed point is stable because contention falls as the decks separate.
- **− (seek collisions):** `dsep/dt = (R/T)·|a|·(1 − C)·dir − 0.2·sep/T`: seeks harder the less they
  collide, a weak leak toward 1×.
- **Direction.** Contention is a scalar and symmetric in the sign of the detune: it says how hard to move,
  never which way. That's enough for "apart" but not for "toward a collision". The direction `dir` is the
  slope of A/B spectral overlap (Bhattacharyya-style, on the warped engine-band powers) against relative
  shift, A moved up vs down half a band, smoothed (100 ms) and soft-signed. Positive descends it, negative
  climbs it. Contention is smoothed at 150 ms for the controller. No index.
- Seeking climbs to the **nearest** overlap maximum, not the global one: a harmonic drone transposed 2 st
  found the minor third where B's 5th lands on A's 6th.
- The forecast and the contention map run the same controller (Node gets sep and both EMAs with the
  engine state), so the ribbon predicts the detune too. Disk sources follow the effective rate through
  `sfplay~ speed` at the UI rate (~30 Hz, resent only when it moves by more than 0.02 %).
- The file displays show the current effective rate (×1.059) whenever it isn't 1.

**Limits found while testing it**

- **The loop works at band resolution.** An ERB band is about 2.5 st wide near 1 kHz, so detunes of a
  semitone or two barely change the band energies. Identical drones pushed 2 st apart moved contention
  1.0 → 0.98. Hence the 3 st default Range. A single resonance pushed apart: 1.0 → 0.91 / 0.85 / 0.75
  at 2 / 4 / 7 st range.
- **Prominence mode is nearly blind to transposition of stationary material.** The row and its LTAS warp
  together, so prominence (E − LTAS) barely moves and contention stays ~1: + attraction sits at full
  Range on two drones (there's a test pinning this down). Absolute mode sees the shift. A fix if you
  want one: drive the controller with contention × spectral overlap at zero shift (the controller
  already computes the overlap), which falls with any spectral separation regardless of mode.

## Architecture

| Part | File | Role |
| --- | --- | --- |
| Audio | `src/amalgama.genexpr` (gen~) | Playheads (RAM `buffer~` reads, or `sfplay~` inputs in Disk mode), live band follower, engine tick every 5 ms, LR4 tree or STFT, mix, soft clipper at −0.3 dBFS, state buffer for the UI |
| Engine core (JS) | `src/amalgama-core.js` | The same tick in JS; drives the ribbon forecast and the contention map; the parity reference |
| Node | `src/amalgama-node.js` | Decode, analysis on worker threads, `.mm/` sidecar, descriptor WAV for gen~, mono copies, forecast, contention map |
| Routing | `src/amalgama-routing.js` (js) | Fills the Source menu from `this_device audio_inputs 1` and sets its routing type, then taps the source Post FX (Krisis's approach) |
| Control | `src/amalgama-control.js` (js) | Starts Node, parameter marshalling, file/buffer/sfplay~ loading, transport, curves, Map buttons, forecast relay, feedback detector |
| Views | `src/amalgama-{panel,file,ribbon,plane,trace,meters,curves,cmap,side,beacon}.js` (jsui) | Face (two pages), file displays, ribbon, plane, trace, signal meters, side status (source position / array / capture, mod meter), tuning beacon; Expand window: contention map, curve editor, big ribbon / plane / trace |

**Engine start-up.** Same as Coagula: `node.script` won't run a script that only exists inside a
frozen device, so the control script writes the embedded `amalgama-node.js` (core + node, bundled by
the build) to `/tmp/amalgama-node-<hash>.js` and scripts a `node.script` for it.

**State buffer** (`---state`, 1024 samples, written by gen~ every tick):
0–95 spread scores S′ (A, B, L; −999 when not competing), 96–191 smoothed gains dB, 192–223 owner,
224–319 band energy, 320–383 challenger / hold, 384–387 the four control outputs, 388–399 positions,
run flags, tick counter, band count, availability, tick ms, latency; 656 attraction separation (octaves),
657–658 effective rates, 659–660 the controller's contention / overlap-slope EMAs; 400–655 a ring of (live input dB,
files-only output dB) per tick for the feedback detector.

## Differences from the spec

- **FFT path is an STFT inside the gen~, not `pfft~`.** `fftin~` offers hanning / hamming / blackman /
  triangle / square (no sqrt-Hann without a user window buffer), its normalization is undocumented, and
  `pfft~`'s latency is window − hop (1536, not 2048). Writing it in GenExpr gives sqrt-Hann both sides
  with a known overlap-add gain (2 at hop N/4, scaled out), gains straight from the engine (no gains
  buffer), L/R packed into one complex FFT per source, exact 2048-sample latency, and an offline null
  test. RAM sources read 2048 samples ahead so the files stay on their playheads; Disk sources and live
  input are delayed by it. The three sources' frames are staggered across the 512-sample hop.
- **Disk positions come from `sfplay~`** (position + roundoff outlets, ms) instead of an integrator:
  `sfplay~` takes its speed as a float (right inlet / `speed`), not a signal, and seeks are deferred to
  low priority, so integrating the rate in gen~ would drift from what is actually playing. RAM mode
  integrates the rate as specified. `sfplay~` speed is sent as the rate itself on the assumption that
  it resamples files to Max's rate (its `srate` message "interprets" the file's rate); verify by ear
  with a 48 kHz file in a 44.1 kHz set.
- **Curves are stored in one `pattr` blob** (128 values: A→B, B→A, L→Files, Files→L), not four
  multisliders. Same persistence (saved with the Set, not automatable); a parameter-enabled `pattr` is
  already proven in this repo (Coagula) and the multislider's stored type isn't documented. One undo
  step per editor stroke.
- **Curve default is +1** (full influence) so Depth alone sets the amount, as Phase 1's "flat curves
  with depth" implies. Alt-click / Flat resets to +1 (Favor resets to 0).
- **Start offsets are 0–100 % of the file** (a parameter's range can't follow the loaded file).
- **`stream` is a three-way Auto / RAM / Disk** (Auto = Disk at 20 min and longer, the spec's
  default rule). `mono` applies to RAM mode (a mono-summed float copy is written to the cache and
  loaded; `buffer~` always loads every channel of a file).
- **Loop wraps to the start of the file**, not to the start offset (start = where play begins and
  where the transport resets to). Same in RAM and Disk mode.
- **Instrument, not Audio Effect.** It's built around the files, so it sits on a MIDI track and needs no
  audio in. An Instrument's main input is silent, so live input comes from the extra input 3-4 (Source
  menu, starts at No Input). MIDI is ignored.
- **Live input is muted when Live is off** (the output is the mix of the files).
- **Live depth** scales everything involving live input, both directions; Depth scales file↔file.
  In Closed mode the files' gains blend from the two-way to the three-way softmax by Live Depth.
- **16 engine bands**: descriptors and LTAS merge by power sum, curves average pairs, and the spread
  slope is scaled ×2 per engine band so the physical spread stays the same.
- **Ownership flips** count every change of owner (including to / from none) for `flipRate`.
- **Contested** (ribbon) = both files active and |S′A − S′B| < H (1.5 dB when hysteresis is off).
- **Ribbon** is drawn in jsui (mgraphics, vertical runs coalesced), not `jit.matrix` → `jit.pwindow`.
  40 ms per column; strip 1 px, window 2 px per column; forecast 10 s ahead at 10 ms engine steps,
  refreshed ~5 Hz (6 ms of Node time per refresh at 1x, ~11 ms with a rate != 1, ~15 ms with attraction moving
  the rates: the warp's pow/log per band dominates), live input treated as absent; it ages left
  between refreshes. Against 5 ms steps, 1.6% of ribbon cells differ in owner (two hour-long files).
- **Contention map** runs the core at 100 ms steps from a fresh state (smoothing and hold are coarse
  at that rate); recomputed 500 ms after any settings, rate, loop, curve or position change.
- **Feedback detector** correlates the live input's level with the *files-only* output level at lags of
  0–200 ms (the device's own pass-through doesn't count). Warning when r > 0.9 and the input is above
  −50 dB. Heuristic; warning only, as specified.
- **Map buttons** use `live.remote~ @normalized 1` on the selected parameter (Materia's pattern); the
  target paths are kept in a `pattr` blob. Live 12's native modulation routing wasn't investigated.
- **Cache fallback** is `~/Library/Application Support/Amalgama/cache/<key>/` (name, not MMM). Descriptor
  WAVs for gen~, mono copies and ffmpeg/afconvert conversions live beside it (`desc/`, `mono/`, `decoded/`).
- Formats: WAV / RF64 / AIFF / AIFC natively; others via `ffmpeg` (PATH, Homebrew, /usr/local) or
  macOS `afconvert`, else refused with a message. **macOS only** as built (`/tmp` extraction).

## Spec issues found

- **Absolute + Open is nearly inert.** Absolute scores are band levels in dBFS; the threshold range is
  −12…+24 dB. Program material sits around −20 to −50 dBFS per band, so nothing exceeds θ unless a file
  is very hot (tests use a −1 dBFS drone to show it works at all). Closed mode is shift-invariant, so
  Absolute works there. Options: extend θ to −60 dB in Absolute, or score Absolute as `E − floor`.
- **FFT latency** is 2048 here by construction; `pfft~` 2048/4 would be 1536.
- **A stationary file has prominence ≈ 0 everywhere** (it sits on its own LTAS), so in Prominence mode
  a drone never ducks anything and gets ducked by every event in the other file. That is the design,
  but it surprises: the "drone + speech" reference pair is one-directional in Prominence mode.

## Acceptance gates

| Gate | Status |
| --- | --- |
| 0: 60 min WAV analyzed in < 60 s, valid `.mm/` | 60.4 min 16-bit stereo: 3.0 s on 3 workers (4-core Linux VM on this Mac), 5.5 MB sidecar; `node tests/perf_hour.cjs <wav>` |
| 0: killed analysis leaves no valid-looking sidecar | automated (temp dir + rename; validation before swap) |
| 0: copied file reuses its sidecar | automated (key ignores mtime) |
| 0: read-only folder → Application Support cache | automated (skipped when run as root) |
| 0: descriptors match a reference within 1 dB | numpy reference (librosa isn't installed; same FFT and window): worst 0.25 dB (the quantization step) over 4,026 sampled frames of the hour file and every frame of the synthetic set |
| 1: depth 0 nulls below −90 dB | automated: LR vs the allpass-compensated sum, FFT vs the latency-aligned plain sum |
| 1: every switch audible on drone + speech | automated as "output changes by more than −40 dB"; by ear: yours |
| 1: no zipper at attack 1 ms | automated structurally (gains move ≤ one tick-step per sample, linear across the 5 ms tick); by ear: yours |
| 1: CPU for 16 and 32 bands | **not measured** (needs Live) |
| 2: forecast and gen~ agree within 0.5 dB | automated golden parity over the switch grid, curves, live input |
| 2: UI holds 30 fps with two 60 min files | **needs Live** |
| 2: curves save and recall | **needs Live** |
| 3: Disk mode under 50 MB with two 60 min files | **needs Live** (RAM is released with `sizeinsamps 1`) |
| 3: FFT nulls latency-aligned at depth 0 | automated |
| 3: contention map within 2 s of a change | 0.5 s for an hour of A at 32 bands (0.3 s at 16) + 500 ms debounce |

## Testing

Automated checks cover logic, DSP through an offline harness, and packaging. They never replace
loading the device in Live. Build first (`python3 scripts/build.py`); the js and amxd tests read `device/`.

- `node --test tests/analysis.test.cjs` — decoders, levels, hop, LTAS, sidecar validity / crash safety /
  key, descriptor WAV, mono copy, the Node message flow through a fake max-api, read-only fallback.
- `node --test --test-concurrency=1 tests/gen.test.cjs` — the real GenExpr, translated to JS by
  `tests/genharness.cjs`: null tests, switches, zipper bound, output bound, Disk inputs, transport,
  audition, live routing, the varispeed warp against an analysis of the played output, attraction
  (+ / − / relax / the Prominence limit) (~2 min).
- `node --test tests/parity.test.cjs` — golden parity, gen~ vs core (the gate for engine changes), including
  the warp at rate ≠ 1, the attraction separation tick by tick, drive, focus, reveal, follow offset, scan, link.
- `node --test tests/instrument.test.cjs` — Out complement (LR / FFT), Reveal, Pan (LR / FFT unpack), Bus (RAM vs
  Disk), Link, arrays (clocked / free capture, playback, stepping, focus), mod sources, Keys, drive makeup.
- `node --test tests/js.test.cjs tests/amxd.test.cjs tests/bundle.test.cjs` — ES5 syntax and runtime
  (post-ES5 builtins deleted), control paths, every view painted at strip and window size; the frozen
  container, parameters, geometry and wiring; the embedded Node bundle on its own.
- `node tests/genexpr_check.cjs` (on a Mac with Live) — parses the codebox with the GenExpr grammar inside
  Live's bundled Max, flags names that collide with gen operators, and walks the block scopes for reads of
  variables declared only inside a branch. gen~ in Live only logs "failed to compile genpatcher"; this gives a line.
- `python3 tests/descriptors_ref.py <wav> [<sidecar dir>]` — the descriptor reference check.
- `node tests/perf_hour.cjs <long.wav>` — Phase 0 timing on a long file (sidecar to a temp dir).
- `node tests/render.cjs <a.wav> <b.wav|-> [seconds] ['{"p_depth":1}']` — offline audition WAV.

**Checked in Live (12.4.6 / 12.4.7, Oct 2026):** the codebox compiles, the files play from Disk, the
masking engine changes the sound with Depth, Attraction and varispeed keep the descriptors alive.
**Not yet checked:** the Source menu (live input on an Instrument), the Expand window, Map buttons,
Set save / reopen, CPU, RAM mode with two files.

**Live-only gen~ traps found here** (none showed up offline; the harness runs the GenExpr as JS):
- Variables read after an if/else must be declared before it (block scope). `genexpr_check` catches it.
- A brace-less `for` body didn't run: the band-edge table it filled read back as zeros, so every
  warped band (any rate other than 1x) was -120 dB and the ribbon went blank. All loops are braced;
  the edges are computed inline; `genexpr_check` flags brace-less loops.
- Reusing a top-level name for a different value inside a block (`frB`) failed codegen with
  "undeclared identifier". Per-source reads now use their own names (`rpB`, `fiB`, `loB`, ...).
- The real compiler messages are in `~/Library/Preferences/Ableton/Live <version>/Log.txt`; the
  folder changes with every Live update.
- `node tests/gains_real.cjs <a.mm> <b.mm> [start s] [seconds]` runs the JS core on two real sidecars
  and reports how A's and B's gains relate (correlation, one-sided share) per mode.