"""Build the stereo Cataclasis effect and a deterministic, self-contained collective."""
import json
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / 'device'
sys.path.insert(0, str(ROOT.parent / 'theme'))
import theme as T  # noqa: E402

VERSION = dict(major=9, minor=0, revision=9, architecture='x64', modernui=1)
W, H = 860, 169
SECTIONS = [[0, 0, 112, H, 'Load'], [112, 0, 244, H, 'Fault'],
            [356, 0, 112, H, 'Slip'], [468, 0, 112, H, 'Memory'],
            [580, 0, 112, H, 'Mineral'], [692, 0, 168, H, 'Output']]
DEPS = ['cataclasis-theme.js', 'cataclasis-art.js', 'cataclasis-fault.js']
# Key, label, minimum, maximum, default, unit style, exponent. In column pairs.
DIALS = [
    ('sens', 'Sens', 0, 100, 50, 5, 1), ('creep', 'Creep', 0, 100, 26, 5, 1),
    ('shock', 'Shock', 0, 100, 38, 5, 1), ('tilt', 'Tilt', -100, 100, 0, 5, 1),
    ('spread', 'Spread', 0, 100, 88, 5, 1), ('shear', 'Shear', -100, 100, 0, 5, 1),
    ('step', 'Step', 3, 180, 19, 2, 2), ('scatter', 'Scatter', 0, 100, 22, 5, 1),
    ('memory', 'Time', 0, 1000, 420, 2, 2), ('gate', 'Gate', 8, 1600, 310, 2, 2),
    ('attack', 'Attack', 0.2, 60, 1.5, 2, 2), ('shards', 'Shards', 0, 100, 85, 5, 1),
    ('root', 'Root', 24, 440, 55, 3, 2), ('warp', 'Warp', 0, 100, 48, 5, 1),
    ('decay', 'Decay', 15, 8000, 940, 2, 3), ('grit', 'Grit', 0, 100, 34, 5, 1),
    ('ring', 'Ring', 0, 100, 64, 5, 1), ('drive', 'Drive', 0, 30, 5, 4, 1),
    ('width', 'Width', 0, 150, 100, 5, 1), ('wet', 'Dry/Wet', 0, 100, 82, 5, 1),
    ('trim', 'Output', -70, 6, -8, 4, 1),
]
BANKS = [
    ('Fault', 'sens creep shock tilt spread shear step scatter'),
    ('Material', 'memory gate attack shards root warp decay grit'),
    ('Performance', 'hold creep spread ring drive width wet trim'),
]
CONTROLS = DIALS + [('hold', 'Hold', 0, 1, 0, 9, 1)]


def engine():
    # Gen declarations and smoothing share the Live parameter definitions.
    head = [f'Param c_{key}({init}, min={lo}, max={hi});' for key, _, lo, hi, init, *_ in CONTROLS]
    histories = []
    smooth = []
    for key, _, lo, hi, init, unit, _ in DIALS:
        scale = 0.01 if unit == 5 else 1
        histories.append(f'History s_{key}({init * scale:g});')
        smooth.append(f's_{key} = fixdenorm(mix(s_{key}, c_{key} * {scale}, slewK));')
    source = (ROOT / 'src/cataclasis.genexpr').read_text()
    return ('\n'.join(head + histories) + '\n' +
            source.replace('// SMOOTH', '\n'.join(smooth)))


def genpatch(code):
    boxes = [{'box': dict(id='code', maxclass='codebox', code=code,
                          numinlets=2, numoutlets=2, patching_rect=[70, 80, 1050, 700])}]
    lines = []
    for i in range(2):
        boxes.append({'box': dict(id=f'in{i}', maxclass='newobj', text=f'in {i + 1}',
                                  numinlets=0, numoutlets=1, patching_rect=[40 + 110*i, 25, 55, 22])})
        boxes.append({'box': dict(id=f'out{i}', maxclass='newobj', text=f'out {i + 1}',
                                  numinlets=1, numoutlets=0, patching_rect=[40 + 110*i, 810, 55, 22])})
        lines.append({'patchline': dict(source=[f'in{i}', 0], destination=['code', i])})
        lines.append({'patchline': dict(source=['code', i], destination=[f'out{i}', 0])})
    return dict(fileversion=1, appversion=VERSION, classnamespace='dsp.gen',
                rect=[0, 0, 1180, 880], boxes=boxes, lines=lines)


def patch(code):
    boxes, lines, params = [], [], {}

    def box(ident, cls, rect, **kw):
        boxes.append({'box': dict(id=ident, maxclass=cls, patching_rect=rect, **kw)})

    def obj(ident, text, x, y, ni=1, no=1, width=178, **kw):
        box(ident, 'newobj', [x, y, width, 22], text=text,
            numinlets=ni, numoutlets=no, **kw)

    def wire(a, b, ao=0, bi=0):
        lines.append({'patchline': dict(source=[a, ao], destination=[b, bi])})

    box('panel', 'jsui', [0, 0, W, H], filename='cataclasis-art.js',
        presentation=1, presentation_rect=[0, 0, W, H], border=0,
        ignoreclick=1, background=1, numinlets=1, numoutlets=0)
    for i, (key, label, lo, hi, init, unit, exp) in enumerate(CONTROLS):
        toggle = key == 'hold'
        if toggle:
            rect = [120, 142, 72, 18]
        elif key == 'trim':
            rect = [808, 104, 44, 48]
        else:
            section = SECTIONS[i // 4 + (i >= 4)]
            rect = [section[0] + 8 + 52 * ((i // 2) % 2), 20 + 84 * (i % 2), 44, 48]
        attrs = dict(parameter_longname=label, parameter_shortname=label, parameter_type=2 if toggle else 0,
                     parameter_mmin=lo, parameter_mmax=hi, parameter_initial=[init],
                     parameter_initial_enable=1, parameter_unitstyle=unit, parameter_exponent=exp)
        if toggle:
            attrs['parameter_enum'] = ['Off', 'On']
        extra = dict(text=label, texton=label, mode=1, **T.button()) if toggle else T.dial()
        x, y = 20 + 146 * (i % 8), 450 + 88 * (i // 8)
        box(key, 'live.text' if toggle else 'live.dial', [x, y, *rect[2:]], varname=key,
            numinlets=1, numoutlets=2, parameter_enable=1, saved_attribute_attributes={'valueof': attrs},
            presentation=1, presentation_rect=rect, **extra)
        obj('p-' + key, 'prepend c_' + key, x, y + 52, width=136)
        wire(key, 'p-' + key)
        wire('p-' + key, 'dsp')
        params[key] = [label, label, 0]

    for key, x in [('rupture', 198), ('drain', 276)]:
        label = key.title()
        box(key, 'live.text', [x, 720, 72, 18], varname=key, numinlets=1, numoutlets=2,
            parameter_enable=0, text=label, texton=label, mode=1, presentation=1,
            presentation_rect=[x, 142, 72, 18], **T.button())
        box('a-' + key, 'message', [x, 750, 72, 22], text=key, numinlets=2, numoutlets=1)
        wire(key, 'a-' + key)
        wire('a-' + key, 'fault')

    for key, rect, x in [('fault', [120, 20, 228, 116], 450), ('meters', [808, 20, 44, 48], 710)]:
        box(key, 'jsui', [x, 200, *rect[2:]], varname=key, filename='cataclasis-fault.js',
            presentation=1, presentation_rect=rect, border=0, numinlets=1, numoutlets=1,
            parameter_enable=0, ignoreclick=int(key == 'meters'), jsarguments=[key])
        obj('view-' + key, 'loadmess viewbuffer ---ctview', x, 330)
        wire('view-' + key, key)
        wire('tick', key)
    wire('fault', 'dsp')
    obj('view', 'buffer~ ---ctview @samps 160', 920, 210, no=2)
    obj('bind', 'loadmess view ---ctview', 920, 250)
    wire('bind', 'dsp')
    obj('clock', 'qmetro 33 @active 1', 920, 290)
    box('tick', 'message', [920, 330, 48, 22], text='tick', numinlets=2, numoutlets=1)
    wire('clock', 'tick')
    obj('input', 'plugin~', 220, 270, ni=2, no=2, outlettype=['signal', 'signal'])
    obj('dsp', 'gen~', 220, 325, ni=2, no=2, varname='dsp',
        patcher=genpatch(code), outlettype=['signal', 'signal'])
    obj('output', 'plugout~', 220, 375, ni=2, no=2)
    for channel in range(2):
        wire('input', 'dsp', channel, channel)
        wire('dsp', 'output', channel, channel)
    obj('ready', 'live.thisdevice', 20, 270, no=3)
    params['parameterbanks'] = {str(i): dict(index=i, name=name, parameters=keys.split())
                                for i, (name, keys) in enumerate(BANKS)}
    params['inherited_shortname'] = 1
    return dict(patcher=dict(fileversion=1, appversion=VERSION, classnamespace='box',
                             rect=[60, 80, 1220, 810], openrect=[0, 0, W, H], devicewidth=W,
                             openinpresentation=1, bglocked=1, title='Cataclasis', latency=0,
                             boxes=boxes[1:] + boxes[:1], lines=lines, parameters=params,
                             **T.patcher_attrs(), autosave=0,
                             dependency_cache=[dict(name=n, type='TEXT', implicit=1) for n in DEPS]))


def chunk(tag, data):
    return tag.encode() + struct.pack('>I', len(data)+8) + data


def freeze(entries):
    """Write the same collective directory framing used by Max frozen AMXDs."""
    payload = b''
    directory = b''
    offset = 16
    for index, (name, kind, raw) in enumerate(entries):
        filename = name.encode() + b'\0'
        filename += b'\0' * (-len(filename) % 4)
        fields = [
            ('type', kind.encode()), ('fnam', filename),
            ('sz32', struct.pack('>I', len(raw))), ('of32', struct.pack('>I', offset)),
            ('vers', struct.pack('>I', 0)),
            ('flag', struct.pack('>I', 17 if index == 0 else 0)),
            ('mdat', struct.pack('>I', 0)),
        ]
        directory += chunk('dire', b''.join(chunk(k, v) for k, v in fields))
        payload += raw
        offset += len(raw)
    collective = b'mx@c' + struct.pack('>III', 16, 0, offset) + payload + chunk('dlst', directory)
    return (b'ampf' + struct.pack('<I', 4) + b'aaaa' + b'meta' +
            struct.pack('<II', 4, 7) + b'ptch' + struct.pack('<I', len(collective)) + collective)


def main():
    DEST.mkdir(exist_ok=True)
    T.write_jsui(DEST, 'cataclasis', dict(fieldsets=SECTIONS))
    (DEST / DEPS[2]).write_bytes((ROOT / 'src' / DEPS[2]).read_bytes())
    code = engine()
    (DEST / 'cataclasis.genexpr').write_text(code)
    (DEST / 'cataclasis.gendsp').write_text(json.dumps(dict(patcher=genpatch(code)), indent=2) + '\n')
    raw = (json.dumps(patch(code), indent=2) + '\n').encode()
    (DEST / 'Cataclasis.maxpat').write_bytes(raw)
    target = DEST / 'Cataclasis.amxd'
    deps = [(n, 'TEXT', (DEST / n).read_bytes()) for n in DEPS]
    target.write_bytes(freeze([(target.name, 'JSON', raw + b'\0')] + deps))
    print(f'Built {target} ({target.stat().st_size:,} bytes, {len(deps)} embedded dependencies)')


if __name__ == '__main__':
    main()
