// Coagula control under Live modulation: a modulator moves a parameter every few ms, and each step
// must stay cheap. Runs src/coagula-control.js in a vm with a virtual clock (Task delays elapse).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load() {
    let now = 0;
    const tasks = [], ui = [], out = [];
    function Task(fn, self) { this.fn = fn; this.self = self; this.due = null; tasks.push(this); }
    Task.prototype.schedule = function (ms) { this.due = now + (ms || 0); };
    Task.prototype.cancel = function () { this.due = null; };
    const ctx = {
        Task, outlet: (...a) => out.push(a), post() {}, error() {},
        arrayfromargs: a => Array.prototype.slice.call(a), messagename: '',
        File: function () {}, Buffer: function () {}, Dict: function () {},
    };
    ctx.patcher = { getnamed: name => ({ message: (...a) => ui.push([name, ...a]) }) };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/coagula-control.js'), 'utf8'), ctx);
    vm.runInContext('inited = true; nodeUp = true;', ctx);
    const advance = ms => {
        const end = now + ms;
        for (;;) {
            const t = tasks.filter(x => x.due !== null && x.due <= end).sort((a, b) => a.due - b.due)[0];
            if (!t) break;
            now = t.due; t.due = null; t.fn.call(t.self);
        }
        now = end;
    };
    const send = (k, val) => { ctx.messagename = k; ctx.anything(val); };
    return { ctx, ui, out, advance, send };
}

test('a modulator on Morph is throttled, skips the dimming pass, and lands on the final value', () => {
    const c = load();
    c.send('link', 1); c.advance(100);
    c.ui.length = 0; c.out.length = 0;
    let last = 0;
    for (let i = 0; i < 400; i++) { last = 50 + 45 * Math.sin(i / 11); c.send('morph', last); c.advance(5); }
    c.advance(100);
    const sets = c.ui.filter(m => m[1] === 'set').length;
    const dims = c.ui.filter(m => m[1] === 'active' || m[1] === 'ignoreclick').length;
    const toNode = c.out.filter(m => m[0] === 1).length;
    assert.equal(dims, 0, `${dims} enable/dim writes while Morph moved (Link did not change)`);
    assert.ok(sets <= 5 * 55, `${sets} dial writes for 400 Morph steps (was 2000)`);
    assert.ok(toNode <= 5 * 55, `${toNode} engine messages for 400 Morph steps (was 2000)`);
    const want = vm.runInContext(`morphed(${last / 100})`, c.ctx);
    for (const k of ['jitter', 'xfade', 'continuity', 'maxlen', 'k']) assert.equal(c.ctx.v[k], want[k], `${k} ends on the last Morph value`);
});

test('a single Morph move applies immediately', () => {
    const c = load();
    c.send('link', 1); c.advance(100);
    c.send('morph', 80);
    assert.equal(c.ctx.v.xfade, vm.runInContext('morphed(0.8)', c.ctx).xfade);
});

test('Link still re-dims and rewrites the bundle', () => {
    const c = load();
    c.send('link', 0); c.advance(100); c.ui.length = 0;
    c.send('link', 1);
    assert.ok(c.ui.some(m => m[1] === 'active'), 'dimming ran');
    assert.equal(c.ui.filter(m => m[1] === 'set').length, 5, 'all five bundle dials rewritten');
});
