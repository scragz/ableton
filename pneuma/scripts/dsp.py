"""Pneuma DSP: generates the GenExpr for the gen~ codebox.

Every filter and random source is written out from a template, so the engine lives here instead
of a hand-written src/*.genexpr. The output has no GenExpr functions (tests/harness.cjs translates
it mechanically), and every value carried from one sample to the next is a History.

    python3 scripts/dsp.py            # print the GenExpr
    build.py writes it to device/pneuma.genexpr and embeds it in the gen~ codebox

Signal path (one sample):
    Air:    white / pink / brown (Color) -> gust-swept SVF low-pass + howl band-pass -> gust level
    Hiss:   white -> 2-pole high-pass (Tone) -> Flutter; Dust: sparse crackle bursts, random pan
    Breath: inhale / exhale / pause cycle (Rate, Inhale, Vary; Auto or Keys) -> white noise into three
            formant band-passes (Vowel, raised on the inhale) -> brightness low-pass that opens with
            the breath -> Rasp (fast irregular level)
    sum -> Width (M/S) -> Resonance: 4 MIDI-tuned band-pass voices (fundamental + 3rd), crossfaded in
    by Amount as they sound -> Space (pre-delay, 4 allpasses, 8-line Hadamard FDN, damped)
    -> dc block -> Output -> limiter -> tanh ceiling 0.97
"""

VOICES = 4
REFRESH = 16                      # coefficient refresh period in samples
MAX_SR = 192000                   # delay lines are sized for this

# Breath formants. Points along the Vowel dial: (F1, F2, F3) Hz, (Q1, Q2, Q3), (G1, G2, G3).
# Stylised from textbook vowel formants, broadened for unvoiced (breathy) speech; Ss is sibilance.
VOWELS = [
    ('Oo', (300, 870, 2240), (5, 6, 7), (1.84, 1.01, 0.55)),
    ('Ah', (730, 1090, 2440), (5, 6, 7), (1.24, 0.87, 0.5)),
    ('Hh', (520, 1550, 2550), (3, 4, 5), (0.8, 0.7, 0.55)),
    ('Ee', (280, 2250, 3000), (5, 7, 8), (0.77, 0.88, 0.66)),
    ('Ss', (2600, 5200, 8200), (2.5, 3, 3), (0.16, 0.31, 0.45)),
]
INHALE_SHIFT = 1.12               # formants ride this much higher on the inhale
INHALE_LEVEL = 0.55               # inhale peak relative to the exhale
PAUSE = 0.15                      # share of each breath cycle spent still

# Output gains that put each layer near its target level at 100 % and Output 0 dB (measured with
# tests/harness.cjs; tests/dsp.test.cjs 'calibration' holds them): Air about -14 dBFS RMS, Hiss -22,
# Breath -14 at the exhale peak. Vowel gains above are normalised to equal exhale level.
K_PINK, K_BROWN, K_WHITE = 0.596, 6.96, 1.733   # each Color source to unit RMS
K_AIR = 0.252
K_HISS = 0.156
K_DUST = 0.6
K_BREATH = 1.98
K_RES = 1.1

# Space FDN line lengths (seconds at size 1) and allpass diffusers (as in Girardius' Tower).
FDN = [0.0437, 0.0519, 0.0623, 0.0711, 0.0839, 0.0973, 0.1091, 0.1247]
AP = [0.0047, 0.0061, 0.0083, 0.0113]
SPACE_SIZE = (0.45, 1.2)          # size = 0.45 + 1.2 * Space
FDN_LEN = int(MAX_SR * (max(FDN) * sum(SPACE_SIZE) + 0.002)) + 1000
AP_LEN = int(MAX_SR * max(AP) * sum(SPACE_SIZE)) + 600
PRE = 0.015

PARAMS = [
    # name, default, min, max      (widget -> gen scaling lives in build.py)
    ('alv', 0.7, 0, 1),            # Air level
    ('acol', -0.3, -1, 1),         # Color: -1 brown, 0 pink, +1 white
    ('agust', 0.5, 0, 1),          # Gust depth
    ('agr', 0.15, 0.02, 2),        # Gust rate (Hz)
    ('hlv', 0.35, 0, 1),           # Hiss level
    ('htone', 5000, 1000, 16000),  # Hiss high-pass corner (Hz)
    ('hdust', 0.15, 0, 1),         # Dust (crackle density)
    ('hflut', 0.2, 0, 1),          # Flutter
    ('bmode', 0, 0, 1),            # 0 Auto, 1 Keys
    ('blv', 0.7, 0, 1),            # Breath level
    ('brate', 10, 2, 40),          # breaths per minute
    ('binh', 0.4, 0.15, 0.85),     # inhale share of the breathing part of the cycle
    ('bvow', 0.45, 0, 1),          # Vowel morph Oo .. Ss
    ('brasp', 0.15, 0, 1),         # Rasp
    ('bvary', 0.35, 0, 1),         # breath-to-breath variation
    ('ramt', 0, 0, 1),             # Resonance amount
    ('rfoc', 0.5, 0, 1),           # Focus (Q 3 .. 300)
    ('rtune', 0, -24, 24),         # semitones
    ('rring', 1.5, 0.1, 10),       # release (s)
    ('samt', 0.35, 0, 1),          # Space
    ('sdamp', 0.4, 0, 1),          # Damp
    ('swid', 0.7, 0, 1),           # Width
    ('outdb', -6, -70, 6),
    ('kany', 0, 0, 1),             # any key (or the pedal) held: Keys mode breathes while it is up
    ('bvel', 0.8, 0, 1),           # velocity of the note that opened the gate
    ('btrig', 0, 0, 1000000),      # Breathe button counter: any change starts a breath
] + [p for v in range(1, VOICES + 1) for p in [
    (f'fq{v}', 130.81, 8, 12000),  # resonator voice frequency (Hz, before Tune)
    (f'k{v}', 0, 0, 1),            # resonator voice gate
]]


def chain(var, values, fmt='{}'):
    """Nested ternary selecting values[i] by an integer-valued var."""
    s = fmt.format(values[-1])
    for i in range(len(values) - 2, -1, -1):
        s = f'{var} < {i + 1} ? {fmt.format(values[i])} : ({s})'
    return s


# ---- TPT state-variable filter (Zavalishin). Stable for any g > 0, k > 0. ----
# Coefficients c: History {c}k, {c}a1, {c}a2, {c}a3. State s: History {s}1, {s}2.
def svf_hist(c=None, s=None):
    h = []
    if c:
        h += [(f'{c}k', 1.414), (f'{c}a1', 0), (f'{c}a2', 0), (f'{c}a3', 0)]
    if s:
        h += [(f'{s}1', 0), (f'{s}2', 0)]
    return h


def svf_coef(c, fc, k, ind='    '):
    t = f'{c}g'
    return '\n'.join(ind + l for l in [
        f'{t} = tan(pi * clamp({fc}, 10, nyq) / samplerate);',
        f'{c}k = {k};',
        f'{c}a1 = 1 / (1 + {t} * ({t} + {c}k));',
        f'{c}a2 = {t} * {c}a1;',
        f'{c}a3 = {t} * {c}a2;'])


def svf_run(c, s, x, ind=''):
    """Leaves {s}lp, {s}bp (unity-peak band-pass, k * v1) and {s}hp in locals."""
    return '\n'.join(ind + l for l in [
        f'{s}v3 = {x} - {s}2;',
        f'{s}v1 = {c}a1 * {s}1 + {c}a2 * {s}v3;',
        f'{s}lp = {s}2 + {c}a2 * {s}1 + {c}a3 * {s}v3;',
        f'{s}1 = fixdenorm(2 * {s}v1 - {s}1);',
        f'{s}2 = fixdenorm(2 * {s}lp - {s}2);',
        f'{s}bp = {c}k * {s}v1;',
        f'{s}hp = {x} - {c}k * {s}v1 - {s}lp;'])


# ---- bounded smooth random ("drift"): a new target every ~period (random 0.5..1.5x), slid to
# through two one-poles. Output stays inside the target range by construction (convex steps). ----
def drift_hist(d, init=0):
    return [(f'{d}t', 0), (f'{d}g', init), (f'{d}a', init), (f'{d}b', init), (f'{d}k', 0.001)]


def drift_run(d, period, target):
    return f'''{d}t = {d}t - 1;
if ({d}t <= 0) {{
    {d}t = samplerate * {period} * (1 + noise() * 0.5);
    {d}g = {target};
}}
{d}a += ({d}g - {d}a) * {d}k;
{d}b += ({d}a - {d}b) * {d}k;'''


def drift_coef(d, period, ind='    '):
    return f'{ind}{d}k = 1 - exp(-1 / (samplerate * max(0.001, {period} * 0.15)));'


def genexpr():
    V = range(1, VOICES + 1)
    out = ['// Pneuma: atmospheric noise, hiss and breath. Generated by pneuma/scripts/dsp.py -- do not edit,',
           '// change the generator. Air (Color noise, gust-swept filter), Hiss (high-pass, Flutter, Dust),',
           '// Breath (inhale / exhale cycle into formant band-passes), 4 MIDI-tuned resonators, 8-line FDN,',
           '// limiter, tanh ceiling 0.97.', '']
    out += [f'Param {n}({d}, min={lo}, max={hi});' for n, d, lo, hi in PARAMS]
    out += ['', 'Buffer view;']
    out += [f'Delay preL({int(MAX_SR * (PRE + 0.01))});', f'Delay preR({int(MAX_SR * (PRE + 0.01))});']
    out += [f'Delay ap{k}({AP_LEN});' for k in range(1, 5)]
    out += [f'Delay fdn{k}({FDN_LEN});' for k in range(1, 9)]

    hist = [('ready', 0), ('lsr', 0), ('tick', 0), ('vtick', 0),
            # sample-rate constants
            ('sk', 0.001), ('slk', 0.0001), ('pp0', 0.99765), ('pp1', 0.963), ('pp2', 0.57), ('blk', 0.997),
            ('ea', 0.01), ('er', 0.0001), ('bsl', 0.01),
            # smoothed controls
            ('sAlv', 0.49), ('sCol', -0.3), ('sGust', 0.5), ('sHlv', 0.12), ('sTone', 5000), ('sFlut', 0.2),
            ('sBlv', 0.49), ('sVow', 0.45), ('sRasp', 0.15), ('sRamt', 0), ('trr', 1), ('sSamt', 0.35),
            ('sDamp', 0.4), ('sWid', 0.7), ('sOut', 0.5),
            # pink / brown state
            ('pL0', 0), ('pL1', 0), ('pL2', 0), ('pR0', 0), ('pR1', 0), ('pR2', 0), ('bnL', 0), ('bnR', 0),
            # dust
            ('dA', 0), ('dP', 0.5), ('dK', 0.9),
            # breath
            ('bst', 0), ('bx', 0), ('bvr', 1), ('bdep', 1), ('bvo', 0), ('benv', 0), ('bsh', 1), ('lkany', 0),
            ('lbtrig', 0), ('bbk', 0.5), ('blpL', 0), ('blpR', 0),
            # Space
            ('apk', 0.5), ('rtm', 2), ('dmpk', 0.5), ('lfo', 0), ('lenv', 0), ('lg', 1),
            # display followers
            ('fAir', 0), ('fHiss', 0), ('fBr', 0), ('fOut', 0)]
    hist += drift_hist('gA', 0.5) + drift_hist('gB', 0.5) + drift_hist('fl', 0) + drift_hist('rs', 0)
    hist += svf_hist('cAL', 'sAL') + svf_hist('cAR', 'sAR') + svf_hist('cH', 'sHL') + svf_hist(s='sHR')
    for f in range(1, 4):
        hist += svf_hist(f'cF{f}', f'sF{f}L') + svf_hist(s=f'sF{f}R') + [(f'gF{f}', 1)]
    for v in V:
        hist += [(f'renv{v}', 0)]
        hist += svf_hist(f'cR{v}L', f'sR{v}L') + svf_hist(f'cR{v}R', f'sR{v}R')
        hist += svf_hist(f'cT{v}L', f'sT{v}L') + svf_hist(f'cT{v}R', f'sT{v}R') + [(f'hg{v}', 0)]
    hist += [(f'fh{k}', 0) for k in range(1, 9)] + [(f'fg{k}', 0.5) for k in range(1, 9)]
    out += [f'History {n}({d});' for n, d in hist]

    # ---- once ----
    out += ['''
// ---- once: smoothers start at the parameter values; a Breathe press is never replayed ----
if (ready == 0) {
    sAlv = alv * alv; sCol = acol; sGust = agust; sHlv = hlv * hlv; sTone = htone; sFlut = hflut;
    sBlv = blv * blv; sVow = bvow; sRasp = brasp; sRamt = ramt; trr = exp2(rtune / 12); sSamt = samt;
    sDamp = sdamp; sWid = swid; sOut = dbtoa(outdb);
    lbtrig = btrig;
    lkany = kany;
}
// ---- sample-rate constants (recomputed on a rate change) ----
if (samplerate != lsr) {
    lsr = samplerate;
    sk = 1 - exp(-1 / (samplerate * 0.03));
    slk = 1 - exp(-1 / (samplerate * 0.25));
    bsl = 1 - exp(-1 / (samplerate * 0.004));
    // Pink: Kellet's three-pole economy filter, poles placed by frequency so the slope holds at any rate.
    pp0 = exp(-twopi * 16.5 / samplerate);
    pp1 = exp(-twopi * 264 / samplerate);
    pp2 = exp(-twopi * 3945 / samplerate);
    // Brown: leaky integrator, corner 20 Hz.
    blk = exp(-twopi * 20 / samplerate);
    ea = 1 - exp(-1 / (samplerate * 0.005));
    er = 1 - exp(-1 / (samplerate * 0.3));
}
nyq = samplerate * 0.45;''']

    # ---- smoothing ----
    out += ['''
// ---- smoothing (30 ms; 250 ms for Space, Damp and Color) ----
sAlv += (alv * alv - sAlv) * sk;
sCol += (acol - sCol) * slk;
sGust += (agust - sGust) * sk;
sHlv += (hlv * hlv - sHlv) * sk;
sTone += (htone - sTone) * sk;
sFlut += (hflut - sFlut) * sk;
sBlv += (blv * blv - sBlv) * sk;
sVow += (bvow - sVow) * sk;
sRasp += (brasp - sRasp) * sk;
sRamt += (ramt - sRamt) * sk;
trr += (exp2(rtune / 12) - trr) * sk;
sSamt += (samt - sSamt) * slk;
sDamp += (sdamp - sDamp) * slk;
sWid += (swid - sWid) * sk;
sOut += (dbtoa(outdb) * (outdb > -69.5) - sOut) * sk;
tick = wrap(tick + 1, 0, ''' + str(REFRESH) + ''');''']

    # ---- Air ----
    out += [f'''
// ---- Air: Color picks brown / pink / white, a gust sweeps a low-pass (with a howl band-pass) and the level ----
{drift_run('gA', '(1 / agr)', 'pow(noise() * 0.5 + 0.5, 2.2)')}
{drift_run('gB', '(1 / agr)', 'pow(noise() * 0.5 + 0.5, 2.2)')}
gL = mix(gAb, gBb, 0.3);
gR = mix(gBb, gAb, 0.3);
waL = noise();
waR = noise();
pL0 = pp0 * pL0 + waL * 0.0990460;
pL1 = pp1 * pL1 + waL * 0.2965164;
pL2 = pp2 * pL2 + waL * 1.0526913;
pR0 = pp0 * pR0 + waR * 0.0990460;
pR1 = pp1 * pR1 + waR * 0.2965164;
pR2 = pp2 * pR2 + waR * 1.0526913;
pkL = (pL0 + pL1 + pL2 + waL * 0.1848) * {K_PINK};
pkR = (pR0 + pR1 + pR2 + waR * 0.1848) * {K_PINK};
bnL = fixdenorm(bnL * blk + waL * 0.02);
bnR = fixdenorm(bnR * blk + waR * 0.02);
tlL = sCol < 0 ? mix(pkL, bnL * {K_BROWN}, 0 - sCol) : mix(pkL, waL * {K_WHITE}, sCol);
tlR = sCol < 0 ? mix(pkR, bnR * {K_BROWN}, 0 - sCol) : mix(pkR, waR * {K_WHITE}, sCol);
if (tick < 1) {{
{drift_coef('gA', '(1 / agr)')}
{drift_coef('gB', '(1 / agr)')}
{svf_coef('cAL', '110 * exp2(7.2 * mix(0.92, gL, sGust))', '1 / (0.65 + 2.2 * sGust)')}
{svf_coef('cAR', '110 * exp2(7.2 * mix(0.92, gR, sGust))', '1 / (0.65 + 2.2 * sGust)')}
}}
{svf_run('cAL', 'sAL', 'tlL')}
{svf_run('cAR', 'sAR', 'tlR')}
amL = mix(1, 0.15 + 2.3 * pow(gL, 1.5), sGust);
amR = mix(1, 0.15 + 2.3 * pow(gR, 1.5), sGust);
airL = (sALlp + sALbp * 0.9 * sGust) * amL * sAlv * {K_AIR};
airR = (sARlp + sARbp * 0.9 * sGust) * amR * sAlv * {K_AIR};''']

    # ---- Hiss ----
    out += [f'''
// ---- Hiss: white noise through a 2-pole high-pass, Flutter wobbles its level; Dust is sparse crackle ----
{drift_run('fl', '0.16', 'noise()')}
if (tick < 1) {{
{drift_coef('fl', '0.16')}
{svf_coef('cH', 'sTone', '1.414')}
}}
hwL = noise();
hwR = noise();
{svf_run('cH', 'sHL', 'hwL')}
{svf_run('cH', 'sHR', 'hwR')}
fm = max(0, 1 + sFlut * 1.3 * flb);
hissL = sHLhp * fm * sHlv * {K_HISS};
hissR = sHRhp * fm * sHlv * {K_HISS};
// Dust: up to 150 bursts a second (Dust squared), each 0.05-0.45 ms of noise at a random pan.
dden = hdust * hdust * 150;
if (noise() * 0.5 + 0.5 < dden / samplerate) {{
    dA = pow(noise() * 0.5 + 0.5, 2.5);
    dP = noise() * 0.5 + 0.5;
    dK = exp(-1 / (samplerate * (0.00005 + 0.0004 * (noise() * 0.5 + 0.5))));
}}
dv = noise() * dA * {K_DUST};
dA = fixdenorm(dA * dK);
hissL += dv * cos(dP * halfpi);
hissR += dv * sin(dP * halfpi);''']

    # ---- Breath ----
    tabs = {}
    for i in range(3):
        tabs[f'lf{i + 1}'] = [f'{__import__("math").log(v[1][i]):.6f}' for v in VOWELS]
        tabs[f'q{i + 1}'] = [str(v[2][i]) for v in VOWELS]
        tabs[f'g{i + 1}'] = [str(v[3][i]) for v in VOWELS]
    look = []
    for name, vals in tabs.items():
        look.append(f'    vA{name} = {chain("vix", vals)};')
        look.append(f'    vB{name} = {chain("vix", vals[1:] + vals[-1:])};')
    form = []
    for f in range(1, 4):
        form.append(svf_coef(f'cF{f}', f'exp(mix(vAlf{f}, vBlf{f}, vfr)) * bsh', f'1 / mix(vAq{f}, vBq{f}, vfr)'))
        form.append(f'    gF{f} = mix(vAg{f}, vBg{f}, vfr);')
    out += [f'''
// ---- Breath: inhale / exhale / pause. Auto breathes all the time; Keys breathes while a key is held,
// starting on the note-on, and always finishes the breath it is in. ----
btg = 0;
if (btrig != lbtrig) {{
    lbtrig = btrig;
    btg = 1;
}}
if (kany > 0.5 && lkany < 0.5) {{
    btg = 1;
}}
lkany = kany;
bkeys = bmode > 0.5;
bcyc = 60 / brate * bvr;
bti = max(0.05, bcyc * (1 - {PAUSE}) * binh);
bte = max(0.05, bcyc * (1 - {PAUSE}) * (1 - binh));
btp = max(0.02, bcyc * {PAUSE});
binc = bst < 0.5 ? 0 : (bst < 1.5 ? 1 / (bti * samplerate) : (bst < 2.5 ? 1 / (bte * samplerate) : 1 / (btp * samplerate)));
bx = bx + binc;
if (bst > 0.5 && bx >= 1) {{
    bx = 0;
    bst = bst < 1.5 ? 2 : (bst < 2.5 ? 3 : 0);
}}
bgo = 0;
if (bst < 0.5 && (bkeys < 1 || kany > 0.5 || btg > 0)) {{
    bgo = 1;
}}
if (bst > 2.5 && btg > 0) {{
    bgo = 1;
}}
if (bgo > 0) {{
    bst = 1;
    bx = 0;
    // Vary: each breath gets its own length, depth and vowel.
    bvr = max(0.4, 1 + bvary * 0.35 * noise());
    bdep = (bkeys > 0 ? 0.25 + 0.75 * bvel : 1) * (1 - bvary * 0.4 * (noise() * 0.5 + 0.5));
    bvo = bvary * 0.12 * noise();
}}
bshape = bst < 0.5 ? 0 : (bst < 1.5 ? {INHALE_LEVEL} * pow(sin(pi * pow(bx, 1.25)), 2) : (bst < 2.5 ? pow(sin(pi * pow(bx, 0.55)), 2) : 0));
benv = fixdenorm(benv + (bshape * bdep - benv) * bsl);
bsh += ((bst > 0.5 && bst < 1.5 ? {INHALE_SHIFT} : 1) - bsh) * sk;
{drift_run('rs', '0.03', 'noise()')}
if (tick < 1) {{
{drift_coef('rs', '0.03')}
    vpos = clamp((sVow + bvo) * {len(VOWELS) - 1}, 0, {len(VOWELS) - 1});
    vix = min(floor(vpos), {len(VOWELS) - 2});
    vfr = vpos - vix;
{chr(10).join(look)}
{chr(10).join(form)}
    bbk = 1 - exp(-twopi * min(nyq, 700 * exp2(4.2 * min(1, benv))) / samplerate);
}}
wb1 = noise();
wb2 = noise();
xbR = 0.75 * wb1 + 0.66 * wb2;
{chr(10).join(svf_run(f'cF{f}', f'sF{f}L', 'wb1') for f in range(1, 4))}
{chr(10).join(svf_run(f'cF{f}', f'sF{f}R', 'xbR') for f in range(1, 4))}
fbL = sF1Lbp * gF1 + sF2Lbp * gF2 + sF3Lbp * gF3;
fbR = sF1Rbp * gF1 + sF2Rbp * gF2 + sF3Rbp * gF3;
blpL = fixdenorm(blpL + (fbL - blpL) * bbk);
blpR = fixdenorm(blpR + (fbR - blpR) * bbk);
// Rasp: fast irregular level (about 30 Hz), like breath catching in the throat.
rm = max(0, 1 + sRasp * 1.4 * rsb);
brL = blpL * benv * rm * sBlv * {K_BREATH};
brR = blpR * benv * rm * sBlv * {K_BREATH};''']

    # ---- Width + Resonance ----
    res = []
    for v in V:
        res.append(f'''if (tick < 1) {{
    rh{v} = fq{v} * trr;
    hg{v} = rh{v} * 3 < nyq ? 0.3 : 0;
{svf_coef(f'cR{v}L', f'rh{v}', 'rqk')}
{svf_coef(f'cR{v}R', f'rh{v} * 1.0023', 'rqk')}
{svf_coef(f'cT{v}L', f'rh{v} * 3', 'rqk')}
{svf_coef(f'cT{v}R', f'rh{v} * 3.0069', 'rqk')}
}}
renv{v} = fixdenorm(renv{v} + (k{v} - renv{v}) * (k{v} > renv{v} ? rka : rkr));
if (k{v} > 0.5 || renv{v} > 0.00001) {{
{svf_run(f'cR{v}L', f'sR{v}L', 'dxL', '    ')}
{svf_run(f'cR{v}R', f'sR{v}R', 'dxR', '    ')}
{svf_run(f'cT{v}L', f'sT{v}L', 'dxL', '    ')}
{svf_run(f'cT{v}R', f'sT{v}R', 'dxR', '    ')}
    resL += (sR{v}Lbp + sT{v}Lbp * hg{v}) * renv{v};
    resR += (sR{v}Rbp + sT{v}Rbp * hg{v}) * renv{v};
    rmax = max(rmax, renv{v});
}}''')
    out += [f'''
// ---- Width (M/S on the sum), then Resonance: four band-pass voices (fundamental and 3rd harmonic) on the
// MIDI notes, crossfaded in by Amount as the loudest of them sounds. Gain sqrt(Q) keeps the level
// steady across Focus. ----
smL = airL + hissL + brL;
smR = airR + hissR + brR;
dmid = (smL + smR) * 0.5;
dside = (smL - smR) * 0.5 * sWid;
dxL = dmid + dside;
dxR = dmid - dside;
rq = 3 * pow(100, rfoc);
rqk = 1 / rq;
rka = 1 - exp(-1 / (samplerate * 0.08));
rkr = 1 - exp(-6.907755 / (samplerate * rring));
resL = 0;
resR = 0;
rmax = 0;
{chr(10).join(res)}
rmix = sRamt * rmax;
rgn = sqrt(rq) * {K_RES} * sRamt;
preOutL = dxL * (1 - rmix) + resL * rgn;
preOutR = dxR * (1 - rmix) + resR * rgn;''']

    # ---- Space ----
    fdn_reads = []
    for k, t in enumerate(FDN, 1):
        sgn = ['+', '-', '+ 0.7 *', '- 0.7 *'][(k - 1) % 4]
        fdn_reads.append(f'r{k} = fdn{k}.read(clamp({t} * ssz * samplerate {sgn} wob, 2, {FDN_LEN - 10}), interp="linear");')
    gains = '\n'.join(f'    fg{k} = pow(10, -3 * {t} * ssz / rtm);' for k, t in enumerate(FDN, 1))
    out += [f'''
// ---- Space: pre-delay, two allpass diffusers per side, 8-line Hadamard FDN, damped, slowly modulated ----
ssz = {SPACE_SIZE[0]} + {SPACE_SIZE[1]} * sSamt;
if (tick < 1) {{
    rtm = 0.8 + 12 * sSamt * sSamt;
{gains}
    dmpk = 1 - exp(-twopi * min(nyq, 14000 * exp2(-3.2 * sDamp)) / samplerate);
}}
pdl = clamp({PRE} * samplerate, 1, {int(MAX_SR * (PRE + 0.01)) - 10});
qL = preL.read(pdl);
qR = preR.read(pdl);
preL.write(preOutL);
preR.write(preOutR);
apv = ap1.read(clamp({AP[0]} * ssz * samplerate, 1, {AP_LEN - 10}));
apw = qL + 0.6 * apv;
ap1.write(fixdenorm(apw));
qL = apv - 0.6 * apw;
apv = ap2.read(clamp({AP[2]} * ssz * samplerate, 1, {AP_LEN - 10}));
apw = qL + 0.6 * apv;
ap2.write(fixdenorm(apw));
qL = apv - 0.6 * apw;
apv = ap3.read(clamp({AP[1]} * ssz * samplerate, 1, {AP_LEN - 10}));
apw = qR + 0.6 * apv;
ap3.write(fixdenorm(apw));
qR = apv - 0.6 * apw;
apv = ap4.read(clamp({AP[3]} * ssz * samplerate, 1, {AP_LEN - 10}));
apw = qR + 0.6 * apv;
ap4.write(fixdenorm(apw));
qR = apv - 0.6 * apw;
lfo = wrap(lfo + 0.13 / samplerate, 0, 1);
wob = sin(lfo * twopi) * 0.0006 * samplerate;
{chr(10).join(fdn_reads)}
{chr(10).join(f'fh{k} = fixdenorm(fh{k} + (r{k} - fh{k}) * dmpk);' for k in range(1, 9))}
{chr(10).join(f'z{k} = fh{k} * fg{k};' for k in range(1, 9))}
b1 = z1 + z2; b2 = z1 - z2; b3 = z3 + z4; b4 = z3 - z4;
b5 = z5 + z6; b6 = z5 - z6; b7 = z7 + z8; b8 = z7 - z8;
c1 = b1 + b3; c2 = b2 + b4; c3 = b1 - b3; c4 = b2 - b4;
c5 = b5 + b7; c6 = b6 + b8; c7 = b5 - b7; c8 = b6 - b8;
fdn1.write(fixdenorm((c1 + c5) * 0.353553 + qL * 0.5));
fdn2.write(fixdenorm((c2 + c6) * 0.353553 + qR * 0.5));
fdn3.write(fixdenorm((c3 + c7) * 0.353553 - qL * 0.5));
fdn4.write(fixdenorm((c4 + c8) * 0.353553 - qR * 0.5));
fdn5.write(fixdenorm((c1 - c5) * 0.353553 + qL * 0.5));
fdn6.write(fixdenorm((c2 - c6) * 0.353553 + qR * 0.5));
fdn7.write(fixdenorm((c3 - c7) * 0.353553 - qL * 0.5));
fdn8.write(fixdenorm((c4 - c8) * 0.353553 - qR * 0.5));
revL = (r1 + r3 + r5 + r7) * 0.5;
revR = (r2 + r4 + r6 + r8) * 0.5;
swet = 0.9 * sSamt;
sdry = 1 - 0.4 * sSamt;
mixL = dcblock(preOutL * sdry + revL * swet) * sOut;
mixR = dcblock(preOutR * sdry + revR * swet) * sOut;

// ---- limiter (peak, 1 ms attack, 300 ms release) then a hard tanh ceiling at 0.97 ----
pk = max(abs(mixL), abs(mixR));
lenv = pk > lenv ? pk : fixdenorm(lenv * exp(-1 / (samplerate * 0.4)));
lmt = lenv > 0.9 ? 0.9 / lenv : 1;
lg += (lmt - lg) * (lmt < lg ? 1 - exp(-1 / (samplerate * 0.001)) : 1 - exp(-1 / (samplerate * 0.3)));
out1 = 0.97 * tanh(mixL * lg / 0.97);
out2 = 0.97 * tanh(mixR * lg / 0.97);

// ---- display state for the face (every 64 samples) ----
lvA = (abs(airL) + abs(airR)) * 0.5;
lvH = (abs(hissL) + abs(hissR)) * 0.5;
lvB = (abs(brL) + abs(brR)) * 0.5;
lvO = max(abs(out1), abs(out2));
fAir = fixdenorm(fAir + (lvA - fAir) * (lvA > fAir ? ea : er));
fHiss = fixdenorm(fHiss + (lvH - fHiss) * (lvH > fHiss ? ea : er));
fBr = fixdenorm(fBr + (lvB - fBr) * (lvB > fBr ? ea : er));
fOut = fixdenorm(fOut + (lvO - fOut) * (lvO > fOut ? ea : er));
vtick = wrap(vtick + 1, 0, 64);
if (vtick < 1 && dim(view) >= 32) {{
    poke(view, benv, 0, 0); poke(view, bst, 1, 0); poke(view, bx, 2, 0); poke(view, (gAb + gBb) * 0.5, 3, 0);
    poke(view, fAir, 4, 0); poke(view, fHiss, 5, 0); poke(view, fBr, 6, 0); poke(view, rmax, 7, 0);
{chr(10).join(f'    poke(view, renv{v}, {v + 7}, 0); poke(view, fq{v} * trr, {v + 11}, 0);' for v in V)}
    poke(view, lg, 16, 0); poke(view, bmode, 17, 0); poke(view, binh, 18, 0); poke(view, fOut, 19, 0);
{chr(10).join(f'    poke(view, k{v}, {v + 19}, 0);' for v in V)}
    poke(view, sGust, 24, 0);
}}
ready = 1;
''']
    return '\n'.join(out)


if __name__ == '__main__':
    print(genexpr())
