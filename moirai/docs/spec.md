# Moirai — design record

Brief (Jaycee, 2026-11-13): three tape loopers, one for each fate, fed by a single shared sample, with
ways of modulating each individually, feeding into each other, and anything else useful for making
experimental sound art.

## Decisions

- **Identical engines** (Jaycee). Clotho, Lachesis and Atropos run the same tape engine. Their roles
  come from defaults and the default routing (Chain: the sample → Clotho → Lachesis → Atropos; Atropos
  shears). Modulation and routing are symmetric.
- **One head** (Jaycee). Play and overdub at the same varispeed head (sound-on-sound, Morphagene /
  real tape-loop behaviour), not a fixed-speed record head plus a varispeed play head. Consequence,
  documented in the README: speed is relative. Material plays at the pitch it was recorded at until
  the speed changes, and then every earlier layer shifts against the new one.
- **Instrument** (Jaycee). The sample is the material; MIDI drives Key (Pitch / Gate) per fate; the
  live input is an option through the Source menu (Amalgama's DeviceIO routing).
- Read before write, with a 3-sample lead in the direction of travel. The head plays the last pass,
  and a new sound is heard one loop later. **Dry** (default −12 dB) is the direct path, so a dropped
  sample sounds at once.
- Writes: every crossed integer index once per pass, box-averaged input below 1×, interpolated above.
  Persist acts per index per pass, independent of speed. Rec off writes nothing.
- Shears and Rewind punch out and back in (2 ms) instead of splicing, so the tape is crossfaded.
  Reversals flip direction at zero gain.
- Sends are taken pre-fader, post-Tone. Mute hides a fate from the output but not from the thread.
- Cut is a menu (1/64 … 1 of the loop), not a continuous control.
- Mod slots: 3 per fate, sources from any fate (LFO, Drift, Env) plus Velocity / Mod Wheel / Note.
  13 targets.
- Every per-fate control is a Live parameter with its own widget (Fluxion / Krisis pattern).

## Departures from the first draft (2026-11-13)

- Lachesis's default loop is 5.7 s at 0.5× (an 11.4 s period) instead of 11.3 s, so she is heard
  sooner. She gets a small Drift → Speed instead, so the speed difference shows.
- Freeze All is left out: Rec off already freezes a tape, and Persist 100 % with Rec on is the
  infinite loop.
- Mod depth for Window (×2^±3) and Sends (×0…2) were added as targets. LFO sync was left out for now.

## UX v2 (Jaycee, 2026-11-13, after the first build worked in Live)

- The Detail page (Spindle / Tape / Shears / Mod tabs × fate tab) is gone. Each fate has a collapsible
  panel beside its strip: Spindle stacked over Shears, then Tape, then Mod. Opening a panel moves
  everything to its right and resizes the device (`live.thisdevice setwidth`).
- Mod: four Source / Target / Depth rows per fate.
- The LFOs are decoupled from the fates: three shared LFOs in their own panel, each a line of Shape /
  Rate / Drift. The per-fate Drift sources are gone; Drift is now a blend from the LFO's shape toward a
  random walk at its rate.
- The matrix diagonal is a knob too: per-fate Feedback (own playback back into the write input).
- Position modulation surfaced (Jaycee: "more immediate"): a Pos Mod depth dial on every strip with an
  LFO 1 / 2 / 3 tab. First latched at each window wrap; Jaycee saw the head jump a quarter of the file every
  pass and Length (the tape) did nothing about it, since Window governs that. Now two source heads follow the
  target and crossfade (30 ms) whenever the active one falls 20 ms behind, so Pos Mod moves smoothly at the
  file's pitch. Scan's drift is still applied at the wrap.
- The Loom's click opens or closes that fate's panel (it used to pick the Detail fate).
- Breaking change for Sets saved with the first build: the Detail page / fate tabs, the per-fate LFO /
  Drift parameters and mod slot 3's old source numbering are gone or renumbered.

## Same defaults for every fate (Jaycee, 2026-11-13)

"It's weird double clicking a knob and they each go somewhere different." Every per-fate default is now
identical (Speed 1×, Length 4 s, Persist 70 %, Intake 100 %, Position 0, Scan 0, Shear 0, Pos LFO 1, no mod
rows, ...). The fates' roles come only from the default Chain routing. Level dropped to −12 dB for all
three, since three intakes plus the Chain stacked about 11 dB hotter than the first build's defaults.

## Open

- Load in Live: gen~ compile (run `genexpr_check.cjs` on the Mac first), CPU at 4×, `Buffer.length()`
  for the file rate, live.drop restore on Set reopen, Ananke's undo behaviour.
- Ideas: LFO sync; a per-fate "lock to Clotho" ratio for Length (Lachesis measuring); writing the
  overview from the write path as well as the read.
