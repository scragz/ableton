# Girardius

Max for Live instrument (`Girardius.amxd`): huge bells. Church bells first, plus other kinds. Each
of four bell voices is a bank of named partials (hum, prime, tierce, quint, nominal, and an upper
cluster). Each partial is split into a **doublet**: two modes a few cents apart that beat against
each other, the way a real bell's slightly out-of-round casting makes it warble. The design is the
modular-patch approach (one oscillator per partial "stage", each with its own envelope) built as a
modal resonator: the strike excites every partial at once, and the partials die away in order
(upper cluster, nominal, quint, tierce, prime), with the hum ringing longest.

Build: `python3 scripts/build.py` → `device/Girardius.amxd` (frozen, single file). GenExpr is generated
by `scripts/dsp.py` (four voices from one template).

## Engine

**Voices.** 4 bells × 12 partials × 2 (doublet) = 96 complex one-pole modes, as in Syzygy's bodies.
Coefficients refresh every 32 samples and on every strike. A bell with nothing left to ring
(envelope under −100 dB, no strike pending) is skipped entirely, so CPU scales with how many bells
are sounding.

**Profile** picks the partial table. Ratios are relative to the strike note, the pitch you hear,
which is what MIDI sets:

| Profile | Partials (× strike note) | Notes |
| --- | --- | --- |
| Church | 0.5, 1, 1.19, 1.5, 2, 2.51, 2.66, 3.01, 4.17 … | Minor-third tuned bell: hum an octave down, minor-third tierce, nominal an octave up. |
| Major | 0.5, 1, 1.26, 1.47, 2, 2.38, 2.83, 3.02, 4 … | Major-third bell: brighter, less mournful. |
| Zvon | 0.46, 1, 1.29, 1.62, 2.13, 2.66 … | Untuned, Russian-style: flat hum, no octaves, long dissonant upper ring, wider beating. |
| Temple | 0.5, 1, 1.41, 1.87, 2.36 … | Dark, low partials dominant, very wide slow beating. |
| Handbell | 1, 3, 5.08, 6.94 … | Fundamental plus a tuned twelfth. |
| Tubular | 0.22, 0.62, 1.21, 2, 2.99, 4.17 … | Free-free tube modes ≈ (2n+1)²: the strike note is a virtual pitch an octave below mode 4. |

The tables are stylised from published bell partial measurements, not measured from any one bell
(see *Differences* below). The six **Partials** dials always address partial slots 0–4 and 5–11:
on Church / Major they are literally hum, prime, tierce, quint, nominal and the upper cluster. On the
other profiles they are just "the lowest five partials and the rest".

**Strike.** A half-sine clapper pulse (contact 6 ms at Hardness 0 down to 0.15 ms at 100 %, shorter
for louder hits). Its area is normalised, so partials below 1/contact ring at the hit level and
those above it roll off: a soft clapper is mostly hum and prime, a hard one lights up the nominal
and upper cluster. **Clang** adds a decaying noise burst weighted toward the upper partials. That is
the metallic impact. **Velocity** is how much MIDI velocity matters (0 % = every hit full).

Each strike lands at a random point on the circumference, so a doublet's two modes share the energy
differently every time, and no two strikes of the same bell sound identical.

**Partials.** Hum / Prime / Tierce / Quint / Nominal / Upper are levels (0–200 %, 100 % = the
profile's own balance). **Decay** is the hum's T60 (0.5–60 s); every other partial decays faster
by its profile multiplier. **Taper** shortens the upper partials further: T60 / (1 + Taper · log2(2 · ratio)).
**Bloom** delays each partial's entry after a fresh strike: the hum swells in over up to 3 s, the
prime and tierce a bit faster, and the nominal and upper partials hit at once. Re-striking a bell
that is still ringing does not restart the bloom, so a ringing bell never dips.

**Bell.** **Tune** transposes ±semitones (−36 / +24), and it glides ringing bells. **Stretch**
(±100 %) bends every ratio by ratio^(1 + 0.25 · Stretch). The prime stays put. Positive values pull
the hum flat and push the upper partials sharp (bigger, wronger); negative values compress them.
**Warble** sets the doublet split, up to about 14 cents scaled by the profile (Temple 2.5×,
Handbell 0.5×, Tubular 0.3×). Each bell has its own fixed set of splits, so the four bells beat
differently.

**Swing.** Each bell has a swing phase (Rate in Hz; the four bells run 0.97 / 1.01 / 0.99 / 1.03 ×
Rate, so they drift apart). A strike resets that bell's phase. **Depth** makes the bell's mouth
face toward and away from you: level ±35 %, upper-partial brightness ±80 %, and a small Doppler pitch
sway (±0.25 %). **Toll**: while a key (or the sustain pedal) holds a bell, the clapper strikes it at
both ends of every swing, handstroke (90 % of the played velocity) and backstroke (82 %), like a
swinging church bell. Toll works at Depth 0 as well; Depth only adds the swing's tone.

**Space.**
- **Distance** is how far away you stand: air loss on the direct sound (18 kHz → ~1.5 kHz), lower dry
  level, more pre-delay into the Tower, and a far echo off the valley (0.12–0.72 s, low-passed,
  feedback ≤ 0.35 · Distance).
- **Tower**: two allpass diffusers per side into an 8-line Hadamard FDN, damped (7 → 3 kHz) and slowly
  modulated. Size 0.6–1.8×, RT60 1.5–23.5 s.
- **Width** spreads the four bells (fixed positions −0.6 / −0.2 / 0.2 / 0.6) and splits each doublet
  across the stereo field, so Warble beats move side to side.

**Output.** dc block → peak limiter (1 ms attack, 300 ms release, threshold 0.9) → tanh ceiling at 0.97.

## Playing

- **MIDI**: a note strikes a bell. The same note re-strikes its own bell, adding to the ring like
  hitting a real bell again. A new note takes the oldest bell no key is holding, else steals the oldest.
  A bell retuned while ringing is choked (−60 dB over 4 ms) before the new strike. That costs 4 ms on
  stolen voices and removes the pitch-jump click. Note-off does not damp anything: bells ring. It only
  drops the gate that Toll listens to.
- **Sustain pedal** (CC 64) keeps released bells gated, so Toll keeps ringing them. **CC 123** drops all gates.
- **Strike** re-rings the last note at velocity 0.8 with no gate (one strike, no toll).

Starting points:
- Great bell: Church, note C1–C2, Decay 30–60 s, Warble 50 %, Tower 60 %, Distance 25 %.
- Funeral toll: Toll on, Depth 60 %, Rate 0.3 Hz, hold a low note.
- Across the valley: Distance 100 %, Tower 85 %.
- Zvon peal: Zvon, Hardness and Clang up, one low bell plus fast high ones.

## Display

- **Ring**: the last-struck bell's partials on a log-frequency axis (0.18–20× the strike note, octave
  grid). Line height is current level. Hum to nominal are in display line one; the upper cluster is in
  line two. Underneath, a note name and level meter per bell; a lit square marks a gated bell.
- **Swing**: the last-struck bell on its yoke, swinging with its phase when Toll or Depth is on, filled
  by its level.

## DSP safety

- Modes: radius = exp(−6.9 / (SR · T60)) with T60 ≥ 0.02 s and ≤ 60 s, so the radius is < 1 at every
  setting. Modes above 0.45 · SR or below 20 Hz are muted. State is `fixdenorm`ed on write.
- No feedback between voices. FDN: Hadamard / √8 is orthogonal. Line gain is 10^(−3 · length / RT60),
  at most 10^(−3 · 0.079 / 23.5) ≈ 0.977 (shortest line at Tower 100 %), times a one-pole lowpass
  ≤ 1, so loop gain < 1. Allpasses g = 0.6. Far echo feedback ≤ 0.35 through a lowpass.
- Limiter + tanh: the output is hard-bounded to ±0.97.
- Every control is smoothed (30 ms, 250 ms for Tower / Distance), or applied at the next coefficient
  refresh (every 32 samples: Profile, Stretch, Warble, levels, Taper, Bloom, Swing, Decay), or at strike
  time (Hardness, Clang, Velocity). Changing Profile on a ringing bell retunes its partials in place.
- Nothing assumes 44.1 kHz. Delay lines are sized for 192 kHz.

## Tests

Build first. Then:

    node --test tests/dsp.test.cjs tests/js.test.cjs
    node tests/render.cjs              # audition WAVs in tests/renders/ (harness approximation, not native)

The DSP tests run the generated GenExpr offline through `tests/harness.cjs`. They cover: bounds across
every profile at extreme settings, Church partial placement, decay order, Stretch, Warble beating, Bloom,
velocity / hardness, Toll timing, choke-on-retune, same-note re-strike, 96 kHz, Swing, and idle-voice
skipping. The JS tests run the control and face scripts with post-ES5 builtins stripped, and check the
patch structure. Neither replaces loading the device in Live and listening.

## Differences from the reference

Not an emulation of any one bell or foundry. The partial ratios come from the general shape of
published bell measurements (the classic minor-third bell's hum / prime / tierce / quint / nominal
series, major-third bells, free-free tube modes). The values above the nominal, and all of the
Zvon / Temple / Handbell tables, are stylised. The modular origin (five oscillators for the stages and
resonances) is kept as named partial levels plus Taper and Bloom rather than separate envelopes.
Swing's Doppler and mouth-direction model is a simple cosine of the swing phase, not acoustics.
