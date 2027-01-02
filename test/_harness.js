/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Shared harness for the split LSP test suite. Boots pmake exactly once (via
// node's module cache), wires up the common handlers, and exposes counters +
// test()/section() helpers for every category file to share.
//
// Individual category files under test/*.js require this
// module and read the counters / shared instances from it. The entrypoint
// run.js reads `counters` at the end to drive its exit code.

console.log = function() { console.error.apply(console, arguments); };
console.warn = function() { console.error.apply(console, arguments); };
globalThis.SILENT = false; globalThis.VERBOSE = false;
globalThis.DRY_RUN = false; globalThis.HELP = false; globalThis.NOP = '';

// `test` below is a hoisted function declaration, so the handlers can call it
// from up here. `counters` is not: a `var` holds `undefined` until its
// assignment RUNS, and an exception during the pmake boot fires the handler
// long before that. Declared here so `test` has its counter however early the
// throw lands — read from below the boot, the handler instead throws a
// TypeError of its own, which node treats as fatal (exit 7) and which replaces
// the real error in the output.
var counters = { passes: 0, failures: 0, bail: false };
// Groups share a process, and some silence console.error for a while: a failure must show even then.
var say = console.error;
var watchdog = require('./_watchdog');

// Flipped once the boot below has been stripped. The detach in the handler is
// right only during that boot: afterwards withServerLane has its own live
// server on stdin, and detaching there kills the lane the surviving tests are
// still talking to.
var booted_ = false;

process.on('unhandledRejection', function(e) {});
process.on('uncaughtException', function(e) {
  // Installing a listener at all suppresses node's default crash, so an error
  // that escapes to here leaves no trace of its own. Set the exit code before
  // anything else: a throw out of this module's own load never reaches
  // run.js's summary, so the FAIL line below would otherwise be
  // printed by a process that still exits 0.
  process.exitCode = 1;
  // ...and, for a boot-time throw only, detach stdin in the same breath.
  // server.js's start() installs an 'end' listener that calls process.exit(0),
  // and a throw during the boot below lands BEFORE the detach down there ever
  // runs. That listener then fires on the first event-loop turn and its
  // exit(0) overrides the code set one line up, so the run reports green with
  // the FAIL line right there in the log.
  if ( ! booted_ ) detachStdin_();
  test(false, 'uncaught exception — ' + ( e && e.stack ? e.stack : e ));
});

// A server a test starts runs no inference over the checkout; test/infer.js runs its own.
process.env.FOAM_LSP_NO_INFER = '1';

var path = require('path');
var fs = require('fs');
var resolveFoam = require('../lib/resolveFoam');
var roots = resolveFoam(process.cwd());
globalThis.__foamLSPRoots__ = roots;
var pmake = require(path.join(roots.foam3, 'tools', 'pmake'));
var buildlib = require(path.join(roots.foam3, 'tools', 'buildlib'));
buildlib.error = function() { /* suppress fatal errors during boot */ };

var pomPath = path.resolve(process.cwd(), 'pom');
// Same maker lookup as bin/lsp-start.js: -path from foam3's tools/ to this repo.
var makerDir = path.relative(path.join(roots.foam3, 'tools'), path.join(__dirname, '..'));
pmake.bind(buildlib, "-makers=LSP -path='" + makerDir + "' -pom='" + pomPath + "'")();

// The LSP maker's end() hook (LSPMaker.js) calls server.js's start() as a
// side effect of loading the LSP source files for class registration —
// start() wires process.stdin.on('end', ...) -> process.exit(0), correct
// for a real LSP process (exit when the client's pipe closes) but fatal
// here: this harness's stdin is never an attached client, so it hits EOF
// on the very first event-loop turn once anything yields to it (an
// `await`), and process.exit(0) fires before the awaited work — e.g. a
// fetch in the i18n category's mock-server tests — gets a chance to
// finish. Every purely-synchronous category finishes (and calls its own
// process.exit via run.js) before the loop ever turns, so this
// went unnoticed until an async category existed. Strip the listeners
// server.js installed so this process's stdin is inert.
function detachStdin_() {
  process.stdin.removeAllListeners('data');
  process.stdin.removeAllListeners('end');
  process.stdin.pause();
}
detachStdin_();
booted_ = true;

// The suite's fixtures (test/fixtures) sit outside the workspace the LSP
// walks: inside foam3 they lived under tools/tests/lsp/, so the workspace
// .jrl walk found them. Add their journals to that walk so the tests built on
// pom-less fixture directories (jrlservices/*) see them as before.
var FIXTURE_JRLS = [];
(function collect(dir) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function(e) {
    var p = path.join(dir, e.name);
    if ( e.isDirectory() ) collect(p);
    else if ( e.name.endsWith('.jrl') ) FIXTURE_JRLS.push(fs.realpathSync(p));
  });
})(path.join(__dirname, 'fixtures'));
var FoamIndexProto_  = foam.parse.lsp.FoamIndex.prototype;
var workspaceWalk_   = FoamIndexProto_.findWorkspaceJrlFiles_;
FoamIndexProto_.findWorkspaceJrlFiles_ = function(opt_root) {
  var out = workspaceWalk_.call(this, opt_root);
  // A caller that names its own root (LintHandler over a temp tree) wants
  // that tree and nothing else.
  if ( opt_root ) return out;
  return out.concat(FIXTURE_JRLS.filter(function(p) { return out.indexOf(p) === -1; }));
};

// Test helpers

// The longest one wait of the suite may take, a server's boot inside it, and the
// longest the run may go without a finished test.
var WAIT_MS = 150000;
function test(condition, message) {
  watchdog.testFinished();
  if ( condition ) {
    counters.passes++;
    say('  \x1b[32m✓\x1b[0m ' + message);
  } else {
    counters.failures++;
    say('  \x1b[31m✘ FAIL:\x1b[0m ' + message);
    if ( counters.bail ) {
      say('\n=== SUMMARY ===\n' + counters.passes + ' passed, 1 failed (stopped at the first failure)');
      process.exit(1);
    }
  }
}

function section(name) {
  say('\n\x1b[1m=== ' + name + ' ===\x1b[0m');
}

// Serializes the "server lane" test blocks — the ones that boot server.js
// in-process and talk to it over real JSON-RPC framing. Such a block owns two
// process-wide singletons for its duration: the process.stdin 'data' listener
// (which is how messages reach the server) and the process.stdout.write patch
// (which is how replies are captured). Two lanes running concurrently would
// cross-talk — each server would see the OTHER lane's messages — and their
// finally-blocks would restore each other's stdout patch instead of the real
// write. Categories run their lane through here so only one is ever live.
var laneQueue_ = Promise.resolve();

function withServerLane(fn) {
  var run = laneQueue_.then(function() { return fn(); });
  // Chain on a settled-either-way copy: one lane's failure must not skip the
  // lanes queued behind it.
  laneQueue_ = run.then(function() {}, function() {});
  return run;
}

// The groups that change the cache variables of this process (FOAM_LSP_CACHE_DIR), one after
// the other: each leaves them as they were.
var cacheQueue_ = Promise.resolve();
function withCacheDir(fn) {
  var run = cacheQueue_.then(fn);
  cacheQueue_ = run.then(function() {}, function() {});
  return run;
}

// Shared sample files used by several categories (real-file
// coverage, workspace analyzer).
var TEST_FILES = [
  'foam3/src/foam/lang/types.js',
  'foam3/src/foam/parse/parse.js',
  'foam3/src/foam/core/controller/ApplicationController.js',
  'foam3/src/foam/lang/Enum.js',
  'foam3/src/foam/parse/SimpleQueryParser.js'
];

// Shared FOAM LSP instances. The original monolithic test file relied
// on vars like `cache`, `analyzer`, `defHandler` being
// declared in one section and referenced by tests 1000+ lines later. After
// the category split those tests live in different modules, so every
// shared instance must be instantiated once here and pulled from each
// category file.
var index             = foam.parse.lsp.FoamIndex.create();
var cache             = foam.parse.lsp.FileModelCache.create();
var analyzer          = foam.parse.lsp.CursorAnalyzer.create();
var completionHandler = foam.parse.lsp.handlers.CompletionHandler.create({ index: index });
var memberHandler     = foam.parse.lsp.handlers.MemberCompletionHandler.create({ index: index });
var cssTokenResolver  = foam.parse.lsp.CSSTokenResolver.create();
cssTokenResolver.loadFromRegistry();
var hoverHandler      = foam.parse.lsp.handlers.HoverHandler.create({ index: index, cssTokenResolver: cssTokenResolver });
var diagHandler       = foam.parse.lsp.handlers.DiagnosticsHandler.create({ index: index });
var i18nHandler       = foam.parse.lsp.handlers.I18nHandler.create({ index: index, cache: cache });
var defHandler        = foam.parse.lsp.handlers.DefinitionHandler.create({ index: index });
var semanticHandler   = foam.parse.lsp.handlers.SemanticTokenHandler.create({ index: index, cache: cache });

module.exports = {
  roots:             roots,
  workspaceWalk:     workspaceWalk_,   // the walk without the fixture journals
  counters:          counters,
  WAIT_MS:           WAIT_MS,
  test:              test,
  section:           section,
  withServerLane:    withServerLane,
  withCacheDir:      withCacheDir,
  path:              path,
  fs:                fs,
  Q:                 String.fromCharCode(39),
  TEST_FILES:        TEST_FILES,
  index:             index,
  cache:             cache,
  analyzer:          analyzer,
  completionHandler: completionHandler,
  memberHandler:     memberHandler,
  cssTokenResolver:  cssTokenResolver,
  hoverHandler:      hoverHandler,
  diagHandler:       diagHandler,
  i18nHandler:       i18nHandler,
  defHandler:        defHandler,
  semanticHandler:   semanticHandler,

  // Class id constants referenced across multiple category files.
  SFV:               'foam.u2.filter.properties.StringFilterView'
};
