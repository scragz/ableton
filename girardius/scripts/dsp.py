"""Girardius DSP: generates the GenExpr for the gen~ codebox.

Four bell voices are written out from one template, so the engine lives here instead of a
hand-written src/*.genexpr. The output has no GenExpr functions (tests/harness.cjs translates it
mechanically), and every value carried from one sample to the next is a History.

    python3 scripts/dsp.py            # print the GenExpr
    build.py writes it to device/girardius.genexpr and embeds it in the gen~ codebox

Signal path (one sample):
    MIDI strike -> (choke if the voice is retuned while ringing) -> half-sine clapper pulse + clang noise
    -> 4 voices x 12 partials x 2 (doublet) = 96 complex one-pole modes
    -> pan (voice position, doublet spread) -> Distance (air loss, dry level, far echo)
    -> Tower (pre-delay, 4 allpass diffusers, 8-line Hadamard FDN) -> limiter -> tanh ceiling 0.97
"""

VOICES = 4
PARTIALS = 12
MODES = VOICES * PARTIALS * 2
REFRESH = 32                                   # coefficient refresh period in samples
VPOS = [-0.6, -0.2, 0.2, 0.6]                  # voice pan positions (scaled by Width)
SWING_DETUNE = [0.97, 1.01, 0.99, 1.03]        # each bell swings at a slightly different rate
GROUP_BLOOM = [1, 0.6, 0.35, 0.2, 0, 0]        # Bloom time per group: hum, prime, tierce, quint, nominal, upper
MAX_SR = 192000                                # delay lines are sized for this

# Partial tables, relative to the strike note (the pitch you hear, which is what MIDI sets).
# (ratio, decay multiplier relative to Decay, gain). Group = partial index, capped at 5 (Upper).
# Values are stylised from published bell measurements, not measured from any one bell.
PROFILES = [
    ('Church', 1.0, [  # minor-third tuned bell: hum, prime, tierce, quint, nominal, then the upper partials
        (0.5, 1.0, 0.7), (1.0, 0.55, 0.6), (1.19, 0.5, 0.75), (1.5, 0.2, 0.3), (2.0, 0.38, 1.0),
        (2.51, 0.22, 0.45), (2.66, 0.2, 0.4), (3.01, 0.18, 0.5), (4.17, 0.12, 0.35), (5.43, 0.09, 0.25),
        (6.8, 0.07, 0.18), (8.22, 0.05, 0.12)]),
    ('Major', 1.0, [  # major-third bell: tierce raised to a major third, quint pulled flat
        (0.5, 1.0, 0.65), (1.0, 0.55, 0.6), (1.26, 0.5, 0.75), (1.47, 0.22, 0.3), (2.0, 0.38, 1.0),
        (2.38, 0.22, 0.45), (2.83, 0.2, 0.4), (3.02, 0.18, 0.5), (4.0, 0.12, 0.35), (5.04, 0.09, 0.25),
        (6.35, 0.07, 0.18), (8.0, 0.05, 0.12)]),
    ('Zvon', 1.6, [  # untuned, Russian-style: flat hum, no octave relationships, long dissonant upper ring
        (0.46, 1.0, 0.8), (1.0, 0.7, 0.7), (1.29, 0.6, 0.8), (1.62, 0.45, 0.55), (2.13, 0.4, 0.9),
        (2.66, 0.32, 0.6), (3.18, 0.28, 0.55), (3.74, 0.24, 0.5), (4.61, 0.18, 0.4), (5.82, 0.14, 0.32),
        (7.15, 0.1, 0.25), (8.9, 0.07, 0.18)]),
    ('Temple', 2.5, [  # temple-style: dominant low partials, slow wide beating, dark
        (0.5, 1.0, 1.0), (1.0, 0.8, 0.8), (1.41, 0.55, 0.55), (1.87, 0.45, 0.5), (2.36, 0.35, 0.45),
        (2.91, 0.28, 0.38), (3.48, 0.22, 0.3), (4.11, 0.18, 0.25), (4.82, 0.14, 0.2), (5.6, 0.11, 0.15),
        (6.43, 0.08, 0.12), (7.35, 0.06, 0.09)]),
    ('Handbell', 0.5, [  # fundamental plus a tuned twelfth, then sparse inharmonic partials
        (1.0, 1.0, 1.0), (3.0, 0.6, 0.7), (5.08, 0.3, 0.3), (6.94, 0.22, 0.25), (7.62, 0.2, 0.22),
        (8.9, 0.15, 0.18), (10.2, 0.12, 0.14), (11.7, 0.1, 0.12), (13.4, 0.08, 0.1), (15.0, 0.06, 0.08),
        (16.8, 0.05, 0.06), (18.9, 0.04, 0.05)]),
    ('Tubular', 0.3, [  # free-free tube: modes ~ (2n+1)^2; the strike note is an octave below mode 4
        (0.222, 1.0, 0.12), (0.617, 1.0, 0.3), (1.21, 0.9, 0.6), (2.0, 0.8, 1.0), (2.99, 0.6, 0.9),
        (4.17, 0.45, 0.7), (5.56, 0.35, 0.5), (7.14, 0.25, 0.35), (8.91, 0.18, 0.25), (10.89, 0.12, 0.18),
        (13.06, 0.09, 0.12), (15.43, 0.06, 0.08)]),
]

PARAMS = [
    # name, default, min, max
    ('prof', 0, 0, 5),
    ('tr', 0, -36, 24),
    ('decay', 20, 0.5, 60),
    ('stretch', 0, -1, 1),
    ('warble', 0.4, 0, 1),
    ('l0', 1, 0, 2), ('l1', 1, 0, 2), ('l2', 1, 0, 2), ('l3', 1, 0, 2), ('l4', 1, 0, 2), ('l5', 1, 0, 2),
    ('taper', 0.4, 0, 1),
    ('bloom', 0.25, 0, 1),
    ('hard', 0.55, 0, 1),
    ('clang', 0.3, 0, 1),
    ('velsens', 0.7, 0, 1),
    ('swrate', 0.4, 0.05, 2),
    ('depth', 0, 0, 1),
    ('toll', 0, 0, 1),
    ('tower', 0.45, 0, 1),
    ('dstn', 0.2, 0, 1),
    ('width', 0.6, 0, 1),
    ('outdb', -6, -70, 6),
] + [p for v in range(1, VOICES + 1) for p in [
    (f'n{v}', 130.81, 8, 12000),     # strike-note frequency (Hz) for the next strike
    (f'v{v}', 0.8, 0, 1),            # velocity
    (f's{v}', 0, 0, 1000000),        # strike counter: any change strikes
    (f'g{v}', 0, 0, 1),              # gate (key or pedal held): Toll keeps re-striking while it is up
]]

# Tower FDN line lengths (seconds at Tower size 1) and allpass diffusers.
FDN = [0.0437, 0.0519, 0.0623, 0.0711, 0.0839, 0.0973, 0.1091, 0.1247]
AP = [0.0047, 0.0061, 0.0083, 0.0113]
TOWER_SIZE = (0.6, 1.2)          # size = 0.6 + 1.2 * Tower
FDN_LEN = int(MAX_SR * (max(FDN) * sum(TOWER_SIZE) + 0.002)) + 1000
AP_LEN = int(MAX_SR * max(AP) * sum(TOWER_SIZE)) + 600
ECHO_MAX = 0.72                  # far echo: 0.12 + 0.6 * Distance seconds
PRE_MAX = 0.08


def chain(var, values, fmt='{}'):
    """Nested ternary selecting values[i] by an integer-valued var."""
    s = fmt.format(values[-1])
    for i in range(len(values) - 2, -1, -1):
        s = f'{var} < {i + 1} ? {fmt.format(values[i])} : ({s})'
    return s


def per_voice(name):
    return chain('vi', [f'{name}{v}' for v in range(1, VOICES + 1)])


def voice_block(v):
    i, det = v - 1, SWING_DETUNE[v - 1]
    return f'''
// ---- voice {v}: strike, choke, swing, toll, clapper ----
fire{v} = 0;
fv{v} = 0;
chk{v} = 1;
if (s{v} != ls{v}) {{
    ls{v} = s{v};
    lv{v} = v{v};
    if (ev{v} > 0.0005 && abs(n{v} - vf{v}) > vf{v} * 0.001) {{
        ck{v} = cklen;
    }} else {{
        fire{v} = 1;
        fv{v} = v{v};
        vf{v} = n{v};
        ph{v} = 0;
        lastv = {i};
    }}
}}
if (ck{v} > 0) {{
    ck{v} = ck{v} - 1;
    chk{v} = ckk;
    if (ck{v} < 1) {{
        ck{v} = 0;
        fire{v} = 1;
        fv{v} = lv{v};
        vf{v} = n{v};
        ph{v} = 0;
        fr{v} = 1;
        lastv = {i};
    }}
}}
op{v} = ph{v};
ph{v} = wrap(ph{v} + swrate * {det} / samplerate, 0, 1);
if (toll > 0.5 && g{v} > 0.5 && fire{v} < 1 && ck{v} < 1 && vf{v} > 0) {{
    if (op{v} < 0.5 && ph{v} >= 0.5) {{
        fire{v} = 1;
        fv{v} = lv{v} * 0.82;
    }}
    if (ph{v} < op{v}) {{
        fire{v} = 1;
        fv{v} = lv{v} * 0.9;
    }}
}}
if (fire{v} > 0) {{
    va{v} = pow(mix(1, fv{v}, velsens), 1.5);
    pn{v} = max(2, samplerate * clen * (1.35 - 0.7 * fv{v}));
    pc{v} = 0;
    pa{v} = va{v} / (pn{v} * 0.63662);
    cn{v} = va{v} * clang * clang * cnorm;
    if (ev{v} < 0.003 || fr{v} > 0) {{
        age{v} = 0;
    }}
    fr{v} = 0;
}}
px{v} = pc{v} < pn{v} ? pa{v} * sin(pi * pc{v} / pn{v}) : 0;
pc{v} = min(pc{v} + 1, 10000000);
cx{v} = noise() * cn{v};
cn{v} = cn{v} > 0.0000001 ? cn{v} * cdk : 0;
age{v} = min(age{v} + 1, 100000000);
act{v} = ev{v} > 0.00001 || pc{v} < pn{v} || cn{v} > 0 || ck{v} > 0;
if (tick < 1) {{
    sw{v} = twopi * ph{v};
    amp{v} = 1 + depth * 0.35 * cos(sw{v});
    brt{v} = max(0.1, 1 + depth * 0.8 * cos(sw{v}));
    dop{v} = 1 - depth * 0.0025 * sin(sw{v});
}}'''


def genexpr():
    V = range(1, VOICES + 1)
    out = ['// Girardius: big bells. Generated by girardius/scripts/dsp.py -- do not edit, change the generator.',
           '// 4 voices x 12 partials x 2 (doublet) = 96 complex one-pole modes, clapper + clang excitation,',
           '// swing / toll, Distance (air, far echo), Tower (8-line Hadamard FDN), limiter, tanh ceiling 0.97.', '']
    out += [f'Param {n}({d}, min={lo}, max={hi});' for n, d, lo, hi in PARAMS]
    out += ['', f'Data ptab({len(PROFILES) * PARTIALS}, 4);', f'Data modes({MODES}, 8);',
            f'Data split({VOICES * PARTIALS}, 2);', 'Buffer view;']
    out += [f'Delay echo({int(MAX_SR * (ECHO_MAX + 0.03))});',
            f'Delay preL({int(MAX_SR * (PRE_MAX + 0.02))});', f'Delay preR({int(MAX_SR * (PRE_MAX + 0.02))});']
    out += [f'Delay ap{k}({AP_LEN});' for k in range(1, 5)]
    out += [f'Delay fdn{k}({FDN_LEN});' for k in range(1, 9)]
    hist = [('ready', 0), ('tick', 0), ('vtick', 0), ('lastv', 0), ('trr', 1), ('smT', 0.45), ('smD', 0.2),
            ('smW', 0.6), ('smOut', 0.5), ('akAir', 1), ('airL', 0), ('airR', 0), ('echL', 0), ('lenv', 0),
            ('lg', 1), ('lfo', 0), ('dmpk', 0.5)]
    hist += [(f'fh{k}', 0) for k in range(1, 9)] + [(f'fg{k}', 0.5) for k in range(1, 9)]
    for v in V:
        hist += [(f'vf{v}', 0), (f'ls{v}', 0), (f'lv{v}', 0.8), (f'pc{v}', 10000000), (f'pn{v}', 2), (f'pa{v}', 0),
                 (f'cn{v}', 0), (f'ck{v}', 0), (f'fr{v}', 0), (f'age{v}', 0), (f'ev{v}', 0), (f'ph{v}', 0),
                 (f'amp{v}', 1), (f'brt{v}', 1), (f'dop{v}', 1)]
    out += [f'History {n}({d});' for n, d in hist]

    # ---- once: profile tables, per-voice doublet splits ----
    out += ['', '// ---- once: partial tables (ratio, decay multiplier, gain) and each voice\'s doublet splits ----',
            'if (ready == 0) {']
    # Column 3 holds the profile's warble scale on every row of that profile. It used to be a top-level
    # ternary chain on prf; Live 11's gen~ (Max 8) hoists Param-only expressions out of the sample loop and
    # failed to compile that chain ("use of undeclared identifier 'cond_...'"), so it is a table read now.
    for p, (_, wsc, rows) in enumerate(PROFILES):
        for k, (r, dm, g) in enumerate(rows):
            row = p * PARTIALS + k
            out.append(f'    poke(ptab, {r}, {row}, 0); poke(ptab, {dm}, {row}, 1); poke(ptab, {g}, {row}, 2);'
                       f' poke(ptab, {wsc}, {row}, 3);')
    out += [f'    for (ii = 0; ii < {VOICES * PARTIALS}; ii += 1) {{',
            '        poke(split, 0.675 + 0.325 * noise(), ii, 0);',
            '        poke(split, halfpi * 0.5, ii, 1);',
            '    }',
            '    // Parameters survive a gen~ reset; the state does not. Never replay a strike.']
    out += [f'    ls{v} = s{v};' for v in V]
    out += ['    trr = exp2(tr / 12); smT = tower; smD = dstn; smW = width; smOut = dbtoa(outdb);', '}']

    out += ['''
// ---- smoothing and per-sample constants ----
slew = 1 - exp(-1 / (samplerate * 0.03));
slow = 1 - exp(-1 / (samplerate * 0.25));
trr += (exp2(tr / 12) - trr) * slew;
smT += (tower - smT) * slow;
smD += (dstn - smD) * slow;
smW += (width - smW) * slew;
smOut += (dbtoa(outdb) * (outdb > -69.5) - smOut) * slew;
nyq = samplerate * 0.45;
// Clapper contact: 6 ms (soft) .. 0.15 ms (hard), shorter for louder hits.
clen = mix(0.006, 0.00015, pow(hard, 0.7));
// Clang: a noise burst into the modes, weighted toward the upper partials, normalised to its length.
ctau = mix(0.014, 0.0025, hard);
cdk = exp(-1 / (samplerate * ctau));
cnorm = 2.5 * sqrt(1 / (samplerate * ctau));
// Choke: a voice retuned while ringing is damped to -60 dB over 4 ms before the new strike.
// No max() guard: a samplerate-only max() failed to compile in Live 11's gen~ (Max 8), and any real
// samplerate gives >= 88 samples here.
cklen = floor(samplerate * 0.004);
ckk = exp(-6.907755 / cklen);
tick = wrap(tick + 1, 0, ''' + str(REFRESH) + ''');''']
    out += [voice_block(v) for v in V]

    out += [f'''
// ---- 96 modes. Coefficients refresh every {REFRESH} samples and on every strike; silent voices are skipped. ----
upd = tick < 1 || {' || '.join(f'fire{v} > 0' for v in V)} || ready == 0;
prf = clamp(floor(prof + 0.5), 0, {len(PROFILES) - 1});
bt0 = bloom * bloom * 3;
oL = 0;
oR = 0;
{chr(10).join(f'o{v} = 0;' for v in V)}
for (i = 0; i < {MODES}; i += 1) {{
    vi = floor(i / {PARTIALS * 2});
    jj = i - vi * {PARTIALS * 2};
    kk = floor(jj / 2);
    dbl = jj - kk * 2;
    von = {per_voice('act')};
    if (von > 0) {{
        if (upd) {{
            mf = {per_voice('fire')};
            mvf = {per_voice('vf')};
            mag = {per_voice('age')};
            mamp = {per_voice('amp')};
            mbrt = {per_voice('brt')};
            mdop = {per_voice('dop')};
            mpos = {chain('vi', VPOS)};
            row = prf * {PARTIALS} + kk;
            r0 = peek(ptab, row, 0);
            rat = r0 * pow(r0, stretch * 0.25);
            grp = min(kk, 5);
            lvl = {chain('grp', ['l0', 'l1', 'l2', 'l3', 'l4', 'l5'])};
            bw = {chain('grp', GROUP_BLOOM)};
            btm = bt0 * bw;
            bg = btm > 0.002 ? 1 - exp(0 - mag / (btm * samplerate)) : 1;
            srow = vi * {PARTIALS} + kk;
            cents = (dbl < 1 ? -0.5 : 0.5) * warble * warble * 14 * peek(ptab, row, 3) * peek(split, srow, 0);
            hz = mvf * trr * rat * mdop * exp2(cents / 1200);
            tsec = decay * peek(ptab, row, 1) / (1 + taper * max(0, log2(rat * 2)));
            gg = peek(ptab, row, 2) * lvl * bg * mamp * (rat > 1.7 ? mbrt : 1) * (hz < nyq && hz > 20);
            wv = twopi * clamp(hz, 0, nyq) / samplerate;
            rad = exp(-6.907755 / (samplerate * max(tsec, 0.02)));
            poke(modes, rad * cos(wv), i, 2);
            poke(modes, rad * sin(wv), i, 3);
            mpan = clamp(0.5 + 0.5 * smW * (mpos + (dbl < 1 ? -0.3 : 0.3)), 0, 1);
            poke(modes, gg * cos(mpan * halfpi), i, 4);
            poke(modes, gg * sin(mpan * halfpi), i, 5);
            if (mf > 0) {{
                // Where the clapper lands decides how a doublet's two modes share the energy.
                if (dbl < 1) {{
                    poke(split, (noise() * 0.5 + 0.5) * halfpi, srow, 1);
                }}
                th = peek(split, srow, 1);
                wp = dbl < 1 ? cos(th) : sin(th);
                poke(modes, wp, i, 6);
                poke(modes, wp * min(rat * 0.5, 3), i, 7);
            }}
        }}
        xa = {per_voice('px')};
        xc = {per_voice('cx')};
        cf = {per_voice('chk')};
        re = peek(modes, i, 0);
        im = peek(modes, i, 1);
        co = peek(modes, i, 2);
        si = peek(modes, i, 3);
        nre = (co * re - si * im) * cf + xa * peek(modes, i, 6) + xc * peek(modes, i, 7);
        nim = (si * re + co * im) * cf;
        poke(modes, fixdenorm(nre), i, 0);
        poke(modes, fixdenorm(nim), i, 1);
        yl = nim * peek(modes, i, 4);
        yr = nim * peek(modes, i, 5);
        oL += yl;
        oR += yr;
{chr(10).join(f'        o{v} += vi > {v - 1.5} && vi < {v - 0.5} ? yl + yr : 0;' for v in V)}
    }}
}}
ea = 1 - exp(-1 / (samplerate * 0.003));
er = 1 - exp(-1 / (samplerate * 0.3));
{chr(10).join(f'ev{v} = fixdenorm(ev{v} + (abs(o{v}) - ev{v}) * (abs(o{v}) > ev{v} ? ea : er));' for v in V)}''']

    fdn_reads = []
    for k, t in enumerate(FDN, 1):
        sgn = ['+', '-', '+ 0.7 *', '- 0.7 *'][(k - 1) % 4]
        fdn_reads.append(f'r{k} = fdn{k}.read(clamp({t} * sz * samplerate {sgn} wob, 2, {FDN_LEN - 10}), interp="linear");')
    gains = '\n'.join(f'    fg{k} = pow(10, -3 * {t} * sz / rt);' for k, t in enumerate(FDN, 1))
    out += [f'''
// ---- Distance: air loss on the direct sound, dry level, a far echo off the valley ----
dryL = oL * 0.45;
dryR = oR * 0.45;
sz = {TOWER_SIZE[0]} + {TOWER_SIZE[1]} * smT;
if (tick < 1) {{
    akAir = 1 - exp(-twopi * min(nyq, 18000 * exp(-2.5 * smD)) / samplerate);
    rt = 1.5 + 22 * smT * smT;
{gains}
    dmpk = 1 - exp(-twopi * min(nyq, 7000 - 4000 * smT) / samplerate);
}}
airL += (dryL - airL) * akAir;
airR += (dryR - airR) * akAir;
dg = 1 / (1 + 4 * smD * smD);
ecr = echo.read(clamp((0.12 + 0.6 * smD) * samplerate, 1, {int(MAX_SR * (ECHO_MAX + 0.03)) - 10}), interp="linear");
echL += (ecr - echL) * akAir * 0.5;
echo.write(fixdenorm((airL + airR) * 0.5 + echL * 0.35 * smD));
eg = 0.3 * smD;

// ---- Tower: pre-delay, two allpass diffusers per side, 8-line Hadamard FDN, damped and slowly modulated ----
pd = clamp((0.01 + 0.07 * smD) * samplerate, 1, {int(MAX_SR * (PRE_MAX + 0.02)) - 10});
qL = preL.read(pd);
qR = preR.read(pd);
preL.write(airL);
preR.write(airR);
apv = ap1.read(clamp({AP[0]} * sz * samplerate, 1, {AP_LEN - 10}));
apw = qL + 0.6 * apv;
ap1.write(fixdenorm(apw));
qL = apv - 0.6 * apw;
apv = ap2.read(clamp({AP[2]} * sz * samplerate, 1, {AP_LEN - 10}));
apw = qL + 0.6 * apv;
ap2.write(fixdenorm(apw));
qL = apv - 0.6 * apw;
apv = ap3.read(clamp({AP[1]} * sz * samplerate, 1, {AP_LEN - 10}));
apw = qR + 0.6 * apv;
ap3.write(fixdenorm(apw));
qR = apv - 0.6 * apw;
apv = ap4.read(clamp({AP[3]} * sz * samplerate, 1, {AP_LEN - 10}));
apw = qR + 0.6 * apv;
ap4.write(fixdenorm(apw));
qR = apv - 0.6 * apw;
lfo = wrap(lfo + 0.11 / samplerate, 0, 1);
wob = sin(lfo * twopi) * 0.0005 * samplerate;
{chr(10).join(fdn_reads)}
{chr(10).join(f'fh{k} += (r{k} - fh{k}) * dmpk;' for k in range(1, 9))}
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
wet = (0.15 + 0.55 * smT) * (0.7 + 0.6 * smD);
mixL = dcblock(airL * dg + echL * eg + revL * wet) * smOut;
mixR = dcblock(airR * dg + echL * eg * 0.9 + revR * wet) * smOut;

// ---- limiter (peak, 1 ms attack, 300 ms release) then a hard tanh ceiling at 0.97 ----
pk = max(abs(mixL), abs(mixR));
lenv = pk > lenv ? pk : fixdenorm(lenv * exp(-1 / (samplerate * 0.4)));
lt = lenv > 0.9 ? 0.9 / lenv : 1;
lg += (lt - lg) * (lt < lg ? 1 - exp(-1 / (samplerate * 0.001)) : 1 - exp(-1 / (samplerate * 0.3)));
out1 = 0.97 * tanh(mixL * lg / 0.97);
out2 = 0.97 * tanh(mixR * lg / 0.97);

// ---- display state for the face (every 64 samples) ----
vtick = wrap(vtick + 1, 0, 64);
if (vtick < 1 && dim(view) >= 64) {{
{chr(10).join(f'    poke(view, ev{v}, {v - 1}, 0); poke(view, vf{v} * trr, {v + 3}, 0); poke(view, ph{v}, {v + 7}, 0); poke(view, g{v}, {v + 13}, 0);' for v in V)}
    poke(view, lastv, 12, 0);
    poke(view, lg, 13, 0);
    for (m = 0; m < {PARTIALS}; m += 1) {{
        ia = lastv * {PARTIALS * 2} + m * 2;
        ra = peek(modes, ia, 0);
        ima = peek(modes, ia, 1);
        rb = peek(modes, ia + 1, 0);
        imb = peek(modes, ia + 1, 1);
        aa = sqrt(ra * ra + ima * ima) * (peek(modes, ia, 4) + peek(modes, ia, 5));
        ab = sqrt(rb * rb + imb * imb) * (peek(modes, ia + 1, 4) + peek(modes, ia + 1, 5));
        poke(view, aa + ab, 20 + m, 0);
        rm = peek(ptab, prf * {PARTIALS} + m, 0);
        poke(view, rm * pow(rm, stretch * 0.25), 32 + m, 0);
    }}
}}
ready = 1;
''']
    return '\n'.join(out)


if __name__ == '__main__':
    print(genexpr())
