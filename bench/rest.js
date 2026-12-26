#!/usr/bin/env node
/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What the outline, inlay hints, links, colours, lenses, semantic tokens, member positions,
// pom checks, class ids, file index rows and class rename answer over the .js files git
// tracks under a project and its foam3, and how long each takes.
//
//   node bench/rest.js rows   <root> <out.json> [--checkout <dir>] [--shard i/n] [--cut 300] [--only a,b]
//   node bench/rest.js rename <root> <out.json> [--checkout <dir>] [--classes 300] [--ids <rename.json>]
//   node bench/rest.js diff   <before.json,...> <after.json,...> [--show 40] [--only feature]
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

function serve(root, checkout) {
  process.env.FOAM_LSP_NO_CACHE = '1';
  process.env.FOAM_LSP_NO_WORKERS = '1';
  process.env.FOAM_LSP_NO_INFER = '1';
  process.chdir(root);
  require('./definition').boot(checkout, 'LSP');
  process.stdin.removeAllListeners('data');
  process.stdin.removeAllListeners('end');
  process.stdin.pause();
  const lsp = foam.parse.lsp, h = lsp.handlers;
  const index = globalThis.__foamLSPIndex__;
  const cache = lsp.FileModelCache.create();
  const css = lsp.CSSTokenResolver.create();
  css.loadFromRegistry();
  css.loadFromJournals();
  const resolver = lsp.NameResolver.create({ index: index, cache: cache });
  const classifier = lsp.FileClassifier.create();
  const grammar = lsp.FoamClassGrammar ? index.getGrammar() : undefined;
  const wire = function(cls, args) { return cls.create(args); };
  return {
    index: index, cache: cache, grammar: grammar,
    symbols: wire(h.SymbolHandler, { fileClassifier: classifier, cache: cache, index: index, grammar: grammar }),
    inlay:   wire(h.InlayHintHandler, { fileClassifier: classifier, cache: cache, index: index, grammar: grammar }),
    links:   wire(h.DocumentLinkHandler, { fileClassifier: classifier, index: index }),
    colours: wire(h.DocumentColorHandler, { fileClassifier: classifier, index: index, cssTokenResolver: css, cache: cache }),
    lenses:  wire(h.CodeLensHandler, { fileClassifier: classifier, index: index, cache: cache }),
    tokens:  wire(h.SemanticTokenHandler, { index: index, cache: cache, resolver: resolver, cssTokenResolver: css }),
    pom:     wire(h.PomValidator, { index: index }),
    rename:  wire(h.RenameHandler, { index: index, cache: cache })
  };
}

function files(root) {
  const real = fs.realpathSync(root);
  return [ '', 'foam3' ].flatMap(function(sub) {
    const dir = path.join(real, sub);
    if ( ! fs.existsSync(path.join(dir, '.git')) ) return [];
    return execFileSync('git', [ '-C', dir, 'ls-files', '-z', '*.js' ], { encoding: 'utf8', maxBuffer: 1 << 28 })
      .split('\0').filter(Boolean).map(function(f) { return path.join(sub, f); });
  }).sort();
}

// The same "random" numbers on every run.
function random(seed) {
  return function() { return ( seed = ( seed * 48271 ) % 2147483647 ) / 2147483647; };
}

// The comment, documentation and relationship property spans hover and member lookup ask for.
function spans(s, checkout, text) {
  if ( s.grammar && s.grammar.collectRanges ) {
    const r = s.grammar.collectRanges(text);
    return {
      quiet: r.comment.concat(r.documentation).map(function(x) { return [ x.startPos, x.endPos ]; }).sort(function(a, b) { return a[0] - b[0]; }),
      relationship: s.grammar.collectRelationshipProperties(text).map(function(x) { return [ x.side, x.startPos, x.endPos ]; })
    };
  }
  const outline = require(path.join(checkout, 'lib', 'read', 'outline'));
  return {
    quiet: outline.quietSpans(text).map(function(x) { return [ x.startPos, x.endPos ]; }),
    relationship: outline.relationshipProperties(text).map(function(x) { return [ x.side, x.startPos, x.endPos ]; })
  };
}

function rows(root, out, checkout) {
  const s = serve(root, checkout);
  const decl = require(path.join(checkout, 'lib', 'read', 'declarations'));
  const tree = require(path.join(checkout, 'lib', 'read', 'tree'));
  const real = fs.realpathSync(root);
  const cut = +opt('--cut', 0), shard = opt('--shard', '0/1').split('/').map(Number);
  let list = files(root);
  if ( cut ) {
    const next = random(7);
    list = list.map(function(f) { return [ next(), f ]; }).sort().slice(0, cut).map(function(x) { return x[1]; });
  }
  const result = {}, time = {}, failed = {};
  const only = opt('--only', '').split(',').filter(Boolean);
  const at = random(11);
  list.forEach(function(rel, n) {
    const point = at();
    if ( n % shard[1] !== shard[0] ) return;
    const file = path.join(real, rel), uri = 'file://' + file;
    let text = fs.readFileSync(file, 'utf8');
    if ( cut ) text = text.slice(0, Math.floor(text.length * point));
    const row = result[rel] = {};
    const ask = function(name, f) {
      if ( only.length && only.indexOf(name) === -1 ) return;
      const t = process.hrtime.bigint();
      try { row[name] = f(); }
      catch ( e ) { failed[name] = failed[name] || []; failed[name].push(rel + ': ' + e.message); }
      ( time[name] = time[name] || [] ).push(Number(process.hrtime.bigint() - t) / 1e6);
    };
    if ( /(^|\/)pom\.js$/.test(rel) ) {
      ask('pom', function() { return s.pom.validateEntries(text, file); });
      return;
    }
    ask('rows', function() { return s.index.modelRows_(text); });
    ask('ids', function() {
      return s.cache.getModels(uri, text).map(function(m) { return [ s.cache.getClassId(m), m.type_, m.sourceLine_ ]; });
    });
    ask('symbols', function() { return s.symbols.handle(text, uri); });
    ask('inlay',   function() { return s.inlay.handle(text, null, uri); });
    ask('links',   function() { return s.links.handle(text, uri); });
    ask('colours', function() { return s.colours.handle(text, uri); });
    ask('lenses',  function() { return s.lenses.handle(text, uri); });
    ask('tokens',  function() { return s.tokens.handle(text, uri); });
    ask('spans',   function() { return spans(s, checkout, text); });
    if ( ! cut ) ask('positions', function() {
      const out = [];
      decl.declarations(tree.parse(text).tree, text, false).forEach(function(r) {
        if ( r.gen || s.index.getFilePath(r.id) !== file ) return;
        [ [ 'p', 7 ], [ 'm', 6 ], [ 'v', 22 ], [ 'a', 24 ], [ 'l', 24 ] ].forEach(function(k) {
          ( r[k[0]] || [] ).forEach(function(member) {
            const got = s.index.getSymbolPosition(r.id, member[0], k[1]);
            out.push([ r.id, member[0], k[1], got.uri.slice(got.uri.lastIndexOf('/') + 1), got.line, got.character ]);
          });
        });
      });
      return out;
    });
  });
  fs.writeFileSync(out, JSON.stringify({ rows: result, time: time, failed: failed }));
  console.error('done', out);
}

function rename(root, out, checkout) {
  const s = serve(root, checkout);
  const ids = s.index.getAllClassIds().concat(s.index.getIndexedClassIds()).sort()
    .filter(function(id, i, all) { return all[i - 1] !== id && id.indexOf('.') !== -1; });
  const next = random(5);
  // --ids asks the classes of an earlier run again, so two checkouts are compared on the same ones.
  const asked = opt('--ids', '');
  const sample = asked ? Object.keys(JSON.parse(fs.readFileSync(asked)).rows) : ids.map(function(id) { return [ next(), id ]; }).sort().slice(0, +opt('--classes', 300))
    .map(function(x) { return x[1]; });
  const real = fs.realpathSync(root), result = {}, time = { rename: [] }, failed = {};
  sample.forEach(function(id) {
    const t = process.hrtime.bigint();
    try {
      const got = s.rename.handle(id, { line: 0, character: 0 }, id + 'Renamed');
      result[id] = { rename: got && Object.keys(got.changes).sort().flatMap(function(uri) {
        return got.changes[uri].map(function(e) {
          return [ uri.replace('file://' + real + '/', ''), e.range.start.line, e.range.start.character,
            e.range.end.line, e.range.end.character, e.newText ];
        }).sort();
      }) };
    } catch ( e ) { ( failed.rename = failed.rename || [] ).push(id + ': ' + e.message); }
    time.rename.push(Number(process.hrtime.bigint() - t) / 1e6);
  });
  fs.writeFileSync(out, JSON.stringify({ rows: result, time: time, failed: failed }));
  console.error('done', out);
}

function load(list) {
  return list.split(',').map(function(f) { return JSON.parse(fs.readFileSync(f)); }).reduce(function(all, one) {
    Object.assign(all.rows, one.rows);
    [ 'time', 'failed' ].forEach(function(k) {
      for ( const name in one[k] ) all[k][name] = ( all[k][name] || [] ).concat(one[k][name]);
    });
    return all;
  }, { rows: {}, time: {}, failed: {} });
}

// The entries of one answer, as strings: symbols with their members, tokens decoded.
function entries(name, value) {
  if ( value === undefined || value === null ) return [];
  if ( name === 'tokens' ) {
    const data = value.data || value, out = [];
    for ( let i = 0, line = 0, ch = 0 ; i < data.length ; i += 5 ) {
      ch = data[i] ? data[i + 1] : ch + data[i + 1];
      line += data[i];
      out.push(JSON.stringify([ line, ch, data[i + 2], data[i + 3], data[i + 4] ]));
    }
    return out;
  }
  if ( name === 'symbols' ) {
    return value.flatMap(function(c) {
      return [ JSON.stringify([ c.name, c.kind, c.range, c.selectionRange ]) ].concat((c.children || []).map(function(m) {
        return JSON.stringify([ c.name, m.name, m.kind, m.range, m.selectionRange ]);
      }));
    });
  }
  if ( name === 'spans' ) return value.quiet.map(JSON.stringify).concat(value.relationship.map(JSON.stringify));
  return Array.isArray(value) ? value.map(function(v) { return JSON.stringify(v); }) : [ JSON.stringify(value) ];
}

function diff(before, after) {
  const a = load(before), b = load(after), show = +opt('--show', 0), only = opt('--only', '');
  const features = {};
  for ( const rel in a.rows ) {
    const names = new Set(Object.keys(a.rows[rel]).concat(Object.keys(( b.rows[rel] || {} ))));
    names.forEach(function(name) {
      const f = features[name] = features[name] || { same: 0, removed: 0, added: 0, files: 0, samples: [] };
      const was = entries(name, a.rows[rel][name]), is = entries(name, ( b.rows[rel] || {} )[name]);
      const inIs = new Set(is), inWas = new Set(was);
      const gone = was.filter(function(x) { return ! inIs.has(x); }), came = is.filter(function(x) { return ! inWas.has(x); });
      f.same += was.length - gone.length;
      f.removed += gone.length;
      f.added += came.length;
      if ( gone.length || came.length ) { f.files++; f.samples.push([ rel, gone, came ]); }
    });
  }
  const ms = function(list) {
    if ( ! list || ! list.length ) return '-';
    const sorted = list.slice().sort(function(x, y) { return x - y; });
    const total = sorted.reduce(function(x, y) { return x + y; }, 0);
    return ( total / 1000 ).toFixed(1) + 's ' + sorted[sorted.length >> 1].toFixed(2) + '/' + sorted[Math.floor(sorted.length * .95)].toFixed(1);
  };
  console.log('feature | same | removed | added | files | before total med/p95 | after | failed before/after');
  for ( const name in features ) {
    if ( only && name !== only ) continue;
    const f = features[name];
    console.log([ name, f.same, f.removed, f.added, f.files, ms(a.time[name]), ms(b.time[name]),
      ( a.failed[name] || [] ).length + '/' + ( b.failed[name] || [] ).length ].join(' | '));
  }
  if ( ! show ) return;
  const next = random(3);
  for ( const name in features ) {
    if ( only && name !== only ) continue;
    console.log('\n## ' + name);
    features[name].samples.map(function(x) { return [ next(), x ]; }).sort().slice(0, show).forEach(function(x) {
      const [ rel, gone, came ] = x[1];
      console.log(rel + '\n  - ' + gone.slice(0, 3).join('\n  - ') + '\n  + ' + came.slice(0, 3).join('\n  + '));
    });
    console.log(( b.failed[name] || [] ).slice(0, 5).join('\n'));
  }
}

const mode = process.argv[2];
if ( mode === 'diff' ) diff(process.argv[3], process.argv[4]);
else {
  const checkout = path.resolve(opt('--checkout', path.join(__dirname, '..')));
  ( mode === 'rename' ? rename : rows )(path.resolve(process.argv[3]), path.resolve(process.argv[4]), checkout);
  process.exit(0);
}
