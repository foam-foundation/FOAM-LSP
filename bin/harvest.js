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
// for 'usage', { classIds, propTypes, slotNames, kinds }.
// This process only coordinates: it forks `workers` copies of itself, each
// boots foam3's core plus the LSP classes (~1-3 s, no project models), and hands
// them batches of files. It writes { file: <the mode's row> } to `out`.
'use strict';

var fs    = require('fs');
var path_ = require('path');

var BATCH = 40;

function coordinator(paramsFile) {
  var params  = JSON.parse(fs.readFileSync(paramsFile, 'utf8'));
  var files   = params.files.slice();
  var result  = {};
  var alive   = 0;
  var t0      = Date.now();
  var log     = function(m) { if ( process.env.FOAM_LSP_TIMING ) fs.appendFileSync(params.out + '.log', ( Date.now() - t0 ) + ' ms ' + m + '\n'); };

  function finish() {
    log('done');
    // Written even on failure, so a waiting LSP never stalls on a missing file.
    fs.writeFileSync(params.out + '.tmp', JSON.stringify(result));
    fs.renameSync(params.out + '.tmp', params.out);
    process.exit(0);
  }

  for ( var i = 0 ; i < params.workers ; i++ ) {
    var child = require('child_process').fork(__filename, [ '--worker', paramsFile ], { silent: true });
    alive++;
    child.on('message', function(msg) {
      if ( msg.ready ) log('worker ready');
      if ( msg.results ) Object.assign(result, msg.results);
      var next = files.splice(0, BATCH);
      if ( next.length ) this.send({ files: next });
      else this.send({ done: true });
    });
    child.on('exit', function() {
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
  var webOnly = function(e) {
    if ( ! /\b(document|window)\b/.test(e && e.message || '') ) process.exit(1);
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
        return { names: names };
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
        return { size: fs.statSync(file).size, models: rows };
      }
    };
    var handle = handlers[params.mode];

    process.on('message', function(msg) {
      if ( msg.done ) process.exit(0);
      var results = {}, skipped = 0;
      msg.files.forEach(function(file) {
        try {
          var mtimeMs = fs.statSync(file).mtimeMs;
          var text    = fs.readFileSync(file, 'utf8');
          if ( params.mode === 'usage' && text.length > 2 * 1024 * 1024 ) return;
          var row = handle(file, text);
          if ( row ) results[file] = Object.assign({ mtimeMs: mtimeMs }, row);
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
