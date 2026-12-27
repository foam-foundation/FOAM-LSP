#!/usr/bin/env node
// Judges textDocument/definition of this checkout against another commit's, on the same
// positions of an app and its foam3. The truth comes from neither: the classes each
// receiver had while FOAM ran, and what the foam.CLASS calls declared while FOAM loaded.
//
//   node bench/record.js <root> <truth dir>
//   node bench/definition.js <root> <truth dir> <ref> <out dir> [--per 1500]
//
// <truth dir> holds truth.<phase>.json, { file: { offset where a name ends: [ 'i:<class>'
// (an instance) or 'c:<class>' (the class) ] } } as a running program saw them, and
// truth.classes.json, { class: [ the class and what it takes members from, nearest first ] }.
// A third of the files are held back: their numbers are printed apart, and only the other
// files' misses are written to <out dir>/misses.json.
'use strict';
const { execFileSync } = require('child_process');
const fs   = require('fs');
const os   = require('os');
const path = require('path');

const repo = path.join(__dirname, '..');

function hash(s) {
  let h = 0;
  for ( let i = 0 ; i < s.length ; i++ ) h = ( h * 31 + s.charCodeAt(i) ) >>> 0;
  return h;
}

// A short name for these inputs: a file kept in the out folder under it is used again only for
// the same commit (`ref`, or null), texts and files.
function inputsKey(ref, texts, files) {
  const sha = ref ? execFileSync('git', [ '-C', repo, 'rev-parse', ref + '^{commit}' ], { encoding: 'utf8' }).trim() : '';
  const made = files.map(function(f) { const st = fs.statSync(f); return f + st.size + ':' + st.mtimeMs; });
  return hash([ sha ].concat(texts, made).join('\n')).toString(16);
}

// Boots FOAM in the current folder with the maker <dir>/<name>Maker.js.
function boot(dir, name) {
  console.log = console.warn = function() { console.error.apply(console, arguments); };
  Object.assign(globalThis, { SILENT: false, VERBOSE: false, DRY_RUN: false, HELP: false, NOP: '' });
  process.on('unhandledRejection', function() {});
  const roots = require(path.join(repo, 'lib', 'resolveFoam'))(process.cwd());
  globalThis.__foamLSPRoots__ = roots;
  const pmake = require(path.join(roots.foam3, 'tools', 'pmake'));
  const buildlib = require(path.join(roots.foam3, 'tools', 'buildlib'));
  buildlib.error = function() {};
  pmake.bind(buildlib, "-makers=" + name + " -path='" + path.relative(path.join(roots.foam3, 'tools'), dir) +
    "' -pom='" + path.resolve('pom') + "'")();
}

// ---- positions: what to ask, and which places are right --------------------------------

// Records each foam.CLASS, ENUM, INTERFACE call as it runs: its file, line, class and
// the member names it writes.
function record(records) {
  const Module = require('module');
  const load = Module._extensions['.js'];
  const wrapped = new Set();
  const names = function(list, v) {
    const out = [];
    if ( v && ! Array.isArray(v) && list === 'constants' ) return Object.keys(v);
    ( Array.isArray(v) ? v : [] ).forEach(function(e) {
      let n = typeof e === 'string' ? e : Array.isArray(e) ? e[0] : e && e.name;
      if ( typeof n !== 'string' ) return;
      if ( list === 'imports' || list === 'requires' ) {
        const p = n.replace('?', '').split(/\s+as\s+/);
        n = p[1] || ( list === 'requires' ? p[0].split('.').pop() : p[0] );
      }
      if ( list === 'messages' && ! ( n in {} ) ) n = foam.String.constantize(n);
      out.push(n);
    });
    return out;
  };
  const wrap = function() {
    const foam = globalThis.foam;
    if ( ! foam ) return;
    [ 'CLASS', 'ENUM', 'INTERFACE' ].forEach(function(type) {
      const real = foam[type];
      if ( ! real || wrapped.has(real) ) return;
      const spy = function(m) {
        const file = foam.sourceFile;
        const at = file && new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':(\\d+)').exec(new Error().stack);
        if ( at && m && m.name !== undefined || at && m && m.refines ) {
          const members = new Set();
          [ 'properties', 'methods', 'actions', 'listeners', 'constants', 'messages', 'values', 'imports', 'requires', 'topics', 'classes' ]
            .forEach(function(list) { names(list, m[list]).forEach(function(n) { members.add(n); }); });
          records.push({ id: m.refines || ( m.package ? m.package + '.' : '' ) + m.name, refines: !! m.refines,
            type: type, file: path.resolve(file), line: +at[1], members: members });
        }
        return real.apply(this, arguments);
      };
      wrapped.add(spy);
      foam[type] = spy;
    });
  };
  Module._extensions['.js'] = function(m, f) { wrap(); return load.apply(this, arguments); };
}

// What the running FOAM says, from the foam.CLASS calls record() saw while it loaded:
// truthOf(class, name, onClass) is the declaration of `name` that runs for that class.
function liveTruth(records, truthDir) {
  const full = function(id) { const c = foam.maybeLookup(id); return c ? c.id : id; };
  const declaring = new Map(), byFile = new Map();
  // A class built lazily while a file loads is charged to the line that needed it: only
  // lines that write the call count.
  const sources = new Map();
  records.filter(function(r) {
    if ( ! sources.has(r.file) ) sources.set(r.file, fs.readFileSync(r.file, 'utf8').split('\n'));
    return ( sources.get(r.file)[r.line - 1] || '' ).indexOf('foam.' + r.type) !== -1;
  }).forEach(function(r) {
    try { r.id = full(r.id); } catch ( e ) {}
    if ( ! declaring.has(r.id) ) declaring.set(r.id, []);
    declaring.get(r.id).push(r);
    if ( ! byFile.has(r.file) ) byFile.set(r.file, []);
    byFile.get(r.file).push(r);
  });
  byFile.forEach(function(list) {
    list.sort(function(a, b) { return a.line - b.line; });
    list.forEach(function(r, i) {
      // An inner class's call runs inside its outer class's lines.
      const next = list.slice(i + 1).find(function(n) { return n.line > r.line; });
      r.end = next ? next.line : 1e9;
    });
  });

  // foam.String.constantize keeps its answers in an object, which a name such as
  // hasOwnProperty breaks.
  const constantize = function(n) { return n in {} ? n.toUpperCase() : foam.String.constantize(n); };
  const ancestors = JSON.parse(fs.readFileSync(path.join(truthDir, 'truth.classes.json')));
  // As bench/record.js writes them, for a class the run did not use.
  const takesFrom = function(cls) {
    const list = new Set();
    const up = function(c) {
      if ( ! c || list.has(c.id) ) return;
      list.add(c.id);
      try { c.getAxiomsByClass(foam.lang.Implements).forEach(function(i) { up(foam.maybeLookup(i.path)); }); } catch ( e ) {}
      try { ( c.model_.mixins || [] ).forEach(function(m) { up(foam.maybeLookup(typeof m === 'string' ? m : m.path)); }); } catch ( e ) {}
      const parent = c.model_ && c.model_.extends;
      if ( c.id !== 'foam.lang.FObject' ) up(foam.maybeLookup(parent || 'foam.lang.FObject') || foam.maybeLookup('foam.lang.' + parent));
    };
    up(cls);
    return Array.from(list);
  };
  const texts = new Map();
  const read = function(f) {
    if ( ! texts.has(f) ) texts.set(f, fs.readFileSync(f, 'utf8'));
    return texts.get(f);
  };
  const lineOf = function(text, i) { return text.slice(0, i).split('\n').length; };

  // { kind: 'member'|'class', places: [ { file, from, to, name } ] } for `name` on class k, or null.
  function classTruth(id) {
    const own = ( declaring.get(id) || [] ).filter(function(r) { return ! r.refines; });
    return own.map(function(r) { return { file: r.file, from: r.line, to: r.end }; });
  }
  function truthOf(k, name, onClass) {
    let cls;
    try { cls = foam.maybeLookup(k); } catch ( e ) {}
    if ( ! cls ) return null;
    const upper = /^[A-Z][A-Z0-9_]*$/.test(name);
    const axiom = cls.getAxiomByName(name);
    if ( ! axiom && ! upper ) return null;
    if ( axiom && foam.lang.Requires.isInstance(axiom) ) return { what: 'short name', places: classTruth(full(axiom.path)) };
    for ( const id of ancestors[k] || ( ancestors[k] = takesFrom(cls) ) ) {
      const hits = [];
      ( declaring.get(id) || [] ).forEach(function(r) {
        let written = r.members.has(name) ? name : null;
        if ( ! written && upper ) r.members.forEach(function(n) { if ( constantize(n) === name ) written = n; });
        if ( written ) hits.push({ file: r.file, from: r.line, to: r.end, name: written });
      });
      if ( ! hits.length ) continue;
      const method = axiom && foam.lang.Method.isInstance(axiom);
      // The live method's own text stands where it is written.
      if ( method && typeof axiom.code === 'function' ) {
        const code = String(axiom.code);
        hits.forEach(function(h) {
          const text = read(h.file);
          for ( let i = text.indexOf(code) ; i !== -1 ; i = text.indexOf(code, i + 1) ) {
            const line = lineOf(text, i);
            if ( line >= h.from && line < h.to ) { h.code = line; break; }
          }
        });
      }
      const running = hits.filter(function(h) { return h.code; });
      const what = axiom && foam.lang.Import.isInstance(axiom) ? 'import' :
        onClass ? 'Class.member' : method || ( axiom && foam.lang.Action.isInstance(axiom) ) ? 'method' : 'property';
      return { what: what, places: running.length ? running : hits };
    }
    return null;
  }

  return { full: full, read: read, classTruth: classTruth, truthOf: truthOf };
}

function positions(root, truthDir, per, out) {
  const records = [];
  const maker = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-judge-'));
  fs.writeFileSync(path.join(maker, 'JudgeMaker.js'),
    "exports.init = function() { [ 'loadFiles', 'java', 'js', 'web', 'genjava', 'test' ].forEach(function(f) { flags[f] = true; }); };\n");
  process.chdir(root);
  record(records);
  boot(maker, 'Judge');
  for ( let i = 0 ; i < 2 ; i++ ) for ( const k in foam.UNUSED ) { try { foam.maybeLookup(k); } catch ( e ) {} }

  const { full, read, classTruth, truthOf } = liveTruth(records, truthDir);

  const sites = new Map();   // file \0 offset -> receivers
  fs.readdirSync(truthDir).filter(function(f) { return /^truth\.(?!classes).*\.json$/.test(f); }).forEach(function(f) {
    const t = JSON.parse(fs.readFileSync(path.join(truthDir, f)));
    for ( const file in t ) for ( const end in t[file] ) {
      const key = file + '\0' + end;
      sites.set(key, ( sites.get(key) || [] ).concat(t[file][end]));
    }
  });

  const realRoot = fs.realpathSync(root), foam3 = globalThis.__foamLSPRoots__.foam3 + path.sep;
  const found = new Map();   // group -> rows
  const add = function(file, offset, what, name, places) {
    if ( ! places.length ) return;
    const rel = path.relative(realRoot, file), corpus = file.startsWith(foam3) ? 'foam3' : 'app';
    const group = corpus + '|' + what;
    if ( ! found.has(group) ) found.set(group, []);
    found.get(group).push({ rel: rel, offset: offset, corpus: corpus, what: what, name: name, places: places,
      held: hash(rel) % 3 === 0, order: hash(rel + ':' + offset + ':salt') });
  };

  const files = new Set();
  sites.forEach(function(receivers, key) {
    const [ file, end ] = key.split('\0');
    files.add(file);
    let text;
    try { text = read(file); } catch ( e ) { return; }
    const m = /([\w$]+)$/.exec(text.slice(Math.max(0, +end - 80), +end));
    if ( ! m ) return;
    const word = m[1], name = word.length > 1 && word.endsWith('$') ? word.slice(0, -1) : word;
    const start = +end - word.length;
    const onThis = /(^|[^\w$.])this\s*\.\s*$/.test(text.slice(Math.max(0, start - 40), start));
    const truths = [];
    for ( const r of new Set(receivers) ) {
      if ( r.startsWith('x:') ) continue;
      const t = truthOf(r.slice(2), name, r[0] === 'c');
      if ( t ) truths.push(t);
    }
    if ( ! truths.length ) return;
    let what = truths[0].what;
    if ( what === 'method' || what === 'property' ) what = ( onThis ? 'this.' : 'other.' ) + what;
    // A site may have run with several classes: the answer is right if it is right for one.
    add(file, start + ( word.length >> 1 ), what, name, truths.flatMap(function(t) { return t.places; }));
  });

  // Class ids written as strings in the same files.
  files.forEach(function(file) {
    let text;
    try { text = read(file); } catch ( e ) { return; }
    const re = /(['"])([a-z][\w$]*(?:\.[a-zA-Z_$][\w$]*)*\.[A-Z][\w$]*)\1/g;
    let m;
    while ( (m = re.exec(text)) ) {
      const places = classTruth(m[2]);
      add(file, m.index + 1 + m[2].lastIndexOf('.') + 1, 'class string', m[2], places);
    }
  });

  const rows = [];
  found.forEach(function(list) {
    list.sort(function(a, b) { return a.order - b.order; });
    rows.push.apply(rows, list.slice(0, per));
  });
  fs.writeFileSync(out, JSON.stringify(rows));
  fs.rmSync(maker, { recursive: true, force: true });
  console.error(rows.length + ' positions, ' + records.length + ' declarations recorded');
}

// ---- answers: what a checkout's definition says ----------------------------------------

async function answers(root, checkout, positionsFile, out) {
  process.chdir(root);
  boot(checkout, 'LSP');
  // The maker started a server on stdin.
  process.stdin.removeAllListeners('data');
  process.stdin.removeAllListeners('end');
  process.stdin.pause();

  const index   = globalThis.__foamLSPIndex__;
  const handler = foam.parse.lsp.handlers.DefinitionHandler.create({ index: index });
  // A checkout with inference answers as a server does once its run is done.
  if ( fs.existsSync(path.join(checkout, 'lib', 'infer', 'client.js')) ) {
    const infer = require(path.join(checkout, 'lib', 'infer', 'client'))({ root: process.cwd() });
    // The client does not hold the process for its child; a server does.
    const held = setInterval(function() {}, 1000);
    await infer.start();
    await infer.idle();
    clearInterval(held);
    handler.binder.infer = infer;
  }
  const rows    = JSON.parse(fs.readFileSync(positionsFile));
  const realRoot = fs.realpathSync(root);
  const texts = new Map();
  const result = rows.map(function(r) {
    const file = path.join(realRoot, r.rel);
    if ( ! texts.has(file) ) texts.set(file, fs.readFileSync(file, 'utf8'));
    const text = texts.get(file), before = text.slice(0, r.offset).split('\n');
    const position = { line: before.length - 1, character: before[before.length - 1].length };
    const ask = function() {
      try { return handler.handle(text, position, 'file://' + file); }
      catch ( e ) { return { error: e.message }; }
    };
    ask();
    const t = process.hrtime.bigint();
    let got = ask();
    const ms = Number(process.hrtime.bigint() - t) / 1e6;
    got = [].concat(got || [])[0];
    const a = { ms: ms };
    if ( got && got.uri ) { a.file = decodeURIComponent(got.uri.slice(7)); a.line = got.range.start.line; }
    if ( handler.binder ) {
      const row = handler.binder.at(text, r.offset, file);
      if ( row && ! row.sure ) a.unsure = row.why;
    }
    return a;
  });
  fs.writeFileSync(out, JSON.stringify(result));
  process.exit(0);
}

// ---- score -----------------------------------------------------------------------------

function judge(row, a, lines) {
  if ( ! a.file ) return 'none';
  let file = a.file;
  try { file = fs.realpathSync(file); } catch ( e ) { return 'wrong'; }
  return row.places.some(function(p) {
    if ( p.file !== file && fs.realpathSync(p.file) !== file ) return false;
    const line = a.line + 1;
    // A class: a place in its own lines of its file.
    if ( ! p.name ) return line >= p.from - 1 && line < p.to;
    if ( line < p.from || line >= p.to ) return false;
    if ( p.code && ( line > p.code || p.code - line > 40 ) ) return false;
    if ( ! lines.has(file) ) lines.set(file, fs.readFileSync(file, 'utf8').split('\n'));
    const n = p.name.replace(/\$/g, '\\$');
    return new RegExp('[\'"`]' + n + '\\??[\'"`]|(^|[^\\w$.])' + n + '\\s*[(:]|[\'"`][\\w$.?]*\\s+as\\s+' + n + '[\'"`]|\\.' + n + '[\'"`]')
      .test(lines.get(file)[a.line] || '');
  }) ? 'right' : 'wrong';
}

function score(rows, old, now, outDir) {
  const lines = new Map(), table = new Map(), why = new Map(), lost = new Map(), misses = [];
  const cell = function(key) {
    if ( ! table.has(key) ) table.set(key, { n: 0, old: { right: 0, wrong: 0, none: 0 }, now: { right: 0, wrong: 0, none: 0 }, unsure: 0, lost: 0 });
    return table.get(key);
  };
  rows.forEach(function(row, i) {
    const o = judge(row, old[i], lines), n = judge(row, now[i], lines), set = row.held ? 'held' : 'tuned';
    [ row.corpus + ' | ' + row.what, row.corpus + ' | all' ].forEach(function(k) {
      const c = cell(set + ' | ' + k);
      c.n++; c.old[o]++; c.now[n]++;
      if ( now[i].unsure ) c.unsure++;
      if ( o === 'right' && n !== 'right' ) c.lost++;
    });
    if ( o === 'right' && n !== 'right' ) {
      const k = set + ' | ' + row.what + ' | ' + ( now[i].unsure || ( n === 'wrong' ? 'sure, another place' : 'no answer' ) );
      lost.set(k, ( lost.get(k) || 0 ) + 1);
    }
    if ( now[i].unsure ) {
      const k = set + ' | ' + now[i].unsure;
      if ( ! why.has(k) ) why.set(k, { right: 0, wrong: 0, none: 0 });
      why.get(k)[n]++;
    }
    if ( ! row.held && ( n !== 'right' || now[i].unsure ) ) misses.push({ rel: row.rel, offset: row.offset, what: row.what, name: row.name,
      old: o, now: n, unsure: now[i].unsure, got: now[i].file && now[i].file + ':' + ( now[i].line + 1 ),
      want: row.places.slice(0, 3).map(function(p) { return p.file + ':' + p.from; }) });
  });
  const p = function(v, w) { return String(v).padStart(w || 6); };
  console.log('set   | corpus | kind'.padEnd(40) + '      n |  old right  wrong   none |  new right  wrong   none | unsure  right->not');
  Array.from(table.keys()).sort().forEach(function(k) {
    const c = table.get(k);
    console.log(k.padEnd(40) + p(c.n, 7) + ' |' + p(c.old.right, 11) + p(c.old.wrong, 7) + p(c.old.none, 7) +
      ' |' + p(c.now.right, 11) + p(c.now.wrong, 7) + p(c.now.none, 7) + ' |' + p(c.unsure, 7) + p(c.lost, 12));
  });
  console.log('\nunsure rows of the new one, and what the answer then was (today\'s code):');
  Array.from(why.keys()).sort().forEach(function(k) { const c = why.get(k); console.log('  ' + k.padEnd(36) + 'right ' + c.right + '  wrong ' + c.wrong + '  none ' + c.none); });
  console.log('\nright in the old one and not in the new one:');
  Array.from(lost.keys()).sort().forEach(function(k) { console.log('  ' + k.padEnd(56) + lost.get(k)); });
  console.log('\none warm definition call, ms: median / 95th');
  [ [ 'old', old ], [ 'new', now ] ].forEach(function(a) {
    const ms = a[1].map(function(x) { return x.ms; }).sort(function(x, y) { return x - y; });
    console.log('  ' + a[0] + '  ' + ms[ms.length >> 1].toFixed(2) + ' / ' + ms[Math.floor(ms.length * 0.95)].toFixed(2));
  });
  fs.writeFileSync(path.join(outDir, 'misses.json'), JSON.stringify(misses, null, 1));
}

// ----

if ( require.main !== module ) module.exports = { boot: boot, hash: hash, inputsKey: inputsKey, record: record, liveTruth: liveTruth, judge: judge };
else {
  const argv = process.argv.slice(2);
  if ( argv[0] === '--positions' ) positions(argv[1], argv[2], +argv[3], argv[4]);
  else if ( argv[0] === '--answers' ) answers(argv[1], argv[2], argv[3], argv[4]);
  else {
    const at = argv.indexOf('--per'), per = at === -1 ? 1500 : +argv.splice(at, 2)[1];
    if ( argv.length !== 4 ) { console.error('usage: definition.js <root> <truth dir> <ref> <out dir> [--per N]'); process.exit(2); }
    const [ root, truthDir, ref, outDir ] = [ path.resolve(argv[0]), path.resolve(argv[1]), argv[2], path.resolve(argv[3]) ];
    fs.mkdirSync(outDir, { recursive: true });
    const child = function(args) { execFileSync(process.execPath, [ __filename ].concat(args), { stdio: [ 'ignore', 'inherit', fs.openSync(path.join(outDir, 'boot.log'), 'a') ], maxBuffer: 1 << 28 }); };
    const file = function(n) { return path.join(outDir, n); };
    // Kept for the next run, under names that say what they were made from.
    const truths = fs.readdirSync(truthDir).filter(function(n) { return /^truth\..*\.json$/.test(n); }).sort().map(function(n) { return path.join(truthDir, n); });
    const asked = 'positions-' + inputsKey(null, [ root, per ], truths) + '.json';
    const old   = 'old-' + inputsKey(ref, [ root, per ], truths) + '.json';
    if ( ! fs.existsSync(file(asked)) ) child([ '--positions', root, truthDir, String(per), file(asked) ]);
    console.log('positions: ' + file(asked));
    // <ref>'s server, in a folder of its own.
    if ( ! fs.existsSync(file(old)) ) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-ref-'));
      const tar = execFileSync('git', [ '-C', repo, 'archive', ref ], { maxBuffer: 1 << 28 });
      execFileSync('tar', [ '-x', '-C', dir ], { input: tar });
      child([ '--answers', root, dir, file(asked), file(old) ]);
      fs.rmSync(dir, { recursive: true, force: true });
    }
    child([ '--answers', root, repo, file(asked), file('new.json') ]);
    const load = function(n) { return JSON.parse(fs.readFileSync(file(n))); };
    score(load(asked), load(old), load('new.json'), outDir);
  }
}
