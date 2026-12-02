// Amalgama face: section headers and dividers, the names above tiny dials, the A / B colour keys,
// and a few readouts (latency, RAM warning, feedback warning). Background only (ignoreclick):
// every control is a native live.* object laid over it; the views are their own jsuis.
// Two pages (play / engine): sections and labels carry their page (null = both); `page n` switches.
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("amalgama-theme.js");

var LAYOUT = /*__LAYOUT__*/null; // sections, labels, keys, readout slots, pages (scripts/build.py)
var latency = 0, ram = 0, fb = 0, pg = 'play';

function onPage(p) { return p === null || p === undefined || p === pg; }
function paint() {
    var i, L = LAYOUT, secs = [];
    for (i = 0; i < L.sections.length; i++) if (onPage(L.sections[i][5])) secs.push(L.sections[i].slice(0, 5));
    thSections(secs);
    for (i = 0; i < L.labels.length; i++) {
        var lb = L.labels[i];
        if (onPage(lb[3])) thText(lb[2], lb[0], lb[1], THEME.text, THEME.size);
    }
    for (i = 0; i < L.keys.length; i++) {
        var k = L.keys[i];
        thColor(k[2] === 'A' ? THEME.line1 : THEME.line2);
        mgraphics.ellipse(k[0], k[1], 6, 6);
        mgraphics.fill();
    }
    if (pg !== 'engine') return;
    var R = L.readouts;
    thText(latency ? 'Latency ' + latency + ' smp' : 'Latency 0', R.latency[0], R.latency[1], THEME.dim, THEME.readout);
    if (ram > 0) thText('RAM ' + ram.toFixed(1) + ' GB · use Disk', R.ram[0], R.ram[1], THEME.handle2, THEME.readout);
    if (fb) thText('Feedback?', R.feedback[0], R.feedback[1], THEME.handle2, THEME.readout);
}
function latency_(n) { latency = Number(n); mgraphics.redraw(); }
function ramwarn(gb) { ram = Number(gb); mgraphics.redraw(); }
function feedback(on) { fb = Number(on) ? 1 : 0; mgraphics.redraw(); }
function page(n) { pg = Number(n) > 0.5 ? 'engine' : 'play'; mgraphics.redraw(); }
function anything() {
    if (messagename === 'latency') latency_(arguments[0]);
}
