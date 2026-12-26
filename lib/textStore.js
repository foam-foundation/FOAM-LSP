/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Source texts by git blob sha, in one file per repository and project folder,
// shared by all its worktrees, so that a boot opens one file instead of thousands.
// lib/manifest.js says which sha each path holds; a sha the file lacks comes from
// one `git cat-file --batch`. A text is served only when it hashes to its sha and
// the file on disk has its length and has not changed since the manifest was
// taken; anything else is read from disk by the caller.
// The file is "<index bytes>\n", a JSON index of sha -> [ offset, length ], then
// the texts. It is replaced by rename, never appended to.

var fs       = require('fs');
var path     = require('path');
var cp       = require('child_process');
var crypto   = require('crypto');
var manifest = require('./manifest');

// services.jrl: the server reads all of them as it starts.
var SOURCE    = /\.(js|java)$|(^|\/)services\.jrl$/;
// Above this the file is started over; `prune` in lib/factStore.js compacts it before that.
var MAX_STORE = 512 * 1024 * 1024;
// How long before the manifest a file must have last changed: covers filesystems
// with coarse timestamps.
var SETTLED_MS = 1000;

function log(msg, e) { require('../src/logError').logLspError('text store: ' + msg, e); }

function storeFile(repo) {
  return path.join(manifest.cacheDir(), 'texts-' + crypto.createHash('sha1').update(repo).digest('hex').slice(0, 12) + '.bin');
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
      if ( idx[sha] ) map.set(sha, readAt(fd, base + idx[sha][0], idx[sha][1]));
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

async function write(file, map) {
  var tmp = file + '.' + process.pid + '.tmp';
  try {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(tmp, pack(map));
    await fs.promises.rename(tmp, file);
  } catch ( e ) {
    log('could not write ' + file, e);
    await fs.promises.rm(tmp, { force: true }).catch(function(u) { log('could not remove ' + tmp, u); });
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

async function fetch(dir, shas, map) {
  var out = await git(dir, [ 'cat-file', '--batch' ], shas.join('\n') + '\n');
  var p = 0;
  shas.forEach(function(sha) {
    var e = out.indexOf(10, p), head = out.toString('latin1', p, e).split(' ');
    p = e + 1;
    if ( head[1] !== 'blob' ) return;
    map.set(sha, out.subarray(p, p + Number(head[2])));
    p += Number(head[2]) + 1;
  });
}

// Resolves to the texts of `roots` (lib/resolveFoam), or to null where there are
// none to serve (no git, not a checkout): the caller reads the disk as before.
async function open(roots) {
  var taken = Date.now();
  try {
    var repos   = [ roots.foam3, roots.project ].filter(function(d, i, a) { return a.indexOf(d) === i; });
    var got     = await Promise.all([ manifest.manifest(roots), manifest.owner(roots.project) ]);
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
      if ( missing.size ) await fetch(dir, Array.from(missing), texts);
      added += missing.size;
    }
  } catch ( e ) {
    log('not used', e);
    return null;
  }

  var checked = new Set(), hits = 0;

  // The text of a blob of the project's repository, or of `opt_repo`'s.
  function blob(sha, opt_repo) {
    var b = texts.get(sha);
    if ( b && ! checked.has(sha) && manifest.blobSha(b) !== sha ) { texts.delete(sha); b = undefined; }
    if ( ! b ) {
      try { b = manifest.blobOf(opt_repo || roots.project, sha); }
      catch ( e ) { log('no blob ' + sha, e); return null; }
      texts.set(sha, b);
      added++;
    }
    checked.add(sha);
    return b;
  }

  // The bytes of the file at `p`, or null when only the disk can say.
  function text(p) {
    var sha = byPath.get(p) || byPath.get(path.resolve(p));
    if ( ! sha || ! texts.has(sha) ) return null;
    var b = blob(sha), st;
    // A symlink's blob is its target's name, not the text behind it.
    try { st = fs.lstatSync(p); }
    catch ( e ) { if ( e.code === 'ENOENT' ) return null; throw e; }
    if ( ! b || ! st.isFile() || st.size !== b.length || Math.max(st.ctimeMs, st.mtimeMs) > taken - SETTLED_MS ) return null;
    hits++;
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

  // Writes what was fetched, beside what other worktrees stored, and lets the
  // texts go; the mtime of an unchanged store says it is in use.
  async function close() {
    var all;
    if ( persist && added ) {
      all = load(file);
      texts.forEach(function(b, sha) { if ( checked.has(sha) || ! all.has(sha) ) all.set(sha, b); });
    }
    texts.clear();
    added = 0;
    if ( ! persist ) return;
    if ( all ) return write(file, all);
    var now = new Date();
    await fs.promises.utimes(file, now, now).catch(function(e) { if ( e.code !== 'ENOENT' ) log('could not touch ' + file, e); });
  }

  return { repo: repo, text: text, blob: blob, serve: serve, close: close, stats: function() { return { hits: hits, fetched: added, texts: texts.size }; } };
}

// Keeps only the texts whose sha is in `keep`.
function prune(file, keep) {
  var all = load(file), kept = new Map();
  all.forEach(function(b, sha) { if ( keep.has(sha) ) kept.set(sha, b); });
  if ( kept.size === all.size ) return;
  var tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, pack(kept));
  fs.renameSync(tmp, file);
}

module.exports = { open: open, storeFile: storeFile, prune: prune };
