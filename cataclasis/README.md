# Cataclasis

Stereo Max for Live audio effect. Play a 12 × 6 sheet of stressed rock. Each fracture releases a
short piece of the input, strikes a mode, and pushes the four surrounding tiles towards failure.
On an empty track, Creep drives the process. It starts with Creep up.

For a first pass, turn on Hold and drag a line across the map. Release Hold, then move Step
while the cracks propagate. For just the recorded material, turn Ring and Creep down, put
Dry/Wet at 100% and feed it a drum loop. See [the manual](../manuals/cataclasis.pdf) for
three more starting points.

## Model

- Five one-pole low passes at 110 × 2.85ⁿ Hz, capped at 0.4 × sample rate, split the DC-blocked
  input by successive differences. The six bands sum back to the signal. Each row loads from
  the greater absolute channel level with a 56 ms peak decay. Shock responds to rises since
  the previous step. Creep adds a separate load even on silence.
- Resistance and initial stress vary by tile in repeatable patterns. Every step gathers the
  previous step's releases before committing any new ones. At threshold 1 a tile releases its
  entire load and returns to 0. Hold allows stress to build to 1.35. Drain zeros both stress
  and pending transfers. Rupture adds 0.48. A map gesture addresses one tile per event.
  Very fast drags can skip cells when Max coalesces parameter messages in a signal vector.
- The horizontal weight per neighbour is 0.24875 × Spread × (1 + Shear), the vertical weight
  uses (1 − Shear). With normalized controls the sum is at most **0.995**. Missing neighbours
  dissipate their share. With no new loading the field must eventually settle. The nonlinearity
  at the threshold means a small push can still free a large amount of previously stored energy.
- A break opens a stereo tap of its own band. Column 0 reads now, column 11 reads Time ms ago.
  The age latches on a strike. A retrigger crossfades from the previous tap over 2 ms. Gate sets
  the exponential window's T60, Attack smooths it. Recording always continues.
- A second layer sounds a complex pole per tile, chromatic from bottom left to top right, with
  stable per-tile tuning offsets. Warp spans ±7 semitones. Each strike latches the rotation,
  Decay changes the radius continuously. Grit follows the faster window. Ring controls both.
  Shards controls the recorded layer. Stereo balance follows the column before M/S Width.
- The native parameters own saved state. Pressure, windows, rolling history and click gestures
  are transient. The display buffer carries 72 stresses, 72 flashes, the fracture counter,
  Hold state, two peaks and the limiter gain. The bars above the meters light during limiting.

## Bounds and cost

Audio never feeds back into the recorder. Each ringing mode contracts by exp(−6907.755 /
(sample rate × Decay in ms)) per sample, at most about 0.99999551 at 192 kHz and 8 s.
Real and imaginary components clamp to ±2 and NaNs reset to zero. Mode gain fades at
0.43–0.45 × sample rate. Changing Root or Warp takes effect on the next strike.
The input guard zeros NaNs and clamps infinities to ±8. Stress is bounded to [0, 1.35].
Small states get denormal protection or stop updating below 1e−6. Continuous controls slew
over 8 ms. Drive pushes a tanh followed by DC blocking. After the dry blend and trim, a linked
peak limiter targets 0.90 with 180 ms release and a final ±0.966 sample clamp. No lookahead
or reported latency. A tile can wait one step before firing. Hard saturation can alias.

The 192004 × 12 history costs about 17.6 MiB per instance. Time spans the full second through
192 kHz and caps at 192000 samples above it. The engine inspects 72 tiles per sample, skips
quiet voices and updates the redistribution in two passes per step. Long tails, dense breaks
and high sample rates cost more CPU. No oversampling. Host CPU has not been measured.

## Build and check

From this folder, run

```sh
python3 scripts/build.py
node --test tests/*.test.cjs
node tests/render.cjs
```

The build writes the frozen device, editable patch and loose dependencies under `device/`.
The script embeds the GenExpr and all three JS files. The tests check the collective, patch
connections, native ranges, theme layout, JS gestures and an offline translation of the actual
generated GenExpr. The grammar check uses Live's bundled parser if present. The render writes
a 16-second 24-bit stereo WAV at 48 kHz using a synthetic input and a seeded noise source.
The manual source is `docs/manual.html`. Regenerate it with
`weasyprint docs/manual.html ../manuals/cataclasis.pdf` with the Grimoire fonts installed.

Offline checks cannot confirm native compilation, audio or interaction. In Live, load a fresh
copy of the frozen file, check Creep on silence, drag across the map, toggle Hold, try Rupture
and Drain, then check the input taps with Ring off. Save and reopen a test set to check recall.
If the codebox fails, open the generated Max patch in Live's bundled Max for the compiler message.
