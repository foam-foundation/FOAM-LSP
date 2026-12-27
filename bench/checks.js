#!/usr/bin/env node
/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What the diagnostics say over every .js file git tracks under a project and its foam3, how
// long each file takes, and which injected mistakes they catch.
//
//   node bench/checks.js rows   <root> <out.json> [--checkout <dir>] [--shard i/n]
//   node bench/checks.js inject <root> <out.json> [--checkout <dir>] [--models 300]
//   node bench/checks.js diff   <before.json,...> <after.json,...> [--show 40]
//   node bench/checks.js time   <rows.json,...>
//
// --checkout is the FOAM-LSP to measure, this one by default.
'use strict';
const { execFileSync } = require('child_process');
const fs   = require('fs');
const path = require('path');

function opt(name, def) {
  const i = process.argv.indexOf(name);
  return i === -1 ? def : process.argv[i + 1];
}

// ---- the handlers, wired as server.js wires them --------------------------------------

function handlers(root, checkout) {
  process.chdir(root);
  require('./definition').boot(checkout, 'LSP');
  process.stdin.removeAllListeners('data');
  process.stdin.removeAllListeners('end');
  process.stdin.pause();
  const lsp = foam.parse.lsp;
  const index = globalThis.__foamLSPIndex__;
  const cache = lsp.FileModelCache.create();
  const css = lsp.CSSTokenResolver.create();
  css.loadFromRegistry();
  css.loadFromJournals();
  const i18n = lsp.handlers.I18nHandler.create({ index: index, cache: cache });
  i18n.targetLanguages = [ 'fr' ];
  i18n.translationReady = true;
  const config = require(path.join(checkout, 'src', 'FeatureConfig')).load({ initOptions: { features: { 'diagnostics.typing': true } } });
  const classifier = lsp.FileClassifier.create();
  return lsp.handlers.DiagnosticsHandler.create({ fileClassifier: classifier, index: index, cache: cache,
    cssTokenResolver: css, i18nHandler: i18n, featureConfig: config });
}

function files(root) {
  const real = fs.realpathSync(root);
  return [ '', 'foam3' ].flatMap(function(sub) {
    const dir = path.join(real, sub);
    if ( ! fs.existsSync(path.join(dir, '.git')) ) return [];
    return execFileSync('git', [ '-C', dir, 'ls-files', '-z', '*.js' ], { encoding: 'utf8', maxBuffer: 1 << 28 })
      .split('\0').filter(Boolean).map(function(f) { return path.join(sub, f); });
  }).filter(function(f) { return path.basename(f) !== 'pom.js'; }).sort();
}

function rowsOf(diag, text, uri, rel) {
  return diag.handle(text, uri).map(function(d) {
    return { file: rel, line: d.range.start.line + 1, col: d.range.start.character,
      len: d.range.end.character - d.range.start.character, severity: d.severity, code: d.code || '', message: d.message };
  });
}

function rows(root, out, checkout) {
  const shard = opt('--shard', '0/1').split('/').map(Number);
  const list = files(root).filter(function(f, i) { return i % shard[1] === shard[0]; });
  const diag = handlers(root, checkout);
  const result = { rows: [], times: [], failed: [] };
  for ( const rel of list ) {
    const abs = path.resolve(rel);
    let text;
    try { text = fs.readFileSync(abs, 'utf8'); } catch ( e ) { continue; }
    if ( diag.fileClassifier.classify('file://' + abs, text) !== 'class' ) continue;
    const t = process.hrtime.bigint();
    try { result.rows.push(...rowsOf(diag, text, 'file://' + abs, rel)); }
    catch ( e ) { result.failed.push({ file: rel, error: e.message }); }
    result.times.push([ rel, Number(process.hrtime.bigint() - t) / 1e6 ]);
  }
  fs.writeFileSync(out, JSON.stringify(result));
  console.error('files ' + result.times.length + ', rows ' + result.rows.length + ', failed ' + result.failed.length);
}

// ---- injected mistakes ----------------------------------------------------------------

// Each kind: what it changes in one model, as { at, end, text } or null where the model has
// no place for it.
function mistakes(checkout) {
  const decl = require(path.join(checkout, 'lib', 'read', 'declarations'));
  const prop = function(obj, key) { const p = obj && obj.type === 'ObjectExpression' && decl.keys(obj).get(key); return p && p.value; };
  const misspell = function(n) {
    return n && n.type === 'Literal' && typeof n.value === 'string' && /^[\w.]+$/.test(n.value) ? { at: n.end - 1, end: n.end - 1, text: 'Qz' } : null;
  };
  const listItem = function(model, key) { return decl.items(prop(model, key)).find(function(e) { return misspell(e); }); };
  const objects = function(model) { return decl.items(prop(model, 'properties')).filter(function(e) { return e.type === 'ObjectExpression'; }); };
  const propValue = function(model, key) {
    for ( const p of objects(model) ) { const v = prop(p, key); if ( misspell(v) ) return v; }
    return null;
  };
  const addKey = function(model, src) { return { at: model.start + 1, end: model.start + 1, text: '\n  ' + src + ',' }; };
  const addEntry = function(model, key, src) {
    const list = prop(model, key);
    if ( ! list ) return addKey(model, key + ': [ ' + src + ' ]');
    return list.type === 'ArrayExpression' ? { at: list.start + 1, end: list.start + 1, text: '\n    ' + src + ',\n' } : null;
  };
  const without = function(model, key, src) { return prop(model, key) ? null : addKey(model, key + ': ' + src); };
  const method = function(body) { return function(m) { return addEntry(m, 'methods', 'function qzMethod() { ' + body + ' }'); }; };
  const javaCode = function(model) {
    for ( const e of decl.items(prop(model, 'methods')) ) {
      const v = prop(e, 'javaCode');
      if ( v && v.type === 'TemplateLiteral' ) return v;
    }
    return null;
  };
  const inJava = function(src) { return function(m) { const v = javaCode(m); return v && { at: v.start + 1, end: v.start + 1, text: src + '\n' }; }; };
  // A getter in Java outside the methods: in the model's own javaCode, and in a property's.
  const inModelJava = function(model) {
    const v = prop(model, 'javaCode');
    return v && v.type === 'TemplateLiteral' ?
      ( { at: v.start + 1, end: v.start + 1, text: '\n  void qzModel() { getQzNope(); }\n' } ) :
      ( without(model, 'javaCode', '`\n  void qzModel() { getQzNope(); }\n  `') );
  };
  const inPropertyJava = function(model) {
    return ( addEntry(model, 'properties', "{ class: 'String', name: 'qzJava', javaPostSet: `getQzNope();` }") );
  };
  return {
    'java getter in model code':    inModelJava,
    'java getter in property code': inPropertyJava,
    'class in extends':       function(m) { return misspell(prop(m, 'extends')); },
    'class in requires':      function(m) { const e = listItem(m, 'requires'); return e && misspell(e); },
    'class in implements':    function(m) { const e = listItem(m, 'implements'); return e && misspell(e); },
    'class in of':            function(m) { const v = propValue(m, 'of'); return v && misspell(v); },
    'class in property class': function(m) { const v = propValue(m, 'class'); return v && misspell(v); },
    'double-quoted class':    function(m) { const v = prop(m, 'extends'); return v && v.type === 'Literal' && { at: v.start, end: v.end, text: '"' + v.value + '"' }; },
    'unknown table column':   function(m) { return without(m, 'tableColumns', "[ 'qzNope' ]"); },
    'unknown search column':  function(m) { return without(m, 'searchColumns', "[ 'qzNope' ]"); },
    'unknown expression arg': function(m) { return addEntry(m, 'properties', "{ class: 'String', name: 'qzExpr', expression: function(qzNope) { return qzNope; } }"); },
    'unknown key in model':   function(m) { return addKey(m, "qzKey: 'x'"); },
    'unknown key in create':  method("foam.core.ruler.Rule.create({ qzNope: 1 });"),
    'string for a number':    method("foam.core.ruler.Rule.create({ priority: 'high' });"),
    'string for a boolean':   method("foam.core.ruler.Rule.create({ enabled: 'yes' });"),
    'unknown enum value':     method("foam.core.ruler.Rule.create({ operation: 'QZ_NOPE' });"),
    'unknown member of this': method('this.qzNope();'),
    'hardcoded add string':   method("this.add('Hardcoded words here');"),
    'wrong java package':     function(m) { return addEntry(m, 'javaImports', "'foam.nanos.logger.Logger'"); },
    'unknown java getter':    inJava('getQzNope();'),
    'unknown java setter':    inJava('setQzNope(1);'),
    'missing java import':    inJava('QzMissing qz = new QzMissing();'),
    'unknown css token':      function(m) { return without(m, 'css', '`\n    ^ { color: $qzNope; }\n  `'); },
    'raw css colour':         function(m) { return without(m, 'css', '`\n    ^ { color: #123456; }\n  `'); },
    'css missing semicolon':  function(m) { return without(m, 'css', '`\n    ^ { color: red\n      margin: 0 }\n  `'); },
    'unused css class':       function(m) { return without(m, 'css', '`\n    ^qzUnused { margin: 0; }\n  `'); },
    'message with no french': function(m) { return without(m, 'messages', "[ { name: 'QZ', message: 'Some words', messageMap: {} } ]"); },
    'property with no class': function(m) { return addEntry(m, 'properties', "{ name: 'qzUntyped' }"); },
    'untyped method args':    function(m) { return addEntry(m, 'methods', 'function qzArgs(a, b) {}'); },
    'untyped import':         function(m) { return addEntry(m, 'imports', "'qzImport'"); }
  };
}

function inject(root, out, checkout) {
  const want = Number(opt('--models', '300'));
  const list = files(root);
  const tree = require(path.join(checkout, 'lib', 'read', 'tree'));
  const decl = require(path.join(checkout, 'lib', 'read', 'declarations'));
  const diag = handlers(root, checkout);
  const kinds = mistakes(checkout);
  const result = { caught: {}, missed: [], models: 0, broken: {} };
  const step = Math.max(1, Math.floor(list.length / ( want * 1.3 )));
  const key = function(r) { return r.code + '|' + r.message; };
  for ( let i = 0 ; i < list.length && result.models < want ; i += step ) {
    const rel = list[i], abs = path.resolve(rel), uri = 'file://' + abs;
    let text;
    try { text = fs.readFileSync(abs, 'utf8'); } catch ( e ) { continue; }
    if ( diag.fileClassifier.classify(uri, text) !== 'class' ) continue;
    const parsed = tree.parse(text);
    const call = decl.calls(parsed.tree)[0];
    if ( parsed.broken || ! call || call.type !== 'CLASS' || ! decl.idOf(call.type, decl.keys(call.model)) || decl.keys(call.model).get('refines') ) continue;
    result.models++;
    const base = new Map();
    for ( const r of rowsOf(diag, text, uri, rel) ) base.set(key(r), ( base.get(key(r)) || 0 ) + 1);
    Object.keys(kinds).forEach(function(kind, k) {
      const edit = kinds[kind](call.model);
      if ( ! edit ) return;
      let changed = text.slice(0, edit.at) + edit.text + text.slice(edit.end);
      // Every third model is judged with a syntax error after its end, as a file being typed has.
      const broken = result.models % 3 === 0;
      if ( broken ) changed += '\nfoam.CLASS({ name: ';
      const first = changed.slice(0, edit.at).split('\n').length;
      const last = first + edit.text.split('\n').length - 1;
      const left = new Map(base);
      const fresh = rowsOf(diag, changed, uri, rel).filter(function(r) {
        const n = left.get(key(r));
        if ( n ) { left.set(key(r), n - 1); return false; }
        return true;
      });
      const hit = fresh.some(function(r) { return r.line >= first && r.line <= last; });
      const c = result.caught[kind] || ( result.caught[kind] = [ 0, 0 ] );
      c[1]++;
      if ( hit ) c[0]++; else result.missed.push({ kind: kind, file: rel, line: first, broken: broken,
        elsewhere: fresh.slice(0, 3).map(function(r) { return r.line + ' ' + r.message; }) });
    });
  }
  fs.writeFileSync(out, JSON.stringify(result, null, 1));
  console.error('models ' + result.models);
  for ( const kind in result.caught ) console.error(kind.padEnd(28) + result.caught[kind].join(' / '));
}

// ---- reports ---------------------------------------------------------------------------

function load(list) {
  const all = { rows: [], times: [], failed: [] };
  for ( const f of list.split(',') ) {
    const r = JSON.parse(fs.readFileSync(f));
    for ( const k in all ) for ( const x of r[k] ) all[k].push(x);
  }
  return all;
}

// A row's message with its names taken out, to group rows.
function kindOf(r) { return r.code || r.message.replace(/'[^']*'|"[^"]*"/g, "'*'").replace(/ (on|not found on) [\w.]+$/, ' $1 *'); }

function diff(before, after) {
  const show = Number(opt('--show', '40'));
  const a = load(before), b = load(after);
  const key = function(r) { return [ r.file, r.line, r.col, r.code, r.message ].join('|'); };
  const count = new Map();
  for ( const r of a.rows ) count.set(key(r), ( count.get(key(r)) || 0 ) + 1);
  const added = b.rows.filter(function(r) {
    const n = count.get(key(r));
    if ( n ) { count.set(key(r), n - 1); return false; }
    return true;
  });
  const gone = a.rows.filter(function(r) {
    const n = count.get(key(r));
    if ( n ) { count.set(key(r), n - 1); return true; }
    return false;
  });
  console.log('before ' + a.rows.length + ', after ' + b.rows.length + ', gone ' + gone.length + ', new ' + added.length);
  for ( const [ name, list ] of [ [ 'GONE', gone ], [ 'NEW', added ] ] ) {
    const by = new Map();
    for ( const r of list ) by.set(kindOf(r), ( by.get(kindOf(r)) || [] ).concat(r));
    for ( const [ kind, rs ] of by ) {
      console.log('\n' + name + ' ' + rs.length + '  ' + kind);
      const step = Math.max(1, Math.floor(rs.length / show));
      for ( let i = 0 ; i < rs.length && i < show * step ; i += step ) console.log('  ' + rs[i].file + ':' + rs[i].line + ':' + rs[i].col + '  ' + rs[i].message.slice(0, 110));
    }
  }
}

function time(list) {
  const r = load(list);
  const ms = r.times.map(function(t) { return t[1]; }).sort(function(a, b) { return a - b; });
  const at = function(q) { return ms[Math.floor(q * ( ms.length - 1 ))].toFixed(1); };
  console.log('files ' + ms.length + ', median ' + at(0.5) + ' ms, p95 ' + at(0.95) + ' ms, max ' + at(1) + ' ms, total ' +
    ( ms.reduce(function(a, b) { return a + b; }, 0) / 1000 ).toFixed(1) + ' s, rows ' + r.rows.length + ', failed ' + r.failed.length);
  const by = new Map();
  for ( const x of r.rows ) by.set(kindOf(x), ( by.get(kindOf(x)) || 0 ) + 1);
  for ( const [ kind, n ] of Array.from(by).sort(function(a, b) { return b[1] - a[1]; }) ) console.log(String(n).padStart(6) + '  ' + kind.slice(0, 100));
}

const [ , , mode, a, b ] = process.argv;
const checkout = path.resolve(opt('--checkout', path.join(__dirname, '..')));
// The paths are resolved before the chdir into the project.
if ( mode === 'rows' ) rows(path.resolve(a), path.resolve(b), checkout);
else if ( mode === 'inject' ) inject(path.resolve(a), path.resolve(b), checkout);
else if ( mode === 'diff' ) diff(a, b);
else time(a);
if ( mode === 'rows' || mode === 'inject' ) process.exit(0);
