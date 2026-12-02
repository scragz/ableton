# Pneuma: spec

A Max for Live instrument that is just about atmospheric noise, hiss and breath. One frozen `.amxd`.

## Decisions

- Instrument (`iiii`), MIDI in, stereo out. Makes sound on load: Air and Hiss always run, Breath
  breathes in Auto mode.
- Three layers, each with its own level: Air (Color brown / pink / white, Gust-swept filter and
  level, Gust Rate), Hiss (high-pass Tone, Flutter, Dust crackle), Breath (inhale / exhale / pause
  cycle, Rate, Inhale share, Vowel formants Oo → Ss, Rasp, Vary).
- Breath Mode: Auto (always) or Keys (while a key or the pedal is held; velocity is depth; the
  breath in progress always finishes). Breathe button starts one breath.
- Resonance: 4 MIDI-tuned band-pass voices (fundamental + 3rd) on the atmosphere, Amount crossfades by
  the loudest voice's envelope, Focus (Q 3–300, √Q gain), Tune, Ring (release to −60 dB).
- Space: the Girardius FDN, smaller (RT60 0.8–12.8 s), Damp. Width as M/S on the layer sum.
- Limiter + tanh ceiling 0.97.
- Displays: Flow (scrolling breath + gust, layer meters, resonator voices) and a breath-shape well,
  each its own small unclickable jsui so the face panel paints once.

## Not yet

- Air and Hiss ignore Keys mode (they always run). A "gate everything" option would make Keys a
  pure breath instrument.
- No coupling between layers (e.g. the exhale pushing the wind). Each layer is independent.
- Native verification (QA build recording in Live), as autocatalysis / calcinatio have.
