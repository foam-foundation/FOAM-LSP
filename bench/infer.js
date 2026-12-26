#!/usr/bin/env node
// Scores the inferred receivers of `obj.name` against the classes the objects had while
// FOAM ran, and times the run and one file's answer.
//
//   node --max-old-space-size=1024 bench/infer.js <root> <truth dir>
//
// <truth dir> is bench/definition.js's: truth.<phase>.json, { file: { offset where a name
// ends: [ 'i:<class>' | 'c:<class>' | 'x:<other>' ] } } and truth.classes.json, { class:
// [ the class and what it takes members from ] }. A third of the files are held back and
// printed apart.
'use strict';
const fs   = require('fs');
const path = require('path');

const manifest = require('../lib/manifest');
const project  = require('../lib/infer/project');

function hash(s) {
  let h = 0;
  for ( let i = 0 ; i < s.length ; i++ ) h = ( h * 31 + s.charCodeAt(i) ) >>> 0;
  return h;
}

async function sources(root) {
  const roots = require('../lib/resolveFoam')(root);
  const list  = await manifest.manifest(roots);
  return list.filter(function(f) { return ! f.deleted && /\.(js|jrl)$/.test(f.path); })
    .map(function(f) { return { rel: f.path, abs: f.abs, read: function() { return fs.readFileSync(f.abs, 'utf8'); } }; });
}

// Every `obj.name` of a source file that ran on a FOAM object and whose name its class has.
function sitesOf(root, truthDir, list, table) {
  const ancestors = JSON.parse(fs.readFileSync(path.join(truthDir, 'truth.classes.json')));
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
    const declaring = function(k) { return ( ancestors[k] || [ k ] ).some(function(a) { const f = table.find(a, name); return f && f.owner === a; }); };
    const classes = [ ...new Set(receivers) ].filter(function(r) { return r[0] === 'i' && declaring(r.slice(2)); }).map(function(r) { return r.slice(2); });
    if ( ! classes.length ) return;
    const onThis = /(^|[^\w$.])this\s*\.\s*$/.test(text.slice(Math.max(0, +end - m[1].length - 40), +end - m[1].length));
    sites.push({ rel: rel, end: end, name: name, classes: classes, onThis: onThis,
      test: /(^|\/)(test|tests|demos)\/|Test\.js$/.test(rel), held: hash(rel) % 3 === 0 });
  });
  return { sites: sites, ancestors: ancestors };
}

// 'right' when every class seen there is one of the answered owners or takes from one.
function judge(site, row, table, ancestors) {
  if ( ! row ) return 'none';
  const owners = row.slice(1).map(function(id) { const f = table.find(id, site.name); return f ? f.owner : id; });
  const hits = site.classes.filter(function(k) { return ( ancestors[k] || [ k ] ).some(function(a) { return owners.indexOf(a) !== -1; }); }).length;
  return hits === site.classes.length ? 'right' : hits ? 'part' : 'wrong';
}

function print(label, sites, rows, table, ancestors) {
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
      t[judge(s, row && ( label.indexOf('guess') !== -1 || row[0] ) ? row : null, table, ancestors)]++;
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
  const { sites, ancestors } = sitesOf(root, truthDir, list, result.table);
  print('sure rows', sites, result.rows, result.table, ancestors);
  print('sure rows and guesses', sites, result.rows, result.table, ancestors);
}

main(path.resolve(process.argv[2]), path.resolve(process.argv[3])).catch(function(e) { console.error(e); process.exit(1); });
