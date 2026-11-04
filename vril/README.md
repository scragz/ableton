# Vril

A monophonic Max for Live instrument inspired by the Vhikk X algorithm references: the nine launch algorithms plus the nine added in firmware 0006 (`docs/vhikk-x-algorithm-reference-0006.md`). This is an original implementation of the described structures and control relationships, not the manufacturer's firmware or a claim of sonic equivalence.

## Build

```sh
python3 scripts/build.py
```

The build writes only `device/Vril.amxd`. It embeds the patch, Gen DSP, and MIDI/control JavaScript in a frozen Max collective inside an instrument AMXD. No samples, external objects, images, installed packages, staging directories, or companion files are needed. Repeated builds are byte-identical. Python 3 is the only build dependency.

The existing `.gitignore` excludes `device/`; rebuild after checking out the sources.

## Play

Load `device/Vril.amxd` on a MIDI track in Live with Max 9. Use MIDI for last-note-priority playing, or select Drone for a continuous C3 reference (MIDI note 48). Basis offsets the pitch in semitones; with Basis Mod at full depth the Envelope or LFO source sweeps it four octaves either way. Sustain, velocity, two-semitone pitch bend, and glide are supported. Attack and Release shape the VCA before the processor, allowing delay tails after note-off. VCA above 100% drives the processor. Panic returns to MIDI mode, releases held notes, and resets the DSP state.

Generator controls remain grouped on the left; Seed/Scan and algorithm selection are central; processor controls are on the right. All interactive controls are native `live.dial`, `live.numbox`, `live.menu`, or `live.text` objects. There is no logo, illustration, custom-painted UI, or decorative copy. Twenty-eight sound parameters are available to automation (plus the stored-only Rnd B/T), with four parameter banks for controllers.

The five modulation attenuverters share an envelope, bipolar sine LFO, or small offset source. With Offset selected, they act as fine adjustments, following the idea of the panel's unpatched CV normals. With Offset selected Basis Mod still reaches only about a semitone, so it stays a fine tune. All parameter state is stored by Live globally; per-algorithm hardware memory and encoder mode-switching are intentionally replaced by directly accessible parameters. Random changes Seed and Scan through their native controls so Live can store the resulting values. With **Rnd B/T** on (a stored-only toggle beside it) Random also draws Basis (whole semitones within two octaves, so MIDI stays in tune) and Time (log-uniform 20–8000 ms). This stands in for the hardware's "randomise BASIS/TIME in per-algo save mode"; Vril has no per-algorithm memory.

Input Source and Channel select an optional stereo source using Live's audio routing. Raise Input Gain from its silent default to mix it before the filter and VCA. These two menus follow Live's routing state and are not automation parameters. Routing uses [`live.routing`](https://docs.cycling74.com/reference/live.routing) with `plugin~`; actual in-Live routing and recall still require validation.

## Algorithms

One menu holds all eighteen: 1–9 are the launch set in the order of `docs/vhikk-x-algorithm-reference.pdf` (top/top, top/middle, top/bottom, middle/top, etc.), 10–18 are the firmware-0006 set in the order of `docs/vhikk-x-algorithm-reference-0006.md`. The hardware's banks and bank-switching modes exist because it has two three-way toggles; a menu doesn't need them, so Vril has none. Indices 1–9 are unchanged, so saved selections keep their algorithm.

| # | Generator | WARP left / right | FUSE left / right | Processor |
|---|---|---|---|---|
| 1 | Analog carrier/modulator | Exponential cross-mod / ring mod | Chorus / filter resonance and shape | Dungeon |
| 2 | Dynamic waveshaping pair | Modulator feedback / carrier feedback | Audio-rate delay modulation / saturation | Reflekta |
| 3 | Six-sine cluster | Phase feedback / exponential cross-mod | Chorus / noise modulation | Dungeon |
| 4 | Four procedural wavetable oscillators | Bit reduction / exponential cross-mod | Bandpass + sine / chorus and resonance | Dungeon |
| 5 | Four procedural wavetable oscillators | Phase modulation / exponential cross-mod | Chorus / chorus and resonance | Dungeon |
| 6 | Four procedural wavetable oscillators | Phase modulation / exponential cross-mod | Audio-rate delay modulation / wavefolding | Reflekta |
| 7 | Diatonic cluster | Phase modulation / exponential cross-mod | Chorus / saturation | Reflekta |
| 8 | Continuous cluster | Phase modulation / exponential cross-mod | Chorus / saturation | Dungeon |
| 9 | Continuous cluster | Phase modulation / exponential cross-mod | Chorus / saturation | Reflekta |
| 10 | Four self-oscillating band-pass resonators | Noisy filter feedback / saturated comb feedback | Modulated diffusor / saturation | Comb swarm |
| 11 | Four-voice grain cluster (one windowed grain per period) | Grain skew / formant exponential cross-mod | Modulated diffusor / saturation + comb | Pitch-shifting grain delay |
| 12 | 0 Hz carrier read at a Scan phase, moved by two sines | Primary depth + feedback / secondary depth | Primary → filter/delay / secondary → filter/delay + drive | Reflekta |
| 13 | Six phase-coupled sines | Phase modulation / chaotic exponential cross-mod | Saturation + static diffusor / modulated diffusor | Dispersor |
| 14 | Driven sine, waveshaper, four-notch stack | Exponential cross-mod / phase modulation | Noise-modulated saturation / hard clip | Dungeon |
| 15 | Twelve in/harmonic partials | Phase modulation / exponential cross-mod | Modulated diffusor / saturation | Dungeon (Feed differs) |
| 16 | Four-voice diatonic chord scan + phaser | Waveshape pulse → saw → sine | Chorus / saturation | Dungeon |
| 17 | Six-sine swarm | Pair phase modulation / exponential cross-mod | Modulated diffusor / saturation | Dungeon |
| 18 | Four-voice cluster drawn toward just intervals | Phase modulation / exponential cross-mod | Chorus / saturation | Reflekta II |

Morph scans timbre, paired pitch/wave clusters, chords (16) or the notch stack (14). Span spreads pitch and, clockwise, stereo placement. Seed continuously changes deterministic internal offsets and delay taps. Scan varies waveform construction, or as listed in the reference (comb tuning in 10, carrier phase in 12, dispersor frequencies in 13, rectifier in 14, partial volumes in 15, phaser spacing in 16, oscillator volumes in 17). The waves are calculated from band-limited harmonic sums rather than an external sample library.

Both launch processors use a four-line delay network with controllable diffusion, damping, and soft saturation. Reflekta adds modulated allpass diffusion; Reflekta II (18) also modulates its four taps and pre-diffuses with Form. Cell controls a quadrature frequency shifter in the feedback loop. Feed is bipolar: left returns shifted feedback; right blends shifted and unshifted feedback for moving notches. Its distance from center sets feedback depth. In 15, left is raw feedback with the shifter on the output only, right is shifted feedback. Time is 5–8000 ms; Form transforms sparse echoes toward diffuse tails.

The 0006 processors:
- **Comb swarm (10):** eight combs (four per side). Their lengths follow Time (1/40 of it), Form spreads them, Scan detunes them. Feed sets every comb's bipolar feedback (negative means odd harmonics), and Cell sweeps a low-pass (left) or high-pass (right) inside every comb loop. Form also mixes the tank diffusor.
- **Grain delay (11):** two crossfaded read heads sweep a grain period set by Form (12–200 ms). Their speed is the pitch, ±12 semitones on Cell. Feed left keeps the shifter after the loop; right puts it inside, so every repeat shifts again.
- **Dispersor (13):** eight first-order allpasses inside the loop. Cell offsets their frequencies, Form spreads them and mixes the tank diffusor, and Scan randomises them. Feed right mixes the undispersed signal back in for notches.

The "modulated diffusor" in Fuse is a four-allpass diffusor per side between the VCA and the processor, with slowly swept lengths. Algorithm 13's left Fuse uses it unmodulated.

**Low-frequency noise suppression.** Below 20 Hz, and fully by 5 Hz, the generator's discontinuities fade out: the bit-crusher (4) and the phase noise (3). A DC blocker follows every generator. The hardware's low-frequency noise probably came from stepping through a stored wavetable. Vril's oscillators are analytic sums and don't have that, so this suppression targets what does click in Vril.

**Quantisation.** The diatonic algorithms (7, 16) snap to the nearest degree of one major scale built on Basis, the same scale above and below it. 7 previously rounded down and mirrored the scale below the root.

Vril uses Live's current sample rate; it does not force the hardware's fixed 96 kHz rate. Nonlinear FM/folding/clipping can produce aliasing at extreme settings. No claim of hardware calibration or bit accuracy is made.

## Verification

```sh
python3 scripts/check_build.py
node --test scripts/test_control.cjs
node scripts/check_dsp.cjs
```

The first command checks the instrument header, collective directory, embedded dependencies, graph connections, native controls, layout bounds, reproducibility, and single-file output. The second checks MIDI/control behavior. The third requires the bundled Max installation on this Mac, Node.js, and `clang++`; it parses the GenExpr and runs a separate numerical C++ harness. It first fails if any gen~ operator name (from Live's bundled `operators.json`) is declared as a Param, History, Delay, function argument or variable. Then it checks all eighteen algorithms at 44.1/48/96 kHz with neutral and extreme bipolar controls; 3 s of ±100% Feed at 5 ms and 8 s Time; that an 8 s Dungeon tap arrives late; that the crusher is suppressed at 0.5 Hz; and MIDI release and mute behavior. The harness advances every Delay once per sample (before 2026-11 it didn't, so feedback paths were never exercised). The experimental bundled parser's operator-chain reduction is corrected **in memory only** for this numerical test. No application or vendor files are modified.

**Native release verification is pending.** Note that until 2026-11 the gen code declared `Param mix`, `Param rate`, `Param gate` and locals named `mod`, `neg`, `f`, `r` — all gen~ operator names — so it very likely never compiled in gen~; gen-side Params are now `v_`-prefixed (Live parameter names are unchanged) and the check above guards against a repeat. Desktop automation timed out while trying to open the editable validation patch, then failed to deliver the clipboard. Neither native Gen compilation, the rendered Max/Live panel, Live audio/MIDI playback, routing, session recall, nor opening the final frozen AMXD has been verified. The automated checks above do not substitute for those checks.

For native testing, `python3 scripts/native_qa.py` creates an isolated editable patch and recording harness under the system temporary directory. Open the printed `Vril Native QA.maxpat` in Ableton's bundled Max. It records 33 cases without connecting audio to speakers and saves the editable patch. Inspect `native.log` and the resulting WAV files. Then load the final AMXD in Live, inspect the native panel and Max console, exercise all algorithms, notes/releases/sustain/bend, input routing, Random/Panic, automation, and save/reopen the Live Set. Finally test a copy of the AMXD away from the sources to confirm dependency isolation.

Packaging references: [Cycling '74 — Freezing Max for Live devices](https://docs.cycling74.com/userguide/m4l/live_freezing/), Ableton's bundled Max Instrument template, and the frozen collective format used by the existing neighboring Max projects. All technical checks here concern the local artifact, not a published or host-certified release.
