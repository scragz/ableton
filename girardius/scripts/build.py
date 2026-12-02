"""Build Girardius into device/: Girardius.amxd (instrument, frozen with its dependencies),
plus the editable Girardius.maxpat, loose JS, girardius.genexpr and girardius.gendsp.
Open device/Girardius.maxpat in Max to live-edit (then change scripts/ or src/ and rebuild;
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
W, H = 886, 169
B, L, P = [], [], {}
DEPS = ['girardius.control.js', 'girardius.panel.js', 'girardius.theme.js']


def box(id, cls, rect, **kw):
    B.append({'box': dict(id=id, maxclass=cls, patching_rect=rect, **kw)})
    return id


def obj(id, text, x, y, ni=1, no=1, **kw):
    return box(id, 'newobj', [x, y, 180, 22], text=text, numinlets=ni, numoutlets=no, **kw)


def wire(a, b, o=0, i=0):
    L.append({'patchline': dict(source=[a, o], destination=[b, i])})


def parameter(key, long, short, lo, hi, init, rect, cls='live.dial', unit=1, ptype=0, enum=None, exponent=None,
              units=None, **kw):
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
    obj('p-' + key, 'prepend ' + key, 20 + (i % 8) * 150, 470 + (i // 8) * 90)
    wire(key, 'p-' + key)
    wire('p-' + key, 'control')


def dial(key, long, short, lo, hi, init, x, y, **kw):
    parameter(key, long, short, lo, hi, init, [x, y, 44, 48], **T.dial(), **kw)


def tab(key, long, items, init, rect):
    parameter(key, long, long, 0, len(items) - 1, init, rect, cls='live.tab', enum=items, mode=0,
              num_lines_presentation=len(items), num_lines_patching=len(items), **T.tab())


def toggle(key, long, text, rect):
    parameter(key, long, text, 0, 1, 0, rect, cls='live.text', enum=['Off', 'On'], text=text, texton=text,
              mode=1, **T.button())


def action(key, text, rect):
    """Action button: a non-parameter live.text sending `action <key>` to the controller.
    mode 1 (toggle), as in vermiform / syzygy: Live's theme only draws the lit state for a toggle,
    so the controller unlights it ~120 ms after the press."""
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
    B.clear(); L.clear(); P.clear()
    # Face: background jsui (sections, Ring and Swing displays). ignoreclick + background so every
    # native widget on top gets its clicks.
    box('panel', 'jsui', [0, 0, W, H], varname='panel', filename='girardius.panel.js', presentation=1,
        presentation_rect=[0, 0, W, H], numinlets=1, numoutlets=0, border=0, ignoreclick=1, background=1,
        parameter_enable=0)
    obj('control', 'js girardius.control.js', 20, 330, no=2, varname='control')
    wire('control', 'panel', 1)

    # Bell (2..178): Profile tab | Tune / Decay | Stretch / Warble.
    tab('profile', 'Profile', [name for name, _, _ in dsp.PROFILES], 0, [10, 22, 54, 108])
    dial('tune', 'Tune', 'Tune', -36, 24, 0, 72, 20, unit=7, ptype=1)
    dial('decay', 'Decay', 'Decay', 500, 60000, 20000, 72, 104, unit=2, exponent=3)
    dial('stretch', 'Stretch', 'Stretch', -100, 100, 0, 124, 20, unit=5)
    dial('warble', 'Warble', 'Warble', 0, 100, 40, 124, 104, unit=5)
    # Partials (180..392): the five named partials plus the upper cluster, then Taper / Bloom.
    for key, name, x, y in [('hum', 'Hum', 188, 20), ('prime', 'Prime', 238, 20), ('tierce', 'Tierce', 288, 20),
                            ('quint', 'Quint', 188, 104), ('nominal', 'Nominal', 238, 104), ('upper', 'Upper', 288, 104)]:
        dial(key, name, name, 0, 200, 100, x, y, unit=5)
    dial('taper', 'Taper', 'Taper', 0, 100, 40, 338, 20, unit=5)
    dial('bloom', 'Bloom', 'Bloom', 0, 100, 25, 338, 104, unit=5)
    # Ring (394..556): display well only (drawn by the panel).
    # Strike (558..668): Hardness / Clang | Velocity over the Strike button.
    dial('hardness', 'Hardness', 'Hardness', 0, 100, 55, 566, 20, unit=5)
    dial('clang', 'Clang', 'Clang', 0, 100, 30, 566, 104, unit=5)
    dial('vel', 'Velocity', 'Vel', 0, 100, 70, 616, 20, unit=5)
    action('strike', 'Strike', [616, 112, 44, 18])
    # Swing (670..778): Rate / Depth | Toll over the swinging-bell display.
    dial('swrate', 'Swing Rate', 'Rate', 0.05, 2, 0.4, 678, 20, unit=3, exponent=2)
    dial('depth', 'Swing Depth', 'Depth', 0, 100, 0, 678, 104, unit=5)
    toggle('toll', 'Toll', 'Toll', [728, 22, 44, 18])
    # Space (780..884): Tower / Distance | Width / Output.
    dial('tower', 'Tower', 'Tower', 0, 100, 45, 788, 20, unit=5)
    dial('distance', 'Distance', 'Distance', 0, 100, 20, 788, 104, unit=5)
    dial('width', 'Width', 'Width', 0, 100, 60, 838, 20, unit=5)
    dial('output', 'Output', 'Output', -70, 6, -6, 838, 104, unit=4)

    # DSP and display buffer.
    G = gen(code, 2)
    obj('dsp', 'gen~', 300, 1050, ni=1, no=2, varname='dsp', patcher=G, outlettype=['signal', 'signal'])
    obj('audio', 'plugout~', 300, 1110, ni=2, no=2)
    wire('control', 'dsp')
    wire('dsp', 'audio'); wire('dsp', 'audio', 1, 1)
    obj('view', 'buffer~ ---girview @samps 64', 520, 1050, no=2)
    obj('bind-view', 'loadmess view ---girview', 520, 1090); wire('bind-view', 'dsp')
    obj('bind-panel', 'loadmess viewbuffer ---girview', 720, 1090); wire('bind-panel', 'panel')
    obj('clock', 'qmetro 40 @active 1', 720, 1010)
    box('tick', 'message', [720, 1050, 40, 22], text='tick', numinlets=2, numoutlets=1)
    wire('clock', 'tick'); wire('tick', 'panel')
    obj('thisdevice', 'live.thisdevice', 20, 250, no=3)
    box('init', 'message', [20, 290, 40, 22], text='init', numinlets=2, numoutlets=1)
    wire('thisdevice', 'init'); wire('init', 'control')
    # MIDI: notes, sustain pedal (holds the gates, so Toll keeps ringing), all notes off (CC 123).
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
        '0': dict(index=0, name='Bell', parameters=['decay', 'warble', 'stretch', 'tune', 'tower', 'distance', 'hardness', 'output']),
        '1': dict(index=1, name='Partials', parameters=['hum', 'prime', 'tierce', 'quint', 'nominal', 'upper', 'taper', 'bloom']),
        '2': dict(index=2, name='Swing', parameters=['clang', 'vel', 'swrate', 'depth', 'toll', 'profile', 'width', '-'])}
    P['inherited_shortname'] = 1
    return dict(fileversion=1, appversion=VERSION, classnamespace='box', rect=[60, 80, 1400, 900],
                openrect=[0, 0, W, H], devicewidth=W, openinpresentation=1, bglocked=1, **T.patcher_attrs(),
                boxes=B[1:] + B[:1], lines=L, parameters=P, autosave=0, title='Girardius', latency=0,
                dependency_cache=[dict(name=n, type='TEXT', implicit=1) for n in DEPS]), G


def build():
    code = dsp.genexpr()
    patch, G = build_patch(code)
    DEST.mkdir(exist_ok=True)
    for n in ['girardius.control.js', 'girardius.panel.js']:
        shutil.copyfile(ROOT / 'src' / n, DEST / n)
    T.write_jsui(DEST, 'girardius', sep='.')
    (DEST / 'girardius.genexpr').write_text(code)
    (DEST / 'girardius.gendsp').write_text(json.dumps({'patcher': G}, indent=2) + '\n')
    # Deterministic stamp: newest source file, not wall-clock time.
    srcs = list((ROOT / 'src').glob('girardius*')) + [Path(__file__), ROOT / 'scripts' / 'dsp.py']
    stamp = max(int(f.stat().st_mtime) for f in srcs) + 2082844800
    deps = [(n, 'TEXT', (DEST / n).read_bytes()) for n in DEPS]
    raw = (json.dumps({'patcher': patch}, indent=2) + '\n').encode()
    (DEST / 'Girardius.maxpat').write_bytes(raw)
    amxd = freeze('Girardius.amxd', raw + b'\0', deps, b'iiii', stamp)
    (DEST / 'Girardius.amxd').write_bytes(amxd)
    print(f'Built {DEST / "Girardius.amxd"} (frozen, {len(deps)} dependencies embedded, {len(amxd)} bytes)')


# --- Freeze: same 'mx@c' collective container as vermiform/atomism/syzygy (see vermiform/scripts/build.py). ---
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
