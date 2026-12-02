// The frozen device: container layout, embedded files, patch sanity (parameters, wiring, geometry).
// Run scripts/build.py first. Doesn't replace loading it in Live.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const DEV = path.join(__dirname, '..', 'device');

function parse(buf) {
    assert.strictEqual(buf.toString('ascii', 0, 4), 'ampf');
    const code = buf.toString('ascii', 8, 12);
    assert.strictEqual(buf.toString('ascii', 12, 16), 'meta');
    assert.strictEqual(buf.toString('ascii', 24, 28), 'ptch');
    const plen = buf.readUInt32LE(28), p = buf.subarray(32, 32 + plen);
    assert.strictEqual(p.toString('ascii', 0, 4), 'mx@c');
    const dataEnd = p.readUInt32BE(12);
    let o = dataEnd;
    assert.strictEqual(p.toString('ascii', o, o + 4), 'dlst');
    const dl = p.readUInt32BE(o + 4), entries = [];
    o += 8;
    while (o < dataEnd + dl) {
        assert.strictEqual(p.toString('ascii', o, o + 4), 'dire');
        const len = p.readUInt32BE(o + 4), end = o + len, e = {};
        let q = o + 8;
        while (q < end) {
            const tag = p.toString('ascii', q, q + 4), l = p.readUInt32BE(q + 4), d = p.subarray(q + 8, q + l);
            if (tag === 'type') e.type = d.toString('ascii');
            if (tag === 'fnam') e.name = d.toString('ascii').replace(/\0+$/, '');
            if (tag === 'sz32') e.size = d.readUInt32BE(0);
            if (tag === 'of32') e.off = d.readUInt32BE(0);
            if (tag === 'flag') e.flag = d.readUInt32BE(0);
            q += l;
        }
        e.data = p.subarray(e.off, e.off + e.size);
        entries.push(e);
        o = end;
    }
    return { code, entries };
}

const amxd = parse(fs.readFileSync(path.join(DEV, 'Amalgama.amxd')));
const main = JSON.parse(amxd.entries[0].data.toString('utf8').replace(/\0$/, '')).patcher;
const boxes = Object.fromEntries(main.boxes.map(b => [b.box.id, b.box]));

test('container: audio effect, main patch first (flag 17), every dependency embedded byte-identical', () => {
    assert.strictEqual(amxd.code, 'iiii');
    assert.strictEqual(amxd.entries[0].name, 'Amalgama.amxd');
    assert.strictEqual(amxd.entries[0].flag, 17);
    const deps = main.dependency_cache.map(d => d.name).sort();
    assert.deepStrictEqual(amxd.entries.slice(1).map(e => e.name).sort(), deps);
    for (const e of amxd.entries.slice(1)) {
        assert.strictEqual(e.flag, 0);
        assert.ok(e.data.equals(fs.readFileSync(path.join(DEV, e.name))), e.name);
    }
    // every js / jsui file referenced in the patch (and the window) is embedded
    const files = new Set();
    const walk = (pt) => pt.boxes.forEach(b => { if (b.box.filename) files.add(b.box.filename); if (/^js /.test(b.box.text || '')) files.add(b.box.text.split(' ')[1]); if (b.box.patcher && b.box.patcher.boxes && b.box.text !== 'gen~') walk(b.box.patcher); });
    walk(main);
    for (const f of files) assert.ok(deps.includes(f), 'missing dependency ' + f);
});

test('gen~: codebox is the source GenExpr; 10 inlets, 6 outlets; wired to plugin~, sfplay~ x2, plugout~', () => {
    const g = boxes.dsp;
    const code = g.patcher.boxes.find(b => b.box.maxclass === 'codebox').box.code;
    assert.strictEqual(code, fs.readFileSync(path.join(__dirname, '..', 'src', 'amalgama.genexpr'), 'utf8'));
    assert.strictEqual(g.numinlets, 10); assert.strictEqual(g.numoutlets, 6);
    const into = (dst, inlet) => main.lines.filter(l => l.patchline.destination[0] === dst && l.patchline.destination[1] === inlet).map(l => l.patchline.source.join(':'));
    assert.deepStrictEqual(into('dsp', 0).filter(s => s.startsWith('input')), ['input:0']);
    assert.deepStrictEqual(into('dsp', 4), ['sfA:2']);
    assert.deepStrictEqual(into('dsp', 9), ['sfB:3']);
    assert.deepStrictEqual(into('output-audio', 1), ['dsp:1']);
    for (let i = 1; i <= 4; i++) assert.deepStrictEqual(into('remote' + i, 0), ['dsp:' + (i + 1)]);
});

test('instrument: live input is plugin~ 3 4, routed by amalgama-routing.js through the Source umenu', () => {
    assert.strictEqual(boxes.input.text, 'plugin~ 3 4');
    assert.strictEqual(boxes.routing.text, 'js amalgama-routing.js');
    assert.strictEqual(boxes.liveSource.maxclass, 'umenu');
    const from = (src) => main.lines.filter(l => l.patchline.source[0] === src).map(l => l.patchline.destination[0]);
    assert.ok(from('routing').includes('liveSource'));
    assert.ok(from('init').includes('routing'));
});

test('parameters: unique long names; every schema key is a parameter widget; banks reference real parameters', () => {
    const params = main.boxes.map(b => b.box).filter(b => b.parameter_enable);
    const longs = params.map(b => b.saved_attribute_attributes.valueof.parameter_longname);
    assert.strictEqual(new Set(longs).size, longs.length, 'duplicate long names');
    const schema = JSON.parse(fs.readFileSync(path.join(DEV, 'schema.json'), 'utf8'));
    for (const s of schema) assert.ok(boxes[s.k] && boxes[s.k].parameter_enable, s.k);
    for (const bank of Object.values(main.parameters.parameterbanks)) for (const k of bank.parameters) if (k !== '-') assert.ok(main.parameters[k], k);
    // stored-only (not automatable): system switches, file paths, curves, maps
    for (const k of ['xover', 'stream', 'mono']) assert.strictEqual(boxes[k].saved_attribute_attributes.valueof.parameter_invisible, 1, k);
    for (const k of ['pathA', 'pathB', 'curvestore', 'maps']) assert.strictEqual(boxes[k].saved_attribute_attributes.valueof.parameter_type, 3, k);
    assert.ok(params.length >= 40);
});

test('face: device height 169; widgets inside the device; interactive widgets never overlap', () => {
    assert.strictEqual(main.openrect[3], 169);
    const W = main.devicewidth;
    const ui = main.boxes.map(b => b.box).filter(b => b.presentation);
    for (const b of ui) {
        const r = b.presentation_rect;
        assert.ok(r[0] >= 0 && r[1] >= 0 && r[0] + r[2] <= W && r[1] + r[3] <= 169, b.id + ' ' + r);
    }
    // pages: play / engine widgets share space; persistent ones (on both) must clear everything
    const layout = JSON.parse(fs.readFileSync(path.join(DEV, 'layout.json'), 'utf8'));
    const pageOf = (id) => layout.pages.play.includes(id) ? 'play' : layout.pages.engine.includes(id) ? 'engine' : null;
    for (const id of layout.pages.engine) assert.strictEqual(boxes[id].hidden, 1, id + ' starts hidden');
    for (const id of layout.pages.play) assert.ok(!boxes[id].hidden, id + ' starts visible');
    const hit = ui.filter(b => !(b.maxclass === 'jsui' && b.ignoreclick) && b.maxclass !== 'live.drop');
    for (let i = 0; i < hit.length; i++) for (let j = i + 1; j < hit.length; j++) {
        const pa = pageOf(hit[i].id), pc = pageOf(hit[j].id);
        if (pa && pc && pa !== pc) continue;
        const a = hit[i].presentation_rect, c = hit[j].presentation_rect;
        const overlap = a[0] < c[0] + c[2] && c[0] < a[0] + a[2] && a[1] < c[1] + c[3] && c[1] < a[1] + a[3];
        assert.ok(!overlap, hit[i].id + ' overlaps ' + hit[j].id);
    }
    // the full-face panel must not eat clicks
    assert.strictEqual(boxes.panel.ignoreclick, 1);
    assert.strictEqual(main.boxes[main.boxes.length - 1].box.id, 'panel', 'panel drawn behind everything');
});

test('wiring: no dangling patch cords, ports in range (main patch and the Expand window)', () => {
    const check = (pt) => {
        const ids = Object.fromEntries(pt.boxes.map(b => [b.box.id, b.box]));
        for (const l of pt.lines) {
            const [s, o] = l.patchline.source, [d, i] = l.patchline.destination;
            assert.ok(ids[s] && ids[d], 'dangling ' + s + ' -> ' + d);
            if (ids[s].numoutlets !== undefined) assert.ok(o < ids[s].numoutlets, s + ':' + o);
            if (ids[d].numinlets !== undefined) assert.ok(i < ids[d].numinlets, d + ':' + i);
        }
    };
    check(main);
    check(boxes.window.patcher);
});
