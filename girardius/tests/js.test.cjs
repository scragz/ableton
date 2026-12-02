// node --test tests/js.test.cjs -- the Max JS (control, face) against stubs, inside a context stripped
// of post-ES5 builtins, plus the structure of the built patch. Build first.
// Not a substitute for loading the device in Live.
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path'), vm = require('vm');
const { run } = require('./harness.cjs');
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
const mtof = n => 440 * Math.pow(2, (n - 69) / 12);

function load(file, extra = {}) {
  const out = [], writes = [];
  const ctx = Object.assign({
    outlet: (o, ...a) => out.push([o, ...a]), post: () => {}, messagename: '',
    Task: function (fn, self) { this.fn = fn; this.schedule = () => {}; this.cancel = () => {}; },
    max: { getcolor: () => [0.5, 0.5, 0.5, 1] },
  }, extra);
  if (!ctx.patcher) ctx.patcher = { getnamed: key => ({ message: (m, v) => writes.push([key, m, v]) }) };
  ctx.include = n => vm.runInContext(fs.readFileSync(path.join(DEV, n), 'utf8'), ctx);
  vm.createContext(ctx);
  vm.runInContext(STRIP, ctx);
  vm.runInContext(fs.readFileSync(path.join(DEV, file), 'utf8'), ctx, { filename: file });
  return { ctx, out, writes };
}
const gen = (o, name) => o.filter(m => m[0] === 0 && m[1] === name).map(m => m[2]);
const last = (o, name) => { const v = gen(o, name); return v[v.length - 1]; };
function send(ctx, name, ...args) { ctx.messagename = name; if (typeof ctx[name] === 'function') ctx[name](...args); else ctx.anything(...args); }
const ranges = {};
fs.readFileSync(path.join(DEV, 'girardius.genexpr'), 'utf8')
  .replace(/^Param (\w+)\(([-\d.]+), min=([-\d.]+), max=([-\d.]+)\)/gm, (_, n, d, lo, hi) => { ranges[n] = [+lo, +hi]; });

test('control: init sends every engine param, inside its declared range, and the widget extremes stay in range', () => {
  const { ctx, out } = load('girardius.control.js');
  ctx.init();
  const perStrike = /^[nvs][1-4]$/;
  for (const n of Object.keys(ranges)) if (!perStrike.test(n)) assert.ok(gen(out, n).length, `never sent ${n}`);
  const P = JSON.parse(fs.readFileSync(path.join(DEV, 'Girardius.maxpat'), 'utf8')).patcher;
  for (const b of P.boxes.map(x => x.box).filter(b => b.parameter_enable === 1)) {
    const v = b.saved_attribute_attributes.valueof;
    assert.ok(Object.prototype.hasOwnProperty.call(ctx.state, b.id), `no state for ${b.id}`);
    assert.strictEqual(ctx.state[b.id], v.parameter_initial[0], `default of ${b.id} out of sync with build.py`);
    send(ctx, b.id, v.parameter_mmin); send(ctx, b.id, v.parameter_mmax);
  }
  for (const m of out.filter(m => m[0] === 0 && ranges[m[1]])) assert.ok(m[2] >= ranges[m[1]][0] && m[2] <= ranges[m[1]][1], `${m[1]}=${m[2]}`);
});

test('control: a note picks a bell, sends pitch and velocity before the strike, gates it, and writes no widget', () => {
  const { ctx, out, writes } = load('girardius.control.js');
  ctx.init(); out.length = 0;
  ctx.note(48, 100);
  assert.ok(Math.abs(last(out, 'n1') - mtof(48)) < 1e-9 && Math.abs(last(out, 'v1') - 100 / 127) < 1e-9);
  assert.strictEqual(last(out, 's1'), 1); assert.strictEqual(last(out, 'g1'), 1);
  const iN = out.findIndex(m => m[1] === 'n1'), iS = out.findIndex(m => m[1] === 's1');
  assert.ok(iN < iS);
  ctx.note(48, 0); assert.strictEqual(last(out, 'g1'), 0); assert.strictEqual(last(out, 's1'), 1, 'note-off does not strike');
  assert.strictEqual(writes.length, 0);
});

test('control: same note re-strikes its own bell; new notes take the oldest free bell, then steal the oldest', () => {
  const { ctx, out } = load('girardius.control.js');
  ctx.init(); out.length = 0;
  ctx.note(60, 90); ctx.note(62, 90); ctx.note(64, 90); ctx.note(65, 90);
  assert.deepStrictEqual([1, 2, 3, 4].map(v => last(out, 's' + v)), [1, 1, 1, 1]);
  ctx.note(60, 90);                       // same note: bell 1 again
  assert.strictEqual(last(out, 's1'), 2);
  ctx.note(62, 0);                        // bell 2 is free now
  ctx.note(67, 90);
  assert.ok(Math.abs(last(out, 'n2') - mtof(67)) < 1e-9 && last(out, 's2') === 2);
  ctx.note(69, 90);                       // all held: steal the oldest strike (bell 3, note 64)
  assert.ok(Math.abs(last(out, 'n3') - mtof(69)) < 1e-9 && last(out, 's3') === 2);
});

test('control: the sustain pedal holds gates (Toll keeps ringing) until it lifts; CC 123 drops everything', () => {
  const { ctx, out } = load('girardius.control.js');
  ctx.init(); out.length = 0;
  ctx.note(50, 100); ctx.pedalcc(127); ctx.note(50, 0);
  assert.strictEqual(last(out, 'g1'), 1);
  ctx.pedalcc(0); assert.strictEqual(last(out, 'g1'), 0);
  ctx.note(50, 100); ctx.note(52, 100); ctx.allnotesoff();
  assert.strictEqual(last(out, 'g1'), 0); assert.strictEqual(last(out, 'g2'), 0);
});

test('control: Strike re-rings the last note without a gate, and unlights 120 ms later', () => {
  const tasks = [];
  const { ctx, out, writes } = load('girardius.control.js', { Task: function (fn) { this.fn = fn; this.schedule = (ms) => { this.ms = ms; tasks.push(this); }; this.cancel = () => { const i = tasks.indexOf(this); if (i >= 0) tasks.splice(i, 1); }; } });
  ctx.init(); out.length = 0;
  ctx.action('strike');
  assert.ok(Math.abs(last(out, 'n1') - mtof(48)) < 1e-9 && last(out, 's1') === 1 && gen(out, 'g1').length === 0);
  ctx.note(55, 100); ctx.note(55, 0); ctx.action('strike');
  assert.strictEqual(gen(out, 's2').length + gen(out, 's1').length, 3);
  assert.strictEqual(tasks.length, 1); assert.strictEqual(tasks[0].ms, 120);
  tasks.shift().fn.call(ctx);
  assert.ok(writes.some(w => w[0] === 'strike' && w[1] === 'set' && w[2] === 0));
});

test('face paints from a real view buffer: ringing, tolling, every profile', () => {
  const ops = { n: 0 }, mg = new Proxy({}, { get: (t, k) => k === 'text_measure' ? () => [20, 9] : () => { ops.n++; } });
  for (const p of [{}, { toll: 1, depth: 0.5 }, { prof: 5, stretch: 1 }, { prof: 4, stretch: -1 }]) {
    const view = run(p, 1.2, { events: [[0.05, { s2: 1, n2: 220, g2: 1 }]] }).view;
    assert.strictEqual(view.a[12], 1, 'last voice'); assert.ok(view.a[1] > 0 && view.a[20] > 0 && view.a[33] > 0);
    const Buffer = function () { this.peek = (c, s, n) => Array.prototype.slice.call(view.a, s, s + n); };
    const face = load('girardius.panel.js', { mgraphics: mg, Buffer }).ctx;
    face.viewbuffer('v'); face.value('toll', p.toll || 0); face.value('depth', (p.depth || 0) * 100); face.voice(1, 57);
    for (let i = 0; i < 10; i++) { face.tick(); face.paint(); }
  }
  assert.ok(ops.n > 500);
});

test('built patch: wiring, face layering, no overlapping widgets on the face, banks, frozen deps', () => {
  const p = JSON.parse(fs.readFileSync(path.join(DEV, 'Girardius.maxpat'), 'utf8')).patcher;
  const boxes = p.boxes.map(b => b.box), byId = Object.fromEntries(boxes.map(b => [b.id, b]));
  const wired = (a, b) => p.lines.some(l => l.patchline.source[0] === a && l.patchline.destination[0] === b);
  assert.strictEqual(byId.panel.ignoreclick, 1); assert.strictEqual(byId.panel.background, 1);
  assert.strictEqual(boxes[boxes.length - 1].id, 'panel');
  const params = boxes.filter(b => b.parameter_enable === 1);
  const longs = params.map(b => b.saved_attribute_attributes.valueof.parameter_longname);
  assert.strictEqual(new Set(longs).size, longs.length, 'unique long names');
  for (const b of params) { assert.ok(wired(b.id, 'p-' + b.id) && wired('p-' + b.id, 'control'), b.id); }
  for (const b of params) for (const k of ['color', 'bgcolor', 'textcolor', 'activebgcolor']) assert.ok(!(k in b), `${b.id} sets ${k}`);
  assert.ok(wired('strike', 'msg-strike') && byId['msg-strike'].text === 'action strike' && byId.strike.mode === 1);
  const face = boxes.filter(b => b.presentation && b.id !== 'panel');
  // The Ring and Swing wells are drawn by the panel; nothing may sit on them.
  const wells = [[402, 20, 146, 140], [728, 46, 44, 106]];
  for (const b of face) {
    const r = b.presentation_rect;
    assert.ok(r[0] >= 0 && r[1] >= 0 && r[0] + r[2] <= p.devicewidth && r[1] + r[3] <= 169, `${b.id} off the face`);
    for (const c of [...wells, ...face.filter(o => o !== b).map(o => o.presentation_rect)]) {
      const hit = r[0] < c[0] + c[2] && c[0] < r[0] + r[2] && r[1] < c[1] + c[3] && c[1] < r[1] + r[3];
      assert.ok(!hit, `${b.id} overlaps ${c}`);
    }
  }
  for (const bank of Object.values(p.parameters.parameterbanks)) for (const k of bank.parameters) if (k !== '-') assert.ok(p.parameters[k], `bank ${bank.name}: ${k}`);
  const banked = Object.values(p.parameters.parameterbanks).flatMap(b => b.parameters);
  for (const b of params) assert.ok(banked.includes(b.id), `${b.id} in no bank`);
  const amxd = fs.readFileSync(path.join(DEV, 'Girardius.amxd'));
  assert.strictEqual(amxd.slice(0, 4).toString(), 'ampf'); assert.strictEqual(amxd.slice(8, 12).toString(), 'iiii');
  for (const d of ['girardius.control.js', 'girardius.panel.js', 'girardius.theme.js']) assert.ok(amxd.includes(Buffer.from(d)), d);
  const code = byId.dsp.patcher.boxes.find(b => b.box.id === 'code').box.code;
  assert.strictEqual(code, fs.readFileSync(path.join(DEV, 'girardius.genexpr'), 'utf8'));
  // GenExpr gotchas from AGENTS.md: no functions, braces on every for, no gen operator names as Params.
  assert.ok(!/^\w+\([\w ,]*\)\s*\{/m.test(code));
  for (const m of code.matchAll(/for \([^)]*\)\s*(.)/g)) assert.strictEqual(m[1], '{');
  for (const n of ['rate', 'phase', 'delta', 'change', 'gate', 'step', 'scale', 'mix', 't60', 'noise', 'sah', 'elapsed']) assert.ok(!ranges[n], `Param named ${n}`);
});
