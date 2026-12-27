/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The server's side of inference. It holds only the rows of the last run; the facts stay
// in child processes: child.js runs over the project, helper.js evaluates a changed
// file. Nothing here waits for either: until an answer comes, the rows of text that did
// not change stay, and the rest says "still computing".
//
// A run is over the whole project, so a save asks for one only when it makes another file
// stale or changes what a class declares, and only once such saves have stopped for a
// while.
//
// One run at a time per machine (a lock file), at low priority, its heap capped at 1 GB.
// It keeps what still holds of an earlier result: this worktree's, else the nearest
// worktree's (base.js). The sessions of a daemon share one client (joinInfer_ in
// src/server.js); when the last leaves, its timers and helper stop, and a run already
// started finishes and stores its result.

var cp       = require('child_process');
var fs       = require('fs');
var path     = require('path');
var manifest = require('../manifest');
var store    = require('./store');
var sources  = require('./sources');

var logLspError = require('../../src/logError').logLspError;

var BUSY = 3;

// How often git's index is looked at: a checkout or a pull saves no file of an editor.
var GIT_MS = 5000;

// opt: root, roots ({ project, foam3 }, looked up when left out), and for tests: child,
// helper (the scripts), memoryMb, deadlineMs, graceMs, retryMs, idleMs, answerMs, gitMs, quietMs, log(text).
function client(opt) {
  var root = fs.realpathSync(opt.root);
  var memoryMb = opt.memoryMb || 1024, deadlineMs = opt.deadlineMs || 600000;
  var graceMs = opt.graceMs || 5000, retryMs = opt.retryMs || 10000;
  var idleMs = opt.idleMs || 60000, answerMs = opt.answerMs || 30000;
  var quietMs = opt.quietMs || 20000;
  var log = opt.log || function(text) { console.error(text); };
  var result = null;          // { from, key, files, rows }
  var files = new Map();      // rel -> sha, as the last listing and the saves since say
  var stale = new Set();      // rels whose answers may no longer hold
  var prior = new Map();      // rel -> { sha, text, rows }: the last text whose rows are known
  var opened = new Map();     // rel -> text an editor opened
  var asked = new Map();      // rel -> { sha, failed } of the text last asked about
  var child = null, timer = null, compared = false, stopped = false, idle = [];
  var hashed = {}, named = {};
  var looked = false;         // a child has compared all it can with these files
  var broke = false;          // the last run failed
  var again = false;          // files moved while a run goes on, which may not have read them
  var left = false;           // no session is left, and a run going on is let finish
  var quiet = null;           // the run waiting for saves to stop
  var unrun = new Set();      // rels saved since the run of `result`
  var during = new Set();     // rels saved while a run goes on, which may not have read them
  var seenAge = -1;           // of this worktree's stored result, when last read
  var listing = 0;            // looks at the files that go on
  var helper = null, questions = new Map(), nextId = 1, runs = 0, gitTimer = null, gitSeen = null;

  function busy() { return !! ( child || timer || quiet || questions.size || listing ); }

  function settle() {
    if ( ! busy() ) idle.splice(0).forEach(function(done) { done(); });
  }

  function failed(e) { logLspError('infer: ' + root, e); }

  function relOf(file) {
    try { file = fs.realpathSync(file); }
    catch ( e ) { if ( e.code !== 'ENOENT' ) failed(e); }
    return path.relative(root, file).split(path.sep).join('/');
  }

  function ours(rel) { return sources.wanted(rel) && ! rel.startsWith('..'); }

  // A run reads nothing outside src/ of the project and of its foam3 (lib/manifest.js). Found
  // once: during a checkout there may be no foam3 to find when a file is saved.
  var roots = opt.roots || require('../resolveFoam')(root);
  var read = [ roots.project, roots.foam3 ].map(function(dir) { return relOf(path.join(dir, 'src')) + '/'; });
  function inRun(rel) { return read.some(function(dir) { return rel.startsWith(dir); }); }

  function take(from, stored) {
    result = { from: from, key: stored.key, files: stored.files, rows: stored.rows };
    prior.clear();
    asked.clear();
    stale.clear();
    unrun.clear();
  }

  function load() {
    seenAge = store.age(root);
    var next = store.read(root, 'rows');
    if ( ! next || ! next.rows || ! next.files ) return false;
    take(root, next);
    return true;
  }

  // Loads the stored result, or starts a run when it is not of these files. With
  // `ifMoved`, only when a file is not as last known: git writes its index for much else.
  async function refresh(ifMoved) {
    listing++;
    try { var list = await sources.list(root); }
    finally { listing--; }
    if ( stopped ) return;
    if ( ifMoved && list.length === files.size && list.every(function(f) { return files.get(f.rel) === f.sha; }) ) return;
    var moved = list.length !== files.size || list.some(function(f) { return files.get(f.rel) !== f.sha; });
    files = new Map(list.map(function(f) { return [ f.rel, f.sha ]; }));
    var key = store.keyOf(sources.shas(list));
    // Read again only when another process has stored one since.
    if ( ( ! result || result.key !== key ) && store.age(root) !== seenAge && load() ) looked = false;
    if ( result && result.key === key ) { stale.clear(); return; }
    // What was compared stays compared while no file moved.
    if ( moved || ! looked ) {
      // Until the child has compared, nothing of an older result is sure.
      if ( result ) list.forEach(function(f) { stale.add(f.rel); });
      compared = looked = false;
    }
    if ( child && moved ) again = true;
    run();
  }

  // What the child says of an earlier result before it runs.
  function heard(m) {
    if ( m.base && ! result ) {
      var stored = store.read(m.base, 'rows');
      if ( ! stored ) return;
      take(m.base, stored);
      Object.keys(stored.rows).forEach(function(rel) { stale.add(rel); });
    }
    // Files moved since it listed them: nothing is sure before the next run.
    if ( ! m.reach || ! result || again ) return;
    compared = true;
    stale.clear();
    m.reach.stale.forEach(function(rel) { stale.add(rel); });
    Object.keys(m.reach.files).forEach(function(rel) {
      var sha = m.reach.files[rel];
      prior.delete(rel);
      if ( sha === null ) { delete result.files[rel]; delete result.rows[rel]; return; }
      result.files[rel] = sha;
      result.rows[rel] = m.reach.rows[rel] || {};
    });
  }

  function start_(script, args, capMb) {
    var c = cp.spawn(process.execPath, [ '--max-old-space-size=' + capMb, script, root ].concat(args),
      { stdio: [ 'ignore', 'ignore', 'pipe', 'ipc' ], env: Object.assign({}, process.env, { FOAM_LSP_INFER_PARENT: process.pid }) });
    c.errors = '';
    c.stderr.on('data', function(d) { c.errors = ( c.errors + d ).slice(-4000); });
    // A server that stops does not wait for it.
    c.unref();
    c.stderr.unref();
    c.channel.unref();
    return c;
  }

  // Looks at the lock itself: a child started to find it held costs seconds of CPU.
  function wait() {
    timer = setTimeout(function() {
      timer = null;
      if ( store.held() ) return wait();
      refresh().catch(failed).then(settle);
    }, retryMs);
    timer.unref();
  }

  // One run once no save has asked for one for a while.
  function later() {
    if ( stopped || left ) return;
    clearTimeout(quiet);
    quiet = setTimeout(function() {
      quiet = null;
      // A run going on may not have read the save: it is asked about again after it.
      if ( ! child ) run();
      settle();
    }, quietMs);
    quiet.unref();
  }

  function run() {
    if ( stopped || left ) return;
    clearTimeout(quiet);
    quiet = null;
    if ( child || timer ) return;
    if ( looked && store.held() ) return wait();
    var timedOut = false;
    again = false;
    runs++;
    var c = child = start_(opt.child || path.join(__dirname, 'child.js'),
      [ String(deadlineMs) ].concat(looked ? 'compared' : []), memoryMb);
    // The child checks its own deadline between files; this is for one that hangs.
    var kill = setTimeout(function() { timedOut = true; c.kill('SIGKILL'); }, deadlineMs + graceMs);
    kill.unref();
    var done = function(code, signal) {
      if ( child !== c ) return;
      clearTimeout(kill);
      child = null;
      if ( stopped ) return settle();
      if ( code === BUSY ) {
        if ( left ) return stop();
        looked = true;
        wait();
        return;
      }
      looked = false;
      broke = code !== 0;
      if ( code === 0 && c.errors ) log('[LSP] infer: ' + c.errors.trim());
      if ( code !== 0 ) {
        log('[LSP] infer: ' + ( timedOut ? 'run killed, not done in ' + deadlineMs + ' ms' :
          signal ? 'run ended by ' + signal : 'run exited ' + code ) + ( c.errors ? '\n' + c.errors.trim() : '' ));
      }
      // The child has stored its result, and nobody is there for what would follow.
      if ( left ) return stop();
      if ( code === 0 && ! load() ) log('[LSP] infer: the run left no result that can be read');
      var saved = Array.from(during);
      during.clear();
      // The new facts say which other files each of these reaches.
      var asks = saved.map(function(rel) { files.delete(rel); return changed(path.join(root, rel)); });
      Promise.all(asks).then(function() {
        if ( ! again ) return;
        again = false;
        return refresh();
      }).catch(failed).then(settle);
    };
    c.on('message', heard);
    c.on('error', function(e) { logLspError('infer: could not start a run', e); done(1); });
    c.on('close', done);
  }

  // The helper's answer to { rel, text, compare }, or null when it cannot give one.
  function ask(question, retried) {
    if ( stopped || left || ! result ) return Promise.resolve(null);
    if ( ! helper ) helper = helperStarted();
    var h = helper, id = nextId++;
    return new Promise(function(resolve) {
      var late = setTimeout(function() {
        log('[LSP] infer: no answer for ' + question.rel + ' in ' + answerMs + ' ms');
        h.kill('SIGKILL');
      }, answerMs);
      late.unref();
      questions.set(id, { helper: h, rel: question.rel, done: function(reply) {
        clearTimeout(late);
        questions.delete(id);
        // It may have left for want of work just as this was sent.
        if ( reply === 'left' ) return resolve(retried ? null : ask(question, true));
        resolve(reply);
      } });
      h.send(Object.assign({ id: id, from: result.from, key: result.key, also: Array.from(unrun) }, question), function(e) {
        // Its channel closes before its process ends: the retry needs a new one.
        if ( e && helper === h ) helper = null;
        if ( e && questions.has(id) ) questions.get(id).done('left');
      });
    });
  }

  function helperStarted() {
    var h = start_(opt.helper || path.join(__dirname, 'helper.js'), [ String(idleMs) ], memoryMb);
    var gone = function(code, signal) {
      if ( helper === h ) helper = null;
      var left = code === 0;
      if ( ! left && ! stopped && ! h.told ) {
        h.told = true;
        log('[LSP] infer: helper ' + ( signal ? 'ended by ' + signal : 'exited ' + code ) + ( h.errors ? '\n' + h.errors.trim() : '' ));
      }
      // Who asked settles, once the answer is in.
      Array.from(questions.values()).forEach(function(q) { if ( q.helper === h ) q.done(left ? 'left' : null); });
    };
    h.on('message', function(m) {
      var q = questions.get(m.id);
      if ( ! q ) return;
      if ( m.error ) log('[LSP] infer: cannot evaluate ' + q.rel + '\n' + m.error);
      q.done(m.error ? null : m);
    });
    h.on('error', function(e) { logLspError('infer: could not start the helper', e); gone(1); });
    h.on('close', gone);
    return h;
  }

  // Asks for the rows of a text the result does not have, once.
  function want(rel, text, sha) {
    var q = asked.get(rel);
    if ( q && q.sha === sha ) return q;
    asked.set(rel, q = { sha: sha, failed: false });
    var from = result;
    ask({ rel: rel, text: text }).then(function(reply) {
      // A failed text is not asked for again.
      if ( ! reply ) q.failed = true;
      else if ( from === result && asked.get(rel) === q ) prior.set(rel, { sha: sha, text: text, rows: reply.rows });
      settle();
    }).catch(failed);
    return q;
  }

  // The row at `end` of `text` among the rows of an earlier text, where the edit between
  // them left the name alone: the row, undefined for a name with none, null when the
  // edit reaches it.
  function moved(known, text, end) {
    var a = known.text, from = 0, to = 0, most = Math.min(a.length, text.length);
    while ( from < most && a[from] === text[from] ) from++;
    while ( to < most - from && a[a.length - 1 - to] === text[text.length - 1 - to] ) to++;
    // Whole lines only: a changed receiver can share the '.name' after it.
    var last = text.indexOf('\n', end);
    if ( last < 0 ) last = text.length;
    if ( last < from || last === from && ( from === a.length || a[from] === '\n' ) ) return known.rows[end];
    var first = text.lastIndexOf('\n', end - 1) + 1, was = first - text.length + a.length;
    if ( first >= text.length - to && ( was === 0 || a[was - 1] === '\n' ) ) return known.rows[end - text.length + a.length];
    return null;
  }

  // The classes `obj` can be in the `obj.name` that ends at `end` of `text`, a text of
  // the file at `file`: { classes, sure, one, why }, or null when there is nothing to say.
  // `one`: one class declares the name for all of them.
  function receiver(file, text, end) {
    var computing = { classes: [], sure: false, why: 'still computing' };
    // Asked for every name of a file in turn.
    if ( file !== named.file ) named = { file: file, rel: relOf(file) };
    var rel = named.rel;
    if ( ! ours(rel) ) return null;
    if ( ! result ) return child || timer ? computing : null;
    if ( text !== hashed.text ) hashed = { text: text, sha: manifest.blobSha(Buffer.from(text)) };
    var sha = hashed.sha, known = prior.get(rel), row, old = stale.has(rel);
    if ( known && known.sha === sha ) row = known.rows[end];
    else if ( result.files[rel] === sha ) {
      var rows = result.rows[rel] || {};
      prior.set(rel, { sha: sha, text: text, rows: rows });
      row = rows[end];
    } else {
      var q = want(rel, text, sha);
      var text_ = opened.get(rel);
      if ( ! known && text_ !== undefined && result.files[rel] === manifest.blobSha(Buffer.from(text_)) ) {
        known = { text: text_, rows: result.rows[rel] || {} };
      }
      row = known ? moved(known, text, end) : null;
      if ( row === null ) return q.failed ? null : computing;
    }
    if ( ! row ) return old && ( child || timer ) ? computing : null;
    return { classes: row.slice(1), sure: row[0] > 0 && ! old, one: row[0] === 2, why: old ? 'still computing' : row[0] ? null : 'a guess' };
  }

  // The file at `file` was saved, or changed on disk. Resolves when its rows are new.
  function changed(file) {
    var rel = relOf(file), none = Promise.resolve();
    if ( stopped || ! ours(rel) || ! inRun(rel) ) return none;
    var bytes;
    try { bytes = fs.readFileSync(file); }
    catch ( e ) {
      if ( e.code !== 'ENOENT' ) { failed(e); return none; }
      bytes = Buffer.from('');
    }
    var sha = manifest.blobSha(bytes);
    if ( files.get(rel) === sha ) return none;
    files.set(rel, sha);
    // The run going on may have read the file before this.
    if ( child ) during.add(rel);
    if ( ! result ) {
      // A run that failed is likely to fail again: one for all the saves of a while.
      if ( broke ) later(); else run();
      return none;
    }
    // What a services.jrl says is compared by the child.
    if ( /\.jrl$/.test(rel) ) { compared = looked = false; later(); return none; }
    if ( result.files[rel] === sha ) return none;
    var text = bytes.toString('utf8'), from = result, q = { sha: sha, failed: false };
    asked.set(rel, q);
    return ask({ rel: rel, text: text, compare: true }).then(function(reply) {
      // A run stored its result meanwhile: ask against that.
      if ( from !== result ) { files.delete(rel); return changed(file); }
      if ( ! reply ) { q.failed = true; looked = true; return later(); }
      result.files[rel] = sha;
      result.rows[rel] = reply.rows;
      prior.set(rel, { sha: sha, text: text, rows: reply.rows });
      unrun.add(rel);
      // No other file's answer can differ: the next start compares anyway.
      if ( ! reply.stale.length && ! reply.answers ) return;
      reply.stale.forEach(function(r) { stale.add(r); prior.delete(r); });
      // The server knows what is stale: the run needs no comparison.
      looked = true;
      later();
    }).catch(failed).then(settle);
  }

  function indexOf(dir) {
    return new Promise(function(resolve) {
      cp.execFile('git', [ '-C', dir, 'rev-parse', '--git-path', 'index' ], { env: manifest.gitEnv() },
        function(e, out) { resolve(e ? '' : path.resolve(dir, out.trim())); });
    });
  }

  function gitState() {
    return Promise.all([ roots.project, roots.foam3 ].map(async function(dir) {
      var there = function() { return [ 'src', '.git' ].every(function(n) { return fs.existsSync(path.join(dir, n)); }); };
      var gone = ! there(), file = await indexOf(dir);
      return function() {
        // foam3 can be missing or empty at the start: once it is checked out, its index is asked for.
        if ( gone && there() ) {
          gone = false;
          indexOf(dir).then(function(found) { file = found; }).catch(failed);
        }
        var st = file && fs.statSync(file, { throwIfNoEntry: false });
        return st ? st.mtimeMs + ':' + st.size : '';
      };
    }));
  }

  async function watchGit() {
    var looks = await gitState();
    if ( stopped || left ) return;
    clearInterval(gitTimer);
    var now = function() { return looks.map(function(look) { return look(); }).join(); };
    gitSeen = now();
    gitTimer = setInterval(function() {
      var next = now();
      if ( next === gitSeen || busy() ) return;
      gitSeen = next;
      refresh(true).catch(failed).then(settle);
    }, opt.gitMs || GIT_MS);
    gitTimer.unref();
  }

  function stop() {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(quiet);
    clearInterval(gitTimer);
    timer = quiet = null;
    if ( child ) child.kill('SIGKILL');
    if ( helper ) helper.kill('SIGKILL');
    // Its owner may keep the client: the rows of a large project are tens of MB.
    result = null;
    prior.clear();
    opened.clear();
    settle();
  }

  // The last session left. All stops but a run already started, which stores its result:
  // sessions shorter than a run would otherwise never have one.
  function leave() {
    left = true;
    clearTimeout(timer);
    clearTimeout(quiet);
    clearInterval(gitTimer);
    timer = quiet = gitTimer = null;
    if ( helper ) {
      helper.told = true;
      helper.kill('SIGKILL');
      helper = null;
    }
    if ( ! child ) stop();
  }

  // Another session, on a client that is not stopped: looks again at the files.
  function join() {
    if ( left ) {
      left = false;
      // What the helper was stopped on is asked for again.
      asked.clear();
      watchGit().catch(failed);
    }
    return new Promise(setImmediate).then(function() { return refresh(! broke); }).catch(failed).then(settle);
  }

  return {
    receiver: receiver,
    changed: changed,
    // An editor opened the file with this text: what an edit of it starts from.
    opened: function(file, text) {
      var rel = relOf(file);
      if ( ours(rel) ) opened.set(rel, text);
    },
    start: function() { store.touch(root); return watchGit().then(refresh).catch(failed).then(settle); },
    join: join,
    leave: leave,
    stopped: function() { return stopped; },
    // Resolves when no run or question is going on or waiting.
    idle: function() { return new Promise(function(done) { idle.push(done); settle(); }); },
    running: function() { return !! child; },
    // Whether the last child said what of an earlier result still holds.
    compared: function() { return compared; },
    runs: function() { return runs; },
    helperPid: function() { return helper && helper.pid; },
    stale: stale,
    result: function() { return result; },
    stop: stop
  };
}

module.exports = client;
