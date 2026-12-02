"""Build Moirai into device/: Moirai.amxd (instrument, frozen with its dependencies), plus the editable
Moirai.maxpat, loose JS, moirai.genexpr and moirai.gendsp beside it. Open device/Moirai.maxpat in Max
to live-edit (then change scripts/ or src/ and rebuild; never hand-edit output)."""
from pathlib import Path
import json
import shutil
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / 'device'
sys.path.insert(0, str(ROOT.parent / 'theme'))
sys.path.insert(0, str(ROOT / 'scripts'))
import theme as T  # noqa: E402  shared device theme
import dsp  # noqa: E402  GenExpr generator

VERSION = dict(major=9, minor=0, revision=9, architecture='x64', modernui=1)
H = 169
GAP = 2
B, L, P = [], [], {}
ROSTER = {}          # varname -> [block, initial value]  (initial None: not a parameter)
RECTS = {}           # varname -> presentation rect in the all-open layout
GEN = {}             # varname -> [gen param, scale] or [gen param, scale, value table] (menus mapped to values)
LABELS = []          # [x, baseline, text, block, align]   (all-open layout)
SECTIONS, WELLS = [], {}   # [x, y, w, h, header, block]; well name -> [x, y, w, h, block]
BLOCKS = []          # {id, x, w, fate, panel} in order, x in the all-open layout
CUR = ['']           # block the helpers are placing into
DEPS = ['moirai.control.js', 'moirai.routing.js', 'moirai.panel.js', 'moirai.source.js', 'moirai.loom.js',
        'moirai.meter.js', 'moirai.theme.js']

FATES = [('c', 'Clotho'), ('l', 'Lachesis'), ('a', 'Atropos')]
SYNC = ['Free', '1/16', '1/8', '1/4', '1/2', '1 Bar', '2 Bars', '4 Bars', '8 Bars', '16 Bars']   # moirai.control.js SYNC_BEATS
KEYS = ['Off', 'Pitch', 'Gate', 'Both']
CUTS = ['1/64', '1/32', '1/16', '1/8', '1/4', '1/2', '1']
QUANTIZE = ['Free', 'Semitone', 'Octave', 'Just']
TOPOLOGY = ['Parallel', 'Chain', 'Ring', 'Braid', 'Custom']                                      # moirai.control.js TOPO
SCOPES = ['All', 'Spindle', 'Tape', 'Shears', 'Thread', 'Mod']
LFO_DEFAULTS = [(0.1, 0, 0), (0.15, 0, 100), (0.23, 1, 0)]     # rate Hz, shape, drift % (scripts/dsp.py)

# Fate defaults (c, l, a) in widget units: the same for every fate (Jaycee: double-clicking a knob should
# land in the same place on all three). The engine defaults in scripts/dsp.py match these.
FD = dict(speed=(1, 1, 1), length=(4000, 4000, 4000), persist=(70, 70, 70), level=(-12, -12, -12),
          rec=(1, 1, 1), pos=(0, 0, 0), win=(4000, 4000, 4000), scan=(0, 0, 0), spray=(0, 0, 0),
          intake=(100, 100, 100), inertia=(0.4, 0.4, 0.4), pan=(0, 0, 0), wow=(15, 15, 15), flutter=(10, 10, 10),
          drive=(15, 15, 15), age=(10, 10, 10), tone=(0, 0, 0), shear=(0, 0, 0), cut=(3, 3, 3), mode=(4, 4, 4),
          posmod=(0, 0, 0), poslfo=(0, 0, 0))


def box(id, cls, rect, **kw):
    B.append({'box': dict(id=id, maxclass=cls, patching_rect=rect, **kw)})
    return id


def obj(id, text, x, y, ni=1, no=1, w=180, **kw):
    return box(id, 'newobj', [x, y, w, 22], text=text, numinlets=ni, numoutlets=no, **kw)


def msg(id, text, x, y):
    return box(id, 'message', [x, y, max(40, 7 * len(text)), 22], text=text, numinlets=2, numoutlets=1)


def wire(a, b, o=0, i=0):
    L.append({'patchline': dict(source=[a, o], destination=[b, i])})


def placed(key, rect, init=None):
    ROSTER[key] = [CUR[0], init]
    RECTS[key] = list(rect)


def parameter(key, long, short, lo, hi, init, rect, cls='live.dial', unit=1, ptype=0, enum=None, exponent=None,
              units=None, invisible=False, gen=None, scale=1, mapv=None, **kw):
    i = len(P)
    v = dict(parameter_longname=long, parameter_shortname=short, parameter_type=2 if enum else ptype,
             parameter_mmin=lo, parameter_mmax=hi, parameter_initial=[init], parameter_initial_enable=1,
             parameter_unitstyle=9 if enum else unit)
    if enum:
        v['parameter_enum'] = enum
    if exponent:
        v['parameter_exponent'] = exponent
    if units:
        v['parameter_units'] = units
    if invisible:
        v['parameter_invisible'] = 1
    outs = 3 if cls in ('live.menu', 'live.tab') else 2
    px, py = 20 + (i % 12) * 130, 900 + (i // 12) * 80
    box(key, cls, [px, py, rect[2], rect[3]], varname=key, parameter_enable=1,
        saved_attribute_attributes={'valueof': v}, numinlets=1, numoutlets=outs,
        presentation=1, presentation_rect=list(rect), **kw)
    P[key] = [long, short, 0]
    placed(key, rect, init)
    if gen:
        GEN[key] = [gen, scale] + ([mapv] if mapv else [])
    obj('p-' + key, 'prepend ' + key, px, py + 40, w=110)
    wire(key, 'p-' + key)
    wire('p-' + key, 'control')


def label(x, y, text, align=0):
    LABELS.append([x, y, text, CUR[0], align])


def dial(key, long, short, lo, hi, init, x, y, **kw):
    parameter(key, long, short, lo, hi, init, [x, y, 44, 48], **T.dial(), **kw)


def tiny(key, long, short, lo, hi, init, x, y, name=None, **kw):
    """Live's tiny dial (fixed size, value beside the knob); the panel draws its name above it."""
    parameter(key, long, short, lo, hi, init, [x, y, 60, 26], appearance=1, showname=0, shownumber=1, **kw)
    if name:
        label(x + 2, y - 3, name)


def tab(key, long, short, items, init, rect, lines=None, **kw):
    n = len(items) if lines is None else lines
    parameter(key, long, short, 0, len(items) - 1, init, rect, cls='live.tab', enum=items, mode=0,
              num_lines_presentation=n, num_lines_patching=n, **T.tab(), **kw)


def menu(key, long, short, items, init, rect, name=None, **kw):
    parameter(key, long, short, 0, len(items) - 1, init, rect, cls='live.menu', enum=items, **T.menu(), **kw)
    if name:
        label(rect[0] + 2, rect[1] - 3, name)


def toggle(key, long, text, rect, init=0, texton=None, **kw):
    parameter(key, long, text, 0, 1, init, rect, cls='live.text', enum=['Off', 'On'], text=text,
              texton=texton or text, mode=1, **T.button(), **kw)


def action(key, text, rect):
    """Action button: a non-parameter live.text sending `action <key>` to the controller. A toggle so Live's
    theme lights it; the controller unlights it ~120 ms after the press (vermiform / pneuma pattern)."""
    i = len(B)
    box(key, 'live.text', [1500, 300 + i * 2, rect[2], rect[3]], varname=key, presentation=1,
        presentation_rect=list(rect), text=text, texton=text, mode=1, parameter_enable=0, numinlets=1,
        numoutlets=2, outlettype=['', ''], **T.button())
    msg('msg-' + key, 'action ' + key, 1580, 300 + i * 2)
    wire(key, 'msg-' + key)
    wire('msg-' + key, 'control')
    placed(key, rect)


def well(name, rect):
    WELLS[name] = list(rect) + [CUR[0]]


def block(id, x, w, header=None, fate='', panel=False):
    BLOCKS.append(dict(id=id, x=x, w=w, fate=fate, panel=panel))
    CUR[0] = id
    if header is not None:
        SECTIONS.append([x, 0, w, 168, header, id])
    return x + w + GAP


def gen(code, inputs, outputs):
    boxes = [{'box': dict(id='code', maxclass='codebox', code=code, numinlets=inputs, numoutlets=outputs,
                          patching_rect=[40, 80, 900, 700])}]
    lines = []
    for i in range(inputs):
        boxes.append({'box': dict(id=f'in{i}', maxclass='newobj', text=f'in {i + 1}', numinlets=0, numoutlets=1,
                                  patching_rect=[40 + i * 70, 30, 50, 22])})
        lines.append({'patchline': dict(source=[f'in{i}', 0], destination=['code', i])})
    for i in range(outputs):
        boxes.append({'box': dict(id=f'out{i}', maxclass='newobj', text=f'out {i + 1}', numinlets=1, numoutlets=0,
                                  patching_rect=[40 + i * 120, 810, 50, 22])})
        lines.append({'patchline': dict(source=['code', i], destination=[f'out{i}', 0])})
    return dict(fileversion=1, appversion=VERSION, classnamespace='dsp.gen', rect=[40, 40, 1000, 880],
                boxes=boxes, lines=lines)


def strip(f, name, X):
    """A fate's always-visible strip, in tiny dials: Rec / Stop / Mute / Clear over its readout well first, then
    Speed / Length, Persist / Level, Position / Pos Mod in two columns, the Pos LFO tab under them, and the
    toggle that opens its panel."""
    k = 'cla'.index(f)
    toggle(f + 'rec', name + ' Rec', 'Rec', [X + 6, 22, 40, 16], init=FD['rec'][k])
    toggle(f + 'stop', name + ' Stop', 'Stop', [X + 6, 40, 40, 16], gen=f + '_stop')
    toggle(f + 'mute', name + ' Mute', 'Mute', [X + 6, 58, 40, 16], gen=f + '_mute')
    action(f + 'clear', 'Clear', [X + 6, 76, 40, 16])
    well('strip' + f, [X + 6, 98, 40, 62])
    c = [X + 52, X + 114]
    tiny(f + 'speed', name + ' Speed', 'Speed', -4, 4, FD['speed'][k], c[0], 28, 'Speed', units='%.2fx', unit=9)
    tiny(f + 'length', name + ' Length', 'Length', 20, 60000, FD['length'][k], c[1], 28, 'Length', unit=2,
         exponent=3)
    tiny(f + 'persist', name + ' Persist', 'Persist', 0, 100, FD['persist'][k], c[0], 66, 'Persist', unit=5,
         gen=f + '_per', scale=0.01)
    tiny(f + 'level', name + ' Level', 'Level', -70, 6, FD['level'][k], c[1], 66, 'Level', unit=4, gen=f + '_lvl')
    tiny(f + 'pos', name + ' Position', 'Position', 0, 100, FD['pos'][k], c[0], 104, 'Position', unit=5,
         gen=f + '_pos', scale=0.01)
    tiny(f + 'posmod', name + ' Pos Mod', 'Pos Mod', -100, 100, FD['posmod'][k], c[1], 104, 'Pos Mod', unit=5,
         gen=f + '_pmd', scale=0.01)
    tab(f + 'poslfo', name + ' Pos LFO', 'Pos LFO', ['1', '2', '3'], FD['poslfo'][k], [c[0], 143, 120, 16], lines=1,
        gen=f + '_pml')
    label(c[0] + 2, 140, 'Pos LFO')
    toggle(f + 'open', name + ' Panel', '>>', [X + 150, 2, 24, 14], texton='<<', invisible=True)


def panel(f, name, X):
    """A fate's collapsible panel: Spindle (Window / Scan, Spray / Intake) over Shears (Shear beside Mode over
    Cut), Tape, Mod (four slots)."""
    k = 'cla'.index(f)
    SECTIONS.extend([[X, 0, 136, 92, 'Spindle', CUR[0]], [X, 94, 136, 74, 'Shears', CUR[0]],
                     [X + 138, 0, 196, 168, 'Tape', CUR[0]], [X + 336, 0, 200, 168, 'Mod', CUR[0]]])
    c = [X + 8, X + 70]
    tiny(f + 'win', name + ' Window', 'Window', 10, 120000, FD['win'][k], c[0], 28, 'Window', unit=2, exponent=3,
         gen=f + '_win')
    tiny(f + 'scan', name + ' Scan', 'Scan', -2, 2, FD['scan'][k], c[1], 28, 'Scan', unit=9, units='%.2fx',
         gen=f + '_scan')
    tiny(f + 'spray', name + ' Spray', 'Spray', 0, 100, FD['spray'][k], c[0], 66, 'Spray', unit=5,
         gen=f + '_spray', scale=0.01)
    tiny(f + 'intake', name + ' Intake', 'Intake', 0, 100, FD['intake'][k], c[1], 66, 'Intake', unit=5,
         gen=f + '_intk', scale=0.01)
    tiny(f + 'shear', name + ' Shear', 'Shear', 0, 100, FD['shear'][k], c[0], 124, 'Shear', unit=5,
         gen=f + '_shr', scale=0.01)
    menu(f + 'mode', name + ' Shear Mode', 'Mode', dsp.SHEAR_MODES, FD['mode'][k], [c[1], 112, 58, 16], 'Mode',
         gen=f + '_smod')
    menu(f + 'cut', name + ' Cut', 'Cut', CUTS, FD['cut'][k], [c[1], 144, 58, 16], 'Cut', gen=f + '_cut',
         mapv=[2.0 ** (i - 6) for i in range(len(CUTS))])
    t = [X + 146, X + 208, X + 270]
    tiny(f + 'inertia', name + ' Inertia', 'Inertia', 0, 5, 0.4, t[0], 32, 'Inertia', unit=9, units='%.2f s',
         exponent=2, gen=f + '_iner')
    tiny(f + 'wow', name + ' Wow', 'Wow', 0, 100, FD['wow'][k], t[1], 32, 'Wow', unit=5, gen=f + '_wow', scale=0.01)
    tiny(f + 'flutter', name + ' Flutter', 'Flutter', 0, 100, FD['flutter'][k], t[2], 32, 'Flutter', unit=5,
         gen=f + '_flut', scale=0.01)
    tiny(f + 'drive', name + ' Drive', 'Drive', 0, 100, FD['drive'][k], t[0], 76, 'Drive', unit=5, gen=f + '_drv',
         scale=0.01)
    tiny(f + 'age', name + ' Age', 'Age', 0, 100, FD['age'][k], t[1], 76, 'Age', unit=5, gen=f + '_age', scale=0.01)
    tiny(f + 'tone', name + ' Tone', 'Tone', -100, 100, FD['tone'][k], t[2], 76, 'Tone', unit=5, gen=f + '_tone',
         scale=0.01)
    tiny(f + 'pan', name + ' Pan', 'Pan', -100, 100, FD['pan'][k], t[0], 120, 'Pan', unit=5, gen=f + '_pan',
         scale=0.01)
    menu(f + 'sync', name + ' Sync', 'Sync', SYNC, 0, [t[1], 124, 58, 16], 'Sync')
    menu(f + 'key', name + ' Key', 'Key', KEYS, 0, [t[2], 124, 58, 16], 'Key')
    m = [X + 344, X + 410, X + 476]
    for txt, xx in (('Source', m[0]), ('Target', m[1]), ('Depth', m[2])):
        label(xx + 2, 29, txt)
    for s in range(1, dsp.SLOTS + 1):
        y = 32 + (s - 1) * 32
        src_init, dst_init, dep_init = 0, 0, 0
        menu(f + f'm{s}s', f'{name} Mod {s} Source', f'Src {s}', dsp.MOD_SOURCES, src_init, [m[0], y + 4, 62, 16],
             gen=f + f'_m{s}s')
        menu(f + f'm{s}d', f'{name} Mod {s} Target', f'Tgt {s}', dsp.MOD_DESTS, dst_init, [m[1], y + 4, 62, 16],
             gen=f + f'_m{s}d')
        tiny(f + f'm{s}a', f'{name} Mod {s} Depth', f'Depth {s}', -100, 100, dep_init, m[2], y, unit=5,
             gen=f + f'_m{s}a', scale=0.01)


def face():
    """Every control on the face, in the all-open layout. Blocks left to right: Source, Loom, each fate's strip
    and its collapsible panel, LFOs, Thread, Output. The controller moves them for the open / closed state."""
    x = 2
    # ---- Source: drop well (live.drop under the source display), input, Dry, Quantize ----
    X = x
    x = block('source', X, 200, 'Source')
    well('source', [X + 8, 20, 186, 70])
    tab('input', 'Input', 'Input', ['Sample', 'Live'], 0, [X + 8, 96, 82, 16], lines=1, gen='srcmode')
    box('liveSource', 'umenu', [1500, 200, 120, 22], varname='liveSource', presentation=1,
        presentation_rect=[X + 94, 96, 100, 16], numinlets=1, numoutlets=3, outlettype=['int', '', ''],
        items=['No Input'], parameter_enable=0, **T.umenu())
    placed('liveSource', [X + 94, 96, 100, 16])
    tiny('dry', 'Dry', 'Dry', -70, 0, -12, X + 8, 134, name='Dry', unit=4, gen='dry')
    menu('quantize', 'Speed Quantize', 'Quantize', QUANTIZE, 0, [X + 94, 134, 100, 16], 'Quantize')
    # ---- Loom: the three tapes as concentric rings; click a ring to open or close that fate's panel ----
    X = x
    x = block('loom', X, 158, 'Loom')
    well('loom', [X + 8, 20, 142, 142])
    # ---- the three fates ----
    for f, name in FATES:
        X = x
        x = block('strip' + f, X, 180, name, fate=f)
        strip(f, name, X)
        X = x
        x = block('panel' + f, X, 536, None, fate=f, panel=True)
        panel(f, name, X)
    # ---- LFOs: three shared modulators, Shape / Rate / Drift in a line ----
    X = x
    x = block('lfo', X, 222, 'LFOs')
    for txt, xx in (('Shape', X + 24), ('Rate', X + 94), ('Drift', X + 156)):
        label(xx + 2, 29, txt)
    for k in range(1, dsp.LFOS + 1):
        y = 34 + (k - 1) * 44
        rate, shape, drift = LFO_DEFAULTS[k - 1]
        menu(f'lfo{k}shape', f'LFO {k} Shape', f'Shape {k}', dsp.SHAPES, shape, [X + 24, y + 4, 64, 16],
             gen=f'o{k}s')
        tiny(f'lfo{k}rate', f'LFO {k} Rate', f'Rate {k}', 0.01, 20, rate, X + 94, y, unit=3, exponent=3,
             gen=f'o{k}r')
        tiny(f'lfo{k}drift', f'LFO {k} Drift', f'Drift {k}', 0, 100, drift, X + 156, y, unit=5, gen=f'o{k}d',
             scale=0.01)
        well(f'lfo{k}', [X + 24, y + 24, 64, 5])
        label(X + 9, y + 16, str(k))
    # ---- Thread: topology, Weave, the 3 x 3 send matrix (rows from, columns to; the diagonal is feedback) ----
    X = x
    x = block('thread', X, 212, 'Thread')
    menu('topology', 'Topology', 'Topology', TOPOLOGY, 1, [X + 6, 20, 90, 16])
    tiny('weave', 'Weave', 'Weave', 0, 100, 100, X + 146, 26, 'Weave', unit=5, gen='weave', scale=0.01)
    cols = [X + 26 + 60 * j for j in range(3)]
    rows = [72, 106, 140]
    for j, (b, bn) in enumerate(FATES):
        label(cols[j] + 2, 63, 'To ' + bn[0])
    for i, (a, an) in enumerate(FATES):
        label(X + 8, rows[i] + 16, an[0])
        for j, (b, bn) in enumerate(FATES):
            init = dsp.SEND_DEFAULTS.get((a, b), 0) * 100
            long = f'{an} Feedback' if a == b else f'{an} to {bn}'
            tiny('s' + a + b, long, f'{an[0]}>{bn[0]}', 0, 100, init, cols[j], rows[i], unit=5, gen='s' + a + b,
                 scale=0.01)
    # ---- Output: Width / Output, Ananke + Scope, Rewind, meters ----
    X = x
    x = block('output', X, 156, 'Output')
    dial('width', 'Width', 'Width', 0, 200, 100, X + 8, 20, unit=5, gen='width', scale=0.01)
    dial('output', 'Output', 'Output', -70, 6, -3, X + 8, 104, unit=4, gen='outdb')
    action('ananke', 'Ananke', [X + 60, 22, 88, 16])
    menu('scope', 'Ananke Scope', 'Scope', SCOPES, 0, [X + 60, 40, 88, 16])
    action('rewind', 'Rewind', [X + 60, 66, 88, 16])
    well('out', [X + 60, 92, 88, 68])
    return x


def layout(open_):
    """Mirror of moLayout() in the generated JS header: block -> [on, dx], and the device width."""
    x, out = GAP, {}
    for b in BLOCKS:
        on = not b['panel'] or open_.get(b['fate'], False)
        out[b['id']] = [on, x - b['x']]
        if on:
            x += b['w'] + GAP
    return out, x


LAYOUT_JS = r"""
// Block layout shared by the controller and the panel: closed panels take no width; every block after them
// moves left. Returns {block: {on, dx}} and the device width. Mirrors layout() in scripts/build.py.
function moLayout(open) {
    var x = MO.GAP, out = {}, i, b, on;
    for (i = 0; i < MO.BLOCKS.length; i++) {
        b = MO.BLOCKS[i];
        on = !b.panel || !!open[b.fate];
        out[b.id] = { on: on, dx: x - b.x };
        if (on) x += b.w + MO.GAP;
    }
    out._width = x;
    return out;
}
"""


def build_patch(code):
    B.clear(); L.clear(); P.clear(); ROSTER.clear(); RECTS.clear(); GEN.clear(); LABELS.clear(); SECTIONS.clear()
    WELLS.clear(); BLOCKS.clear()
    obj('control', 'js moirai.control.js', 20, 330, no=3, varname='control')
    WMAX = face()
    CUR[0] = 'source'
    # Background face: sections, labels. ignoreclick + background so every native widget on top gets its clicks.
    # It spans the all-open width; the controller tells it which panels are open.
    box('panel', 'jsui', [1700, 40, 400, H], varname='panel', filename='moirai.panel.js', presentation=1,
        presentation_rect=[0, 0, WMAX, H], numinlets=1, numoutlets=0, border=0, ignoreclick=1, background=1,
        parameter_enable=0)
    wire('control', 'panel', 1)

    def jsui(key, filename, wname, ignoreclick=1, outs=0, args=None):
        g = WELLS[wname]
        kw = dict(varname=key, filename=filename, presentation=1, presentation_rect=g[:4], numinlets=1,
                  numoutlets=outs, border=0, ignoreclick=ignoreclick, background=0, parameter_enable=0)
        if outs:
            kw['outlettype'] = [''] * outs
        if args is not None:
            kw['jsarguments'] = args
        box(key, 'jsui', [1700, 300 + len(B) * 3, g[2], g[3]], **kw)
        CUR[0] = g[4]
        placed(key, g[:4])

    # Source display over the live.drop (Stored Only parameter: its value is the file path, restored by Live).
    g = WELLS['source']
    box('drop', 'live.drop', [1500, 120, g[2], g[3]], varname='drop', presentation=1, presentation_rect=g[:4],
        numinlets=1, numoutlets=2, outlettype=['', ''], decodemode=0, legend='', parameter_enable=1,
        saved_attribute_attributes={'valueof': dict(parameter_longname='Sample', parameter_shortname='Sample',
                                                     parameter_invisible=1)})
    P['drop'] = ['Sample', 'Sample', 0]
    CUR[0] = 'source'
    placed('drop', g[:4])
    obj('p-drop', 'prepend drop', 1500, 170, w=110)
    wire('drop', 'p-drop'); wire('p-drop', 'control')
    jsui('source', 'moirai.source.js', 'source')
    wire('control', 'source', 1)
    jsui('loom', 'moirai.loom.js', 'loom', ignoreclick=0, outs=1)
    wire('loom', 'control')
    wire('control', 'loom', 1)
    METERS = ['stripc', 'stripl', 'stripa', 'out', 'lfo1', 'lfo2', 'lfo3']
    for i, k in enumerate(METERS):
        jsui('meter' + k, 'moirai.meter.js', k, args=[i])
        wire('control', 'meter' + k, 1)
    # Live input routing (an Instrument's live input is the extra stereo input plugin~ 3-4).
    obj('routing', 'js moirai.routing.js', 1500, 240, no=1, varname='routing')
    wire('routing', 'liveSource')
    obj('sel-source', 'prepend select', 1500, 280, w=110)
    wire('liveSource', 'sel-source'); wire('sel-source', 'routing')

    # DSP
    G = gen(code, 2, 2)
    obj('input', 'plugin~ 3 4', 300, 200, ni=1, no=2, outlettype=['signal', 'signal'])
    obj('dsp', 'gen~', 300, 400, ni=2, no=2, varname='dsp', patcher=G, outlettype=['signal', 'signal'])
    obj('audio', 'plugout~', 300, 460, ni=2, no=2)
    wire('input', 'dsp', 0, 0); wire('input', 'dsp', 1, 1)
    wire('control', 'dsp')
    wire('dsp', 'audio'); wire('dsp', 'audio', 1, 1)
    # Buffers: the shared sample, three tapes (64 s stereo each), the display state.
    obj('src', 'buffer~ ---mosrc', 520, 520, ni=1, no=2, varname='src')
    msg('srcdone', 'srcdone', 520, 560)
    wire('src', 'srcdone', 1); wire('srcdone', 'control')
    for n in (1, 2, 3):
        obj(f'tape{n}', f'buffer~ ---motape{n} {dsp.TAPE_MS} 2', 700 + (n - 1) * 190, 520, ni=1, no=2, varname=f'tape{n}')
    obj('view', f'buffer~ ---moview @samps {dsp.VIEW}', 1270, 520, no=2)
    for i, (g, buf) in enumerate([('src', 'mosrc'), ('tp1', 'motape1'), ('tp2', 'motape2'), ('tp3', 'motape3'),
                                  ('view', 'moview')]):
        obj('bind-' + g, f'loadmess {g} ---{buf}', 520 + i * 150, 470, w=140)
        wire('bind-' + g, 'dsp')
    views = ['source', 'loom'] + ['meter' + k for k in METERS]
    obj('bind-views', 'loadmess viewbuffer ---moview', 1270, 580, w=200)
    for k in views + ['control']:
        wire('bind-views', k)
    obj('bind-src', 'loadmess srcbuffer ---mosrc', 1270, 620, w=200)
    wire('bind-src', 'source')
    wire('bind-src', 'control')
    obj('clock', 'qmetro 40 @active 1', 1270, 660)
    msg('tick', 'tick', 1270, 700)
    wire('clock', 'tick')
    for k in views:
        wire('tick', k)
    obj('thisdevice', 'live.thisdevice', 20, 250, no=3)
    msg('init', 'init', 20, 290)
    wire('thisdevice', 'init'); wire('init', 'control'); wire('init', 'routing')
    wire('control', 'thisdevice', 2)           # setwidth when a panel opens or closes
    # MIDI: notes (Key modes), mod wheel (CC 1), all notes off (CC 123).
    obj('notes', 'notein', 20, 1600, no=3)
    obj('note-pack', 'pack 0 0', 20, 1640, ni=2)
    obj('note-msg', 'prepend note', 20, 1680, w=110)
    wire('notes', 'note-pack', 1, 1); wire('notes', 'note-pack'); wire('note-pack', 'note-msg'); wire('note-msg', 'control')
    obj('mwheel', 'ctlin 1', 220, 1600, ni=0, no=2)
    obj('mw-msg', 'prepend modwheel', 220, 1640, w=120)
    wire('mwheel', 'mw-msg'); wire('mw-msg', 'control')
    obj('anoff', 'ctlin 123', 420, 1600, ni=0, no=2)
    msg('anoff-msg', 'allnotesoff', 420, 1640)
    wire('anoff', 'anoff-msg'); wire('anoff-msg', 'control')

    # The saved patch shows the default state (every panel closed): move and hide to match.
    lay, W = layout({})
    for b in B:
        bx = b['box']
        k = bx.get('varname')
        if k in ROSTER and k != 'panel':
            on, dx = lay[ROSTER[k][0]]
            r = RECTS[k]
            bx['presentation_rect'] = [r[0] + dx, r[1], r[2], r[3]]
            if not on:
                bx['hidden'] = 1

    P['parameterbanks'] = {
        str(i): dict(index=i, name=n, parameters=[f + k for k in ['speed', 'length', 'persist', 'level', 'posmod',
                                                                    'intake', 'pos', 'shear']])
        for i, (f, n) in enumerate(FATES)}
    P['parameterbanks']['3'] = dict(index=3, name='Thread', parameters=['scl', 'sca', 'slc', 'sla', 'sac', 'sal',
                                                                        'weave', 'topology'])
    P['parameterbanks']['4'] = dict(index=4, name='Feedback', parameters=['scc', 'sll', 'saa', 'dry', 'width',
                                                                          'output', 'quantize', 'input'])
    P['parameterbanks']['5'] = dict(index=5, name='LFOs', parameters=['lfo1rate', 'lfo1drift', 'lfo2rate',
                                                                      'lfo2drift', 'lfo3rate', 'lfo3drift',
                                                                      'lfo1shape', 'lfo2shape'])
    P['inherited_shortname'] = 1
    lay_data = dict(width=W, wmax=WMAX, sections=SECTIONS, wells=WELLS, labels=LABELS,
                    fates=[[f, n, 'strip' + f] for f, n in FATES])
    patch = dict(fileversion=1, appversion=VERSION, classnamespace='box', rect=[60, 80, 1400, 900],
                 openrect=[0, 0, W, H], devicewidth=W, openinpresentation=1, bglocked=1, **T.patcher_attrs(),
                 boxes=B, lines=L, parameters=P, autosave=0, title='Moirai', latency=0,
                 dependency_cache=[dict(name=n, type='TEXT', implicit=1) for n in DEPS])
    return patch, G, lay_data


def tables(lay):
    """Generated header for the JS: roster, rects, gen mapping, blocks, layout and engine constants (ES5)."""
    data = dict(ROSTER=ROSTER, RECTS=RECTS, GEN=GEN, LAYOUT=lay, BLOCKS=BLOCKS, GAP=GAP, SYNC=SYNC, KEYS=KEYS,
                QUANTIZE=QUANTIZE, TOPOLOGY=TOPOLOGY, SCOPES=SCOPES, FATES=[f for f, _ in FATES],
                NAMES=[n for _, n in FATES], SEND_PAIRS=[a + b for a, b in dsp.SEND_PAIRS], VIEW=dsp.VIEW,
                MOD_SOURCES=dsp.MOD_SOURCES, MOD_DESTS=dsp.MOD_DESTS, SLOTS=dsp.SLOTS, LFOS=dsp.LFOS)
    return f'var MO = {json.dumps(data, separators=(",", ":"))};\n' + LAYOUT_JS


def build():
    code = dsp.genexpr()
    patch, G, lay = build_patch(code)
    DEST.mkdir(exist_ok=True)
    head = tables(lay)
    import os
    diag = os.environ.get('MOIRAI_DIAG', '')   # debug: a path for the controller's diagnostic snapshots
    for n in ['moirai.control.js', 'moirai.panel.js', 'moirai.source.js', 'moirai.loom.js', 'moirai.meter.js']:
        body = (ROOT / 'src' / n).read_text()
        if diag:
            body = body.replace("'__DIAG__'", json.dumps(diag))
        (DEST / n).write_text(f'// {n}: generated by moirai/scripts/build.py from src/{n}. Do not edit; rebuild instead.\n'
                              + head + body)
    shutil.copyfile(ROOT / 'src/moirai.routing.js', DEST / 'moirai.routing.js')
    T.write_jsui(DEST, 'moirai', sep='.')
    (DEST / 'moirai.genexpr').write_text(code)
    (DEST / 'moirai.gendsp').write_text(json.dumps({'patcher': G}, indent=2) + '\n')
    (DEST / 'moirai.layout.json').write_text(json.dumps(dict(layout=lay, roster=ROSTER, rects=RECTS, gen=GEN,
                                                             blocks=BLOCKS), indent=1) + '\n')
    # Deterministic stamp: newest source file, not wall-clock time.
    srcs = list((ROOT / 'src').glob('moirai*')) + [Path(__file__), ROOT / 'scripts' / 'dsp.py']
    stamp = max(int(f.stat().st_mtime) for f in srcs) + 2082844800
    deps = [(n, 'TEXT', (DEST / n).read_bytes()) for n in DEPS]
    raw = (json.dumps({'patcher': patch}, indent=2) + '\n').encode()
    (DEST / 'Moirai.maxpat').write_bytes(raw)
    amxd = freeze('Moirai.amxd', raw + b'\0', deps, b'iiii', stamp)
    (DEST / 'Moirai.amxd').write_bytes(amxd)
    print(f'Built {DEST / "Moirai.amxd"} (frozen, {len(deps)} dependencies embedded, {len(ROSTER)} controls, '
          f'{len(P) - 2} parameters, width {lay["width"]} closed / {lay["wmax"]} open, {len(amxd)} bytes)')


# --- Freeze: same 'mx@c' collective container as vermiform/atomism/syzygy/girardius/pneuma
# (layout documented in vermiform/scripts/build.py). ---
def _u32be(n):
    return struct.pack('>I', n & 0xffffffff)


def _chunk(tag, data):
    return tag.encode('ascii') + _u32be(8 + len(data)) + data


def _padname(name):
    b = name.encode('ascii') + b'\0'
    return b + b'\0' * ((-len(b)) % 4)


def freeze(main_name, main_data, dependencies, device_code, stamp):
    entries = [(main_name, 'JSON', 17, main_data)] + [(n, t, 0, d) for n, t, d in dependencies]
    offset, blob, directory = 16, b'', b''
    for name, typ, flag, data in entries:
        content = (_chunk('type', typ.encode('ascii')) + _chunk('fnam', _padname(name)) + _chunk('sz32', _u32be(len(data))) +
                   _chunk('of32', _u32be(offset)) + _chunk('vers', _u32be(0)) + _chunk('flag', _u32be(flag)) +
                   _chunk('mdat', _u32be(stamp)))
        directory += _chunk('dire', content)
        blob += data
        offset += len(data)
    container = b'mx@c' + _u32be(16) + _u32be(0) + _u32be(offset) + blob + _chunk('dlst', directory)
    return (b'ampf' + struct.pack('<I', 4) + device_code + b'meta' + struct.pack('<I', 4) + struct.pack('<I', 7) +
            b'ptch' + struct.pack('<I', len(container)) + container)


if __name__ == '__main__':
    build()
