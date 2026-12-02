// Moirai Loom: the three tapes as concentric rings (outer Clotho, middle Lachesis, inner Atropos). Each
// ring is its whole loop; its brightness is the tape's level where the head last passed (64 bins), the
// tick is the head, a flash marks a shear. Rings of fates whose panel is open are drawn fully; the centre
// reads the last clicked fate's loop length and speed. Click a ring to open or close that fate's panel.
// View buffer layout: scripts/dsp.py (fate f at f * 16: 0 head, 1 loop s, 2 speed, 3 recording, 8 flash,
// 13 direction; overview bins at 64 + f * 64).
autowatch = 1;
inlets = 1;
outlets = 1; // control: select <fate>
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("moirai.theme.js");

var W = MO.LAYOUT.wells.loom[2], H = MO.LAYOUT.wells.loom[3], CX = W / 2, CY = H / 2;
var R = [62, 46, 30], RW = 11, BINS = 64;
var view = null, d = [], sel = 0, open = [0, 0, 0];
function fateColor(i) { return [THEME.line1, THEME.line2, THEME.handle2][i]; }
function viewbuffer(name) { view = new Buffer(name); }
function state(k, v) {
    var i = ['copen', 'lopen', 'aopen'].indexOf(String(k));
    if (i >= 0) { open[i] = Number(v) > 0.5 ? 1 : 0; if (open[i]) sel = i; mgraphics.redraw(); }
}
function anything() {}
function bang() { mgraphics.redraw(); }
function tick() {
    if (view) { try { d = view.peek(1, 0, MO.VIEW); } catch (e) {} }
    mgraphics.redraw();
}

function onclick(x, y) {
    var r = Math.sqrt((x - CX) * (x - CX) + (y - CY) * (y - CY)), i, best = -1, bd = 1e9;
    for (i = 0; i < 3; i++) if (Math.abs(r - R[i]) < bd) { bd = Math.abs(r - R[i]); best = i; }
    if (best >= 0 && bd < RW) { sel = best; outlet(0, 'select', best); mgraphics.redraw(); }
}
onclick.local = 1;

function paint() {
    var f, b, a0, a1, k, v;
    thWell(0, 0, W, H);
    mgraphics.set_line_cap('butt');
    for (f = 0; f < 3; f++) {
        var c = fateColor(f), on = open[f] || f === sel ? 1 : 0.55;
        // tape content, bin by bin
        for (b = 0; b < BINS; b++) {
            v = Math.max(0, Math.min(1, (d[64 + f * BINS + b] || 0) * 1.5));
            a0 = -Math.PI / 2 + b / BINS * 2 * Math.PI;
            a1 = a0 + 2 * Math.PI / BINS + 0.01;
            thColor(c, (0.08 + 0.92 * Math.sqrt(v)) * on);
            mgraphics.set_line_width(RW * (0.25 + 0.75 * Math.sqrt(v)));
            mgraphics.arc(CX, CY, R[f], a0, a1);
            mgraphics.stroke();
        }
        // flash on a shear
        var fl = d[f * 16 + 8] || 0;
        if (fl > 0.05) {
            thColor(THEME.text, fl * 0.6);
            mgraphics.set_line_width(1);
            mgraphics.arc(CX, CY, R[f] + RW / 2 + 1, 0, 2 * Math.PI);
            mgraphics.stroke();
        }
        // head
        var ang = -Math.PI / 2 + (d[f * 16] || 0) * 2 * Math.PI, ca = Math.cos(ang), sa = Math.sin(ang);
        var rec = (d[f * 16 + 3] || 0) > 0.5;
        thLine(CX + ca * (R[f] - RW / 2 - 1), CY + sa * (R[f] - RW / 2 - 1), CX + ca * (R[f] + RW / 2 + 1),
               CY + sa * (R[f] + RW / 2 + 1), rec ? THEME.accent : THEME.text, 2, on);
    }
    // centre: selected fate's loop and speed
    var s = Math.max(0, Math.min(2, sel)), len = d[s * 16 + 1] || 0, sp = d[s * 16 + 2] || 0;
    thText(MO.NAMES[s], CX, CY - 4, fateColor(s), THEME.size, 1);
    thText(len.toFixed(len < 10 ? 2 : 1) + ' s', CX, CY + 7, THEME.text, THEME.size, 1);
    thText(sp.toFixed(2) + 'x', CX, CY + 18, THEME.dim, THEME.size, 1);
}
