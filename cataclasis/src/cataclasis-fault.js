// Two small views. Only the field has a mouse handler. No timer writes Live state.
autowatch = 1;
inlets = 1;
outlets = 1;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include('cataclasis-theme.js');

var isMeter = jsarguments[1] === 'meters';
var view = null, d = [], ticket = 0, lastTile = -1, hits = 0, historyBars = [];
var levels = [0, 0], flash = 0;
var x0 = 6, y0 = 5, cw = 18, ch = 15;

function viewbuffer(name) { view = new Buffer(name); }
function bang() { mgraphics.redraw(); }
function tick() {
    if (!view) return;
    try { d = view.peek(1, 0, 149); } catch (err) { return; }
    if (!d || d.length < 149) return;
    if (isMeter) {
        flash = d[148] > 0 && d[148] < 0.995 ? 6 : Math.max(0, flash - 1);
        for (var i = 0; i < 2; i++) {
            levels[i] = Math.max(d[146 + i], levels[i] * 0.84);
        }
    } else {
        var delta = (d[144] + 1000000 - hits) % 1000000;
        historyBars.push(delta);
        if (historyBars.length > 144) historyBars.shift();
        hits = d[144];
    }
    mgraphics.redraw();
}

function paint() {
    var i, j, k, x, y, v, a, h, sum = 0;
    if (isMeter) {
        thWell(0, 0, 44, 48);
        for (i = 0; i < 2; i++) {
            x = 5 + i * 18;
            h = Math.max(0, Math.min(1, 1 + Math.log(Math.max(1e-6, levels[i])) / Math.log(1000))) * 27;
            thRect(x, 5, 15, 28, THEME.line);
            thRect(x, 33 - h, 15, h, THEME.meter);
            if (flash) thRect(x, 4, 15, 2, THEME.handle2);
            thText(i ? 'R' : 'L', x + 7, 44, THEME.dim, 9, 1);
        }
        return;
    }
    thWell(0, 0, 228, 116);
    var cold = THEME.line2, hot = THEME.line1, frame = THEME.line, lit = THEME.text;
    for (j = 0; j < 6; j++) {
        y = y0 + (5 - j) * ch;
        for (i = 0; i < 12; i++) {
            k = 12 * j + i;
            x = x0 + cw * i;
            v = Math.min(1, d[k] || 0);
            a = Math.min(1, d[72 + k] || 0);
            sum += v;
            thRect(x, y, 16, 13, frame);
            if (v > 0) thRect(x, y + 13 * (1 - v), 16, 13 * v, v >= 1 ? hot : cold, 0.23 + 0.55 * v);
            if (a > 0.04) {
                thRect(x, y, 16, 13, hot, a);
                // The split points towards the nearest edge of the cell.
                var dx = (k % 3 - 1) * 3;
                thLine(x + 9 + dx, y, x + 6, y + 7, lit, 1, a);
                thLine(x + 6, y + 7, x + 11 - dx, y + 13, lit, 1, a);
            }
            if (k === lastTile) thFrame(x, y, 16, 13, lit);
        }
    }
    thLine(6, 106.5, 149, 106.5, frame);
    for (i = 0; i < historyBars.length; i++) {
        h = Math.min(7, Math.sqrt(historyBars[i]) * 1.6);
        if (h > 0) thRect(150 - historyBars.length + i, 106 - h, 1, h * 2, hot);
    }
    thText(d[145] ? 'Hold' : 'Stress', 156, 109, d[145] ? hot : THEME.dim, 9);
    thText(Math.round(sum * 100 / 72) + '%', 220, 109, lit, 9.5, 2);
}

function sendEvent(name, tile) {
    ticket = (ticket % 13000) + 1;
    outlet(0, 'c_' + name, ticket * 72 + tile);
}
function touch(x, y) {
    var col = Math.floor((x - x0) / cw), row = Math.floor((y - y0) / ch);
    if (col < 0 || col > 11 || row < 0 || row > 5) return;
    var tile = (5 - row) * 12 + col;
    if (tile === lastTile) return;
    lastTile = tile;
    sendEvent('touch', tile);
    mgraphics.redraw();
}
function onclick(x, y) { lastTile = -1; touch(x, y); }
function ondrag(x, y, button) {
    if (button) touch(x, y);
    else { lastTile = -1; mgraphics.redraw(); }
}

function unlight(name) {
    var b = this.patcher.getnamed(name);
    if (b) b.message('set', 0);
}
var offR = new Task(function () { unlight('rupture'); }, this);
var offD = new Task(function () { unlight('drain'); }, this);
function rupture() { sendEvent('rupture', 0); offR.cancel(); offR.schedule(120); }
function drain() { sendEvent('drain', 0); offD.cancel(); offD.schedule(120); }
function notifydeleted() { offR.cancel(); offD.cancel(); }
