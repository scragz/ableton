// Amalgama routing: Amalgama is an Instrument, so its live input is the extra stereo input plugin~ 3-4,
// whose source is chosen through the Live API's DeviceIO ('this_device audio_inputs 1').
// Live stores the routing with the device, so nothing here is a parameter.
// Same approach as krisis.routing.js (itself after h1data's ioRouting.js, Apache-2.0), one port.
// ES5 only. Init from live.thisdevice (not loadbang): the Live API is not ready before it.
autowatch = 1;
inlets = 1;
outlets = 1; // umenu

var typesApi = null, routeApi = null, types = [], pickTask = null;

// Live returns dictionary properties as a JSON string (sometimes wrapped in an array); callbacks may
// hand over an already-parsed object. Accept all three.
function dict(x, key) {
    if (x && typeof x === 'object' && !(x instanceof Array) && x[key] !== undefined) return x[key];
    var s = String(x instanceof Array ? x.join(' ') : x), i = s.indexOf('{');
    if (i < 0) return null;
    try { var o = JSON.parse(s.slice(i)); return o[key] !== undefined ? o[key] : null; } catch (e) { return null; }
}

function changed() { refresh(); }
changed.local = 1;

function init() {
    try {
        typesApi = new LiveAPI(changed, 'this_device audio_inputs 1');
        typesApi.property = 'available_routing_types';
        routeApi = new LiveAPI(changed, 'this_device audio_inputs 1');
        routeApi.property = 'routing_type';
    } catch (e) {
        typesApi = routeApi = null;
    }
    refresh();
}

function refresh() {
    var list = null, cur = null, i, sel = -1;
    try {
        if (typesApi) list = dict(typesApi.get('available_routing_types'), 'available_routing_types');
        if (routeApi) cur = dict(routeApi.get('routing_type'), 'routing_type');
    } catch (e) { list = null; }
    types = list || [];
    outlet(0, 'clear');
    if (!types.length) {
        outlet(0, 'append', 'No Input');
        outlet(0, 'set', 0);
        return;
    }
    for (i = 0; i < types.length; i++) {
        outlet(0, 'append', types[i].display_name);
        if (cur && types[i].identifier === cur.identifier) sel = i;
    }
    outlet(0, 'set', sel < 0 ? types.length - 1 : sel);
}

function select(i) {
    i = Math.round(i);
    if (!routeApi || !types[i]) return;
    try { routeApi.set('routing_type', types[i]); } catch (e) { post('amalgama: could not route the live input: ' + e + '\n'); return; }
    // Live fills in the channels for the new type after the set; pick the tap a moment later.
    if (!pickTask) pickTask = new Task(pick);
    pickTask.schedule(60);
}

// Tap the source Post FX (after its devices, before its fader), so a track pulled down or set to
// Sends Only still feeds Amalgama. Falls back to Pre FX, then the first channel.
var PREFER = [/post\s*fx/i, /pre\s*fx/i];
function pick() {
    try {
        var list = dict(routeApi.get('available_routing_channels'), 'available_routing_channels') || [], i, k, best = null;
        for (k = 0; k < PREFER.length && !best; k++) for (i = 0; i < list.length; i++) if (PREFER[k].test(list[i].display_name)) { best = list[i]; break; }
        if (!best && list.length) best = list[0];
        if (best) routeApi.set('routing_channel', best);
    } catch (e) { post('amalgama: could not pick a channel for the live input: ' + e + '\n'); }
}
pick.local = 1;
