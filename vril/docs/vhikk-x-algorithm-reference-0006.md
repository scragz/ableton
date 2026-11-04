# Vhikk X algorithm reference — firmware 0006 (as supplied)

Source: <https://forge-tme.com/vhikk-x/algos_06.html>, text as supplied for Vril. Firmware
changelog (<https://forge-tme.com/vhikk-x/firmware.html>): new bank of algorithms; bank switching
logic, 2 modes; suppression of noise when oscillators at very low frequencies; maximum delay
times increased in original algos; quantisation tweaks to better match pitch in other algos, and
extend CV range; optional randomisation of BASIS/TIME in per-algo save mode. The pages give no
further detail on any of these; Vril's interpretations are in `../README.md`.

General: oscillators [generator] → filter section → delay-based structure [processor]. VCA after
the filter, before the processor. Stereo inputs mix with the generator before the filter.
BASIS tracks 1V/oct with its attenuverter at maximum.

| Param | General role |
|---|---|
| WARP | Two kinds of generator cross-mod, neutral 12:00 |
| SPAN | Oscillator spread/tuning, neutral 12:00 |
| MIX | Dry/wet generator vs processor, neutral 12:00 |
| FEED | Processor feedback, neutral 12:00 |
| MORPH | Generator timbral scanning |
| SEED | Manual internal randomisation: delay taps, freq/wave offsets, notch spacing |
| SCAN | Randomisation scanning of internal timbral/waveform parameters |
| BASIS | Root frequency |
| TIME | Root scaling of delay lengths |
| FORM | Processor structure |
| FUSE | Algorithm-dependent timbral control |
| FIELD | Filter centre frequency, neutral 12:00 |
| CELL | Frequency/pitch/timbral shift amount |

Bank 1 is the launch set (see `vhikk-x-algorithm-reference.pdf`). Bank 2 (Vril 10–18), CCW / CW:

1. **Filterbank feedback structure with comb swarm.** WARP noisy filter feedback / saturated parallel-comb filter feedback. SPAN bipolar filter spread. MORPH filterbank cluster scanning. FUSE modulated diffusor mix / saturation mix and gain. SEED filter cutoff cluster offset randomisation. SCAN comb tuning randomisation. FORM comb spread and diffusion. FEED individual comb bipolar feedback. CELL comb swarm combo high/low-pass cutoff.
2. **Granular oscillator cluster scanning with pitch-shifting grain delay.** WARP grain skew / freq-grain exponential cross-mod. SPAN bipolar cluster frequency spread. MORPH cluster scanning. FUSE modulated diffusor mix / saturation gain and comb mix. SEED cluster pitch and wave offsets + tank diffusor tap spacing. SCAN base wavetable set. FORM delay grain period and diffusion. FEED pitch shifter post feedback loop / inside loop. CELL bipolar pitch shift.
3. **0 Hz wavetable carrier with diffuse delay.** WARP primary osc modulation depth and feedback / secondary osc modulation depth. SPAN secondary osc frequency, ±1 octave from BASIS. MORPH carrier waveform. FUSE primary osc filter/delay modulation depth / secondary osc filter/delay modulation depth and saturation drive. SEED base wavetable set. SCAN carrier phase lookup. FEED shifter direct / mixed, pronounced notches. CELL frequency shift.
4. **Phase-coupled sine cluster with dispersor delay.** WARP inter-osc phase modulation / chaotic exponential cross-mod. SPAN bipolar cluster frequency spread. MORPH cluster scan. FUSE saturation mix and gain + static diffusor / modulated diffusor. SEED cluster pitch and wave offsets. SCAN dispersor allpass frequency randomisation + tank diffusor tap spacing. FORM dispersor spread and tank diffusion mix. FEED direct dispersor feedback / dispersor mixed with dry in the loop, more pronounced notches. CELL dispersor allpass frequency offset.
5. **Sine drive notch stack with dungeon.** WARP secondary osc exponential cross-mod / phase modulation. SPAN secondary osc tuning. MORPH notch scanning. FUSE noisy modulated saturation gain / clipping saturation gain. SEED notch randomisation + delay taps. SCAN post-drive waveshaper/rectifier. FEED/CELL as standard.
6. **In/harmonic oscillator with dungeon.** WARP inter-osc phase modulation / exponential cross-mod. SPAN inharmonic partial spread / harmonic ratio all → odd. MORPH partial cluster scanning. FUSE modulated diffusor / saturation. SEED inharmonic partial offsets + delay taps. SCAN individual partial volumes. FEED raw delay feedback with shifter outside the loop / feedback direct from shifter. CELL frequency shift.
7. **4-osc diatonic-quantised chord scanning with dungeon.** WARP oscillator waveshape. SPAN bipolar quantised pitch spread, CW adds stereo. MORPH chord scan. FUSE stereo chorus / saturation. SEED pitch offsets + delay taps. SCAN phaser notch spacing. FEED/CELL standard.
8. **Sine swarm cluster with dungeon.** WARP oscillator pair phase modulation / exponential cross-mod. SPAN bipolar tuning spread. MORPH cluster scan. FUSE modulated diffusor / saturation. SEED cluster pitch offsets + delay taps. SCAN individual oscillator volumes. FEED/CELL standard.
9. **New cluster with new reflekta.** WARP phase modulation / exponential cross-mod. SPAN bipolar cluster-frequency spread, CW adds stereo. MORPH cluster scan. FUSE stereo chorus / saturation. SEED cluster pitch and wave offsets + delay taps. SCAN base wavetable set. FEED/CELL standard.

"Standard" FEED: CCW feedback direct from the frequency shifter, CW feedback mixed with the shifter (pronounced notches). Standard CELL: frequency shift amount.
