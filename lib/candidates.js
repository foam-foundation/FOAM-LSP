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
var inTurns  = require('./inTurns');

var logLspError = require('../src/logError').logLspError;

var SKIP = { node_modules: true, build: true, target: true };
// As git grep -w tells words apart.
var WORD = /[A-Za-z0-9_]+/g;

// path → { mtime, size, hashes } of the files read, and the folders whose files all were.
var facts = new Map(), read = new Set(), reading = new Map();

// Logs the folder that shuts `dir` off, once, whatever is under it.
var shut = new Set();
function tellShut(dir, e) {
  while ( ! fs.existsSync(dir) ) dir = path.dirname(dir);
  if ( ! shut.has(dir) ) logLspError('references: cannot read ' + dir, e);
  shut.add(dir);
}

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
  catch ( e ) {
    if ( e.code === 'ENOENT' || e.code === 'ENOTDIR' ) return null;
    if ( e.code !== 'EACCES' && e.code !== 'EPERM' ) throw e;
    tellShut(path.dirname(file), e);
    return null;
  }
  if ( ! st.isFile() ) return null;
  var hit = facts.get(file);
  if ( hit && hit.mtime === st.mtimeMs && hit.size === st.size ) return hit;
  var text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch ( e ) { logLspError('references: ' + file, e); return null; }
  var seen = new Set(text.match(WORD)), hashes = new Int32Array(seen.size), i = 0;
  seen.forEach(function(w) { hashes[i++] = hash(w); });
  facts.set(file, hit = { mtime: st.mtimeMs, size: st.size, hashes: hashes.sort() });
  return hit;
}

// The files git grep would search, by their real paths, or null where git does not answer.
// The tracked and the new ones are asked apart: in one call git takes several times as long.
function list(dir) {
  return Promise.all([ [ '-c' ], [ '-o', '--exclude-standard' ] ].map(function(which) {
    var args = [ '-C', dir, 'ls-files', '-z' ].concat(which, '--', '*.js', '*.java');
    return new Promise(function(resolve) {
      cp.execFile('git', args, { env: manifest.gitEnv(), maxBuffer: 1 << 28 }, function(e, out) {
        if ( e && e.code !== 128 ) logLspError('references: git ls-files in ' + dir, e);
        resolve(e ? null : out.split('\0'));
      });
    });
  })).then(function(lists) {
    if ( lists.indexOf(null) !== -1 ) return null;
    var real = fs.realpathSync(dir);
    return lists[0].concat(lists[1]).map(function(f) { return path.join(real, f); });
  });
}

// Reads the words of a folder's files, once; resolves when every one is read.
function prepare(dir) {
  if ( ! reading.has(dir) ) reading.set(dir, new Promise(setImmediate).then(async function() {
    var files = await list(dir);
    if ( ! files ) return;
    await inTurns(files, fact);
    read.add(dir);
  }).catch(function(e) { logLspError('references: cannot read ' + dir, e); }));
  return reading.get(dir);
}

// Those of the files that hold one of the words.
async function lookup(files, words) {
  var hashes = words.map(hash), out = [];
  await inTurns(files, function(file) {
    var f = fact(file);
    if ( f && hashes.some(function(h) { return has(f.hashes, h); }) ) out.push(file);
  });
  return out;
}

// The files git grep names, or null where it does not answer.
function grep(dir, words) {
  var args = [ '-C', dir, 'grep', '-l', '-z', '--untracked', '-w', '-F' ];
  words.forEach(function(w) { args.push('-e', w); });
  args.push('--', '*.js', '*.java');
  return new Promise(function(resolve) {
    cp.execFile('git', args, { env: manifest.gitEnv(), maxBuffer: 1 << 28 }, function(e, out) {
      // 1: no file matches.
      if ( e && e.code !== 1 ) {
        if ( e.code !== 128 ) logLspError('references: git grep in ' + dir, e);
        return resolve(null);
      }
      resolve(out.split('\0').filter(Boolean).map(function(f) { return path.join(dir, f); }));
    });
  });
}

// Every source file: the caller's own look for the words leaves the rest out.
function walk(dir) {
  var out = [], seen = new Set(), stack = [ dir ];
  while ( stack.length ) {
    var d = stack.pop(), entries;
    try {
      var real = fs.realpathSync(d);
      if ( seen.has(real) ) continue;
      seen.add(real);
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch ( e ) {
      logLspError('references: cannot read ' + d, e);
      continue;
    }
    entries.forEach(function(e) {
      if ( e.name.charAt(0) === '.' || SKIP[e.name] ) return;
      var p = path.join(d, e.name);
      if ( e.isDirectory() ) stack.push(p);
      else if ( /\.(js|java)$/.test(e.name) ) out.push(p);
    });
  }
  return out;
}

// What git grep names, by real paths; every source file where it does not answer, and also where `walked`.
async function search(dir, words, walked) {
  var out = [], named = await grep(dir, words);
  await inTurns(( named || [] ).concat(walked || ! named ? walk(dir) : []), function(f) {
    try { out.push(fs.realpathSync(f)); }
    catch ( e ) { if ( e.code !== 'ENOENT' ) logLspError('references: cannot read ' + f, e); }
  });
  return out;
}

// The mtime and size of the git index over a folder, null outside git, false where it may not be read.
function indexStamp(dir) {
  for ( var d = dir ; ; d = path.dirname(d) ) {
    var dot = path.join(d, '.git'), git = dot;
    try {
      var st = fs.statSync(dot, { throwIfNoEntry: false });
      if ( st ) {
        if ( ! st.isDirectory() ) git = path.resolve(d, fs.readFileSync(dot, 'utf8').replace(/^gitdir: /, '').trim());
        var index = fs.statSync(path.join(git, 'index'), { throwIfNoEntry: false });
        return index ? index.mtimeMs + ':' + index.size : null;
      }
    } catch ( e ) {
      tellShut(git, e);
      return false;
    }
    if ( d === path.dirname(d) ) return null;
  }
}

// The gitlinks under a folder, listed again only when its index changed; null where git cannot
// list them: there git grep answers without them, or for the repository around, and a walk adds what
// it finds outside the folders it skips.
var links = new Map();

function gitlinks(dir) {
  var stamp = indexStamp(dir);
  if ( ! stamp ) return Promise.resolve(stamp === false ? null : []);
  var hit = links.get(dir);
  if ( ! hit || hit.stamp !== stamp ) links.set(dir, hit = { stamp: stamp, list: new Promise(function(resolve) {
    cp.execFile('git', [ '-C', dir, 'ls-files', '-s', '-z' ], { env: manifest.gitEnv(), maxBuffer: 1 << 28 }, function(e, out) {
      // Asked again next time.
      if ( e ) { tellShut(dir, e); links.delete(dir); }
      resolve(e ? null : out.split('\0').filter(function(l) { return l.indexOf('160000 ') === 0; })
        .map(function(l) { return path.join(dir, l.slice(l.indexOf('\t') + 1)); }));
    });
  }) });
  return hit.list;
}

// The folders and their checked-out submodules, by real paths, each once, with whether to ask
// git: it does not search a submodule from the folder around it.
async function withSubmodules(dirs) {
  var out = new Map(), queue = dirs.slice();
  while ( queue.length ) {
    var dir;
    try { dir = fs.realpathSync(queue.shift()); }
    catch ( e ) { if ( e.code !== 'ENOENT' ) throw e; continue; }
    if ( out.has(dir) ) continue;
    var subs = await gitlinks(dir);
    out.set(dir, !! subs);
    ( subs || [] ).forEach(function(sub) { if ( fs.existsSync(path.join(sub, '.git')) ) queue.push(sub); });
  }
  return Array.from(out);
}

// The files by real paths; a folder is resolved once, as there are thousands of files.
function realPaths(files) {
  var real = new Map(), out = [];
  files.forEach(function(f) {
    var at = path.dirname(f);
    if ( ! real.has(at) ) {
      try { real.set(at, fs.realpathSync(at)); }
      catch ( e ) { if ( e.code !== 'ENOENT' && e.code !== 'ENOTDIR' ) tellShut(at, e); real.set(at, null); }
    }
    if ( real.get(at) !== null ) out.push(path.join(real.get(at), path.basename(f)));
  });
  return out;
}

// Resolves to the real paths, each once, sorted. Of `listed`, the files the poms name, those
// that git passes over (ignored ones, a clone that is no submodule) are added unsearched.
async function find(dirs, words, listed) {
  // A word is its own unless it holds what no word does, as `a$b`.
  var plain = words.every(function(w) { return /^\w+$/.test(w); }), named = new Set(), out = new Set();
  var folders = await withSubmodules(dirs);
  await Promise.all(folders.map(async function([ d, git ]) {
    if ( ! git ) return ( await search(d, words, true) ).forEach(function(f) { named.add(f); out.add(f); });
    var ready = plain && read.has(d);
    var both  = await Promise.all([ list(d), ready ? null : search(d, words) ]);
    var found = both[1] || ( both[0] ? await lookup(both[0], words) : await search(d, words) );
    ( both[0] || found ).forEach(function(f) { named.add(f); });
    found.forEach(function(f) { out.add(f); });
    if ( ! ready ) prepare(d);
  }));
  realPaths(listed || []).forEach(function(f) {
    if ( ! named.has(f) && folders.some(function([ d ]) { return f.indexOf(d + path.sep) === 0; }) ) out.add(f);
  });
  return Array.from(out).sort();
}

module.exports = { find: find, prepare: prepare };
