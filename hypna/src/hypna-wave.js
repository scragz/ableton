// Wavetable display (ES5 jsui). Draws the selected bank's frames as a receding
// stack, with the frame the engine is playing at the current Wave Offset traced
// on top. It reads the same buffer~ gen~ plays, at the full-bandwidth mip, so it
// shows what the engine indexes rather than a second copy of build.py's spectra.
autowatch = 1;
inlets = 1;
outlets = 0;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
include("hypna-theme.js");

// Injected by scripts/build.py from src/hypna-waves.json: banks, mips, frames,
// cycle (samples per frame) and scale (Wave Offset units -> frames).
var LAYOUT = /*__LAYOUT__*/null;
var POINTS = 256;     // samples drawn per frame (4 per period of the 64th harmonic)
var FRAME_MS = 33;    // redraw at most ~30 times a second
var RETRY_TICKS = 15; // while the table is still loading, look again every ~0.5 s

var view = null, cache = {}, bank = 0, offset = 0, dirty = true, waiting = 0;

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

// Same mapping as the engine: smoothwave = (clamp(wavepos, -100, 100) + 100) * WAVESCALE.
function framePosition(wavepos) { return (clamp(wavepos, -100, 100) + 100) * LAYOUT.scale; }

function viewbuffer(name) { view = new Buffer(String(name)); cache = {}; dirty = true; }
function refresh() { cache = {}; dirty = true; }
// Same rounding as the engine's requestedbank.
function wavetable(v) {
    var b = clamp(Math.floor(Number(v) + 0.5), 0, LAYOUT.banks - 1);
    if (b !== bank) { bank = b; dirty = true; }
}
function wavepos(v) {
    var o = clamp(Number(v), -100, 100);
    if (o !== offset) { offset = o; dirty = true; }
}

// One bank's frames at mip 0 (all harmonics), POINTS + 1 samples each so the
// cycle closes. Returns null until the buffer holds the whole table, so a display
// that opens before buffer~ has finished reading just tries again later.
function loadBank(b) {
    if (cache[b]) return cache[b];
    if (!view) return null;
    var total = LAYOUT.banks * LAYOUT.mips * LAYOUT.frames * LAYOUT.cycle;
    var frames = [], energy = 0, f, i, raw, row, v;
    try { if (view.framecount() < total) return null; } catch (e) { return null; }
    for (f = 0; f < LAYOUT.frames; f++) {
        // Layout is bank, mip, frame, sample; mip 0 is the full-bandwidth level.
        try { raw = view.peek(1, (b * LAYOUT.mips * LAYOUT.frames + f) * LAYOUT.cycle, LAYOUT.cycle); } catch (e2) { return null; }
        if (!raw || raw.length !== LAYOUT.cycle) return null;
        row = [];
        for (i = 0; i <= POINTS; i++) {
            v = raw[Math.floor(i * LAYOUT.cycle / POINTS) % LAYOUT.cycle];
            row.push(v);
            energy += Math.abs(v);
        }
        frames.push(row);
    }
    if (!energy) return null;
    cache[b] = frames;
    return frames;
}

// The frame being played: a linear blend of its two neighbours, exactly as tableosc does.
function traceAt(frames, pos) {
    var frame = clamp(pos, 0, LAYOUT.frames - 1);
    var first = Math.min(Math.floor(frame), LAYOUT.frames - 2), frac = frame - first;
    var a = frames[first], b = frames[first + 1], out = [], i;
    for (i = 0; i < a.length; i++) out.push(a[i] + (b[i] - a[i]) * frac);
    return out;
}

// Stack geometry: depth 0 is the first frame (front, lower left), depth 1 the last
// (back, upper right).
function geometry(w, h) {
    var pad = 6, dx = Math.round(w * 0.26), dy = Math.round(h * 0.36);
    return { pad: pad, dx: dx, dy: dy, span: w - 2 * pad - dx, amp: (h - 2 * pad - dy) / 2 * 0.92, h: h };
}
function origin(g, depth) { return [g.pad + g.dx * depth, g.h - g.pad - (g.h - 2 * g.pad - g.dy) / 2 - g.dy * depth]; }

function wavePath(g, row, depth) {
    var o = origin(g, depth), n = row.length - 1, i;
    mgraphics.move_to(o[0], o[1] - row[0] * g.amp);
    for (i = 1; i <= n; i++) mgraphics.line_to(o[0] + g.span * i / n, o[1] - row[i] * g.amp);
}

function paint() {
    var size = mgraphics.size, w = size[0], h = size[1];
    thWell(0, 0, w, h);
    var frames = loadBank(bank);
    if (!frames) { waiting = waiting || 1; return; }
    waiting = 0;
    var g = geometry(w, h), last = LAYOUT.frames - 1, pos = framePosition(offset), depth, k, o;
    mgraphics.set_line_width(1);
    // Back to front. Farther frames fade, so the stack reads as depth.
    for (k = last; k >= 0; k--) {
        depth = k / last;
        thColor(THEME.dim, 0.35 + 0.45 * (1 - depth));
        wavePath(g, frames[k], depth);
        mgraphics.stroke();
    }
    // The playing frame: its zero line, a light fill to it, then the trace.
    depth = pos / last;
    o = origin(g, depth);
    var trace = traceAt(frames, pos);
    thLine(o[0], o[1], o[0] + g.span, o[1], THEME.line1, 1, 0.25);
    wavePath(g, trace, depth);
    mgraphics.line_to(o[0] + g.span, o[1]);
    mgraphics.line_to(o[0], o[1]);
    mgraphics.close_path();
    thColor(THEME.line1, 0.14);
    mgraphics.fill();
    mgraphics.set_line_width(1.5);
    thColor(THEME.line1);
    wavePath(g, trace, depth);
    mgraphics.stroke();
}

// Wave Offset can be modulated continuously, so changes only mark the display dirty
// and a clock draws it, instead of repainting on every value.
function tick() {
    if (waiting && ++waiting > RETRY_TICKS) { waiting = 1; dirty = true; }
    if (dirty) { dirty = false; mgraphics.redraw(); }
}
var ticker = new Task(tick, this);
ticker.interval = FRAME_MS;
ticker.repeat();

function notifydeleted() { ticker.cancel(); ticker.freepeer(); }

