// node --test tests/js.test.cjs -- the Max JS (control, face, displays, routing) against stubs inside a
// context stripped of post-ES5 builtins, plus the structure of the built patch and the frozen file.
// Build first. Not a substitute for loading the device in Live.
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path'), vm = require('vm');
const DEV = path.join(__dirname, '../device');
const STRIP = `(function(){
 var p=[[Array.prototype,['fill','find','findIndex','includes','flat','flatMap','copyWithin','entries','keys','values','at']],
  [Array,['from','of']],[Object,['assign','entries','values','fromEntries']],
  [String.prototype,['includes','startsWith','endsWith','repeat','padStart','padEnd','trimStart','trimEnd','at','replaceAll']],
  [Number,['isFinite','isInteger','isNaN','parseFloat','parseInt','EPSILON']],
  [Math,['trunc','sign','log2','log10','hypot','cbrt','tanh']]];
 p.forEach(function(e){e[1].forEach(function(k){try{delete e[0][k];}catch(x){}});});
 ['Map','Set','WeakMap','WeakSet','Symbol','Promise','Proxy','Reflect'].forEach(function(k){delete globalThis[k];});
})();`;
const stubObj = () => new Proxy(function () {}, { get: (t, k) => (k === 'text_measure' ? () => [24, 9] : stubObj()), apply: () => stubObj(), construct: () => stubObj() });

// widgets: echo 'float' / 'int' back into the controller like a live.* object would.
function load(file, extra = {}) {
  const out = [], writes = [], tasks = [];
  const ctx = Object.assign({
    outlet: (o, ...a) => out.push([o, ...a]), post: () => {}, error: () => {}, messagename: '',
    arrayfromargs: a => Array.prototype.slice.call(a), jsarguments: [file, 0],
    Task: function (fn, self, arg) { this.fn = fn; this.arg = arg; this.schedule = () => tasks.push(this); this.repeat = () => tasks.push(this); this.cancel = () => {}; },
    Buffer: function () {
      this.framecount = () => 441000; this.channelcount = () => 2; this.length = () => 10000;
      this.peek = (c, i, n) => { const a = []; for (let j = 0; j < (n || 1); j++) a.push(Math.sin(i + j) * 0.5); return (n || 1) > 1 ? a : a[0]; };
    },
    LiveAPI: function (cb) { this.get = k => (k === 'tempo' ? [120] : '{}'); this.set = () => {}; },
    max: { getcolor: () => [0.5, 0.5, 0.5, 1] }, mgraphics: stubObj(),
  }, extra);
  ctx.patcher = { getnamed: key => ({ message: (m, v) => {
    writes.push([key, m, v]);
    if ((m === 'float' || m === 'int') && typeof ctx.anything === 'function' && ctx.state && Object.prototype.hasOwnProperty.call(ctx.state, key)) {
      ctx.messagename = key; ctx.anything(v);
    }
  } }) };
  ctx.include = n => vm.runInContext(fs.readFileSync(path.join(DEV, n), 'utf8'), ctx);
  vm.createContext(ctx);
  vm.runInContext(STRIP, ctx);
  vm.runInContext(fs.readFileSync(path.join(DEV, file), 'utf8'), ctx, { filename: file });
  return { ctx, out, writes, tasks };
}
const gen = (o, name) => o.filter(m => m[0] === 0 && m[1] === name).map(m => m[2]);
const last = (o, name) => { const v = gen(o, name); return v[v.length - 1]; };
function send(ctx, name, ...args) { ctx.messagename = name; if (typeof ctx[name] === 'function') ctx[name](...args); else ctx.anything(...args); }
const ranges = {};
fs.readFileSync(path.join(DEV, 'moirai.genexpr'), 'utf8')
  .replace(/^Param (\w+)\(([-\d.e]+), min=([-\d.e]+), max=([-\d.e]+)\)/gm, (_, n, d, lo, hi) => { ranges[n] = [+lo, +hi, +d]; });
const patch = () => JSON.parse(fs.readFileSync(path.join(DEV, 'Moirai.maxpat'), 'utf8')).patcher;
const MO = (() => { const c = { }; vm.createContext(c); vm.runInContext(fs.readFileSync(path.join(DEV, 'moirai.control.js'), 'utf8').match(/^var MO = .*$/m)[0], c); return c.MO; })();

test('control: init sends every engine param inside its range, and the widget defaults are the engine defaults', () => {
  const { ctx, out } = load('moirai.control.js');
  ctx.init();
  const perEvent = /^(vel|note|mw|srcsr|srcch)$/;
  for (const n of Object.keys(ranges)) if (!perEvent.test(n)) assert.ok(gen(out, n).length, `never sent ${n}`);
  for (const m of out.filter(m => m[0] === 0)) {
    assert.ok(ranges[m[1]], `unknown gen param ${m[1]}`);
    assert.ok(m[2] >= ranges[m[1]][0] && m[2] <= ranges[m[1]][1], `${m[1]}=${m[2]}`);
    if (!/_clr$|^rwd$|^srcok$/.test(m[1])) assert.ok(Math.abs(m[2] - ranges[m[1]][2]) < 1e-9, `${m[1]}: widget default ${m[2]} vs engine ${ranges[m[1]][2]}`);
  }
});

test('control: every parameter at its min and max maps into the engine ranges', () => {
  const { ctx, out } = load('moirai.control.js');
  ctx.init();
  const P = patch();
  for (const b of P.boxes.map(x => x.box).filter(b => b.parameter_enable === 1 && b.maxclass !== 'live.drop')) {
    const v = b.saved_attribute_attributes.valueof;
    assert.strictEqual(ctx.state[b.id], v.parameter_initial[0], `default of ${b.id}`);
    out.length = 0;
    send(ctx, b.id, v.parameter_mmin); send(ctx, b.id, v.parameter_mmax);
    for (const m of out.filter(m => m[0] === 0)) assert.ok(m[2] >= ranges[m[1]][0] - 1e-9 && m[2] <= ranges[m[1]][1] + 1e-9, `${b.id} -> ${m[1]}=${m[2]}`);
    send(ctx, b.id, v.parameter_initial[0]);
  }
});

test('control: no parameter shares its name with a controller function (Max would call the function)', () => {
  const src = fs.readFileSync(path.join(DEV, 'moirai.control.js'), 'utf8');
  const fns = new Set([...src.matchAll(/^function (\w+)/gm)].map(m => m[1]));
  const hits = Object.keys(MO.ROSTER).filter(k => fns.has(k) && MO.ROSTER[k][1] !== null && k !== 'drop');
  assert.deepStrictEqual(hits, []);
});

test('control: Quantize, Key Pitch and Key Gate, Sync', () => {
  const { ctx, out } = load('moirai.control.js');
  ctx.init();
  send(ctx, 'quantize', 1); send(ctx, 'cspeed', 1.02); assert.ok(Math.abs(last(out, 'c_spd') - 1) < 1e-9);
  send(ctx, 'cspeed', -0.51); assert.ok(Math.abs(last(out, 'c_spd') + 0.5) < 1e-9);
  send(ctx, 'quantize', 3); send(ctx, 'cspeed', 1.45); assert.ok(Math.abs(last(out, 'c_spd') - 1.5) < 1e-9);
  send(ctx, 'cspeed', 0.8); assert.ok(Math.abs(last(out, 'c_spd') - 0.8) < 1e-9, '4/5 below the octave');
  send(ctx, 'quantize', 2); send(ctx, 'cspeed', 0.7); assert.ok(Math.abs(last(out, 'c_spd') - 0.5) < 1e-9);
  send(ctx, 'quantize', 0); send(ctx, 'cspeed', 1);
  send(ctx, 'ckey', 1); ctx.note(72, 100);
  assert.ok(Math.abs(last(out, 'c_spd') - 2) < 1e-9, 'an octave up');
  assert.ok(Math.abs(last(out, 'l_spd') - 1) < 1e-9, 'Lachesis (Key Off) untouched');
  send(ctx, 'lkey', 2); ctx.note(72, 0);
  assert.strictEqual(last(out, 'l_rec'), 0, 'Gate: no key, no recording');
  ctx.note(50, 90); assert.strictEqual(last(out, 'l_rec'), 1);
  ctx.allnotesoff(); assert.strictEqual(last(out, 'l_rec'), 0);
  send(ctx, 'async', 5); assert.ok(Math.abs(last(out, 'a_len') - 2000) < 1e-9, '1 bar at 120 bpm');
  send(ctx, 'async', 9); assert.ok(Math.abs(last(out, 'a_len') - 32000) < 1e-9, '16 bars at 120 bpm');
});

function placement(writes) {
  // last presentation_rect / hidden per widget, as the controller left them
  const at = {};
  for (const w of writes) {
    if (w[1] === 'presentation_rect') (at[w[0]] = at[w[0]] || {}).x = w[2];
    if (w[1] === 'hidden') (at[w[0]] = at[w[0]] || {}).hidden = w[2];
  }
  return at;
}

test('control: opening a panel shows its controls beside the strip, moves the rest right and resizes the device', () => {
  const { ctx, out, writes } = load('moirai.control.js');
  ctx.init();
  const widths = () => out.filter(m => m[0] === 2 && m[1] === 'setwidth').map(m => m[2]);
  const closedW = MO.LAYOUT.width;
  assert.deepStrictEqual(widths(), [closedW]);
  let at = placement(writes);
  assert.strictEqual(at.lwin.hidden, 1, 'panels start closed');
  const thread0 = at.weave.x;
  send(ctx, 'lopen', 1);
  at = placement(writes);
  assert.strictEqual(at.lwin.hidden, 0); assert.strictEqual(at.cwin.hidden, 1);
  assert.ok(at.lwin.x > at.lspeed.x && at.lwin.x < at.aspeed.x, 'between its strip and the next fate');
  assert.strictEqual(at.weave.x - thread0, 538, 'everything after it moved by the panel width');
  assert.strictEqual(widths().pop(), closedW + 538);
  for (const f of ['c', 'a']) send(ctx, f + 'open', 1);
  assert.strictEqual(widths().pop(), MO.LAYOUT.wmax);
  ctx.select(1); assert.strictEqual(ctx.state.lopen, 0, 'Loom click closes it again');
  assert.strictEqual(placement(writes).lwin.hidden, 1);
  const n = writes.length; ctx.refresh(false); assert.strictEqual(writes.length, n, 'nothing re-sent without a change');
});

test('control: Topology presets write the sends, a later send edit switches to Custom, Ananke stays in range', () => {
  const { ctx, out, writes } = load('moirai.control.js');
  ctx.init(); ctx.ready = 1;
  send(ctx, 'topology', 2);
  assert.strictEqual(ctx.state.sac, 60); assert.strictEqual(ctx.state.sca, 0); assert.strictEqual(ctx.state.topology, 2);
  ctx.topoUntil = 0;
  send(ctx, 'sca', 30);
  assert.strictEqual(ctx.state.topology, 4, 'Custom');
  out.length = 0;
  for (let s = 0; s < MO.SCOPES.length; s++) { send(ctx, 'scope', s); ctx.action('ananke'); }
  assert.ok(out.length > 50);
  for (const m of out.filter(m => m[0] === 0)) assert.ok(m[2] >= ranges[m[1]][0] - 1e-9 && m[2] <= ranges[m[1]][1] + 1e-9, `${m[1]}=${m[2]}`);
});

test('control: Clear and Rewind count presses; Clear clears the right buffer~ after the dip starts', () => {
  const { ctx, out, writes, tasks } = load('moirai.control.js');
  ctx.init(); out.length = 0;
  ctx.action('lclear'); ctx.action('lclear'); ctx.action('rewind');
  assert.deepStrictEqual(gen(out, 'l_clr'), [1, 2]); assert.deepStrictEqual(gen(out, 'rwd'), [1]);
  const t = tasks.find(t => t.arg === 'l'); assert.ok(t); t.fn.call(ctx, t.arg);
  assert.ok(writes.some(w => w[0] === 'tape2' && w[1] === 'clear'));
});

test('control: a drop replaces the source buffer~; its done bang reports frames, channels and rate', () => {
  const { ctx, out, writes } = load('moirai.control.js');
  ctx.init(); ctx.srcbuffer('012mosrc'); out.length = 0;
  ctx.drop('Macintosh', 'HD:/Users/x/My', 'Loop.wav');
  assert.ok(writes.some(w => w[0] === 'src' && w[1] === 'replace' && w[2] === 'Macintosh HD:/Users/x/My Loop.wav'));
  assert.strictEqual(last(out, 'srcok'), 0);
  ctx.drop('none'); ctx.srcdone();
  assert.strictEqual(last(out, 'srcok'), 1); assert.strictEqual(last(out, 'srcch'), 2);
  assert.strictEqual(last(out, 'src'), '012mosrc', 'gen~ re-bound to the loaded buffer~');
  assert.ok(out.findIndex(m => m[1] === 'src') < out.findIndex(m => m[1] === 'srcok' && m[2] === 1), 'before srcok');
  assert.ok(Math.abs(last(out, 'srcsr') - 44100) < 1e-6);
  assert.ok(out.some(m => m[0] === 1 && m[1] === 'file' && m[2] === 'My Loop.wav'));
});

test('control: no done bang from buffer~ -- the poll finishes the load once the frame count holds', () => {
  const { ctx, out, tasks } = load('moirai.control.js');
  ctx.init(); ctx.srcbuffer('012mosrc'); out.length = 0;
  ctx.drop('/Users/x/five minutes.wav');
  const t = tasks[tasks.length - 1];
  assert.ok(out.some(m => m[0] === 1 && m[1] === 'status' && m[2] === 'reading'));
  for (let i = 0; i < 4; i++) t.fn.call(ctx);
  assert.notStrictEqual(last(out, 'srcok'), 1, 'not before the count has held for a second');
  t.fn.call(ctx);
  assert.strictEqual(last(out, 'srcok'), 1);
  assert.ok(out.some(m => m[0] === 1 && m[1] === 'status' && m[2] === 'no done bang'));
  out.length = 0; ctx.srcdone();
  assert.ok(out.some(m => m[0] === 1 && m[1] === 'loaded') && !gen(out, 'srcok').length, 'a late bang only redraws');
});

test('control: an unreadable file says so instead of loading forever', () => {
  const { ctx, out, tasks } = load('moirai.control.js', { Buffer: function () { this.framecount = () => 0; } });
  ctx.init(); ctx.srcbuffer('012mosrc'); out.length = 0;
  ctx.drop('/Users/x/broken.wav');
  const t = tasks[tasks.length - 1];
  for (let i = 0; i < 150; i++) t.fn.call(ctx);
  assert.ok(out.some(m => m[0] === 1 && m[1] === 'status' && m[2] === 'could not read file'));
});

test('displays: panel, source, Loom and the four wells load, take their messages and paint without throwing', () => {
  for (const [file, args] of [['moirai.panel.js', 0], ['moirai.source.js', 0], ['moirai.loom.js', 0], ['moirai.meter.js', 0],
    ['moirai.meter.js', 1], ['moirai.meter.js', 2], ['moirai.meter.js', 3], ['moirai.meter.js', 4], ['moirai.meter.js', 6]]) {
    const { ctx, out } = load(file, { jsarguments: [file, args] });
    if (ctx.viewbuffer) ctx.viewbuffer('x');
    if (ctx.srcbuffer) ctx.srcbuffer('y');
    send(ctx, 'state', 'lopen', 1); send(ctx, 'state', 'aopen', 1); send(ctx, 'state', 'input', 0);
    if (ctx.file) { ctx.file('a.wav', 0, 0, 0); ctx.status('reading'); ctx.paint(); ctx.file('a.wav', 441000, 2, 44100); ctx.status(''); ctx.loaded(); assert.ok(ctx.wave.length > 100, 'overview'); }
    if (ctx.held) ctx.held(1, 60);
    if (ctx.tick) ctx.tick();
    ctx.paint();
    if (file === 'moirai.loom.js') { ctx.onclick(71 + 46, 71); assert.deepStrictEqual(out[out.length - 1], [0, 'select', 1]); }
  }
  const { ctx } = load('moirai.routing.js'); ctx.init(); ctx.select(0);
});

const LC = { MO };
vm.createContext(LC);
vm.runInContext(fs.readFileSync(path.join(DEV, 'moirai.panel.js'), 'utf8').match(/function moLayout[\s\S]*?\n}\n/)[0], LC);
const layoutOf = open => { LC.o = open; return vm.runInContext('moLayout(o)', LC); };

test('patch: unique parameter names; in every open / closed combination, all controls inside the device and none overlapping', () => {
  const P = patch();
  const boxes = P.boxes.map(x => x.box), params = boxes.filter(b => b.parameter_enable === 1);
  const longs = params.map(b => b.saved_attribute_attributes.valueof.parameter_longname);
  assert.strictEqual(new Set(longs).size, longs.length, 'unique long names');
  assert.strictEqual(P.devicewidth, MO.LAYOUT.width);
  const keys = Object.keys(MO.RECTS).filter(k => !/^(source|loom|meter)/.test(k) && k !== 'drop');
  for (let m = 0; m < 8; m++) {
    const open = { c: !!(m & 1), l: !!(m & 2), a: !!(m & 4) }, lay = layoutOf(open);
    const on = keys.filter(k => lay[MO.ROSTER[k][0]].on).map(k => { const r = MO.RECTS[k], d = lay[MO.ROSTER[k][0]].dx; return [k, [r[0] + d, r[1], r[2], r[3]]]; });
    for (const [k, r] of on) assert.ok(r[0] >= 0 && r[1] >= 0 && r[0] + r[2] <= lay._width && r[1] + r[3] <= 169, `${k} outside ${r} (open ${m})`);
    for (let i = 0; i < on.length; i++) for (let j = i + 1; j < on.length; j++) {
      const a = on[i][1], b = on[j][1];
      assert.ok(!(a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]), `${on[i][0]} overlaps ${on[j][0]} (open ${m})`);
    }
  }
  // the saved patch shows every panel closed
  for (const b of boxes.filter(b => b.varname && MO.ROSTER[b.varname] && /^panel/.test(MO.ROSTER[b.varname][0]))) assert.strictEqual(b.hidden, 1, b.varname);
  for (const bank of Object.values(P.parameters.parameterbanks)) for (const k of bank.parameters) assert.ok(params.some(b => b.id === k), `bank ${bank.name}: ${k}`);
});

test('frozen: instrument header, every dependency embedded, main patch first', () => {
  const a = fs.readFileSync(path.join(DEV, 'Moirai.amxd'));
  assert.strictEqual(a.slice(0, 4).toString(), 'ampf'); assert.strictEqual(a.slice(8, 12).toString(), 'iiii');
  const s = a.toString('latin1');
  for (const n of ['Moirai.amxd', 'moirai.control.js', 'moirai.routing.js', 'moirai.panel.js', 'moirai.source.js', 'moirai.loom.js', 'moirai.meter.js', 'moirai.theme.js'])
    assert.ok(s.includes(n + '\0'), n);
  const names = [...s.matchAll(/fnam[\s\S]{4}([\w. -]+)\0/g)].map(m => m[1]);
  assert.strictEqual(names[0], 'Moirai.amxd'); assert.strictEqual(names.length, 8);
});
