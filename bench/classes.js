#!/usr/bin/env node
/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Judges the answers about classes (type hierarchy, implementation, definition by name,
// symbol search) against what every .js and .java file under <root>/src and
// <root>/foam3/src declares. That truth comes from the server's own reader
// (lib/read/declarations): a class the reader misses is missing on both sides, so
// the scores do not show it.
//
//   node bench/classes.js <root> [<mismatches.json>] [<checkout>]
'use strict';
const fs   = require('fs');
const path = require('path');
const { boot } = require('./definition');

const repo     = path.join(__dirname, '..');
const root     = fs.realpathSync(process.argv[2]);
const out      = process.argv[3] && path.resolve(process.argv[3]);
const checkout = path.resolve(process.argv[4] || repo);

// ---- truth ------------------------------------------------------------------------------

function walk(dir, files) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch ( e ) { return files; }
  for ( const e of entries ) {
    if ( e.name === 'node_modules' || e.name[0] === '.' ) continue;
    const f = path.join(dir, e.name);
    if ( e.isDirectory() ) walk(f, files);
    else if ( e.isFile() && /\.(js|java)$/.test(e.name) ) files.push(f);
  }
  return files;
}

function truth() {
  const tree = require(path.join(repo, 'lib', 'read', 'tree'));
  const decl = require(path.join(repo, 'lib', 'read', 'declarations'));
  const javaTypes = require(path.join(repo, 'lib', 'javaTypes'));
  const files = Array.from(new Set([ root, path.join(root, 'foam3') ].flatMap(function(r) { return walk(path.join(r, 'src'), []); })));
  const classes = new Map(), refines = [], javas = [];
  const get = function(id) {
    let c = classes.get(id);
    if ( ! c ) classes.set(id, c = { id: id, files: new Set(), ext: new Set(), impl: new Set(), kind: null, model: false });
    return c;
  };
  for ( const file of files ) {
    const text = fs.readFileSync(file, 'utf8');
    if ( file.endsWith('.java') ) { javas.push([ file, javaTypes(text) ]); continue; }
    if ( ! /foam\.[A-Z]/.test(text) ) continue;
    let rows;
    try { rows = decl.declarations(tree.parse(text).tree, text); } catch ( e ) { console.error('unread', file, e.message); continue; }
    for ( const r of rows ) {
      if ( r.refines ) { refines.push([ file, r ]); continue; }
      if ( ! r.id || r.k === 'LIB' ) continue;
      const c = get(r.id);
      c.model = true; c.kind = r.k; c.files.add(file);
      if ( r.ext ) c.ext.add(r.ext);
      ( r.impl || [] ).forEach(function(i) { c.impl.add(i); });
    }
  }
  const full = function(n) { return n.indexOf('.') === -1 && classes.has('foam.lang.' + n) ? 'foam.lang.' + n : n; };
  for ( const [ file, r ] of refines ) {
    const c = classes.get(full(r.refines));
    if ( c ) ( r.impl || [] ).forEach(function(i) { c.impl.add(i); });
  }
  // A hand-written java type that also has a model keeps the model's place.
  const javaIds = new Set();
  javas.forEach(function(j) { j[1].types.concat(j[1].members).forEach(function(t) { javaIds.add(t.id); }); });
  for ( const [ file, parsed ] of javas ) {
    for ( const t of parsed.types.concat(parsed.members) ) {
      const c = get(t.id);
      if ( c.model ) continue;
      c.java = true; c.kind = t.kind === 'interface' ? 'INTERFACE' : t.kind === 'enum' ? 'ENUM' : 'CLASS'; c.files.add(file);
    }
  }
  const links = [];   // [ child, parent, 'extends'|'implements' ]
  for ( const [ file, parsed ] of javas ) {
    for ( const s of parsed.supers ) {
      let name = s.name;
      const head = name.split('.')[0], rest = name.slice(head.length);
      const outer = s.of.split('.').slice(0, -1).map(function(_, i, a) { return a.slice(0, a.length - i).join('.'); });
      const scope = outer.concat(parsed.package, parsed.wild).find(function(p) { return p && ( classes.has(p + '.' + head) || javaIds.has(p + '.' + head) ); });
      if ( scope ) name = scope + '.' + head + rest;
      if ( classes.has(name) || javaIds.has(name) ) links.push([ s.of, name, s.clause ]);
    }
  }
  const DEFAULT = { ENUM: 'foam.lang.AbstractEnum', INTERFACE: 'foam.lang.AbstractInterface', RELATIONSHIP: 'foam.lang.FObject' };
  for ( const c of classes.values() ) {
    if ( ! c.model ) continue;
    const ext = c.ext.size ? Array.from(c.ext, full) : c.id === 'foam.lang.FObject' ? [] : [ DEFAULT[c.kind] || ( c.kind === 'CLASS' ? 'foam.lang.FObject' : null ) ].filter(Boolean);
    ext.forEach(function(p) { links.push([ c.id, p, 'extends' ]); });
    c.impl.forEach(function(p) { links.push([ c.id, full(p), 'implements' ]); });
  }
  const up = new Map(), down = new Map(), impls = new Map();
  const add = function(m, k, v) { ( m.get(k) || m.set(k, new Set()).get(k) ).add(v); };
  for ( const [ child, parent, how ] of links ) {
    add(down, parent, child);
    if ( how === 'extends' ) add(up, child, parent);
    else add(impls, parent, child);
  }
  return { classes, up, down, impls, files: files.length };
}

function chain(t, id) {
  const seen = new Set(), queue = [ id ];
  while ( queue.length ) {
    const at = queue.shift();
    if ( at === 'foam.lang.FObject' ) continue;
    for ( const p of t.up.get(at) || [] ) if ( p !== id && ! seen.has(p) ) { seen.add(p); queue.push(p); }
  }
  return seen;
}

// ---- answers ----------------------------------------------------------------------------

const t = truth();
process.chdir(root);
const bootStart = Date.now();
boot(checkout, 'LSP');
process.stdin.removeAllListeners('data');
process.stdin.removeAllListeners('end');
process.stdin.pause();
const index = globalThis.__foamLSPIndex__;
const booted = Date.now() - bootStart;
// Before any question, so that a lookup that builds a class does not change the split.
const loaded = new Set(Array.from(t.classes.keys()).filter(function(id) { return foam.isRegistered(id); }));

const hierarchy = foam.parse.lsp.handlers.TypeHierarchyHandler.create({ index: index });
const implementation = foam.parse.lsp.handlers.ImplementationHandler.create({ index: index });
const symbols = foam.parse.lsp.handlers.WorkspaceSymbolHandler.create({ index: index });

const real = function(uri) { const f = uri.replace('file://', ''); try { return fs.realpathSync(f); } catch ( e ) { return f; } };
const scanned = new Set(), byShort = new Map();
for ( const c of t.classes.values() ) {
  c.files.forEach(function(f) { scanned.add(f); });
  const short = c.id.slice(c.id.lastIndexOf('.') + 1);
  ( byShort.get(short) || byShort.set(short, []).get(short) ).push(c);
}

const QUESTIONS = [ 'supertypes', 'subtypes', 'implementation', 'definition by id', 'definition by name', 'symbol search' ];
const scores = {}, times = {}, wrongs = [];
function score(q, c, expected, got) {
  const missing = Array.from(expected).filter(function(x) { return ! got.has(x); });
  const extra = Array.from(got).filter(function(x) { return ! expected.has(x); });
  const set = loaded.has(c.id) ? 'loaded' : 'not loaded';
  const s = scores[q + '|' + set] || ( scores[q + '|' + set] = { n: 0, right: 0, missing: 0, wrong: 0 } );
  s.n++;
  if ( extra.length ) s.wrong++; else if ( missing.length ) s.missing++; else { s.right++; return; }
  wrongs.push({ q: q, set: set, id: c.id, file: Array.from(c.files)[0], missing: missing.slice(0, 5), extra: extra.slice(0, 5) });
}
function timed(q, f) {
  const at = process.hrtime.bigint();
  let got;
  try { got = f(); } catch ( e ) { got = null; wrongs.push({ q: q, threw: e.message }); }
  ( times[q] || ( times[q] = [] ) ).push(Number(process.hrtime.bigint() - at) / 1e6);
  return got;
}

const ask = Array.from(t.classes.values()).sort(function(a, b) { return a.id < b.id ? -1 : 1; });
for ( const c of ask ) {
  const item = { data: { classId: c.id } };
  // What the truth does not scan (the server's own classes, junctions FOAM makes) is not judged.
  const detail = function(r) { return new Set(( r || [] ).map(function(i) { return i.detail; }).filter(function(id) { return t.classes.has(id); })); };
  score('supertypes', c, chain(t, c.id), detail(timed('supertypes', function() { return hierarchy.supertypes(item); })));
  // A class with no file (one FOAM makes) is not listed, so it is not asked for.
  const known = function(set) { return new Set(Array.from(set || []).filter(function(id) { return t.classes.has(id); })); };
  score('subtypes', c, known(t.down.get(c.id)), detail(timed('subtypes', function() { return hierarchy.subtypes(item); })));

  // Implementation answers places: the files of the classes meant.
  const meant = known(c.kind === 'INTERFACE' ? t.impls.get(c.id) : t.down.get(c.id));
  const places = new Set((timed('implementation', function() { return implementation.locationsForClassId(c.id); }) || []).map(function(l) { return real(l.uri); }).filter(function(f) { return scanned.has(f); }));
  const expected = new Set();
  for ( const id of meant ) {
    const files = Array.from(t.classes.get(id).files);
    expected.add(files.find(function(f) { return places.has(f); }) || files[0]);
  }
  score('implementation', c, expected, places);

  const define = function(q, name, classes) {
    const info = timed(q, function() { return index.resolveSymbol(name); });
    const got = new Set(info ? ( info.all || info.javaOnly || [ info ] ).map(function(a) { return real(a.uri); }) : []);
    const want = new Set();
    for ( const k of classes ) {
      const files = Array.from(k.files);
      want.add(files.find(function(f) { return got.has(f); }) || files[0]);
      files.forEach(function(f) { if ( got.has(f) ) want.add(f); });
    }
    score(q, c, want, got);
  };
  define('definition by id', c.id, [ c ]);
}
// One question for each short name.
for ( const [ short, classes ] of byShort ) {
  const c = classes[0];
  const info = timed('definition by name', function() { return index.resolveSymbol(short); });
  const got = new Set(info ? ( info.all || info.javaOnly || [ info ] ).map(function(a) { return real(a.uri); }) : []);
  const want = new Set();
  for ( const k of classes ) {
    const files = Array.from(k.files);
    want.add(files.find(function(f) { return got.has(f); }) || files[0]);
    files.forEach(function(f) { if ( got.has(f) ) want.add(f); });
  }
  score('definition by name', c, want, got);
  const hits = timed('symbol search', function() { return symbols.handle(short); }) || [];
  for ( const k of classes ) {
    const hit = hits.filter(function(h) { return h.containerName === k.id && h.name === short && [ 5, 10, 11 ].indexOf(h.kind) !== -1; });
    const at = hit.length ? real(hit[0].location.uri) : null;
    score('symbol search', k, new Set([ at && k.files.has(at) ? at : Array.from(k.files)[0] ]), new Set(at ? [ at ] : []));
  }
}

const pct = function(a, b) { return b ? ( 100 * a / b ).toFixed(1) + '%' : '-'; };
const lines = [ t.files + ' files, ' + t.classes.size + ' classes, ' + loaded.size + ' loaded, boot ' + ( booted / 1000 ).toFixed(1) + ' s',
  '| question | set | n | right | missing | wrong |', '|---|---|---|---|---|---|' ];
for ( const q of QUESTIONS ) for ( const set of [ 'loaded', 'not loaded' ] ) {
  const s = scores[q + '|' + set];
  if ( s ) lines.push('| ' + [ q, set, s.n, pct(s.right, s.n), pct(s.missing, s.n), pct(s.wrong, s.n) ].join(' | ') + ' |');
}
lines.push('', '| question | median ms | 95th ms | first ms | total s |', '|---|---|---|---|---|');
for ( const q in times ) {
  const s = times[q].slice().sort(function(a, b) { return a - b; });
  lines.push('| ' + [ q, s[s.length >> 1].toFixed(2), s[Math.floor(s.length * 0.95)].toFixed(2), times[q][0].toFixed(0),
    ( s.reduce(function(a, b) { return a + b; }, 0) / 1000 ).toFixed(1) ].join(' | ') + ' |');
}
process.stdout.write(lines.join('\n') + '\n');
if ( out ) fs.writeFileSync(out, JSON.stringify(wrongs));
process.exit(0);
