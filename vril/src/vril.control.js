// MIDI note stack and native parameter dispatch. All sound runs in gen~.
autowatch = 0;
inlets = 1;
outlets = 1;
var held = [], sustain = false, bendValue = 0;
// Gen-side Params are prefixed so none shadows a gen~ operator (mix, rate, gate).
function emit(k,v) { outlet(0,'v_'+k,v); }
function init() {
    for (var i=0;i<SCHEMA.length;i++) {
        var p=SCHEMA[i], o=this.patcher.getnamed(p.key);
        if(o) emit(p.key, Number(o.getvalueof()));
    }
    held=[]; sustain=false; emit('gate',0); emit('velocity',0);
}
function anything() {
    var a=arrayfromargs(arguments);
    if(a.length) emit(messagename,Number(a[0]));
}
function current() {
    if(!held.length) { emit('gate',0); return; }
    var n=held[held.length-1];
    emit('note',n.pitch); emit('velocity',n.velocity/127); emit('gate',1);
}
function note(p,v) {
    p=Math.round(p); v=Math.round(v);
    for(var i=held.length-1;i>=0;i--) if(held[i].pitch===p) held.splice(i,1);
    if(v>0) held.push({pitch:p,velocity:v,down:true});
    // Deferred releases remain sounding while the pedal is held.
    current();
}
function midi(p,v) {
    if(v>0) { note(p,v); return; }
    if(sustain) {
        for(var i=0;i<held.length;i++) if(held[i].pitch===p) held[i].down=false;
    } else note(p,0);
}
function cc(value,controller) {
    if(controller===64) {
        sustain=value>=64;
        if(!sustain) {
            held=held.filter(function(n){return n.down;}); current();
        }
    }
    if(controller===120 || controller===123) panic();
}
function bend(v) { bendValue=v*2; emit('bend',bendValue); }
function panic() { held=[]; sustain=false; emit('gate',0); emit('velocity',0); this.patcher.getnamed('playmode').message(0); outlet(0,'reset'); }
// Random draws Seed and Scan; with "Rnd B/T" on it also draws Basis (whole semitones,
// +-2 octaves, so MIDI stays in tune) and Time (log-uniform 20-8000 ms).
function randomize() {
    var pt=this.patcher;
    pt.getnamed('seed').message(Math.random()*100);
    pt.getnamed('scan').message(Math.random()*100);
    var scope=pt.getnamed('randscope');
    if(scope && Number(scope.getvalueof())>0) {
        pt.getnamed('basis').message(Math.round(Math.random()*48-24));
        pt.getnamed('time').message(20*Math.pow(400,Math.random()));
    }
}

// live.routing reports current indices and available labels independently.
function routingmenu(key,args) {
    var a=arrayfromargs(args); if(!a.length || a[0]==='<none>')a=['None'];
    var o=this.patcher.getnamed(key);
    o.message.apply(o,['_parameter_range'].concat(a));
}
function type_names(){routingmenu('input_type',arguments);}
function channel_names(){routingmenu('input_channel',arguments);}
function type_index(v){this.patcher.getnamed('input_type').message('set',v);}
function channel_index(v){this.patcher.getnamed('input_channel').message('set',v);}
function input_type(v){this.patcher.getnamed('routing').message('type',v);}
function input_channel(v){this.patcher.getnamed('routing').message('channel',v);}
