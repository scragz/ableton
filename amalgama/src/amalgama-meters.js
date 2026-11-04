// Amalgama Signals: the four control outputs (contention, share A, flip rate, live share) as level
// meters read from the engine state buffer, with the name of each mapped target underneath.
// Display only (ignoreclick); the Map / x buttons are native live.text widgets beside each row.
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("amalgama-theme.js");

var NAMES = ['Contention', 'Share A', 'Flip Rate', 'Live Share'];
var ROW = 34, MW = 70;
var vals = [0, 0, 0, 0], names = ['', '', '', ''], stateBuf = null;

function paint() {
    for (var i = 0; i < 4; i++) {
        var y = i * ROW;
        thText(NAMES[i], 0, y + 9, THEME.text, THEME.size);
        thMeter(0, y + 13, MW, 4, vals[i], i === 1 ? THEME.line1 : THEME.meter);
        if (names[i]) thText(thFit(names[i], 120, THEME.readout), 0, y + 28, THEME.dim, THEME.readout);
    }
}
function statebuf(n) { try { stateBuf = new Buffer(String(n)); } catch (e) { stateBuf = null; } }
function tick() {
    if (!stateBuf) return;
    var a = stateBuf.peek(1, 384, 4), ch = false;
    if (!a || a.length < 4) return;
    for (var i = 0; i < 4; i++) { var x = Math.round(a[i] * 70) / 70; if (x !== vals[i]) { vals[i] = x; ch = true; } }
    if (ch) mgraphics.redraw();
}
function mapname(n) { n = Math.round(n); if (n < 1 || n > 4) return; names[n - 1] = arrayfromargs(arguments).slice(1).join(' '); mgraphics.redraw(); }
function anything() {}
