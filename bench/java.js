#!/usr/bin/env node
// Judges textDocument/definition on Java names against another commit's, on positions a
// Java compiler resolved: javaCode templates of models, and hand-written .java files.
//
//   node bench/java.js <root> <templates.tsv> <hand.tsv> <ref> <out dir> [--per 1500] [--shards 4] [--held]
//
// Each recording line is tab separated: file, start and end offset of the name, F field,
// M method or T type, the class the compiler found, the name, the kind of receiver, and
// the classes that declare the member. The templates tune the binder; the .java files are
// held back: their numbers are printed only with --held, and only the templates' misses
// are written to <out dir>/misses.json. The answers of <ref> are kept in <out dir>.
//
// Two limits of the numbers. The judge accepts any line of the owner's file that has the
// word, so answering the clicked line itself passes where that file is the owner's. And the
// recording has no locals, parameters or pattern variables: they are not measured.
'use strict';
const { execFile, execFileSync } = require('child_process');
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { boot, hash, inputsKey } = require('./definition');

const repo = path.join(__dirname, '..');
const JDK  = /^(javax?|jakarta|jdk|sun|com\.sun|org)\./;

async function positions(recordings, per, out) {
  const groups = new Map();
  for ( const [ set, file ] of recordings ) {
    const lines = require('readline').createInterface({ input: fs.createReadStream(file) });
    for await ( const line of lines ) {
      const [ f, start, end, kind, owner, name, receiver, owners ] = line.split('\t');
      if ( ! owner || kind === '?' || ! fs.existsSync(f) ) continue;
      const what = JDK.test(owner) ? 'JDK (none is right)' : kind === 'T' ? 'class name' : receiver || 'other';
      const key = set + '|' + what;
      if ( ! groups.has(key) ) groups.set(key, []);
      groups.get(key).push({ file: f, start: +start, end: +end, kind: kind, name: name, set: set, what: what,
        owners: kind === 'T' ? [ owner ] : [ owner ].concat(( owners || '' ).split(',').filter(Boolean)),
        order: hash(f.slice(-60) + ':' + start) });
    }
  }
  const rows = [];
  groups.forEach(function(list) {
    list.sort(function(a, b) { return a.order - b.order; });
    rows.push.apply(rows, list.slice(0, per));
  });
  fs.writeFileSync(out, JSON.stringify(rows));
}

function answers(root, checkout, positionsFile, out, shard, shards) {
  process.chdir(root);
  boot(checkout, 'LSP');
  process.stdin.removeAllListeners('data');
  process.stdin.removeAllListeners('end');
  process.stdin.pause();
  const handler = foam.parse.lsp.handlers.DefinitionHandler.create({ index: globalThis.__foamLSPIndex__ });
  const rows    = JSON.parse(fs.readFileSync(positionsFile));
  const texts   = new Map();
  let first = null;
  // In the files' own order, as a person asks: one file after another.
  // A shard has whole files.
  const order = rows.map(function(r, i) { return i; }).filter(function(i) { return hash(rows[i].file) % shards === shard; }).sort(function(a, b) { return rows[a].order - rows[b].order; });
  const result = new Array(rows.length);
  order.forEach(function(i) {
    const r = rows[i];
    if ( ! texts.has(r.file) ) texts.set(r.file, fs.readFileSync(r.file, 'utf8'));
    const text = texts.get(r.file), before = text.slice(0, r.start).split('\n');
    const position = { line: before.length - 1, character: before[before.length - 1].length };
    let failed;
    const ask = function() {
      const t = process.hrtime.bigint();
      let got;
      try { got = handler.handle(text, position, 'file://' + r.file); }
      catch ( e ) { failed = e.message; }
      return { got: got, ms: Number(process.hrtime.bigint() - t) / 1e6 };
    };
    const cold = ask();
    if ( first === null ) first = cold.ms;
    const warm = ask(), got = [].concat(warm.got || [])[0];
    const a = result[i] = { ms: warm.ms, cold: cold.ms };
    if ( failed ) a.error = failed;
    if ( got && got.uri ) { a.file = got.uri.slice(7); a.line = got.range.start.line; }
    if ( handler.javaBinder ) {
      try {
        const row = handler.javaBinder.at(text, r.start, r.file);
        if ( row && ! row.sure ) a.unsure = row.why;
      } catch ( e ) { a.error = e.stack; }
    }
  });
  fs.writeFileSync(out, JSON.stringify({ first: first, rows: result }));
  process.exit(0);
}

// Class id -> the files that write it and what it writes as its supertypes, found here
// and not by the binder.
function declaredIn(root) {
  const byId = new Map(), ups = new Map();
  const add = function(id, f) { if ( ! byId.has(id) ) byId.set(id, new Set()); byId.get(id).add(f); };
  const walk = function(d) {
    for ( const e of fs.readdirSync(d, { withFileTypes: true }) ) {
      const p = path.join(d, e.name);
      if ( e.isDirectory() ) { if ( ! /^(node_modules|build)$|^\./.test(e.name) ) walk(p); continue; }
      if ( ! /\.(js|java)$/.test(e.name) || e.name === 'pom.js' ) continue;
      const text = fs.readFileSync(p, 'utf8');
      const pkg = /^\s*package\s+([\w.]+)\s*;/m.exec(text);
      if ( e.name.endsWith('.java') ) {
        for ( const m of text.matchAll(/\b(?:class|interface|enum|record)\s+([A-Z][\w$]*)/g) ) add(( pkg ? pkg[1] + '.' : '' ) + m[1], p);
        continue;
      }
      // Each foam.X({ call up to the next one, for its own package and name.
      text.split(/(?=^foam\.[A-Z]+\(\{)/m).forEach(function(part) {
        const of  = function(key) { const m = new RegExp('^\\s{0,4}' + key + ':\\s*[\'"]([\\w.]+)', 'm').exec(part); return m && m[1]; };
        const ref = of('refines'), name = of('name'), jsPkg = of('package');
        if ( ref ) add(ref.indexOf('.') === -1 ? 'foam.lang.' + ref : ref, p);
        else if ( name ) add(( jsPkg ? jsPkg + '.' : '' ) + name, p);
        const up = of('extends');
        if ( name && up ) ups.set(( jsPkg ? jsPkg + '.' : '' ) + name, up);
      });
    }
  };
  walk(path.join(root, 'src'));
  walk(path.join(root, 'foam3', 'src'));
  return { files: byId, ups: ups };
}

function judge(row, a, declared, lines) {
  const files = declared.files;
  if ( row.what.startsWith('JDK') ) return a.file ? 'wrong' : 'right';
  if ( ! a.file ) return 'none';
  const real = function(f) { try { return fs.realpathSync(f); } catch ( e ) { return f; } };
  const file = real(a.file);
  // A Builder is generated: its methods are written as its class's members, own or inherited.
  const builder = /\.Builder$/.test(row.owners[0]);
  const owners = builder ? [ row.owners[0].slice(0, -8) ] : row.owners.slice();
  if ( builder ) while ( declared.ups.has(owners[owners.length - 1]) && owners.length < 20 ) owners.push(declared.ups.get(owners[owners.length - 1]));
  // What an enum's Java has from AbstractEnum is written there.
  if ( /^get(Name|Label|Ordinal)$/.test(row.name) ) owners.push('foam.lang.AbstractEnum');
  const inFile = owners.some(function(id) {
    // An inner class is in its outer class's file.
    const at = files.get(id) || files.get(id.slice(0, id.lastIndexOf('.')));
    return at && Array.from(at).some(function(f) { return real(f) === file; });
  });
  if ( ! inFile ) return 'wrong';
  if ( ! lines.has(file) ) lines.set(file, fs.readFileSync(file, 'utf8').split('\n'));
  const line = lines.get(file)[a.line] || '';
  const simple = owners[0].split('.').pop();
  const wanted = [ row.name ];
  const acc = /^(?:get|set|is|has|clear)([A-Z]\w*)$/.exec(row.name);
  if ( acc ) wanted.push(acc[1], acc[1][0].toLowerCase() + acc[1].slice(1));
  if ( /_$/.test(row.name) ) wanted.push(row.name.slice(0, -1));
  if ( row.kind === 'T' || builder && row.name === 'build' ) return new RegExp('\\b' + simple + '\\b|foam\\.[A-Z]+\\(').test(line) ? 'right' : 'wrong';
  const words = line.match(/[\w$]+/g) || [];
  const constant = /^[A-Z][A-Z0-9_]*$/.test(row.name);
  const ok = words.some(function(w) {
    return wanted.indexOf(w) !== -1 || constant && w.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase() === row.name;
  });
  // What FOAM generates on every class has no line of its own.
  return ok || /^(getOwnClassInfo|getX|setX)$/.test(row.name) ? 'right' : 'wrong';
}

function score(rows, old, now, files, outDir, held) {
  const lines = new Map(), table = new Map(), why = new Map(), lost = new Map(), misses = [];
  const cell = function(k) {
    if ( ! table.has(k) ) table.set(k, { n: 0, old: { right: 0, wrong: 0, none: 0 }, now: { right: 0, wrong: 0, none: 0 }, lost: 0 });
    return table.get(k);
  };
  rows.forEach(function(row, i) {
    if ( row.set === 'hand' && ! held ) return;
    const o = judge(row, old.rows[i], files, lines), n = judge(row, now.rows[i], files, lines);
    const all = row.what.startsWith('JDK') ? [ row.what ] : [ row.what, 'all but JDK' ];
    all.forEach(function(w) {
      const c = cell(row.set + ' | ' + w);
      c.n++; c.old[o]++; c.now[n]++;
      if ( o === 'right' && n !== 'right' ) c.lost++;
    });
    const reason = now.rows[i].error ? 'error' : now.rows[i].unsure || 'sure';
    if ( n !== 'right' ) why.set(row.set + ' | ' + n + ' | ' + reason, ( why.get(row.set + ' | ' + n + ' | ' + reason) || 0 ) + 1);
    if ( o === 'right' && n !== 'right' ) lost.set(row.set + ' | ' + row.what + ' | ' + reason, ( lost.get(row.set + ' | ' + row.what + ' | ' + reason) || 0 ) + 1);
    if ( row.set === 'template' && n !== 'right' ) misses.push({ file: row.file, start: row.start, name: row.name, what: row.what, now: n, old: o,
      why: reason, got: now.rows[i].file && now.rows[i].file + ':' + ( now.rows[i].line + 1 ), owners: row.owners.join(',') });
  });
  const p = function(v, w) { return String(v).padStart(w || 7); };
  console.log('set | receiver'.padEnd(36) + '      n |  old right  wrong   none |  new right  wrong   none | right->not');
  Array.from(table.keys()).sort().forEach(function(k) {
    const c = table.get(k);
    console.log(k.padEnd(36) + p(c.n) + ' |' + p(c.old.right, 11) + p(c.old.wrong) + p(c.old.none) +
      ' |' + p(c.now.right, 11) + p(c.now.wrong) + p(c.now.none) + ' |' + p(c.lost, 11));
  });
  const list = function(title, m, sets) {
    console.log('\n' + title);
    Array.from(m.keys()).filter(function(k) { return sets.test(k); }).sort().forEach(function(k) { console.log('  ' + k.padEnd(64) + m.get(k)); });
  };
  list('new answers that are not right, by reason:', why, /^template/);
  list('right before and not now:', lost, /^template/);
  console.log('\none definition call, ms: median / 95th; then the first of the process');
  [ [ 'old', old ], [ 'new', now ] ].forEach(function(a) {
    [ 'ms', 'cold' ].forEach(function(key) {
      const ms = a[1].rows.map(function(x) { return x[key]; }).sort(function(x, y) { return x - y; });
      console.log('  ' + a[0] + ' ' + ( key === 'ms' ? 'warm ' : 'new  ' ) + ms[ms.length >> 1].toFixed(2) + ' / ' + ms[Math.floor(ms.length * 0.95)].toFixed(2) +
        ( key === 'cold' ? '; ' + a[1].first.toFixed(0) : '' ));
    });
  });
  fs.writeFileSync(path.join(outDir, 'misses.json'), JSON.stringify(misses, null, 1));
}

// ----

const argv = process.argv.slice(2);
if ( argv[0] === '--answers' ) answers(argv[1], argv[2], argv[3], argv[4], +argv[5], +argv[6]);
else (async function() {
  const flag = function(name, value) { const at = argv.indexOf(name); return at === -1 ? value : +argv.splice(at, 2)[1]; };
  const per = flag('--per', 1500), shards = flag('--shards', 4);
  const held = argv.indexOf('--held') !== -1;
  if ( held ) argv.splice(argv.indexOf('--held'), 1);
  if ( argv.length !== 5 ) { console.error('usage: java.js <root> <templates.tsv> <hand.tsv> <ref> <out dir> [--per N]'); process.exit(2); }
  const [ root, templates, hand ] = [ argv[0], argv[1], argv[2] ].map(function(p) { return path.resolve(p); });
  const ref = argv[3], outDir = path.resolve(argv[4]);
  const file = function(n) { return path.join(outDir, n); };
  fs.mkdirSync(outDir, { recursive: true });
  const asked = 'positions-' + inputsKey(null, [ root, per ], [ templates, hand ]) + '.json';
  const old   = 'old-' + inputsKey(ref, [ root, per ], [ templates, hand ]) + '.json';
  const log = fs.openSync(file('boot.log'), 'a');
  const answer = async function(checkout, name) {
    const parts = Array.from({ length: shards }, function(_, i) { return file(name + '.' + i); });
    await Promise.all(parts.map(function(part, i) {
      return new Promise(function(done, fail) {
        const p = execFile(process.execPath, [ '--max-old-space-size=3000', __filename, '--answers', root, checkout, file(asked), part, i, shards ],
          { maxBuffer: 1 << 28 }, function(e) { if ( e ) fail(e); else done(); });
        p.stderr.on('data', function(d) { fs.writeSync(log, d); });
      });
    }));
    const all = parts.map(function(p) { return JSON.parse(fs.readFileSync(p)); });
    const rows = [];
    all.forEach(function(part) { part.rows.forEach(function(r, i) { if ( r ) rows[i] = r; }); });
    fs.writeFileSync(file(name), JSON.stringify({ first: all[0].first, rows: rows }));
    parts.forEach(function(p) { fs.unlinkSync(p); });
  };
  if ( ! fs.existsSync(file(asked)) ) await positions([ [ 'template', templates ], [ 'hand', hand ] ], per, file(asked));
  console.log('positions: ' + file(asked));
  if ( ! fs.existsSync(file(old)) ) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-ref-'));
    execFileSync('tar', [ '-x', '-C', dir ], { input: execFileSync('git', [ '-C', repo, 'archive', ref ], { maxBuffer: 1 << 28 }) });
    await answer(dir, old);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await answer(repo, 'new.json');
  const load = function(n) { return JSON.parse(fs.readFileSync(file(n))); };
  score(load(asked), load(old), load('new.json'), declaredIn(fs.realpathSync(root)), outDir, held);
})();
