"""Moirai DSP: generates the GenExpr for the gen~ codebox.

Three identical tape loops (the fates Clotho, Lachesis, Atropos) are written out from one template,
so the engine lives here instead of a hand-written src/*.genexpr. The output has no GenExpr functions
(tests/harness.cjs translates it mechanically) and every value carried from one sample to the next is
a History.

    python3 scripts/dsp.py            # print the GenExpr
    build.py writes it to device/moirai.genexpr and embeds it in the gen~ codebox

One fate, one sample:
    source head  : reads its own window of the shared sample (Position / Window / Scan / Spray), or the
                   live input
    tape read    : one head on a loop of tape (a region of a 64 s stereo buffer~); 4-point Hermite with
                   indices wrapped at the loop length; read *before* the write, so the head plays the
                   last pass
    write        : sound-on-sound at the same head: tape' = sat(Persist * aged(tape) + 0.5 * (Intake * source
                   + sends)). The head moves at a fractional speed; every integer tape index it crosses is
                   written once (box-averaged input below 1x, interpolated above), so Persist is applied
                   once per index per pass at any speed and nothing is written while the tape is stopped
    shears       : at each Cut boundary of travel, with probability Shear: Jump / Stutter / Reverse / Drop
    output       : Tone tilt -> Level -> Pan; sends to the other fates are taken here, pre-fader
Sum of fates + Dry (the intake signals) -> Width -> Output -> dc block -> limiter -> tanh ceiling 0.97.

Bounds: every tape write passes through sat(), unity small-signal gain, |sat| <= 2 / (g (1 - tanh(b)^2))
(<= 1 at Drive 0). Persist <= 1, so a fate on its own never grows. Through the sends (pre-fader, x2
tape make-up, x sqrt(g) drive make-up) a ring can exceed unity loop gain; it is then held by the same
sat() on every write, so tape content stays bounded, and the output has the limiter and the ceiling.
"""

# Prefixes carry an underscore so no fate variable can collide with a global (l + env = lenv, ...).
FATES = [('c_', 1, 'Clotho'), ('l_', 2, 'Lachesis'), ('a_', 3, 'Atropos')]
REFRESH = 16              # control-rate tick (mod sources, coefficients), samples
TAPE_MS = 64000           # buffer~ size per fate
HEADROOM = 0.5            # tape is written at -6 dB and read back at +6 dB
VIEW = 256                # display buffer: 3 x 16 fate fields, globals at 48.., 3 x 64 overview bins at 64..
MAX_CROSS = 6             # integer tape indices a head can cross in one sample (|speed| <= 4.5)

LFOS = 3                  # shared modulators (shape / rate / drift), decoupled from the fates
SLOTS = 4                 # mod slots per fate
MOD_SOURCES = ['None', 'LFO 1', 'LFO 2', 'LFO 3', 'Env C', 'Env L', 'Env A', 'Velocity', 'Mod Wheel', 'Note']
MOD_DESTS = ['None', 'Speed', 'Length', 'Position', 'Window', 'Scan', 'Persist', 'Intake', 'Drive', 'Age',
             'Shear', 'Level', 'Pan', 'Sends']
SHAPES = ['Sine', 'Triangle', 'Saw', 'Square', 'S&H', 'Smooth']
SHEAR_MODES = ['Jump', 'Stutter', 'Reverse', 'Drop', 'Any']

# Per-fate engine parameters: suffix, default per fate (c, l, a), min, max. Gen names are prefix + suffix.
FATE_PARAMS = [
    ('spd', (1, 1, 1), -16, 16),             # effective speed from the controller (quantize, key, sign)
    ('len', (4000, 4000, 4000), 20, 60000),  # loop length, ms (the controller resolves Sync)
    ('per', (0.7, 0.7, 0.7), 0, 1),          # Persist: share of the old tape kept per pass while recording
    ('lvl', (-12, -12, -12), -70, 6),            # Level, dB
    ('rec', (1, 1, 1), 0, 1),                 # recording (controller: Rec toggle, or a held key in Gate)
    ('stop', (0, 0, 0), 0, 1),
    ('mute', (0, 0, 0), 0, 1),
    ('clr', (0, 0, 0), 0, 1000000),           # Clear press counter
    ('pos', (0, 0, 0), 0, 1),           # source window position
    ('win', (4000, 4000, 4000), 10, 120000),  # source window, ms
    ('scan', (0, 0, 0), -2, 2),             # window drift through the file, x realtime
    ('spray', (0, 0, 0), 0, 1),
    ('intk', (1, 1, 1), 0, 1),                # Intake: source level onto the tape
    ('iner', (0.4, 0.4, 0.4), 0, 5),          # Inertia, s for one unit of speed
    ('pan', (0, 0, 0), -1, 1),
    ('wow', (0.15, 0.15, 0.15), 0, 1),
    ('flut', (0.1, 0.1, 0.1), 0, 1),
    ('drv', (0.15, 0.15, 0.15), 0, 1),
    ('age', (0.1, 0.1, 0.1), 0, 1),
    ('tone', (0, 0, 0), -1, 1),
    ('shr', (0, 0, 0), 0, 1),
    ('cut', (0.125, 0.125, 0.125), 0.015625, 1),   # fragment, share of the loop
    ('smod', (4, 4, 4), 0, 4),
    ('pmd', (0, 0, 0), -1, 1),                # Pos Mod depth (the strip's dedicated Position modulation)
    ('pml', (0, 0, 0), 0, LFOS - 1),          # Pos Mod LFO
] + [p for s in range(1, SLOTS + 1) for p in [
    (f'm{s}s', (0, 0, 0), 0, len(MOD_SOURCES) - 1),
    (f'm{s}d', (0, 0, 0), 0, len(MOD_DESTS) - 1),
    (f'm{s}a', (0, 0, 0), -1, 1),
]]

# All nine from -> to pairs. The diagonal is a fate's playback (after Tone and make-up) fed back into its own
# write input on top of Persist: coloured, and able to push the loop into its own saturation.
SEND_PAIRS = [(a, b) for a in 'cla' for b in 'cla']
SEND_DEFAULTS = {('c', 'l'): 0.7, ('l', 'a'): 0.6}

GLOBAL_PARAMS = [
    ('srcmode', 0, 0, 1),        # 0 sample, 1 live input
    ('srcok', 0, 0, 1),          # sample loaded
    ('srcsr', 0, 0, 768000),     # the file's sample rate; 0 = unknown, play at the device rate
    ('srcch', 2, 1, 64),
    ('dry', -12, -70, 0),        # dB, the intake signals straight to the output
    ('weave', 1, 0, 1),
    ('width', 1, 0, 2),
    ('outdb', -3, -70, 6),
    ('rwd', 0, 0, 1000000),      # Rewind press counter
    ('vel', 0.8, 0, 1),
    ('mw', 0, 0, 1),
    ('note', 0, -1, 1),
] + [p for k, (r, sh, d) in enumerate([(0.1, 0, 0), (0.15, 0, 1), (0.23, 1, 0)], 1) for p in [
    (f'o{k}r', r, 0.01, 20),     # LFO k rate, Hz
    (f'o{k}s', sh, 0, 5),        # LFO k shape (SHAPES)
    (f'o{k}d', d, 0, 1),         # LFO k drift: 0 = the shape, 1 = a smooth random walk at the same rate
]] + [(f's{a}{b}', SEND_DEFAULTS.get((a, b), 0), 0, 1) for a, b in SEND_PAIRS]


def params():
    """All gen Params: (name, default, min, max)."""
    out = []
    for f, n, _ in FATES:
        for suf, d, lo, hi in FATE_PARAMS:
            out.append((f + suf, d[n - 1], lo, hi))
    return out + GLOBAL_PARAMS


def chain(var, values):
    """Nested ternary selecting values[i] by an integer-valued var."""
    s = str(values[-1])
    for i in range(len(values) - 2, -1, -1):
        s = f'{var} < {i + 0.5} ? {values[i]} : ({s})'
    return s


def T(text, f, n):
    """Fate template: @ -> fate prefix, # -> tape index."""
    return text.replace('@', f).replace('#', str(n))


def hermite(buf, ch, f):
    y = [f'peek({buf}, {f}i{k}, {ch})' for k in range(4)]
    return (f'(((0.5 * ({y[3]} - {y[0]}) + 1.5 * ({y[1]} - {y[2]})) * {f}fr + ({y[0]} - 2.5 * {y[1]} + 2 * {y[2]} - 0.5 * {y[3]})) * {f}fr'
            f' + 0.5 * ({y[2]} - {y[0]})) * {f}fr + {y[1]}')


HIST = ['h', 'v', 'Ls', 'srl', 'stw', 'sca', 'acL', 'acR', 'acn', 'piL', 'piR', 'dcxL', 'dcyL', 'dcxR', 'dcyR',
        'agL', 'agR', 'dgn', 'dtt', 'dtg', 'jg', 'jrq', 'jtg', 'trv', 'stc', 'dmul', 'drp', 'drg', 'fl',
        'wp1', 'wp2', 'fp1', 'fp2', 'env', 'ha', 'hb', 'act', 'xf', 'lpos',
        'mSpd', 'mLen', 'mPos', 'mWin', 'mScan', 'mPer', 'mInt', 'mDrv', 'mAge', 'mShr', 'mLvl', 'mPan', 'mSnd',
        'sPer', 'sInt', 'sDrv', 'sAge', 'sWow', 'sFlut', 'sLvl', 'sPan', 'sSnd', 'tlL', 'tlR', 'tgl', 'tgh',
        'lclr', 'cgt', 'cgg', 'rg', 'dg', 'db', 'dmk', 'agk', 'lead', 'jmp', 'jfl', 'jdir', 'nsrc', 'nst', 'scw']
HIST_INIT = {'jg': 1, 'drg': 1, 'drp': 1, 'dmul': 1, 'cgg': 1, 'dgn': 1, 'dtg': 1, 'dg': 1, 'dmk': 1, 'tgl': 1,
             'tgh': 1, 'Ls': 4096, 'agk': 1, 'lead': 3, 'jdir': 1, 'xf': 1}


def genexpr():
    out = ['// Moirai: three tape loops (Clotho, Lachesis, Atropos) spun from one sample. Generated by',
           '// moirai/scripts/dsp.py -- do not edit, change the generator. Sound-on-sound at a varispeed head,',
           '// wear (Drive, Age), Shears, cross-feeding sends, per-fate modulation, limiter, tanh ceiling 0.97.', '']
    out += [f'Param {n}({d}, min={lo}, max={hi});' for n, d, lo, hi in params()]
    out += ['', 'Buffer src;', 'Buffer view;'] + [f'Buffer tp{n};' for _, n, _ in FATES]
    hist = [('ready', 0), ('lsr', 0), ('tick', 0), ('vtick', 0), ('lrwd', 0),
            ('sk', 0.001), ('lk', 0.001), ('rk', 0.004), ('jstep', 0.01), ('dk', 0.005), ('tonek', 0.1),
            ('envA', 0.004), ('envR', 0.0001), ('sDry', 0.25), ('sOut', 0.7), ('sWid', 1), ('sWeave', 1),
            ('lenv', 0), ('lg', 1), ('fOut', 0), ('fIn', 0), ('gnan', 0)]
    for k in range(1, LFOS + 1):
        hist += [(f'o{k}_{x}', 0) for x in ('p', 'v', 'h', 'm', 't', 'g', 'a', 'b')]
    hist += [(f'ss{a}{b}', 0) for a, b in SEND_PAIRS]
    for f, n, _ in FATES:
        hist += [(f + k, HIST_INIT.get(k, 0)) for k in HIST]
    out += [f'History {n}({d});' for n, d in hist]

    # ---- once + sample-rate constants ----
    once = []
    for f, n, _ in FATES:
        once.append(T('''    @Ls = max(64, min(@len * 0.001 * samplerate, dim(tp#) - 8));
    @v = @stop > 0.5 ? 0 : clamp(@spd, -4, 4);
    @sPer = @per; @sInt = @intk; @sDrv = @drv; @sAge = @age; @sWow = @wow; @sFlut = @flut;
    @sLvl = dbtoa(@lvl) * (@lvl > -69.5) * (1 - @mute); @sPan = @pan; @sSnd = 1;
    @rg = @rec;
    @lclr = @clr;
    @lpos = @pos;
    @wp1 = 0.31 * #; @wp2 = 0.17 * #; @fp1 = 0.23 * #; @fp2 = 0.41 * #;''', f, n))
    out += ['''
// ---- once: smoothers start at the parameter values; button counters are never replayed ----
if (ready == 0) {
''' + '\n'.join(once) + '''
    sDry = dbtoa(dry) * (dry > -69.5); sOut = dbtoa(outdb) * (outdb > -69.5); sWid = width; sWeave = weave;
''' + '\n'.join(f'    ss{a}{b} = s{a}{b};' for a, b in SEND_PAIRS) + '''
    lrwd = rwd;
}
// ---- sample-rate constants (recomputed on a rate change) ----
if (samplerate != lsr) {
    lsr = samplerate;
    sk = 1 - exp(-1 / (samplerate * 0.03));
    lk = 1 - exp(-1 / (samplerate * 0.02));
    rk = 1 - exp(-1 / (samplerate * 0.005));
    dk = 1 - exp(-1 / (samplerate * 0.003));
    jstep = 1 / (samplerate * 0.002);
    tonek = 1 - exp(-twopi * 800 / samplerate);
    envA = 1 - exp(-1 / (samplerate * 0.005));
    envR = 1 - exp(-1 / (samplerate * 0.15));
}
nyq = samplerate * 0.45;
srcN = srcok > 0.5 ? dim(src) : 0;
srcrate = srcsr > 0 ? srcsr : samplerate;
sratio = srcrate / samplerate;
rwdg = 0;
if (rwd != lrwd) {
    lrwd = rwd;
    rwdg = 1;
}
tick = wrap(tick + 1, 0, ''' + str(REFRESH) + ''');''']

    # ---- control-rate tick: mod sources, then slot routing, then coefficients ----
    srcs = []
    for k in range(1, LFOS + 1):
        o = f'o{k}_'
        shapes = [f'sin({o}p * twopi)', f'1 - 4 * abs({o}p - 0.5)', f'2 * {o}p - 1', f'({o}p < 0.5 ? 1 : -1)', f'{o}h', f'{o}m']
        srcs.append(f'''    // LFO {k}: shape at Rate, blended by Drift toward a smooth random walk at the same rate
    {o}po = {o}p;
    {o}p = wrap({o}p + o{k}r * {REFRESH} / samplerate, 0, 1);
    if ({o}p < {o}po) {{
        {o}h = noise();
    }}
    {o}m += ({o}h - {o}m) * min(1, o{k}r * {REFRESH * 4} / samplerate);
    {o}sh = {chain(f'o{k}s', shapes)};
    {o}t = {o}t - {REFRESH};
    if ({o}t <= 0) {{
        {o}t = samplerate / o{k}r * (0.5 + (noise() * 0.5 + 0.5));
        {o}g = noise();
    }}
    {o}ka = min(1, 1 - exp(-{REFRESH * 3} * o{k}r / samplerate));
    {o}a += ({o}g - {o}a) * {o}ka;
    {o}b += ({o}a - {o}b) * {o}ka;
    {o}v = mix({o}sh, clamp({o}b * 1.6, -1, 1), o{k}d);''')
    srcvals = ['0', 'o1_v', 'o2_v', 'o3_v', 'min(1, c_env * 2)', 'min(1, l_env * 2)', 'min(1, a_env * 2)',
               'vel', 'mw', 'note']
    routes = []
    dest_names = ['', 'mSpd', 'mLen', 'mPos', 'mWin', 'mScan', 'mPer', 'mInt', 'mDrv', 'mAge', 'mShr', 'mLvl', 'mPan', 'mSnd']
    for f, n, _ in FATES:
        r = []
        for s in range(1, SLOTS + 1):
            r.append(f'    {f}q{s} = ({chain(f"{f}m{s}s", srcvals)}) * {f}m{s}a;')
        for k in range(1, len(dest_names)):
            terms = ' + '.join(f'{f}q{s} * (abs({f}m{s}d - {k}) < 0.5)' for s in range(1, SLOTS + 1))
            if dest_names[k] == 'mPos':
                terms += f' + {f}pmd * ({chain(f"{f}pml", ["o1_v", "o2_v", "o3_v"])})'
            r.append(f'    {f}{dest_names[k]} = {terms};')
        r.append(T('''    @tgl = dbtoa(-6 * @tone);
    @tgh = dbtoa(6 * @tone);
    @dg = 1 + 6 * @sDrv * @sDrv;
    @db = 0.25 * @sDrv;
    @dmk = sqrt(@dg);
    @agk = 1 - exp(-twopi * min(nyq, 20000 * exp2(-3.5 * @sAge)) / samplerate);''', f, n))
        routes.append('\n'.join(r))
    out += ['''
// ---- control rate (every ''' + str(REFRESH) + ''' samples): mod sources, slot routing, coefficients ----
if (tick < 1) {
''' + '\n'.join(srcs) + '\n' + '\n'.join(routes) + '''
}''']

    # ---- smoothing ----
    sm = []
    for f, n, _ in FATES:
        sm.append(T('''@sPer += (clamp(@per + @mPer, 0, 1) - @sPer) * sk;
@sInt += (clamp(@intk + @mInt, 0, 1) - @sInt) * sk;
@sDrv += (clamp(@drv + @mDrv, 0, 1) - @sDrv) * sk;
@sAge += (clamp(@age + @mAge, 0, 1) - @sAge) * sk;
@sWow += (@wow - @sWow) * sk;
@sFlut += (@flut - @sFlut) * sk;
@sLvl += (dbtoa(@lvl) * (@lvl > -69.5) * (1 - @mute) * clamp(1 + @mLvl, 0, 2) - @sLvl) * sk;
@sPan += (clamp(@pan + @mPan, -1, 1) - @sPan) * sk;
@sSnd += (clamp(1 + @mSnd, 0, 2) - @sSnd) * sk;''', f, n))
    out += ['\n// ---- smoothing (30 ms) ----\n' + '\n'.join(sm) + '\n' +
            'sDry += (dbtoa(dry) * (dry > -69.5) - sDry) * sk;\n'
            'sOut += (dbtoa(outdb) * (outdb > -69.5) - sOut) * sk;\n'
            'sWid += (width - sWid) * sk;\n'
            'sWeave += (weave - sWeave) * sk;\n' +
            '\n'.join(f'ss{a}{b} += (s{a}{b} - ss{a}{b}) * sk;' for a, b in SEND_PAIRS)]

    # ---- per fate: source head, motion, shears, read ----
    for f, n, name in FATES:
        out += [T(f'''
// ======== {name} (@, tape tp#) ========
// Source head: its own window of the shared sample. The window start follows Position (dial, Pos Mod, slots)
// continuously; Scan's drift is latched at each wrap. Two read heads at the file's own rate: when the active
// one is more than 20 ms (or half a window) from where it should be, the other starts there and they
// crossfade (30 ms, equal power). So Pos Mod is followed smoothly without bending the pitch, and the window
// loop itself is a crossfade.
@wl = clamp(@win * exp2(@mWin * 3) * 0.001 * srcrate, 32, max(32, srcN));
@sca = wrap(@sca + clamp(@scan + @mScan * 2, -4, 4) * sratio, 0, max(1, srcN));
@srl += sratio;
if (@srl >= @wl) {{
    @srl = @spray * (noise() * 0.5 + 0.5) * @wl * 0.9;
    @scw = @sca;
}}
if (rwdg > 0.5) {{
    @srl = 0;
    @sca = 0;
    @scw = 0;
}}
// Moving Position re-anchors the window: Scan's accumulated drift is dropped, so the dial means where it
// points (plus Pos Mod and the slots) until Scan walks it on again.
if (abs(@pos - @lpos) > 0.00001) {{
    @lpos = @pos;
    @sca = 0;
    @scw = 0;
}}
@sNn = max(1, srcN);
@ws = wrap(clamp(@pos + @mPos * 0.5, 0, 1) * srcN + @scw, 0, @sNn);
@pt = wrap(@ws + @srl, 0, @sNn);
@ha = wrap(@ha + sratio, 0, @sNn);
@hb = wrap(@hb + sratio, 0, @sNn);
@pa = @act < 0.5 ? @ha : @hb;
@dd = abs(@pt - @pa);
@dd = min(@dd, @sNn - @dd);
if (@xf >= 1 && @dd > min(0.02 * srcrate, @wl * 0.5)) {{
    if (@act < 0.5) {{
        @hb = @pt;
        @act = 1;
    }}
    else {{
        @ha = @pt;
        @act = 0;
    }}
    @xf = 0;
}}
@xf = min(1, @xf + 1 / (samplerate * min(0.03, max(0.002, @wl / srcrate * 0.25))));
@gin = sin(@xf * halfpi);
@gout = cos(@xf * halfpi);
@ga = @act < 0.5 ? @gin : @gout;
@gb = @act < 0.5 ? @gout : @gin;
@rp = @act < 0.5 ? @ha : @hb;
@gwn = 1;
@xL = 0;
@xR = 0;
if (srcmode > 0.5) {{
    @xL = in1;
    @xR = in2;
}}
else if (srcN > 32) {{
    @xL = sample(src, @ha, 0, index="samples", interp="cubic", boundmode="wrap") * @ga;
    @xR = srcch > 1.5 ? sample(src, @ha, 1, index="samples", interp="cubic", boundmode="wrap") * @ga : @xL;
    if (@xf < 1) {{
        @yL = sample(src, @hb, 0, index="samples", interp="cubic", boundmode="wrap") * @gb;
        @xL += @yL;
        @xR += srcch > 1.5 ? sample(src, @hb, 1, index="samples", interp="cubic", boundmode="wrap") * @gb : @yL;
    }}
    else if (@act > 0.5) {{
        @xL = sample(src, @hb, 0, index="samples", interp="cubic", boundmode="wrap");
        @xR = srcch > 1.5 ? sample(src, @hb, 1, index="samples", interp="cubic", boundmode="wrap") : @xL;
    }}
}}
// NaN guard on what comes in (a bad file or input must not poison the tape): counted for the display.
if (@xL != @xL || @xR != @xR) {{
    @xL = 0;
    @xR = 0;
    @nsrc = @nsrc + 1;
}}
// Loop length (20 ms smoothing; the head wraps at the new length, pitch is untouched).
@LsT = max(64, min(@len * exp2(@mLen * 2) * 0.001 * samplerate, dim(tp#) - 8));
@Ls += (@LsT - @Ls) * lk;
@Li = max(64, floor(@Ls));

// Motor: linear slew at one speed unit per Inertia; Stop brakes to 0.
@vt = @stop > 0.5 ? 0 : clamp(@spd * exp2(@mSpd * 2), -4, 4);
@vst = 1 / (max(0.005, @iner) * samplerate);
@v = @v + clamp(@vt - @v, 0 - @vst, @vst);
// Wow (two slow sines) and flutter (two fast ones), per fate rates so the three never lock.
@wp1 = wrap(@wp1 + (0.55 + 0.04 * #) / samplerate, 0, 1);
@wp2 = wrap(@wp2 + (1.37 + 0.07 * #) / samplerate, 0, 1);
@fp1 = wrap(@fp1 + (7.3 + 0.4 * #) / samplerate, 0, 1);
@fp2 = wrap(@fp2 + (11.9 + 0.6 * #) / samplerate, 0, 1);
@wob = @sWow * 0.02 * (0.7 * sin(@wp1 * twopi) + 0.3 * sin(@wp2 * twopi)) + @sFlut * 0.005 * (0.6 * sin(@fp1 * twopi) + 0.4 * sin(@fp2 * twopi));
@ve = clamp(@v * @dmul * (1 + @wob), -4.5, 4.5);

// Clear: dip the output, stop writing, the controller clears the buffer~ meanwhile (90 ms).
if (@clr != @lclr) {{
    @lclr = @clr;
    @cgt = 0.09 * samplerate;
}}
@cgt = max(0, @cgt - 1);
@cgg += ((@cgt > 0 ? 0 : 1) - @cgg) * rk;

// Shears: every Cut of travel, with probability Shear, Jump / Stutter / Reverse / Drop (Any picks one).
@cutS = max(64, @Li * @cut);
@trv = min(@trv + abs(@ve), @cutS * 2);
if (@trv >= @cutS) {{
    @trv = @trv - @cutS;
    if (@dmul < 0) {{
        @jfl = 1;
        @jdir = 1;
        @jrq = 1;
    }}
    @drp = 1;
    @hd = @ve >= 0 ? 1 : -1;
    if (@stc > 0.5) {{
        @stc = @stc - 1;
        @jtg = wrap(@h - @cutS * @hd, 0, @Li);
        @jmp = 1;
        @jrq = 1;
        @fl = 1;
    }}
    else if (noise() * 0.5 + 0.5 < clamp(@shr + @mShr, 0, 1)) {{
        @md = @smod > 3.5 ? floor((noise() * 0.5 + 0.5) * 3.999) : @smod;
        @fl = 1;
        if (@md < 0.5) {{
            @jtg = wrap(floor((noise() * 0.5 + 0.5) * @Li / @cutS) * @cutS, 0, @Li);
            @jmp = 1;
            @jrq = 1;
        }}
        else if (@md < 1.5) {{
            @stc = floor((noise() * 0.5 + 0.5) * 6);
            @jtg = wrap(@h - @cutS * @hd, 0, @Li);
            @jmp = 1;
            @jrq = 1;
        }}
        else if (@md < 2.5) {{
            @jfl = 1;
            @jdir = -1;
            @jrq = 1;
        }}
        else {{
            @drp = 0;
        }}
    }}
}}
if (rwdg > 0.5) {{
    @jtg = 0;
    @jmp = 1;
    @jfl = 1;
    @jdir = 1;
    @jrq = 1;
    @stc = 0;
    @drp = 1;
    @trv = 0;
}}
// Jumps and reversals fade out over 2 ms, move the head or flip its direction at zero, fade back in
// (play and record both: a punch-out and punch-in, so the tape is crossfaded rather than spliced).
if (@jrq > 0.5) {{
    @jg = max(0, @jg - jstep);
    if (@jg <= 0) {{
        if (@jmp > 0.5) {{
            @h = @jtg;
        }}
        if (@jfl > 0.5) {{
            @dmul = @jdir;
        }}
        @jmp = 0;
        @jfl = 0;
        @jrq = 0;
    }}
}}
else {{
    @jg = min(1, @jg + jstep);
}}
@drg += (@drp - @drg) * dk;
@fl = @fl * 0.9997;
@h = wrap(@h, 0, @Li);

// Age dropouts: segments of 5-65 ms, each a dropout with probability 8 % x Age^2.
@dtt = @dtt - 1;
if (@dtt <= 0) {{
    @dtt = samplerate * (0.005 + 0.06 * (noise() * 0.5 + 0.5));
    @dtg = (noise() * 0.5 + 0.5) < @sAge * @sAge * 0.08 ? 0.1 + 0.5 * (noise() * 0.5 + 0.5) : 1;
}}
@dgn += (@dtg - @dgn) * dk;

// Read at the head, before this sample's write: the read point leads the write point by 3 samples in
// the direction of travel, so the Hermite support (i1 - 1 .. i1 + 2) only ever holds the last pass.
// The lead slews through a reversal (2 ms) instead of jumping 6 samples.
@ldt = @ve >= 0 ? 3 : -3;
@lead = @lead + clamp(@ldt - @lead, 0 - 3000 / samplerate, 3000 / samplerate);
@hr = wrap(@h + @lead, 0, @Li);
@i1 = floor(@hr);
@fr = @hr - @i1;
@i0 = wrap(@i1 - 1, 0, @Li);
@i2 = wrap(@i1 + 1, 0, @Li);
@i3 = wrap(@i1 + 2, 0, @Li);
@rwL = {hermite('tp#', 0, '@')};
@rwR = {hermite('tp#', 1, '@')};
if (@rwL != @rwL || @rwR != @rwR) {{
    @rwL = 0;
    @rwR = 0;
    @nst = @nst + 1;
}}
@pg = @jg * @drg * @cgg * {1 / HEADROOM} * @dmk;
@pL = @rwL * @pg;
@pR = @rwR * @pg;
@tlL = fixdenorm(@tlL + (@pL - @tlL) * tonek);
@tlR = fixdenorm(@tlR + (@pR - @tlR) * tonek);
@oL = @tlL * @tgl + (@pL - @tlL) * @tgh;
@oR = @tlR * @tgl + (@pR - @tlR) * @tgh;
@lv = max(abs(@oL), abs(@oR));
@env = fixdenorm(@env + (@lv - @env) * (@lv > @env ? envA : envR));''', f, n)]

    # ---- writes (after every fate has read, so the sends carry this sample's playback) ----
    for f, n, name in FATES:
        sends = [(a, b) for a, b in SEND_PAIRS if b == f[0]]
        sL = ' + '.join(f'ss{a}{b} * {a}_sSnd * {a}_oL' for a, b in sends)
        sR = ' + '.join(f'ss{a}{b} * {a}_sSnd * {a}_oR' for a, b in sends)
        out += [T(f'''
// ======== {name}: write (sound-on-sound at the head) and advance ========
@wiL = (@sInt * @xL + sWeave * ({sL})) * {HEADROOM};
@wiR = (@sInt * @xR + sWeave * ({sR})) * {HEADROOM};
// A jump punches out and back in: the write crossfades with what is on the tape, so neither the place
// the head left nor the place it lands gets a step.
@wg = @rg * @jg;
@rg += ((@rec > 0.5 && @cgt <= 0 ? 1 : 0) - @rg) * rk;
@a0 = @h;
@b0 = @h + @ve;
@fa = floor(@a0);
@fb = floor(@b0);
@nx = min({MAX_CROSS}, abs(@fb - @fa));
@dst = @b0 - @a0;
@slow = abs(@dst) < 1;
@hiss = @sAge * @sAge * 0.002;
@ak = @agk;
@am = min(1, @sAge * 5);
@tb = tanh(@db);
@tn = 1 / (@dg * (1 - @tb * @tb));
if (@rg > 0.0001) {{
    if (@nx < 0.5) {{
        @acL += @wiL;
        @acR += @wiR;
        @acn += 1;
    }}
    for (@j = 0; @j < @nx; @j += 1) {{
        @k = @dst >= 0 ? @fa + 1 + @j : @fa - @j;
        @t = clamp((@k - @a0) / @dst, 0, 1);
        @ixL = @slow ? (@acL + @wiL) / (@acn + 1) : mix(@piL, @wiL, @t);
        @ixR = @slow ? (@acR + @wiR) / (@acn + 1) : mix(@piR, @wiR, @t);
        @kw = wrap(@k, 0, @Li);
        @woL = peek(tp#, @kw, 0);
        @woR = peek(tp#, @kw, 1);
        @agL = fixdenorm(@agL + (@woL * @dgn - @agL) * @ak);
        @agR = fixdenorm(@agR + (@woR * @dgn - @agR) * @ak);
        @olL = mix(@woL * @dgn, @agL, @am) * @sPer + @ixL + noise() * @hiss;
        @olR = mix(@woR * @dgn, @agR, @am) * @sPer + @ixR + noise() * @hiss;
        @stL = (tanh(@dg * @olL + @db) - @tb) * @tn;
        @stR = (tanh(@dg * @olR + @db) - @tb) * @tn;
        @yL = @woL + (@stL - @woL) * @wg;
        @yR = @woR + (@stR - @woR) * @wg;
        @dcyL = fixdenorm(@yL - @dcxL + 0.9999 * @dcyL);
        @dcxL = @yL;
        @dcyR = fixdenorm(@yR - @dcxR + 0.9999 * @dcyR);
        @dcxR = @yR;
        if (@dcyL != @dcyL || @dcyR != @dcyR) {{
            @dcyL = 0;
            @dcyR = 0;
            @dcxL = 0;
            @dcxR = 0;
            @agL = 0;
            @agR = 0;
            @nst = @nst + 1;
        }}
        poke(tp#, @dcyL, @kw, 0);
        poke(tp#, @dcyR, @kw, 1);
    }}
    if (@nx > 0.5) {{
        @acL = 0;
        @acR = 0;
        @acn = 0;
    }}
}}
@piL = @wiL;
@piR = @wiR;
@h = wrap(@b0, 0, @Li);
// NaN guard on the carried state (head, motor, filters, follower): reset and count.
if (@h != @h || @v != @v || @tlL != @tlL || @tlR != @tlR || @env != @env || @piL != @piL || @piR != @piR || @acL != @acL || @acR != @acR) {{
    @h = 0;
    @v = 0;
    @tlL = 0;
    @tlR = 0;
    @env = 0;
    @piL = 0;
    @piR = 0;
    @acL = 0;
    @acR = 0;
    @acn = 0;
    @nst = @nst + 1;
}}''', f, n)]

    # ---- mix, output ----
    fo = []
    for f, n, _ in FATES:
        fo.append(T('''@gl = min(1, 1 - @sPan) * @sLvl;
@gr = min(1, 1 + @sPan) * @sLvl;''', f, n))
    out += ['''
// ---- mix: fates (Level, Pan) + Dry (what is being spun) -> Width (M/S) -> Output ----
''' + '\n'.join(fo) + '''
dryL = (c_sInt * c_xL + l_sInt * l_xL + a_sInt * a_xL) * sDry;
dryR = (c_sInt * c_xR + l_sInt * l_xR + a_sInt * a_xR) * sDry;
smL = c_oL * c_gl + l_oL * l_gl + a_oL * a_gl + dryL;
smR = c_oR * c_gr + l_oR * l_gr + a_oR * a_gr + dryR;
fIn = fixdenorm(fIn + (max(abs(dryL), abs(dryR)) - fIn) * (max(abs(dryL), abs(dryR)) > fIn ? envA : envR));
if (smL != smL || smR != smR) {
    smL = 0;
    smR = 0;
    gnan = gnan + 1;
}
dmid = (smL + smR) * 0.5;
dside = (smL - smR) * 0.5 * sWid;
mixL = dcblock(dmid + dside) * sOut;
mixR = dcblock(dmid - dside) * sOut;

// ---- limiter (peak, 1 ms attack, 300 ms release) then a hard tanh ceiling at 0.97 ----
if (lenv != lenv || lg != lg || fIn != fIn) {
    lenv = 0;
    lg = 1;
    fIn = 0;
    gnan = gnan + 1;
}
pk = max(abs(mixL), abs(mixR));
lenv = pk > lenv ? pk : fixdenorm(lenv * exp(-1 / (samplerate * 0.4)));
lmt = lenv > 0.9 ? 0.9 / lenv : 1;
lg += (lmt - lg) * (lmt < lg ? 1 - exp(-1 / (samplerate * 0.001)) : 1 - exp(-1 / (samplerate * 0.3)));
out1 = 0.97 * tanh(mixL * lg / 0.97);
out2 = 0.97 * tanh(mixR * lg / 0.97);''']

    # ---- display ----
    ov, vw = [], []
    for f, n, _ in FATES:
        b = (n - 1) * 16
        ov.append(T(f'''    @ob = {64 + (n - 1) * 64} + min(63, floor(@h / @Li * 64));
    @oc = peek(view, @ob, 0);
    poke(view, @oc + (max(abs(@rwL), abs(@rwR)) * {1 / HEADROOM} - @oc) * 0.004, @ob, 0);''', f, n))
        vw.append(T(f'''    poke(view, @h / @Li, {b}, 0); poke(view, @Li / samplerate, {b + 1}, 0); poke(view, @ve, {b + 2}, 0);
    poke(view, @rg, {b + 3}, 0); poke(view, @env, {b + 4}, 0); poke(view, srcN > 0 ? @ws / srcN : 0, {b + 5}, 0);
    poke(view, srcN > 0 ? @wl / srcN : 0, {b + 6}, 0); poke(view, srcN > 0 ? @rp / srcN : 0, {b + 7}, 0);
    poke(view, @fl, {b + 8}, 0); poke(view, @sLvl, {b + 9}, 0); poke(view, @gwn, {b + 10}, 0);
    poke(view, @jg * @drg * @cgg, {b + 11}, 0); poke(view, @sPer, {b + 12}, 0); poke(view, @dmul, {b + 13}, 0);
    poke(view, @nsrc, {b + 14}, 0); poke(view, @nst, {b + 15}, 0);''', f, n))
    out += ['''
// ---- display state: overview of each tape as its head passes (every sample), the rest every 64 ----
fOut = fixdenorm(fOut + (max(abs(out1), abs(out2)) - fOut) * (max(abs(out1), abs(out2)) > fOut ? envA : envR));
if (dim(view) >= ''' + str(VIEW) + ''') {
''' + '\n'.join(ov) + '''
}
vtick = wrap(vtick + 1, 0, 64);
if (vtick < 1 && dim(view) >= ''' + str(VIEW) + ''') {
''' + '\n'.join(vw) + '''
    poke(view, srcN, 48, 0); poke(view, srcmode, 49, 0); poke(view, lg, 50, 0); poke(view, fOut, 51, 0);
    poke(view, gnan, 52, 0); poke(view, fIn, 53, 0); poke(view, srcok, 54, 0);
    poke(view, o1_v, 56, 0); poke(view, o2_v, 57, 0); poke(view, o3_v, 58, 0);
    poke(view, c_srl / c_wl, 59, 0); poke(view, l_srl / l_wl, 60, 0); poke(view, a_srl / a_wl, 61, 0);
}
ready = 1;
''']
    return '\n'.join(out)


if __name__ == '__main__':
    print(genexpr())
