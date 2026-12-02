// Amalgama tuning beacon (after Spectraphon's): the ratio of the two files' effective rates (base rates,
// Link, attraction detune) reduced to one octave. Lights the line-two colour for unison / octave, fifth and
// fourth, the handle-two colour for thirds and sixths (just ratios, within 12 cents); shows the ratio, the
// interval and the cents error. Display only (ignoreclick); reads the engine state buffer.
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("amalgama-theme.js");

var JUST = [[1, 1, 'octave', 1], [3, 2, 'fifth', 1], [4, 3, 'fourth', 1], [5, 4, 'maj 3rd', 2], [6, 5, 'min 3rd', 2],
    [5, 3, 'maj 6th', 2], [8, 5, 'min 6th', 2], [2, 1, 'octave', 1]];
var TOL = 12; // cents
var stateBuf = null, ratio = 1, hit = null;

function size() {
    var s = mgraphics.size;
    if (s && s.length > 1 && s[0] > 0) return [s[0], s[1]];
    return [box.rect[2] - box.rect[0], box.rect[3] - box.rect[1]];
}
function log2(x) { return Math.log(x) / Math.LN2; }
// nearest just interval to an octave-reduced ratio: [name, colour class, cents error] or null
function classify(r) {
    if (!(r > 0)) return null;
    var red = r / Math.pow(2, Math.floor(log2(r) + 1e-9)), best = null;
    for (var i = 0; i < JUST.length; i++) {
        var c = 1200 * log2(red / (JUST[i][0] / JUST[i][1]));
        if (Math.abs(c) <= TOL && (!best || Math.abs(c) < Math.abs(best[2]))) best = [JUST[i][2], JUST[i][3], c];
    }
    return best;
}

function paint() {
    var s = size(), w = s[0], h = s[1];
    thWell(0, 0, w, h);
    var col = hit ? (hit[1] === 1 ? THEME.line2 : THEME.handle2) : THEME.line;
    thColor(col);
    mgraphics.ellipse(5, h / 2 - 5, 10, 10);
    mgraphics.fill();
    thText('B:A ×' + ratio.toFixed(3), 20, 11, THEME.text, THEME.readout);
    var t = hit ? hit[0] + (Math.abs(hit[2]) >= 0.5 ? ' ' + (hit[2] > 0 ? '+' : '') + Math.round(hit[2]) + 'c' : '') : '';
    thText(thFit(t, w - 24, THEME.readout), 20, h - 5, hit ? THEME.text : THEME.dim, THEME.readout);
}
function statebuf(n) { try { stateBuf = new Buffer(String(n)); } catch (e) { stateBuf = null; } }
function settings() {}
function tick() {
    if (!stateBuf) return;
    var a = stateBuf.peek(1, 657, 2);
    if (!a || a.length < 2 || !(a[0] > 0) || !(a[1] > 0)) return;
    var r = a[1] / a[0];
    if (Math.abs(r - ratio) > 0.0005) { ratio = r; hit = classify(r); mgraphics.redraw(); }
}
function anything() {}
