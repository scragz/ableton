// Pneuma Flow display: the last ~5.5 s of the breath (bars, brighter on the exhale) and the gust
// (line), a level meter per layer, and the four resonator voices (note, gate, ring level). Unclickable.
// View buffer layout (scripts/dsp.py): 0 breath env, 1 stage, 3 gust, 4-6 Air / Hiss / Breath levels,
// 8-11 resonator envelopes, 12-15 their Hz, 16 limiter gain, 19 output level, 20-23 gates, 24 gust depth.
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("pneuma.theme.js");

var W = PN.FLOW[2], H = PN.FLOW[3], N = W - 8;
var NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
var view = null, d = [], values = { ramt: 0 }, used = [0, 0, 0, 0];
var hb = [], hs = [], hg = [], head = 0, i0;
for (i0 = 0; i0 < N; i0++) { hb.push(0); hs.push(0); hg.push(-1); }

function viewbuffer(name) { view = new Buffer(name); }
function value(k, v) { values[k] = v; }
function voice(i, n) { if (i >= 0 && i < 4) used[i] = 1; }
function bang() { mgraphics.redraw(); }

function dbOf(x) { return x > 0 ? 20 * Math.log(x) / Math.LN10 : -120; }
function noteName(hz) {
    if (!(hz > 0)) return '';
    var n = 69 + 12 * Math.log(hz / 440) / Math.LN2, r = Math.round(n);
    return NOTES[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 2);
}

function tick() {
    if (view) { try { d = view.peek(1, 0, 25); } catch (e) {} }
    head = (head + 1) % N;
    hb[head] = Math.max(0, Math.min(1, d[0] || 0));
    hs[head] = Math.round(d[1] || 0);
    hg[head] = (d[24] || 0) > 0.005 ? Math.max(0, Math.min(1, d[3] || 0)) : -1;
    mgraphics.redraw();
}

function paint() {
    var x0 = 4, top = 6, base = 80, i, k;
    thWell(0, 0, W, H);
    thLine(x0, base + 0.5, x0 + N, base + 0.5, THEME.line);
    // Oldest at the left, newest at the right.
    for (i = 0; i < N; i++) {
        k = (head + 1 + i) % N;
        var v = hb[k];
        if (v > 0.002) thRect(x0 + i, base - v * (base - top), 1, v * (base - top), THEME.line1, hs[k] === 1 ? 0.35 : 0.8);
    }
    thColor(THEME.line2);
    mgraphics.set_line_width(1);
    mgraphics.new_path();
    var pen = false;
    for (i = 0; i < N; i++) {
        k = (head + 1 + i) % N;
        if (hg[k] < 0) { pen = false; continue; }
        var y = base - hg[k] * (base - top);
        if (!pen) { mgraphics.move_to(x0 + i + 0.5, y); pen = true; } else mgraphics.line_to(x0 + i + 0.5, y);
    }
    mgraphics.stroke();
    // Layers: label over a meter, -60..0 dB.
    var names = ['Air', 'Hiss', 'Breath'], cw = N / 3;
    for (i = 0; i < 3; i++) {
        var cx = x0 + i * cw;
        thText(names[i], cx + 1, 95, THEME.dim, THEME.size);
        thMeter(cx + 1, 99, cw - 5, 3, (dbOf(d[4 + i] || 0) + 60) / 60, THEME.meter);
    }
    // Resonator voices: note name, lit square while gated, ring level. Dim when Amount is 0.
    var vw = N / 4, live = values.ramt > 0;
    for (i = 0; i < 4; i++) {
        var vx = x0 + i * vw;
        if (used[i]) thText(thFit(noteName(d[12 + i]), vw - 10), vx + 1, 119, live ? THEME.text : THEME.dim, THEME.readout);
        if ((d[20 + i] || 0) > 0.5) thRect(vx + vw - 7, 113, 4, 4, live ? THEME.accent : THEME.dim);
        thMeter(vx + 1, 124, vw - 5, 3, live ? (d[8 + i] || 0) : 0, THEME.meter);
    }
}
