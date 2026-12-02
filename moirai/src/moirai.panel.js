// Moirai face: section headers and dividers (each fate's panel only while it is open), a colour dot keying
// each fate to the Loom, the labels drawn for tiny dials and menus, the LFO row numbers. Background only (ignoreclick): every control is a native live.*
// object on top, and the animated displays are their own small jsui, so this one repaints only when a panel
// opens or closes. MO and moLayout() come from scripts/build.py.
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("moirai.theme.js");

var LAYOUT = MO.LAYOUT;
var st = { copen: 0, lopen: 0, aopen: 0 };
function fateColor(i) { return [THEME.line1, THEME.line2, THEME.handle2][i]; }

function state(k, v) {
    k = String(k);
    if (!st.hasOwnProperty(k)) return;
    var before = st[k];
    st[k] = Number(v);
    if (before !== st[k]) mgraphics.redraw();
}
function bang() { mgraphics.redraw(); }
function anything() {}

function paint() {
    var lay = moLayout({ c: st.copen > 0.5, l: st.lopen > 0.5, a: st.aopen > 0.5 }), i, s, b, lb, list = [];
    for (i = 0; i < LAYOUT.sections.length; i++) {
        s = LAYOUT.sections[i]; b = lay[s[5]];
        if (b && b.on) list.push([s[0] + b.dx, s[1], s[2], s[3], s[4]]);
    }
    thSections(list);
    // Fate headers: a dot in the fate's Loom colour after the name.
    for (i = 0; i < LAYOUT.fates.length; i++) {
        b = lay[LAYOUT.fates[i][2]];
        var fx = MO.BLOCKS[i * 2 + 2].x + b.dx, w = thMeasure(MO.NAMES[i], THEME.size, THEME.fieldset.legendFont);
        thColor(fateColor(i));
        mgraphics.ellipse(fx + THEME.fieldset.legendInset + w + 5, 6, 6, 6);
        mgraphics.fill();
    }
    for (i = 0; i < LAYOUT.labels.length; i++) {
        lb = LAYOUT.labels[i]; b = lay[lb[3]];
        if (!b || !b.on) continue;
        var lfoRow = lb[3] === 'lfo' && /^[123]$/.test(lb[2]);
        thText(lb[2], lb[0] + b.dx, lb[1], THEME.text,
               lfoRow ? THEME.readout : THEME.size, lb[4], lfoRow ? THEME.fieldset.legendFont : undefined);
    }
}
