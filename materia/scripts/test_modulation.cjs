// Live modulators (LFO, Shaper, envelope followers) move parameters at UI rate. Each step must stay
// cheap: no notifyclients() (which makes pattr re-serialize the whole state blob), no UI-object writes.
// Needs a build first (reads scripts/build/materia.control.js).
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const BUILD=path.join(__dirname,'build');
let notifies=0;const writes=[],emits=[];
const ctx={outlet:(...a)=>emits.push(a),post(){},error(){},notifyclients(){notifies++;},messagename:'',
 arrayfromargs:a=>Array.prototype.slice.call(a),Task:function(){this.cancel=this.repeat=this.schedule=function(){};},
 Buffer:function(){this.poke=function(){};this.peek=function(c,i,n){var a=[];for(var j=0;j<(n||1);j++)a.push(0);return (n||1)>1?a:0;};},
 LiveAPI:function(){},File:function(){}};
ctx.patcher={getnamed:key=>({getvalueof:()=>0,message:(...a)=>writes.push([key,...a])})};
vm.createContext(ctx);vm.runInContext(fs.readFileSync(path.join(BUILD,'materia.control.js'),'utf8'),ctx);
ctx.bind('s','e','t','m','me');
const schema=JSON.parse(fs.readFileSync(path.join(BUILD,'schema.json'),'utf8'));
const cont=schema.filter(p=>!p.enum).slice(0,6).map(p=>p.key);
assert.ok(cont.length>0,'found continuous parameters');
notifies=0;writes.length=0;
for(const k of cont)for(let i=0;i<500;i++){ctx.messagename=k;ctx.anything(i%7);}
assert.equal(notifies,0,`notifyclients called ${notifies} times during modulation`);
assert.equal(writes.length,0,`${writes.length} UI-object writes during modulation`);
for(let i=0;i<300;i++)ctx.drawpoint(0,i%256,i%255);
assert.equal(notifies,0,'table drags rely on the save timer');
ctx.markDirty();assert.equal(notifies,1,'drag pushes once when the save timer fires');
ctx.markDirty();assert.equal(notifies,1,'save timer is idle when nothing changed (no undo spam)');
ctx.store(1);assert.equal(notifies,2,'discrete actions still notify immediately');
ctx.recall(1);ctx.clearconfirmed('all');assert.equal(notifies,2,'recall/clear do not push (no undo steps)');
console.log(`PASS: ${cont.length*500} modulation steps (${cont.join(', ')}) and 300 table-drag points: 0 notifyclients, 0 UI writes; one push per drag, idle timer silent, Store notifies, recall doesn't.`);
