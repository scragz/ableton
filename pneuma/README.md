# Pneuma

Max for Live instrument (`Pneuma.amxd`): atmospheric noise, hiss and breath. Three noise layers, a
breathing cycle, four MIDI-tuned resonators and a room. It makes sound as soon as it is loaded: Air
and Hiss run all the time, and Breath breathes on its own (Auto) or while a key is held (Keys).
MIDI notes tune the resonators, which pull pitched tones out of the noise.

Build: `python3 scripts/build.py` → `device/Pneuma.amxd` (frozen, single file). GenExpr is generated
by `scripts/dsp.py` (every filter and random source from one template). The controller and display
scripts get their tables (gen names, scaling, defaults, layout) generated into a header by `build.py`,
so widget defaults and engine defaults cannot drift apart.

## Engine

**Air.** Stereo noise (independent per side). **Color** crossfades brown (−100 %) → pink (0) → white
(+100 %), each normalised to the same RMS. Pink is Kellet's three-pole filter with its poles placed by
frequency (16.5 Hz, 264 Hz, 3.9 kHz), brown a leaky integrator at 20 Hz, so both hold their slope at
any sample rate. The noise runs through a TPT state-variable low-pass, plus a little of its band-pass
output (the howl). A gust is a bounded smooth random: a new target every 1 / **Rate** seconds (± 50 %),
skewed low (u^2.2, so calm with occasional strong gusts), slid to through two one-poles. **Gust** sets
how far it drives the cutoff (110 Hz · 2^(7.2 · g): 110 Hz – 16 kHz; about 10.8 kHz at Gust 0), the band-pass
Q (0.65 → 2.85) and the level (×0.15 to ×2.45). Left and right have their own gusts, 30 % shared.

**Hiss.** White noise per side through a 2-pole high-pass at **Tone** (1–16 kHz, Q 0.707).
**Flutter** wobbles its level with a fast drift (about 6 Hz, up to ±130 %, floored at 0), like tape or
a weak radio. **Dust** is crackle: up to 150 bursts a second (Dust²), each 0.05–0.45 ms of decaying
noise at a random pan and random strength (u^2.5). Dust has its own level; Hiss Level does not
scale it.

**Breath.** A state machine: inhale → exhale → pause (15 % of the cycle) → next breath. The cycle is
60 / **Rate** seconds; **Inhale** is the inhale's share of the breathing part (15–85 %). The inhale
envelope is sin²(π · x^1.25) at 0.55 of the exhale's peak (rises slowly, peaks late); the exhale is
sin²(π · x^0.55) (fast, then a long tail). They meet at zero, which is the turn of the breath.
**Vary** gives each breath its own length (± 35 %), depth (up to −40 %) and vowel (± 12 %).
The sound is white noise into three formant band-passes (unity-peak TPT SVFs). **Vowel** morphs
through Oo → Ah → Hh → Ee → Ss (log-frequency interpolation of F1–F3, linear Q and gain, gains
normalised so every vowel breathes at the same level). Formants ride 12 % higher on the inhale. A
one-pole low-pass opens with the breath (700 Hz at rest, up to 13 kHz at full depth), so louder
breath is brighter. **Rasp** adds a fast irregular level (about 30 Hz drift, up to ±140 %): breath
catching in the throat. Left and right breath share 75 % of their noise, so it sits close and centred.

**Mode.** *Auto* breathes all the time. *Keys* breathes while any key (or the sustain pedal) holds a
gate: the note-on starts an inhale (or cuts a pause short), each breath's depth is
0.25 + 0.75 · velocity of the latest note, and on release the breath in progress finishes. A note
during an inhale or exhale does not restart it. **Breathe** starts a breath now (if idle or pausing),
in either mode, without a gate.

**Width.** M/S on the sum of the three layers: 0 % is mono, 100 % is as generated.

**Resonance.** Four voices, one per held note (same note → same voice; else the oldest free voice;
else steal the oldest). Each is a band-pass at the note (× **Tune**, ±24 st) plus one at 3× (0.3 level,
muted above 0.45 · SR), on both sides (the right side 4 cents sharp), fed with the
atmosphere after Width. **Focus** sets Q from 3 to 300 (exponential); output gain is √Q so the level
stays roughly steady from breathy to whistling. Voice envelopes: 80 ms attack, **Ring** release
(time to −60 dB, 0.1–10 s). **Amount** crossfades: dry · (1 − Amount · loudest voice envelope) +
resonators · Amount. With no notes the atmosphere is untouched at any Amount; at 100 % with notes
held, only the pitched wind is left. A voice with nothing left to ring is skipped.

**Space.** Pre-delay 15 ms, two allpass diffusers per side (g 0.6), 8-line Hadamard FDN (the
Girardius Tower, smaller): size 0.45–1.65×, RT60 0.8–12.8 s with **Space**², damping low-pass
14 kHz → 1.5 kHz with **Damp**, a slow 0.13 Hz wobble on the line lengths. Wet 0.9 · Space,
dry 1 − 0.4 · Space.

**Output.** dc block → **Output** (−70 dB = off) → peak limiter (1 ms attack, 300 ms release,
threshold 0.9) → tanh ceiling at 0.97.

Levels at 100 % and Output 0 dB (held by the calibration test): Air about −14 dBFS RMS, Hiss −22,
Breath −14 at the exhale peak. Defaults come out around −28 dBFS RMS.

## Playing

- Load it on a MIDI track: it already breathes. Play notes to tune the resonators (Amount up).
- **Keys** mode: hold a key to breathe; velocity is breath depth. Hold a chord with Amount up and
  each breath sings through four pitched resonators.
- **Sustain pedal** (CC 64) holds gates; **CC 123** drops them all.
- MIDI never writes a Live parameter, so playing leaves undo and automation alone.

Starting points:
- Night wind: Air 90 %, Color −60 %, Gust 90 %, Rate 0.1 Hz, Breath 0, Space 60 %.
- Breathing room: Air 35 %, Breath 85 %, Rate 9 /min, Space 45 %.
- Tape and dust: Hiss 80 %, Tone 3.5 kHz, Flutter 60 %, Dust 55 %, Breath 0.
- Wind harp: Air 90 %, Gust 80 %, Amount 85 %, Focus 75 %, Ring 4 s, hold a chord.

## Display

- **Flow**: the last ~5.5 s of the breath envelope (bars, dimmer on the inhale, brighter on the exhale)
  with the gust as a line (hidden at Gust 0); level meters for Air, Hiss and Breath; the four
  resonator voices (note name, lit square while gated, ring level; dimmed at Amount 0).
- **Breath shape** (under Mode): one cycle as the engine shapes it at the current Inhale, with a dot
  where the breath is now. Dim with no dot when Keys mode is idle.

## DSP safety

- No feedback paths outside the Space FDN. Every filter is a TPT SVF (stable for any g > 0, k > 0;
  cutoffs clamped to 10 Hz – 0.45 · SR) or a one-pole with coefficient in (0, 1).
- FDN: Hadamard / √8 is orthogonal. Line gain 10^(−3 · length / RT60) ≤ 10^(−3 · 0.0197 / 12.8)
  ≈ 0.989 (shortest line at the smallest size against the longest RT60 is the worst case), times a
  one-pole low-pass ≤ 1, so loop gain < 1. Allpasses g = 0.6.
- Random sources are bounded by construction: gust / Flutter / Rasp drifts are convex slides between
  targets inside [0, 1] or [−1, 1]; Dust bursts decay with coefficient < 1.
- Resonator gain up to √300 ≈ 17 × 1.1: the limiter and tanh catch it. The output is hard-bounded to
  ±0.97 whatever the settings.
- Recursive state is `fixdenorm`ed on write (filters, followers, envelopes, FDN).
- Controls are smoothed (30 ms; 250 ms for Color, Space, Damp) or applied at the next coefficient
  refresh (every 16 samples) or at the next breath (Rate, Inhale and Vary are read every sample, so a
  slow breath speeds up mid-breath without a jump).
- Nothing assumes 44.1 kHz: sample-rate constants recompute on a rate change; delay lines are sized
  for 192 kHz.

## Tests

Build first. Then:

    node --test tests/dsp.test.cjs tests/js.test.cjs
    node tests/scope.cjs               # rough GenExpr block-scope check (also run inside dsp.test)
    node tests/render.cjs              # audition WAVs in tests/renders/ (harness approximation, not native)

On the Mac, the real GenExpr grammar check: `node ../amalgama/tests/genexpr_check.cjs device/pneuma.genexpr`.

The DSP tests run the generated GenExpr offline through `tests/harness.cjs`: calibration of every layer
(and every vowel), bounds at every extreme with four resonators held, Color tilt, Gust motion, the
Tone corner, Dust crest, breath timing and inhale share, Keys gating / finishing / velocity, the
Breathe button (and that it never replays on load), vowel formants, resonator pitch / Tune / crossfade /
Focus level / Ring, Space tail, Width 0 = mono, and 96 kHz. The JS tests run the control and display
scripts with post-ES5 builtins stripped and check the patch structure. None of it replaces loading the
device in Live and listening.

## Differences from the reference

There is no reference device; Pneuma is original. The vowel formants are stylised from textbook
vowel measurements and broadened for unvoiced speech, not measured from a voice. The breath is a shaped
envelope on filtered noise, not a model of airflow or a vocal tract. The pink filter is Kellet's
well-known economy design. No samples or impulse responses.
