# Moirai

Max for Live instrument (`Moirai.amxd`): three tape loops spun from one shared sample. Each loop is
one of the fates: **Clotho** spins, **Lachesis** measures, **Atropos** cuts. The three engines are
identical and so are their defaults, so a double-click on any knob lands in the same place on all three.
The default Chain routing (Clotho → Lachesis → Atropos) is the only thing that sets them apart until you
do: give Clotho a Scan, Lachesis a different speed, Atropos the Shears.

Drop a sample on the Source well. You hear it straight away through **Dry**. The loops come round
after 4 s, and from then on the three tapes keep accreting and wearing into each other.

Manual: `manuals/moirai.pdf` (source `docs/manual.html`).

Build: `python3 scripts/build.py` → `device/Moirai.amxd` (frozen, single file). GenExpr is generated
by `scripts/dsp.py`: the three fates come from one template, with no GenExpr functions. The
controller and display scripts get their tables (gen names, scaling, defaults, roster, layout)
generated into a header by `build.py`, so widget defaults and engine defaults cannot drift apart.

## Engine (one fate)

**Source head.** Each fate reads its own window of the shared sample: **Position** (where), **Window**
(10 ms – 120 s, clamped to the file), **Scan** (the window drifts through the file at −2…+2× real
time; 0 = fixed, moved on at each wrap; moving Position drops the accumulated drift, so the dial points
where it says), **Spray** (where in the window the head restarts at each wrap).
The head plays at the file's own rate. Two read heads follow the target position (window start + the
head's way through the window): when the active one is more than 20 ms (or half a window) from it, the
other starts at the target and they crossfade over 30 ms (equal power, shorter for tiny windows). So
Position and Pos Mod are followed smoothly without bending the pitch, and the window loop is a crossfade
too. A target moving faster than real time (a fast, deep LFO) is chased in 30 ms grains. In
**Live** input mode all three fates take the live input instead (extra input `plugin~ 3 4`, routed
from any track through the Source menu, tapped Post FX, the Amalgama / Krisis DeviceIO approach).

**Tape.** A loop of **Length** (20 ms – 60 s, or **Sync**ed: 1/16 … 16 bars at the Set tempo) inside a
64 s stereo `buffer~`. One head plays and overdubs at the same place, like a sound-on-sound looper
rather than a record/play head pair:

- **Read before write.** The head plays what is on the tape: the last pass. A new sound is heard
  one loop later (Dry is the direct path). The read point leads the write point by 3 samples in
  the direction of travel, so its 4-point Hermite support never holds this pass's writes.
- **Write.** While recording, every tape index the head crosses is rewritten once:
  `tape = sat(Persist · aged(tape) + ½ · (Intake · source + sends))`. Below 1× the input is
  box-averaged between crossings; above 1× it is interpolated between samples. So **Persist** is
  applied once per index per pass at any speed, and nothing is written while the tape stands still.
  Rec off leaves the tape untouched (no wear, no decay).
- **Speed** (−4…+4×, bipolar: negative runs backwards) moves the head. Material plays at the pitch it
  was recorded at as long as the speed doesn't change. Change the speed and every earlier layer
  shifts against the new one; that is how tape loops transpose. Recording at 0.5× and playing at 1×
  is an octave up. Reversing the head plays earlier layers backwards. **Quantize** (Free / Semitone /
  Octave / Just) snaps the dial. Key **Pitch** multiplies the speed by the last note against C3.
- **Inertia**: the motor slews linearly at one speed unit per Inertia (5 ms – 5 s). **Stop** brakes to
  0 over the same time, which gives the tape-stop sound; releasing Stop spins the tape back up.
- **Wow** (0.55 / 1.37 Hz sines, up to ±2 %) and **Flutter** (7.3 / 11.9 Hz, up to ±0.5 %) wobble the
  head speed, at slightly different rates per fate so the three never lock.
- **Drive**: the write saturator. `sat(x) = (tanh(g·x + b) − tanh b) / (g · (1 − tanh² b))`,
  g = 1 + 6 · Drive², b = 0.25 · Drive. Unity small-signal gain, so a fate at Persist 100 % holds its
  level; the bias adds even harmonics and the read gets √g of make-up. Each write runs through a
  gentle DC blocker (0.9999).
- **Age**: wear that builds up pass by pass, applied to the old tape only. A one-pole low-pass on the
  old material (20 kHz · 2^(−3.5 · Age): 1.8 kHz at 100 %), hiss added per write (0.002 · Age²), and
  dropouts: in segments of 5–65 ms, each a dropout with probability 8 % · Age², down to 10–60 %.
  Disintegration Loops territory at high Persist.
- **Tone**: playback tilt around 800 Hz, ±6 dB.
- **Clear** dips the fate and stops writing for 90 ms while the controller clears the `buffer~`.

**Shears.** Every **Cut** (1/64 … 1 of the loop) of head travel, with probability **Shear**:
**Jump** (to a random cut-aligned point), **Stutter** (back one cut, then 0–5 more repeats),
**Reverse** (the next cut runs backwards), **Drop** (the next cut is silent), or **Any** (one of the
four at random). Jumps and reversals fade out over 2 ms, move or flip the head at zero, and fade in
again. Recording fades the same way (punch-out, punch-in), so the tape gets a crossfade rather than
a splice. Cuts move the write head too, so a fate that is recording keeps re-slicing its own tape.

**Thread.** A full 3 × 3 matrix (rows from, columns to) into the receiving fate's write input, taken after
Tone and before Level/Pan/Mute: a fate muted at the output still feeds the others. The diagonal is each
fate's **Feedback**: its own playback (after Tone and make-up) written back on top of Persist, so the loop
regenerates through its own tone and can push itself into saturation. **Topology** writes the six
cross-sends and zeroes the diagonal: Parallel (none), Chain (C→L 70 %, L→A 60 %), Ring (C→L→A→C at 60 %),
Braid (all six at 50 %). Editing any send afterwards switches the menu to Custom. **Weave** scales all nine.

**Modulation.** Three shared **LFOs**, decoupled from the fates: **Shape** (sine, triangle, saw,
square, S&H, smooth random), **Rate** (0.01–20 Hz) and **Drift** (0 = the shape, 100 % = a smooth
bounded random walk at the same rate; in between, a blend). Each fate's strip has **Pos Mod**: a depth
(±100 % = ±50 % of the file) and a choice of LFO 1 / 2 / 3, defaulting to LFO 1 for Clotho, 2 for
Lachesis, 3 for Atropos. The source head follows Position (dial, Pos Mod, slots) continuously through
crossfades, so it never bends the pitch. Each fate's panel has four
slots: Source × Target × Depth (±100 %). Any fate's envelope can drive any fate's slot, which is where
the interdependence comes from: Atropos's loudness can slow Clotho's tape, and so on.
Sources: LFO 1/2/3, Env C/L/A, Velocity, Mod Wheel, Note (±2 octaves around C3 → ±1).
Targets (at 100 %): Speed ±2 oct, Length ×2^±2, Position ±50 %, Window ×2^±3, Scan ±2×, Persist,
Intake, Drive, Age, Shear (each ±100 %), Level ×0…2, Pan ±100 %, Sends ×0…2 (the fate's outgoing
sends and its Feedback). Sources and slot routing update every 16 samples. Speed passes through the motor slew, the
rest through 30 ms smoothing.

**Keys.** Per fate: Off, **Pitch** (the last note sets the speed ratio against C3), **Gate** (records
only while a key is held; the Rec button is dimmed), **Both**.

**Ananke** (Necessity, mother of the Moirai) randomizes the **Scope** (All, Spindle, Tape, Shears,
Thread, Mod) for all three fates within musical ranges. It moves the widgets, so it is one undo step
per control. **Rewind** fades every head to the start of its loop (Atropos, running backwards, lands
just before it), so the loops line up again.

**Output.** Fates (Level, Pan) + **Dry** (each fate's intake signal straight out) → **Width** (M/S,
0–200 %) → **Output** → dc block → limiter (peak, 1 ms / 300 ms, 0.9) → tanh ceiling at 0.97.

### Bounds

Every tape write passes through `sat()`, so `|tape| ≤ 2 / (g · (1 − tanh² b))` (≤ 1 at Drive 0;
the tests check ≤ 2 under everything at full). Persist ≤ 1, so a fate on its own never grows. Through
the sends a ring can exceed unity loop gain (×2 tape make-up, ×√g drive make-up, sends up to 100 %
and ×2 by modulation). It is then held by the same `sat()` on every write, so tape content stays
bounded, and the output has the limiter and the ceiling. Delay-free feedback is impossible: a fate
only ever hears another fate's tape, which is at least one sample old.

## Defaults

The same for every fate: Speed 1×, Length 4 s, Persist 70 %, Level −12 dB, Rec on, Position 0, Window 4 s,
Scan 0, Spray 0, Intake 100 %, Inertia 0.4 s, Pan 0, Wow 15 %, Flutter 10 %, Drive 15 %, Age 10 %, Tone 0,
Shear 0 (Any, 1/8), Pos Mod 0 on LFO 1, no mod rows, Key Off, Sync Free.

Globals: Topology Chain (C→L 70 %, L→A 60 %), Weave 100 %, Dry −12 dB, Width 100 %, Output −3 dB. LFO 1: sine
0.1 Hz. LFO 2: 0.15 Hz, Drift 100 % (a random walk). LFO 3: triangle 0.23 Hz. Every panel starts closed.

Level is −12 dB rather than −6 because all three fates take the sample in and the Chain stacks them: at −6
the defaults sat about 11 dB hotter than the first build's and leaned on the limiter.

## Face

Source (drop well: waveform, each fate's window and read head, drawn at sub-pixel positions, and along the bottom one lane per fate with the head's progress through its own window; Input tab; Source menu for the live
input; Dry; Quantize) · Loom (the three tapes as concentric rings: brightness is the tape level where
the head last passed, the tick is the head, lit while recording, a flash marks a shear; click a ring to
open or close that fate's panel) · for each fate, its strip (Rec / Stop / Mute / Clear over a well with the
fate's level, actual speed, loop length, Rec, Rev / Stop; then tiny dials in two columns, Speed / Length, Persist / Level, Position / Pos Mod,
with the Pos LFO tab, 1 / 2 / 3, under them; `>>` in the header opens the panel) and, when open, its panel right beside it:
Spindle (Window / Scan over Spray / Intake) over Shears (Shear beside Mode over Cut) · Tape · Mod (four Source / Target / Depth rows) · LFOs (three rows of Shape / Rate /
Drift with a value bar) ·
Thread (Topology, Weave, the full 3 × 3 matrix) · Output (Width / Output, Ananke + Scope, Rewind, out / in /
limiter / keys-or-NaN well).

Opening or closing a panel moves every control to its right and resizes the device with
`live.thisdevice setwidth` (1506 px with every panel closed, 3120 px with all three open). Live does not
save that width, so the controller re-applies it on load from the three Stored Only open toggles. Every
panel control is its own parameter (144 in all), hidden while its panel is closed, so Live's modulators can
map all of them.

## Tests

Build first.

- `node --test tests/dsp.test.cjs tests/js.test.cjs`
  - dsp: the generated GenExpr runs offline through `tests/harness.cjs` (a mechanical JS translation;
    `noise()` is seeded, `sample()` is a 4-point Hermite). Checks: read-before-write,
    varispeed pitch, write continuity at 0.25–4×, Persist once per pass at 0.25× and 1×, Stop and
    Inertia, click-free shears, sends and pre-fader mute, everything at full stays finite and under
    the ceiling, silence without a source, live input, a 48 k file in a 44.1 k engine, Clear and
    Rewind, 96 kHz, Feedback, Pos Mod followed without lag, clicks or pitch change, LFO Drift, and the rough block-scope check
    `tests/scope.cjs`.
  - js: every script against stubs in an ES5-stripped context; defaults match the engine; parameter
    ranges map inside the engine's; Quantize, Key, Sync, panel open / close (positions, hiding, setwidth),
    Topology / Custom,
    Ananke ranges, Clear / Rewind, drop loading; no control outside the device or overlapping another in
    any of the eight open / closed combinations;
    the frozen container.
- `node tests/render.cjs` writes audition WAVs to `tests/renders/` (defaults, ring, disintegration,
  shears, tape stop).
- On the Mac: `node ../amalgama/tests/genexpr_check.cjs device/moirai.genexpr` parses and scope-checks
  the codebox with Live's own grammar.

None of this replaces loading it in Live and listening.

## Notes and limits

- Loading: the controller re-binds gen~'s `src` Buffer after `buffer~ replace` (Live kept gen~ on the empty
  load-time buffer otherwise), and a poll finishes the load if the done bang never comes. The source well
  shows the stage (`reading`, `no done bang`, `could not read file` ...).
- Debug build: `MOIRAI_DIAG=/abs/path/diag.json python3 scripts/build.py` makes the controller write a JSON
  snapshot (view buffer, every gen param it sent, the source buffer's frames / length) once a second.
  A normal build leaves it off.

- The file's sample rate comes from Max's JS `Buffer.length()` (frames / ms). If that is missing the
  engine plays the file at the device rate (`srcsr` 0).
- Clearing a tape is a `buffer~ clear` from the controller, 30 ms into a 90 ms output dip.
- Tapes are 3 × 64 s stereo: about 74 MB at 48 kHz, 147 MB at 96 kHz.
- Per sample, a fate costs 8 tape peeks for the read, up to 6 crossings × 2 channels × (peek + poke)
  for the write at 4×, 2 cubic source reads and 3 overview peek / pokes. Not yet measured in Live.
