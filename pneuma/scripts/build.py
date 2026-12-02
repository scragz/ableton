"""Build Pneuma into device/: Pneuma.amxd (instrument, frozen with its dependencies),
plus the editable Pneuma.maxpat, loose JS, pneuma.genexpr and pneuma.gendsp.
Open device/Pneuma.maxpat in Max to live-edit (then change scripts/ or src/ and rebuild;
never hand-edit output)."""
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
W, H = 830, 169
B, L, P = [], [], {}
DEPS = ['pneuma.control.js', 'pneuma.panel.js', 'pneuma.flow.js', 'pneuma.shape.js', 'pneuma.theme.js']

# Face layout. The panel, flow and shape scripts read these through the generated header.
SECTIONS = [[2, 0, 108, 168, 'Air'], [112, 0, 108, 168, 'Hiss'], [222, 0, 222, 168, 'Breath'],
            [446, 0, 162, 168, 'Flow'], [610, 0, 108, 168, 'Resonance'], [720, 0, 108, 168, 'Space']]
FLOW = [454, 20, 146, 140]
SHAPE = [230, 64, 54, 42]

# key: (gen param, scale from the widget's units to the engine's). Filled by the widget helpers;
# the controller gets this table and the defaults generated into it, so they cannot drift apart.
GEN = {}
DEFAULTS = {}


def box(id, cls, rect, **kw):
    B.append({'box': dict(id=id, maxclass=cls, patching_rect=rect, **kw)})
    return id


def obj(id, text, x, y, ni=1, no=1, **kw):
    return box(id, 'newobj', [x, y, 180, 22], text=text, numinlets=ni, numoutlets=no, **kw)


def wire(a, b, o=0, i=0):
    L.append({'patchline': dict(source=[a, o], destination=[b, i])})


def parameter(key, long, short, lo, hi, init, rect, gen, scale, cls='live.dial', unit=1, ptype=0, enum=None,
              exponent=None, units=None, **kw):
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
    outs = 3 if cls in ('live.menu', 'live.tab') else 2
    box(key, cls, [20 + (i % 8) * 150, 420 + (i // 8) * 90, rect[2], rect[3]], varname=key, parameter_enable=1,
        saved_attribute_attributes={'valueof': v}, numinlets=1, numoutlets=outs,
        presentation=1, presentation_rect=rect, **kw)
    P[key] = [long, short, 0]
    GEN[key] = [gen, scale]
    DEFAULTS[key] = init
    obj('p-' + key, 'prepend ' + key, 20 + (i % 8) * 150, 470 + (i // 8) * 90)
    wire(key, 'p-' + key)
    wire('p-' + key, 'control')


def dial(key, long, short, lo, hi, init, x, y, gen, scale=0.01, unit=5, **kw):
    parameter(key, long, short, lo, hi, init, [x, y, 44, 48], gen, scale, unit=unit, **T.dial(), **kw)


def tab(key, long, items, init, rect, gen):
    parameter(key, long, long, 0, len(items) - 1, init, rect, gen, 1, cls='live.tab', enum=items, mode=0,
              num_lines_presentation=len(items), num_lines_patching=len(items), **T.tab())


def action(key, text, rect):
    """Action button: a non-parameter live.text sending `action <key>` to the controller.
    mode 1 (toggle), as in vermiform / syzygy / girardius: Live's theme only draws the lit state for a
    toggle, so the controller unlights it ~120 ms after the press."""
    box(key, 'live.text', [1300, 300 + len(B) * 2, 60, 20], varname=key, presentation=1, presentation_rect=rect,
        text=text, texton=text, mode=1, parameter_enable=0, numinlets=1, numoutlets=2, outlettype=['', ''],
        **T.button())
    box('msg-' + key, 'message', [1380, 300 + len(B) * 2, 110, 22], text='action ' + key, numinlets=2, numoutlets=1)
    wire(key, 'msg-' + key)
    wire('msg-' + key, 'control')


def gen(code, outputs):
    boxes = [{'box': dict(id='code', maxclass='codebox', code=code, numinlets=1, numoutlets=outputs,
                          patching_rect=[40, 80, 900, 700])}]
    lines = []
    for i in range(outputs):
        boxes.append({'box': dict(id=f'out{i}', maxclass='newobj', text=f'out {i + 1}', numinlets=1, numoutlets=0,
                                  patching_rect=[40 + i * 120, 810, 50, 22])})
        lines.append({'patchline': dict(source=['code', i], destination=[f'out{i}', 0])})
    return dict(fileversion=1, appversion=VERSION, classnamespace='dsp.gen', rect=[40, 40, 1000, 880],
                boxes=boxes, lines=lines)


def build_patch(code):
    B.clear(); L.clear(); P.clear(); GEN.clear(); DEFAULTS.clear()
    # Face: background jsui (section headers and dividers). ignoreclick + background so every native
    # widget on top gets its clicks. The two displays are their own small jsui so the face never repaints.
    box('panel', 'jsui', [0, 0, W, H], varname='panel', filename='pneuma.panel.js', presentation=1,
        presentation_rect=[0, 0, W, H], numinlets=1, numoutlets=0, border=0, ignoreclick=1, background=1,
        parameter_enable=0)
    obj('control', 'js pneuma.control.js', 20, 330, no=2, varname='control')

    # Air (2..110): Level / Color | Gust / Rate.
    dial('alv', 'Air Level', 'Level', 0, 100, 70, 10, 20, 'alv')
    dial('acol', 'Color', 'Color', -100, 100, -30, 10, 104, 'acol')
    dial('agust', 'Gust', 'Gust', 0, 100, 50, 60, 20, 'agust')
    dial('agr', 'Gust Rate', 'Rate', 0.02, 2, 0.15, 60, 104, 'agr', 1, unit=3, exponent=2)
    # Hiss (112..220): Level / Tone | Dust / Flutter.
    dial('hlv', 'Hiss Level', 'Level', 0, 100, 35, 120, 20, 'hlv')
    dial('htone', 'Tone', 'Tone', 1000, 16000, 5000, 120, 104, 'htone', 1, unit=3, exponent=2)
    dial('hdust', 'Dust', 'Dust', 0, 100, 15, 170, 20, 'hdust')
    dial('hflut', 'Flutter', 'Flutter', 0, 100, 20, 170, 104, 'hflut')
    # Breath (222..444): Mode tab over the breath-shape well and Breathe | Level / Rate, Inhale / Vowel, Rasp / Vary.
    tab('bmode', 'Mode', ['Auto', 'Keys'], 0, [230, 22, 54, 36], 'bmode')
    action('breathe', 'Breathe', [230, 112, 54, 18])
    dial('blv', 'Breath Level', 'Level', 0, 100, 70, 292, 20, 'blv')
    dial('brate', 'Breath Rate', 'Rate', 2, 40, 10, 292, 104, 'brate', 1, unit=9, units='%.1f /min', exponent=2)
    dial('binh', 'Inhale', 'Inhale', 15, 85, 40, 342, 20, 'binh')
    dial('bvow', 'Vowel', 'Vowel', 0, 100, 45, 342, 104, 'bvow')
    dial('brasp', 'Rasp', 'Rasp', 0, 100, 15, 392, 20, 'brasp')
    dial('bvary', 'Vary', 'Vary', 0, 100, 35, 392, 104, 'bvary')
    # Flow (446..608): display only.
    # Resonance (610..718): Amount / Focus | Tune / Ring.
    dial('ramt', 'Res Amount', 'Amount', 0, 100, 0, 618, 20, 'ramt')
    dial('rfoc', 'Focus', 'Focus', 0, 100, 50, 618, 104, 'rfoc')
    dial('rtune', 'Res Tune', 'Tune', -24, 24, 0, 668, 20, 'rtune', 1, unit=7, ptype=1)
    dial('rring', 'Ring', 'Ring', 100, 10000, 1500, 668, 104, 'rring', 0.001, unit=2, exponent=3)
    # Space (720..828): Space / Damp | Width / Output.
    dial('samt', 'Space', 'Space', 0, 100, 35, 728, 20, 'samt')
    dial('sdamp', 'Damp', 'Damp', 0, 100, 40, 728, 104, 'sdamp')
    dial('swid', 'Width', 'Width', 0, 100, 70, 778, 20, 'swid')
    dial('output', 'Output', 'Output', -70, 6, -6, 778, 104, 'outdb', 1, unit=4)

    # Displays: their own jsui over their wells, unclickable.
    for key, rect in (('flow', FLOW), ('shape', SHAPE)):
        box(key, 'jsui', [900, 40 + len(B) * 3, rect[2], rect[3]], varname=key, filename=f'pneuma.{key}.js',
            presentation=1, presentation_rect=rect, numinlets=1, numoutlets=0, border=0, ignoreclick=1,
            parameter_enable=0)

    # DSP and display buffer.
    G = gen(code, 2)
    obj('dsp', 'gen~', 300, 1050, ni=1, no=2, varname='dsp', patcher=G, outlettype=['signal', 'signal'])
    obj('audio', 'plugout~', 300, 1110, ni=2, no=2)
    wire('control', 'dsp')
    wire('dsp', 'audio'); wire('dsp', 'audio', 1, 1)
    obj('view', 'buffer~ ---pnview @samps 32', 520, 1050, no=2)
    obj('bind-view', 'loadmess view ---pnview', 520, 1090); wire('bind-view', 'dsp')
    obj('clock', 'qmetro 40 @active 1', 720, 1010)
    box('tick', 'message', [720, 1050, 40, 22], text='tick', numinlets=2, numoutlets=1)
    wire('clock', 'tick')
    for key in ('flow', 'shape'):
        obj('bind-' + key, 'loadmess viewbuffer ---pnview', 720 + (key == 'shape') * 200, 1090)
        wire('bind-' + key, key)
        wire('tick', key)
        wire('control', key, 1)
    obj('thisdevice', 'live.thisdevice', 20, 250, no=3)
    box('init', 'message', [20, 290, 40, 22], text='init', numinlets=2, numoutlets=1)
    wire('thisdevice', 'init'); wire('init', 'control')
    # MIDI: notes, sustain pedal (holds the gates), all notes off (CC 123).
    obj('notes', 'notein', 20, 1300, no=3)
    obj('note-pack', 'pack 0 0', 20, 1340, ni=2)
    obj('note-msg', 'prepend note', 20, 1380)
    wire('notes', 'note-pack', 1, 1); wire('notes', 'note-pack'); wire('note-pack', 'note-msg'); wire('note-msg', 'control')
    obj('pedal', 'ctlin 64', 220, 1300, ni=0, no=2)
    obj('pedal-msg', 'prepend pedalcc', 220, 1340)
    wire('pedal', 'pedal-msg'); wire('pedal-msg', 'control')
    obj('anoff', 'ctlin 123', 620, 1300, ni=0, no=2)
    box('anoff-msg', 'message', [620, 1340, 80, 22], text='allnotesoff', numinlets=2, numoutlets=1)
    wire('anoff', 'anoff-msg'); wire('anoff-msg', 'control')

    P['parameterbanks'] = {
        '0': dict(index=0, name='Air / Hiss', parameters=['alv', 'acol', 'agust', 'agr', 'hlv', 'htone', 'hdust', 'hflut']),
        '1': dict(index=1, name='Breath', parameters=['blv', 'brate', 'binh', 'bvow', 'brasp', 'bvary', 'bmode', 'output']),
        '2': dict(index=2, name='Res / Space', parameters=['ramt', 'rfoc', 'rtune', 'rring', 'samt', 'sdamp', 'swid', 'output'])}
    P['inherited_shortname'] = 1
    return dict(fileversion=1, appversion=VERSION, classnamespace='box', rect=[60, 80, 1400, 900],
                openrect=[0, 0, W, H], devicewidth=W, openinpresentation=1, bglocked=1, **T.patcher_attrs(),
                boxes=B[1:] + B[:1], lines=L, parameters=P, autosave=0, title='Pneuma', latency=0,
                dependency_cache=[dict(name=n, type='TEXT', implicit=1) for n in DEPS]), G


def header(name):
    """Generated tables prepended to a src/ script (ES5)."""
    data = dict(GEN=GEN, DEFAULTS=DEFAULTS, SECTIONS=SECTIONS, FLOW=FLOW, SHAPE=SHAPE, VOICES=dsp.VOICES,
                PAUSE=dsp.PAUSE, INHALE_LEVEL=dsp.INHALE_LEVEL)
    return (f'// {name}: generated by pneuma/scripts/build.py from src/{name}. Do not edit; rebuild instead.\n'
            f'var PN = {json.dumps(data, separators=(",", ":"))};\n')


def build():
    code = dsp.genexpr()
    patch, G = build_patch(code)
    DEST.mkdir(exist_ok=True)
    for n in ['pneuma.control.js', 'pneuma.panel.js', 'pneuma.flow.js', 'pneuma.shape.js']:
        (DEST / n).write_text(header(n) + (ROOT / 'src' / n).read_text())
    T.write_jsui(DEST, 'pneuma', sep='.')
    (DEST / 'pneuma.genexpr').write_text(code)
    (DEST / 'pneuma.gendsp').write_text(json.dumps({'patcher': G}, indent=2) + '\n')
    # Deterministic stamp: newest source file, not wall-clock time.
    srcs = list((ROOT / 'src').glob('pneuma*')) + [Path(__file__), ROOT / 'scripts' / 'dsp.py']
    stamp = max(int(f.stat().st_mtime) for f in srcs) + 2082844800
    deps = [(n, 'TEXT', (DEST / n).read_bytes()) for n in DEPS]
    raw = (json.dumps({'patcher': patch}, indent=2) + '\n').encode()
    (DEST / 'Pneuma.maxpat').write_bytes(raw)
    amxd = freeze('Pneuma.amxd', raw + b'\0', deps, b'iiii', stamp)
    (DEST / 'Pneuma.amxd').write_bytes(amxd)
    print(f'Built {DEST / "Pneuma.amxd"} (frozen, {len(deps)} dependencies embedded, {len(amxd)} bytes)')


# --- Freeze: same 'mx@c' collective container as vermiform/atomism/syzygy/girardius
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
