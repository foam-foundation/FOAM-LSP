/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Per-file facts (lib/facts.js) keyed by content, in one file per repository shared
// by all its worktrees: a blob sha names the same bytes wherever they sit, so a new
// worktree reads the facts of the files it has in common with the others and parses
// only the rest. The file name carries a hash of facts.js, so a change to the
// extraction starts a new store, and a hash of the repository's git common dir, so a
// prune touches only facts this repository's worktrees can hold. One JSON line per
// entry, appended; a torn last line (two writers, a kill) is skipped on load.

var fs     = require('fs');
var os     = require('os');
var path   = require('path');
var crypto = require('crypto');
var Worker = require('worker_threads').Worker;

var facts = require('./facts');

function sha12(x) { return crypto.createHash('sha1').update(x).digest('hex').slice(0, 12); }

// `repo`: the repository's git common dir, absolute.
function storeFile(repo) {
  var dir = process.env.FOAM_LSP_CACHE_DIR || path.join(os.homedir(), '.cache', 'foam-lsp');
  return path.join(dir, 'facts-' + sha12(fs.readFileSync(path.join(__dirname, 'facts.js'))) + '-' + sha12(repo) + '.jsonl');
}

// The extraction depends on the kind of file as well as its bytes.
function keyOf(relPath, sha) {
  return sha + ( /(^|\/)pom\.js$/.test(relPath) ? ':pom' : ':' + path.extname(relPath).slice(1) );
}

// { map: key -> facts, lines }: more lines than keys means duplicates or torn lines.
function load(file) {
  var map = new Map(), lines = 0;
  var text;
  // A store it cannot read (another user's) is answered as empty, like a missing one.
  try { text = fs.readFileSync(file, 'utf8'); }
  catch ( e ) {
    if ( e.code !== 'ENOENT' ) require('../src/logError').logLspError('fact store: could not read ' + file, e);
    return { map: map, lines: 0 };
  }
  text.split('\n').forEach(function(line) {
    if ( ! line ) return;
    lines++;
    try { var e = JSON.parse(line); map.set(e.k, e.f); } catch ( err ) { require('../src/logError').logLspError('fact store: skipped a torn line', err); }
  });
  return { map: map, lines: lines };
}

// Replaces the store with one line per entry of `map`. A line another process
// appends meanwhile is lost, and at worst parsed again: facts are re-derivable.
function rewrite(file, map) {
  var out = [], tmp = file + '.' + process.pid + '.tmp';
  map.forEach(function(f, k) { out.push(JSON.stringify({ k: k, f: f })); });
  fs.writeFileSync(tmp, out.length ? out.join('\n') + '\n' : '');
  fs.renameSync(tmp, file);
}

// Below this many files a worker's start-up costs more than it saves.
var PARALLEL_FROM = 300;

// Extracts the facts of `todo` ({ path, abs }), on up to 4 worker threads when many.
// Resolves to { facts: [[path, facts]], workers: how many threads ran (0: this one) }.
function extractAll(todo) {
  var n = Math.min(4, os.cpus().length);
  if ( todo.length < PARALLEL_FROM || n < 2 ) {
    return Promise.resolve({ facts: todo.map(function(f) { return [ f.path, facts.extract(f.path, fs.readFileSync(f.abs, 'utf8')) ]; }), workers: 0 });
  }
  var slices = [];
  for ( var i = 0 ; i < n ; i++ ) slices.push(todo.filter(function(f, j) { return j % n === i; }));
  return Promise.all(slices.map(function(s) {
    return new Promise(function(resolve, reject) {
      var w = new Worker(module.exports.workerFile, { workerData: s });
      w.once('message', function(m) { resolve(m); });
      w.once('error', reject);
      // No-op after 'message'; without it a worker that stops early leaves the promise unsettled and the CLI exits 0 with no output.
      w.once('exit', function(code) { reject(new Error('fact worker exited with ' + code + ' before it answered')); });
    });
  })).then(function(parts) { return { facts: [].concat.apply([], parts), workers: n }; });
}

// The facts of every file of a manifest: from the store `file`, else extracted from
// the file and appended to it. Resolves to { byPath: Map path -> facts, hits, misses, workers }.
async function factsFor(files, file) {
  var persist = ! process.env.FOAM_LSP_NO_CACHE;
  var store   = persist ? load(file) : { map: new Map(), lines: 0 };
  var known   = store.map, loaded = known.size;
  var keyed   = files.map(function(f) { return { f: f, key: keyOf(f.path, f.sha) }; });
  var todo    = keyed.filter(function(e) { return ! known.has(e.key); }).map(function(e) { return e.f; });
  var ex      = await extractAll(todo);
  var made    = new Map(ex.facts);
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
  // A cache: a store that cannot be written (read-only, another user's) still answers.
  if ( persist ) try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Cold runs at the same time each append every fact.
    if ( loaded && store.lines >= 2 * loaded ) rewrite(file, known);
    else if ( fresh.length ) fs.appendFileSync(file, fresh.join('\n') + '\n');
    // The mtime says the store is in use, for another version's prune.
    else if ( store.lines ) { var now = new Date(); fs.utimesSync(file, now, now); }
  } catch ( e ) { require('../src/logError').logLspError('fact store: could not write ' + file, e); }
  return { byPath: byPath, hits: files.length - todo.length, misses: todo.length, workers: ex.workers };
}

// How long another store must sit unused before a prune drops it: an install at
// another version, or a repository not opened lately, may still read it.
var OLD_STORE_DAYS = 7;

// Rewrites the store `file` with only the entries whose key is in `keep` (a Set),
// once each, and deletes every other store (another repository's, another extraction
// version's, or an unnamed one from before stores were per repository) and every
// rewrite's leftover .tmp (a killed run) unused for OLD_STORE_DAYS.
function prune(file, keep) {
  var dir = path.dirname(file);
  var before = fs.existsSync(file) ? fs.statSync(file).size : 0;
  var all = load(file), kept = new Map();
  // No live worktree answered (none has a usable checkout): keep everything.
  all.map.forEach(function(f, k) { if ( keep.has(k) || ! keep.size ) kept.set(k, f); });
  if ( all.lines > kept.size ) rewrite(file, kept);
  var cutoff = Date.now() - OLD_STORE_DAYS * 864e5;
  // A file another run renames or deletes meanwhile (its own rewrite or prune) is skipped.
  var removed = ( fs.existsSync(dir) ? fs.readdirSync(dir) : [] ).filter(function(n) {
    var p = path.join(dir, n);
    if ( p === file || ! /^facts-[\w-]+\.jsonl(\.\d+)?(\.tmp)?$/.test(n) ) return false;
    try {
      if ( fs.statSync(p).mtimeMs >= cutoff ) return false;
      fs.unlinkSync(p);
      return true;
    } catch ( e ) {
      if ( e.code !== 'ENOENT' ) throw e;
      return false;
    }
  });
  return { kept: kept.size, dropped: all.map.size - kept.size, bytesBefore: before, bytesAfter: fs.existsSync(file) ? fs.statSync(file).size : 0, oldStoresRemoved: removed.length };
}

// workerFile: the script a worker runs; a test swaps it for one that exits early.
module.exports = { factsFor: factsFor, storeFile: storeFile, keyOf: keyOf, prune: prune, workerFile: path.join(__dirname, 'factWorker.js') };
