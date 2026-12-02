// node --test tests/js.test.cjs -- the Max JS (control, face, displays) against stubs, inside a context
// stripped of post-ES5 builtins, plus the structure of the built patch. Build first.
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
fs.readFileSync(path.join(DEV, 'pneuma.genexpr'), 'utf8')
  .replace(/^Param (\w+)\(([-\d.]+), min=([-\d.]+), max=([-\d.]+)\)/gm, (_, n, d, lo, hi) => { ranges[n] = [+lo, +hi, +d]; });
const patch = () => JSON.parse(fs.readFileSync(path.join(DEV, 'Pneuma.maxpat'), 'utf8')).patcher;

test('control: init sends every engine param inside its range, widget defaults match the engine defaults', () => {
  const { ctx, out } = load('pneuma.control.js');
  ctx.init();
  const perNote = /^(fq\d|bvel|btrig)$/;
  for (const n of Object.keys(ranges)) if (!perNote.test(n)) assert.ok(gen(out, n).length, `never sent ${n}`);
  for (const m of out.filter(m => m[0] === 0 && ranges[m[1]])) {
    assert.ok(m[2] >= ranges[m[1]][0] && m[2] <= ranges[m[1]][1], `${m[1]}=${m[2]}`);
    if (!/^k/.test(m[1])) assert.ok(Math.abs(m[2] - ranges[m[1]][2]) < 1e-9, `${m[1]}: widget default ${m[2]} vs engine ${ranges[m[1]][2]}`);
  }
  const P = patch();
  for (const b of P.boxes.map(x => x.box).filter(b => b.parameter_enable === 1)) {
    const v = b.saved_attribute_attributes.valueof;
    assert.strictEqual(ctx.state[b.id], v.parameter_initial[0], `default of ${b.id}`);
    out.length = 0;
    send(ctx, b.id, v.parameter_mmin); send(ctx, b.id, v.parameter_mmax);
    for (const m of out.filter(m => m[0] === 0)) assert.ok(m[2] >= ranges[m[1]][0] - 1e-9 && m[2] <= ranges[m[1]][1] + 1e-9, `${b.id} -> ${m[1]}=${m[2]}`);
  }
});

test('control: a note sends pitch and velocity before its gate, opens kany once, writes no widget', () => {
  const { ctx, out, writes } = load('pneuma.control.js');
  ctx.init(); out.length = 0;
  ctx.note(48, 100);
  assert.ok(Math.abs(last(out, 'fq1') - mtof(48)) < 1e-9 && Math.abs(last(out, 'bvel') - 100 / 127) < 1e-9);
  assert.strictEqual(last(out, 'k1'), 1); assert.strictEqual(last(out, 'kany'), 1);
  const order = ['fq1', 'bvel', 'k1', 'kany'].map(n => out.findIndex(m => m[1] === n));
  assert.deepStrictEqual(order.slice().sort((a, b) => a - b), order);
  ctx.note(52, 90);
  assert.strictEqual(gen(out, 'kany').length, 1, 'kany only on a change');
  ctx.note(48, 0); assert.strictEqual(last(out, 'kany'), 1);
  ctx.note(52, 0); assert.strictEqual(last(out, 'kany'), 0);
  assert.strictEqual(writes.length, 0);
});

test('control: same note reuses its voice; new notes take the oldest free voice, then steal the oldest', () => {
  const { ctx, out } = load('pneuma.control.js');
  ctx.init(); out.length = 0;
  ctx.note(60, 90); ctx.note(62, 90); ctx.note(64, 90); ctx.note(65, 90);
  assert.deepStrictEqual([1, 2, 3, 4].map(v => last(out, 'k' + v)), [1, 1, 1, 1]);
  ctx.note(60, 0); ctx.note(60, 90);
  assert.ok(Math.abs(last(out, 'fq1') - mtof(60)) < 1e-9 && gen(out, 'fq1').length === 2);
  ctx.note(62, 0);
  ctx.note(67, 90);
  assert.ok(Math.abs(last(out, 'fq2') - mtof(67)) < 1e-9);
  ctx.note(69, 90);                       // all held: steal the oldest (voice 3, note 64)
  assert.ok(Math.abs(last(out, 'fq3') - mtof(69)) < 1e-9);
});

test('control: the sustain pedal holds gates until it lifts; CC 123 drops everything', () => {
  const { ctx, out } = load('pneuma.control.js');
  ctx.init(); out.length = 0;
  ctx.note(50, 100); ctx.pedalcc(127); ctx.note(50, 0);
  assert.strictEqual(last(out, 'k1'), 1); assert.strictEqual(last(out, 'kany'), 1);
  ctx.pedalcc(0); assert.strictEqual(last(out, 'k1'), 0); assert.strictEqual(last(out, 'kany'), 0);
  ctx.note(50, 100); ctx.note(52, 100); ctx.allnotesoff();
  assert.strictEqual(last(out, 'k1'), 0); assert.strictEqual(last(out, 'k2'), 0); assert.strictEqual(last(out, 'kany'), 0);
});

test('control: Breathe bumps the breath counter and unlights 120 ms later', () => {
  const tasks = [];
  const { ctx, out, writes } = load('pneuma.control.js', { Task: function (fn) { this.fn = fn; this.schedule = (ms) => { this.ms = ms; tasks.push(this); }; this.cancel = () => { const i = tasks.indexOf(this); if (i >= 0) tasks.splice(i, 1); }; } });
  ctx.init(); out.length = 0;
  ctx.action('breathe'); ctx.action('breathe');
  assert.deepStrictEqual(gen(out, 'btrig'), [1, 2]);
  assert.strictEqual(tasks.length, 1); assert.strictEqual(tasks[0].ms, 120);
  tasks.shift().fn.call(ctx);
  assert.ok(writes.some(w => w[0] === 'breathe' && w[1] === 'set' && w[2] === 0));
});

test('displays paint from a real view buffer: Auto, Keys idle, resonators sounding', () => {
  const ops = { n: 0 }, mg = new Proxy({}, { get: (t, k) => k === 'text_measure' ? () => [20, 9] : () => { ops.n++; } });
  for (const p of [{}, { bmode: 1 }, { ramt: 1, k2: 1, fq2: 220 }]) {
    const view = run(p, 1.5).view;
    if (!p.bmode) assert.ok(view.a[1] >= 1 && view.a[4] > 0, 'breath stage and air level written');
    if (p.k2) assert.ok(view.a[9] > 0.5 && Math.abs(view.a[13] - 220) < 1e-6 && view.a[21] === 1);
    const Buffer = function () { this.peek = (c, s, n) => Array.prototype.slice.call(view.a, s, s + n); };
    for (const f of ['pneuma.flow.js', 'pneuma.shape.js', 'pneuma.panel.js']) {
      const face = load(f, { mgraphics: mg, Buffer }).ctx;
      if (face.viewbuffer) face.viewbuffer('v');
      if (face.value) { face.value('ramt', (p.ramt || 0) * 100); face.value('binh', 40); face.value('bmode', p.bmode || 0); }
      if (face.voice) face.voice(1, 57);
      for (let i = 0; i < 200; i++) { if (face.tick) face.tick(); if (i % 20 === 0) face.paint(); }
    }
  }
  assert.ok(ops.n > 2000);
});

test('built patch: wiring, face layering, nothing overlaps on the face, banks, frozen deps, gen names', () => {
  const p = patch();
  const boxes = p.boxes.map(b => b.box), byId = Object.fromEntries(boxes.map(b => [b.id, b]));
  const wired = (a, b) => p.lines.some(l => l.patchline.source[0] === a && l.patchline.destination[0] === b);
  assert.strictEqual(byId.panel.ignoreclick, 1); assert.strictEqual(byId.panel.background, 1);
  assert.strictEqual(byId.flow.ignoreclick, 1); assert.strictEqual(byId.shape.ignoreclick, 1);
  assert.strictEqual(boxes[boxes.length - 1].id, 'panel');
  const params = boxes.filter(b => b.parameter_enable === 1);
  const longs = params.map(b => b.saved_attribute_attributes.valueof.parameter_longname);
  assert.strictEqual(new Set(longs).size, longs.length, 'unique long names');
  for (const b of params) assert.ok(wired(b.id, 'p-' + b.id) && wired('p-' + b.id, 'control'), b.id);
  for (const b of params) for (const k of ['color', 'bgcolor', 'textcolor', 'activebgcolor']) assert.ok(!(k in b), `${b.id} sets ${k}`);
  assert.ok(wired('breathe', 'msg-breathe') && byId['msg-breathe'].text === 'action breathe' && byId.breathe.mode === 1);
  for (const k of ['flow', 'shape']) assert.ok(wired('tick', k) && wired('bind-' + k, k) && wired('control', k));
  const face = boxes.filter(b => b.presentation && b.id !== 'panel');
  for (const b of face) {
    const r = b.presentation_rect;
    assert.ok(r[0] >= 0 && r[1] >= 0 && r[0] + r[2] <= p.devicewidth && r[1] + r[3] <= 169, `${b.id} off the face`);
    for (const c of face.filter(o => o !== b).map(o => o.presentation_rect)) {
      const hit = r[0] < c[0] + c[2] && c[0] < r[0] + r[2] && r[1] < c[1] + c[3] && c[1] < r[1] + r[3];
      assert.ok(!hit, `${b.id} overlaps ${c}`);
    }
  }
  for (const bank of Object.values(p.parameters.parameterbanks)) for (const k of bank.parameters) if (k !== '-') assert.ok(p.parameters[k], `bank ${bank.name}: ${k}`);
  const banked = Object.values(p.parameters.parameterbanks).flatMap(b => b.parameters);
  for (const b of params) assert.ok(banked.includes(b.id), `${b.id} in no bank`);
  const amxd = fs.readFileSync(path.join(DEV, 'Pneuma.amxd'));
  assert.strictEqual(amxd.slice(0, 4).toString(), 'ampf'); assert.strictEqual(amxd.slice(8, 12).toString(), 'iiii');
  for (const d of ['pneuma.control.js', 'pneuma.panel.js', 'pneuma.flow.js', 'pneuma.shape.js', 'pneuma.theme.js']) assert.ok(amxd.includes(Buffer.from(d)), d);
  const code = byId.dsp.patcher.boxes.find(b => b.box.id === 'code').box.code;
  assert.strictEqual(code, fs.readFileSync(path.join(DEV, 'pneuma.genexpr'), 'utf8'));
  for (const n of ['rate', 'phase', 'delta', 'change', 'gate', 'gt', 'lt', 'step', 'scale', 'mix', 't60', 'noise', 'sah', 'elapsed', 'tone', 'train'])
    assert.ok(!ranges[n], `Param named ${n}`);
});
