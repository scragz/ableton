// The wavetable display (hypna-wave.js), run against the built table and theme in
// a vm context with Max's jsui globals stubbed. This checks what it reads and when
// it repaints, not how Max renders it.
const fs = require('node:fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '../scripts/build');
const wav = fs.readFileSync(path.join(root, 'hypna-waves.wav'));
const table = Float32Array.from({ length: (wav.length - 44) / 2 }, (_, i) => wav.readInt16LE(44 + i * 2) / 32768);
const layout = JSON.parse(fs.readFileSync(path.join(root, 'hypna-waves.json'), 'utf8'));
const BANKS = layout.banks.length, MIPS = layout.harmonics.length, FRAMES = layout.frames, CYCLE = layout.cycle_samples;

// Max's js engine is ES5: remove later builtins so a slip fails here instead of in Live.
const STRIP = `(function(){[[Array.prototype,['fill','find','findIndex','includes','flat','at']],[Array,['from','of']],
  [Object,['assign','entries','values']],[String.prototype,['includes','startsWith','endsWith','repeat','padStart']],
  [Math,['trunc','sign','log2','hypot']]].forEach(function(e){e[1].forEach(function(k){delete e[0][k];});});
  ['Map','Set','Symbol','Promise'].forEach(function(k){delete globalThis[k];});})();`;

function display(buffer = table) {
    const calls = { redraw: 0, strokes: 0, fills: 0 };
    const mgraphics = {
        size: [152, 140], init() {}, redraw() { calls.redraw++; },
        set_source_rgba() {}, set_line_width() {}, rectangle() {}, move_to() {}, line_to() {}, close_path() {}, new_path() {},
        arc() {}, select_font_face() {}, set_font_size() {}, show_text() {}, text_measure: () => [0, 0],
        fill() { calls.fills++; }, stroke() { calls.strokes++; },
    };
    const ticks = [];
    const ctx = {
        mgraphics, max: { getcolor: () => [0.5, 0.5, 0.5, 1] }, post() {},
        Task: function (fn) { ticks.push(fn); this.repeat = this.cancel = this.freepeer = () => {}; },
        Buffer: function () {
            this.framecount = () => buffer.length;
            this.peek = (ch, i, n) => Array.prototype.slice.call(buffer, i, i + n);
        },
    };
    ctx.include = name => vm.runInContext(fs.readFileSync(path.join(root, name), 'utf8'), ctx, { filename: name });
    vm.createContext(ctx);
    vm.runInContext(STRIP, ctx);
    vm.runInContext(fs.readFileSync(path.join(root, 'hypna-wave.js'), 'utf8'), ctx, { filename: 'hypna-wave.js' });
    ctx.tick = () => ticks.forEach(fn => fn());
    return { ctx, calls };
}

test('built script is ES5 syntax', () => {
    const code = fs.readFileSync(path.join(root, 'hypna-wave.js'), 'utf8').replace(/\/\/[^\n]*/g, '');
    for (const [name, pattern] of [['let/const', /\b(let|const)\s/], ['arrow', /=>/], ['template', /`/], ['class', /\bclass\s/]])
        assert.doesNotMatch(code, pattern, name);
});

test('layout injected from the manifest', () => {
    const { ctx } = display();
    assert.deepEqual({ ...ctx.LAYOUT }, { banks: BANKS, mips: MIPS, frames: FRAMES, cycle: CYCLE, scale: (FRAMES - 1) / 200 });
});

test('reads every bank at the full-bandwidth mip, where the engine indexes', () => {
    const { ctx } = display();
    ctx.viewbuffer('hypna_factory_v2');
    for (let bank = 0; bank < BANKS; bank++) {
        const frames = ctx.loadBank(bank);
        assert.equal(frames.length, FRAMES);
        for (let frame = 0; frame < FRAMES; frame++) {
            const base = ((bank * MIPS + 0) * FRAMES + frame) * CYCLE;
            const row = frames[frame], points = row.length - 1;
            for (const i of [0, 1, 37, points >> 1, points - 1])
                assert.equal(row[i], table[base + Math.floor(i * CYCLE / points)], `bank ${bank} frame ${frame} point ${i}`);
            assert.equal(row[points], row[0], 'cycle closes');
        }
    }
});

test('scan position and blend match the engine', () => {
    const { ctx } = display();
    ctx.viewbuffer('hypna_factory_v2');
    // smoothwave = (clamp(wavepos, -100, 100) + 100) * WAVESCALE
    assert.equal(ctx.framePosition(-100), 0);
    assert.equal(ctx.framePosition(0), (FRAMES - 1) / 2);
    assert.equal(ctx.framePosition(100), FRAMES - 1);
    assert.equal(ctx.framePosition(250), FRAMES - 1);
    const frames = ctx.loadBank(3);
    assert.deepEqual(ctx.traceAt(frames, 4), frames[4]);
    assert.deepEqual(ctx.traceAt(frames, FRAMES - 1), frames[FRAMES - 1]);
    const mid = ctx.traceAt(frames, 6.25);
    frames[6].forEach((v, i) => assert.ok(Math.abs(mid[i] - (v * 0.75 + frames[7][i] * 0.25)) < 1e-12));
});

test('bank selection rounds and clamps like the engine', () => {
    const { ctx } = display();
    ctx.wavetable(2.4); assert.equal(ctx.bank, 2);
    ctx.wavetable(2.5); assert.equal(ctx.bank, 3);
    ctx.wavetable(99); assert.equal(ctx.bank, BANKS - 1);
    ctx.wavetable(-3); assert.equal(ctx.bank, 0);
});

test('modulated Wave Offset repaints on the clock, not per value', () => {
    const { ctx, calls } = display();
    ctx.viewbuffer('hypna_factory_v2');
    ctx.tick(); ctx.paint();
    const before = calls.redraw;
    for (let i = 0; i < 20000; i++) ctx.wavepos(100 * Math.sin(i / 50));
    assert.equal(calls.redraw, before, 'no repaint from the values themselves');
    ctx.tick(); ctx.tick();
    assert.equal(calls.redraw, before + 1, 'one repaint per clock tick with changes');
    ctx.wavepos(ctx.offset);
    ctx.tick();
    assert.equal(calls.redraw, before + 1, 'unchanged values do not repaint');
});

test('waits for the buffer, then draws', () => {
    let buffer = new Float32Array(0);
    const { ctx, calls } = display();
    ctx.Buffer = function () { this.framecount = () => buffer.length; this.peek = (c, i, n) => Array.prototype.slice.call(buffer, i, i + n); };
    ctx.viewbuffer('hypna_factory_v2');
    ctx.paint();
    assert.equal(calls.strokes, 0, 'nothing but the well while the table is missing');
    buffer = new Float32Array(table.length);       // sized but silent: still loading
    for (let i = 0; i < 40; i++) ctx.tick();
    ctx.paint();
    assert.equal(calls.strokes, 0);
    buffer = table;
    const redraws = calls.redraw;
    for (let i = 0; i < 20; i++) ctx.tick();
    assert.ok(calls.redraw > redraws, 'retries while waiting');
    calls.strokes = calls.fills = 0;
    ctx.paint();
    assert.equal(calls.strokes, FRAMES + 2, 'every frame, the zero line and the trace');
    assert.equal(calls.fills, 2, 'well and trace fill');
});
