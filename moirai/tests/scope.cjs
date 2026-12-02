// node tests/scope.cjs [file] -- rough GenExpr scope check for the generated codebox (no Live needed).
// GenExpr variables are block-scoped (AGENTS.md): a name first assigned inside an if / for block is
// local to it. This flags (1) a read of a name not declared in an enclosing scope before that point,
// (2) a name first assigned inside a block and later declared at top level (the "reuse" gotcha),
// (3) brace-less for loops. It is a token-level approximation, not Live's parser:
// on the Mac, `node ../amalgama/tests/genexpr_check.cjs device/moirai.genexpr` is the real grammar.
const fs = require('fs'), path = require('path');
const file = process.argv[2] || path.join(__dirname, '../device/moirai.genexpr');
const BUILTIN = new Set(('pi twopi halfpi samplerate noise mix clamp min max abs sin cos tan tanh pow exp exp2 sqrt floor wrap ' +
  'fixdenorm dbtoa dcblock poke peek dim log log2 if else for read write interp out1 out2 in1 in2 sample sign').split(' '));
function check(src) {
  src = src.replace(/\/\/[^\n]*/g, '').replace(/"[^"]*"/g, '""');
  const decl = new Set();
  src.replace(/^(?:Param|History|Delay|Data|Buffer)\s+(\w+)/gm, (m, n) => decl.add(n));
  const body = src.replace(/^(?:Param|History|Delay|Data|Buffer)[^;]*;/gm, '');
  const toks = body.match(/[A-Za-z_]\w*|\d+\.?\d*(?:e[-+]?\d+)?|==|!=|<=|>=|\+=|-=|\*=|\/=|&&|\|\||[{}();=<>+\-*/?:,.!]/g) || [];
  const scopes = [new Set()], problems = [], firstInBlock = new Map();
  const known = n => decl.has(n) || BUILTIN.has(n) || scopes.some(s => s.has(n));
  let pendingFor = false;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t === 'for') { pendingFor = true; }
    if (t === '{') { scopes.push(new Set()); continue; }
    if (t === '}') { scopes.pop(); continue; }
    if (!/^[A-Za-z_]/.test(t)) continue;
    if (toks[i - 1] === '.') continue;                         // method name (x.read)
    const nx = toks[i + 1];
    if (nx === '=' || nx === '+=' || nx === '-=' || nx === '*=' || nx === '/=') {
      if (nx !== '=' && !known(t)) problems.push(`compound-assign to undeclared ${t}`);
      if (!known(t)) {
        scopes[scopes.length - 1].add(t);
        if (scopes.length > 1) firstInBlock.set(t, true);
        else if (firstInBlock.has(t)) problems.push(`${t}: first assigned inside a block, then declared at top level`);
      }
      // the right-hand side is read on the following tokens
      continue;
    }
    if (nx === '(') continue;                                  // function call
    if (!known(t)) problems.push(`read of undeclared ${t}`);
  }
  for (const m of src.matchAll(/for \([^)]*\)\s*(.)/g)) if (m[1] !== '{') problems.push('brace-less for');
  return [...new Set(problems)];
}
module.exports = { check };
if (require.main === module) {
  const p = check(fs.readFileSync(file, 'utf8'));
  console.log(p.length ? p.join('\n') : 'scope: OK');
  process.exit(p.length ? 1 : 0);
}
