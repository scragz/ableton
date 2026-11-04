// Run the JS core on two real sidecars and report how A's and B's gains relate.
//   node tests/gains_real.cjs <a.mm> <b.mm> [startSec] [seconds]
const fs = require('fs'), path = require('path');
const Core = require('../src/amalgama-core.js');
function load(dir) {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    const bands = new Int8Array(fs.readFileSync(path.join(dir, 'bands.i8')).buffer.slice(0));
    const nframes = meta.nframes || Math.floor(bands.length / 32);
    return { bands, nframes, hopMs: meta.hop_ms || meta.hopMs || 20, ltas: Float64Array.from(meta.ltas_p50), quantized: true };
}
const [a, b] = [load(process.argv[2]), load(process.argv[3])];
const t0 = +(process.argv[4] || 17), secs = +(process.argv[5] || 20);
function run(over) {
    const P = Object.assign({}, Core.DEFAULTS, { depth: 1, maxCut: 24 }, over);
    const nb = P.nb;
    const st = Core.newState(), x = Core.newScratch();
    const E = [new Float64Array(nb), new Float64Array(nb), new Float64Array(nb).fill(-200)];
    const L = [new Float64Array(nb), new Float64Array(nb)];
    const rows = [new Float64Array(32), new Float64Array(32)], raw = { rows: [null, null], lts: [null, null] };
    const curves = new Float64Array(128).fill(1);
    let sAB = 0, sAA = 0, sBB = 0, n = 0, cutA = 0, cutB = 0, diff = 0, oneSided = 0, cells = 0;
    for (let t = 0; t < secs * 200; t++) {
        const p = t0 + t * 0.005;
        for (let i = 0; i < 2; i++) { Core.readFrame([a, b][i], p + 0.04, true, rows[i]); raw.rows[i] = rows[i]; raw.lts[i] = [a, b][i].ltas; }
        Core.prepare(st, P, raw, [1, 1], E, L);
        Core.tick(st, P, E, [true, true, false], L, curves, 5, x);
        if (t > 200) for (let k = 0; k < nb; k++) {
            const ga = st.gsm[0][k], gb = st.gsm[1][k];
            sAB += ga * gb; sAA += ga * ga; sBB += gb * gb; n++;
            cutA += ga; cutB += gb; diff += Math.abs(ga - gb);
            if (Math.min(ga, gb) < -3) { cells++; if (Math.abs(ga - gb) > 6) oneSided++; }
        }
    }
    return { corr: (sAB / Math.sqrt(sAA * sBB)).toFixed(3), meanA: (cutA / n).toFixed(1), meanB: (cutB / n).toFixed(1),
             meanAbsDiff: (diff / n).toFixed(1), oneSidedShare: cells ? (oneSided / cells).toFixed(2) : '-' };
}
for (const [name, o] of Object.entries({
    'prominence open': { mode: 0, alloc: 0 }, 'prominence closed': { mode: 0, alloc: 1 },
    'absolute open': { mode: 1, alloc: 0, threshold: -40 }, 'absolute closed': { mode: 1, alloc: 1 } }))
    console.log(name.padEnd(18), JSON.stringify(run(o)));
