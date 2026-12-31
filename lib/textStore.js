/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Source texts by git blob sha, in one file per repository and project folder,
// shared by all its worktrees, so that a boot opens one file instead of thousands.
// lib/manifest.js says which sha each path holds; a sha the file lacks comes from
// one `git cat-file --batch`. A text is kept only when it hashes to its sha, and served only when
// the file on disk has its length and has not changed since the manifest was
// taken; anything else is read from disk by the caller.
// The file is "<index bytes>\n", a JSON index of sha -> [ offset, length ], then
// the texts. It is replaced by rename, never appended to.
//
// bin/lsp-start.js serves fs.readFileSync from it while the server boots, then puts fs
// back; helper processes do not load it. The test run writes a snapshot its child
// processes read through test/servedTexts.js. A dirty or filtered file, a symlink, no
// git, or a git that takes over 15 s means the disk is read. Git runs without GIT_*
// variables. Only its owner may read the file.

var fs       = require('fs');
var path     = require('path');
var cp       = require('child_process');
var crypto   = require('crypto');
var manifest = require('./manifest');

// services.jrl: the server reads all of them as it starts.
var SOURCE    = /\.(js|java)$|(^|\/)services\.jrl$/;
// Above this the file is started over; `prune` in lib/factStore.js compacts it before that.
var MAX_STORE = 512 * 1024 * 1024;
// A git that has not answered by then (a dead network folder) must not hold up the start.
var MAX_WAIT_MS = 15000;
// How long before the manifest a file must have last changed: covers filesystems
// with coarse timestamps.
var SETTLED_MS = 1000;
// A write takes seconds: a tmp file this old has no writer left.
var ABANDONED_MS = 3600 * 1000;

function log(msg, e) { require('../src/logError').logLspError('text store: ' + msg, e); }

function storeFile(repo) {
  return path.join(manifest.cacheDir(), 'texts-' + crypto.createHash('sha1').update(repo).digest('hex').slice(0, 12) + '.bin');
}

// A damaged store, and a `git replace`d object, give other bytes than the sha says.
function keep(map, sha, b) {
  if ( manifest.blobSha(b) !== sha ) return 0;
  map.set(sha, b);
  return 1;
}

function readAt(fd, at, len) {
  var b = Buffer.allocUnsafe(len);
  return b.subarray(0, fs.readSync(fd, b, 0, len, at));
}

// The stored texts of the shas in `opt_wanted`, or all of them. Read one by one,
// so a process holds its own worktree's texts, not every worktree's.
function load(file, opt_wanted) {
  var map = new Map(), fd;
  try {
    fd = fs.openSync(file, 'r');
    if ( fs.fstatSync(fd).size > MAX_STORE ) return map;
    var head = readAt(fd, 0, 16).toString('latin1'), nl = head.indexOf('\n');
    var base = nl + 1 + Number(head.slice(0, nl));
    var idx  = JSON.parse(readAt(fd, nl + 1, base - nl - 1).toString('latin1'));
    for ( var sha of opt_wanted || Object.keys(idx) )
      if ( idx[sha] ) keep(map, sha, readAt(fd, base + idx[sha][0], idx[sha][1]));
  } catch ( e ) {
    if ( e.code !== 'ENOENT' ) log('could not read ' + file, e);
  } finally {
    if ( fd !== undefined ) fs.closeSync(fd);
  }
  return map;
}

function pack(map) {
  var idx = {}, at = 0, parts = [];
  map.forEach(function(b, sha) { idx[sha] = [ at, b.length ]; at += b.length; parts.push(b); });
  var head = JSON.stringify(idx);
  return Buffer.concat([ Buffer.from(head.length + '\n' + head) ].concat(parts));
}

// A server killed while it writes leaves its tmp file, as big as the store: a later
// writer removes it. By age, not by pid: the pid in the name may be of another
// machine or container that shares the folder.
function sweep(file) {
  var dir = path.dirname(file), pre = path.basename(file) + '.';
  fs.readdirSync(dir).forEach(function(n) {
    if ( ! n.startsWith(pre) || ! n.endsWith('.tmp') ) return;
    var p = path.join(dir, n), st = fs.statSync(p, { throwIfNoEntry: false });
    if ( st && st.mtimeMs < Date.now() - ABANDONED_MS ) fs.rmSync(p, { force: true });
  });
}

function replace(file, map) {
  var tmp = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(tmp, pack(map), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch ( e ) {
    try { fs.unlinkSync(tmp); } catch ( u ) { if ( u.code !== 'ENOENT' ) log('could not remove ' + tmp, u); }
    throw e;
  }
}

// Synchronous, so that a server stopped right after its start still has a store.
function write(file, map) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    sweep(file);
    replace(file, map);
  } catch ( e ) {
    log('could not write ' + file, e);
  }
}

function git(dir, args, input) {
  return new Promise(function(resolve, reject) {
    var child = cp.execFile('git', [ '-C', dir ].concat(args), {
      encoding: 'buffer', maxBuffer: 1024 * 1024 * 1024,
      // A partial clone would fetch a missing blob from the network.
      env: Object.assign(manifest.gitEnv(), { GIT_NO_LAZY_FETCH: '1' })
    }, function(err, out) { if ( err ) reject(err); else resolve(out); });
    child.stdin.on('error', function(e) { log('git ' + args[0] + ' stopped reading', e); });
    child.stdin.end(input || '');
  });
}

// The files checkout may rewrite without changing their length. An eol or ident
// conversion always changes it, which `text` checks.
async function rewritten(dir, files) {
  var set = new Set();
  if ( ! files.length ) return set;
  var out = ( await git(dir, [ 'check-attr', '-z', '--stdin', 'filter', 'working-tree-encoding' ],
    files.map(function(f) { return path.relative(dir, f.abs); }).join('\0') + '\0') ).toString().split('\0');
  for ( var i = 0 ; i + 2 < out.length ; i += 3 )
    if ( out[i + 2] !== 'unspecified' && out[i + 2] !== 'unset' ) set.add(path.join(dir, out[i]));
  return set;
}

// Resolves to how many of `shas` it added to `map`.
async function fetch(dir, shas, map) {
  var out = await git(dir, [ 'cat-file', '--batch' ], shas.join('\n') + '\n');
  var p = 0, n = 0;
  shas.forEach(function(sha) {
    var e = out.indexOf(10, p), head = out.toString('latin1', p, e).split(' ');
    p = e + 1;
    if ( head[1] !== 'blob' ) return;
    n += keep(map, sha, out.subarray(p, p + Number(head[2])));
    p += Number(head[2]) + 1;
  });
  return n;
}

// Resolves to the texts of `roots` (lib/resolveFoam), or to null where there are
// none to serve (no git, not a checkout, no answer within `opt_ms`): the caller
// reads the disk as before.
function open(roots, opt_ms) {
  var ms = opt_ms || MAX_WAIT_MS, timer, gaveUp = false;
  var taking = take(roots);
  // Too late for this start: what was fetched is still written, for the next.
  taking.then(function(s) { if ( gaveUp && s ) s.close(); });
  var late = new Promise(function(resolve) {
    timer = setTimeout(function() {
      gaveUp = true;
      log('not used', new Error('git gave no answer in ' + ms + ' ms'));
      resolve(null);
    }, ms);
  });
  return Promise.race([ taking, late ]).finally(function() { clearTimeout(timer); });
}

async function take(roots) {
  var taken = Date.now();
  try {
    var repos   = [ roots.foam3, roots.project ].filter(function(d, i, a) { return a.indexOf(d) === i; });
    var listing = manifest.manifest(roots);
    listing.catch(function() {});   // awaited below, unless there is no git
    var own     = await manifest.owner(roots.project);
    // The texts come out of git.
    if ( own.git === false ) return null;
    var got     = [ await listing, own ];
    var repo    = path.join(got[1].common, got[1].rel);
    var file    = storeFile(repo);
    var persist = ! process.env.FOAM_LSP_NO_CACHE;
    var byPath  = new Map(), added = 0;
    var sources = got[0].filter(function(f) { return SOURCE.test(f.path) && ! f.dirty && ! f.deleted; });
    var texts   = persist ? load(file, new Set(sources.map(function(f) { return f.sha; }))) : new Map();
    for ( var i = 0 ; i < repos.length ; i++ ) {
      var dir   = repos[i];
      var files = sources.filter(function(f) { return ! byPath.has(f.abs) && f.abs.startsWith(dir + path.sep); });
      var skip = await rewritten(dir, files), real = fs.realpathSync(dir), missing = new Set();
      files.forEach(function(f) {
        if ( skip.has(f.abs) ) return;
        // require() asks by real path.
        byPath.set(f.abs, f.sha);
        byPath.set(path.join(real, path.relative(dir, f.abs)), f.sha);
        if ( ! texts.has(f.sha) ) missing.add(f.sha);
      });
      if ( missing.size ) added += await fetch(dir, Array.from(missing), texts);
    }
  } catch ( e ) {
    log('not used', e);
    return null;
  }

  var served = server(function(p) { return texts.get(byPath.get(p)); }, taken);

  // Writes what was fetched, beside what other worktrees stored, and lets the
  // texts go; the mtime of an unchanged store says it is in use.
  async function close() {
    var all;
    if ( persist && added ) {
      all = load(file);
      texts.forEach(function(b, sha) { all.set(sha, b); });
    }
    texts.clear();
    added = 0;
    if ( ! persist ) return;
    if ( all ) return write(file, all);
    var now = new Date();
    await fs.promises.utimes(file, now, now).catch(function(e) { if ( e.code !== 'ENOENT' ) log('could not touch ' + file, e); });
  }

  // Puts the texts, by path, in a file of their own for `attach` in a child
  // process. Call it before `close`.
  function share(to) {
    var paths = {}, at = 0, at1 = {}, parts = [];
    byPath.forEach(function(sha, p) {
      var b = texts.get(sha);
      if ( ! b ) return;
      if ( ! at1[sha] ) { at1[sha] = [ at, b.length ]; at += b.length; parts.push(b); }
      paths[p] = at1[sha];
    });
    var head = Buffer.from(JSON.stringify({ taken: taken, paths: paths }));
    fs.writeFileSync(to, Buffer.concat([ Buffer.from(head.length + '\n'), head ].concat(parts)), { mode: 0o600 });
  }

  // The blob sha of the file at `p`, or null when only the disk can say.
  function sha(p) { return served.current(p) && ( byPath.get(p) || byPath.get(path.resolve(p)) ); }

  // `files`: the manifest the texts were taken at.
  return { repo: repo, files: got[0], sha: sha, text: served.text, serve: served.serve, share: share, close: close,
    stats: function() { return { hits: served.hits(), fetched: added, texts: texts.size }; } };
}

// The `text` and `serve` of the texts `share` wrote to `file`, each read when
// asked for. Needs no git and no await, so a --require preload can use it.
function attach(file) {
  var fd   = fs.openSync(file, 'r');
  var head = readAt(fd, 0, 16).toString('latin1'), nl = head.indexOf('\n');
  var len  = Number(head.slice(0, nl)), base = nl + 1 + len;
  var idx  = JSON.parse(readAt(fd, nl + 1, len).toString());
  var served = server(function(p) {
    var e = Object.prototype.hasOwnProperty.call(idx.paths, p) && idx.paths[p];
    return e ? readAt(fd, base + e[0], e[1]) : null;
  }, idx.taken);
  return { text: served.text, serve: served.serve, hits: served.hits };
}

// `lookup(path)`: the stored bytes of a path, as they were at time `taken`.
function server(lookup, taken) {
  var hits = 0;

  // The bytes of the file at `p`, or null when only the disk can say.
  function current(p) {
    var b = lookup(p) || lookup(path.resolve(p)), st;
    if ( ! b ) return null;
    // A symlink's blob is its target's name, not the text behind it.
    try { st = fs.lstatSync(p); }
    catch ( e ) { if ( e.code === 'ENOENT' ) return null; throw e; }
    if ( ! st.isFile() || st.size !== b.length || Math.max(st.ctimeMs, st.mtimeMs) > taken - SETTLED_MS ) return null;
    return b;
  }

  // The bytes of the file at `p`, or null as above.
  function text(p) {
    var b = current(p);
    if ( b ) hits++;
    return b;
  }

  // Serves fs.readFileSync from the texts until the returned function is called.
  function serve() {
    var read = fs.readFileSync, on = true;
    var served = function(p, opts) {
      var enc = typeof opts === 'string' ? opts : opts && opts.encoding;
      // `on`: whoever kept a reference to this during the boot reads the disk after it.
      var b   = on && typeof p === 'string' && ! ( opts && opts.flag ) && text(p);
      if ( ! b ) return read.apply(this, arguments);
      return enc && enc !== 'buffer' ? b.toString(enc) : Buffer.from(b);
    };
    fs.readFileSync = served;
    return function() { on = false; fs.readFileSync = read; };
  }

  return { current: current, text: text, serve: serve, hits: function() { return hits; } };
}

// Keeps only the texts whose sha is in `keep`.
function prune(file, keep) {
  var all = load(file), kept = new Map();
  all.forEach(function(b, sha) { if ( keep.has(sha) ) kept.set(sha, b); });
  if ( kept.size !== all.size ) replace(file, kept);
}

module.exports = { open: open, attach: attach, storeFile: storeFile, prune: prune };
