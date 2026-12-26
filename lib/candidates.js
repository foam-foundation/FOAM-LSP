/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The .js and .java files of the roots that hold one of some words: what find references
// binds. The first question of a folder asks git grep; the words of every file are then
// read once, in turns, so that later questions only look at what changed. Where git does
// not answer, the folders are walked.

var cp       = require('child_process');
var fs       = require('fs');
var path     = require('path');
var manifest = require('./manifest');

var logLspError = require('../src/logError').logLspError;

var SKIP = { node_modules: true, build: true, target: true };
// What one turn of the loop may take before other requests are served.
var SLICE_MS = 15;
// As git grep -w tells words apart.
var WORD = /[A-Za-z0-9_]+/g;

// path → { mtime, size, hashes } of the files read, and the folders whose files all were.
var facts = new Map(), read = new Set(), reading = new Map();

function hash(word) {
  var h = 0x811c9dc5;
  for ( var i = 0 ; i < word.length ; i++ ) h = Math.imul(h ^ word.charCodeAt(i), 0x01000193);
  return h | 0;
}

function has(sorted, h) {
  var lo = 0, hi = sorted.length - 1;
  while ( lo <= hi ) {
    var mid = ( lo + hi ) >> 1;
    if ( sorted[mid] === h ) return true;
    if ( sorted[mid] < h ) lo = mid + 1; else hi = mid - 1;
  }
  return false;
}

// The file's fact, read again when its time or size changed; null for what git grep skips.
function fact(file) {
  var st;
  try { st = fs.lstatSync(file); }
  catch ( e ) { if ( e.code !== 'ENOENT' && e.code !== 'ENOTDIR' ) throw e; return null; }
  if ( ! st.isFile() ) return null;
  var hit = facts.get(file);
  if ( hit && hit.mtime === st.mtimeMs && hit.size === st.size ) return hit;
  var text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch ( e ) { if ( e.code !== 'ENOENT' ) logLspError('references: ' + file, e); return null; }
  var seen = new Set(text.match(WORD)), hashes = new Int32Array(seen.size), i = 0;
  seen.forEach(function(w) { hashes[i++] = hash(w); });
  facts.set(file, hit = { mtime: st.mtimeMs, size: st.size, hashes: hashes.sort() });
  return hit;
}

// `one` of each, in turns that let other requests through.
async function sliced(list, one) {
  var start = Date.now();
  for ( var i = 0 ; i < list.length ; i++ ) {
    one(list[i]);
    if ( Date.now() - start < SLICE_MS ) continue;
    await new Promise(setImmediate);
    start = Date.now();
  }
}

// The files git grep would search, by their real paths, or null where git does not answer.
// The tracked and the new ones are asked apart: in one call git takes several times as long.
function list(dir) {
  return Promise.all([ [ '-c' ], [ '-o', '--exclude-standard' ] ].map(function(which) {
    var args = [ '-C', dir, 'ls-files', '-z' ].concat(which, '--', '*.js', '*.java');
    return new Promise(function(resolve) {
      cp.execFile('git', args, { env: manifest.gitEnv(), maxBuffer: 1 << 28 }, function(e, out) {
        if ( e && e.code !== 128 ) logLspError('references: git ls-files in ' + dir, e);
        resolve(e ? null : out.split('\0').filter(Boolean));
      });
    });
  })).then(function(lists) {
    if ( ! lists[0] || ! lists[1] ) return null;
    var real = fs.realpathSync(dir);
    return lists[0].concat(lists[1]).map(function(f) { return path.join(real, f); });
  });
}

// Reads the words of a folder's files, once; resolves when every one is read.
function prepare(dir) {
  if ( ! reading.has(dir) ) reading.set(dir, new Promise(setImmediate).then(async function() {
    var files = await list(dir);
    if ( ! files ) return;
    await sliced(files, fact);
    read.add(dir);
  }).catch(function(e) { logLspError('references: cannot read ' + dir, e); }));
  return reading.get(dir);
}

// The files of a read folder that hold one of the words, or null where git does not answer.
async function lookup(dir, words) {
  var files = await list(dir);
  if ( ! files ) return null;
  var hashes = words.map(hash), out = [];
  await sliced(files, function(file) {
    var f = fact(file);
    if ( f && hashes.some(function(h) { return has(f.hashes, h); }) ) out.push(file);
  });
  return out;
}

function grep(dir, words) {
  var args = [ '-C', dir, 'grep', '-l', '-z', '--untracked', '-w', '-F' ];
  words.forEach(function(w) { args.push('-e', w); });
  args.push('--', '*.js', '*.java');
  return new Promise(function(resolve) {
    cp.execFile('git', args, { env: manifest.gitEnv(), maxBuffer: 1 << 28 }, function(e, out) {
      // 1: no file matches.
      if ( e && e.code !== 1 ) {
        if ( e.code !== 128 ) logLspError('references: git grep in ' + dir, e);
        return resolve(walk(dir));
      }
      resolve(out.split('\0').filter(Boolean).map(function(f) { return path.join(dir, f); }));
    });
  });
}

// Every source file: the caller's own look for the words leaves the rest out.
function walk(dir) {
  var out = [], seen = new Set(), stack = [ dir ];
  while ( stack.length ) {
    var d = stack.pop(), real = fs.realpathSync(d);
    if ( seen.has(real) ) continue;
    seen.add(real);
    fs.readdirSync(d, { withFileTypes: true }).forEach(function(e) {
      if ( e.name.charAt(0) === '.' || SKIP[e.name] ) return;
      var p = path.join(d, e.name);
      if ( e.isDirectory() ) stack.push(p);
      else if ( /\.(js|java)$/.test(e.name) ) out.push(p);
    });
  }
  return out;
}

// What git grep names, by real paths.
function search(dir, words) {
  return grep(dir, words).then(function(files) {
    var out = [];
    return sliced(files, function(f) {
      try { out.push(fs.realpathSync(f)); }
      catch ( e ) { if ( e.code !== 'ENOENT' ) throw e; }
    }).then(function() { return out; });
  });
}

// Resolves to the real paths, each once, sorted.
function find(dirs, words) {
  // A word is its own unless it holds what no word does, as `a$b`.
  var plain = words.every(function(w) { return /^\w+$/.test(w); });
  return Promise.all(dirs.map(async function(d) {
    if ( plain && read.has(d) ) {
      var found = await lookup(d, words);
      if ( found ) return found;
    }
    var out = await search(d, words);
    prepare(d);
    return out;
  })).then(function(lists) {
    return Array.from(new Set([].concat.apply([], lists))).sort();
  });
}

module.exports = { find: find, prepare: prepare };
