// Amalgama whole-file contention map (top strip of the Expand window). Computed in Node over one length
// of A's timeline from both sidecars, the current settings, rates and offsets (debounced 500 ms).
// Bars: A's ownership share from the bottom, B's from the top; the line is predicted contention.
// The playhead is A's. Click to seek: both playheads move, keeping their relative offset.
autowatch = 1;
inlets = 1;
outlets = 1; // seekfrac <0..1>
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("amalgama-theme.js");

var data = null, stateBuf = null, pos = -1;

function size() {
    var s = mgraphics.size;
    if (s && s.length > 1 && s[0] > 0) return [s[0], s[1]];
    return [box.rect[2] - box.rect[0], box.rect[3] - box.rect[1]];
}
function paint() {
    var s = size(), w = s[0], h = s[1];
    thWell(0, 0, w, h);
    if (!data || !data.columns) { thText('Load file A to see its contention map', w / 2, h / 2 + 3, THEME.dim, THEME.size, 1); return; }
    var n = data.columns, cw = w / n, i;
    thColor(THEME.line1, 0.55);
    for (i = 0; i < n; i++) { var a = data.shareA[i] * (h - 2); if (a > 0.3) mgraphics.rectangle(i * cw, h - 1 - a, Math.max(1, cw), a); }
    mgraphics.fill();
    thColor(THEME.line2, 0.55);
    for (i = 0; i < n; i++) { var b = data.shareB[i] * (h - 2); if (b > 0.3) mgraphics.rectangle(i * cw, 1, Math.max(1, cw), b); }
    mgraphics.fill();
    thColor(THEME.text, 0.9);
    mgraphics.set_line_width(1);
    for (i = 0; i < n; i++) { var x = (i + 0.5) * cw, y = h - 1 - data.contention[i] * (h - 2); if (i === 0) mgraphics.move_to(x, y); else mgraphics.line_to(x, y); }
    mgraphics.stroke();
    if (pos >= 0 && data.durA > 0) thRect(Math.min(w - 1, pos / data.durA * w), 0, 1, h, THEME.handle1);
    thText('Contention', 5, 11, THEME.text, THEME.readout);
}
function mapdata(name) {
    try {
        var d = new Dict(String(name)), cols = Number(d.get('columns'));
        if (!cols) { data = null; mgraphics.redraw(); return; }
        var arr = function (k) { var a = d.get(k); return a && a.length ? a : []; };
        data = { columns: cols, durA: Number(d.get('durA')), contention: arr('contention'), shareA: arr('shareA'), shareB: arr('shareB') };
    } catch (e) { data = null; }
    mgraphics.redraw();
}
function statebuf(n) { try { stateBuf = new Buffer(String(n)); } catch (e) { stateBuf = null; } }
function tick() {
    if (!stateBuf || !data) return;
    var p = stateBuf.peek(1, 388, 1);
    if (Math.abs(p - pos) > data.durA / 2000) { pos = p; mgraphics.redraw(); }
}
function onclick(x) { var s = size(); outlet(0, 'seekfrac', Math.max(0, Math.min(1, x / s[0]))); }
function settings() {}
function anything() {}
