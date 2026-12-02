// Moirai wells: one script, seven instances (jsarguments: 0 Clotho, 1 Lachesis, 2 Atropos, 3 Output,
// 4-6 the LFO bars under each LFO's Shape menu).
// A fate's well: level (its envelope), actual speed, loop length, Rec lit while the tape is recording,
// Rev during a reversed fragment, Stop at standstill. The output well: level, limiter reduction, held key.
// View buffer layout: scripts/dsp.py (fate f at f * 16: 1 loop s, 2 speed, 3 recording, 4 envelope,
// 9 level gain, 13 direction; 50 limiter gain, 51 output level).
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("moirai.theme.js");

var which = jsarguments.length > 1 ? Number(jsarguments[1]) : 0;
var KEYS = ['strip' + MO.FATES[0], 'strip' + MO.FATES[1], 'strip' + MO.FATES[2], 'out', 'lfo1', 'lfo2', 'lfo3'];
var G = MO.LAYOUT.wells[KEYS[which]], W = G[2], H = G[3];
var NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
var view = null, d = [], nHeld = 0, lastNote = -1;
function fateColor(i) { return [THEME.line1, THEME.line2, THEME.handle2][i]; }
function viewbuffer(name) { view = new Buffer(name); }
function held(n, last) { nHeld = Number(n); lastNote = Number(last); }
function anything() {}
function bang() { mgraphics.redraw(); }
function tick() {
    if (view) { try { d = view.peek(1, 0, 60); } catch (e) {} }
    mgraphics.redraw();
}
function db(x) { return x > 0 ? 20 * Math.log(x) / Math.LN10 : -120; }
function lv(x) { return Math.max(0, Math.min(1, (db(x) + 60) / 60)); }

function paint() {
    thWell(0, 0, W, H);
    if (which >= 4) {
        // LFO value, bipolar from the centre.
        var v = Math.max(-1, Math.min(1, d[56 + which - 4] || 0)), c = W / 2;
        thRect(v >= 0 ? c : c + v * c, 0, Math.max(1, Math.abs(v) * c), H, THEME.meter);
        return;
    }
    if (which < 3) {
        var b = which * 16, e = (d[b + 4] || 0) * (d[b + 9] || 0), sp = d[b + 2] || 0, len = d[b + 1] || 0;
        var l = lv(e);
        if (l > 0) thRect(2, 2 + (H - 4) * (1 - l), 4, (H - 4) * l, fateColor(which));
        thText(sp.toFixed(Math.abs(sp) < 10 ? 2 : 1), W - 3, 12, THEME.text, THEME.readout, 2);
        thText(len.toFixed(len < 10 ? 1 : 0) + 's', W - 3, 26, THEME.text, THEME.readout, 2);
        var rec = (d[b + 3] || 0) > 0.5;
        thText('Rec', W - 3, 42, rec ? THEME.accent : THEME.dim, THEME.size, 2);
        var tag = Math.abs(sp) < 0.001 ? 'Stop' : ((d[b + 13] || 1) < 0 ? 'Rev' : '');
        if (tag) thText(tag, W - 3, 56, THEME.text, THEME.size, 2);
        return;
    }
    // Out and In (what the fates take in, i.e. the Dry signal before Dry), limiter, then keys or NaN resets.
    var o = lv(d[51] || 0), inl = lv(d[53] || 0), gr = db(d[50] || 1), nan = (d[52] || 0), k, who = '';
    for (k = 0; k < 3; k++) if ((d[k * 16 + 14] || 0) + (d[k * 16 + 15] || 0) > 0) who += MO.FATES[k].toUpperCase();
    thText('Out', 4, 11, THEME.dim, THEME.size, 0);
    thMeter(26, 4, W - 30, 8, o);
    thText('In', 4, 25, THEME.dim, THEME.size, 0);
    thMeter(26, 18, W - 30, 8, inl);
    thText('Limit', 4, 41, THEME.dim, THEME.size, 0);
    thText(gr < -0.05 ? gr.toFixed(1) + ' dB' : '0 dB', W - 4, 41, gr < -0.05 ? THEME.accent : THEME.text, THEME.readout, 2);
    if (nan > 0 || who) {
        thText('NaN', 4, 57, THEME.accent, THEME.size, 0);
        thText((who || '') + (nan > 0 ? ' out' : ''), W - 4, 57, THEME.accent, THEME.readout, 2);
        return;
    }
    thText('Keys', 4, 57, THEME.dim, THEME.size, 0);
    var nm = lastNote >= 0 ? NOTES[lastNote % 12] + (Math.floor(lastNote / 12) - 2) : '-';
    thText(nm, W - 4, 57, nHeld > 0 ? THEME.accent : THEME.text, THEME.readout, 2);
}
