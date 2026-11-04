// Amalgama contention trace. Strip: one scrolling line (contention). Window (taller than 60 px):
// the four control signals stacked, each with its name and current value. One column per UI tick.
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("amalgama-theme.js");

var NAMES = ['Contention', 'Share A', 'Flip Rate', 'Live Share'];
var stateBuf = null, rows = [[], [], [], []], cap = 1200;

function size() {
    var s = mgraphics.size;
    if (s && s.length > 1 && s[0] > 0) return [s[0], s[1]];
    return [box.rect[2] - box.rect[0], box.rect[3] - box.rect[1]];
}
function line(vals, x0, y0, w, h, color) {
    var n = Math.min(vals.length, Math.floor(w));
    if (n < 2) return;
    thColor(color);
    mgraphics.set_line_width(1);
    for (var i = 0; i < n; i++) {
        var vv = vals[vals.length - n + i], x = x0 + w - n + i, y = y0 + h - 1 - vv * (h - 2);
        if (i === 0) mgraphics.move_to(x, y); else mgraphics.line_to(x, y);
    }
    mgraphics.stroke();
}
function paint() {
    var s = size(), w = s[0], h = s[1];
    thWell(0, 0, w, h);
    if (h < 60) { line(rows[0], 0, 0, w, h, THEME.line1); return; }
    var rh = h / 4, colors = [THEME.text, THEME.line1, THEME.meter, THEME.handle2];
    for (var r = 0; r < 4; r++) {
        var y = r * rh;
        if (r) thRect(0, Math.round(y), w, 1, THEME.line);
        line(rows[r], 0, y + 4, w, rh - 6, colors[r]);
        var last = rows[r].length ? rows[r][rows[r].length - 1] : 0;
        thText(NAMES[r] + '  ' + last.toFixed(2), 5, y + 12, THEME.dim, THEME.readout);
    }
}
function statebuf(n) { try { stateBuf = new Buffer(String(n)); } catch (e) { stateBuf = null; } }
function tick() {
    if (!stateBuf) return;
    var a = stateBuf.peek(1, 384, 4);
    if (!a || a.length < 4) return;
    for (var r = 0; r < 4; r++) { rows[r].push(Math.max(0, Math.min(1, a[r]))); if (rows[r].length > cap) rows[r].shift(); }
    mgraphics.redraw();
}
function settings() {}
function anything() {}
