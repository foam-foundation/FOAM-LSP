/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Per-file facts (lib/read) keyed by content, in one file per repository and
// project folder, shared by all its worktrees: a blob sha names the same bytes wherever
// they sit, so a new worktree reads the facts of the files it has in common with the
// others and parses only the rest. The file name carries a hash of the code that extracts
// (EXTRACTORS), so a change to it starts a new store, and a hash of the repository's
// git common dir and the project's folder in it, so a prune touches only facts that
// project's worktrees can hold. One JSON line per
// entry, appended; a torn last line (two writers, a kill) is skipped on load, and each
// append starts on a new line so the torn one does not take the next entry with it.
//
// FOAM_LSP_CACHE_DIR moves it and FOAM_LSP_NO_CACHE turns it off. A submodule root (foam3
// in any worktree) uses its superproject's store. A cold run of 300 or more files
// extracts on up to 4 worker threads; a worker that exits before it answers fails the
// call. A store that cannot be written still answers.
//
// A miss is stored under the sha of the bytes read, not the manifest's, so a save in
// between cannot file new facts under the old sha. A load that finds at least twice as
// many lines as keys (cold runs at once) rewrites the store.
//
// prune(file, keep) (status --prune) keeps the keys of the live worktrees and drops any
// other store and any inference result (infer-*) unused for 7 days. A run that only reads
// touches its store's mtime.
//
// FoamIndex.diskCache_ keeps models-<repo>-<key>.json in the same folder: the classes each file
// declares, keyed by blob sha, shared by the worktrees of a repository.

var fs     = require('fs');
var os     = require('os');
var path   = require('path');
var crypto = require('crypto');
var Worker = require('worker_threads').Worker;

var reader    = require('./read');
var manifest  = require('./manifest');
var textStore = require('./textStore');

function sha12(x) { return crypto.createHash('sha1').update(x).digest('hex').slice(0, 12); }

var EXTRACTORS = [ 'read/index.js', 'read/declarations.js', 'read/tree.js', 'read/acorn/acorn.js', 'read/acorn/acorn-loose.js', 'javaTypes.js', 'jsScan.js' ];

// `repo`: the repository's git common dir, absolute.
function storeFile(repo) {
  return path.join(manifest.cacheDir(), 'facts-' + sha12(EXTRACTORS.map(function(f) { return fs.readFileSync(path.join(__dirname, f), 'utf8'); }).join('\n')) + '-' + sha12(repo) + '.jsonl');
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
  try {
    fs.writeFileSync(tmp, out.length ? out.join('\n') + '\n' : '');
    fs.renameSync(tmp, file);
  } catch ( e ) {
    try { fs.unlinkSync(tmp); } catch ( u ) { if ( u.code !== 'ENOENT' ) require('../src/logError').logLspError('fact store: could not remove ' + tmp, u); }
    throw e;
  }
}

// Below this many files a worker's start-up costs more than it saves.
var PARALLEL_FROM = 300;

// A deleted file's blob, which a partial clone may not have; left out above MAX_SIZE, as a live file is.
function readable(f) {
  try { f.bytes = manifest.blobOf(f.repo, f.sha); }
  catch ( e ) { require('../src/logError').logLspError('fact store: no blob for deleted ' + f.path, e); return false; }
  return f.bytes.length <= manifest.MAX_SIZE;
}

// [path, sha of the bytes read, facts]: the bytes are read now, so a file saved after
// the manifest listed it is kept under what was read; null for a file gone since (a
// branch switch). Runs in factWorker.js too.
function extractOne(f) {
  var buf;
  try { buf = f.deleted ? Buffer.from(f.bytes) : fs.readFileSync(f.abs); }
  catch ( e ) { if ( e.code === 'ENOENT' ) return null; throw e; }
  return [ f.path, manifest.blobSha(buf), reader.extract(f.path, buf.toString('utf8')) ];
}

// Extracts the facts of `todo` ({ path, abs } or a deleted file's { path, bytes }), on up
// to 4 worker threads when many. Resolves to { facts: [extractOne rows], workers: how
// many threads ran (0: this one) }.
function extractAll(todo) {
  var n = Math.min(4, os.cpus().length);
  if ( todo.length < PARALLEL_FROM || n < 2 ) return Promise.resolve({ facts: todo.map(extractOne), workers: 0 });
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

// The facts of every file of a manifest: from the store `file`, else extracted from the
// file and appended to it under the sha of the bytes read, which differs from the
// manifest's when the file was saved in between. Resolves to { byPath: Map path -> facts,
// hits, misses, workers }.
async function factsFor(files, file) {
  var persist = ! process.env.FOAM_LSP_NO_CACHE;
  var store   = persist ? load(file) : { map: new Map(), lines: 0 };
  var known   = store.map, loaded = known.size;
  // One file per content: identical bytes are extracted once.
  var first   = new Map();
  files.forEach(function(f) {
    var key = keyOf(f.path, f.sha);
    if ( ! known.has(key) && ! first.has(key) && ( ! f.deleted || readable(f) ) ) first.set(key, f);
  });
  var ex      = await extractAll(Array.from(first.values()));
  var made    = new Map(ex.facts.filter(Boolean).map(function(r) { return [ r[0], r ]; }));
  var fresh   = [];
  var byPath  = new Map();
  var hits = 0, misses = 0;
  files.forEach(function(f) {
    var key = keyOf(f.path, f.sha), fx = known.get(key), rep = first.get(key), r = rep && made.get(rep.path);
    // A twin of the file extracted for its bytes: its own read, if those bytes changed or went away meanwhile.
    if ( ! fx && rep && rep !== f && ( ! r || r[1] !== f.sha ) ) r = f.deleted && ! readable(f) ? null : extractOne(f);
    if ( fx ) hits++;
    else if ( r ) {
      var read = keyOf(f.path, r[1]);
      fx = known.get(read);
      if ( fx ) hits++;
      else {
        misses++;
        fx = r[2];
        known.set(read, fx);
        // How deep a file can be read depends on the thread, not on the bytes: not kept.
        if ( fx.x !== 'depth' ) fresh.push(JSON.stringify({ k: read, f: fx }));
      }
    }
    else return;   // a deleted file with no blob, or a file gone since the manifest
    byPath.set(f.path, fx);
  });
  // A cache: a store that cannot be written (read-only, another user's) still answers.
  if ( persist ) try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Cold runs at the same time each append every fact.
    if ( loaded && store.lines >= 2 * loaded ) rewrite(file, known);
    else if ( fresh.length ) fs.appendFileSync(file, '\n' + fresh.join('\n') + '\n');
    // The mtime says the store is in use, for another version's prune.
    else if ( store.lines ) { var now = new Date(); fs.utimesSync(file, now, now); }
  } catch ( e ) { require('../src/logError').logLspError('fact store: could not write ' + file, e); }
  return { byPath: byPath, hits: hits, misses: misses, workers: ex.workers };
}

// Keeps only the entries of a shared file-models cache whose sha is in `keep`. The
// mtime stays: it says when a server last used the file.
function pruneModels(file, keep) {
  var tmp = file + '.' + process.pid + '.tmp';
  try {
    var st = fs.statSync(file), saved = JSON.parse(fs.readFileSync(file, 'utf8')), n = Object.keys(saved.files).length;
    Object.keys(saved.files).forEach(function(k) { if ( ! keep.has(k.split(':')[0]) ) delete saved.files[k]; });
    if ( Object.keys(saved.files).length === n ) return;
    fs.writeFileSync(tmp, JSON.stringify(saved), { mode: 0o600 });
    fs.utimesSync(tmp, st.atime, st.mtime);
    fs.renameSync(tmp, file);
  } catch ( e ) {
    require('../src/logError').logLspError('fact store prune: skipped ' + file, e);
  }
}

// How long another store must sit unused before a prune drops it: an install at
// another version, or a repository not opened lately, may still read it.
var OLD_STORE_DAYS = 7;

// Rewrites the store `file` with only the entries whose key is in `keep` (a Set),
// once each, and deletes every other store (another repository's, another extraction
// version's, or an unnamed one from before stores were per repository) and every
// rewrite's leftover .tmp (a killed run), inference results (lib/infer/store.js)
// included, unused for OLD_STORE_DAYS. The text store (lib/textStore.js) and the shared
// file-models caches (src/FoamIndex.js diskCache_) of the same repository are cut to
// the shas in `keep`.
function prune(file, keep) {
  var dir = path.dirname(file);
  var before = fs.existsSync(file) ? fs.statSync(file).size : 0;
  var all = load(file), kept = new Map();
  // No live worktree answered (none has a usable checkout): keep everything.
  all.map.forEach(function(f, k) { if ( keep.has(k) || ! keep.size ) kept.set(k, f); });
  if ( all.lines > kept.size ) rewrite(file, kept);
  var repo   = path.basename(file).replace(/^.*-|\.jsonl$/g, '');
  var texts  = path.join(dir, 'texts-' + repo + '.bin');
  var models = 'models-' + repo + '-';
  if ( keep.size ) {
    var shas = new Set(Array.from(keep, function(k) { return k.split(':')[0]; }));
    textStore.prune(texts, shas);
    ( fs.existsSync(dir) ? fs.readdirSync(dir) : [] ).forEach(function(n) {
      if ( n.startsWith(models) && n.endsWith('.json') ) pruneModels(path.join(dir, n), shas);
    });
  }
  var cutoff = Date.now() - OLD_STORE_DAYS * 864e5;
  // A file another run renames or deletes meanwhile, or one it may not delete, is skipped.
  var removed = ( fs.existsSync(dir) ? fs.readdirSync(dir) : [] ).filter(function(n) {
    var p = path.join(dir, n);
    if ( p === file || p === texts || ! /^(facts|texts|models|infer)-[\w-]+\.(jsonl|bin|json)((\.\d+)?\.tmp)?$/.test(n) ) return false;
    try {
      if ( fs.statSync(p).mtimeMs >= cutoff ) return false;
      fs.unlinkSync(p);
      return true;
    } catch ( e ) {
      if ( e.code !== 'ENOENT' ) require('../src/logError').logLspError('fact store prune: skipped ' + p, e);
      return false;
    }
  });
  return { kept: kept.size, dropped: all.map.size - kept.size, bytesBefore: before, bytesAfter: fs.existsSync(file) ? fs.statSync(file).size : 0, oldStoresRemoved: removed.length };
}

// workerFile: the script a worker runs; a test swaps it for one that exits early.
module.exports = { factsFor: factsFor, storeFile: storeFile, keyOf: keyOf, prune: prune, extractOne: extractOne, workerFile: path.join(__dirname, 'factWorker.js') };
