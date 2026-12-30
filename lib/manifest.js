/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What a worktree's source files are, by content: { path, sha, dirty } for every
// .js, .java and .jrl under src/ of the project and of its foam3. Git already has
// each tracked file's blob sha (`ls-files -s`, ~20 ms), so only a file that differs
// from the index (modified or untracked) is read and hashed here, with git's own
// blob hash so one key serves a clean and a hashed file alike. `dirty` means the file
// differs from HEAD: staged, unstaged or untracked. A file deleted since HEAD is an
// entry too, with `deleted: true` and its HEAD blob's sha, read back with `blobOf`.
// A folder git does not know (an unpacked zip, a Docker image, a folder its checkout ignores)
// is walked and every file hashed when the caller asks for it. Such an entry has `walked: true`,
// and `dirty` is false, since nothing says what changed.

var fs     = require('fs');
var os     = require('os');
var path   = require('path');
var crypto = require('crypto');
var cp     = require('child_process');

var WANTED   = /^src\/.*\.(js|java|jrl)$/;
var MAX_SIZE = 2 * 1024 * 1024;

// A file edited with its size and mtime put back still differs by ctime; a user's
// settings must not let git skip that look.
var STRICT = [ '-c', 'core.fsmonitor=false', '-c', 'core.trustctime=true', '-c', 'core.checkStat=default' ];

// A hook in a linked worktree sets GIT_DIR, which would answer for another checkout.
function gitEnv() {
  var env = {};
  Object.keys(process.env).forEach(function(k) { if ( ! k.startsWith('GIT_') ) env[k] = process.env[k]; });
  // noCheckout reads git's message.
  env.LC_ALL = 'C';
  return env;
}

function git(dir, args) {
  return new Promise(function(resolve, reject) {
    cp.execFile('git', STRICT.concat('-C', dir, args), { maxBuffer: 256 * 1024 * 1024, env: gitEnv() }, function(err, out) {
      if ( err ) reject(err); else resolve(out);
    });
  });
}

// Where the stores (lib/factStore.js, lib/textStore.js) are kept.
function cacheDir() {
  return process.env.FOAM_LSP_CACHE_DIR || path.join(os.homedir(), '.cache', 'foam-lsp');
}

function blobSha(buf) {
  return crypto.createHash('sha1').update('blob ' + buf.length + '\0').update(buf).digest('hex');
}

// The bytes of a blob, for a file the working tree no longer has.
function blobOf(dir, sha) {
  return cp.execFileSync('git', [ '-C', dir, 'cat-file', 'blob', sha ], { maxBuffer: 256 * 1024 * 1024, stdio: [ 'ignore', 'pipe', 'pipe' ], env: gitEnv() });
}

// git knows no checkout here, or there is no git.
function noCheckout(e) { return e.code === 'ENOENT' || /not a git repository/i.test(e.message); }

// The files of a folder git does not know, as repoFiles gives them. What may not be read is logged and left out.
function folderFiles(dir) {
  var files = {};
  var unread = function(p, e) { require('../src/logError').logLspError('manifest: cannot read ' + path.join(dir, p), e); };
  var walk = function(rel) {
    var list;
    try { list = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); }
    catch ( e ) { return unread(rel, e); }
    list.forEach(function(e) {
      var p = rel + '/' + e.name;
      if ( e.isDirectory() ) { if ( e.name[0] !== '.' && e.name !== 'node_modules' ) walk(p); return; }
      if ( ! WANTED.test(p) ) return;
      try {
        var st = fs.statSync(path.join(dir, p));
        if ( st.isFile() && st.size <= MAX_SIZE ) files[p] = { sha: blobSha(fs.readFileSync(path.join(dir, p))), dirty: false, walked: true };
      } catch ( err ) { if ( err.code !== 'ENOENT' && err.code !== 'ELOOP' ) unread(p, err); }   // not a link to nothing, or to itself
    });
  };
  if ( fs.existsSync(path.join(dir, 'src')) ) walk('src');
  return files;
}

// Files of one git checkout, as { path relative to that checkout: { sha, dirty, deleted? } }.
// Every list is NUL-separated (-z): without it git quotes a path with a non-ASCII byte.
async function repoFiles(dir, opt_walk) {
  var res;
  try { res = await Promise.all([
    git(dir, [ 'ls-files', '-s', '-v', '-z', '--', 'src' ]),
    git(dir, [ 'ls-files', '-m', '-o', '--exclude-standard', '-z', '--', 'src' ]),
    git(dir, [ 'diff', '--raw', '-z', '--relative', '--no-abbrev', '--no-renames', 'HEAD', '--', 'src' ]).catch(function(e) { return e; })
  ]); }
  catch ( e ) { if ( opt_walk && noCheckout(e) ) return folderFiles(dir); throw e; }
  // Inside a checkout that ignores the folder, git lists nothing, not even a staged delete.
  if ( opt_walk && ! res[0] && ! res[1] && ( typeof res[2] !== 'string' || ! res[2] ) ) return folderFiles(dir);
  var files = {};
  // assume-unchanged, skip-worktree and unmerged entries: git does not say what
  // the file holds, so it is hashed like a modified one.
  var unsure = [];
  res[0].split('\0').forEach(function(l) {
    var tab = l.indexOf('\t');
    if ( tab === -1 ) return;
    var p = l.slice(tab + 1);
    if ( ! WANTED.test(p) ) return;
    if ( l[0] !== 'H' ) unsure.push(p);
    files[p] = { sha: l.split(' ')[2], dirty: false };
  });
  // Flagged files whose bytes are not the index's: git says which of them it would still store as that.
  var other = {};
  res[1].split('\0').concat(unsure).forEach(function(p) {
    if ( ! WANTED.test(p) ) return;
    try {
      var buf = fs.readFileSync(path.join(dir, p));
      var sha = blobSha(buf), was = files[p];
      files[p] = { sha: sha, dirty: ! was || typeof res[2] !== 'string' };
      if ( was && was.sha !== sha && unsure.indexOf(p) !== -1 ) {
        // hash-object follows a symlink, whose blob is its target's name.
        if ( ! fs.lstatSync(path.join(dir, p)).isSymbolicLink() ) other[p] = was.sha;
        else if ( blobSha(Buffer.from(fs.readlinkSync(path.join(dir, p)))) !== was.sha ) files[p].dirty = true;
      }
    } catch ( e ) {
      if ( e.code !== 'ENOENT' ) throw e;
      delete files[p];   // deleted in the working tree
    }
  });
  // autocrlf or a clean filter makes the bytes on disk differ from an unedited blob.
  var paths = Object.keys(other);
  for ( var s = 0 ; s < paths.length ; s += 200 ) {
    var slice  = paths.slice(s, s + 200);
    // Fails for the whole slice when a file is gone by now or its clean filter does not run: listed as dirty.
    var stored = ( await git(dir, [ 'hash-object', '--' ].concat(slice)).catch(function(e) {
      require('../src/logError').logLspError('manifest: git hash-object failed, flagged files listed as edited', e);
      return '';
    }) ).split('\n');
    slice.forEach(function(p, i) { if ( stored[i] !== other[p] ) files[p].dirty = true; });
  }
  if ( typeof res[2] !== 'string' ) {
    // No HEAD (no commit yet): every file is new. Any other failure: the unstaged list above stands in.
    if ( /'HEAD'/.test(res[2].message) ) Object.keys(files).forEach(function(p) { files[p].dirty = true; });
    else require('../src/logError').logLspError('manifest: git diff HEAD failed, staged edits not listed', res[2]);
    return files;
  }
  // ":<mode> <mode> <old sha> <new sha> <status>\0<path>\0" per file that differs from HEAD.
  var d = res[2].split('\0');
  for ( var i = 0 ; i + 1 < d.length ; i += 2 ) {
    var head = d[i].split(' '), p = d[i + 1];
    if ( ! WANTED.test(p) ) continue;
    // `git rm --cached` reads as D too, while the file is still on disk (untracked, listed above).
    if ( files[p] ) files[p].dirty = true;
    else if ( head[4] === 'D' ) files[p] = { sha: head[2], dirty: true, deleted: true };
  }
  return files;
}

// The project's files and its foam3's (a submodule, or the project itself).
// A file bigger than MAX_SIZE is left out. With `opt_walk`, a folder git does not know is
// walked; without it that throws, as the texts of its files cannot come out of git.
async function manifest(roots, opt_walk) {
  var repos = [ { dir: roots.project, prefix: '' } ];
  if ( roots.foam3 !== roots.project ) repos.push({ dir: roots.foam3, prefix: path.relative(roots.project, roots.foam3) + '/' });
  var lists = await Promise.all(repos.map(function(r) { return repoFiles(r.dir, opt_walk); }));
  var out = [];
  lists.forEach(function(files, i) {
    Object.keys(files).forEach(function(p) {
      var abs = path.join(repos[i].dir, p);
      if ( files[p].deleted ) return out.push({ path: repos[i].prefix + p, abs: abs, repo: repos[i].dir, sha: files[p].sha, dirty: true, deleted: true });
      var size;
      try { size = fs.statSync(abs).size; } catch ( e ) { return; }
      if ( size > MAX_SIZE ) return;
      out.push({ path: repos[i].prefix + p, abs: abs, sha: files[p].sha, dirty: files[p].dirty, walked: files[p].walked });
    });
  });
  return out;
}

// The files of `now` that differ from `was`, both from `manifest`: { abs, added } or { abs, deleted }.
function changes(was, now) {
  var shas = function(files) { return new Map(files.filter(function(f) { return ! f.deleted; }).map(function(f) { return [ f.abs, f.sha ]; })); };
  var before = shas(was), after = shas(now), out = [];
  after.forEach(function(sha, abs) { if ( before.get(abs) !== sha ) out.push({ abs: abs, added: ! before.has(abs) }); });
  before.forEach(function(sha, abs) { if ( ! after.has(abs) ) out.push({ abs: abs, deleted: true }); });
  return out;
}

// The checkouts of the project's repository, the main one and every linked worktree.
async function worktrees(dir) {
  var out;
  try { out = await git(dir, [ 'worktree', 'list', '--porcelain' ]); }
  catch ( e ) { if ( noCheckout(e) ) return [ dir ]; throw e; }
  return out.split('\n').filter(function(l) { return l.indexOf('worktree ') === 0; }).map(function(l) { return l.slice(9); });
}

// The checkout that owns the store of `dir` ({ dir: its top, rel: where the project sits
// in it }), and its repository's git common dir (one answer for all its worktrees). A
// submodule such as foam3 belongs to its superproject: each linked worktree has its own
// copy of the submodule's git dir.
// A folder with no checkout owns its stores itself: `common` is the folder, `git` false.
async function owner(dir) {
  var sup;
  try { sup = ( await git(dir, [ 'rev-parse', '--show-superproject-working-tree' ]) ).trim(); }
  catch ( e ) { if ( noCheckout(e) ) return { dir: fs.realpathSync(dir), rel: '', common: fs.realpathSync(dir), git: false }; throw e; }
  var top = sup || ( await git(dir, [ 'rev-parse', '--show-toplevel' ]) ).trim();
  return {
    dir:    top,
    rel:    sup ? '' : path.relative(fs.realpathSync(top), fs.realpathSync(dir)),
    common: fs.realpathSync(path.resolve(top, ( await git(top, [ 'rev-parse', '--git-common-dir' ]) ).trim()))
  };
}

module.exports = { cacheDir: cacheDir, gitEnv: gitEnv, manifest: manifest, changes: changes, blobSha: blobSha, blobOf: blobOf, MAX_SIZE: MAX_SIZE, worktrees: worktrees, owner: owner };
