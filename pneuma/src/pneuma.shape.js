// Pneuma breath-shape well (under the Mode tab): one breath cycle as the engine draws it, inhale bump,
// exhale bump, pause, with a dot where the breath is now. Unclickable.
// View buffer layout (scripts/dsp.py): 0 breath env, 1 stage (0 idle, 1 inhale, 2 exhale, 3 pause),
// 2 progress through the stage, 17 mode, 18 inhale share.
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("pneuma.theme.js");

var W = PN.SHAPE[2], H = PN.SHAPE[3], view = null, d = [], values = { binh: PN.DEFAULTS.binh, bmode: 0 };
function viewbuffer(name) { view = new Buffer(name); }
function value(k, v) { values[k] = v; shown = ''; mgraphics.redraw(); }
function voice() {}
function bang() { mgraphics.redraw(); }

function inhaleShare() { return Math.max(0.15, Math.min(0.85, values.binh / 100)); }
// Cycle position (0..1) -> envelope, matching the engine's stage shapes.
function shapeAt(t) {
    var br = 1 - PN.PAUSE, ti = br * inhaleShare(), x;
    if (t < ti) { x = t / ti; return PN.INHALE_LEVEL * Math.pow(Math.sin(Math.PI * Math.pow(x, 1.25)), 2); }
    if (t < br) { x = (t - ti) / (br - ti); return Math.pow(Math.sin(Math.PI * Math.pow(x, 0.55)), 2); }
    return 0;
}
function position() {
    var st = Math.round(d[1] || 0), x = d[2] || 0, br = 1 - PN.PAUSE, ti = br * inhaleShare();
    if (st === 1) return x * ti;
    if (st === 2) return ti + x * (br - ti);
    if (st === 3) return br + x * PN.PAUSE;
    return -1;
}

var shown = '';
function tick() {
    if (view) { try { d = view.peek(1, 0, 20); } catch (e) {} }
    var p = position(), sig = (p < 0 ? 'idle' : Math.round(p * (W - 8))) + ',' + values.binh;
    if (sig !== shown) { shown = sig; mgraphics.redraw(); }
}

function paint() {
    thWell(0, 0, W, H);
    var x0 = 4, w = W - 8, base = H - 6, top = 6, i, t;
    thLine(x0, base + 0.5, x0 + w, base + 0.5, THEME.line);
    var br = 1 - PN.PAUSE, ti = br * inhaleShare();
    var gx = Math.round(x0 + w * ti) + 0.5;
    thLine(gx, top, gx, base, THEME.line);
    var p = position(), idle = p < 0;
    thColor(THEME.line1, idle ? 0.45 : 1);
    mgraphics.set_line_width(1.2);
    mgraphics.new_path();
    for (i = 0; i <= w; i++) {
        t = i / w;
        var y = base - shapeAt(t) * (base - top);
        if (i === 0) mgraphics.move_to(x0 + i, y); else mgraphics.line_to(x0 + i, y);
    }
    mgraphics.stroke();
    if (!idle) {
        var px = x0 + w * p, py = base - shapeAt(p) * (base - top);
        thColor(THEME.handle1); mgraphics.ellipse(px - 2, py - 2, 4, 4); mgraphics.fill();
    }
}
