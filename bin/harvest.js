#!/usr/bin/env node
/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Parses many source files in parallel, for the LSP's cold start
// (FoamIndex.startJob_).
//
//   node bin/harvest.js <params.json>
//
// params.json: { mode: 'usage' | 'models', roots, files, out, workers } plus,
// for 'usage', { classIds, propTypes, slotNames, kinds }, and optionally
// deadlineMs (default DEADLINE_MS) and sourceKey (src/sourceHash.js at the
// LSP's boot: when this checkout no longer matches it, nothing is parsed).
// This process only coordinates: it forks `workers` copies of itself, each
// boots foam3's core plus the LSP classes (~1-3 s, no project models), and hands
// them batches of files. It writes { results: { file: <the mode's row> },
// skipped, failed } to `out`: `skipped` counts files a worker threw on, `failed`
// says why each worker that did not finish cleanly stopped.
// `out` must sit in a folder of its own: when the parent that started this
// process over an ipc channel exits, that whole folder is removed.
'use strict';

var fs    = require('fs');
var path_ = require('path');

var BATCH       = 40;
// How long a worker may take to boot or to parse one batch before it is killed.
var DEADLINE_MS = 30000;

function coordinator(paramsFile) {
  var params   = JSON.parse(fs.readFileSync(paramsFile, 'utf8'));
  var deadline = params.deadlineMs || DEADLINE_MS;
  var files    = params.files.slice();
  var result   = {};
  var skipped  = 0;
  var failed   = [];
  var children = [];
  var alive    = 0;
  var t0       = Date.now();
  var log      = function(m) { if ( process.env.FOAM_LSP_TIMING ) fs.appendFileSync(params.out + '.log', ( Date.now() - t0 ) + ' ms ' + m + '\n'); };

  var written = false;
  function write() {
    written = true;
    log('done');
    fs.writeFileSync(params.out + '.tmp', JSON.stringify({ results: result, skipped: skipped, failed: failed }));
    fs.renameSync(params.out + '.tmp', params.out);
  }

  function finish() {
    write();
    process.exit(0);
  }

  // However this process ends, no worker outlives it, and the result is written:
  // the LSP's blocking wait cannot see this process exit, only the file.
  // The folder is gone only when the LSP gave up and removed it, or exited.
  process.on('exit', function() {
    children.forEach(function(c) { c.kill('SIGKILL'); });
    if ( ! written && fs.existsSync(path_.dirname(params.out)) ) {
      failed.push('the coordinator ended before every worker finished');
      write();
    }
  });
  process.on('SIGTERM', function() { process.exit(1); });
  // The LSP that started this job exited: nobody will read the result, so drop the folder too.
  process.on('disconnect', function() {
    fs.rmSync(path_.dirname(params.out), { recursive: true, force: true });
    process.exit(1);
  });
  process.on('uncaughtException', function(e) { failed.push('coordinator: ' + e.message); process.exit(1); });

  // A worker that stops answering (a file whose eval never returns) is killed,
  // and the files in its hands are left for the LSP to parse itself.
  var arm = function(c) {
    clearTimeout(c.timer);
    c.timer = setTimeout(function() { c.stalled = true; c.kill('SIGKILL'); }, deadline);
  };

  // Rows made by other code than the LSP booted on would be saved under its cache key.
  if ( params.sourceKey && require('../src/sourceHash')(params.roots.foam3) !== params.sourceKey ) {
    failed.push('the LSP or foam3 parse sources changed since the LSP started');
    finish();
  }

  for ( var i = 0 ; i < params.workers ; i++ ) {
    var child = require('child_process').fork(__filename, [ '--worker', paramsFile ], { silent: true });
    children.push(child);
    alive++;
    child.batch = 0;
    arm(child);
    child.on('message', function(msg) {
      // A message queued before the deadline kill would hand the next batch to a dead worker.
      if ( this.stalled ) return;
      if ( msg.error ) { this.error = msg.error; return; }
      if ( msg.ready ) log('worker ready');
      if ( msg.results ) Object.assign(result, msg.results);
      skipped += msg.skipped || 0;
      var next = files.splice(0, BATCH);
      this.batch = next.length;
      arm(this);
      if ( next.length ) this.send({ files: next });
      else this.send({ done: true });
    });
    // A failed fork or a send to a worker that just died; 'close' reports it.
    // A failed fork emits 'close' but never 'exit'.
    child.on('error', function(e) { this.error = this.error || e.message; });
    child.on('close', function(code, signal) {
      clearTimeout(this.timer);
      if ( this.stalled ) failed.push('a worker took over ' + deadline + ' ms and was killed with ' + this.batch + ' files');
      else if ( code !== 0 ) failed.push('a worker exited with ' + ( signal || code ) + ' holding ' + this.batch + ' files' + ( this.error ? ': ' + this.error : '' ));
      if ( --alive === 0 ) finish();
    });
    child.stdout.resume();
    child.stderr.resume();
  }
}

function worker(paramsFile) {
  var params = JSON.parse(fs.readFileSync(paramsFile, 'utf8'));
  console.log = console.warn = console.error = function() {};
  // Web-only code such as JsLib.installLib() reads 'document' on a later tick;
  // without this the worker dies right after it reports ready.
  // Any other error ends the worker, and the coordinator reports its message.
  var webOnly = function(e) {
    var message = e && e.message || String(e);
    if ( /\b(document|window)\b/.test(message) ) return;
    try { process.send({ error: message }, function() { process.exit(1); }); } catch ( x ) { process.exit(1); }
  };
  process.on('uncaughtException', webOnly);
  process.on('unhandledRejection', webOnly);
  globalThis.SILENT = false; globalThis.VERBOSE = false; globalThis.DRY_RUN = false;
  globalThis.HELP = false; globalThis.NOP = '';
  globalThis.__foamLSPRoots__ = params.roots;

  var pmake    = require(path_.join(params.roots.foam3, 'tools', 'pmake'));
  var buildlib = require(path_.join(params.roots.foam3, 'tools', 'buildlib'));
  buildlib.error = function() {};

  globalThis.__harvestReady__ = function() {
    var index = foam.parse.lsp.FoamIndex.create();
    var grammar;
    var handlers = {
      // The usage index's name lists, from the grammar. The grammar is built
      // from the lists in params, so it matches class ids as the LSP's own does.
      usage: function(file, text) {
        if ( ! grammar ) {
          index.getAllClassIds             = function() { return params.classIds; };
          index.getPropertyTypes           = function() { return params.propTypes; };
          index.getClassTypedPropertyNames = function() { return params.slotNames; };
          index.getClass                   = function() { return null; };
          grammar = foam.parse.lsp.FoamClassGrammar.create({ index: index });
        }
        var map   = grammar.collectAxiomPositions(text);
        var names = {};
        params.kinds.forEach(function(k) { names[k] = Object.keys(map[k] || {}); });
        return names;
      },
      // FoamIndex.fileModelSummary_'s rows.
      // The eval needs the classes a file builds on, which a worker does not
      // load (those 6000 models are the LSP's own boot); a file whose eval
      // stopped early returns fewer models than it has calls, and is left to
      // the LSP to eval itself.
      models: function(file, text) {
        var calls = foam.parse.lsp.FileClassifier.create().significantCalls(text).filter(function(c) {
          return c.name !== 'POM' && c.name !== 'SCRIPT';
        });
        var rows = index.modelRows_(text);
        if ( rows.length !== calls.length ) return null;
        return rows;
      }
    };
    var handle = handlers[params.mode];

    process.on('message', function(msg) {
      if ( msg.done ) process.exit(0);
      var results = {}, skipped = 0;
      msg.files.forEach(function(file) {
        try {
          var st   = fs.statSync(file);
          var text = fs.readFileSync(file, 'utf8');
          if ( params.mode === 'usage' && text.length > 2 * 1024 * 1024 ) return;
          var value = handle(file, text);
          // The row FoamIndex.diskCache_ stores for a file.
          if ( value ) results[file] = { mtimeMs: st.mtimeMs, size: st.size, value: value };
        } catch (e) { skipped++; /* left out: the caller parses it itself */ }
      });
      process.send({ results: results, skipped: skipped });
    });
    process.send({ ready: true, results: {} });
  };

  var makerDir = path_.relative(path_.join(params.roots.foam3, 'tools'), path_.join(__dirname, '..'));
  pmake.bind(buildlib, "-makers=Harvest -path='" + makerDir + "' -pom='" + path_.join(params.roots.foam3, 'src', 'pom') + "'")();
}

if ( process.argv[2] === '--worker' ) worker(process.argv[3]);
else coordinator(process.argv[2]);
