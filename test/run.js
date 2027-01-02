#!/usr/bin/env node

/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Entrypoint for the FOAM LSP test suite. The actual tests live under
// test/<category>.js — this file just boots the shared
// harness and loads each category in order so the aggregate run produces a
// single pass/fail tally.
//
// Usage: cd <foam3 or app root> && node <FOAM-LSP>/test/run.js

// Category files, "building blocks first" so a failure in the index surfaces before
// the handlers that depend on it. usageIndex (~79s) and navigation (~47s) do
// full-workspace scans and dominate the run; pass a category list to skip them
// while iterating on one area:
//   node <FOAM-LSP>/test/run.js                  # all
//   node <FOAM-LSP>/test/run.js diagnostics      # just diagnostics
//   node <FOAM-LSP>/test/run.js hover,completion # comma- or space-separated
//   node <FOAM-LSP>/test/run.js --jobs=4         # all, foamTests too, in 4 processes
//   node <FOAM-LSP>/test/run.js cli --bail       # stop at the first failure
var CATEGORIES = [
  'config', 'roots',
  'foamIndex', 'utilities', 'completion', 'hover', 'diagnostics',
  'i18n', 'codelens', 'scaffold', 'pom',
  'navigation', 'java', 'jrl', 'lint', 'lintCli', 'vscodeLint', 'bareCatch', 'oddNames', 'editorFeatures', 'typeHierarchy', 'usageIndex',
  'callHierarchy', 'pomValidation', 'pomNavigation', 'mcp', 'dispatch', 'startEdits', 'classify', 'typing', 'ftypechecks', 'cli', 'textStore', 'infer', 'inferServer', 'guides', 'runner', 'record', 'foamTests'
];

// Resolve the category list BEFORE booting the harness so an unknown name fails
// instantly instead of after the ~2s pmake boot.
var args      = process.argv.slice(2);
var jobs      = args.reduce(function(n, a) { var m = /^--jobs=([1-9]\d*)$/.exec(a); return m ? +m[1] : n; }, 0);
var bail      = args.indexOf('--bail') !== -1;
var requested = args.filter(function(a){ return ! /^--(jobs=[1-9]\d*|bail)$/.test(a); })
  .join(',').split(',').map(function(s){ return s.trim(); }).filter(Boolean);
var unknown   = requested.filter(function(c){ return CATEGORIES.indexOf(c) === -1; });
if ( unknown.length ) {
  console.error('Unknown categor' + (unknown.length > 1 ? 'ies' : 'y') + ': ' + unknown.join(', '));
  console.error('Available: ' + CATEGORIES.join(', '));
  process.exit(2);
}
// Run only when named: foamTests loads test-flagged poms into the shared
// registry, which every later category would then index.
var OPT_IN = [ 'foamTests' ];
var toRun = requested.length ?
  CATEGORIES.filter(function(c){ return requested.indexOf(c) !== -1; }) :
  CATEGORIES.filter(function(c){ return jobs || OPT_IN.indexOf(c) === -1; });

// The processes of a split run do everything below, each for its own groups.
if ( jobs ) {
  require('./parallel').run(toRun, jobs, OPT_IN, bail);
  return;
}

// This run's temp folder, for this process and every one it starts: two runs at once
// no longer write the same fixed file names. The name is short because a unix socket
// path under it must stay within macOS' 104 characters.
(function ownTmp() {
  var fs = require('fs'), path = require('path');
  var base = require('os').tmpdir(), prefix = 'frun-';
  // Ctrl+C skips the exit handler below: remove what a stopped run left an hour ago or more.
  fs.readdirSync(base).forEach(function(name) {
    if ( name.indexOf(prefix) !== 0 ) return;
    var old = path.join(base, name), st = fs.statSync(old, { throwIfNoEntry: false });
    if ( st && Date.now() - st.mtimeMs > 3600000 ) fs.rmSync(old, { recursive: true, force: true });
  });
  var dir = fs.mkdtempSync(path.join(base, prefix));
  process.env.TMPDIR = process.env.TEMP = process.env.TMP = dir;
  process.on('exit', function() { fs.rmSync(dir, { recursive: true, force: true }); });
})();

// The suite opens thousands of the checkout's sources, in this process and in
// every one it starts: they all come from one file (lib/textStore.js), which
// serves a text only while the file on disk is unchanged. FOAM_LSP_NO_CACHE=1
// reads the disk.
function serveTexts() {
  if ( process.env.FOAM_LSP_NO_CACHE ) return Promise.resolve();
  var roots = require('../lib/resolveFoam')(process.cwd());
  return require('../lib/textStore').open(roots).then(function(store) {
    if ( ! store ) return;
    var path = require('path');
    var file = path.join(require('os').tmpdir(), 'suite-texts.bin');
    store.share(file);
    return store.close().then(function() {
      process.env.FOAM_LSP_TEST_TEXTS = file;
      var preload = path.join(__dirname, 'servedTexts.js');
      process.env.NODE_OPTIONS = ( process.env.NODE_OPTIONS || '' ) + ' --require=' + JSON.stringify(preload);
      require(preload);
    });
  });
}

function runCategories() {
  var h = require('./_harness');
  h.counters.bail = bail;
  // It ends in the middle of a group: lines still queued for a pipe would be lost.
  if ( bail && process.stderr._handle && process.stderr._handle.setBlocking ) process.stderr._handle.setBlocking(true);

  // Each require() runs its category's tests against the shared harness.
  // Categories are synchronous by default; a category that needs async work
  // (e.g. mock-http-server tests) exports { done: <promise> } — collected
  // below so SUMMARY can't print/exit before that work finishes. Sync
  // categories export no `done` (module.exports defaults to {}), so they're
  // filtered out and change nothing about how they run.
  var pending = [];
  toRun.forEach(function(c){
    // A category that throws while loading is one failed category, not a failed
    // run. Without the catch the throw unwinds this forEach, every later
    // category goes unloaded, the Promise.all below is never reached, and the
    // process ends on an empty event loop — exit 0, no SUMMARY, and a run that
    // covered half the suite looks the same as a green one.
    var mod;
    try {
      mod = require('./' + c);
    } catch ( e ) {
      h.test(false, 'category ' + c + ' threw while loading — ' +
        ( e && e.stack ? e.stack : e ));
      return;
    }
    if ( mod && mod.done && typeof mod.done.then === 'function' ) pending.push(mod.done);
  });

  function printSummaryAndExit() {
    h.section('SUMMARY');
    console.error(h.counters.passes + ' passed, ' + h.counters.failures + ' failed');
    // Through a pipe the last lines are still queued; process.exit would drop them.
    process.stderr.write('', function() { process.exit(h.counters.failures > 0 ? 1 : 0); });
  }

  // .catch guard: a category whose own async code forgets to catch its
  // rejection (unlike i18n.js, which never lets `done` reject) must not take
  // the whole run down silently — record it as a failure via the harness
  // counter and still print SUMMARY / exit non-zero, same as any other FAIL.
  Promise.all(pending).then(printSummaryAndExit, function(err) {
    h.test(false, 'an async test category rejected — ' +
      ( err && err.stack ? err.stack : err ));
    printSummaryAndExit();
  });
}

// Under require.main only: FileModelCache evaluates .js files an editor opens, and an
// unguarded timer here once killed the LSP.
if ( require.main === module ) {
  // Nobody reads the output any more: the harness would report each EPIPE as a failure, for ever.
  process.stderr.on('error', function() { process.exit(1); });
  require('./_watchdog').start(240000, function() {
    console.error('\n\x1b[31m✘ WATCHDOG: no test finished for 240s — possible infinite loop. Aborting.\x1b[0m');
    process.exit(2);
  });
}

// Out of the promise, so that a throw reaches uncaughtException as before.
serveTexts().then(function() { setImmediate(runCategories); });
