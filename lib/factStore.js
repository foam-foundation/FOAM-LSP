/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Per-file facts (lib/facts.js) keyed by content, in one file shared by every
// worktree and every checkout path: a blob sha names the same bytes wherever they
// sit, so a new worktree reads the facts of the files it has in common with the
// others and parses only the rest. The file name carries a hash of facts.js, so a
// change to the extraction starts a new store. One JSON line per entry, appended;
// a torn last line (two writers, a kill) is skipped on load.

var fs     = require('fs');
var os     = require('os');
var path   = require('path');
var crypto = require('crypto');
var Worker = require('worker_threads').Worker;

var facts = require('./facts');

function storeFile() {
  var dir = process.env.FOAM_LSP_CACHE_DIR || path.join(os.homedir(), '.cache', 'foam-lsp');
  var h   = crypto.createHash('sha1').update(fs.readFileSync(path.join(__dirname, 'facts.js'))).digest('hex').slice(0, 12);
  return path.join(dir, 'facts-' + h + '.jsonl');
}

// The extraction depends on the kind of file as well as its bytes.
function keyOf(relPath, sha) {
  return sha + ( /(^|\/)pom\.js$/.test(relPath) ? ':pom' : ':' + path.extname(relPath).slice(1) );
}

function load(file) {
  var map = new Map();
  var text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch ( e ) { if ( e.code === 'ENOENT' ) return map; throw e; }
  text.split('\n').forEach(function(line) {
    if ( ! line ) return;
    try { var e = JSON.parse(line); map.set(e.k, e.f); } catch ( err ) { require('../src/logError').logLspError('fact store: skipped a torn line', err); }
  });
  return map;
}

// Below this many files a worker's start-up costs more than it saves.
var PARALLEL_FROM = 300;

// Extracts the facts of `todo` ({ path, abs }), on up to 4 worker threads when many.
function extractAll(todo) {
  var n = Math.min(4, os.cpus().length);
  if ( todo.length < PARALLEL_FROM || n < 2 ) {
    return Promise.resolve(todo.map(function(f) { return [ f.path, facts.extract(f.path, fs.readFileSync(f.abs, 'utf8')) ]; }));
  }
  var slices = [];
  for ( var i = 0 ; i < n ; i++ ) slices.push(todo.filter(function(f, j) { return j % n === i; }));
  return Promise.all(slices.map(function(s) {
    return new Promise(function(resolve, reject) {
      var w = new Worker(path.join(__dirname, 'factWorker.js'), { workerData: s });
      w.once('message', function(m) { resolve(m); });
      w.once('error', reject);
    });
  })).then(function(parts) { return [].concat.apply([], parts); });
}

// The facts of every file of a manifest: from the store, else extracted from the
// file and appended to it. Resolves to { byPath: Map path -> facts, hits, misses }.
async function factsFor(files) {
  var persist = ! process.env.FOAM_LSP_NO_CACHE;
  var file    = storeFile();
  var known   = persist ? load(file) : new Map();
  var keyed   = files.map(function(f) { return { f: f, key: keyOf(f.path, f.sha) }; });
  var todo    = keyed.filter(function(e) { return ! known.has(e.key); }).map(function(e) { return e.f; });
  var made    = new Map(await extractAll(todo));
  var fresh   = [];
  var byPath  = new Map();
  keyed.forEach(function(e) {
    var fx = known.get(e.key);
    if ( ! fx ) {
      fx = made.get(e.f.path);
      known.set(e.key, fx);
      fresh.push(JSON.stringify({ k: e.key, f: fx }));
    }
    byPath.set(e.f.path, fx);
  });
  if ( persist && fresh.length ) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, fresh.join('\n') + '\n');
  }
  return { byPath: byPath, hits: files.length - todo.length, misses: todo.length };
}

// Rewrites the store with only the entries whose key is in `keep` (a Set), and
// deletes the stores of older extraction versions. Facts are re-derivable, so a line
// another process appends during the rewrite is at worst parsed again.
function prune(keep) {
  var file = storeFile(), dir = path.dirname(file);
  var before = fs.existsSync(file) ? fs.statSync(file).size : 0;
  var all = load(file), kept = [];
  all.forEach(function(f, k) { if ( keep.has(k) ) kept.push(JSON.stringify({ k: k, f: f })); });
  if ( kept.length < all.size ) {
    fs.writeFileSync(file + '.tmp', kept.length ? kept.join('\n') + '\n' : '');
    fs.renameSync(file + '.tmp', file);
  }
  var removed = fs.readdirSync(dir).filter(function(n) { return /^facts-\w+\.jsonl$/.test(n) && path.join(dir, n) !== file; });
  removed.forEach(function(n) { fs.unlinkSync(path.join(dir, n)); });
  return { kept: kept.length, dropped: all.size - kept.length, bytesBefore: before, bytesAfter: fs.existsSync(file) ? fs.statSync(file).size : 0, oldStoresRemoved: removed.length };
}

module.exports = { factsFor: factsFor, storeFile: storeFile, keyOf: keyOf, prune: prune };
