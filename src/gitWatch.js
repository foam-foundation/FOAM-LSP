/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Whether git has moved files since now: a checkout, pull, merge, reset, rebase
// or stash, but not a plain commit; also a merge, pull, rebase, cherry-pick or
// revert that stops on a conflict, which writes files and no reflog line, but
// leaves a *_HEAD file. stash pop, restore, `checkout -- <path>`,
// `merge --squash` and `cherry-pick -n` leave no reflog line and are not seen.
// HEAD's text alone does not say (a pull leaves "ref: refs/heads/main" as it
// is), its reflog does.

var fs   = require('fs');
var path = require('path');

// .git is a directory in a normal checkout, but a "gitdir: <path>" file in
// worktrees and submodules, each with its own HEAD and logs/HEAD.
function gitDir(root) {
  var dotGit = path.join(root, '.git');
  try {
    if ( ! fs.statSync(dotGit).isFile() ) return dotGit;
    var m = fs.readFileSync(dotGit, 'utf8').match(/^gitdir:\s*(.+)\s*$/m);
    return m ? path.resolve(root, m[1].trim()) : null;
  } catch ( e ) { return null; }
}

function read(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch ( e ) { return ''; }
}

function stamp(p) {
  try { var st = fs.statSync(p); return st.mtimeMs + ':' + st.size; }
  catch ( e ) { return null; }
}

// A reflog line is "<old> <new> <who> <time> <zone>\t<action>: <message>".
function movesFiles(line) {
  var shas = line.split(' ', 2);
  // A reset to HEAD keeps the sha and can rewrite every file.
  if ( shas[0] === shas[1] && ! /\treset:/.test(line) ) return false;
  return ! /\tcommit( \((amend|initial)\))?:/.test(line);
}

function watchOne(gitdir) {
  var head = path.join(gitdir, 'HEAD'), log = path.join(gitdir, 'logs', 'HEAD');
  var headWas = read(head), logWas = stamp(log);
  var lastLine = function(text) { return text.slice(text.lastIndexOf('\n', text.length - 2) + 1); };
  var seen = lastLine(read(log));
  var stopped = [ 'MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD' ].
    map(function(n) { return path.join(gitdir, n); });
  // Compared with what was there at the start: a server booted during a conflict stays up.
  var stoppedWas = stopped.map(read);
  var conflict = function() {
    var found = null;
    stopped.forEach(function(p, i) {
      var now = read(p);
      if ( now && now !== stoppedWas[i] ) found = p;
      stoppedWas[i] = now;
    });
    return found;
  };
  var reflog = function() {
    var now = stamp(log);
    // No reflog (core.logAllRefUpdates off): HEAD's text is all there is.
    if ( now === null ) return read(head) !== headWas ? head : null;
    if ( now === logWas ) return null;
    logWas = now;
    var text = read(log), at = seen ? text.lastIndexOf(seen) : -1;
    // The last line seen is gone (the reflog was expired): only HEAD can tell.
    if ( seen && at < 0 ) { seen = lastLine(text); return read(head) !== headWas ? head : null; }
    var added = text.slice(at < 0 ? 0 : at + seen.length);
    seen = lastLine(text);
    return added.split('\n').some(function(l) { return l && movesFiles(l); }) ? log : null;
  };
  return function() {
    var moved = reflog(), unfinished = conflict();
    return moved || unfinished;
  };
}

// Returns a function that names the file which shows a move in any of the
// roots' repositories since this call or its last answer, or null.
module.exports = function watch(roots) {
  var watches = roots.map(gitDir).
    filter(function(d) { return d && stamp(path.join(d, 'HEAD')) !== null; }).
    map(watchOne);
  return function() {
    var moved = null;
    watches.forEach(function(w) { moved = w() || moved; });
    return moved;
  };
};
