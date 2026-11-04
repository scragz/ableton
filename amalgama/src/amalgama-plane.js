// Amalgama prominence plane (strip and window instances). One dot per band at (S'_A, S'_B), coloured
// low -> high frequency, with short trails. The diagonal is the contested line: above it B owns the
// band, below it A does. Hysteresis on: a corridor of width H along the diagonal; closed allocation:
// the softmax transition width (about 1/beta). Hover a dot for its frequency and scores; click it to
// audition that band alone, click again (or click empty space) to release.
autowatch = 1;
inlets = 1;
outlets = 1; // audition <band>
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("amalgama-theme.js");

var TRAIL = 8;
var stateBuf = null, trails = [], cur = [], nb = 32, hover = -1, aud = -1;
var set = { mode: 0, alloc: 0, hyst: 1, hystDb: 3, beta: 0.5, nb: 32 };
var STOPS = [[0.27, 0.0, 0.33], [0.23, 0.32, 0.55], [0.13, 0.57, 0.55], [0.37, 0.79, 0.38], [0.99, 0.91, 0.15]];

function size() {
    var s = mgraphics.size;
    if (s && s.length > 1 && s[0] > 0) return [s[0], s[1]];
    return [box.rect[2] - box.rect[0], box.rect[3] - box.rect[1]];
}
function bandColor(b, n) {
    var t = n > 1 ? b / (n - 1) : 0, x = t * (STOPS.length - 1), i = Math.min(STOPS.length - 2, Math.floor(x)), f = x - i;
    var a = STOPS[i], c = STOPS[i + 1];
    return [a[0] + (c[0] - a[0]) * f, a[1] + (c[1] - a[1]) * f, a[2] + (c[2] - a[2]) * f, 1];
}
function range() { return set.mode ? [-90, 6] : [-24, 24]; }
function geom() {
    var s = size(), side = Math.min(s[0], s[1]), pad = side > 200 ? 18 : 4;
    return { x0: (s[0] - side) / 2 + pad, y0: (s[1] - side) / 2 + pad, side: side - 2 * pad, w: s[0], h: s[1], big: side > 200 };
}
function px(g, v) { var r = range(); return g.x0 + (Math.max(r[0], Math.min(r[1], v)) - r[0]) / (r[1] - r[0]) * g.side; }
function py(g, v) { var r = range(); return g.y0 + g.side - (Math.max(r[0], Math.min(r[1], v)) - r[0]) / (r[1] - r[0]) * g.side; }
function centreHz(b, n) {
    var z0 = 21.4 * Math.log(1 + 0.00437 * 40) / Math.LN10, z1 = 21.4 * Math.log(1 + 0.00437 * 16000) / Math.LN10;
    return (Math.pow(10, (z0 + (z1 - z0) * (b + 0.5) / n) / 21.4) - 1) / 0.00437;
}
function fmtHz(f) { return f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 0 : 1) + ' kHz' : Math.round(f) + ' Hz'; }
function fmtDb(v) { return v < -900 ? '—' : (v > 0 ? '+' : '') + v.toFixed(1); }

function paint() {
    var g = geom(), r = range(), i, b;
    thWell(0, 0, g.w, g.h);
    // corridor
    var hw = 0;
    if (set.alloc) hw = 0.5 / Math.max(0.05, set.beta);
    else if (set.hyst) hw = set.hystDb / 2;
    if (hw > 0) {
        thColor(THEME.line, 1);
        mgraphics.move_to(px(g, r[0]), py(g, r[0] + hw));
        mgraphics.line_to(px(g, r[1] - hw), py(g, r[1]));
        mgraphics.line_to(px(g, r[1]), py(g, r[1]));
        mgraphics.line_to(px(g, r[1]), py(g, r[1] - hw));
        mgraphics.line_to(px(g, r[0] + hw), py(g, r[0]));
        mgraphics.line_to(px(g, r[0]), py(g, r[0]));
        mgraphics.close_path();
        mgraphics.fill();
    }
    // zero lines (prominence) and the diagonal
    if (!set.mode) { thLine(px(g, 0), g.y0, px(g, 0), g.y0 + g.side, THEME.line); thLine(g.x0, py(g, 0), g.x0 + g.side, py(g, 0), THEME.line); }
    thLine(px(g, r[0]), py(g, r[0]), px(g, r[1]), py(g, r[1]), THEME.dim, 1, 0.7);
    var fs = g.big ? THEME.size : 8;
    thText('A', g.x0 + g.side - 2, g.y0 + g.side - 3, THEME.line1, fs, 2);
    thText('B', g.x0 + 3, g.y0 + fs + 1, THEME.line2, fs, 0);
    if (g.big) {
        thText(r[0] + '', g.x0, g.y0 + g.side + 12, THEME.dim, THEME.readout, 0);
        thText(r[1] + ' dB', g.x0 + g.side, g.y0 + g.side + 12, THEME.dim, THEME.readout, 2);
    }
    var rad = g.big ? 4 : 2.2;
    // trails
    for (b = 0; b < nb; b++) {
        var tr = trails[b];
        if (!tr) continue;
        var c = bandColor(b, nb);
        for (i = 0; i < tr.length; i++) {
            mgraphics.set_source_rgba(c[0], c[1], c[2], 0.12 + 0.3 * i / TRAIL);
            mgraphics.ellipse(px(g, tr[i][0]) - rad * 0.6, py(g, tr[i][1]) - rad * 0.6, rad * 1.2, rad * 1.2);
            mgraphics.fill();
        }
    }
    // dots (a band where only one source is active sits on the far edge, hollow)
    for (b = 0; b < nb; b++) {
        var p = cur[b];
        if (!p) continue;
        var cc = bandColor(b, nb), x = px(g, p[0] < -900 ? r[0] : p[0]), y = py(g, p[1] < -900 ? r[0] : p[1]);
        mgraphics.set_source_rgba(cc[0], cc[1], cc[2], 1);
        mgraphics.ellipse(x - rad, y - rad, rad * 2, rad * 2);
        if (p[0] < -900 || p[1] < -900) { mgraphics.set_line_width(1); mgraphics.stroke(); } else mgraphics.fill();
        if (b === aud) { thColor(THEME.handle1); mgraphics.set_line_width(1.5); mgraphics.ellipse(x - rad - 3, y - rad - 3, rad * 2 + 6, rad * 2 + 6); mgraphics.stroke(); }
    }
    if (hover >= 0 && cur[hover]) {
        var hp = cur[hover], t = fmtHz(centreHz(hover, nb)) + '  A ' + fmtDb(hp[0]) + '  B ' + fmtDb(hp[1]);
        var tw = thMeasure(t, THEME.readout) + 8;
        thRect(2, g.h - 15, Math.min(g.w - 4, tw), 13, THEME.control);
        thText(thFit(t, g.w - 12, THEME.readout), 6, g.h - 5, THEME.text, THEME.readout);
    }
    if (aud >= 0) thText('Solo ' + fmtHz(centreHz(aud, nb)), g.w - 4, 11, THEME.handle1, THEME.readout, 2);
}

function statebuf(n) { try { stateBuf = new Buffer(String(n)); } catch (e) { stateBuf = null; } }
function settings(mode, alloc, hyst, hystDb, beta, nbv, mirror, live, floorDb, audition) {
    set = { mode: mode, alloc: alloc, hyst: hyst, hystDb: hystDb, beta: beta, nb: nbv };
    aud = audition === undefined ? -1 : Math.round(audition);
    mgraphics.redraw();
}
function tick() {
    if (!stateBuf) return;
    var st = stateBuf.peek(1, 0, 400);
    if (!st || st.length < 400) return;
    var n = Math.round(st[393]) === 16 ? 16 : 32;
    if (n !== nb) { nb = n; trails = []; }
    for (var b = 0; b < nb; b++) {
        var a = st[b], c = st[32 + b];
        if (a < -900 && c < -900) { cur[b] = null; trails[b] = null; continue; }
        if (!trails[b]) trails[b] = [];
        if (cur[b] && cur[b][0] > -900 && cur[b][1] > -900) { trails[b].push(cur[b]); if (trails[b].length > TRAIL) trails[b].shift(); }
        cur[b] = [a, c];
    }
    for (var k = nb; k < 32; k++) { cur[k] = null; trails[k] = null; }
    mgraphics.redraw();
}
function nearest(x, y) {
    var g = geom(), r = range(), best = -1, bd = 100;
    for (var b = 0; b < nb; b++) {
        var p = cur[b];
        if (!p) continue;
        var dx = px(g, p[0] < -900 ? r[0] : p[0]) - x, dy = py(g, p[1] < -900 ? r[0] : p[1]) - y, d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = b; }
    }
    return best;
}
function onidle(x, y) { var h = nearest(x, y); if (h !== hover) { hover = h; mgraphics.redraw(); } }
function onidleout() { hover = -1; mgraphics.redraw(); }
// How many band dots sit on top of dot b (within 3 px). With no signal they all stack in one spot.
function stacked(b) {
    var g = geom(), r = range(), n = 0, p = cur[b];
    var bx = px(g, p[0] < -900 ? r[0] : p[0]), by = py(g, p[1] < -900 ? r[0] : p[1]);
    for (var k = 0; k < nb; k++) {
        var q = cur[k];
        if (!q || k === b) continue;
        var dx = px(g, q[0] < -900 ? r[0] : q[0]) - bx, dy = py(g, q[1] < -900 ? r[0] : q[1]) - by;
        if (dx * dx + dy * dy < 9) n++;
    }
    return n;
}
function onclick(x, y) {
    var b = nearest(x, y);
    if (b >= 0 && aud < 0 && stacked(b) >= 3) return; // ambiguous pile (usually silence): don't solo a hidden band
    if (b < 0) { if (aud >= 0) outlet(0, 'audition', aud); return; }
    outlet(0, 'audition', b);
}
function clear() { trails = []; cur = []; mgraphics.redraw(); }
function anything() {}
