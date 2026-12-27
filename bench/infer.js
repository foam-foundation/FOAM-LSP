#!/usr/bin/env node
// Scores the inferred receivers of `obj.name` against the classes the objects had while
// FOAM ran, and times the run. The judge is a FOAM booted from <root>: for each class the
// object had, the declaration of the name that runs, which the row's classes must lead to.
//
//   node --max-old-space-size=3072 bench/infer.js <root> <truth dir>
//
// <truth dir> is bench/definition.js's: truth.<phase>.json, { file: { offset where a name
// ends: [ 'i:<class>' | 'c:<class>' | 'x:<other>' ] } } and truth.classes.json, { class:
// [ the class and what it takes members from ] }. A third of the files are held back and
// printed apart.
'use strict';
const { execFileSync } = require('child_process');
const fs   = require('fs');
const os   = require('os');
const path = require('path');

const manifest = require('../lib/manifest');
const project  = require('../lib/infer/project');
const { hash, boot, record, liveTruth } = require('./definition');

async function sources(root) {
  const roots = require('../lib/resolveFoam')(root);
  const list  = await manifest.manifest(roots);
  return list.filter(function(f) { return ! f.deleted && /\.(js|jrl)$/.test(f.path); })
    .map(function(f) { return { rel: f.path, abs: f.abs, read: function() { return fs.readFileSync(f.abs, 'utf8'); } }; });
}

// Every `obj.name` of a source file that ran on a FOAM object.
function sitesOf(root, truthDir, list) {
  const seen = new Map();
  fs.readdirSync(truthDir).filter(function(f) { return /^truth\.(?!classes).*\.json$/.test(f); }).forEach(function(f) {
    const t = JSON.parse(fs.readFileSync(path.join(truthDir, f)));
    for ( const file in t ) for ( const end in t[file] ) {
      const rel = path.relative(root, file), key = rel + '\0' + end;
      seen.set(key, ( seen.get(key) || [] ).concat(t[file][end]));
    }
  });
  const texts = new Map(list.map(function(s) { return [ s.rel, s ]; }));
  const read = new Map(), sites = [];
  seen.forEach(function(receivers, key) {
    const [ rel, end ] = key.split('\0');
    if ( ! texts.has(rel) ) return;
    if ( ! read.has(rel) ) read.set(rel, texts.get(rel).read());
    const text = read.get(rel);
    const m = /\.\s*([\w$]+)$/.exec(text.slice(Math.max(0, +end - 80), +end));
    if ( ! m ) return;
    const name = m[1].length > 1 && m[1].endsWith('$') ? m[1].slice(0, -1) : m[1];
    const classes = [ ...new Set(receivers) ].filter(function(r) { return r[0] === 'i'; }).map(function(r) { return r.slice(2); });
    if ( ! classes.length ) return;
    const onThis = /(^|[^\w$.])this\s*\.\s*$/.test(text.slice(Math.max(0, +end - m[1].length - 40), +end - m[1].length));
    sites.push({ rel: rel, end: end, name: name, classes: classes, onThis: onThis,
      test: /(^|\/)(test|tests|demos)\/|Test\.js$/.test(rel), held: hash(rel) % 3 === 0 });
  });
  return sites;
}

// Boots FOAM and writes, for each "class name" asked, the declarations that run.
function places(root, truthDir, asked, out) {
  const records = [];
  const maker = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-judge-'));
  fs.writeFileSync(path.join(maker, 'JudgeMaker.js'),
    "exports.init = function() { [ 'loadFiles', 'java', 'js', 'web', 'genjava', 'test' ].forEach(function(f) { flags[f] = true; }); };\n");
  process.chdir(root);
  record(records);
  boot(maker, 'Judge');
  for ( let i = 0 ; i < 2 ; i++ ) for ( const k in foam.UNUSED ) { try { foam.maybeLookup(k); } catch ( e ) {} }
  const truthOf = liveTruth(records, truthDir).truthOf, answer = {};
  JSON.parse(fs.readFileSync(asked)).forEach(function(key) {
    const [ k, name ] = key.split(' ');
    let t;
    try { t = truthOf(k, name, false); } catch ( e ) {}
    if ( t && t.places.length ) answer[key] = t.places.map(function(p) { return p.file + ':' + p.from; });
  });
  fs.writeFileSync(out, JSON.stringify(answer));
  fs.rmSync(maker, { recursive: true, force: true });
  process.exit(0);
}

// 'right' when, for every class seen there, a class of the row leads to the declaration
// that runs.
function judge(site, row, live) {
  if ( ! row ) return 'none';
  const got = new Set(row.slice(1).flatMap(function(id) { return live[id + ' ' + site.name] || []; }));
  const hits = site.classes.filter(function(k) { return live[k + ' ' + site.name].some(function(p) { return got.has(p); }); }).length;
  return hits === site.classes.length ? 'right' : hits ? 'part' : 'wrong';
}

function print(label, sites, rows, live) {
  const groups = [
    [ 'other.x', function(s) { return ! s.test && ! s.onThis; } ],
    [ 'other.x, held back', function(s) { return ! s.test && ! s.onThis && s.held; } ],
    [ 'this.x', function(s) { return ! s.test && s.onThis; } ],
    [ 'test files, other.x', function(s) { return s.test && ! s.onThis; } ],
    [ 'test files, this.x', function(s) { return s.test && s.onThis; } ]
  ];
  console.log('\n' + label);
  console.log('kind'.padEnd(24) + '     n  right   part  wrong   none   right%  of answered%');
  for ( const [ name, pick ] of groups ) {
    const t = { n: 0, right: 0, part: 0, wrong: 0, none: 0 };
    for ( const s of sites ) {
      if ( ! pick(s) ) continue;
      const row = ( rows[s.rel] || {} )[s.end];
      t.n++;
      t[judge(s, row && ( label === 'guesses alone' ? ! row[0] : label !== 'sure rows' || row[0] ) ? row : null, live)]++;
    }
    const p = function(v) { return String(v).padStart(7); };
    console.log(name.padEnd(24) + p(t.n).slice(1) + p(t.right) + p(t.part) + p(t.wrong) + p(t.none) +
      p(( 100 * t.right / t.n ).toFixed(1)) + '  ' + p(( 100 * t.right / Math.max(1, t.n - t.none) ).toFixed(1)));
  }
}

async function main(root, truthDir) {
  const list = await sources(root);
  let peak = 0;
  const started = Date.now();
  const result = project.run(list, function() { peak = Math.max(peak, process.memoryUsage().rss); });
  const seconds = ( Date.now() - started ) / 1000;
  console.log('files ' + Object.keys(result.records).length + ', rounds ' + result.rounds + ', unsettled ' + result.unsettled +
    ', failed ' + result.failed + ', ' + seconds.toFixed(1) + ' s, peak rss ' + Math.round(peak / 1e6) + ' MB');
  const all = sitesOf(root, truthDir, list);
  const asked = new Set();
  all.forEach(function(s) {
    s.classes.concat(( ( result.rows[s.rel] || {} )[s.end] || [] ).slice(1)).forEach(function(k) { asked.add(k + ' ' + s.name); });
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-infer-'));
  const from = path.join(dir, 'asked.json'), to = path.join(dir, 'places.json');
  fs.writeFileSync(from, JSON.stringify([ ...asked ]));
  execFileSync(process.execPath, [ '--max-old-space-size=4096', __filename, '--places', root, truthDir, from, to ], { stdio: 'ignore' });
  const live = JSON.parse(fs.readFileSync(to));
  fs.rmSync(dir, { recursive: true, force: true });
  // Only the classes whose name FOAM says is declared in a file.
  const sites = all.filter(function(s) {
    s.classes = s.classes.filter(function(k) { return live[k + ' ' + s.name]; });
    return s.classes.length;
  });
  print('sure rows', sites, result.rows, live);
  print('guesses alone', sites, result.rows, live);
  print('sure rows and guesses', sites, result.rows, live);
  const bytes = JSON.stringify(result.rows).length;
  console.log('\nrows: ' + bytes + ' bytes as JSON');
}

const argv = process.argv.slice(2);
if ( argv[0] === '--places' ) places(argv[1], argv[2], argv[3], argv[4]);
else main(path.resolve(argv[0]), path.resolve(argv[1])).catch(function(e) { console.error(e); process.exit(1); });
