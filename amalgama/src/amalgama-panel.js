// Amalgama face: section headers and dividers, the names above tiny dials, the A / B colour keys,
// and a few readouts (latency, RAM warning, feedback warning). Background only (ignoreclick):
// every control is a native live.* object laid over it; the views are their own jsuis.
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("amalgama-theme.js");

var LAYOUT = /*__LAYOUT__*/null; // sections, labels, keys, readout slots (scripts/build.py)
var latency = 0, ram = 0, fb = 0;

function paint() {
    var i, L = LAYOUT;
    thSections(L.sections);
    for (i = 0; i < L.labels.length; i++) thText(L.labels[i][2], L.labels[i][0], L.labels[i][1], THEME.text, THEME.size);
    for (i = 0; i < L.keys.length; i++) {
        var k = L.keys[i];
        thColor(k[2] === 'A' ? THEME.line1 : THEME.line2);
        mgraphics.ellipse(k[0], k[1], 6, 6);
        mgraphics.fill();
    }
    var R = L.readouts;
    thText(latency ? 'Latency ' + latency + ' smp' : 'Latency 0', R.latency[0], R.latency[1], THEME.dim, THEME.readout);
    if (ram > 0) thText('RAM ' + ram.toFixed(1) + ' GB · use Disk', R.ram[0], R.ram[1], THEME.handle2, THEME.readout);
    if (fb) thText('Feedback?', R.feedback[0], R.feedback[1], THEME.handle2, THEME.readout);
}
function latency_(n) { latency = Number(n); mgraphics.redraw(); }
function ramwarn(gb) { ram = Number(gb); mgraphics.redraw(); }
function feedback(on) { fb = Number(on) ? 1 : 0; mgraphics.redraw(); }
function anything() {
    if (messagename === 'latency') latency_(arguments[0]);
}
