// Max-side scripts (built copies in device/): ES5 syntax scan, then a runtime pass in a context where
// post-ES5 builtins are deleted (Max's js / jsui engine is ES5), driving the control paths the device
// uses and painting every view. Run scripts/build.py first.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), vm = require('vm'), path = require('path');
const DEV = path.join(__dirname, '..', 'device');
const MAXJS = ['amalgama-control.js', 'amalgama-panel.js', 'amalgama-file.js', 'amalgama-ribbon.js', 'amalgama-plane.js',
    'amalgama-trace.js', 'amalgama-meters.js', 'amalgama-curves.js', 'amalgama-cmap.js', 'amalgama-theme.js', 'amalgama-routing.js',
    'amalgama-side.js', 'amalgama-beacon.js'];

const STRIP = `(function(){
 var p=[[Array.prototype,['fill','find','findIndex','includes','flat','flatMap','copyWithin','entries','keys','values','at','findLast','findLastIndex']],
  [Array,['from','of']],[Object,['assign','entries','values','fromEntries','getOwnPropertySymbols']],
  [String.prototype,['includes','startsWith','endsWith','repeat','padStart','padEnd','trimStart','trimEnd','at','replaceAll','codePointAt','normalize']],
  [String,['raw','fromCodePoint']],[Number,['isFinite','isInteger','isNaN','isSafeInteger','parseFloat','parseInt','EPSILON']],
  [Math,['trunc','sign','log2','log10','hypot','cbrt','clz32','fround','imul','expm1','log1p','sinh','cosh','tanh','asinh','acosh','atanh']]];
 p.forEach(function(e){e[1].forEach(function(k){try{delete e[0][k];}catch(x){}});});
 ['Map','Set','WeakMap','WeakSet','Symbol','Promise','Proxy','Reflect','Int8Array','Uint8Array','Int16Array','Uint16Array','Int32Array','Uint32Array','Float32Array','Float64Array','ArrayBuffer','SharedArrayBuffer'].forEach(function(k){delete globalThis[k];});
})();`;

function stub() { return new Proxy(function () {}, { get: (t, k) => k === 'size' ? [206, 120] : stub(), apply: () => stub(), construct: () => stub() }); }

// A fake Max environment. state: Float64 array the Buffer stub serves.
function env(file, opts) {
    opts = opts || {};
    const emits = [], writes = [], tasks = [], paints = { n: 0 };
    const state = opts.state || new Array(1024).fill(0);
    const dicts = opts.dicts || {};
    const ctx = {
        outlet: (...a) => emits.push(a.length === 2 && Array.isArray(a[1]) ? [a[0], ...a[1]] : a.flat ? flat(a) : a),
        post() {}, error() {}, notifyclients() {}, messagename: '', jsarguments: opts.args || ['x'],
        arrayfromargs: a => Array.prototype.slice.call(a),
        Task: function (fn, self) { this.fn = fn; this.interval = 0; tasks.push(this); this.cancel = function () {}; this.repeat = function () {}; this.schedule = function () { this.scheduled = true; }; },
        Buffer: function (name) {
            this.name = name;
            this.poke = function (ch, i, vals) { writes.push(['buffer', name, i, vals]); };
            this.peek = function (ch, i, n) { n = n || 1; const a = []; for (let j = 0; j < n; j++) a.push(state[i + j] || 0); return n > 1 ? a : a[0]; };
        },
        Dict: function (name) { this.get = k => (dicts[name] || {})[k]; },
        LiveAPI: function (cb, p) { this.property = ''; this.get = () => [0]; this.goto = () => {}; this.id = 0; this.unquotedpath = String(p); },
        File: function () { this.isopen = false; this.close = () => {}; },
        max: { getcolor: () => [0.5, 0.5, 0.5, 1] },
        mgraphics: new Proxy({}, { get: (t, k) => k === 'size' ? (opts.size || [206, 120]) : k === 'text_measure' ? (s => [String(s).length * 5, 9]) : k === 'redraw' ? (() => { paints.n++; }) : (() => {}) }),
        MGraphics: function () { return stub(); }, Image: function () {},
        box: { rect: [0, 0].concat(opts.size || [206, 120]) },
        include: () => {}
    };
    function flat(a) { const o = []; a.forEach(x => Array.isArray(x) ? o.push(...x) : o.push(x)); return o; }
    const named = {};
    ctx.patcher = {
        getnamed: key => named[key] || (named[key] = { message: (...a) => writes.push([key, ...a.flatMap ? a.flatMap(x => x) : a]), varname: key }),
        newdefault: () => ({ message() {}, varname: '' }), connect() {}, remove() {}
    };
    vm.createContext(ctx);
    vm.runInContext(STRIP, ctx);
    // include("amalgama-theme.js") -> evaluate it in the same context first
    if (file !== 'amalgama-theme.js' && file !== 'amalgama-control.js') vm.runInContext(fs.readFileSync(path.join(DEV, 'amalgama-theme.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.join(DEV, file), 'utf8'), ctx, { filename: file });
    return { ctx, emits, writes, tasks, paints, state, named };
}
function call(ctx, name, ...args) { ctx.messagename = name; return typeof ctx[name] === 'function' ? ctx[name](...args) : ctx.anything(...args); }

test('ES5 syntax: no let/const/arrows/classes/template literals/spread in Max scripts', () => {
    for (const f of MAXJS) {
        const src = fs.readFileSync(path.join(DEV, f), 'utf8').replace(/\/\/[^\n]*/g, '').replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, '""');
        for (const [re, what] of [[/=>/, 'arrow'], [/\blet\s/, 'let'], [/\bconst\s/, 'const'], [/`/, 'template literal'], [/\bclass\s+\w/, 'class'], [/\.\.\.\w/, 'spread']]) {
            assert.ok(!re.test(src), `${f}: ${what}`);
        }
    }
});

test('control: init, Node hello, parameter forwarding (scale, enum map), dimming', () => {
    const { ctx, emits, writes } = env('amalgama-control.js');
    call(ctx, 'statebuf', 'st'); call(ctx, 'curvesbuf', 'cv'); call(ctx, 'dictnames', 'fc', 'map');
    call(ctx, 'init');
    call(ctx, 'hello', 1);
    const gen = (n) => emits.filter(e => e[0] === 0 && e[1] === n).map(e => e[2]);
    assert.deepStrictEqual(gen('p_depth').slice(-1), [0.6]);
    assert.deepStrictEqual(gen('p_nb').slice(-1), [32]);
    assert.ok(emits.some(e => e[0] === 1 && e[1] === 'dicts' && e[2] === 'fc'));
    assert.ok(writes.some(w => w[0] === 'buffer' && w[1] === 'cv' && w[3].length === 128 && w[3].every(x => x === 1)), 'curves buffer flat at +1');
    call(ctx, 'depth', 25); assert.deepStrictEqual(gen('p_depth').slice(-1), [0.25]);
    assert.ok(emits.some(e => e[0] === 1 && e[1] === 'param' && e[2] === 'depth' && e[3] === 0.25));
    call(ctx, 'engineBands', 0); assert.deepStrictEqual(gen('p_nb').slice(-1), [16]);
    call(ctx, 'alloc', 1);
    const act = (k) => writes.filter(w => w[0] === k && w[1] === 'active').map(w => w[2]).slice(-1)[0];
    assert.strictEqual(act('threshold'), 0); assert.strictEqual(act('beta'), 1);
    call(ctx, 'live', 1); call(ctx, 'liveRole', 1);
    assert.strictEqual(act('liveDry'), 0, 'dry only matters in Masker role');
    assert.strictEqual(act('liveDepth'), 1);
    call(ctx, 'follow', 0); assert.strictEqual(act('play'), 1);
});

test('control: RAM load -> buffer replace -> ready; descriptors -> gen params; Disk load -> sfplay~', () => {
    const { ctx, emits, writes } = env('amalgama-control.js');
    call(ctx, 'statebuf', 'st'); call(ctx, 'init'); call(ctx, 'hello', 1);
    call(ctx, 'dropA', '/x/a', 'file.wav');
    assert.ok(emits.some(e => e[0] === 1 && e[1] === 'load' && e[2] === 'A' && e[3] === '/x/a file.wav'), 'path with spaces');
    assert.ok(writes.some(w => w[0] === 'pathA' && w[1] === 'set' && w[2] === '/x/a file.wav'));
    call(ctx, 'file', 'A', 'ram', 44100 * 60, 44100, 2, '/x/a', 'file.wav');
    assert.ok(writes.some(w => w[0] === 'audioA' && w[1] === 'replace' && w[2] === '/x/a file.wav'));
    call(ctx, 'bufdone', 'audioA');
    const g = (n) => emits.filter(e => e[0] === 0 && e[1] === n).map(e => e[2]).slice(-1)[0];
    assert.strictEqual(g('p_readyA'), 1); assert.strictEqual(g('p_srA'), 44100); assert.strictEqual(g('p_streamA'), 0);
    call(ctx, 'desc', 'A', 3001, 20, '/cache/k.f32.wav');
    assert.ok(writes.some(w => w[0] === 'descA' && w[1] === 'replace'));
    call(ctx, 'bufdone', 'descA');
    assert.strictEqual(g('p_nfA'), 3001); assert.strictEqual(g('p_hopA'), 20); assert.strictEqual(g('p_dreadyA'), 1);
    // Disk
    call(ctx, 'file', 'B', 'disk', 44100 * 3600, 44100, 2, '/long.wav');
    assert.ok(writes.some(w => w[0] === 'sfB' && w[1] === 'open' && w[2] === '/long.wav'));
    assert.ok(writes.some(w => w[0] === 'audioB' && w[1] === 'sizeinsamps'));
    assert.strictEqual(g('p_streamB'), 1); assert.strictEqual(g('p_readyB'), 1);
});

test('control: Follow - transport start seeks to the start offsets and runs; stop stops; Play when not following', () => {
    const state = new Array(1024).fill(0);
    const { ctx, emits, writes } = env('amalgama-control.js', { state });
    call(ctx, 'statebuf', 'st'); call(ctx, 'init'); call(ctx, 'hello', 1);
    call(ctx, 'file', 'A', 'ram', 100000, 44100, 2, '/a.wav'); call(ctx, 'bufdone', 'audioA');
    call(ctx, 'file', 'B', 'disk', 200000, 48000, 2, '/b.wav');
    call(ctx, 'startA', 50); call(ctx, 'startB', 25);
    emits.length = 0; writes.length = 0;
    call(ctx, 'transport', 1);
    const g = (n) => emits.filter(e => e[0] === 0 && e[1] === n).map(e => e[2]);
    assert.ok(Math.abs(g('p_seekA').slice(-1)[0] - 0.5 * 99999) < 1e-6);
    assert.deepStrictEqual(g('p_runA').slice(-1), [1]);
    assert.ok(writes.some(w => w[0] === 'sfB' && w[1] === 'seek' && Math.abs(w[2] - 0.25 * 199999 / 48000 * 1000) < 1e-6), 'disk source seeks in ms');
    call(ctx, 'transport', 0);
    assert.deepStrictEqual(g('p_runA').slice(-1), [0]);
    assert.ok(writes.some(w => w[0] === 'sfB' && w[1] === 'int' && w[2] === 0));
    call(ctx, 'follow', 0); call(ctx, 'play', 1);
    assert.deepStrictEqual(g('p_runA').slice(-1), [1]);
});

test('control: curves - editor drag updates buffer and Node, release commits to the pattr; mirror links pairs', () => {
    const { ctx, emits, writes } = env('amalgama-control.js');
    call(ctx, 'curvesbuf', 'cv'); call(ctx, 'init'); call(ctx, 'hello', 1);
    const vals = Array.from({ length: 32 }, (_, i) => i / 31 * 2 - 1);
    writes.length = 0; emits.length = 0;
    call(ctx, 'curvedit', 0, ...vals);
    const buf = Array.from(writes.filter(w => w[0] === 'buffer').slice(-1)[0][3]);
    assert.deepStrictEqual(buf.slice(0, 32), vals); assert.deepStrictEqual(buf.slice(32, 64), vals, 'mirror: B->A follows');
    assert.ok(!writes.some(w => w[0] === 'curvestore'), 'no undo step while dragging');
    assert.ok(emits.some(e => e[0] === 1 && e[1] === 'curves' && e.length === 2 + 128));
    call(ctx, 'curvecommit', 0, ...vals);
    assert.ok(writes.some(w => w[0] === 'curvestore' && w[1] === 'set' && w.length === 2 + 128));
    call(ctx, 'mirror', 0);
    call(ctx, 'curvedit', 1, ...new Array(32).fill(0));
    const b2 = Array.from(writes.filter(w => w[0] === 'buffer').slice(-1)[0][3]);
    assert.deepStrictEqual(b2.slice(0, 32), vals, 'unlinked'); assert.ok(b2.slice(32, 64).every(x => x === 0));
    // Set recall through the pattr
    call(ctx, 'curvestore', ...new Array(128).fill(0.5));
    assert.ok(writes.filter(w => w[0] === 'buffer').slice(-1)[0][3].every(x => x === 0.5));
});

test('control: contention-map seek keeps the A/B pairing; forecast relay; audition toggles', () => {
    const state = new Array(1024).fill(0);
    state[388] = 10; state[389] = 20; state[392] = 77;
    const { ctx, emits, tasks } = env('amalgama-control.js', { state });
    call(ctx, 'statebuf', 'st'); call(ctx, 'init'); call(ctx, 'hello', 1);
    call(ctx, 'file', 'A', 'ram', 44100 * 100, 44100, 2, '/a.wav'); call(ctx, 'bufdone', 'audioA');
    call(ctx, 'file', 'B', 'ram', 44100 * 100, 44100, 2, '/b.wav'); call(ctx, 'bufdone', 'audioB');
    call(ctx, 'rateB', 2);
    emits.length = 0;
    call(ctx, 'seekfrac', 0.5);
    const g = (n) => emits.filter(e => e[0] === 0 && e[1] === n).map(e => e[2]).slice(-1)[0];
    assert.ok(Math.abs(g('p_seekA') - 50 * 44100) < 1);
    assert.ok(Math.abs(g('p_seekB') - (20 + 40 * 2) % 100 * 44100) < 1, 'B moves 2x the wall-clock distance');
    for (let i = 0; i < 6; i++) tasks[0].fn.call(ctx);
    const fs = emits.find(e => e[0] === 1 && e[1] === 'fstate');
    assert.ok(fs && fs.length === 2 + 5 + 96 + 5 && fs[2] === 77);
    call(ctx, 'audition', 5); assert.strictEqual(g('p_audition'), 5);
    call(ctx, 'audition', 5); assert.strictEqual(g('p_audition'), -1);
});

test('control: Disk sources follow the effective rate (attraction detune) through sfplay~ speed', () => {
    const state = new Array(1024).fill(0);
    const { ctx, writes, tasks } = env('amalgama-control.js', { state });
    call(ctx, 'statebuf', 'st'); call(ctx, 'init'); call(ctx, 'hello', 1);
    call(ctx, 'file', 'B', 'disk', 44100 * 3600, 44100, 2, '/long.wav');
    call(ctx, 'transport', 1);
    state[657] = 1; state[658] = 1.0595;
    writes.length = 0;
    tasks[0].fn.call(ctx);
    const sp = writes.filter(w => w[0] === 'sfB' && w[1] === 'speed').map(w => w[2]);
    assert.ok(sp.length && Math.abs(sp[sp.length - 1] - 1.0595) < 1e-9, 'speed ' + sp);
    writes.length = 0; state[658] = 1.05951; tasks[0].fn.call(ctx);
    assert.ok(!writes.some(w => w[0] === 'sfB' && w[1] === 'speed'), 'no resend for a negligible change');
    assert.ok(!writes.some(w => w[0] === 'sfA'), 'RAM / idle sources untouched');
});

test('control: feedback detector fires when the files reappear in the input, not for an independent input', () => {
    const mk = (fb) => {
        const state = new Array(1024).fill(0);
        for (let i = 0; i < 128; i++) {
            const out = -30 + 10 * Math.sin(i / 5) + (i % 7);
            const inp = fb ? -30 + 10 * Math.sin((i - 6) / 5) + ((i - 6 + 70) % 7) : -25 + 3 * Math.cos(i * 1.7);
            state[400 + 2 * i] = inp; state[401 + 2 * i] = out;
        }
        state[397] = 0;
        const e = env('amalgama-control.js', { state });
        call(e.ctx, 'statebuf', 'st'); call(e.ctx, 'init'); call(e.ctx, 'live', 1);
        for (let i = 0; i < 8; i++) e.tasks[0].fn.call(e.ctx);
        return e.emits.filter(x => x[0] === 4 && x[1] === 'feedback').map(x => x[2]).slice(-1)[0] || 0;
    };
    assert.strictEqual(mk(true), 1);
    assert.strictEqual(mk(false), 0);
});

test('views paint and tick in an ES5 context (strip and window sizes)', () => {
    const state = new Array(1024).fill(0);
    state[657] = 1; state[658] = 1.5; state[661] = 1; state[662] = 300; state[665] = 0.4; state[667] = -0.5; state[668] = 0.7; state[669] = 512; state[675] = 1.2;
    for (let b = 0; b < 32; b++) { state[b] = (b % 5) - 2; state[32 + b] = 3 - (b % 7); state[64 + b] = -999; state[192 + b] = b % 3 - 1; state[224 + b] = -30; state[256 + b] = -40; state[288 + b] = -200; }
    state[393] = 32; state[388] = 12; state[389] = 30;
    const dicts = { fc: { cols: 250, nb: 32, colms: 40, data: new Array(250 * 8).fill(0x204081) },
        map: { columns: 600, durA: 120, contention: new Array(600).fill(0.4), shareA: new Array(600).fill(0.3), shareB: new Array(600).fill(0.5) } };
    for (const [file, size, args] of [['amalgama-panel.js', [1530, 169]], ['amalgama-side.js', [180, 14], ['x', 'A', 'pos']],
        ['amalgama-side.js', [116, 14], ['x', 'B', 'mod']], ['amalgama-beacon.js', [104, 28]], ['amalgama-file.js', [196, 38], ['x', 'B']], ['amalgama-ribbon.js', [206, 120]],
        ['amalgama-ribbon.js', [720, 300]], ['amalgama-plane.js', [120, 120]], ['amalgama-plane.js', [350, 300]], ['amalgama-trace.js', [206, 18]],
        ['amalgama-trace.js', [350, 296]], ['amalgama-meters.js', [122, 140]], ['amalgama-curves.js', [720, 296]], ['amalgama-cmap.js', [1080, 64]]]) {
        const { ctx, emits } = env(file, { size, state, dicts, args });
        call(ctx, 'statebuf', 'st');
        call(ctx, 'settings', 0, 1, 1, 3, 0.5, 32, 0, 1, -70, 4);
        if (file === 'amalgama-file.js') { call(ctx, 'fileinfo', 600, 44100, 2, 'long name.wav'); call(ctx, 'overview', ...new Array(200).fill(0.5)); call(ctx, 'status', 'analyzing', 'Analyzing 43%'); }
        if (file === 'amalgama-ribbon.js') call(ctx, 'forecast', 'fc');
        if (file === 'amalgama-cmap.js') { call(ctx, 'mapdata', 'map'); call(ctx, 'onclick', 540, 10); assert.deepStrictEqual(emits.slice(-1)[0], [0, 'seekfrac', 0.5]); }
        if (file === 'amalgama-curves.js') {
            call(ctx, 'curves', ...new Array(128).fill(1)); call(ctx, 'ltas', 'A', ...new Array(64).fill(-40));
            call(ctx, 'onclick', 200, 150, 1, 0, 0, 0, 0); call(ctx, 'ondrag', 400, 100, 1, 0, 0); call(ctx, 'ondrag', 400, 100, 0, 0, 0);
            assert.ok(emits.some(e => e[1] === 'curvedit') && emits.some(e => e[1] === 'curvecommit'));
        }
        if (file === 'amalgama-plane.js') { call(ctx, 'tick'); call(ctx, 'onidle', 60, 60); call(ctx, 'onclick', 60, 60); assert.ok(emits.some(e => e[1] === 'audition')); }
        if (file === 'amalgama-panel.js') { call(ctx, 'latency', 2048); call(ctx, 'ramwarn', 2.5); call(ctx, 'feedback', 1); call(ctx, 'page', 1); ctx.paint(); call(ctx, 'page', 0); }
        if (file === 'amalgama-side.js') { call(ctx, 'srcinfo', 'A', 2, 3, 5, 4); call(ctx, 'srcinfo', 'B', 1, 1, 5, 0); }
        if (file === 'amalgama-meters.js') call(ctx, 'mapname', 2, 'Auto Filter · Frequency');
        for (let i = 0; i < 5; i++) { call(ctx, 'tick'); }
        if (ctx.paint) ctx.paint();
    }
});

test('control: pages hide / show widgets by name and tell the panel', () => {
    const { ctx, emits, named } = env('amalgama-control.js');
    const layout = JSON.parse(fs.readFileSync(path.join(DEV, 'layout.json'), 'utf8'));
    call(ctx, 'init');
    assert.strictEqual(named[layout.pages.engine[0]].hidden, 1);
    assert.strictEqual(named[layout.pages.play[0]].hidden, 0);
    call(ctx, 'page', 1);
    assert.strictEqual(named[layout.pages.engine[0]].hidden, 0);
    assert.strictEqual(named['depth'].hidden, 1);
    assert.deepStrictEqual(emits.filter(e => e[0] === 4 && e[1] === 'page').slice(-1)[0], [4, 'page', 1]);
});

test('control: Link - gen multiplies, Node gets B base rate; Just snaps the ratio', () => {
    const { ctx, emits } = env('amalgama-control.js');
    call(ctx, 'init'); call(ctx, 'hello', 1);
    const g = (n) => emits.filter(e => e[0] === 0 && e[1] === n).map(e => e[2]).slice(-1)[0];
    const nd = (n) => emits.filter(e => e[0] === 1 && e[1] === 'param' && e[2] === n).map(e => e[3]).slice(-1)[0];
    call(ctx, 'rateA', 1.25); call(ctx, 'rateB', 1.52);
    assert.strictEqual(g('p_link'), 0); assert.strictEqual(nd('rateB'), 1.52);
    call(ctx, 'link', 1);
    assert.strictEqual(g('p_link'), 1); assert.ok(Math.abs(nd('rateB') - 1.25 * 1.52) < 1e-9);
    call(ctx, 'link', 2);
    assert.ok(Math.abs(g('p_rateB') - 1.5) < 1e-9, 'snapped to 3:2: ' + g('p_rateB'));
    assert.ok(Math.abs(nd('rateB') - 1.875) < 1e-9);
    call(ctx, 'rateB', 0.62); assert.ok(Math.abs(g('p_rateB') - 0.625) < 1e-9, '5:8 below the octave: ' + g('p_rateB'));
});

test('control: clocks - metros per sync division, Notes step, Keys set positions, Step button, slot offset', () => {
    const { ctx, emits, writes } = env('amalgama-control.js');
    call(ctx, 'init');
    const g = (n) => emits.filter(e => e[0] === 0 && e[1] === n).map(e => e[2]);
    call(ctx, 'clockA', 4);
    assert.ok(writes.some(w => w[0] === 'metA' && w[1] === 'interval' && w[2] === '16n'));
    assert.ok(writes.some(w => w[0] === 'metA' && w[1] === 'active' && w[2] === 1));
    call(ctx, 'clock', 'A'); call(ctx, 'clock', 'A');
    assert.deepStrictEqual(g('p_clknA').slice(-1), [2]);
    call(ctx, 'clockB', 1); call(ctx, 'note', 60, 100); call(ctx, 'note', 60, 0);
    assert.deepStrictEqual(g('p_clknB').slice(-1), [1], 'note-on steps, note-off does not');
    call(ctx, 'clockB', 2); call(ctx, 'note', 66, 90);
    assert.ok(Math.abs(g('p_keyB').slice(-1)[0] - 0.5) < 1e-9);
    call(ctx, 'clockB', 0); assert.deepStrictEqual(g('p_keyB').slice(-1), [-1]);
    call(ctx, 'stepB'); assert.deepStrictEqual(g('p_clknB').slice(-1), [2]);
    call(ctx, 'slotA', 5); assert.deepStrictEqual(g('p_slotA').slice(-1), [4]);
    const clr = g('p_clrA').length; call(ctx, 'srcA', 1); assert.ok(g('p_clrA').length > clr, 'source change resets the clock offset');
});

test('control: capture toggles gen, clocked when a clock is live; finished capture writes the array file', () => {
    const state = new Array(1024).fill(0);
    const { ctx, emits, writes, tasks } = env('amalgama-control.js', { state });
    call(ctx, 'statebuf', 'st'); call(ctx, 'init');
    call(ctx, 'arrays', '/Users/x/Library/Application Support/Amalgama/arrays', 1, 0);
    assert.ok(writes.some(w => w[0] === 'arrA' && w[1] === 'read' && w[2] === '/Users/x/Library/Application Support/Amalgama/arrays/amalgama-arrays-A.wav'));
    assert.ok(!writes.some(w => w[0] === 'arrB' && w[1] === 'read'), 'no file, no read');
    const g = (n) => emits.filter(e => e[0] === 0 && e[1] === n).map(e => e[2]).slice(-1)[0];
    call(ctx, 'captureA');
    assert.strictEqual(g('p_capA'), 1); assert.strictEqual(g('p_capClkA'), 0, 'free-running without a clock');
    call(ctx, 'clockB', 3); call(ctx, 'clock', 'B'); call(ctx, 'captureB');
    assert.strictEqual(g('p_capClkB'), 1, 'clocked after a recent edge');
    state[661] = 1; tasks[0].fn.call(ctx);
    state[661] = 0; writes.length = 0; tasks[0].fn.call(ctx);
    assert.ok(writes.some(w => w[0] === 'arrA' && w[1] === 'writewave' && /amalgama-arrays-A\.wav$/.test(w[2])), 'written on capture end');
    assert.ok(writes.some(w => w[0] === 'arrA' && w[1] === 'samptype' && w[2] === 'float32'));
});
