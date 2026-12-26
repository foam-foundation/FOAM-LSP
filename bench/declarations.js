#!/usr/bin/env node
// Judges the declarations the worktree CLI reads from files, against another commit's
// reader and against the loaded registry.
//
//   node bench/declarations.js answers <root> <ref> [out.json]
//       every class and member of <root>: def, hierarchy, the members symbols and def
//       list, describe for every file, refs for every class, and refs of every 25th
//       member, as this checkout answers and as <ref> does. Prints, per command, how
//       many answers are the same and how many gained, lost or changed entries, and
//       writes the differing ones to out.json.
//   node bench/declarations.js registry <root> <ref>
//       boots FOAM in <root> and compares each loaded class's own members with those
//       both readers get from files: right (both), wrong (files only), none (registry
//       only), and for lines, whether the line has the name.
'use strict';
const { execFileSync } = require('child_process');
const fs   = require('fs');
const os   = require('os');
const path = require('path');

const [ mode, rootArg, ref, outFile ] = process.argv.slice(2);
if ( ! ref || ( mode !== 'answers' && mode !== 'registry' ) ) {
  console.error('usage: declarations.js answers|registry <root> <ref> [out.json]');
  process.exit(2);
}
const root = path.resolve(rootArg);
const repo = path.join(__dirname, '..');

// <ref>'s lib, in a folder of its own.
function checkout() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-ref-'));
  const tar = execFileSync('git', [ '-C', repo, 'archive', ref, 'lib', 'src/logError.js' ], { maxBuffer: 64 * 1024 * 1024 });
  execFileSync('tar', [ '-x', '-C', dir ], { input: tar });
  return dir;
}

async function open(dir) {
  process.env.FOAM_LSP_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-bench-'));
  return require(path.join(dir, 'lib', 'WorktreeIndex')).open(root);
}

// Reads each file once, and scans each text once, for both indexes.
function memoize(dirs) {
  const read = fs.readFileSync, texts = new Map();
  fs.readFileSync = function(file, enc) {
    if ( enc !== 'utf8' ) return read.apply(fs, arguments);
    if ( ! texts.has(file) ) texts.set(file, read.call(fs, file, enc));
    return texts.get(file);
  };
  const scans = new Map();
  dirs.forEach(function(dir) {
    const jsScan = require(path.join(dir, 'lib', 'jsScan')), scan = jsScan.scan;
    jsScan.scan = function(text) {
      if ( ! scans.has(text) ) scans.set(text, scan(text));
      return scans.get(text);
    };
  });
}

const lineText = new Map();
function lineAt(idx, p, line) {
  const abs = idx.abs(p);
  if ( ! lineText.has(abs) ) lineText.set(abs, fs.readFileSync(abs, 'utf8').split('\n'));
  return lineText.get(abs)[line - 1] || '';
}

// An answer as a list of entries, so two answers differ by what was gained and lost.
const flat = {
  def:       (r) => r.map((d) => [ d.symbol, d.kind, d.path + ':' + d.line ].join(' ')),
  also:      (r) => r.flatMap((d) => [ ...( d.refinedIn || [] ).map((x) => d.symbol + ' refinedIn ' + x), ...( d.alsoIn || [] ).map((x) => d.symbol + ' alsoIn ' + x) ]),
  hierarchy: (r) => r ? Object.keys(r).flatMap((k) => [].concat(r[k]).map((v) => k + ' ' + v)) : [],
  members:   (idx, id) => idx.rowsOf(id).flatMap((row) => idx.placed(row)).map((m) => [ id + '.' + m.name, m.kind, m.path + ':' + m.line ].join(' ')),
  describe:  (r) => r.models.flatMap((m) => [ 'model ' + m.id + ' ' + m.kind + ' ' + m.line + '-' + m.endLine + ' extends ' + m.extends + ' referencedBy ' + m.referencedByCount,
    ...m.members.map((x) => m.id + '.' + x.name + ' ' + x.kind + ' ' + x.line) ]).concat([ 'parseError ' + !! r.parseError ]),
  refs:      (r) => r.references.map((o) => o.path + ':' + o.line + ':' + o.col + ( o.how ? ' ' + o.how : '' ))
    .concat(( r.candidates || [] ).map((o) => 'candidate ' + o.path + ':' + o.line + ':' + o.col + ' ' + o.how))
    .concat(r.declared ? [ 'declared ' + r.declared.path + ':' + r.declared.line ] : [])
};

async function answers() {
  const refDir = checkout();
  const was = await open(refDir), now = await open(repo);
  memoize([ refDir, repo ]);
  const table = {}, diffs = [];
  const compare = function(command, question, a, b) {
    const t = table[command] || ( table[command] = { asked: 0, same: 0, gained: 0, lost: 0, changed: 0, gainedEntries: 0, lostEntries: 0 } );
    const A = new Set(a), B = new Set(b);
    const lost = [ ...A ].filter((x) => ! B.has(x)), gained = [ ...B ].filter((x) => ! A.has(x));
    t.asked++;
    t.gainedEntries += gained.length;
    t.lostEntries += lost.length;
    if ( ! lost.length && ! gained.length ) return t.same++;
    t[! lost.length ? 'gained' : ! gained.length ? 'lost' : 'changed']++;
    diffs.push({ command: command, question: question, lost: lost, gained: gained });
  };
  const ids = Array.from(new Set([ ...was.defs.keys(), ...now.defs.keys() ])).sort();
  const members = new Set();
  for ( const id of ids ) {
    const a = was.definition(id), b = now.definition(id);
    compare('def Class', id, flat.def(a), flat.def(b));
    compare('def refinedIn/alsoIn', id, flat.also(a), flat.also(b));
    compare('hierarchy', id, flat.hierarchy(was.hierarchy(id)), flat.hierarchy(now.hierarchy(id)));
    const am = was.defs.has(id) ? flat.members(was, id) : [], bm = now.defs.has(id) ? flat.members(now, id) : [];
    compare('members (symbols)', id, am, bm);
    am.concat(bm).forEach((m) => members.add(m.split(' ')[0]));
  }
  console.error('def Class.member: ' + members.size);
  const sorted = Array.from(members).sort();
  for ( const m of sorted ) compare('def Class.member', m, flat.def(was.definition(m)), flat.def(now.definition(m)));
  console.error('describe');
  for ( const f of now.files ) compare('changes (describe)', f.path, flat.describe(was.describe(f.path, 1e6)), flat.describe(now.describe(f.path, 1e6)));
  console.error('refs Class: ' + ids.length);
  for ( const id of ids ) compare('refs Class', id, flat.refs(was.references(id)), flat.refs(now.references(id)));
  console.error('refs Class.member');
  const refsOf = (idx, m) => { const r = idx.memberReferences(m); return r ? flat.refs(r) : []; };
  for ( let i = 0 ; i < sorted.length ; i += 25 ) compare('refs Class.member', sorted[i], refsOf(was, sorted[i]), refsOf(now, sorted[i]));

  console.table(table);
  console.log('files the old reader flagged:', was.broken.length, ' new:', now.broken.length);
  if ( outFile ) fs.writeFileSync(outFile, JSON.stringify({ broken: { was: was.broken, now: now.broken }, diffs: diffs }, null, 1));
}

async function registry() {
  const refDir = checkout();
  const idxs = { old: await open(refDir), new: await open(repo) };
  process.chdir(root);
  require('../test/_harness');   // boots FOAM and keeps the server's stdin handlers off

  // The registry's own members of a class, refinements' too.
  const kinds = [ [ 'property', foam.lang.Property ], [ 'method', foam.lang.Method ], [ 'action', foam.lang.Action ],
    [ 'listener', foam.lang.Listener ], [ 'constant', foam.lang.Constant ], [ 'message', foam.i18n.MessageAxiom ] ];
  const own = function(cls) {
    const out = new Set();
    cls.getOwnAxioms().forEach(function(a) {
      const k = kinds.find((k) => k[1] && k[1].isInstance(a));
      if ( k && typeof a.name === 'string' ) out.add(k[0] + ' ' + a.name);
    });
    ( Array.isArray(cls.VALUES) ? cls.VALUES : [] ).forEach((v) => { if ( v.cls_ === cls ) out.add('value ' + v.name); });
    return out;
  };
  const tally = {}, lists = {}, loaded = {};
  for ( const [ name, idx ] of Object.entries(idxs) ) {
    const t = tally[name] = { classes: 0, right: 0, wrong: 0, none: 0, lineRight: 0, lineWrong: 0, lineNone: 0 };
    lists[name] = { wrong: new Set(), none: new Set(), lineWrong: new Set() };
    for ( const [ id, def ] of idx.defs ) {
      if ( def.k.startsWith('JAVA ') || def.k === 'LIB' || def.gen ) continue;
      const cls = foam.maybeLookup(id);
      if ( ! cls || cls.id !== id || ! cls.getOwnAxioms ) continue;
      t.classes++;
      ( loaded[name] || ( loaded[name] = new Set() ) ).add(id);
      const have = own(cls), read = new Map();
      idx.rowsOf(id).forEach((row) => idx.membersOf(row).forEach((m) => read.set(m.kind + ' ' + m.name, { m: m, path: row.path })));
      have.forEach((k) => { if ( read.has(k) ) t.right++; else { t.none++; lists[name].none.add(id + ' ' + k); } });
      read.forEach((v, k) => {
        if ( ! have.has(k) ) { t.wrong++; lists[name].wrong.add(id + ' ' + k); }
        if ( ! v.m.line ) { t.lineNone++; return; }
        const text = lineAt(idx, v.path, v.m.line);
        // A message is listed by its constant name.
        if ( text.includes(v.m.name) || ( v.m.kind === 'message' && text.toUpperCase().replace(/_/g, '').includes(v.m.name.replace(/_/g, '')) ) ) t.lineRight++;
        else { t.lineWrong++; lists[name].lineWrong.add(id + ' ' + k + ' ' + v.path + ':' + v.m.line); }
      });
    }
  }
  console.table(tally);
  console.log('loaded classes only the old reader finds: ' + [ ...loaded.old ].filter((id) => ! loaded.new.has(id)).join(' '));
  for ( const kind of [ 'wrong', 'none', 'lineWrong' ] ) {
    const fresh = [ ...lists.new[kind] ].filter((x) => ! lists.old[kind].has(x));
    console.log('\n' + kind + ' with this reader only: ' + fresh.length);
    fresh.slice(0, 40).forEach((x) => console.log('  ' + x));
  }
  process.exit(0);
}

( mode === 'answers' ? answers : registry )().catch(function(e) { console.error(e); process.exit(1); });
