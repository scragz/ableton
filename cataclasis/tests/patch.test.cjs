const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const cp = require('node:child_process');
const {translate} = require('./harness.cjs');
const load = name => fs.readFileSync(path.join(__dirname, '..', 'device', name));
const patch = JSON.parse(load('Cataclasis.maxpat')).patcher;
const code = load('cataclasis.genexpr').toString();
const boxes = patch.boxes.map(b => b.box);
const get = id => boxes.find(b => b.id === id);
const wired = (a,b,o=0,i=0) => patch.lines.some(({patchline:l}) =>
    l.source[0]===a && l.source[1]===o && l.destination[0]===b && l.destination[1]===i);

test('frozen effect contains the exact patch, script dependencies and GenExpr', () => {
    const file = load('Cataclasis.amxd');
    assert.equal(file.toString('ascii',0,4),'ampf');
    assert.equal(file.toString('ascii',8,12),'aaaa');
    assert.equal(file.readUInt32LE(28),file.length-32);
    const coll = file.subarray(32);
    assert.equal(coll.toString('ascii',0,4),'mx@c');
    function* chunks(start, end) {
        while (start < end) {
            const size = coll.readUInt32BE(start+4);
            assert.ok(size>=8 && start+size<=end);
            yield [coll.toString('ascii',start,start+4),start+8,start+size];
            start += size;
        }
    }
    const [[dir,start,end]] = [...chunks(coll.readUInt32BE(12),coll.length)];
    assert.equal(dir,'dlst');
    const expected = new Set(['Cataclasis.amxd', ...patch.dependency_cache.map(d=>d.name)]);
    for (const [tag,from,to] of chunks(start,end)) {
        assert.equal(tag,'dire');
        const d = Object.fromEntries([...chunks(from,to)].map(([k,a,b])=>[k,coll.subarray(a,b)]));
        const name=d.fnam.toString().split('\0')[0], offset=d.of32.readUInt32BE();
        assert.ok(expected.delete(name));
        const main = name === 'Cataclasis.amxd';
        assert.ok(main || name.startsWith('cataclasis-'));
        assert.equal(d.flag.readUInt32BE(),main?17:0);
        assert.equal(d.type.toString(),main?'JSON':'TEXT');
        const src = main ? Buffer.concat([load('Cataclasis.maxpat'),Buffer.alloc(1)]) : load(name);
        assert.deepEqual(coll.subarray(offset,offset+d.sz32.readUInt32BE()),src);
    }
    assert.equal(expected.size,0);
    assert.equal(get('dsp').patcher.boxes[0].box.code, code);
});

test('native widgets match Gen ranges, banks and stereo patch connections', () => {
    const {params} = translate(code);
    const banked = new Set(Object.values(patch.parameters.parameterbanks).flatMap(b=>b.parameters));
    assert.equal(banked.size,22);
    for(const k of banked) {
        const widget=get(k), v=widget.saved_attribute_attributes.valueof;
        assert.equal(widget.parameter_enable,1);
        assert.deepEqual(params['c_'+k],{def:v.parameter_initial[0],lo:v.parameter_mmin,hi:v.parameter_mmax});
        assert.equal(get('p-'+k).text,'prepend c_'+k);
        assert.ok(wired(k,'p-'+k) && wired('p-'+k,'dsp'));
    }
    assert.equal(new Set(boxes.map(b=>b.id)).size, boxes.length);
    for(const {patchline:{source:[a,o],destination:[b,i]}} of patch.lines) {
        assert.ok(get(a).numoutlets>o && get(b).numinlets>i);
    }
    for(const c of [0,1]) assert.ok(wired('input','dsp',c,c) && wired('dsp','output',c,c));
    assert.ok(wired('fault','dsp') && wired('tick','fault') && wired('tick','meters'));
});

test('stock controls on a 169 px face with no occluded hit areas', () => {
    assert.equal(patch.openrect[3],169);
    assert.ok(!patch.bgcolor && get('panel').background && get('panel').ignoreclick);
    const face = boxes.filter(b=>b.presentation && b.id!=='panel');
    for(const b of face) {
        const [x,y,w,h] = b.presentation_rect;
        assert.ok(x>=0 && y>=0 && x+w<=patch.devicewidth && y+h<=169);
        assert.ok(!Object.keys(b).some(k=>k.endsWith('color')));
        for(const other of face) if(b!==other) {
            const [u,v,r,s] = other.presentation_rect;
            assert.ok(x+w<=u || u+r<=x || y+h<=v || v+s<=y, b.id+' / '+other.id);
        }
    }
});

test('legacy jsui draws both views, addresses all tiles and retriggers the same tile', () => {
    const data = new Float32Array(149).fill(.8), messages=[];
    for(const k of ['panel','fault','meters']) {
        const b = get(k);
        const ctx = vm.createContext({
            jsarguments:[b.filename,...(b.jsarguments||[])],
            Task:function(){this.cancel=this.schedule=()=>{};},
            Buffer:function(){this.peek=()=>data;},
            mgraphics:new Proxy({}, {get:(_,name)=>name==='text_measure'?()=>[15,9]:()=>{}}),
            include:file=>vm.runInContext(load(file).toString(), ctx),
            outlet:(...args)=>messages.push(args)
        });
        vm.runInContext('Array.from=Array.prototype.fill=Array.prototype.includes=Object.assign=Map=Set=undefined;',ctx);
        ctx.include(b.filename);
        if (k!=='panel') { ctx.viewbuffer('x'); ctx.tick(); }
        ctx.paint();
        if (k==='fault') {
            for(let i=0;i<72;i++) {
                const x=10+18*(i%12), y=9+15*(5-Math.floor(i/12));
                ctx.onclick(x,y); ctx.ondrag(x,y,1); ctx.ondrag(x,y,0);
                assert.equal(messages[i][2]%72,i);
            }
            assert.equal(messages.length,72);
            ctx.onclick(214,9);
            assert.notEqual(messages[71][2],messages[72][2]);
            ctx.rupture(); ctx.drain();
            assert.deepEqual(messages.slice(-2).map(m=>m[1]),['c_rupture','c_drain']);
        }
    }
});

const rnbo = process.env.RNBO_MODULES || '/Applications/Ableton Live 12 Suite.app/Contents/App-Resources/Max/Max.app/Contents/Resources/C74/packages/RNBO/server/node_modules';
test('Live GenExpr grammar, scope, loop braces and actual operator names', {skip:!fs.existsSync(rnbo)}, () => {
    const result = cp.execFileSync(process.execPath,[path.resolve(__dirname,'../../amalgama/tests/genexpr_check.cjs'),
        path.resolve(__dirname,'../device/cataclasis.genexpr')], {encoding:'utf8'});
    for(const mark of ['parse: OK','scope: OK','brace-less for loops: none']) assert.ok(result.includes(mark),result);
    const ops = require(path.join(rnbo,'@rnbo/genexpr_js/operators.json'));
    const names = new Set(ops.flatMap(o=>[o.op,...Object.values(o.aliases||{})]));
    const src = code.replace(/\/\/.*$/gm,'');
    for(const m of src.matchAll(/\b(?:Param|History|Buffer|Data)\s+(\w+)|(?:^|[;{}(])\s*(\w+)\s*[-+*/]?=(?!=)/gm)) {
        const name=m[1]||m[2];
        assert.ok(!names.has(name),'reserved name: '+name);
    }
});
