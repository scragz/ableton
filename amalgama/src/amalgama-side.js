// Amalgama side status (jsarguments: A | B, pos | mod). Display only (ignoreclick).
//   pos: what the file's Source is doing - Follow offset, Scan / Array position (bar + marker), array slot
//        and rows, capture progress.
//   mod: the side's modulation value as a bipolar bar (unipolar sources fill from the left).
// Reads the engine state buffer; source / slot / mod settings come from the control script (srcinfo).
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("amalgama-theme.js");

var SLOT = jsarguments.length > 1 ? String(jsarguments[1]) : 'A';
var KIND = jsarguments.length > 2 ? String(jsarguments[2]) : 'pos';
var stateBuf = null;
var info = { src: 0, slot: 1, mod: 0, clock: 0 };
var cur = { pos: 0, rows: 0, cap: 0, row: 0, mod: 0, off: 0 };

function size() {
    var s = mgraphics.size;
    if (s && s.length > 1 && s[0] > 0) return [s[0], s[1]];
    return [box.rect[2] - box.rect[0], box.rect[3] - box.rect[1]];
}
function hue() { return SLOT === 'A' ? THEME.line1 : THEME.line2; }

function paint() {
    var s = size(), w = s[0], h = s[1];
    thWell(0, 0, w, h);
    if (KIND === 'mod') {
        if (!info.mod) { thText('Off', 4, h - 3.5, THEME.dim, THEME.readout); return; }
        var uni = info.mod === 1 || info.mod === 2, mid = uni ? 1 : w / 2, v = Math.max(-1, Math.min(1, cur.mod));
        var x0 = uni ? 1 : Math.min(mid, mid + v * (w / 2 - 1)), ww = uni ? v * (w - 2) : Math.abs(v) * (w / 2 - 1);
        thRect(x0, 2, Math.max(1, ww), h - 4, hue(), 0.8);
        if (!uni) thRect(mid, 1, 1, h - 2, THEME.line);
        return;
    }
    var txt, col = THEME.dim;
    if (cur.cap) {
        thRect(1, 1, (w - 2) * Math.min(1, cur.row / 1024), h - 2, THEME.handle2, 0.5);
        txt = 'Capturing slot ' + info.slot + ' · ' + cur.row;
        col = THEME.text;
    } else if (info.src === 0) {
        txt = Math.abs(cur.off) < 0.005 ? 'Follow' : 'Follow ' + (cur.off > 0 ? '+' : '') + cur.off.toFixed(2) + ' s';
    } else {
        var x = 1 + cur.pos * (w - 3);
        thRect(1, h - 3, w - 2, 2, THEME.line);
        thRect(x, 1, 2, h - 2, hue());
        txt = info.src === 1 ? 'Scan ' + Math.round(cur.pos * 100) + '%'
            : (cur.rows ? 'Array ' + info.slot + ' · ' + cur.rows + ' rows' : 'Array ' + info.slot + ' · empty');
        col = THEME.text;
    }
    thText(thFit(txt, w - 8, THEME.readout), 5, h - 3.5, col, THEME.readout);
}
function statebuf(n) { try { stateBuf = new Buffer(String(n)); } catch (e) { stateBuf = null; } }
// srcinfo <A|B> <src 0-2> <slot 1-16> <mod 0-6> <clock>
function srcinfo(s, src, slot, mod, clock) {
    if (String(s) !== SLOT) return;
    info = { src: Math.round(Number(src)), slot: Math.round(Number(slot)), mod: Math.round(Number(mod)), clock: Math.round(Number(clock)) };
    mgraphics.redraw();
}
function settings() {}
function tick() {
    if (!stateBuf) return;
    var a = stateBuf.peek(1, 661, 16);
    if (!a || a.length < 16) return;
    var i = SLOT === 'A' ? 0 : 1;
    var n = { cap: a[i * 2] > 0.5 ? 1 : 0, row: Math.round(a[i * 2 + 1]), pos: a[4 + i], mod: a[6 + i], rows: Math.round(a[8 + i]), off: a[14 + i] };
    var ch = KIND === 'mod' ? Math.abs(n.mod - cur.mod) > 0.01
        : n.cap !== cur.cap || n.row !== cur.row || Math.abs(n.pos - cur.pos) > 0.002 || n.rows !== cur.rows || Math.abs(n.off - cur.off) > 0.004;
    if (ch) { cur = n; mgraphics.redraw(); }
}
function anything() {}
