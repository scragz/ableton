// Offline harness: runs src/amalgama.genexpr, mechanically translated to JS, sample by sample.
// Not Max: sample() is linear (tests read at integer positions, where cubic and linear agree), History
// reads see same-sample writes (the GenExpr reads each History into a local first and writes it once,
// so either semantics gives the same result), peek out of range returns 0, poke out of range is ignored.
const fs = require('fs'), path = require('path');

const BUILTINS = new Set(['samplerate', 'pi', 'twopi', 'halfpi', 'min', 'max', 'abs', 'sin', 'cos', 'pow', 'exp', 'floor', 'sqrt',
    'tanh', 'log10', 'noise', 'clamp', 'dbtoa', 'atodb', 'peek', 'poke', 'sample', 'dim', 'channels', 'index', 'interp', 'boundmode',
    'if', 'else', 'for', 'return']);

function translate(src) {
    src = src.replace(/\/\/[^\n]*/g, '');
    src = src.replace(/,\s*\w+="[^"]*"/g, '');
    const params = [], histories = [], datas = [], buffers = [];
    src = src.replace(/^Param (\w+)\(([^,)]+)[^;]*;/gm, (m, n, d) => { params.push([n, d]); return ''; });
    src = src.replace(/^History (\w+)\(([^)]*)\);/gm, (m, n, d) => { histories.push([n, d]); return ''; });
    src = src.replace(/^Data (\w+)\(([^)]*)\);/gm, (m, n, d) => { datas.push([n, d]); return ''; });
    src = src.replace(/^Buffer (\w+);/gm, (m, n) => { buffers.push(n); return ''; });
    const pset = new Set(params.map(p => p[0]));
    // parameters -> P.name
    src = src.replace(/\b([A-Za-z_]\w*)\b/g, (m, n) => pset.has(n) ? 'P.' + n : m);
    const known = new Set([...pset, ...histories.map(h => h[0]), ...datas.map(d => d[0]), ...buffers, ...BUILTINS,
        'in1', 'in2', 'in3', 'in4', 'in5', 'in6', 'in7', 'in8', 'in9', 'in10', 'out1', 'out2', 'out3', 'out4', 'out5', 'out6', 'P']);
    const locals = new Set();
    src.replace(/(?:^|[;{()]|\belse\b)\s*([A-Za-z_]\w*)\s*(?:[-+*/]?=)(?!=)/gm, (m, n) => { if (!known.has(n)) locals.add(n); });
    return { body: src, params, histories, datas, buffers, locals: Array.from(locals) };
}

function make(opts) {
    const SR = opts.sr || 44100;
    const t = translate(fs.readFileSync(path.join(__dirname, '../src/amalgama.genexpr'), 'utf8'));
    const P = opts.P || {};
    for (const [n, d] of t.params) if (P[n] === undefined) P[n] = Number(d);
    const head = [
        `var samplerate=${SR}, pi=Math.PI, twopi=2*Math.PI, halfpi=Math.PI/2;`,
        'var min=Math.min,max=Math.max,abs=Math.abs,sin=Math.sin,cos=Math.cos,pow=Math.pow,exp=Math.exp,floor=Math.floor,sqrt=Math.sqrt,tanh=Math.tanh,log10=Math.log10;',
        'function clamp(x,a,b){return x<a?a:x>b?b:x;}',
        'var _ns=12345; function noise(){_ns=(_ns*1103515245+12345)%2147483648;return _ns/1073741824-1;}',
        'function dbtoa(d){return Math.pow(10,d/20);} function atodb(a){return 20*Math.log10(a);}',
        'function D(n,c){return {n:n,c:c,a:new Float64Array(n*c)};}',
        'function dim(b){return b?b.n:0;} function channels(b){return b?b.c:0;}',
        'function peek(b,i,c){c=c||0;i=Math.floor(i);if(!b||i<0||i>=b.n||c>=b.c)return 0;return b.a[i*b.c+c];}',
        'function poke(b,v,i,c){c=c||0;i=Math.floor(i);if(!b||i<0||i>=b.n||c>=b.c)return;b.a[i*b.c+c]=+v;}',
        'function sample(b,p,c){if(!b||b.n<1)return 0;p=Math.max(0,Math.min(b.n-1,p));var i=Math.floor(p),f=p-i,j=Math.min(i+1,b.n-1);return b.a[i*b.c+c]+(b.a[j*b.c+c]-b.a[i*b.c+c])*f;}',
    ];
    for (const [n, d] of t.histories) head.push(`var ${n} = ${d};`);
    for (const [n, d] of t.datas) head.push(`var ${n} = D(${d});`);
    for (const n of t.buffers) head.push(`var ${n} = BUF.${n};`);
    const step = `return { step: function (in1, in2, in3, in4, in5, in6, in7, in8, in9, in10) {
        in1=+in1||0;in2=+in2||0;in3=+in3||0;in4=+in4||0;in5=+in5||0;in6=+in6||0;in7=+in7||0;in8=+in8||0;in9=+in9||0;in10=+in10||0;
        var out1=0,out2=0,out3=0,out4=0,out5=0,out6=0;
        ${t.locals.length ? 'var ' + t.locals.join(',') + ';' : ''}
        ${t.body}
        return [out1,out2,out3,out4,out5,out6];
    }, data: {${t.datas.map(d => d[0] + ':' + d[0]).join(',')}},
       buffers: function(){ return {${t.buffers.map(b => b + ':' + b).join(',')}}; },
       setBuffer: function(n, b){ ${t.buffers.map(b => `if (n === '${b}') ${b} = b;`).join(' ')} } };`;
    const fn = new Function('P', 'BUF', head.join('\n') + '\n' + step);
    const BUF = Object.assign({}, opts.BUF || {});
    for (const n of t.buffers) if (!BUF[n]) BUF[n] = null;
    const h = fn(P, BUF);
    return { step: h.step, data: h.data, setBuffer: h.setBuffer, buffers: h.buffers, P, SR, translated: t };
}

// Buffer helpers: {n, c, a}
function buffer(frames, ch, fill) {
    const b = { n: frames, c: ch, a: new Float64Array(frames * ch) };
    if (fill) for (let i = 0; i < frames; i++) for (let c = 0; c < ch; c++) b.a[i * ch + c] = fill(i, c);
    return b;
}
function fromArray(arr) { return { n: arr.length, c: 1, a: Float64Array.from(arr) }; }

module.exports = { make, translate, buffer, fromArray };
