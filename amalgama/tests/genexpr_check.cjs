// Parse src/amalgama.genexpr with the GenExpr grammar that ships inside Live's bundled Max (the RNBO
// package's @rnbo/genexpr_js, pegjs 0.10), and flag identifiers that collide with gen operator names.
// Run on the Mac (needs Live installed):  node tests/genexpr_check.cjs [file.genexpr]
// Gen~'s own compiler only reports "failed to compile genpatcher" in Live's Log.txt; this gives a line.
// Also flags brace-less for loops, whose bodies gen~ in Live did not run.
const fs = require('fs'), path = require('path');
const RNBO = process.env.RNBO_MODULES ||
    '/Applications/Ableton Live 12 Suite.app/Contents/App-Resources/Max/Max.app/Contents/Resources/C74/packages/RNBO/server/node_modules';
const peg = require(path.join(RNBO, 'pegjs'));
const G = path.join(RNBO, '@rnbo/genexpr_js');
const file = process.argv[2] || path.join(__dirname, '..', 'src', 'amalgama.genexpr');
const src = fs.readFileSync(file, 'utf8');
const grammar = fs.readFileSync(path.join(G, 'genexpr.pegjs'), 'utf8');
let parser;
try { parser = peg.generate(grammar); } catch (e) { console.log('grammar did not build: ' + e.message); process.exit(2); }
try {
    parser.parse(src);
    console.log('parse: OK');
} catch (e) {
    const l = e.location ? e.location.start : null;
    console.log('parse: ERROR ' + (l ? `line ${l.line} col ${l.column}: ` : '') + e.message);
    if (l) { const lines = src.split('\n'); for (let i = Math.max(0, l.line - 3); i < Math.min(lines.length, l.line + 1); i++) console.log(String(i + 1).padStart(5) + ' | ' + lines[i]); }
}
// identifiers assigned in the code vs operator / constant names
const ops = JSON.parse(fs.readFileSync(path.join(G, 'operators.json'), 'utf8'));
const opNames = new Set(Object.keys(ops.operators || ops).concat(Object.keys(ops.aliases || {})));
const code = src.replace(/\/\/[^\n]*/g, '');
const assigned = new Set();
code.replace(/(?:^|[;{()]|\belse\b)\s*([A-Za-z_]\w*)\s*(?:[-+*/]?=)(?!=)/gm, (m, n) => assigned.add(n));
code.replace(/^(?:Param|History|Data|Buffer)\s+(\w+)/gm, (m, n) => assigned.add(n));
const hits = [...assigned].filter(n => opNames.has(n));
console.log('operator-name collisions: ' + (hits.length ? hits.join(', ') : 'none') + ` (${opNames.size} operator names known)`);

// Scope walk (GenExpr variables are block-scoped; for-init is a `let`): every identifier read must be
// declared in an enclosing scope, a Param / History / Data / Buffer, an input / output, or a gen name.
try {
    const ast = parser.parse(src);
    const consts = new Set(['pi', 'twopi', 'halfpi', 'invpi', 'e', 'ln2', 'ln10', 'log2e', 'log10e', 'sqrt2', 'sqrt1_2',
        'degtorad', 'radtodeg', 'samplerate', 'vectorsize', 'voice', 'voicecount', 'infinity', 'nan']);
    const globals = new Set();
    for (const d of ast.decls || []) for (const v of d.declarations || []) globals.add(v.id.name);
    const isGlobal = n => globals.has(n) || opNames.has(n) || consts.has(n) || /^(in|out)\d+$/.test(n);
    const problems = [];
    const braceless = [];
    const alias = {};
    const lineOf = node => node && node.location ? node.location.start.line : '?';
    function walk(node, scopes, ctx) {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach(n => walk(n, scopes, ctx)); return; }
        const has = n => scopes.some(s => s.has(n)) || isGlobal(n);
        switch (node.type) {
            case 'BlockStatement': { const s = [...scopes, new Set()]; node.body.forEach(n => walk(n, s)); return; }
            case 'ForStatement': {
                if (!node.body || node.body.type !== 'BlockStatement') braceless.push(lineOf(node));
                const s = [...scopes, new Set()];
                if (node.init) walk(node.init, s);
                walk(node.test, s); walk(node.update, s);
                walk(node.body, s);
                return;
            }
            case 'VariableDeclaration':
                for (const v of node.declarations) { walk(v.init, scopes); if (!has(v.id.name)) scopes[scopes.length - 1].add(v.id.name); }
                return;
            case 'AssignmentExpression':
                walk(node.right, scopes);
                // gen~ compiles a plain copy `t = a;` as an alias of a. If a is reassigned before t is read
                // (a swap: t = a; a = b; b = t;), the compiler reports "variable t is not defined".
                if (node.left.type === 'Identifier') {
                    const L = node.left.name;
                    if (node.operator === '=' && node.right.type === 'Identifier' && alias[node.right.name] && alias[node.right.name].stale)
                        problems.push(`line ${lineOf(node)}: '${L} = ${node.right.name}' reads a copy of '${alias[node.right.name].src}' after '${alias[node.right.name].src}' changed (swap through a temporary)`);
                    for (const k of Object.keys(alias)) if (alias[k].src === L) alias[k].stale = true;
                    delete alias[L];
                    if (node.operator === '=' && node.right.type === 'Identifier') alias[L] = { src: node.right.name, stale: false };
                }
                if (node.left.type === 'Identifier') {
                    if (node.operator !== '=' && !has(node.left.name)) problems.push(`line ${lineOf(node)}: '${node.left.name}' ${node.operator} before any declaration`);
                    if (!has(node.left.name)) scopes[scopes.length - 1].add(node.left.name);
                } else walk(node.left, scopes);
                return;
            case 'Identifier':
                if (!has(node.name)) problems.push(`line ${lineOf(node)}: '${node.name}' read out of scope`);
                return;
            case 'CallExpression': walk(node.arguments, scopes); return;
            case 'MemberExpression': walk(node.object, scopes); return;
            default:
                for (const k of Object.keys(node)) if (k !== 'location' && k !== 'type') walk(node[k], scopes);
        }
    }
    walk(ast.body, [new Set()]);
    const uniq = [...new Set(problems)];
    console.log('scope: ' + (uniq.length ? uniq.length + ' problem(s)\n  ' + uniq.slice(0, 30).join('\n  ') : 'OK'));
    // Live's gen~ skipped the body of a brace-less for loop (a table it filled read back as zeros)
    console.log('brace-less for loops: ' + (braceless.length ? 'lines ' + braceless.join(', ') : 'none'));
} catch (e) { console.log('scope walk failed: ' + e.message); }
