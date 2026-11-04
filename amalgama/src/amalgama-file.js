// Amalgama file display (one per file; jsarguments: A or B). Sits on top of the file's live.drop,
// click-through: name, duration / rate / channels, sidecar state (cached / analyzing 43% / stale /
// error / missing), a level overview of the whole file with the playhead, and analysis progress.
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("amalgama-theme.js");

var SLOT = jsarguments.length > 1 ? String(jsarguments[1]) : 'A';
var st = { code: 'empty', text: '' }, inf = { name: '', dur: 0, sr: 0, ch: 0 }, ov = null, prog = -1, pos = -1;
var stateBuf = null, eff = 1; // effective rate (base x attraction detune)

function size() {
    var s = mgraphics.size;
    if (s && s.length > 1 && s[0] > 0) return [s[0], s[1]];
    return [box.rect[2] - box.rect[0], box.rect[3] - box.rect[1]];
}
function clock(s) {
    s = Math.max(0, Math.round(s));
    var h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (x < 10 ? '0' : '') + x;
}
function hue() { return SLOT === 'A' ? THEME.line1 : THEME.line2; }

function paint() {
    var s = size(), w = s[0], h = s[1];
    thWell(0, 0, w, h);
    thRect(0, 0, 3, h, hue());
    if (!inf.name && st.code !== 'missing' && st.code !== 'error') {
        thText('Drop File ' + SLOT + ' Here', w / 2, h / 2 + 3, THEME.dim, THEME.size, 1);
        return;
    }
    var dur = inf.dur > 0 ? clock(inf.dur) : '';
    var meta = inf.dur > 0 ? dur + ' · ' + (inf.sr / 1000).toFixed(1) + 'k · ' + (inf.ch > 1 ? 'St' : 'Mo') : '';
    var mw = meta ? thMeasure(meta, THEME.readout) + 6 : 0;
    thText(thFit(inf.name || '—', w - 12 - mw, THEME.readout), 7, 11, THEME.text, THEME.readout);
    if (meta) thText(meta, w - 4, 11, THEME.dim, THEME.readout, 2);
    var col = st.code === 'error' || st.code === 'missing' ? THEME.handle2 : st.code === 'ready' ? THEME.text : THEME.dim;
    var rt = Math.abs(eff - 1) > 0.0005 ? '×' + eff.toFixed(3) : '';
    var rw = rt ? thMeasure(rt, THEME.readout) + 6 : 0;
    thText(thFit(st.text || '', w - 12 - rw, THEME.readout), 7, 23, col, THEME.readout);
    if (rt) thText(rt, w - 4, 23, THEME.accent, THEME.readout, 2);
    // overview strip + playhead
    var oy = h - 8, oh = 6;
    if (ov) {
        thColor(hue(), 0.55);
        for (var x = 0; x < w - 8; x++) {
            var b = Math.min(ov.length - 1, Math.floor(x * ov.length / (w - 8)));
            var hh = Math.max(0.5, ov[b] * oh);
            mgraphics.rectangle(4 + x, oy + oh - hh, 1, hh);
        }
        mgraphics.fill();
    }
    if (pos >= 0 && inf.dur > 0) thRect(4 + Math.min(1, pos / inf.dur) * (w - 9), oy - 1, 1, oh + 1, THEME.handle1);
    if (prog >= 0) {
        thRect(4, h - 2, w - 8, 1, THEME.line);
        thRect(4, h - 2, (w - 8) * Math.min(1, prog), 1, THEME.accent);
    }
}

function status(code) { st = { code: String(code), text: arrayfromargs(arguments).slice(1).join(' ') }; if (st.code === 'ready') prog = -1; mgraphics.redraw(); }
function fileinfo(dur, sr, ch) { inf.dur = Number(dur); inf.sr = Number(sr); inf.ch = Number(ch); inf.name = arrayfromargs(arguments).slice(3).join(' '); mgraphics.redraw(); }
function overview() { ov = arrayfromargs(arguments); if (ov.length < 2) ov = null; mgraphics.redraw(); }
function progress(f) { prog = Number(f); mgraphics.redraw(); }
function clear() { ov = null; prog = -1; pos = -1; inf = { name: '', dur: 0, sr: 0, ch: 0 }; mgraphics.redraw(); }
function statebuf(n) { try { stateBuf = new Buffer(String(n)); } catch (e) { stateBuf = null; } }
function settings() {}
function tick() {
    if (!stateBuf || !(inf.dur > 0)) return;
    var p = stateBuf.peek(1, SLOT === 'A' ? 388 : 389, 1);
    var e = stateBuf.peek(1, SLOT === 'A' ? 657 : 658, 1);
    if (e > 0.01 && Math.abs(e - eff) > 0.0005) { eff = e; mgraphics.redraw(); }
    if (Math.abs(p - pos) * 200 / inf.dur >= 0.5) { pos = p; mgraphics.redraw(); }
}
function anything() {}
