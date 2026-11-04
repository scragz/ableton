// Amalgama ownership ribbon (strip and window instances). Bands on Y (low at the bottom), time on X,
// 40 ms per column. Left of the playhead (at 1/3) is history: what the engine did, sampled from the
// state buffer. Right of it is the forecast: the engine run forward in Node on a copy of its state
// (src/amalgama-core.js), shifted left as it ages. A = hue 1, B = hue 2, live = hue 3; contested bands
// (scores within H) desaturate toward grey; brightness is the combined band level. With Live on, the
// live input's band levels draw as a line at the playhead.
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("amalgama-theme.js");

var COLMS = 40;
var stateBuf = null, hist = [], histCap = 512, lastCol = 0, nb = 32;
var fc = null, fcAt = 0; // forecast: { cols, nb, codes: Int16Array }, time received
var set = { mode: 0, alloc: 0, hyst: 1, hystDb: 3, beta: 0.5, nb: 32, live: 0, floor: -70 };
var liveLv = null;

function size() {
    var s = mgraphics.size;
    if (s && s.length > 1 && s[0] > 0) return [s[0], s[1]];
    return [box.rect[2] - box.rect[0], box.rect[3] - box.rect[1]];
}
function zeros(n) { var a = []; for (var i = 0; i < n; i++) a.push(0); return a; }
function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1]; }
function palette() {
    var gray = [0.5, 0.5, 0.5, 1], base = [null, THEME.line1, THEME.line2, THEME.handle2], pal = [];
    for (var code = 0; code < 128; code++) {
        var o = code & 3, con = (code >> 2) & 1, lvl = code >> 3;
        if (!o) { pal.push(null); continue; }
        var c = con ? mix(base[o], gray, 0.6) : base[o];
        pal.push([c[0], c[1], c[2], 0.12 + 0.88 * lvl / 15]);
    }
    return pal;
}
// Draw one column of packed codes (nb rows), coalescing equal neighbours into one rect.
function column(codes, off, n, x, w, h, pal) {
    var rh = h / n, b = 0;
    while (b < n) {
        var c = codes[off + b], e = b + 1;
        while (e < n && codes[off + e] === c) e++;
        var col = pal[c & 127];
        if (col) { mgraphics.set_source_rgba(col[0], col[1], col[2], col[3]); mgraphics.rectangle(x, h - e * rh, w, (e - b) * rh); mgraphics.fill(); }
        b = e;
    }
}

function paint() {
    var s = size(), w = s[0], h = s[1], i;
    var pxc = w > 400 ? 2 : 1, playX = Math.round(w / 3);
    var pal = palette();
    thWell(0, 0, w, h);
    // history, newest at the playhead
    var nh = Math.min(hist.length, Math.ceil(playX / pxc));
    for (i = 0; i < nh; i++) {
        var colm = hist[hist.length - 1 - i];
        column(colm.codes, 0, colm.nb, playX - (i + 1) * pxc, pxc, h, pal);
    }
    // forecast, aged
    if (fc) {
        var age = Math.floor((Date.now() - fcAt) / COLMS);
        for (i = age; i < fc.cols; i++) {
            var x = playX + (i - age) * pxc;
            if (x >= w) break;
            column(fc.codes, i * fc.nb, fc.nb, x, pxc, h, pal);
        }
        thRect(playX, 0, w - playX, h, THEME.well, 0.25);
    }
    // live band levels at the playhead
    if (set.live && liveLv) {
        thColor(THEME.handle2, 0.9);
        mgraphics.set_line_width(1);
        var n = liveLv.length, rh = h / n;
        for (i = 0; i < n; i++) {
            var lx = playX + 1 + Math.max(0, Math.min(1, (liveLv[i] - set.floor) / 60)) * (w - playX) * 0.4;
            var ly = h - (i + 0.5) * rh;
            if (i === 0) mgraphics.move_to(lx, ly); else mgraphics.line_to(lx, ly);
        }
        mgraphics.stroke();
    }
    thRect(playX, 0, 1, h, THEME.handle1);
}

function statebuf(n) { try { stateBuf = new Buffer(String(n)); } catch (e) { stateBuf = null; } }
function settings(mode, alloc, hyst, hystDb, beta, nbv, mirror, live, floorDb) {
    set = { mode: mode, alloc: alloc, hyst: hyst, hystDb: hystDb, beta: beta, nb: nbv, live: live, floor: floorDb };
}
// Same packing as Core.packColumn: owner + 4 * contested + 8 * level.
function sampleColumn(st) {
    var n = Math.round(st[393]) === 16 ? 16 : 32, codes = zeros(n);
    var H = set.hyst ? Math.max(0.5, set.hystDb) : 1.5;
    for (var b = 0; b < n; b++) {
        var o = Math.round(st[192 + b]) + 1;
        var sa = st[b], sb = st[32 + b], both = sa > -900 && sb > -900;
        var con = both && Math.abs(sa - sb) < H ? 1 : 0;
        var p = 0;
        for (var k = 0; k < 3; k++) { var sv = st[k * 32 + b]; if (sv > -900) p += Math.pow(10, st[224 + k * 32 + b] / 10); }
        var db = p > 0 ? 10 * Math.log(p) / Math.LN10 : -200;
        var lvl = Math.max(0, Math.min(15, Math.round((db - set.floor) / 60 * 15)));
        codes[b] = o + 4 * con + 8 * lvl;
    }
    return { nb: n, codes: codes };
}
function tick() {
    if (!stateBuf) return;
    var now = Date.now();
    if (now - lastCol < COLMS) { if (fc) mgraphics.redraw(); return; }
    var steps = Math.min(8, Math.floor((now - lastCol) / COLMS));
    lastCol = lastCol ? lastCol + steps * COLMS : now;
    if (now - lastCol > 200) lastCol = now;
    var st = stateBuf.peek(1, 0, 400);
    if (!st || st.length < 400) return;
    var c = sampleColumn(st);
    for (var i = 0; i < steps; i++) hist.push(c);
    while (hist.length > histCap) hist.shift();
    if (set.live && st[396] > 0.5) {
        liveLv = [];
        for (var b = 0; b < c.nb; b++) liveLv.push(st[288 + b]);
    } else liveLv = null;
    mgraphics.redraw();
}
function forecast(name) {
    try {
        var d = new Dict(String(name));
        var cols = Number(d.get('cols')), n = Number(d.get('nb')), data = d.get('data');
        if (!cols || !data) return;
        var codes = zeros(cols * n), per = Math.ceil(n / 4);
        for (var c = 0; c < cols; c++) for (var q = 0; q < per; q++) {
            var vv = data[c * per + q];
            for (var j = 0; j < 4 && q * 4 + j < n; j++) codes[c * n + q * 4 + j] = (vv >> (7 * j)) & 127;
        }
        fc = { cols: cols, nb: n, codes: codes };
        fcAt = Date.now();
    } catch (e) {}
}
function clear() { hist = []; fc = null; mgraphics.redraw(); }
function anything() {}
