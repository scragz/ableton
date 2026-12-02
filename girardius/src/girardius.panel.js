// Girardius face: section headers and dividers, the Ring display (partials of the last-struck bell
// and a meter per bell) and the Swing display (that bell on its yoke). Background only
// (ignoreclick): every control is a native live.* object on top.
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("girardius.theme.js");

// Must match the layout in scripts/build.py.
var SECTIONS = [[2, 0, 176, 168, 'Bell'], [180, 0, 212, 168, 'Partials'], [394, 0, 162, 168, 'Ring'],
    [558, 0, 110, 168, 'Strike'], [670, 0, 108, 168, 'Swing'], [780, 0, 104, 168, 'Space']];
var RING = [402, 20, 146, 140];
var BELL = [728, 46, 44, 106];
var NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
// View buffer layout (scripts/dsp.py): 0-3 env, 4-7 Hz, 8-11 swing phase, 12 last voice,
// 13 limiter gain, 14-17 gates, 20-31 partial levels of the last voice, 32-43 their ratios.
var view = null, d = [], values = { depth: 0, toll: 0 };

function viewbuffer(name) { view = new Buffer(name); }
function value(k, v) { values[k] = v; mgraphics.redraw(); }
function voice(i, n) { mgraphics.redraw(); }
function bang() { mgraphics.redraw(); }

function dbOf(x) { return x > 0 ? 20 * Math.log(x) / Math.LN10 : -120; }
function noteName(hz) {
    if (!(hz > 0)) return '';
    var n = 69 + 12 * Math.log(hz / 440) / Math.LN2, r = Math.round(n);
    return NOTES[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 2);
}
function swinging() { return values.toll > 0.5 || values.depth > 0; }

// Redraw only when something visible changes.
var shown = '';
function tick() {
    if (view) { try { d = view.peek(1, 0, 48); } catch (e) {} }
    var sig = '', i;
    for (i = 0; i < 4; i++) sig += Math.round(dbOf(d[i] || 0) / 2) + noteName(d[4 + i]) + (d[14 + i] > 0.5 ? '*' : '') + ',';
    for (i = 0; i < 12; i++) sig += Math.round(dbOf(d[20 + i] || 0) / 1.5) + ',';
    if (swinging()) sig += Math.round((d[8 + (d[12] || 0)] || 0) * 60);
    if (sig !== shown) { shown = sig; mgraphics.redraw(); }
}

function paint() {
    thSections(SECTIONS);
    ring();
    bell();
}

// Partials of the last-struck bell on a log-frequency axis (0.18x .. 20x the strike note), one line
// each, height by level; under them a meter and note name per bell.
function ring() {
    var x = RING[0], y = RING[1], w = RING[2], h = RING[3], i;
    thWell(x, y, w, h);
    var lo = Math.log(0.18), hi = Math.log(20), base = y + 88, top = y + 8;
    var oct = [0.25, 0.5, 1, 2, 4, 8, 16];
    for (i = 0; i < oct.length; i++) {
        var gx = Math.round(x + 4 + (w - 8) * (Math.log(oct[i]) - lo) / (hi - lo)) + 0.5;
        thLine(gx, top, gx, base, THEME.line);
    }
    thLine(x + 4, base + 0.5, x + w - 4, base + 0.5, THEME.line);
    for (i = 0; i < 12; i++) {
        var r = d[32 + i] || 0;
        if (!(r > 0)) continue;
        var px = Math.round(x + 4 + (w - 8) * (Math.log(r) - lo) / (hi - lo)) + 0.5;
        if (px < x + 2 || px > x + w - 2) continue;
        var lv = Math.max(0, Math.min(1, (dbOf(d[20 + i] || 0) + 66) / 66));
        if (lv > 0) thLine(px, base, px, base - Math.max(1, lv * (base - top)), i < 5 ? THEME.line1 : THEME.line2, 2);
    }
    var cw = (w - 8) / 4, last = d[12] || 0;
    for (i = 0; i < 4; i++) {
        var cx = x + 4 + i * cw, db = dbOf(d[i] || 0);
        thText(thFit(noteName(d[4 + i]), cw - 10), cx + 2, y + 108, i === last ? THEME.text : THEME.dim, THEME.readout);
        if (d[14 + i] > 0.5) thRect(cx + cw - 7, y + 102, 4, 4, THEME.accent);
        thMeter(cx + 2, y + 116, cw - 6, 3, (db + 60) / 60, THEME.meter);
    }
}

// The last-struck bell on its yoke, swinging with its phase when Swing or Toll is on.
function bell() {
    var x = BELL[0], y = BELL[1], w = BELL[2], h = BELL[3];
    thWell(x, y, w, h);
    var v = d[12] || 0, ph = d[8 + v] || 0, env = d[v] || 0;
    // Depth arrives in the dial's units (0-100 %); 100 % draws the same ±0.35 rad swing as Toll.
    var amt = values.toll > 0.5 ? 0.35 : 0.35 * values.depth / 100;
    var a = swinging() ? amt * Math.cos(2 * Math.PI * ph) : 0;
    var ox = x + w / 2, oy = y + 34, c = Math.cos(a), s = Math.sin(a);
    thLine(x + 6, oy + 0.5, x + w - 6, oy + 0.5, THEME.dim);
    // Outline in pivot coordinates (y down), rotated by a.
    var P = [[-3.5, 2], [3.5, 2], [5.5, 13], [6.5, 24], [10.5, 32], [-10.5, 32], [-6.5, 24], [-5.5, 13]];
    thColor(THEME.line1);
    mgraphics.set_line_width(1.2);
    mgraphics.new_path();
    for (var i = 0; i < P.length; i++) {
        var px = ox + P[i][0] * c - P[i][1] * s, py = oy + P[i][0] * s + P[i][1] * c;
        if (i === 0) mgraphics.move_to(px, py); else mgraphics.line_to(px, py);
    }
    mgraphics.close_path();
    var lv = Math.max(0, Math.min(1, (dbOf(env) + 60) / 60));
    if (lv > 0) { thColor(THEME.line1, 0.15 + 0.5 * lv); mgraphics.fill_preserve(); }
    thColor(THEME.line1);
    mgraphics.stroke();
    // The clapper hangs a little behind the swing.
    var b = a * 0.55, kx = ox - 31 * Math.sin(b), ky = oy + 31 * Math.cos(b);
    thLine(ox, oy + 4, kx, ky - 3, THEME.dim);
    thColor(THEME.handle1); mgraphics.ellipse(kx - 2.5, ky - 3, 5, 5); mgraphics.fill();
}
