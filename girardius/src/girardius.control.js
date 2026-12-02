// Girardius controller: Live parameters -> gen~ params, MIDI -> four bell voices, the Strike button.
// ES5: this runs in Max's legacy js. MIDI never writes a Live parameter, so playing leaves undo and
// automation alone.
autowatch = 1;
inlets = 1;
outlets = 2; // 0 gen~, 1 face panel

var VOICES = 4;
// Live parameter defaults, in the units the widgets show. Keep in sync with scripts/build.py.
var state = {
    profile: 0, tune: 0, decay: 20000, stretch: 0, warble: 40,
    hum: 100, prime: 100, tierce: 100, quint: 100, nominal: 100, upper: 100, taper: 40, bloom: 25,
    hardness: 55, clang: 30, vel: 70,
    swrate: 0.4, depth: 0, toll: 0,
    tower: 45, distance: 20, width: 60, output: -6
};
// key -> [gen param, scale]
var DIRECT = {
    profile: ['prof', 1], tune: ['tr', 1], decay: ['decay', 0.001], stretch: ['stretch', 0.01], warble: ['warble', 0.01],
    hum: ['l0', 0.01], prime: ['l1', 0.01], tierce: ['l2', 0.01], quint: ['l3', 0.01], nominal: ['l4', 0.01],
    upper: ['l5', 0.01], taper: ['taper', 0.01], bloom: ['bloom', 0.01],
    hardness: ['hard', 0.01], clang: ['clang', 0.01], vel: ['velsens', 0.01],
    swrate: ['swrate', 1], depth: ['depth', 0.01], toll: ['toll', 1],
    tower: ['tower', 0.01], distance: ['dstn', 0.01], width: ['width', 0.01], output: ['outdb', 1]
};

var voiceNote = [-1, -1, -1, -1];   // MIDI note each voice last struck
var held = [0, 0, 0, 0];            // key down
var gate = [0, 0, 0, 0];            // key down, or released under the sustain pedal
var stamp = [0, 0, 0, 0];           // last strike time, for stealing
var strikes = [0, 0, 0, 0];
var clock = 0, pedal = 0, lastNote = 48;

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function mtof(n) { return 440 * Math.pow(2, (n - 69) / 12); }
function widget(key) { return this.patcher.getnamed(key); }

function send(key) {
    var v = state[key];
    if (DIRECT.hasOwnProperty(key)) outlet(0, DIRECT[key][0], v * DIRECT[key][1]);
    outlet(1, 'value', key, v);
}

function init() {
    for (var k in state) send(k);
    for (var i = 0; i < VOICES; i++) setGate(i, 0);
}

function anything() {
    var k = messagename, v = Number(arguments[0]);
    if (!state.hasOwnProperty(k) || !isFinite(v)) return;
    state[k] = v;
    send(k);
}

function setGate(i, on) {
    gate[i] = on ? 1 : 0;
    outlet(0, 'g' + (i + 1), gate[i]);
}

// Frequency and velocity go out before the strike counter, so gen~ strikes the new note.
function strikeVoice(i, pitch, vel) {
    voiceNote[i] = pitch;
    stamp[i] = ++clock;
    strikes[i] = (strikes[i] + 1) % 1000000;
    outlet(0, 'n' + (i + 1), clamp(mtof(pitch), 8, 12000));
    outlet(0, 'v' + (i + 1), clamp(vel, 0, 1));
    outlet(0, 's' + (i + 1), strikes[i]);
    outlet(1, 'voice', i, pitch);
}

// The same note re-strikes its own bell (it keeps ringing, like hitting a real bell twice);
// otherwise the oldest bell no key is holding, else the oldest of all.
function pick(pitch) {
    var i, best = -1;
    for (i = 0; i < VOICES; i++) if (voiceNote[i] === pitch) return i;
    for (i = 0; i < VOICES; i++) if (!gate[i] && (best < 0 || stamp[i] < stamp[best])) best = i;
    if (best >= 0) return best;
    for (i = 0; i < VOICES; i++) if (best < 0 || stamp[i] < stamp[best]) best = i;
    return best;
}

// ---- MIDI ----
function note(pitch, velocity) {
    pitch = Number(pitch); velocity = Number(velocity);
    if (!isFinite(pitch) || !isFinite(velocity)) return;
    var i;
    if (velocity <= 0) {
        for (i = 0; i < VOICES; i++) if (voiceNote[i] === pitch && held[i]) {
            held[i] = 0;
            if (!pedal) setGate(i, 0);
        }
        return;
    }
    i = pick(pitch);
    held[i] = 1;
    lastNote = pitch;
    setGate(i, 1);
    strikeVoice(i, pitch, velocity / 127);
}

function pedalcc(v) {
    pedal = Number(v) >= 64 ? 1 : 0;
    if (!pedal) for (var i = 0; i < VOICES; i++) if (!held[i] && gate[i]) setGate(i, 0);
}

function allnotesoff() {
    pedal = 0;
    for (var i = 0; i < VOICES; i++) { held[i] = 0; setGate(i, 0); }
}

// ---- Strike button ----
// Action buttons are live.text toggles so Live's theme draws them lit; unlight them 120 ms after a press.
var flashTask = new Task(unflash, this);
function unflash() { var o = widget('strike'); if (o) o.message('set', 0); }
function action(name) {
    flashTask.cancel(); flashTask.schedule(120);
    if (name === 'strike') strikeVoice(pick(lastNote), lastNote, 0.8);
}

function notifydeleted() { flashTask.cancel(); }
