// Amalgama influence curve editor (Expand window). X: 40 Hz - 16 kHz, log. Y: +1 full duck (top),
// -1 full boost (bottom), 0 no influence. Drag to draw, Shift-drag draws smoothed, Alt-click resets the
// curve to flat. Mirror links A->B with B->A (and Live->Files with Files->Live). Both files' LTAS
// draw faintly underneath. In Closed allocation the pair is shown and edited as Sharpness (mean) and
// Favor (half the difference, + favours A). The pattr blob in the device owns the values: dragging
// sends `curvedit`, releasing sends `curvecommit` (one undo step per stroke).
autowatch = 1;
inlets = 1;
outlets = 1;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("amalgama-theme.js");

var C = [[], [], [], []]; // cAB, cBA, cLf, cfL
var LT = { A: null, B: null }; // [p50 x32, p90 x32]
var set = { alloc: 0, mirror: 1, live: 0 };
var sel = 0, drag = null, lastBand = -1;
var BAR = 22, ML = 30, MB = 16, MR = 8, MT = 6;
var F0 = 40, F1 = 16000;
(function () { for (var c = 0; c < 4; c++) for (var b = 0; b < 32; b++) C[c].push(1); })();

function size() {
    var s = mgraphics.size;
    if (s && s.length > 1 && s[0] > 0) return [s[0], s[1]];
    return [box.rect[2] - box.rect[0], box.rect[3] - box.rect[1]];
}
function log10(x) { return Math.log(x) / Math.LN10; }
function centreHz(b) {
    var z0 = 21.4 * log10(1 + 0.00437 * F0), z1 = 21.4 * log10(1 + 0.00437 * F1);
    return (Math.pow(10, (z0 + (z1 - z0) * (b + 0.5) / 32) / 21.4) - 1) / 0.00437;
}
function plot() { var s = size(); return { x: ML, y: BAR + MT, w: s[0] - ML - MR, h: s[1] - BAR - MT - MB, W: s[0], H: s[1] }; }
function fx(p, f) { return p.x + (log10(f) - log10(F0)) / (log10(F1) - log10(F0)) * p.w; }
function fy(p, v) { return p.y + (1 - v) / 2 * p.h; }
function bandAt(p, x) {
    var best = 0, bd = 1e9;
    for (var b = 0; b < 32; b++) { var d = Math.abs(fx(p, centreHz(b)) - x); if (d < bd) { bd = d; best = b; } }
    return best;
}
function valAt(p, y) { return Math.max(-1, Math.min(1, 1 - 2 * (y - p.y) / p.h)); }

// Editable views: each is { name, get(b), set(b, v) -> curve indices touched }
function views() {
    var out = [], closed = set.alloc > 0.5, mir = set.mirror > 0.5;
    if (closed) {
        out.push({ name: 'Sharpness', get: function (b) { return 0.5 * (C[0][b] + C[1][b]); },
            put: function (b, v) { var f = mir ? 0 : 0.5 * (C[0][b] - C[1][b]); C[0][b] = clampv(v + f); C[1][b] = clampv(v - f); return [0, 1]; } });
        if (!mir) out.push({ name: 'Favor A / B', get: function (b) { return 0.5 * (C[0][b] - C[1][b]); },
            put: function (b, v) { var m = 0.5 * (C[0][b] + C[1][b]); C[0][b] = clampv(m + v); C[1][b] = clampv(m - v); return [0, 1]; } });
    } else if (mir) out.push(curveView('A ↔ B', 0));
    else { out.push(curveView('A → B', 0)); out.push(curveView('B → A', 1)); }
    if (set.live) {
        if (mir) out.push(curveView('Live ↔ Files', 2));
        else { out.push(curveView('Live → Files', 2)); out.push(curveView('Files → Live', 3)); }
    }
    return out;
}
function curveView(name, c) {
    return { name: name, get: function (b) { return C[c][b]; }, put: function (b, v) { C[c][b] = clampv(v); var t = [c]; if (set.mirror > 0.5) { C[partner(c)][b] = C[c][b]; t.push(partner(c)); } return t; } };
}
function partner(c) { return c === 0 ? 1 : c === 1 ? 0 : c === 2 ? 3 : 2; }
function clampv(v) { return Math.max(-1, Math.min(1, v)); }

function paint() {
    var p = plot(), vs = views(), i, b;
    if (sel >= vs.length) sel = 0;
    thRect(0, 0, p.W, p.H, THEME.surface);
    // selector bar
    var bx = ML;
    for (i = 0; i < vs.length; i++) {
        var bw = Math.max(64, thMeasure(vs[i].name, THEME.size) + 16);
        thButton(bx, 2, bw, 16, vs[i].name, i === sel, true);
        bx += bw + 4;
    }
    thButton(p.W - MR - 44, 2, 44, 16, 'Flat', false, true);
    thWell(p.x, p.y, p.w, p.h);
    // grid
    var grid = [100, 1000, 10000], gl = ['100', '1k', '10k'];
    for (i = 0; i < grid.length; i++) { var gx = Math.round(fx(p, grid[i])) + 0.5; thLine(gx, p.y, gx, p.y + p.h, THEME.line); thText(gl[i], gx, p.y + p.h + 12, THEME.dim, THEME.readout, 1); }
    thLine(p.x, Math.round(fy(p, 0)) + 0.5, p.x + p.w, Math.round(fy(p, 0)) + 0.5, THEME.line);
    var closed = set.alloc > 0.5;
    thText(closed ? 'sharp' : 'duck', p.x - 4, p.y + 9, THEME.dim, THEME.readout, 2);
    thText('0', p.x - 4, fy(p, 0) + 3, THEME.dim, THEME.readout, 2);
    thText(closed ? 'invert' : 'boost', p.x - 4, p.y + p.h - 2, THEME.dim, THEME.readout, 2);
    // LTAS underlay: -90..0 dB over the full height
    var keys = ['A', 'B'], hues = [THEME.line1, THEME.line2];
    for (var k = 0; k < 2; k++) {
        var lt = LT[keys[k]];
        if (!lt) continue;
        for (var q = 0; q < 2; q++) {
            thColor(hues[k], q ? 0.12 : 0.28);
            mgraphics.set_line_width(1);
            for (b = 0; b < 32; b++) {
                var lx = fx(p, centreHz(b)), ly = p.y + p.h - Math.max(0, Math.min(1, (lt[q * 32 + b] + 90) / 90)) * p.h;
                if (b === 0) mgraphics.move_to(lx, ly); else mgraphics.line_to(lx, ly);
            }
            mgraphics.stroke();
        }
    }
    // curves: inactive dim, selected bright
    for (i = vs.length - 1; i >= -1; i--) {
        var idx = i < 0 ? sel : i;
        if (i >= 0 && i === sel) continue;
        var on = idx === sel;
        thColor(on ? THEME.accent : THEME.dim, on ? 1 : 0.6);
        mgraphics.set_line_width(on ? 2 : 1);
        for (b = 0; b < 32; b++) {
            var cx = fx(p, centreHz(b)), cy = fy(p, vs[idx].get(b));
            if (b === 0) mgraphics.move_to(cx, cy); else mgraphics.line_to(cx, cy);
        }
        mgraphics.stroke();
        if (on) for (b = 0; b < 32; b++) thRect(fx(p, centreHz(b)) - 1.5, fy(p, vs[idx].get(b)) - 1.5, 3, 3, THEME.accent);
    }
}

function emit(kind, touched) {
    var seen = {};
    for (var i = 0; i < touched.length; i++) {
        var c = touched[i];
        if (seen[c]) continue;
        seen[c] = 1;
        if (set.mirror > 0.5 && (c === 1 || c === 3) && seen[partner(c)]) continue; // the partner follows in the control script
        outlet(0, [kind, c].concat(C[c]));
    }
}
function strokeTo(b, v, smooth) {
    var vs = views(), vw = vs[sel], touched = [], i, from = lastBand < 0 ? b : lastBand, v0 = lastBand < 0 ? v : vw.get(from);
    var lo = Math.min(from, b), hi = Math.max(from, b);
    for (i = lo; i <= hi; i++) {
        var t = hi === lo ? 1 : (from < b ? (i - lo) / (hi - lo) : (hi - i) / (hi - lo));
        touched = touched.concat(vw.put(i, lastBand < 0 ? v : v0 + (v - v0) * t));
    }
    if (smooth) {
        var tmp = [];
        for (i = 0; i < 32; i++) tmp.push(vw.get(i));
        for (i = Math.max(0, lo - 2); i <= Math.min(31, hi + 2); i++) {
            var s = 0.25 * tmp[Math.max(0, i - 1)] + 0.5 * tmp[i] + 0.25 * tmp[Math.min(31, i + 1)];
            touched = touched.concat(vw.put(i, s));
        }
    }
    lastBand = b;
    return touched;
}
function onclick(x, y, but, cmd, shift, caps, alt) {
    var p = plot(), vs = views();
    if (y < BAR) {
        if (x > p.W - MR - 44) { flat(); return; }
        var bx = ML;
        for (var i = 0; i < vs.length; i++) {
            var bw = Math.max(64, thMeasure(vs[i].name, THEME.size) + 16);
            if (x >= bx && x < bx + bw) { sel = i; mgraphics.redraw(); return; }
            bx += bw + 4;
        }
        return;
    }
    if (alt) { flatSelected(); return; }
    lastBand = -1;
    drag = { shift: shift, touched: [] };
    drag.touched = strokeTo(bandAt(p, x), valAt(p, y), shift);
    emit('curvedit', drag.touched);
    mgraphics.redraw();
}
function ondrag(x, y, but, cmd, shift) {
    if (!drag) return;
    var p = plot();
    if (!but) { emit('curvecommit', drag.touched.length ? drag.touched : [0]); drag = null; lastBand = -1; return; }
    drag.touched = drag.touched.concat(strokeTo(bandAt(p, x), valAt(p, y), shift || drag.shift));
    emit('curvedit', drag.touched);
    mgraphics.redraw();
}
function flatSelected() {
    var vs = views(), vw = vs[sel], t = [];
    var target = vw.name === 'Favor A / B' ? 0 : 1;
    for (var b = 0; b < 32; b++) t = t.concat(vw.put(b, target));
    emit('curvecommit', t);
    mgraphics.redraw();
}
function flat() { for (var c = 0; c < 4; c++) for (var b = 0; b < 32; b++) C[c][b] = 1; emit('curvecommit', [0, 1, 2, 3]); mgraphics.redraw(); }

function curves() { var a = arrayfromargs(arguments); if (a.length < 128) return; for (var i = 0; i < 128; i++) C[Math.floor(i / 32)][i % 32] = Number(a[i]); if (!drag) mgraphics.redraw(); }
function ltas(s) {
    var a = arrayfromargs(arguments).slice(1);
    s = String(s);
    if (a[0] === 'clear' || a.length < 64) LT[s] = null; else LT[s] = a.map(Number);
    mgraphics.redraw();
}
function settings(mode, alloc, hyst, hystDb, beta, nbv, mirror, live) { set = { alloc: alloc, mirror: mirror, live: live }; mgraphics.redraw(); }
function statebuf() {}
function tick() {}
function anything() {}
