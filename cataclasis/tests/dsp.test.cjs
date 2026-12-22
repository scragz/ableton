const {test} = require('node:test');
const assert = require('node:assert/strict');
const {run, stats} = require('./harness.cjs');
const quiet = {c_creep:0, c_sens:0, c_wet:100, c_step:10, c_scatter:0};
const hits = r => r.view.a[144];

test('Creep starts on a silent track, zero stops autonomous loading', () => {
    const silent = run({c_creep:0}, 0.4);
    assert.equal(stats(silent.out).peak, 0);
    const free = run({}, 1.1);
    assert.ok(hits(free) > 5);
    assert.ok(stats(free.out).sideDb > -65);
});

test('Hold stores pressure, release breaks it, Drain discharges without firing', () => {
    const p = {...quiet, c_hold:1, c_rupture:1};
    const a = run(p, .25, {events:[[.12, {c_hold:0}]]});
    assert.equal(stats(a.out, 0, .12).peak, 0);
    assert.ok(hits(a) >= 36 && stats(a.out, .13).peak > .01);
    const b = run(p, .25, {events:[[.05,{c_drain:1}], [.12,{c_hold:0}]]});
    assert.equal(hits(b), 0);
    assert.equal(stats(b.out).peak, 0);
    assert.ok(b.view.a.slice(0, 72).every(v => v === 0));
});

test('the same impulse fans out over generations only when stress crosses edges', () => {
    const p = {...quiet, c_rupture:1};
    const solo = run({...p, c_spread:0}, .32);
    const cascade = run({...p, c_spread:100}, .32, {probes:['countHits'],every:50});
    assert.equal(hits(solo), 36);
    assert.equal(cascade.probes[0].countHits, hits(solo));
    assert.ok(hits(cascade) > 2 * hits(solo));
    assert.equal(cascade.probes.at(-10).countHits, hits(cascade));
});

test('a single tap spreads in the chosen direction with no wrap at the edges', () => {
    const p = {...quiet, c_drain:1, c_spread:100};
    for (const shear of [-100, 100]) {
        const r = run({...p,c_shear:shear}, .06, {events:[[.005,{c_touch:72}]]});
        assert.equal(hits(r), 1);
        const dest = shear === 100 ? 1 : 12;
        assert.ok(Math.abs(r.view.a[dest] - 1.15 * .4975) < .0001);
        assert.equal(r.view.a.slice(0,72).filter(x => x > 0).length, 1);
    }
});

test('a right-only transient returns from the old column in its own band', () => {
    const p = {...quiet,c_ring:0,c_memory:200,c_spread:0,c_attack:.2,c_gate:350};
    const sr = 48000;
    const input = (n,ch) => ch && n < sr*.04 ? .6*Math.sin(2*Math.PI*n*90/sr) : 0;
    function strike(id) { return run(p, .35, {sr,input,events:[[.199,{c_touch:72+id}]]}); }
    const old = strike(11), now = strike(0);
    assert.equal(stats(old.out,0,.19,sr).peak, 0);
    assert.ok(stats(old.out,.2,.24,sr).peak > .05);
    assert.ok(stats(now.out,.2,.24,sr).peak < .001);
    assert.ok(old.out.every((v,i)=>i%2 || v===0));
});

test('right-only audio drives fractures with Creep off and Ring isolated', () => {
    const r = run({...quiet,c_sens:85,c_shards:0},.3,{input:(i,ch)=>ch*.27*Math.sin(.3*i)});
    assert.ok(hits(r) > 10 && stats(r.out).peak > .03);
});

test('chromatic row changes double pitch, out-of-band modes mute', () => {
    const p = {...quiet,c_root:110,c_warp:0,c_grit:0,c_decay:1800,c_spread:0};
    for(const [tile, expected] of [[0,110],[12,220],[24,440]]) {
        const r = run({...p,c_touch:72+tile}, .25, {sr:48000});
        let up=0;
        for(let i=2;i<r.out.length;i+=2) if(r.out[i]>0 && r.out[i-2]<=0) up++;
        assert.ok(Math.abs(up*4-expected)<=4);
    }
    const muted = run({...p,c_root:440,c_touch:143},.05, {sr:44100});
    assert.equal(stats(muted.out).peak, 0);
});

test('dry path has no delay, wet Width 0 collapses the stereo image', () => {
    const input = (i,ch)=> (ch?-1:1)*.125*(i%10===0);
    const dry = run({c_wet:0,c_trim:0},.02,{input});
    assert.ok(dry.out.every((x,i)=>x===input(i>>1,i%2)));
    const mono = run({...quiet,c_width:0,c_rupture:1}, .2);
    assert.ok(mono.out.every((x,i)=>x===mono.out[i^1]));
});

for (const sr of [44100,48000,96000,192000]) test('stress, poles and output bounded at '+sr, () => {
    const r = run({c_step:3,c_creep:100,c_scatter:100,c_spread:100,c_shock:100,c_sens:100,
        c_ring:100,c_drive:30,c_width:150,c_shards:100,c_trim:6,c_gate:1600,c_decay:8000,
        c_memory:1000,c_wet:100,c_grit:100,c_root:440,c_warp:100}, .27,
        {sr,input:(i,ch)=> i%517===0 ? (ch?NaN:Infinity) : 5*Math.sin(.07*i+ch),
         events:[[.1,{c_memory:0,c_shear:100,c_root:24}],[.19,{c_shear:-100,c_wet:0}]]});
    const s=stats(r.out,0,Infinity,sr);
    assert.ok(!s.nan && s.peak <= .900001 && s.peak > .4);
    assert.ok(r.rock.every((x,i)=>Number.isFinite(x) && (i%5===2 || (x>=0 && x<=1.35))));
    assert.ok(r.body.every((x,i)=>Number.isFinite(x) && (![5,6].includes(i%10) || Math.abs(x)<=2)));
});
