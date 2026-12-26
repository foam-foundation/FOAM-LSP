/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The server's side of inference: it answers from the last run's result, starts a run in
// a child process when the files are not the ones that run read, and answers without
// one. Nothing here runs over the whole project on the server's thread.

var cp       = require('child_process');
var fs       = require('fs');
var path     = require('path');
var manifest = require('../manifest');
var store    = require('./store');
var sources  = require('./sources');

var logLspError = require('../../src/logError').logLspError;

var BUSY = 3;

// opt: root, and for tests: child (the script), memoryMb, deadlineMs, graceMs, retryMs, log(text).
function client(opt) {
  var root = fs.realpathSync(opt.root);
  var memoryMb = opt.memoryMb || 1024, deadlineMs = opt.deadlineMs || 600000, retryMs = opt.retryMs || 10000;
  var graceMs = opt.graceMs || 5000, runs = 0;
  var log = opt.log || function(text) { console.error(text); };
  var result = null;          // { key, files, rows }
  var files = new Map();      // rel -> { abs, sha }, as the last listing and the saves since say
  var stale = new Set();      // rels whose answers may no longer hold
  var edited = new Map();     // rel -> { sha, rows } of a text the run did not read
  var changed_ = null;        // lib/infer/changed over the stored facts
  var texts = {};             // rel -> text the run read, of a file that differed from HEAD
  var child = null, timer = null, again = false, stopped = false, idle = [];
  var comparing = Promise.resolve();   // changed files are compared one after another

  function settle() {
    if ( child || timer ) return;
    idle.splice(0).forEach(function(done) { done(); });
  }

  function load() {
    var next = store.read(root, 'rows');
    if ( ! next || ! next.rows || ! next.files ) return false;
    result = next;
    changed_ = null;
    edited.clear();
    stale.clear();
    return true;
  }

  // Loads the stored result, or starts a run when it is not of these files.
  async function refresh() {
    var list = await sources.list(root);
    files = new Map(list.map(function(f) { return [ f.rel, f ]; }));
    var key = store.keyOf(sources.shas(list));
    if ( ! result || result.key !== key ) load();
    if ( result && result.key === key ) return;
    // An older result still answers, but nothing of it is sure until the run is done.
    if ( result ) list.forEach(function(f) { stale.add(f.rel); });
    run();
  }

  function run() {
    if ( stopped ) return;
    if ( child || timer ) { again = true; return; }
    var errors = '', timedOut = false;
    runs++;
    child = cp.spawn(process.execPath, [ '--max-old-space-size=' + memoryMb, opt.child || path.join(__dirname, 'child.js'), root, String(deadlineMs) ],
      { stdio: [ 'ignore', 'ignore', 'pipe' ] });
    // A server that stops does not wait for the run.
    child.unref();
    child.stderr.unref();
    child.stderr.on('data', function(d) { errors = ( errors + d ).slice(-4000); });
    // The child checks its own deadline between files; this is for one that hangs.
    var kill = setTimeout(function() { timedOut = true; child.kill('SIGKILL'); }, deadlineMs + graceMs);
    kill.unref();
    var done = function(code, signal) {
      if ( ! child ) return;
      clearTimeout(kill);
      child = null;
      if ( stopped ) return settle();
      if ( code === BUSY ) {
        timer = setTimeout(function() { timer = null; refresh().catch(failed).then(settle); }, retryMs);
        timer.unref();
        return;
      }
      if ( code !== 0 ) {
        log('[LSP] infer: ' + ( timedOut ? 'run killed, not done in ' + deadlineMs + ' ms' :
          signal ? 'run ended by ' + signal : 'run exited ' + code ) + ( errors ? '\n' + errors.trim() : '' ));
      } else if ( ! load() ) log('[LSP] infer: the run left no result that can be read');
      if ( again ) { again = false; return refresh().catch(failed).then(settle); }
      settle();
    };
    child.on('error', function(e) { logLspError('infer: could not start a run', e); done(1); });
    child.on('close', done);
  }

  function failed(e) { logLspError('infer: ' + root, e); }

  function relOf(file) {
    try { file = fs.realpathSync(file); }
    catch ( e ) { if ( e.code !== 'ENOENT' ) failed(e); }
    var rel = path.relative(root, file);
    return rel.split(path.sep).join('/');
  }

  // lib/infer/changed over the facts of the result, or null when they are not there.
  function facts() {
    if ( ! changed_ && result ) {
      var saved = store.read(root, 'facts');
      if ( ! saved || saved.key !== result.key ) return null;
      changed_ = require('./changed').load(saved);
      texts = saved.texts;
    }
    return changed_;
  }

  // The rows of `text`, a text of the file `rel` that the run did not read, or null.
  function rowsOf(rel, text, sha) {
    var seen = edited.get(rel);
    if ( seen && seen.sha === sha ) return seen.rows;
    try {
      if ( ! facts() ) return null;
      seen = { sha: sha, rows: changed_.rows(rel, text) };
    } catch ( e ) {
      logLspError('infer: cannot evaluate ' + rel, e);
      return null;
    }
    edited.set(rel, seen);
    return seen.rows;
  }

  // The text of `rel` as the run read it; '' for a file it did not.
  function textRead(rel) {
    var sha = result.files[rel];
    if ( Object.prototype.hasOwnProperty.call(texts, rel) ) return Promise.resolve(texts[rel]);
    if ( ! sha ) return Promise.resolve('');
    return new Promise(function(resolve, reject) {
      cp.execFile('git', [ '-C', path.dirname(path.join(root, rel)), 'cat-file', 'blob', sha ],
        { maxBuffer: 256 * 1024 * 1024, env: manifest.gitEnv() }, function(e, out) { if ( e ) reject(e); else resolve(out); });
    });
  }

  // Marks what the new text of `rel` makes doubtful, and starts a run when it says
  // anything the old text did not.
  async function compare(rel, bytes, sha) {
    if ( ! facts() ) return run();
    var old = changed_.compared(rel) ? undefined : await textRead(rel), from = result;
    // A run ended meanwhile.
    if ( from !== result || ! facts() ) return run();
    var change = changed_.file(rel, bytes.toString('utf8'), old);
    edited.delete(rel);
    result.rows[rel] = change.rows;
    result.files[rel] = sha;
    // Says the same as before: no other file's answer can differ.
    if ( ! change.changed.length && ! change.classes.length ) return;
    changed_.staleAfter(change, result.rows).forEach(function(r) { if ( r !== rel ) stale.add(r); });
    run();
  }

  // The file at `file` was saved, or changed on disk. Resolves when its rows are new.
  function changed(file) {
    var rel = relOf(file);
    if ( stopped || ! sources.wanted(rel) || rel.startsWith('..') ) return Promise.resolve();
    var bytes;
    try { bytes = fs.readFileSync(file); }
    catch ( e ) {
      if ( e.code !== 'ENOENT' ) return Promise.resolve(failed(e));
      bytes = Buffer.from('');
    }
    var sha = manifest.blobSha(bytes), known = files.get(rel);
    if ( known && known.sha === sha ) return Promise.resolve();
    files.set(rel, { rel: rel, abs: file, sha: sha });
    if ( child ) again = true;
    if ( ! result || /\.jrl$/.test(rel) ) return Promise.resolve(run());
    if ( result.files[rel] === sha ) return Promise.resolve();
    return ( comparing = comparing.then(function() { return compare(rel, bytes, sha); }).catch(function(e) {
      failed(e);
      run();
    }) );
  }

  // The classes `obj` can be in the `obj.name` that ends at `end` of `text`, a text of
  // the file at `file`: { classes, sure, why }, or null when there is nothing to say.
  function receiver(file, text, end) {
    var pending = !! ( child || timer );
    var computing = { classes: [], sure: false, why: 'still computing' };
    var rel = relOf(file);
    if ( ! sources.wanted(rel) || rel.startsWith('..') ) return null;
    if ( ! result ) return pending ? computing : null;
    var sha = manifest.blobSha(Buffer.from(text)), own = result.files[rel] !== sha;
    var rows = own ? rowsOf(rel, text, sha) : result.rows[rel];
    var row = rows && rows[end];
    var old = ! own && stale.has(rel);
    if ( ! row ) return pending && old ? computing : null;
    return { classes: row.slice(1), sure: row[0] === 1 && ! old, why: old ? 'still computing' : row[0] ? null : 'a guess' };
  }

  return {
    receiver: receiver,
    changed: changed,
    start: function() { return refresh().catch(failed).then(settle); },
    // Resolves when no run is going on or waiting.
    idle: function() { return new Promise(function(done) { idle.push(done); settle(); }); },
    running: function() { return !! child; },
    runs: function() { return runs; },
    stale: stale,
    stop: function() {
      stopped = true;
      clearTimeout(timer);
      timer = null;
      if ( child ) child.kill('SIGKILL');
      settle();
    }
  };
}

module.exports = client;
