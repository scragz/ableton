// Amalgama control (Max js, ES5 only: no let/const/arrows, Array.from, fill, includes, Object.assign).
// - Extracts the embedded Node engine to a temp folder (/tmp, or a Windows fallback) and scripts a node.script for it (node.script cannot
//   start a script that only exists inside a frozen device).
// - Marshals every Live parameter: to gen~ (p_* params), to Node (forecast / map settings), to the views.
// - Loads files: buffer~ `replace` (RAM / Mono) or sfplay~ `open` (Disk), descriptors into buffer~,
//   then tells gen~ when each buffer is ready. Paths live in two pattr blobs and the live.drops.
// - Transport: Follow (Live's transport starts, stops and resets to the start offsets) or Play.
// - Curves: a pattr blob owns the four 32-point curves; mirror links A->B / B->A and L->F / F->L.
// - Map buttons: live.remote~ x 4 targeting the selected parameter; paths kept in a pattr blob.
// - Every ~200 ms relays engine state to Node for the ribbon forecast; ~4 Hz feedback detector.
// - Instrument layer: pages (play / engine: hides and shows widgets by name), Link (Rate B as a ratio;
//   Just snaps it to just intervals), clocks per side (MIDI Notes step, Keys pick a position, tempo-synced
//   metros), Step / Capture buttons, capture arrays read from / written to Application Support (Node
//   names the folder), side status (srcinfo) for the views.
autowatch = 0;
inlets = 1;
outlets = 6; // 0 gen~, 1 node, 2 views (strip), 3 window, 4 panel, 5 meters

var BUILD = '__BUILD__';
var ENGINE_SIZE = 0;
var SCHEMA = /*__SCHEMA__*/[];
var PAGES = /*__PAGES__*/null;
var SYNC = ['32n', '16n', '8n', '4n', '2n', '1n']; // clock menu items 3.. (1/32 .. 1 Bar)
var JUST = [1, 16 / 15, 9 / 8, 6 / 5, 5 / 4, 4 / 3, 45 / 32, 3 / 2, 8 / 5, 5 / 3, 9 / 5, 15 / 8];

var v = {};          // parameter values in UI units
var S = {};          // schema by key
var inited = false, nodeUp = false, spawned = false;
var stateName = '', curvesName = '', fcDict = '', mapDict = '';
var stateBuf = null, curvesBuf = null;
var curves = [[], [], [], []]; // cAB, cBA, cLf, cfL (32 points each)
var slot = {
    A: { path: '', frames: 0, sr: 44100, ch: 2, mode: 'ram', dur: 0, audioOk: 0, descOk: 0, stopPos: 0, atEnd: 0, seekPending: -1, pendingMs: -1 },
    B: { path: '', frames: 0, sr: 44100, ch: 2, mode: 'ram', dur: 0, audioOk: 0, descOk: 0, stopPos: 0, atEnd: 0, seekPending: -1, pendingMs: -1 }
};
var seekn = { A: 0, B: 0 };
var running = { A: 0, B: 0 }, playing = 0, dialogFor = 'A', audition = -1;
var mapPaths = ['', '', '', ''], armed = 0, observer = null, transportApi = null;
var tickCount = 0, fbWarn = 0, ramWarn = 0;
var timer = new Task(tick, this), mapTask = new Task(finishMapping, this);
var clkn = { A: 0, B: 0 }, clr = { A: 0, B: 0 }, cap = { A: 0, B: 0 }, lastClock = { A: -1e9, B: -1e9 };
var capWas = { A: 0, B: 0 }, arrDir = '';
var speedTask = { A: new Task(function () { sendSpeed('A'); }, this), B: new Task(function () { sendSpeed('B'); }, this) };

(function () {
    for (var i = 0; i < SCHEMA.length; i++) { S[SCHEMA[i].k] = SCHEMA[i]; v[SCHEMA[i].k] = SCHEMA[i].d; }
    for (var c = 0; c < 4; c++) for (var b = 0; b < 32; b++) curves[c].push(1);
})();

function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
function obj(name) { return this.patcher.getnamed(name); }
function widget(name, msg, a) { var o = this.patcher.getnamed(name); if (o) { if (a === undefined) o.message(msg); else o.message(msg, a); } }
function gen(name, val) { outlet(0, name, val); }
function node() { if (nodeUp) outlet(1, arrayfromargs(arguments)); }
function view() { outlet(2, arrayfromargs(arguments)); }
function win() { outlet(3, arrayfromargs(arguments)); }
function panel() { outlet(4, arrayfromargs(arguments)); }

// ------------------------------------------------------------------ engine process
// node.script can't run a script inside a frozen amxd, so copy it out to a writable folder.
// macOS: /tmp. Windows has no /tmp and Max js can't read %TEMP%, so try a few known-writable places.
function engineDirs() {
    if (max.os !== 'windows') return ['/tmp/'];
    var dirs = ['C:/Windows/Temp/'];
    var fp = String(this.patcher.filepath || ''), i = fp.lastIndexOf('/');
    if (i > 0) dirs.push(fp.slice(0, i + 1)); // beside the .amxd
    dirs.push('C:/Users/Public/Documents/');
    return dirs;
}
function extract() {
    var dirs = engineDirs(), name = 'amalgama-node-' + BUILD + '.js';
    for (var d = 0; d < dirs.length; d++) {
        var dst = dirs[d] + name, chk = new File(dst, 'read');
        var have = chk.isopen ? chk.eof : -1;
        chk.close();
        if (have === ENGINE_SIZE && ENGINE_SIZE > 0) return dst;
    }
    var src = new File('amalgama-node.js', 'read');
    if (!src.isopen) { post('amalgama: engine script missing from device\n'); return null; }
    for (var d = 0; d < dirs.length; d++) {
        var dst = dirs[d] + name, out = new File(dst, 'write', 'TEXT');
        if (!out.isopen) { post('amalgama: cannot write ' + dst + '\n'); continue; }
        out.eof = 0;
        src.position = 0;
        while (src.position < src.eof) {
            var b = src.readbytes(Math.min(4096, src.eof - src.position));
            if (!b || !b.length) break;
            out.writebytes(b);
        }
        var ok = out.eof === src.eof;
        out.close();
        if (ok) { src.close(); return dst; }
        post('amalgama: short write to ' + dst + '\n');
    }
    src.close();
    return null;
}
function spawn() {
    if (spawned) return;
    var file = extract();
    if (!file) { fileStatus('A', 'error', 'Engine could not be extracted'); return; }
    var p = this.patcher, old = p.getnamed('engine');
    if (old) p.remove(old);
    var n = p.newdefault(900, 600, 'node.script', file, '@autostart', 1, '@watch', 0);
    n.varname = 'engine';
    p.connect(p.getnamed('tonode'), 0, n, 0);
    p.connect(n, 0, p.getnamed('fromnode'), 0);
    spawned = true;
    // scripted node.scripts don't reliably honour @autostart
    var t = new Task(function () { if (!nodeUp) n.message('script', 'start'); }, this);
    t.schedule(1500);
}

// ------------------------------------------------------------------ parameters
// Just: snap a ratio to the nearest just interval (octaves of 1/1, 16/15 ... 15/8)
function snapJust(r) {
    if (!(r > 0)) return 1;
    var oct = Math.floor(Math.log(r) / Math.LN2), red = r / Math.pow(2, oct), best = 1, bd = 1e9;
    for (var i = 0; i <= JUST.length; i++) {
        var c = i < JUST.length ? JUST[i] : 2, d = Math.abs(Math.log(red / c));
        if (d < bd) { bd = d; best = c; }
    }
    return best * Math.pow(2, oct);
}
function genValue(k) {
    var s = S[k], val = v[k];
    if (s.m) val = s.m[clamp(Math.round(val), 0, s.m.length - 1)];
    if (k === 'slotA' || k === 'slotB') return clamp(Math.round(val), 1, 16) - 1;
    if (k === 'rateB' && Math.round(v.link) === 2) return snapJust(val);
    return val * (s.s || 1);
}
// Link: gen~ multiplies itself (p_link); Node gets B's base rate for the forecast and the map
function sendLink() {
    var l = Math.round(v.link);
    gen('p_link', l > 0 ? 1 : 0);
    gen('p_rateB', genValue('rateB'));
    node('param', 'rateB', l > 0 ? clamp(v.rateA * genValue('rateB'), 0.0625, 16) : v.rateB);
    if (slot.B.mode === 'disk' && running.B) speedTask.B.schedule(20);
}
function forward(k) {
    var s = S[k];
    if (!s) return;
    if (s.g) gen(s.g, genValue(k));
    if (s.n) node('param', s.n, genValue(k));
}
function pushAll() {
    for (var i = 0; i < SCHEMA.length; i++) forward(SCHEMA[i].k);
    sendLink();
    clockSetup('A'); clockSetup('B');
}
function pushNode() {
    outlet(1, 'dicts', fcDict, mapDict);
    outlet(1, 'opts', v.mono > 0.5 ? 1 : 0, Math.round(v.stream));
    for (var i = 0; i < SCHEMA.length; i++) if (SCHEMA[i].n) outlet(1, 'param', SCHEMA[i].n, genValue(SCHEMA[i].k));
    var l = Math.round(v.link);
    outlet(1, 'param', 'rateB', l > 0 ? clamp(v.rateA * genValue('rateB'), 0.0625, 16) : v.rateB);
    sendCurves();
    if (slot.A.path) outlet(1, 'load', 'A', slot.A.path);
    if (slot.B.path) outlet(1, 'load', 'B', slot.B.path);
}

function active(name, on) { widget(name, 'active', on ? 1 : 0); }
function dimming() {
    var open = v.alloc < 0.5, live = v.live > 0.5;
    active('threshold', open);
    active('beta', !open);
    active('spreadSlope', v.spread > 0.5);
    active('hystDb', v.hyst > 0.5);
    active('holdMs', v.hyst > 0.5);
    active('lookMs', v.look > 0.5);
    active('liveRole', live);
    active('liveDepth', live);
    active('liveMemory', live && v.mode < 0.5);
    active('liveDry', live && v.liveRole < 0.5);
    active('play', v.follow < 0.5);
    var att = Math.abs(v.attraction) > 0.0001;
    active('attractRange', att);
    active('attractTime', att);
    for (var k in slot) {
        var src = Math.round(v['src' + k]), m = Math.round(v['mod' + k]), on = m > 0;
        active('clock' + k, src > 0);
        active('step' + k, src > 0);
        active('slot' + k, true);
        active('mrate' + k, m >= 3);
        active('msl' + k, on); active('mfo' + k, on); active('mrv' + k, on);
        active('bus' + k, slot[k].mode !== 'disk');
    }
}
// Side status for the views: srcinfo <A|B> <src> <slot> <mod> <clock>
function srcinfo(s) { outlet(2, 'srcinfo', s, Math.round(v['src' + s]), Math.round(v['slot' + s]), Math.round(v['mod' + s]), Math.round(v['clock' + s])); }

// ------------------------------------------------------------------ pages
function showPage(n) {
    if (!PAGES) return;
    var eng = Number(n) > 0.5, p = this.patcher, i, o;
    for (i = 0; i < PAGES.play.length; i++) { o = p.getnamed(PAGES.play[i]); if (o) o.hidden = eng ? 1 : 0; }
    for (i = 0; i < PAGES.engine.length; i++) { o = p.getnamed(PAGES.engine[i]); if (o) o.hidden = eng ? 0 : 1; }
    panel('page', eng ? 1 : 0);
}

// ------------------------------------------------------------------ clocks, keys, step, capture
// Clock menu: 0 Off, 1 Notes (any MIDI note-on steps), 2 Keys (the note picks the position, C1..C6),
// 3.. tempo-synced metros (run with Live's transport). A step moves 1/1024 of the file (Scan) or one row (Array).
function clockSetup(s) {
    var c = Math.round(v['clock' + s]);
    if (c >= 3) { widget('met' + s, 'interval', SYNC[clamp(c - 3, 0, SYNC.length - 1)]); widget('met' + s, 'active', 1); }
    else widget('met' + s, 'active', 0);
    if (c !== 2) gen('p_key' + s, -1);
}
function stepSide(s) { clkn[s] += 1; lastClock[s] = new Date().getTime(); gen('p_clkn' + s, clkn[s]); }
function clock(s) { s = String(s); if (slot[s] && Math.round(v['clock' + s]) >= 3) stepSide(s); }
function resetClock(s) { clr[s] += 1; gen('p_clr' + s, clr[s]); }
// note <pitch> <velocity> (midiparse)
function note(pitch, vel) {
    if (!(Number(vel) > 0)) return;
    for (var s in slot) {
        var c = Math.round(v['clock' + s]);
        if (c === 1) stepSide(s);
        else if (c === 2) gen('p_key' + s, clamp((Number(pitch) - 36) / 60, 0, 1));
    }
}
// Capture: toggles; one row per clock edge when a clock is in use (Notes / sync, an edge within 3 s),
// else 1024 rows over ~10 s. The array file is written when a capture ends.
function capture(s) {
    var c = Math.round(v['clock' + s]);
    var clocked = (c === 1 || c >= 3) && new Date().getTime() - lastClock[s] < 3000;
    gen('p_capClk' + s, clocked ? 1 : 0);
    cap[s] += 1;
    gen('p_cap' + s, cap[s]);
}
function arrayPath(s) { return arrDir ? arrDir + '/amalgama-arrays-' + s + '.wav' : ''; }
function persist(s) {
    var f = arrayPath(s);
    if (!f) return;
    widget('arr' + s, 'samptype', 'float32');
    widget('arr' + s, 'writewave', f);
}
// From Node: arrays <dir> <A exists> <B exists>
function arrays(dir, ea, eb) {
    arrDir = String(dir);
    if (Number(ea)) widget('arrA', 'read', arrayPath('A'));
    if (Number(eb)) widget('arrB', 'read', arrayPath('B'));
}
function settings() {
    var a = ['settings', Math.round(v.mode), Math.round(v.alloc), v.hyst > 0.5 ? 1 : 0, v.hystDb, v.beta,
        v.engineBands > 0.5 ? 32 : 16, v.mirror > 0.5 ? 1 : 0, v.live > 0.5 ? 1 : 0, v.floor, audition];
    outlet(2, a);
    outlet(3, a);
    panel('latency', v.xover > 0.5 ? 2048 : 0);
}

// ------------------------------------------------------------------ init and Node messages
function init() {
    inited = true;
    for (var k in slot) { gen('p_ready' + k, 0); gen('p_dready' + k, 0); }
    pushAll();
    writeCurves();
    dimming();
    settings();
    showPage(v.page);
    srcinfo('A'); srcinfo('B');
    spawn();
    setupApi();
    timer.interval = 33;
    timer.repeat();
    if (nodeUp) pushNode();
}
function hello() { nodeUp = true; if (inited) pushNode(); }
function statebuf(n) { stateName = String(n); try { stateBuf = new Buffer(stateName); } catch (e) { stateBuf = null; } outlet(2, 'statebuf', stateName); outlet(3, 'statebuf', stateName); outlet(5, 'statebuf', stateName); }
function curvesbuf(n) { curvesName = String(n); try { curvesBuf = new Buffer(curvesName); } catch (e) { curvesBuf = null; } writeCurves(); }
function dictnames(fc, map) { fcDict = String(fc); mapDict = String(map); }

function fileStatus(s, code, text) { outlet(2, 'file' + s, 'status', code, text); }
// From Node (route ctl):
function status() {
    var a = arrayfromargs(arguments), s = String(a[0]), code = String(a[1]), text = a.slice(2).join(' ');
    fileStatus(s, code, text);
}
function fileinfo() {
    var a = arrayfromargs(arguments), s = String(a[0]);
    slot[s].dur = Number(a[1]);
    outlet(2, 'file' + s, 'fileinfo', a[1], a[2], a[3], a.slice(4).join(' '));
}
function overview() { var a = arrayfromargs(arguments); outlet(2, ['file' + a[0], 'overview'].concat(a.slice(1))); }
function progress(s, f) { outlet(2, 'file' + s, 'progress', f); }
function ramwarn(gb) { ramWarn = Number(gb); panel('ramwarn', ramWarn); }
function clear(s) {
    s = String(s);
    var sl = slot[s];
    sl.audioOk = 0; sl.descOk = 0;
    gen('p_ready' + s, 0); gen('p_dready' + s, 0);
    outlet(2, 'file' + s, 'clear');
    outlet(3, 'ltas', s, 'clear');
}
// file <slot> <mode ram|mono|disk> <frames> <sr> <ch> <path...>
function file() {
    var a = arrayfromargs(arguments), s = String(a[0]), mode = String(a[1]), p = a.slice(5).join(' ');
    var sl = slot[s];
    sl.mode = mode; sl.frames = Number(a[2]); sl.sr = Number(a[3]); sl.ch = Number(a[4]);
    sl.audioOk = 0; sl.atEnd = 0;
    gen('p_ready' + s, 0);
    gen('p_sr' + s, sl.sr);
    gen('p_frames' + s, sl.frames);
    gen('p_ch' + s, sl.ch);
    if (mode === 'disk') {
        widget('audio' + s, 'sizeinsamps', 1); // give the RAM back
        gen('p_stream' + s, 1);
        widget('sf' + s, 'open', p);
        widget('sf' + s, 'loop', v['loop' + s] > 0.5 ? 1 : 0);
        sl.audioOk = 1;
        gen('p_ready' + s, 1);
        sl.seekPending = startSamples(s);
        applyRun(s, true);
    } else {
        widget('sf' + s, 'int', 0);
        gen('p_stream' + s, 0);
        widget('audio' + s, 'replace', p);
    }    dimming(); // Bus is RAM only
}
// desc <slot> <nframes> <hopMs> <path...>
function desc() {
    var a = arrayfromargs(arguments), s = String(a[0]);
    slot[s].descOk = 0;
    slot[s].nf = Number(a[1]); slot[s].hop = Number(a[2]);
    gen('p_dready' + s, 0);
    widget('desc' + s, 'replace', a.slice(3).join(' '));
}
function ltas() { var a = arrayfromargs(arguments); outlet(3, ['ltas'].concat(a)); }
// buffer~ done bangs (from the patch): bufdone audioA | audioB | descA | descB
function bufdone(which) {
    which = String(which);
    var s = which.charAt(which.length - 1), sl = slot[s];
    if (!sl) return;
    if (which.indexOf('audio') === 0) {
        if (sl.mode === 'disk') return;
        sl.audioOk = 1;
        gen('p_ready' + s, 1);
        doSeek(s, startSamples(s));
        applyRun(s, true);
    } else {
        sl.descOk = 1;
        gen('p_nf' + s, sl.nf);
        gen('p_hop' + s, sl.hop);
        gen('p_dready' + s, 1);
    }
}

// ------------------------------------------------------------------ files: drops, dialog, pattr
function setPath(s, p, fromRecall) {
    p = String(p || '');
    if (!p || p === '0' || p === 'none' || p === 'bang') return;
    if (p === slot[s].path && !fromRecall) return;
    slot[s].path = p;
    widget('drop' + s, 'set', p);
    widget('path' + s, 'set', p);
    outlet(1, 'load', s, p); // goes nowhere until Node is up; pushNode() resends
}
function dropA() { setPath('A', arrayfromargs(arguments).join(' ')); }
function dropB() { setPath('B', arrayfromargs(arguments).join(' ')); }
function pathA() { var p = arrayfromargs(arguments).join(' '); if (p && p !== slot.A.path) setPath('A', p, true); }
function pathB() { var p = arrayfromargs(arguments).join(' '); if (p && p !== slot.B.path) setPath('B', p, true); }
function opened() { setPath(dialogFor, arrayfromargs(arguments).join(' ')); }
function loadA() { dialogFor = 'A'; widget('dialog', 'bang'); }
function loadB() { dialogFor = 'B'; widget('dialog', 'bang'); }
function reanalyzeA() { node('reanalyze', 'A'); }
function reanalyzeB() { node('reanalyze', 'B'); }

// ------------------------------------------------------------------ transport
function startSamples(s) { return clamp(v['start' + s] / 100, 0, 1) * Math.max(0, slot[s].frames - 1); }
function setupApi() {
    try {
        transportApi = new LiveAPI(function (a) { if (a && a[0] === 'is_playing') transport(Number(a[1])); }, 'live_set');
        transportApi.property = 'is_playing';
        transport(Number(transportApi.get('is_playing')));
    } catch (e) { transportApi = null; }
    try {
        observer = new LiveAPI(function (a) { if (armed && a && a[0] === 'selected_parameter') mapTask.schedule(0); }, 'live_set view');
        observer.property = 'selected_parameter';
    } catch (e) { observer = null; }
    restoreMappings();
}
function transport(on) {
    on = on ? 1 : 0;
    var was = playing;
    playing = on;
    if (v.follow > 0.5) {
        if (on && !was) { doSeek('A', startSamples('A')); doSeek('B', startSamples('B')); resetClock('A'); resetClock('B'); }
        applyRun('A'); applyRun('B');
    }
}
function wantRun() { return v.follow > 0.5 ? playing : (v.play > 0.5 ? 1 : 0); }
function applyRun(s, force) {
    var want = wantRun(), sl = slot[s];
    if (sl.atEnd && want && !running[s]) { sl.atEnd = 0; doSeek(s, startSamples(s)); }
    if (want === running[s] && !force) return;
    running[s] = want;
    gen('p_run' + s, want);
    if (sl.mode === 'disk' && sl.audioOk) {
        if (want) {
            var ms = (sl.seekPending >= 0 ? sl.seekPending : sl.stopPos) / sl.sr * 1000;
            sl.seekPending = -1;
            widget('sf' + s, 'seek', ms);
            speedTask[s].schedule(40); // "the playback rate cannot be changed when playback is off"
        } else {
            sl.stopPos = stateBuf ? stateBuf.peek(1, s === 'A' ? 388 : 389, 1) * sl.sr : 0;
            widget('sf' + s, 'int', 0);
        }
    }
}
// Disk sources: sfplay~ takes its speed as a float, so the effective rate (base x attraction detune,
// computed in gen~) is followed at the UI rate.
var sentSpeed = { A: -1, B: -1 };
function effRate(s) {
    var e = stateBuf ? stateBuf.peek(1, s === 'A' ? 657 : 658, 1) : 0;
    return e > 0.01 ? e : v['rate' + s];
}
function sendSpeed(s) { sentSpeed[s] = effRate(s); widget('sf' + s, 'speed', sentSpeed[s]); }
function diskSpeed() {
    for (var s in slot) {
        if (slot[s].mode !== 'disk' || !running[s]) continue;
        var e = effRate(s);
        if (Math.abs(e - sentSpeed[s]) > sentSpeed[s] * 0.0002) { sentSpeed[s] = e; widget('sf' + s, 'speed', e); }
    }
}
function doSeek(s, samples) {
    var sl = slot[s];
    samples = clamp(samples, 0, Math.max(0, sl.frames - 1));
    seekn[s] += 1;
    gen('p_seek' + s, samples);
    gen('p_seekn' + s, seekn[s]);
    sl.atEnd = 0;
    if (sl.mode === 'disk' && sl.audioOk) {
        if (running[s]) { widget('sf' + s, 'seek', samples / sl.sr * 1000); speedTask[s].schedule(40); }
        else { sl.seekPending = samples; sl.stopPos = samples; }
    }
}
function sfdone(s) { // sfplay~ finished (non-loop end)
    s = String(s);
    if (v['loop' + s] > 0.5) return;
    slot[s].atEnd = 1;
    running[s] = 0;
    gen('p_run' + s, 0);
}
// Contention map click: A to the fraction, B by the same wall-clock amount (pairing kept).
function seekfrac(f) {
    if (!stateBuf || !slot.A.frames) return;
    var pa = stateBuf.peek(1, 388, 1), pb = stateBuf.peek(1, 389, 1);
    var na = clamp(f, 0, 1) * slot.A.frames / slot.A.sr;
    var dWall = (na - pa) / Math.max(0.001, effRate('A'));
    var nb = pb + dWall * effRate('B');
    if (slot.B.frames) {
        var durB = slot.B.frames / slot.B.sr;
        if (v.loopB > 0.5) { nb = nb % durB; if (nb < 0) nb += durB; } else nb = clamp(nb, 0, durB);
        doSeek('B', nb * slot.B.sr);
    }
    doSeek('A', na * slot.A.sr);
    node('seeked', na, nb);
}

// ------------------------------------------------------------------ curves
function writeCurves() {
    if (!curvesBuf) return;
    var all = [];
    for (var c = 0; c < 4; c++) for (var b = 0; b < 32; b++) all.push(curves[c][b]);
    try { curvesBuf.poke(1, 0, all); } catch (e) {}
}
function sendCurves() {
    var all = [];
    for (var c = 0; c < 4; c++) for (var b = 0; b < 32; b++) all.push(curves[c][b]);
    if (nodeUp) outlet(1, ['curves'].concat(all));
    outlet(3, ['curves'].concat(all));
}
// Mirror: the partner follows the curve that moved.
function partner(c) { return c === 0 ? 1 : c === 1 ? 0 : c === 2 ? 3 : 2; }
function allCurves() { var all = []; for (var c = 0; c < 4; c++) for (var b = 0; b < 32; b++) all.push(curves[c][b]); return all; }
function setCurve(c, vals, commit) {
    var i;
    for (i = 0; i < 32; i++) curves[c][i] = clamp(Number(vals[i]), -1, 1);
    if (v.mirror > 0.5) { var p = partner(c); for (i = 0; i < 32; i++) curves[p][i] = curves[c][i]; }
    writeCurves();
    sendCurves();
    if (commit) widget('curvestore', 'set', allCurves()); // the pattr blob owns the curves (saved with the Set)
}
// pattr recall (Set load): cAB | cBA | cLf | cfL, 32 values each
function curvestore() {
    var a = arrayfromargs(arguments);
    if (a.length < 128) return;
    for (var i = 0; i < 128; i++) curves[Math.floor(i / 32)][i % 32] = clamp(Number(a[i]), -1, 1);
    writeCurves();
    sendCurves();
}
// from the curve editor: curvedit <which 0-3> <32 values> while dragging, curvecommit on release
function curvedit() { var a = arrayfromargs(arguments); setCurve(Math.round(a[0]), a.slice(1), false); }
function curvecommit() { var a = arrayfromargs(arguments); setCurve(Math.round(a[0]), a.slice(1), true); }

// ------------------------------------------------------------------ maps (live.remote~)
function armMap(n) { n = Math.round(n); armed = n; outlet(5, 'mapname', n, 'Select a parameter…'); }
function unmap(n) { n = Math.round(n); widget('remote' + n, 'id', 0); mapPaths[n - 1] = ''; armed = 0; outlet(5, 'mapname', n, ''); storeMaps(); }
function finishMapping() {
    if (!armed || !observer) return;
    try {
        var ids = observer.get('selected_parameter'), id = Number(ids[ids.length - 1]);
        if (!id) return;
        var target = new LiveAPI(null, 'id ' + id), parent = new LiveAPI(null, 'id ' + id);
        parent.goto('canonical_parent');
        var self = new LiveAPI(null, 'this_device');
        if (Number(parent.id) === Number(self.id)) { outlet(5, 'mapname', armed, 'Not this device'); return; }
        mapPaths[armed - 1] = String(target.unquotedpath);
        widget('remote' + armed, 'id', id);
        outlet(5, 'mapname', armed, String(parent.get('name')) + ' · ' + String(target.get('name')));
        armed = 0;
        storeMaps();
    } catch (e) { outlet(5, 'mapname', armed, 'Mapping failed'); }
}
function storeMaps() { widget('maps', 'set', JSON.stringify(mapPaths)); }
function maps() {
    var s = arrayfromargs(arguments).join(' ');
    try { var a = JSON.parse(s); if (a && a.length === 4) mapPaths = a; } catch (e) { return; }
    restoreMappings();
}
function restoreMappings() {
    for (var n = 1; n <= 4; n++) {
        if (!mapPaths[n - 1]) { outlet(5, 'mapname', n, ''); continue; }
        try {
            var t = new LiveAPI(null, mapPaths[n - 1]);
            if (!Number(t.id)) throw new Error('gone');
            widget('remote' + n, 'id', Number(t.id));
            var parent = new LiveAPI(null, mapPaths[n - 1]); parent.goto('canonical_parent');
            outlet(5, 'mapname', n, String(parent.get('name')) + ' · ' + String(t.get('name')));
        } catch (e) { outlet(5, 'mapname', n, 'Re-map'); }
    }
}

// ------------------------------------------------------------------ periodic: forecast relay, feedback
function tick() {
    tickCount++;
    if (!stateBuf) return;
    if (tickCount % 6 === 0 && nodeUp) { // ~5 Hz forecast refresh
        var st = stateBuf.peek(1, 0, 400);
        if (!st || st.length < 400) return;
        var msg = ['fstate', st[392], st[388], st[389], st[390], st[391]];
        var i;
        for (i = 0; i < 32; i++) msg.push(st[192 + i]);
        for (i = 0; i < 32; i++) msg.push(st[320 + i]);
        for (i = 0; i < 32; i++) msg.push(Math.round(st[352 + i] * 10) / 10);
        var att = stateBuf.peek(1, 656, 11);
        msg.push(att[0], att[3], att[4]); // attraction: separation, contention EMA, slope EMA
        msg.push(att[9], att[10]);        // scan positions in use (slide / keys + clock)
        outlet(1, msg);
    }
    // capture finished -> write that side's array file
    var cp = stateBuf.peek(1, 661, 3);
    if (cp && cp.length >= 3) {
        var ca = cp[0] > 0.5 ? 1 : 0, cb = cp[2] > 0.5 ? 1 : 0;
        if (capWas.A && !ca) persist('A');
        if (capWas.B && !cb) persist('B');
        capWas.A = ca; capWas.B = cb;
    }
    diskSpeed();
    if (tickCount % 8 === 0) feedback();
}
// Live input vs the files-only output, lagged 0-200 ms: a loop from the output back into the input
// shows up as the files' envelope reappearing in the input. Warning only.
function feedback() {
    var on = 0;
    if (v.live > 0.5) {
        var ring = stateBuf.peek(1, 400, 256), wi = Math.round(stateBuf.peek(1, 397, 1));
        if (ring && ring.length === 256) {
            var inp = [], out = [], i, lag, k;
            for (i = 0; i < 128; i++) { k = (wi + i) % 128; inp.push(ring[2 * k]); out.push(ring[2 * k + 1]); }
            var meanIn = 0;
            for (i = 64; i < 128; i++) meanIn += inp[i];
            meanIn /= 64;
            if (meanIn > -50) {
                var best = 0;
                for (lag = 0; lag <= 40; lag++) {
                    var n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
                    for (i = 40; i < 128; i++) {
                        var x = inp[i], y = out[i - lag];
                        if (x < -90 || y < -90) continue;
                        n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
                    }
                    if (n < 40) continue;
                    var cov = sxy - sx * sy / n, vx = sxx - sx * sx / n, vy = syy - sy * sy / n;
                    if (vx > 1 && vy > 1) best = Math.max(best, cov / Math.sqrt(vx * vy));
                }
                on = best > 0.9 ? 1 : 0;
            }
        }
    }
    if (on !== fbWarn) { fbWarn = on; panel('feedback', on); }
}

// ------------------------------------------------------------------ views
function audition_band(b) { // plane click: toggle
    b = Math.round(b);
    audition = audition === b ? -1 : b;
    gen('p_audition', audition);
    settings();
}
function expand() { widget('window', 'front'); }

// ------------------------------------------------------------------ messages
var BUTTONS = { loadA: loadA, loadB: loadB, reanalyzeA: reanalyzeA, reanalyzeB: reanalyzeB, expand: expand,
    captureA: function () { capture('A'); }, captureB: function () { capture('B'); },
    stepA: function () { stepSide('A'); }, stepB: function () { stepSide('B'); } };
function anything() {
    var k = messagename, a = arguments[0];
    if (BUTTONS.hasOwnProperty(k)) { BUTTONS[k](); return; } // action toggles: either edge is one press
    if (k === 'map1' || k === 'map2' || k === 'map3' || k === 'map4') { armMap(Number(k.charAt(3))); return; }
    if (k === 'unmap1' || k === 'unmap2' || k === 'unmap3' || k === 'unmap4') { unmap(Number(k.charAt(5))); return; }
    if (k === 'audition') { audition_band(a); return; }
    var val = Number(a);
    if (!S.hasOwnProperty(k) || !isFinite(val)) return;
    var old = v[k];
    v[k] = val;
    if (!inited) return;
    forward(k);
    switch (k) {
        case 'alloc': case 'spread': case 'hyst': case 'look': case 'live': case 'liveRole': case 'mode':
            dimming(); settings(); break;
        case 'hystDb': case 'beta': case 'floor': case 'engineBands': case 'xover':
            settings(); break;
        case 'mirror':
            settings();
            if (val > 0.5 && old < 0.5) { setCurve(0, curves[0], false); setCurve(2, curves[2], true); }
            break;
        case 'attraction': dimming(); break;
        case 'follow': dimming(); applyRun('A'); applyRun('B'); break;
        case 'play': if (v.follow < 0.5) { applyRun('A'); applyRun('B'); } break;
        case 'startA': if (!running.A) doSeek('A', startSamples('A')); break;
        case 'startB': if (!running.B) doSeek('B', startSamples('B')); break;
        case 'rateA': if (slot.A.mode === 'disk' && running.A) sendSpeed('A'); if (Math.round(v.link) > 0) sendLink(); break;
        case 'rateB': case 'link': sendLink(); if (k === 'rateB' && slot.B.mode === 'disk' && running.B) sendSpeed('B'); break;
        case 'page': showPage(val); break;
        case 'srcA': case 'srcB': resetClock(k.charAt(3)); dimming(); srcinfo(k.charAt(3)); break;
        case 'slotA': case 'slotB': srcinfo(k.charAt(4)); break;
        case 'modA': case 'modB': dimming(); srcinfo(k.charAt(3)); break;
        case 'clockA': case 'clockB': clockSetup(k.charAt(5)); resetClock(k.charAt(5)); srcinfo(k.charAt(5)); break;
        case 'loopA': widget('sfA', 'loop', val > 0.5 ? 1 : 0); break;
        case 'loopB': widget('sfB', 'loop', val > 0.5 ? 1 : 0); break;
        case 'mono': case 'stream': outlet(1, 'opts', v.mono > 0.5 ? 1 : 0, Math.round(v.stream)); break;
    }
}
function notifydeleted() { timer.cancel(); mapTask.cancel(); speedTask.A.cancel(); speedTask.B.cancel(); }
