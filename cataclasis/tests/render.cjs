// One offline performance, no external samples. Start on an empty track, then
// excavate a synthetic struck string, finally unload an entire fault at once.
const {run,stats,writeWav}=require('./harness.cjs');
const path=require('node:path');
const sr=48000;
function input(i,channel) {
    const t=i/sr-4;
    if(t<0 || t>=7.5) return 0;
    const q=t%0.625, f=[82.41,123.47,77.78,110,82.41,61.735][Math.floor(t/.625)%6];
    let s=0;
    for(let k=1;k<=9;k++) s+=Math.sin(2*Math.PI*q*f*k*(1+.00042*k*k+.001*channel))
        * Math.exp(-q*(4+k*1.7))/Math.sqrt(k);
    return .22*s;
}
const events=[
    [.07,{c_touch:75}], [.36,{c_touch:163}], [.78,{c_touch:251}],
    [1.3,{c_creep:27,c_spread:95,c_shear:-55}],
    [2.45,{c_rupture:1,c_step:42,c_warp:80,c_grit:60}],
    [3.8,{c_creep:0,c_ring:0,c_sens:65,c_wet:22,c_memory:880,c_gate:720,c_trim:-6}],
    [5.26,{c_wet:100,c_shards:100,c_scatter:0,c_step:28,c_shear:90}],
    [7.1,{c_wet:90,c_grit:72,c_root:38,c_ring:48,c_warp:90,c_drive:10,c_decay:260,c_step:9,c_shear:-75}],
    [9.2,{c_hold:1,c_creep:46,c_shards:100,c_gate:380,c_wet:100}],
    [10.7,{c_hold:0,c_sens:28,c_creep:23,c_grit:95,c_decay:2200,c_spread:100,c_step:28,c_trim:-10}],
    [11.65,{c_step:7,c_shear:0,c_scatter:85,c_drive:18,c_creep:85,c_root:30}],
    [13.3,{c_hold:1,c_creep:0,c_drive:4,c_drain:1}]
];
const r=run({c_sens:0,c_creep:0,c_spread:25,c_root:65.41,c_warp:18,c_decay:1650,c_ring:85,c_wet:100},16,{sr,input,events});
const s=stats(r.out,0,Infinity,sr);
if (s.nan || s.peak>.91 || s.rmsDb < -45) throw Error(JSON.stringify(s));
writeWav(path.resolve(__dirname,'../device/Cataclasis-preview.wav'),r.out,sr);
console.log(s, r.view.a[144], 'fractures');
