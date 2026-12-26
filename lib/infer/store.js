/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The result of a run on disk, shared by the sessions of one worktree: `rows` answers
// for unchanged files; `facts` is read only when a file has changed. Both carry the key
// of what the run read, and are replaced by rename, facts first. A lock file lets one
// run at a time on the machine.

var fs       = require('fs');
var path     = require('path');
var crypto   = require('crypto');
var manifest = require('../manifest');

var logLspError = require('../../src/logError').logLspError;

function sha(text) { return crypto.createHash('sha1').update(text).digest('hex'); }

// Changes with the code that makes a result.
var version_;
function version() {
  if ( ! version_ ) {
    var files = [ __dirname, path.join(__dirname, '..', 'read') ].flatMap(function(dir) {
      return fs.readdirSync(dir).filter(function(f) { return f.endsWith('.js'); }).sort().map(function(f) { return path.join(dir, f); });
    }).concat(path.join(__dirname, '..', 'memberOrder.js'));
    version_ = sha(files.map(function(f) { return fs.readFileSync(f, 'utf8'); }).join('\0'));
  }
  return version_;
}

// `files`: rel -> blob sha.
function keyOf(files) {
  return sha(Object.keys(files).sort().map(function(rel) { return rel + ' ' + files[rel]; }).join('\n'));
}

function fileOf(root, part) {
  return path.join(manifest.cacheDir(), 'infer-' + sha(fs.realpathSync(root)).slice(0, 12) + '-' + part + '.json');
}

// When the result of `root` was last written, else 0.
function age(root) {
  var st;
  try { st = fs.statSync(fileOf(root, 'rows'), { throwIfNoEntry: false }); }
  catch ( e ) { if ( e.code !== 'ENOENT' ) logLspError('infer: ' + root, e); }
  return st ? st.mtimeMs : 0;
}

// The time of a result says it is in use, for a prune (lib/factStore.js). Once a day at
// most: to another session on this worktree a new time means a new result.
function touch(root) {
  var now = new Date();
  if ( now - age(root) < 864e5 ) return;
  [ 'rows', 'facts' ].forEach(function(part) {
    try { fs.utimesSync(fileOf(root, part), now, now); }
    catch ( e ) { if ( e.code !== 'ENOENT' ) logLspError('infer: cannot touch the result of ' + root, e); }
  });
}

// The stored part, or null when there is none or other code wrote it.
function read(root, part) {
  var file = fileOf(root, part), data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch ( e ) {
    if ( e.code !== 'ENOENT' ) logLspError('infer: could not read ' + file, e);
    return null;
  }
  return data && data.version === version() ? data : null;
}

function write(root, part, data) {
  var file = fileOf(root, part), tmp = file + '.' + process.pid + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(tmp, JSON.stringify(Object.assign({ version: version() }, data)), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch ( e ) { return e.code === 'EPERM'; }
}

// One lock for the runs of a machine, and one, `name` 'compare', for its comparisons.
function lockFile(name) { return path.join(manifest.cacheDir(), 'infer' + ( name ? '-' + name : '' ) + '.lock'); }

// Whether a live process holds the lock in `file`.
function held(name) {
  var file = lockFile(name), by = null;
  try { by = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch ( e ) {
    if ( e.code === 'ENOENT' ) return false;
    // Being written this instant, unless it has been so for a while.
    var st = fs.statSync(file, { throwIfNoEntry: false });
    return !! st && Date.now() - st.mtimeMs < 5000;
  }
  return !! by && alive(by.pid) && by.until > Date.now();
}

// True when this process now holds the lock; `ms` is how long it may.
function lock(ms, name) {
  var file = lockFile(name), mine = JSON.stringify({ pid: process.pid, until: Date.now() + ms });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for ( var i = 0 ; i < 2 ; i++ ) {
    try { fs.writeFileSync(file, mine, { flag: 'wx' }); return true; }
    catch ( e ) { if ( e.code !== 'EEXIST' ) throw e; }
    if ( held(name) ) return false;
    fs.rmSync(file, { force: true });
  }
  return false;
}

function unlock(name) {
  var file = lockFile(name);
  try {
    if ( JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid ) fs.rmSync(file);
  } catch ( e ) {
    if ( e.code !== 'ENOENT' ) logLspError('infer: could not release ' + file, e);
  }
}

module.exports = { age: age, touch: touch, read: read, write: write, lock: lock, unlock: unlock, held: held, keyOf: keyOf, fileOf: fileOf, lockFile: lockFile, version: version };
