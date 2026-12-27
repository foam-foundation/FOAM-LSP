#!/usr/bin/env node
// Judges completion inside a model (keys, class ids, property types, enum and boolean values,
// name lists) of a checkout on places sampled from real model files.
//
//   node bench/keys.js <root> <checkout> <out.json> [--n 1000] [--part i/k]
//   node bench/keys.js --report <out.json>...
//
// <root> holds src/ and may hold foam3/src/. At each place the word is taken out (case A), cut to
// its first two letters (B), and also the file is cut at the cursor (C). A list is right when it
// holds the true word (its rank is the place in the list as an editor filters and sorts it),
// "lacks" when it is a list of the right sort without the word, "wrong" when it is of another
// sort, "none" when empty. Files are split into tuned and held halves by a hash of their path:
// no rule is written from a held file.
'use strict';
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const tree = require('../lib/read/tree');
const decl = require('../lib/read/declarations');

const md5  = function(s) { return crypto.createHash('md5').update(s).digest('hex'); };
const held = function(rel) { return parseInt(md5(rel).slice(0, 2), 16) % 2 === 1; };

// How many places of each sort are asked.
const QUOTA = { 'key model': 170, 'key property': 230, 'key other': 130, 'class': 230, 'type': 100, 'enum': 40, 'boolean': 50, 'name': 50, 'code spec': 50 };
const AXIOMS = { properties: 1, methods: 1, actions: 1, listeners: 1, sections: 1, messages: 1, values: 1, classes: 1 };
const CLASS_KEYS = { extends: 1, refines: 1, of: 1, view: 1, sourceModel: 1, targetModel: 1 };
const CLASS_LISTS = { requires: 1, implements: 1, mixins: 1 };
const NAME_LISTS = { exports: 1, imports: 1, tableColumns: 1, searchColumns: 1, ids: 1 };

function files(dir, out) {
  let list;
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch ( e ) { return out; }
  list.forEach(function(e) {
    const p = path.join(dir, e.name);
    if ( e.isDirectory() ) { if ( ! /^(node_modules|build|\.git|data)$/i.test(e.name) ) files(p, out); }
    else if ( /\.js$/.test(e.name) && e.name !== 'pom.js' ) out.push(p);
  });
  return out;
}

// The places of one file: { sort, at, word, expect }.
function places(text) {
  if ( text.length > 300000 || text.indexOf('foam.') === -1 ) return [];
  let parsed;
  try { parsed = tree.parse(text); } catch ( e ) { return []; }
  if ( parsed.broken ) return [];
  const out = [];
  const word = function(sort, node, expect) {
    // A string's word starts after its quote.
    const quoted = node.type === 'Literal' && typeof node.value === 'string';
    const at = node.start + ( quoted ? 1 : 0 ), len = node.end - node.start - ( quoted ? 2 : 0 );
    const written = text.slice(at, at + len);
    if ( len > 1 ) out.push({ sort: sort, at: at, word: written, expect: expect === undefined ? written : expect });
  };
  const object = function(node, sort, where) {
    const keys = decl.keys(node);
    keys.forEach(function(p, name) {
      if ( p.shorthand || p.key.type !== 'Identifier' ) return;
      word(sort, p.key);
      const v = p.value;
      const string = v.type === 'Literal' && typeof v.value === 'string';
      if ( v.type === 'Literal' && typeof v.value === 'boolean' ) word('boolean', v);
      if ( where === 'properties' && name === 'class' && string ) return word('type', v);
      if ( CLASS_KEYS[name] && string && v.value.indexOf('.') !== -1 ) word('class', v);
      if ( name === 'view' && v.type === 'ObjectExpression' ) {
        const c = decl.keys(v).get('class');
        if ( c && decl.str(c.value) && c.value.type === 'Literal' ) word('class', c.value);
      }
      if ( CLASS_LISTS[name] && where === '' ) decl.items(v).forEach(function(el) {
        if ( el.type === 'Literal' && /^[\w.]+$/.test(el.value) ) word('class', el);
      });
      if ( NAME_LISTS[name] && where === '' ) decl.items(v).forEach(function(el) {
        if ( el.type === 'Literal' && /^[\w$]+$/.test(el.value) ) word('name', el);
      });
      if ( where === 'properties' && name === 'value' && string && /^[A-Z][A-Z0-9_]*$/.test(v.value) ) {
        const c = keys.get('class'), of = keys.get('of');
        if ( c && of && /Enum$/.test(decl.str(c.value) || '') ) word('enum', v);
      }
      const inner = where === '' && ( name === 'sourceProperty' || name === 'targetProperty' ) && v.type === 'ObjectExpression';
      if ( inner ) object(v, 'key property', 'properties');
      if ( ( where === '' || name === 'classes' ) && AXIOMS[name] ) decl.items(v).forEach(function(el) {
        if ( el.type !== 'ObjectExpression' ) return;
        if ( name === 'classes' ) object(el, 'key model', '');
        else object(el, name === 'properties' ? 'key property' : 'key other', name);
      });
    });
  };
  // Enum and boolean values of an object in a function that says its class, as a view spec does.
  const inCode = function(node, code) {
    if ( code && node.type === 'ObjectExpression' ) {
      const keys = decl.keys(node), cls = keys.get('class');
      if ( cls && decl.str(cls.value) ) keys.forEach(function(p) {
        const v = p.value;
        if ( v.type === 'Literal' && ( typeof v.value === 'boolean' || /^[A-Z][A-Z0-9_]+$/.test(v.value) ) ) word('code spec', v);
      });
    }
    tree.children(node).forEach(function(c) { inCode(c, code || /Function/.test(node.type)); });
  };
  decl.calls(parsed.tree).forEach(function(c) { object(c.model, 'key model', ''); inCode(c.model, false); });
  return out;
}

function sample(root, n) {
  const real = fs.realpathSync(root);
  const all = files(path.join(real, 'src'), files(path.join(real, 'foam3', 'src'), []))
    .sort(function(a, b) { return md5(a) < md5(b) ? -1 : 1; }).slice(0, 2500);
  const by = {};
  all.forEach(function(file) {
    // A few places of a file at most, so that one long file does not fill a sort.
    const seen = {};
    places(fs.readFileSync(file, 'utf8')).sort(function(a, b) { return md5(file + a.at) < md5(file + b.at) ? -1 : 1; })
      .forEach(function(p) {
        seen[p.sort] = ( seen[p.sort] || 0 ) + 1;
        if ( seen[p.sort] > 2 ) return;
        const rel = path.relative(real, file);
        ( by[p.sort] = by[p.sort] || [] ).push(Object.assign({ file: file, rel: rel, held: held(rel), order: md5(rel + ':' + p.at) }, p));
      });
  });
  return Object.keys(QUOTA).flatMap(function(sort) {
    return ( by[sort] || [] ).sort(function(a, b) { return a.order < b.order ? -1 : 1; }).slice(0, Math.round(QUOTA[sort] * n / 900));
  }).sort(function(a, b) { return a.order < b.order ? -1 : 1; });
}

function positionAt(text, offset) {
  const before = text.slice(0, offset).split('\n');
  return { line: before.length - 1, character: before[before.length - 1].length };
}

// ---- judging ----------------------------------------------------------------------------

const subsequence = function(typed, s) {
  s = s.toLowerCase();
  let j = 0;
  for ( const c of typed.toLowerCase() ) { j = s.indexOf(c, j) + 1; if ( ! j ) return false; }
  return true;
};

const texts = function(i) {
  return [ i.label, i.insertText, i.textEdit && i.textEdit.newText ].filter(Boolean).map(function(s) { return s.replace(/:\s*$/, ''); });
};

// The sort of list an item belongs to.
function sortOf(i) {
  if ( /:\s*$/.test(i.label) ) return 'keys';
  if ( i.kind === 7 || i.label.indexOf('.') !== -1 ) return 'classes';
  if ( i.kind === 13 || i.label === 'true' || i.label === 'false' ) return 'values';
  return 'names';
}

const EXPECT = { 'key model': 'keys', 'key property': 'keys', 'key other': 'keys', 'class': 'classes', 'type': 'classes', 'enum': 'values', 'boolean': 'values', 'name': 'names', 'code spec': 'values' };

function judge(place, typed, items) {
  if ( ! items.length ) return { verdict: 'none' };
  const sorted = items.filter(function(i) { return subsequence(typed, i.filterText || i.label); })
    .map(function(i, n) { return { i: i, n: n, s: i.sortText || i.label }; })
    .sort(function(a, b) { return a.s < b.s ? -1 : a.s > b.s ? 1 : a.n - b.n; });
  const at = sorted.findIndex(function(x) { return texts(x.i).indexOf(place.expect) !== -1; });
  if ( at !== -1 ) return { verdict: 'right', rank: at + 1 };
  const count = {};
  items.forEach(function(i) { const s = sortOf(i); count[s] = ( count[s] || 0 ) + 1; });
  const most = Object.keys(count).sort(function(a, b) { return count[b] - count[a]; })[0];
  return { verdict: most === EXPECT[place.sort] ? 'lacks' : 'wrong' };
}

function run(root, checkout, out, n, part) {
  const rows = sample(root, n).filter(function(r, i) { return i % part[1] === part[0]; });
  const { serve } = require('./hover');
  const index = serve(root, path.resolve(checkout));
  const lsp = foam.parse.lsp, handlers = lsp.handlers;
  const cache = lsp.FileModelCache.create(), classifier = lsp.FileClassifier.create();
  const resolver = lsp.NameResolver.create({ index: index, cache: cache });
  const completion = handlers.CompletionHandler.create({ fileClassifier: classifier, index: index, grammar: index.getGrammar(), cache: cache, resolver: resolver });
  const member = handlers.MemberCompletionHandler.create({ fileClassifier: classifier, index: index, cache: cache, resolver: resolver });
  // As server.js asks.
  const ask = function(text, position, uri) {
    const r = member.handle(text, position, uri);
    return r && r.items.length ? r : completion.handle(text, position, uri);
  };
  const results = [];
  let file, whole;
  rows.sort(function(a, b) { return a.file < b.file ? -1 : a.file > b.file ? 1 : a.at - b.at; }).forEach(function(r) {
    if ( r.file !== file ) { file = r.file; whole = fs.readFileSync(file, 'utf8'); }
    const uri = 'file://' + r.file, rest = whole.slice(r.at + r.word.length);
    const head = whole.slice(0, r.at);
    [ [ 'A', head + rest, '' ], [ 'B', head + r.word.slice(0, 2) + rest, r.word.slice(0, 2) ], [ 'C', head + r.word.slice(0, 2), r.word.slice(0, 2) ] ]
      .forEach(function(c) {
        const position = positionAt(c[1], r.at + c[2].length);
        const t = process.hrtime.bigint();
        let got, error;
        try { got = ask(c[1], position, uri); } catch ( e ) { error = e.message; }
        const ms = Number(process.hrtime.bigint() - t) / 1e6;
        const items = got && got.items || [];
        results.push(Object.assign({ sort: r.sort, case: c[0], held: r.held, rel: r.rel, at: r.at, word: r.word, ms: ms, size: items.length, error: error,
          first: items.slice(0, 3).map(function(i) { return i.label; }) }, judge(r, c[2], items)));
      });
  });
  fs.writeFileSync(out, JSON.stringify(results));
}

// ---- report -----------------------------------------------------------------------------

function line(name, rows) {
  const count = function(f) { return rows.filter(f).length; };
  const pct = function(f) { return ( 100 * count(f) / rows.length ).toFixed(1); };
  const ms = rows.map(function(r) { return r.ms; }).sort(function(a, b) { return a - b; });
  const size = rows.map(function(r) { return r.size; }).sort(function(a, b) { return a - b; });
  const at = function(a, q) { return a[Math.min(a.length - 1, Math.floor(a.length * q))]; };
  console.log([ name.padEnd(16), String(rows.length).padStart(5),
    pct(function(r) { return r.verdict === 'right'; }).padStart(6), pct(function(r) { return r.rank <= 10; }).padStart(6),
    pct(function(r) { return r.rank <= 50; }).padStart(6), pct(function(r) { return r.verdict === 'lacks'; }).padStart(6),
    pct(function(r) { return r.verdict === 'wrong'; }).padStart(6), pct(function(r) { return r.verdict === 'none'; }).padStart(6),
    at(ms, 0.5).toFixed(1).padStart(8), at(ms, 0.95).toFixed(1).padStart(8), String(at(size, 0.5)).padStart(6),
    String(count(function(r) { return r.error; })).padStart(4) ].join(' '));
}

function report(outs) {
  const rows = outs.flatMap(function(f) { return JSON.parse(fs.readFileSync(f, 'utf8')); });
  [ false, true ].forEach(function(h) {
    console.log('\n' + ( h ? 'held' : 'tuned' ) + '\nsort/case           n  right   top10  top50  lacks  wrong   none  med ms  p95 ms   size  err');
    const half = rows.filter(function(r) { return r.held === h; });
    Object.keys(QUOTA).forEach(function(sort) {
      const of = half.filter(function(r) { return r.sort === sort; });
      if ( of.length ) line(sort, of);
    });
    [ 'A', 'B', 'C' ].forEach(function(c) { line('case ' + c, half.filter(function(r) { return r.case === c; })); });
    line('all', half);
  });
}

const argv = process.argv.slice(2);
const option = function(name, fallback) {
  const i = argv.indexOf(name);
  return i === -1 ? fallback : argv.splice(i, 2)[1];
};
if ( argv[0] === '--report' ) report(argv.slice(1));
else {
  const n = +option('--n', 1000), part = option('--part', '0/1').split('/').map(Number);
  if ( argv.length !== 3 ) { console.error('usage: keys.js <root> <checkout> <out.json> [--n N] [--part i/k]'); process.exit(2); }
  run(path.resolve(argv[0]), path.resolve(argv[1]), path.resolve(argv[2]), n, part);
  process.exit(0);
}
