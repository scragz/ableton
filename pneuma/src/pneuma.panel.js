// Pneuma face: section headers and dividers only. Background (ignoreclick): every control is a native
// live.* object on top, and the two displays (Flow, breath shape) are their own small jsui, so this
// one paints once and never animates. PN.SECTIONS comes from scripts/build.py.
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("pneuma.theme.js");

function bang() { mgraphics.redraw(); }
function paint() { thSections(PN.SECTIONS); }
