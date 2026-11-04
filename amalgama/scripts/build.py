"""Build Amalgama into device/: the editable patch and loose deps (Amalgama.maxpat, *.js, amalgama.gendsp)
beside the frozen, self-contained Amalgama.amxd (an Instrument: two files in, stereo mix out;
the optional live input is the extra audio input plugin~ 3-4, routed from any track via the Source menu).

Sources: src/amalgama.genexpr (all audio), src/amalgama-node.js + src/amalgama-core.js (bundled into one
embedded amalgama-node.js; node.script can't start a script that only exists inside a frozen device, so
amalgama-control.js extracts it to /tmp/amalgama-node-<hash>.js at load), src/amalgama-*.js (control and
jsui views). The parameter table below is the single source for the live.* objects and for the
control script's SCHEMA.

Usage: python3 scripts/build.py"""
from pathlib import Path
import hashlib
import json
import shutil
import sys

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / 'device'
sys.path.insert(0, str(ROOT.parent / 'theme'))
sys.path.insert(0, str(ROOT / 'scripts'))
import theme as T  # noqa: E402  shared device theme
from freeze import freeze  # noqa: E402

VERSION = dict(major=9, minor=0, revision=9, architecture='x64', modernui=1)
W, H = 1432, 169
WW, WH = 1100, 700  # Expand window
B, L, P, SCHEMA, LABELS = [], [], {}, [], []

VIEWS = ['amalgama-panel.js', 'amalgama-file.js', 'amalgama-ribbon.js', 'amalgama-plane.js', 'amalgama-trace.js',
         'amalgama-meters.js', 'amalgama-curves.js', 'amalgama-cmap.js']
DEPS = ['amalgama-control.js', 'amalgama-routing.js'] + VIEWS + ['amalgama-theme.js', 'amalgama-node.js']

# Sections (x, y, w, h, header) for the background panel; keep in sync with the widget rects below.
SECTIONS = [[2, 0, 210, 84, 'File A'], [2, 84, 210, 84, 'File B'], [214, 0, 206, 168, 'Transport'],
            [422, 0, 222, 168, 'Ownership'], [646, 0, 132, 168, 'Prominence'], [780, 0, 280, 168, 'Engine'],
            [1062, 0, 140, 168, 'Live'], [1204, 0, 92, 168, 'System'], [1298, 0, 132, 168, 'Signals']]


def box(id, cls, rect, **kw):
    B.append({'box': dict(id=id, maxclass=cls, patching_rect=rect, **kw)})
    return id


def obj(id, text, x, y, ni=1, no=1, w=160, **kw):
    return box(id, 'newobj', [x, y, w, 22], text=text, numinlets=ni, numoutlets=no, **kw)


def msg(id, text, x, y):
    return box(id, 'message', [x, y, max(40, 7 * len(text)), 22], text=text, numinlets=2, numoutlets=1)


def wire(a, b, o=0, i=0):
    L.append({'patchline': dict(source=[a, o], destination=[b, i])})


def spot():
    n = len([b for b in B if b['box'].get('presentation')])
    return [20 + (n % 10) * 140, 900 + (n // 10) * 70]


def schema(key, gen=None, node=None, scale=None, default=0, mapv=None):
    e = dict(k=key, d=default)
    if gen:
        e['g'] = gen
    if node:
        e['n'] = node
    if scale:
        e['s'] = scale
    if mapv:
        e['m'] = mapv
    SCHEMA.append(e)


def parameter(key, long, short, lo, hi, init, rect, cls='live.dial', unit=1, ptype=0, enum=None, exponent=None,
              invisible=False, units=None, gen=None, node=None, scale=None, mapv=None, **kw):
    v = dict(parameter_longname=long, parameter_shortname=short, parameter_type=2 if enum else ptype,
             parameter_mmin=lo, parameter_mmax=hi, parameter_initial=[init], parameter_initial_enable=1,
             parameter_unitstyle=9 if (enum or units) else unit)
    if enum:
        v['parameter_enum'] = enum
    if units:
        v['parameter_units'] = units
    if exponent:
        v['parameter_exponent'] = exponent
    if invisible:
        v['parameter_invisible'] = 1
    outs = {'live.menu': 3, 'live.tab': 3}.get(cls, 2)
    x, y = spot()
    box(key, cls, [x, y, rect[2], rect[3]], varname=key, parameter_enable=1,
        saved_attribute_attributes={'valueof': v}, numinlets=1, numoutlets=outs,
        presentation=1, presentation_rect=rect, **kw)
    P[key] = [long, short, 0]
    obj('p-' + key, 'prepend ' + key, x, y + 40, w=110)
    wire(key, 'p-' + key)
    wire('p-' + key, 'control')
    schema(key, gen, node, scale, init, mapv)


def tiny(key, long, name, lo, hi, init, x, y, **kw):
    """Live's tiny dial (fixed size, value beside the knob); the panel draws its name above it."""
    parameter(key, long, name, lo, hi, init, [x, y, 60, 26], appearance=1, showname=0, shownumber=1, **kw)
    LABELS.append([x + 2, y - 3, name])


def tab(key, long, short, items, init, rect, lines=None, **kw):
    n = len(items) if lines is None else lines
    parameter(key, long, short, 0, len(items) - 1, init, rect, cls='live.tab', enum=items, mode=0,
              num_lines_presentation=n, num_lines_patching=n, **T.tab(), **kw)


def toggle(key, long, text, rect, init=0, **kw):
    parameter(key, long, text, 0, 1, init, rect, cls='live.text', enum=['Off', 'On'], text=text, texton=text,
              mode=1, **T.button(), **kw)


def button(key, text, rect, msgname=None, **kw):
    """Action live.text that carries no value (not a parameter). A toggle so Live's theme lights it;
    the patch unlights it after 120 ms and the control script treats either edge as one press."""
    x, y = spot()
    box(key, 'live.text', [x, y, rect[2], rect[3]], varname=key, parameter_enable=0, text=text, texton=text, mode=1,
        numinlets=1, numoutlets=2, presentation=1, presentation_rect=rect, **T.button(), **kw)
    obj('p-' + key, 'prepend ' + (msgname or key), x, y + 40, w=110)
    wire(key, 'p-' + key)
    wire('p-' + key, 'control')
    obj('b-' + key, 't b', x + 115, y + 20, w=30)
    wire(key, 'b-' + key)
    obj('f-' + key, 'delay 120', x + 115, y + 40, ni=2, w=70)
    wire('b-' + key, 'f-' + key)
    msg('u-' + key, 'set 0', x + 115, y + 60)
    wire('f-' + key, 'u-' + key)
    wire('u-' + key, key)


def jsui(key, filename, rect, ignoreclick=1, outs=0, args=None, background=0):
    x, y = spot()
    kw = dict(varname=key, filename=filename, presentation=1, presentation_rect=rect, numinlets=1, numoutlets=outs,
              border=0, ignoreclick=ignoreclick, background=background, parameter_enable=0)
    if outs:
        kw['outlettype'] = [''] * outs
    if args:
        kw['jsarguments'] = args
    box(key, 'jsui', [x, y, rect[2], rect[3]], **kw)


def stored_blob(key, long, short):
    """pattr whose value is saved with the Live Set (Stored Only parameter, blob)."""
    x, y = spot()
    box(key, 'newobj', [x, y, 160, 22], text='pattr ' + key, varname=key, numinlets=2, numoutlets=3,
        outlettype=['', '', ''], parameter_enable=1,
        saved_attribute_attributes={'valueof': dict(parameter_longname=long, parameter_shortname=short,
                                                     parameter_type=3, parameter_invisible=1)})
    P[key] = [long, short, 0]
    obj('p-' + key, 'prepend ' + key, x, y + 30, w=110)
    wire(key, 'p-' + key)
    wire('p-' + key, 'control')


def gen_patcher():
    code = (ROOT / 'src/amalgama.genexpr').read_text()
    gb = [{'box': dict(id='code', maxclass='codebox', code=code, numinlets=10, numoutlets=6,
                       patching_rect=[40, 80, 1100, 800])}]
    gl = []
    for i in range(10):
        gb.append({'box': dict(id=f'in{i}', maxclass='newobj', text=f'in {i + 1}', numinlets=0, numoutlets=1,
                               patching_rect=[40 + i * 100, 30, 50, 22])})
        gl.append({'patchline': dict(source=[f'in{i}', 0], destination=['code', i])})
    for i in range(6):
        gb.append({'box': dict(id=f'out{i}', maxclass='newobj', text=f'out {i + 1}', numinlets=1, numoutlets=0,
                               patching_rect=[40 + i * 120, 910, 50, 22])})
        gl.append({'patchline': dict(source=['code', i], destination=[f'out{i}', 0])})
    return dict(fileversion=1, appversion=VERSION, classnamespace='dsp.gen', rect=[40, 40, 1200, 980], boxes=gb, lines=gl)


def window_patcher():
    """Expand window: contention map, big ribbon and plane, curve editor, four-signal trace."""
    wb, wl = [], []

    def wbox(id, cls, rect, **kw):
        wb.append({'box': dict(id=id, maxclass=cls, patching_rect=rect, **kw)})

    def wwire(a, b, o=0, i=0):
        wl.append({'patchline': dict(source=[a, o], destination=[b, i])})

    wbox('bg', 'panel', [0, 0, WW, WH], presentation=1, presentation_rect=[0, 0, WW, WH], background=1,
         **dict(mode=0, rounded=0, border=0, **T.bind(bgcolor='surface')))
    wbox('win-in', 'newobj', [20, WH + 40, 40, 22], text='inlet', numinlets=0, numoutlets=1, outlettype=[''])
    wbox('win-out', 'newobj', [20, WH + 200, 50, 22], text='outlet', numinlets=1, numoutlets=0)
    wbox('win-clock', 'newobj', [200, WH + 40, 110, 22], text='qmetro 33 @active 1', numinlets=2, numoutlets=1,
         outlettype=['bang'])
    wbox('win-tick', 'message', [200, WH + 70, 40, 22], text='tick', numinlets=2, numoutlets=1, outlettype=[''])
    wwire('win-clock', 'win-tick')
    views = [('w-cmap', 'amalgama-cmap.js', [10, 10, 1080, 64], 1),
             ('w-ribbon', 'amalgama-ribbon.js', [10, 84, 720, 300], 0),
             ('w-plane', 'amalgama-plane.js', [740, 84, 350, 300], 1),
             ('w-curves', 'amalgama-curves.js', [10, 394, 720, 296], 1),
             ('w-trace', 'amalgama-trace.js', [740, 394, 350, 296], 0)]
    for i, (id, fn, rect, outs) in enumerate(views):
        kw = dict(varname=id, filename=fn, presentation=1, presentation_rect=rect, numinlets=1, numoutlets=outs,
                  border=0, ignoreclick=0 if outs else 1, parameter_enable=0)
        if outs:
            kw['outlettype'] = ['']
        wbox(id, 'jsui', rect, **kw)
        wwire('win-in', id)
        wwire('win-tick', id)
        if outs:
            wwire(id, 'win-out')
    return dict(fileversion=1, appversion=VERSION, classnamespace='box', rect=[80, 80, WW, WH], openrect=[80, 80, WW, WH],
                openinpresentation=1, bglocked=1, toolbarvisible=0, title='Amalgama', enablehscroll=0, enablevscroll=0,
                **T.patcher_attrs(), boxes=wb, lines=wl)


def build():
    core = (ROOT / 'src/amalgama-core.js').read_text()
    node_src = (ROOT / 'src/amalgama-node.js').read_text()
    bundle = ('// Built by scripts/build.py from src/amalgama-core.js + src/amalgama-node.js. Do not edit.\n'
              'const AMALGAMA_CORE = (function () {\n    var module = { exports: {} };\n' + core +
              '\n    return module.exports;\n})();\n' + node_src).encode()
    build_id = hashlib.sha1(bundle).hexdigest()[:12]

    # Face: background jsui (sections, labels, readouts); ignoreclick so native widgets get every click.
    jsui('panel', 'amalgama-panel.js', [0, 0, W, H], background=1)
    obj('control', 'js amalgama-control.js', 20, 330, no=6, varname='control',
        saved_object_attributes=dict(filename='amalgama-control.js', parameter_enable=0))
    wire('control', 'panel', 4)

    # ---- Files (2..212): live.drop under a click-through status display, Load / Reanalyze
    for s, y0 in (('A', 0), ('B', 84)):
        x, y = spot()
        box('drop' + s, 'live.drop', [x, y, 196, 38], varname='drop' + s, presentation=1,
            presentation_rect=[10, y0 + 18, 196, 38], numinlets=1, numoutlets=2, outlettype=['', ''], decodemode=0,
            legend='', parameter_enable=1,
            saved_attribute_attributes={'valueof': dict(parameter_longname='File ' + s, parameter_shortname='File ' + s,
                                                         parameter_invisible=1)})
        P['drop' + s] = ['File ' + s, 'File ' + s, 0]
        obj('p-drop' + s, 'prepend drop' + s, x, y + 50, w=110); wire('drop' + s, 'p-drop' + s); wire('p-drop' + s, 'control')
        jsui('file' + s, 'amalgama-file.js', [10, y0 + 18, 196, 38], args=[s])
        button('load' + s, 'Load…', [10, y0 + 60, 64, 18])
        button('reanalyze' + s, 'Reanalyze', [78, y0 + 60, 70, 18])
        stored_blob('path' + s, 'File ' + s + ' Path', 'Path ' + s)
    # ---- Transport (214..420)
    for s, x in (('A', 222), ('B', 288)):
        tiny('rate' + s, 'Rate ' + s, 'Rate ' + s, 0.25, 4, 1, x, 28, units='%.2fx', exponent=2.32,
             gen='p_rate' + s, node='rate' + s)
        tiny('start' + s, 'Start ' + s + ' %', 'Start ' + s, 0, 100, 0, x, 62, unit=5)
        tiny('gain' + s, 'Gain ' + s + ' dB', 'Gain ' + s, -70, 6, 0, x, 96, unit=4, gen='p_gain' + s)
        toggle('loop' + s, 'Loop ' + s, 'Loop ' + s, [x, 128, 60, 16], init=1, gen='p_loop' + s, node='loop' + s)
        toggle('solo' + s, 'Solo ' + s, 'Solo ' + s, [x, 146, 60, 16], gen='p_solo' + s)
    toggle('follow', 'Follow Transport', 'Follow', [354, 20, 58, 16], init=1)
    toggle('play', 'Play', 'Play', [354, 38, 58, 16])
    # Attraction: contention drives a temporary detune between the decks (- seeks collisions)
    tiny('attraction', 'Attraction %', 'Attract', -100, 100, 0, 354, 66, unit=5, gen='p_attraction', node='attraction',
         scale=0.01)
    tiny('attractRange', 'Attraction Range st', 'Range', 0, 12, 3, 354, 100, units='%.1f st', gen='p_attRange',
         node='attRange', scale=1 / 12)
    tiny('attractTime', 'Attraction Time s', 'Time', 0.1, 20, 2, 354, 134, units='%.1f s', exponent=2, gen='p_attTime',
         node='attTime')
    # ---- Ownership (422..644) and Prominence (646..778)
    jsui('ribbon', 'amalgama-ribbon.js', [430, 20, 206, 120])
    jsui('trace', 'amalgama-trace.js', [430, 144, 206, 18])
    jsui('plane', 'amalgama-plane.js', [652, 20, 120, 120], ignoreclick=0, outs=1)
    wire('plane', 'control')
    button('expand', 'Expand', [652, 146, 120, 18])
    # ---- Engine (780..1060)
    tab('mode', 'Score Mode', 'Mode', ['Prominence', 'Absolute'], 0, [788, 20, 70, 34], gen='p_mode', node='mode')
    tab('alloc', 'Allocation', 'Alloc', ['Open', 'Closed'], 0, [788, 58, 70, 34], gen='p_alloc', node='alloc')
    toggle('spread', 'Spread', 'Spread', [788, 96, 70, 16], init=1, gen='p_spread', node='spread')
    toggle('hyst', 'Hysteresis', 'Hysteresis', [788, 114, 70, 16], init=1, gen='p_hyst', node='hyst')
    toggle('look', 'Lookahead', 'Lookahead', [788, 132, 70, 16], init=1, gen='p_look', node='look')
    toggle('mirror', 'Mirror Curves', 'Mirror', [788, 150, 70, 16], init=1)
    tiny('depth', 'Depth %', 'Depth', 0, 100, 60, 866, 28, unit=5, gen='p_depth', node='depth', scale=0.01)
    tiny('maxCut', 'Max Cut dB', 'Max Cut', 0, 48, 24, 866, 62, unit=4, gen='p_maxCut', node='maxCut')
    tiny('maxBoost', 'Max Boost dB', 'Max Boost', 0, 6, 3, 866, 96, unit=4, gen='p_maxBoost', node='maxBoost')
    tiny('floor', 'Floor dBFS', 'Floor', -90, -30, -70, 866, 130, unit=4, gen='p_floor', node='floor')
    tiny('threshold', 'Threshold dB', 'Threshold', -12, 24, 0, 930, 28, unit=4, gen='p_threshold', node='threshold')
    tiny('beta', 'Beta per dB', 'Beta', 0.05, 4, 0.5, 930, 62, unit=1, exponent=2, gen='p_beta', node='beta')
    tiny('attack', 'Attack ms', 'Attack', 1, 100, 10, 930, 96, unit=2, exponent=2.5, gen='p_attack', node='attack')
    tiny('release', 'Release ms', 'Release', 20, 3000, 300, 930, 130, unit=2, exponent=3, gen='p_release', node='release')
    tiny('spreadSlope', 'Spread Slope dB per band', 'Slope', 3, 24, 9, 994, 28, units='%.1f dB/b', gen='p_sigma', node='sigma')
    tiny('hystDb', 'Hysteresis dB', 'Hyst', 0, 12, 3, 994, 62, unit=4, gen='p_hystDb', node='hystDb')
    tiny('holdMs', 'Hold ms', 'Hold', 0, 500, 60, 994, 96, unit=2, gen='p_holdMs', node='holdMs')
    tiny('lookMs', 'Lookahead ms', 'Look', 0, 200, 40, 994, 130, unit=2, gen='p_lookMs', node='lookMs')
    # ---- Live (1062..1202)
    toggle('live', 'Live Input', 'Live In', [1070, 20, 60, 16], gen='p_live', node='live')
    tab('liveRole', 'Live Role', 'Role', ['Masker', 'Participant'], 0, [1070, 40, 60, 34], gen='p_liveRole', node='liveRole')
    tiny('liveDepth', 'Live Depth %', 'Depth', 0, 100, 50, 1070, 96, unit=5, gen='p_liveDepth', node='liveDepth', scale=0.01)
    tiny('liveDry', 'Live Dry dB', 'Dry', -70, 0, 0, 1070, 130, unit=4, gen='p_liveDry')
    tiny('liveMemory', 'Live Memory s', 'Memory', 1, 60, 10, 1136, 28, units='%.0f s', exponent=2, gen='p_liveMemory',
         node='liveMemory')
    # Source: the live input's routing (Live API DeviceIO, saved with the device; not a parameter)
    box('liveSource', 'umenu', [1100, 250, 120, 22], varname='liveSource', presentation=1,
        presentation_rect=[1136, 130, 62, 16], numinlets=1, numoutlets=3, outlettype=['int', '', ''],
        items=['No Input'], parameter_enable=0, **T.umenu())
    LABELS.append([1138, 127, 'Source'])
    # ---- System (1204..1296): not automatable (they rebuild or reload)
    tab('xover', 'Crossover', 'Xover', ['LR', 'FFT'], 0, [1212, 26, 76, 16], lines=1, invisible=True, gen='p_xover')
    tab('engineBands', 'Engine Bands', 'Bands', ['16', '32'], 1, [1212, 58, 76, 16], lines=1, gen='p_nb', node='nb',
        mapv=[16, 32])
    tab('stream', 'Playback Memory', 'Playback', ['Auto', 'RAM', 'Disk'], 0, [1212, 90, 76, 16], lines=1, invisible=True)
    toggle('mono', 'Mono Files', 'Mono', [1212, 110, 76, 16], invisible=True)
    LABELS.extend([[1214, 23, 'Crossover'], [1214, 55, 'Bands'], [1214, 87, 'Playback']])
    # ---- Signals (1298..1430): meters + Map / unmap per control output
    jsui('meters', 'amalgama-meters.js', [1306, 20, 122, 140])
    wire('control', 'meters', 5)
    for i in range(4):
        y = 20 + i * 34
        button(f'map{i + 1}', 'Map', [1374, y, 34, 16])
        button(f'unmap{i + 1}', '×', [1410, y, 16, 16])

    # ---- hidden state: curves (pattr blob), Map targets (pattr blob)
    stored_blob('curvestore', 'Influence Curves', 'Curves')
    stored_blob('maps', 'Map Targets', 'Maps')

    # ---- DSP
    G = gen_patcher()
    # An Instrument's main input is silent; the live input is the extra stereo input 3-4
    obj('input', 'plugin~ 3 4', 300, 200, ni=1, no=2, outlettype=['signal', 'signal'])
    obj('routing', 'js amalgama-routing.js', 1100, 200, no=1, varname='routing')
    wire('routing', 'liveSource')
    obj('sel-source', 'prepend select', 1100, 290)
    wire('liveSource', 'sel-source'); wire('sel-source', 'routing')
    obj('dsp', 'gen~', 300, 330, ni=10, no=6, varname='dsp', patcher=G, outlettype=['signal'] * 6, w=400)
    obj('output-audio', 'plugout~', 300, 460, ni=2, no=2)
    wire('input', 'dsp', 0, 0); wire('input', 'dsp', 1, 1)
    wire('control', 'dsp')
    wire('dsp', 'output-audio', 0, 0); wire('dsp', 'output-audio', 1, 1)
    # Disk playback: sfplay~ (2 channels, default buffer, position + roundoff outlets) per file
    for s, base, x in (('A', 2, 300), ('B', 6, 560)):
        obj('sf' + s, 'sfplay~ 2 0 2', x, 260, ni=2, no=5, varname='sf' + s, w=120,
            outlettype=['signal', 'signal', 'signal', 'signal', 'bang'])
        for k in range(4):
            wire('sf' + s, 'dsp', k, base + k)
        msg('sfdone-' + s, 'sfdone ' + s, x, 230)
        wire('sf' + s, 'sfdone-' + s, 4)
        wire('sfdone-' + s, 'control')
    # Buffers
    for i, name in enumerate(['audioA', 'audioB', 'descA', 'descB']):
        x = 800 + i * 150
        obj(name, 'buffer~ ---' + name, x, 400, ni=1, no=2, varname=name, w=130)
        msg('done-' + name, 'bufdone ' + name, x, 430)
        wire(name, 'done-' + name, 1)
        wire('done-' + name, 'control')
        obj('bind-' + name, f'loadmess {name} ---{name}', x, 370, w=140)
        wire('bind-' + name, 'dsp')
    obj('curvesbuf', 'buffer~ ---curves @samps 128', 1400, 400, ni=1, no=2, w=170)
    obj('statebuf', 'buffer~ ---state @samps 1024', 1400, 460, ni=1, no=2, w=170)
    obj('bind-curves', 'loadmess curves ---curves', 1400, 370, w=150); wire('bind-curves', 'dsp')
    obj('bind-stbuf', 'loadmess stbuf ---state', 1580, 370, w=150); wire('bind-stbuf', 'dsp')
    obj('bind-c-state', 'loadmess statebuf ---state', 1580, 430, w=160); wire('bind-c-state', 'control')
    obj('bind-c-curves', 'loadmess curvesbuf ---curves', 1580, 460, w=160); wire('bind-c-curves', 'control')
    obj('fcdict', 'dict ---fc', 1400, 520, ni=2, no=4)
    obj('mapdict', 'dict ---map', 1500, 520, ni=2, no=4)
    obj('bind-dicts', 'loadmess dictnames ---fc ---map', 1580, 490, w=200); wire('bind-dicts', 'control')
    # Control outputs -> Map targets (live.remote~) and send~ for a CV companion
    for i, name in enumerate(['contention', 'shareA', 'flipRate', 'liveShare']):
        obj(f'remote{i + 1}', 'live.remote~ @normalized 1 @smoothing 0', 300 + i * 240, 560, ni=2, no=0,
            varname=f'remote{i + 1}', w=230)
        wire('dsp', f'remote{i + 1}', 2 + i)
        obj(f'send-{name}', f'send~ amalgama.{name}', 300 + i * 240, 600, ni=1, no=0, w=170)
        wire('dsp', f'send-{name}', 2 + i)

    # ---- Node plumbing (the node.script itself is created by amalgama-control.js)
    obj('tonode-send', 's ---tonode', 900, 520, ni=1, no=0, w=110)
    obj('tonode', 'r ---tonode', 900, 560, ni=0, no=1, varname='tonode', w=110)
    wire('control', 'tonode-send', 1)
    obj('fromnode', 'route ctl ribbon map', 900, 640, ni=1, no=4, varname='fromnode', w=200)
    wire('fromnode', 'control', 0)
    wire('fromnode', 'ribbon', 1)

    # ---- strip views: file displays get their own messages, everything else goes to all views
    obj('viewroute', 'route fileA fileB', 600, 700, ni=1, no=3, w=140)
    wire('control', 'viewroute', 2)
    wire('viewroute', 'fileA', 0)
    wire('viewroute', 'fileB', 1)
    for v in ['ribbon', 'plane', 'trace', 'fileA', 'fileB']:
        wire('viewroute', v, 2)
    obj('meters-state', 'loadmess statebuf ---state', 1580, 560, w=160)
    wire('meters-state', 'meters')
    obj('clock', 'qmetro 33 @active 1', 600, 640, ni=2, no=1, w=120)
    msg('tick', 'tick', 600, 670)
    wire('clock', 'tick')
    for v in ['ribbon', 'plane', 'trace', 'fileA', 'fileB', 'meters']:
        wire('tick', v)

    # ---- Expand window
    obj('window', 'p window', 1100, 700, ni=1, no=1, varname='window', patcher=window_patcher(), w=90)
    wire('control', 'window', 3)
    wire('fromnode', 'window', 1)
    wire('fromnode', 'window', 2)
    wire('window', 'control')

    # ---- file dialog, init
    obj('dialog', 'opendialog sound', 200, 560, ni=1, no=2, varname='dialog', w=120)
    obj('p-opened', 'prepend opened', 200, 590, w=110)
    wire('dialog', 'p-opened'); wire('p-opened', 'control')
    obj('thisdevice', 'live.thisdevice', 200, 250, no=3)
    msg('init', 'init', 200, 290)
    wire('thisdevice', 'init'); wire('init', 'control'); wire('init', 'routing')

    P['parameterbanks'] = {
        '0': dict(index=0, name='Engine', parameters=['depth', 'threshold', 'beta', 'maxCut', 'maxBoost', 'floor', 'attack', 'release']),
        '1': dict(index=1, name='Shape', parameters=['spreadSlope', 'hystDb', 'holdMs', 'lookMs', 'mode', 'alloc', 'spread', 'hyst']),
        '2': dict(index=2, name='Files', parameters=['rateA', 'rateB', 'startA', 'startB', 'gainA', 'gainB', 'loopA', 'loopB']),
        '3': dict(index=3, name='Live', parameters=['live', 'liveRole', 'liveDepth', 'liveMemory', 'liveDry', 'look', 'mirror', 'follow']),
        '4': dict(index=4, name='More', parameters=['attraction', 'attractRange', 'attractTime', 'soloA', 'soloB', 'play', 'engineBands', '-'])}
    P['inherited_shortname'] = 1

    layout = dict(sections=SECTIONS, labels=LABELS, keys=[[44, 4, 'A'], [44, 88, 'B']],
                  readouts=dict(latency=[1212, 140], ram=[1212, 156], feedback=[1136, 72]))

    boxes = B[1:] + B[:1]  # background panel last so it draws behind everything
    patch = dict(fileversion=1, appversion=VERSION, classnamespace='box', rect=[60, 80, 1600, 1000],
                 openrect=[0, 0, W, H], devicewidth=W, openinpresentation=1, bglocked=1, **T.patcher_attrs(),
                 boxes=boxes, lines=L, parameters=P, autosave=0, title='Amalgama', latency=0,
                 dependency_cache=[dict(name=n, type='TEXT', implicit=1) for n in DEPS])

    DEST.mkdir(parents=True, exist_ok=True)
    control = (ROOT / 'src/amalgama-control.js').read_text()
    control = (control.replace("'__BUILD__'", repr(build_id))
               .replace('ENGINE_SIZE = 0;', f'ENGINE_SIZE = {len(bundle)};')
               .replace('/*__SCHEMA__*/[]', json.dumps(SCHEMA, separators=(',', ':'))))
    (DEST / 'amalgama-control.js').write_text(control)
    panel = (ROOT / 'src/amalgama-panel.js').read_text().replace('/*__LAYOUT__*/null', json.dumps(layout, separators=(',', ':')))
    (DEST / 'amalgama-panel.js').write_text(panel)
    for n in VIEWS[1:] + ['amalgama-routing.js']:
        shutil.copyfile(ROOT / 'src' / n, DEST / n)
    (DEST / 'amalgama-node.js').write_bytes(bundle)
    T.write_jsui(DEST, 'amalgama')
    raw = (json.dumps({'patcher': patch}, indent=2) + '\n').encode()
    (DEST / 'Amalgama.maxpat').write_bytes(raw)
    (DEST / 'amalgama.gendsp').write_text(json.dumps({'patcher': G}, indent=2) + '\n')
    (DEST / 'schema.json').write_text(json.dumps(SCHEMA, indent=1) + '\n')
    stamp = max(int(f.stat().st_mtime) for f in list((ROOT / 'src').iterdir()) + [Path(__file__)]) + 2082844800
    amxd = freeze('Amalgama.amxd', raw + b'\0', [(n, 'TEXT', (DEST / n).read_bytes()) for n in DEPS], b'iiii', stamp)
    (DEST / 'Amalgama.amxd').write_bytes(amxd)
    print(f'Built {DEST / "Amalgama.amxd"} (frozen, {len(DEPS)} dependencies embedded, {len(amxd)} bytes, '
          f'{len([k for k in P if k not in ("parameterbanks", "inherited_shortname")])} parameters, engine {build_id})')


if __name__ == '__main__':
    build()
