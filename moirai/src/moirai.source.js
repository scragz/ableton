// Moirai source display: the dropped sample's waveform, each fate's window (shaded in its colour) and
// read head (drawn at sub-pixel positions: on a long file a head moves well under a pixel per frame), the
// file name, and along the bottom one lane per fate with the head's progress through its own window, which
// sweeps the full width every pass. Sits over the live.drop and lets drops through (ignoreclick). In Live mode
// it says so instead. View buffer layout: scripts/dsp.py (fate f at f * 16: 5 window start, 6 window
// length, 7 read head, 10 window gain, as fractions of the file; 48 frames, 49 input mode; 59-61 the
// heads' progress through their windows).
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("moirai.theme.js");

var W = MO.LAYOUT.wells.source[2], H = MO.LAYOUT.wells.source[3];
var view = null, d = [], srcName = '', fname = '', info = '', wave = [], live = 0, frames = 0, stage = '', ovFail = '';
function fateColor(i) { return [THEME.line1, THEME.line2, THEME.handle2][i]; }
function viewbuffer(name) { view = new Buffer(name); }
function srcbuffer(name) { srcName = String(name); }
function state(k, v) { if (String(k) === 'input') { live = Number(v) > 0.5 ? 1 : 0; mgraphics.redraw(); } }
function anything() {}
function bang() { mgraphics.redraw(); }

function status(t) { stage = arguments.length ? arrayfromargs(arguments).join(' ') : ''; mgraphics.redraw(); }
function file(name, fr, ch, sr) {
    fname = String(name);
    frames = Number(fr) || 0; ch = Number(ch); sr = Number(sr);
    info = frames > 0 ? (ch > 1 ? ch + ' ch' : 'mono') + (sr > 0 ? ', ' + (frames / sr).toFixed(1) + ' s' : '') : 'loading';
    if (!(frames > 0)) { wave = []; ovFail = ''; }
    mgraphics.redraw();
}
// Waveform overview: per column, the peak of 8 short reads spread across it (cheap even for an hour-long
// file). Buffer.peek(channel, frame, count): channel counts from 1. A failure only loses the picture.
function loaded() {
    var out = [];
    ovFail = '';
    try {
        var b = new Buffer(srcName), n = b.framecount(), cols = W - 4, i, j, k, a, pk, len, step;
        if (!(n > 0)) { ovFail = 'no overview'; mgraphics.redraw(); return; }
        len = Math.max(1, Math.floor(n / cols));
        step = Math.max(1, Math.floor(len / 8));
        for (i = 0; i < cols; i++) {
            pk = 0;
            for (j = 0; j < 8; j++) {
                a = b.peek(1, Math.min(n - 1, Math.floor(i * n / cols) + j * step), Math.min(4, len));
                if (typeof a === 'number') a = [a];
                for (k = 0; a && k < a.length; k++) pk = Math.max(pk, Math.abs(Number(a[k]) || 0));
            }
            out.push(pk);
        }
        wave = out;
    } catch (e) { ovFail = 'no overview'; }
    mgraphics.redraw();
}
function tick() {
    if (view) { try { d = view.peek(1, 0, 62); } catch (e) {} }
    mgraphics.redraw();
}

function paint() {
    var i, f, x0 = 2, w = W - 4, mid = H / 2 + 2, amp = H / 2 - 13;
    thWell(0, 0, W, H);
    if (live) {
        thBoxText('Live Input', 0, 0, W, H, THEME.text, THEME.readout, 1);
        return;
    }
    if (!(frames > 0)) {
        // Not loaded yet: the file name and the stage (reading, or what went wrong).
        thBoxText(fname ? fname : 'Drop Sample', 0, 0, W, H - 14, fname ? THEME.text : THEME.dim, THEME.readout, 1);
        if (fname) thBoxText(stage ? stage : 'reading', 0, 14, W, H - 14, stage && stage !== 'reading' ? THEME.accent : THEME.dim, THEME.size, 1);
        return;
    }
    // windows, then waveform, then heads
    for (f = 0; f < 3; f++) {
        var b = f * 16, ws = d[b + 5] || 0, wl = Math.min(1, d[b + 6] || 0), c = fateColor(f);
        if (wl <= 0) continue;
        var y = 12 + f * 2;
        thRect(x0 + ws * w, y, Math.min(wl, 1 - ws) * w, H - y - 2, c, 0.12);
        if (ws + wl > 1) thRect(x0, y, (ws + wl - 1) * w, H - y - 2, c, 0.12);
    }
    if (!wave.length) thBoxText(ovFail || 'drawing', 0, 0, W, H, THEME.dim, THEME.size, 1);
    thColor(THEME.dim);
    for (i = 0; i < wave.length; i++) {
        var hgt = Math.max(1, Math.min(1, wave[i]) * amp);
        mgraphics.rectangle(x0 + i, mid - hgt, 1, hgt * 2);
    }
    mgraphics.fill();
    for (f = 0; f < 3; f++) {
        var rp = d[f * 16 + 7] || 0, g = d[f * 16 + 10] || 0;
        if ((d[f * 16 + 6] || 0) <= 0) continue;
        thRect(x0 + rp * w - 0.5, 12, 1, H - 22, fateColor(f), 0.35 + 0.65 * Math.max(0, Math.min(1, g)));
    }
    // Lanes: each fate's head through its own window, full width, so the motion shows on any file length.
    for (f = 0; f < 3; f++) {
        if ((d[f * 16 + 6] || 0) <= 0) continue;
        var pr = Math.max(0, Math.min(1, d[59 + f] || 0)), ly = H - 8 + f * 2;
        thRect(x0, ly, w, 1.5, fateColor(f), 0.15);
        thRect(x0, ly, pr * w, 1.5, fateColor(f), 0.6);
    }
    thText(thFit(fname, w - 50, THEME.size), 4, 10, THEME.text, THEME.size, 0);
    thText(stage ? stage : info, W - 4, 10, stage ? THEME.accent : THEME.dim, THEME.size, 2);
}
