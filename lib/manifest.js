/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What a worktree's source files are, by content: { path, sha, dirty } for every
// .js, .java and .jrl under src/ of the project and of its foam3. Git already has
// each tracked file's blob sha (`ls-files -s`, ~20 ms), so only a file that differs
// from the index (modified or untracked) is read and hashed here, with git's own
// blob hash so one key serves a clean and a hashed file alike.

var fs     = require('fs');
var path   = require('path');
var crypto = require('crypto');
var cp     = require('child_process');

var WANTED   = /^src\/.*\.(js|java|jrl)$/;
var MAX_SIZE = 2 * 1024 * 1024;

function git(dir, args) {
  return new Promise(function(resolve, reject) {
    cp.execFile('git', [ '-C', dir ].concat(args), { maxBuffer: 256 * 1024 * 1024 }, function(err, out) {
      if ( err ) reject(err); else resolve(out);
    });
  });
}

function blobSha(buf) {
  return crypto.createHash('sha1').update('blob ' + buf.length + '\0').update(buf).digest('hex');
}

// Files of one git checkout, as { path relative to that checkout: { sha, dirty } }.
async function repoFiles(dir) {
  var res  = await Promise.all([
    git(dir, [ 'ls-files', '-s' ]),
    git(dir, [ 'ls-files', '-m', '-o', '--exclude-standard' ])
  ]);
  var files = {};
  res[0].split('\n').forEach(function(l) {
    var tab = l.indexOf('\t');
    if ( tab === -1 ) return;
    var p = l.slice(tab + 1);
    if ( WANTED.test(p) ) files[p] = { sha: l.split(' ')[1], dirty: false };
  });
  res[1].split('\n').forEach(function(p) {
    if ( ! WANTED.test(p) ) return;
    try {
      var buf = fs.readFileSync(path.join(dir, p));
      files[p] = { sha: blobSha(buf), dirty: true };
    } catch ( e ) {
      if ( e.code !== 'ENOENT' ) throw e;
      delete files[p];   // deleted in the working tree
    }
  });
  return files;
}

// The project's files and its foam3's (a submodule, or the project itself).
// A file bigger than MAX_SIZE is left out, as the LSP's own usage index does.
async function manifest(roots) {
  var repos = [ { dir: roots.project, prefix: '' } ];
  if ( roots.foam3 !== roots.project ) repos.push({ dir: roots.foam3, prefix: path.relative(roots.project, roots.foam3) + '/' });
  var lists = await Promise.all(repos.map(function(r) { return repoFiles(r.dir); }));
  var out = [];
  lists.forEach(function(files, i) {
    Object.keys(files).forEach(function(p) {
      var abs = path.join(repos[i].dir, p);
      var size;
      try { size = fs.statSync(abs).size; } catch ( e ) { return; }
      if ( size > MAX_SIZE ) return;
      out.push({ path: repos[i].prefix + p, abs: abs, sha: files[p].sha, dirty: files[p].dirty });
    });
  });
  return out;
}

// The checkouts of the project's repository, the main one and every linked worktree.
async function worktrees(dir) {
  var out = await git(dir, [ 'worktree', 'list', '--porcelain' ]);
  return out.split('\n').filter(function(l) { return l.indexOf('worktree ') === 0; }).map(function(l) { return l.slice(9); });
}

// The checkout that owns the store of `dir`, and its repository's git common dir (one
// answer for all its worktrees). A submodule such as foam3 belongs to its superproject:
// each linked worktree has its own copy of the submodule's git dir.
async function owner(dir) {
  var top = ( await git(dir, [ 'rev-parse', '--show-superproject-working-tree' ]) ).trim() || dir;
  return { dir: top, common: fs.realpathSync(path.resolve(top, ( await git(top, [ 'rev-parse', '--git-common-dir' ]) ).trim())) };
}

module.exports = { manifest: manifest, blobSha: blobSha, worktrees: worktrees, owner: owner };
