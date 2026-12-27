#!/usr/bin/env node
// Judges find references of this checkout against another commit's, asked by symbol, on the
// positions of bench/definition.js and bench/java.js turned round: every recorded place that
// means the symbol must be in the answer, and none that means another class's member of the
// same name may be.
//
//   node bench/references.js <root> <definition positions.json> <java root> <java positions.json> <ref> <out dir> [--per 300] [--held]
//
// The files that are held back are scored only with --held. <ref>'s answers are kept in <out dir>.
'use strict';
const { execFileSync } = require('child_process');
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { hash } = require('./definition');
const { serve, load } = require('./hover');

const repo = path.join(__dirname, '..');
const COMMON = [ 'id', 'name', 'put', 'find', 'label', 'data' ];
const lower = function(s) { return s.charAt(0).toLowerCase() + s.slice(1); };

// ---- the symbols asked about, and the places that mean them or another --------------------

function sample(root, corpus, positions, per, out) {
  const index = serve(root, repo);
  const world = foam.parse.lsp.World.create({ index: index });
  world.memo = new Map();
  const written = new Map();
  const classesOf = function(row) {
    if ( corpus === 'java' ) return [ row.owners[0].replace(/\.Builder$/, '') ].concat(row.owners.slice(1));
    return row.places.map(function(p) {
      if ( ! written.has(p.file) ) written.set(p.file, world.readText(fs.readFileSync(p.file, 'utf8')).models);
      const m = written.get(p.file).find(function(m) { return Math.abs(m.line + 1 - p.from) <= 1; });
      return m && ( m.refines || m.id );
    }).filter(Boolean);
  };
  // A getter, a slot and FOO_BAR stand for their property.
  const memberOf = function(cls, name) {
    name = name.replace(/\$$/, '');
    const m = world.member(cls, name);
    if ( m.state === 'yes' ) return m.name;
    const acc = /^(?:get|set|is|has|clear)([A-Z]\w*)$/.exec(name);
    if ( acc ) for ( const n of [ lower(acc[1]), acc[1] ] ) if ( world.member(cls, n).state === 'yes' ) return n;
    return name;
  };
  const symbols = new Map(), places = [];
  load(corpus, root, positions).forEach(function(row) {
    let classes = Array.from(new Set(classesOf(row))).filter(function(c) { return world.classId(c); });
    if ( ! classes.length || corpus === 'java' && row.what.startsWith('JDK') ) return;
    const isClass = corpus === 'java' ? row.kind === 'T' : row.places.every(function(p) { return ! p.name; });
    const written = row.places && row.places[0].name || row.name;
    const member = isClass ? null : memberOf(classes[0], written);
    // The classes that declare what the recorded ones have.
    if ( ! isClass ) classes = Array.from(new Set(classes.map(function(c) {
      const m = world.member(c, member);
      return m.state === 'yes' ? m.owner : c;
    })));
    const name = member || classes[0].slice(classes[0].lastIndexOf('.') + 1);
    places.push({ path: row.path, at: row.at, name: name, isClass: isClass, classes: classes, held: /held/.test(row.set), what: row.what });
    if ( classes.length === 1 ) symbols.set(classes[0] + ' ' + ( member || '' ), { id: classes[0], member: member, name: name });
  });
  const all = Array.from(symbols.keys()).sort(function(a, b) { return hash('s' + a) - hash('s' + b); }).map(function(k) { return symbols.get(k); });
  const classes = all.filter(function(s) { return ! s.member; }).slice(0, per >> 2);
  const members = all.filter(function(s) { return s.member && COMMON.indexOf(s.member) === -1; }).slice(0, per - ( per >> 2 ));
  const common = COMMON.map(function(n) { return all.find(function(s) { return s.member === n; }); }).filter(Boolean)
    .map(function(s) { return Object.assign({ common: true }, s); });
  const asked = classes.concat(members, common);
  // One declares the member over the other's.
  const related = function(a, b) {
    return world.sources(a).some(function(s) { return s.id === b; }) || world.sources(b).some(function(s) { return s.id === a; });
  };
  asked.forEach(function(s) {
    s.truth = []; s.other = [];
    places.forEach(function(p) {
      if ( p.name !== s.name || p.isClass !== ! s.member ) return;
      const row = { path: p.path, at: p.at, held: p.held, what: p.what };
      if ( p.classes.indexOf(s.id) === -1 ) {
        row.related = !! s.member && p.classes.some(function(c) { return related(c, s.id); });
        row.classes = p.classes;
        s.other.push(row);
      } else if ( p.classes.length === 1 ) s.truth.push(row);
    });
  });
  fs.writeFileSync(out, JSON.stringify(asked));
  process.exit(0);
}

// ---- answers ------------------------------------------------------------------------------

async function answers(root, checkout, symbols, out) {
  const index = serve(root, checkout);
  const cache = foam.parse.lsp.FileModelCache.create();
  const handler = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index, cache: cache });
  let infer = null, ask;
  if ( fs.existsSync(path.join(checkout, 'src', 'References.js')) ) {
    const binder = foam.parse.lsp.Binder.create({ index: index });
    binder.infer = infer = require(path.join(checkout, 'lib', 'infer', 'client'))({ root: globalThis.__foamLSPRoots__.project });
    // Its children do not keep this process alive.
    const waiting = setInterval(function() {}, 1000);
    await infer.start();
    await infer.idle();
    clearInterval(waiting);
    handler.references = foam.parse.lsp.References.create({ index: index, binder: binder });
    ask = async function(s) { return handler.referencesFor({ id: s.id, member: s.member || undefined }, { unsure: true }); };
  } else {
    // What foam/byName answers.
    ask = async function(s) {
      const locations = s.member && handler.memberReferencesForClassId(s.id, s.member) || handler.referencesForClassId(s.id);
      return { locations: locations, unsure: [] };
    };
  }
  const result = [];
  let rss = 0;
  const startRss = process.memoryUsage().rss;
  const asked = JSON.parse(fs.readFileSync(symbols));
  const realpaths = new Map();
  const row = function(l) {
    const p = l.uri ? decodeURIComponent(l.uri.replace(/^file:\/\//, '')) : l.path;
    if ( ! realpaths.has(p) ) { try { realpaths.set(p, fs.realpathSync(p)); } catch ( e ) { realpaths.set(p, p); } }
    return [ realpaths.get(p), l.range.start.line, l.range.start.character, l.range.end.line === l.range.start.line ? l.range.end.character : 1e9 ];
  };
  for ( const s of asked ) {
    const a = {};
    try {
      let t = process.hrtime.bigint();
      let got = await ask(s);
      a.first = Number(process.hrtime.bigint() - t) / 1e6;
      t = process.hrtime.bigint();
      got = await ask(s);
      a.warm = Number(process.hrtime.bigint() - t) / 1e6;
      a.rows = got.locations.map(row);
      a.unsure = got.unsure.map(row);
    } catch ( e ) { a.error = e.stack; a.rows = []; a.unsure = []; }
    result.push(a);
    rss = Math.max(rss, process.memoryUsage().rss);
  }
  if ( infer ) infer.stop();
  fs.writeFileSync(out, JSON.stringify({ rows: result, rss: rss, startRss: startRss }));
  process.exit(0);
}

// ---- score --------------------------------------------------------------------------------

const lineStarts = new Map();
function lineCol(file, at) {
  if ( ! lineStarts.has(file) ) {
    const text = fs.readFileSync(file, 'utf8'), starts = [ 0 ];
    for ( let i = text.indexOf('\n') ; i !== -1 ; i = text.indexOf('\n', i + 1) ) starts.push(i + 1);
    lineStarts.set(file, starts);
  }
  const starts = lineStarts.get(file);
  let lo = 0, hi = starts.length - 1;
  while ( lo < hi ) { const mid = ( lo + hi + 1 ) >> 1; if ( starts[mid] <= at ) lo = mid; else hi = mid - 1; }
  return [ lo, at - starts[lo] ];
}

function report(outDir, corpora, held) {
  const pct = function(a, b) { return b ? ( 100 * a / b ).toFixed(1) + '%' : '-'; };
  const misses = [];
  for ( const which of [ 'old', 'new' ] ) {
    const t = {}, times = { first: [], warm: [] };
    let count = 0, unsure = 0, errors = 0, rss = 0;
    corpora.forEach(function(corpus) {
      const asked = JSON.parse(fs.readFileSync(path.join(outDir, corpus + '.symbols.json')));
      const got = JSON.parse(fs.readFileSync(path.join(outDir, corpus + '.' + which + '.json')));
      rss = Math.max(rss, got.rss);
      asked.forEach(function(s, i) {
        const a = got.rows[i];
        const index = function(rows) {
          const m = new Map();
          rows.forEach(function(r) { const k = r[0] + ':' + r[1]; if ( ! m.has(k) ) m.set(k, []); m.get(k).push(r); });
          return m;
        };
        const sure = index(a.rows), loose = index(a.unsure);
        const has = function(m, p) {
          const lc = lineCol(p.path, p.at);
          return ( m.get(p.path + ':' + lc[0]) || [] ).some(function(r) { return r[2] <= lc[1] && lc[1] <= r[3]; });
        };
        count += a.rows.length; unsure += a.unsure.length; errors += a.error ? 1 : 0;
        if ( a.first !== undefined ) { times.first.push([ a.first, s ]); times.warm.push([ a.warm, s ]); }
        const add = function(p, k, n) {
          const key = corpus + ( p.held ? ' held' : ' tuned' ) + ' ' + ( s.member ? 'member' : 'class' );
          const c = t[key] = t[key] || { truth: 0, found: 0, inUnsure: 0, other: 0, wrong: 0, wrongRelated: 0 };
          c[k] += n;
        };
        s.truth.forEach(function(p) {
          if ( p.held && ! held ) return;
          add(p, 'truth', 1);
          if ( has(sure, p) ) add(p, 'found', 1);
          else {
            if ( has(loose, p) ) add(p, 'inUnsure', 1);
            if ( which === 'new' && ! p.held ) misses.push({ kind: has(loose, p) ? 'unsure' : 'missing', id: s.id, member: s.member, path: p.path, at: p.at, what: p.what });
          }
        });
        s.other.forEach(function(p) {
          if ( p.held && ! held ) return;
          add(p, 'other', 1);
          if ( ! has(sure, p) ) return;
          add(p, p.related ? 'wrongRelated' : 'wrong', 1);
          if ( which === 'new' && ! p.held ) misses.push({ kind: p.related ? 'wrong related' : 'wrong', id: s.id, member: s.member, path: p.path, at: p.at, what: p.what, means: p.classes });
        });
      });
    });
    console.log('\n' + which + ': ' + count + ' answers, ' + unsure + ' unsure, ' + errors + ' errors, peak rss ' + ( rss / 1e6 ).toFixed(0) + ' MB');
    console.log('set'.padEnd(24) + 'places  found (recall)   unsure  others  wrong  override/overridden');
    Object.keys(t).sort().forEach(function(k) {
      const c = t[k];
      console.log(k.padEnd(24) + String(c.truth).padStart(6) + String(c.found).padStart(7) + pct(c.found, c.truth).padStart(8) +
        String(c.inUnsure).padStart(9) + String(c.other).padStart(8) + String(c.wrong).padStart(7) + String(c.wrongRelated).padStart(8));
    });
    Object.keys(times).forEach(function(k) {
      const ms = times[k].map(function(x) { return x[0]; }).sort(function(a, b) { return a - b; });
      const common = times[k].filter(function(x) { return x[1].common; }).map(function(x) { return x[1].member + ' ' + x[0].toFixed(0); });
      console.log(k + ' ms: median ' + ms[ms.length >> 1].toFixed(1) + ', 95th ' + ms[Math.floor(ms.length * 0.95)].toFixed(0) +
        ', max ' + ms[ms.length - 1].toFixed(0) + '; common: ' + common.join(', '));
    });
  }
  fs.writeFileSync(path.join(outDir, 'misses.json'), JSON.stringify(misses, null, 1));
}

// ----

const argv = process.argv.slice(2);
if ( argv[0] === '--sample' ) sample(argv[1], argv[2], argv[3], +argv[4], argv[5]);
else if ( argv[0] === '--answers' ) answers(argv[1], argv[2], argv[3], argv[4]);
else (function() {
  const held = argv.indexOf('--held') !== -1;
  if ( held ) argv.splice(argv.indexOf('--held'), 1);
  const p = argv.indexOf('--per');
  const per = p === -1 ? 300 : +argv.splice(p, 2)[1];
  if ( argv.length !== 6 ) { console.error('usage: references.js <root> <definition positions.json> <java root> <java positions.json> <ref> <out dir> [--per 300] [--held]'); process.exit(2); }
  const [ jsRoot, jsPositions, javaRoot, javaPositions ] = argv.slice(0, 4).map(function(a) { return path.resolve(a); });
  const ref = argv[4], outDir = path.resolve(argv[5]);
  const file = function(n) { return path.join(outDir, n); };
  fs.mkdirSync(outDir, { recursive: true });
  const log = fs.openSync(file('boot.log'), 'a');
  const child = function(args) { execFileSync(process.execPath, [ '--max-old-space-size=3000', __filename ].concat(args), { stdio: [ 'ignore', 'inherit', log ] }); };
  const corpora = [ [ 'js', jsRoot, jsPositions, per - ( per / 3 | 0 ) ], [ 'java', javaRoot, javaPositions, per / 3 | 0 ] ];
  corpora.forEach(function(c) {
    if ( ! fs.existsSync(file(c[0] + '.symbols.json')) ) child([ '--sample', c[1], c[0], c[2], c[3], file(c[0] + '.symbols.json') ]);
  });
  if ( ! fs.existsSync(file('java.old.json')) ) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-ref-'));
    execFileSync('tar', [ '-x', '-C', dir ], { input: execFileSync('git', [ '-C', repo, 'archive', ref ], { maxBuffer: 1 << 28 }) });
    corpora.forEach(function(c) { child([ '--answers', c[1], dir, file(c[0] + '.symbols.json'), file(c[0] + '.old.json') ]); });
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if ( fs.existsSync(path.join(repo, 'src', 'References.js')) ) {
    corpora.forEach(function(c) { child([ '--answers', c[1], repo, file(c[0] + '.symbols.json'), file(c[0] + '.new.json') ]); });
  } else corpora.forEach(function(c) { fs.copyFileSync(file(c[0] + '.old.json'), file(c[0] + '.new.json')); });
  report(outDir, [ 'js', 'java' ], held);
})();
