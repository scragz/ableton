# Girardius: spec

Huge church bells (and other bells) as a Max for Live instrument. One frozen `.amxd`.

## Origin

On modular this took about five oscillators: one per partial "stage" (hum, strike, tierce, nominal,
upper shimmer), each with its own envelope and level, summed into a big space. Girardius keeps that
mental model (named partial levels, ordered decay, delayed hum swell) and builds it as a modal
resonator, so the strike itself shapes the partial balance and every strike differs slightly.

## Decisions

- Instrument (`iiii`), MIDI in, stereo out. Four bell voices; the same note re-strikes its own bell.
- 12 partials per bell from a Profile table (Church, Major, Zvon, Temple, Handbell, Tubular), each a
  doublet (two modes, cents apart) for beating. 96 modes in total; idle bells skipped.
- Excitation: half-sine clapper (Hardness → contact time) + Clang noise burst; random strike
  position per hit sets the doublet energy split.
- Partial levels: Hum, Prime, Tierce, Quint, Nominal, Upper (0–200 %). Decay = hum T60; Taper
  shortens upper partials; Bloom delays the low partials' entry after a fresh strike.
- Swing per bell: Rate, Depth (mouth direction: level, brightness, Doppler), Toll (gated bells
  re-strike at both ends of the swing: handstroke / backstroke).
- Space: Distance (air loss, dry level, far echo, pre-delay), Tower (8-line Hadamard FDN), Width.
- Limiter + tanh ceiling 0.97.

## Not yet

- Damping on note-off (handbell-style muting). Bells currently always ring out.
- Per-bell profile (all four bells share one Profile).
- Native verification (QA build recording in Live), as autocatalysis / calcinatio have.
