/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Server DISPATCH tests: spawn the real entry point as a child process and
// speak LSP over its stdio pipes. Handler-level tests walk in the back door
// (call handle() directly); these prove the front door routes there too.
// Exists because the pom-validation lane shipped fully unit-tested yet
// unreachable — didOpen's isFoamFile gate never sent a pom.js to the handler
// at all.

var h = require('./_harness');
var test = h.test, section = h.section;

var cp   = require('child_process');
var fs   = require('fs');
var os   = require('os');
var path = require('path');

var root = fs.mkdtempSync(path.join(os.tmpdir(), 'lspd-'));
fs.writeFileSync(path.join(root, 'A.js'), '// exists\n');
var POM_URI     = 'file://' + path.join(root, 'pom.js');
var CLASS_URI   = 'file://' + path.join(root, 'B.js');
var CREATED     = path.join(root, 'C.js');
var CREATED_URI = 'file://' + CREATED;
var BAD_POM     = "foam.POM({\n  name: 'd',\n  files: [\n" +
  "    { name: 'A', flags: 'js |java' }\n  ]\n});\n";
var CLEAN_POM   = BAD_POM.replace('js |java', 'js|java');
var MISSING_POM = BAD_POM.replace("'A', flags: 'js |java'", "'C', flags: 'js|java'");
var CLASS_SRC   = "foam.CLASS({\n  package: 'd',\n  name: 'B',\n  properties: [\n" +
  "    'alpha',\n    'beta'\n  ],\n  methods: [\n    function go() { return this.alpha; }\n  ]\n});\n";
var CREATED_SRC = "foam.CLASS({\n  package: 'd',\n  name: 'C'\n});\n";
fs.writeFileSync(path.join(root, 'pom.js'), BAD_POM);

// The real entry point is lsp-start.js (server.js only exports start()) —
// the same script the VS Code, Zed, Emacs and MCP clients all spawn, with the
// same [pomPath] arg: the boot pmake-loads FOAM through that pom, so it must
// be the repo's own pom (a bare fixture pom can't bootstrap foam.CLASS).
//
// Why a child process rather than h.withServerLane, the in-process lane
// config.js and i18n.js use: that lane boots server.js and does its own
// didOpen -> publishDiagnostics round trips, so it covers server.js dispatch
// and would catch the pom bug below just as well. What it cannot cover is
// lsp-start.js itself — its arg handling, pom resolution and console/global
// setup — and this is the suite's only test that loads that file (mcp.js
// deliberately stops short of spawning it). A break there leaves every
// in-process test green and every real editor dead: the same
// unreachable-lane failure this file exists for, one level up. The child also
// frames over real OS pipes instead of process.stdin.emit('data').
// Measured marginal cost of the second boot: 2.5s (config alone 4.0s,
// config,dispatch 6.6s).
var repoRoot   = h.roots.foam3;
var serverPath = path.join(__dirname, '..', 'bin', 'lsp-start.js');
var child = cp.spawn(process.execPath, [ serverPath, path.join(repoRoot, 'pom') ], {
  cwd: repoRoot, stdio: [ 'pipe', 'pipe', 'pipe' ], env: Object.assign({}, process.env, { FOAM_LSP_TIMING: '1', FOAM_LSP_CACHE_DIR: path.join(root, 'cache') })
});

// stderr is KEPT (not 'ignore'): it carries the child's boot log and any
// stack it dies on, and a failing wait quotes its tail. Same reason
// child.on('error') is handled — _harness.js's uncaughtException hook
// swallows throws, so an ENOENT spawn would otherwise present as a silent
// wait timeout with nothing to read.
var childErr = '', spawnError = null;
child.stderr.on('data', function(c) { childErr += c.toString(); });
child.on('error', function(e) { spawnError = e; });

var nextId = 1;
function send(method, params, isRequest) {
  var msg = { jsonrpc: '2.0', method: method, params: params };
  if ( isRequest ) msg.id = nextId++;
  var body = JSON.stringify(msg);
  child.stdin.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
  return msg.id;
}

// Frame parser + waiters: waitFor(pred, what) resolves with the first decoded
// message matching pred (checks backlog first, so races can't drop one).
//
// The deadline is PER WAIT and it names the wait: one deadline spanning the
// whole file would report "timed out" with no clue which step hung, which is
// exactly what a reverted server.js produces. Each timer is ref'd, so a
// pending wait also holds the event loop open — without that, node's loop
// empties once the child is idle and the runner exits 0 with no SUMMARY.
var backlog = [], waiters = [], buf = Buffer.alloc(0);
function deliver(m) {
  for ( var i = 0 ; i < waiters.length ; i++ ) {
    if ( waiters[i].pred(m) ) {
      var w = waiters.splice(i, 1)[0];
      clearTimeout(w.timer);
      return w.resolve(m);
    }
  }
  backlog.push(m);
}
function waitFor(pred, what) {
  for ( var i = 0 ; i < backlog.length ; i++ ) {
    if ( pred(backlog[i]) ) return Promise.resolve(backlog.splice(i, 1)[0]);
  }
  return new Promise(function(resolve, reject) {
    var w = { pred: pred, resolve: resolve };
    w.timer = setTimeout(function() {
      var i = waiters.indexOf(w);
      if ( i !== -1 ) waiters.splice(i, 1);
      reject(new Error('timed out after ' + h.WAIT_MS + 'ms waiting for ' + what +
        ( spawnError ? '\n    spawn failed: ' + spawnError.message : '' ) +
        ( childErr ? '\n    child stderr tail: ' + childErr.slice(-600) : '' )));
    }, h.WAIT_MS);
    waiters.push(w);
  });
}
child.stdout.on('data', function(chunk) {
  buf = Buffer.concat([ buf, chunk ]);
  for ( ; ; ) {
    var hEnd = buf.indexOf('\r\n\r\n');
    if ( hEnd === -1 ) return;
    var len = parseInt(/Content-Length: (\d+)/.exec(buf.slice(0, hEnd).toString())[1], 10);
    if ( buf.length < hEnd + 4 + len ) return;
    deliver(JSON.parse(buf.slice(hEnd + 4, hEnd + 4 + len).toString()));
    buf = buf.slice(hEnd + 4 + len);
  }
});

function diagsFor(uri, what) {
  return waitFor(function(m) {
    return m.method === 'textDocument/publishDiagnostics' && m.params.uri === uri;
  }, what).then(function(m) { return m.params.diagnostics; });
}

// section() is called INSIDE the async body, not at require time: every
// assertion here resolves after the awaits, so a header printed at module
// load would sit ~200 lines above its own ticks in the full-suite log.
module.exports.done = (async function() {
  section('server dispatch — pushDiagnostics routing over real stdio');

  var initId = send('initialize', {
    processId: process.pid,
    rootUri:   'file://' + root,
    capabilities: {}
  }, true);
  await waitFor(function(m) { return m.id === initId; }, 'the initialize response');
  send('initialized', {});

  // didOpen of a pom.js must produce a diagnostics PUSH — this is the exact
  // path that was dead (the isFoamFile gate this branch replaces excluded
  // foam.POM by design).
  send('textDocument/didOpen', { textDocument: {
    uri: POM_URI, languageId: 'javascript', version: 1, text: BAD_POM } });
  var d1 = await diagsFor(POM_URI, 'the didOpen(pom.js) diagnostics push');
  test(/textStore \{"hits":[1-9]/.test(childErr), 'the boot reads its sources from the text store');
  test(d1.length === 1 && d1[0].code === 'pom-flag-whitespace',
    'didOpen(pom.js) pushes the pom-flag-whitespace diagnostic through the wire');

  // didChange to a clean pom must push an EMPTY set (squiggle clears).
  send('textDocument/didChange', {
    textDocument: { uri: POM_URI, version: 2 },
    contentChanges: [ { text: CLEAN_POM } ]
  });
  var d2 = await diagsFor(POM_URI, 'the didChange(clean pom) diagnostics push');
  test(d2.length === 0, 'didChange to a clean pom pushes an empty diagnostics set');

  // Widening the gate must not have broken the class lane: a foam.CLASS
  // didOpen still produces its own push.
  send('textDocument/didOpen', { textDocument: {
    uri: CLASS_URI, languageId: 'javascript', version: 1, text: CLASS_SRC } });
  var d3 = await diagsFor(CLASS_URI, 'the didOpen(foam.CLASS) diagnostics push');
  test(Array.isArray(d3), 'didOpen(foam.CLASS file) still pushes on the class lane');

  // ---- T1 characterization: pin today's dispatch behavior so the route-
  // table / classifyFile refactors diff against reality, not intention. ----

  function request(method, params) {
    var id = send(method, params, true);
    return waitFor(function(m) { return m.id === id; });
  }

  // jrl lane: a .jrl didOpen produces its own push (pushJrlDiagnostics).
  var JRL_URI = 'file://' + path.join(root, 'seed.jrl');
  send('textDocument/didOpen', { textDocument: {
    uri: JRL_URI, languageId: 'javascript', version: 1,
    text: 'p({"class":"d.B","p":"x"})\n' } });
  var dj = await diagsFor(JRL_URI, 'the didOpen(.jrl) diagnostics push');
  test(Array.isArray(dj), 'didOpen(.jrl) pushes on the jrl lane');

  // Plain JS gets NO push. Absence is proven by ordering: stdin is one
  // ordered pipe, so once the hover REQUEST on the plain doc answers, its
  // didOpen was fully processed — any push would already sit in backlog.
  var PLAIN_URI = 'file://' + path.join(root, 'plain.js');
  send('textDocument/didOpen', { textDocument: {
    uri: PLAIN_URI, languageId: 'javascript', version: 1,
    text: 'var alpha = 1;\nvar config = {\n  methods: [\n    "one",\n    "two"\n  ]\n};\nmodule.exports = alpha;\n' } });
  var hoverPlain = await request('textDocument/hover', {
    textDocument: { uri: PLAIN_URI }, position: { line: 0, character: 5 } });
  test(hoverPlain.result === null,
    'hover on a non-FOAM doc answers null (guard characterization)');
  test(! backlog.some(function(m) {
      return m.method === 'textDocument/publishDiagnostics' && m.params.uri === PLAIN_URI;
    }),
    'plain JS didOpen produced no diagnostics push');

  // Guard on the pom doc: hover answers null — pom files are not class
  // docs, and today every doc-kind guard falls back to the empty answer.
  var hoverPom = await request('textDocument/hover', {
    textDocument: { uri: POM_URI }, position: { line: 0, character: 2 } });
  test(hoverPom.result === null, 'hover on a pom doc answers null');

  // A .java file is no FOAM class, and definition still answers in it.
  var JAVA_URI = 'file://' + path.join(root, 'Hand.java');
  send('textDocument/didOpen', { textDocument: { uri: JAVA_URI, languageId: 'java', version: 1,
    text: 'import foam.util.SafetyUtil;\nclass Hand {\n  SafetyUtil u;\n}\n' } });
  var defJava = await request('textDocument/definition', {
    textDocument: { uri: JAVA_URI }, position: { line: 2, character: 4 } });
  test(!! defJava.result && /SafetyUtil\.java$/.test(defJava.result.uri),
    'definition answers in a .java file (got ' + JSON.stringify(defJava.result) + ')');

  var javaDiag = await request('textDocument/diagnostic', { textDocument: { uri: JAVA_URI } });
  test(!! javaDiag.result && javaDiag.result.foamUnchecked === true, 'a .java file is answered as not checked, got: ' + JSON.stringify(javaDiag));

  var CALL_URI = JAVA_URI.replace('Hand', 'Call');
  send('textDocument/didOpen', { textDocument: { uri: CALL_URI, languageId: 'java', version: 1,
    text: 'class Call {\n  void go(foam.core.logger.LogMessageDAO d) {\n    d.put_(x, obj);\n  }\n}\n' } });
  var hovJava = await request('textDocument/hover', { textDocument: { uri: CALL_URI }, position: { line: 2, character: 7 } });
  test(!! hovJava.result && /put_/.test(hovJava.result.contents.value),
    'hover answers in a .java file (got ' + JSON.stringify(hovJava.result) + ')');
  var typeJava = await request('textDocument/typeDefinition', { textDocument: { uri: CALL_URI }, position: { line: 2, character: 4 } });
  test(!! typeJava.result && /LogMessageDAO\.js$/.test(typeJava.result.uri),
    'typeDefinition answers in a .java file (got ' + JSON.stringify(typeJava.result) + ')');
  var sigJava = await request('textDocument/signatureHelp', { textDocument: { uri: CALL_URI }, position: { line: 2, character: 14 } });
  test(!! sigJava.result && sigJava.result.signatures[0].label === 'put_(x, obj)',
    'signatureHelp answers in a .java file (got ' + JSON.stringify(sigJava.result) + ')');

  var unread = await request('textDocument/diagnostic', { textDocument: { uri: 'file://' + path.join(root, 'absent.js') } });
  test(!! unread.error && ! unread.result, 'a file that cannot be read is not answered as clean, got: ' + JSON.stringify(unread));
  var noUri = await request('textDocument/diagnostic', { textDocument: {} });
  test(!! noUri.error && noUri.error.code === -32602, 'diagnostics without a uri is a bad request, got: ' + JSON.stringify(noUri));

  // References read the open documents, named by their real paths.
  var link = path.join(root, 'link'), real = path.join(root, 'held');
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, 'Held.js'), '');
  fs.symlinkSync(real, link);
  var HELD = 'file://' + path.join(link, 'Held.js');
  send('textDocument/didOpen', { textDocument: { uri: HELD, languageId: 'javascript', version: 1,
    text: "foam.CLASS({\n  package: 'd',\n  name: 'Held',\n  extends: 'foam.u2.tag.Image'\n});\n" } });
  var refs = await request('textDocument/references', { textDocument: { uri: HELD },
    position: { line: 3, character: 22 }, context: { includeDeclaration: false } });
  var mine = ( refs.result || [] ).filter(function(l) { return /Held\.js$/.test(l.uri); });
  test(mine.length === 1 && mine[0].uri === 'file://' + fs.realpathSync(path.join(real, 'Held.js')),
    'references list the unsaved text of an open document, once (got ' + JSON.stringify(mine) + ')');

  fs.chmodSync(real, 0);
  refs = await request('textDocument/references', { textDocument: { uri: HELD },
    position: { line: 3, character: 22 }, context: { includeDeclaration: false } });
  fs.chmodSync(real, 0o700);
  test(( refs.result || [] ).some(function(l) { return ! /Held\.js$/.test(l.uri); }), 'and an open document in a folder that can no longer be read does not end the search (got ' + JSON.stringify(refs).slice(0, 200) + ')');

  // Unknown method: -32601, the JSON-RPC method-not-found contract.
  // A uri that is no string makes the check itself throw.
  var threw = await request('textDocument/diagnostic', { textDocument: { uri: 5 } });
  test(!! threw.error && /^textDocument\/diagnostic failed: /.test(threw.error.message), 'a check that throws answers an error, got: ' + JSON.stringify(threw));
  var unknown = await request('foam/noSuchMethod', {});
  test(!! unknown.error && unknown.error.code === -32601,
    'unknown request method answers -32601');

  // didSave re-push lane (reindex loop): the saved pom re-pushes its
  // diagnostics — the doc holds the CLEAN text from the didChange above,
  // so the re-push is an empty set.
  send('textDocument/didSave', { textDocument: { uri: POM_URI } });
  var dSave = await diagsFor(POM_URI, 'the didSave(pom.js) reindex re-push');
  test(Array.isArray(dSave) && dSave.length === 0,
    'didSave(pom.js) re-pushes through the reindex lane');

  // ---- Every table-driven document request, over the wire ----------------
  // server.js answers twelve requests from one DOC_REQUESTS row each. A wrong
  // handler or argument in a row is invisible to the handler unit tests (they
  // call the handler directly) and to a green suite, because nothing else
  // sends these methods. This list is deliberately a SECOND copy of the
  // routing intent: if it drifts from the table, one of the two is wrong.
  var ROUTED = [
    { m: 'textDocument/documentSymbol',       list: true },
    { m: 'textDocument/references',           list: true },
    { m: 'textDocument/codeLens',             list: true },
    { m: 'textDocument/inlayHint',            list: true },
    { m: 'textDocument/implementation',       list: true },
    { m: 'textDocument/foldingRange',         list: true, anyDoc: true },
    { m: 'textDocument/documentHighlight',    list: true, anyDoc: true },
    { m: 'textDocument/codeAction',           list: true, anyDoc: true },
    { m: 'textDocument/signatureHelp'  },
    { m: 'textDocument/prepareRename'  },
    { m: 'textDocument/rename'         },
    { m: 'textDocument/prepareTypeHierarchy' },
    { m: 'textDocument/typeDefinition' },
    { m: 'textDocument/prepareCallHierarchy' },
    { m: 'textDocument/documentColor',        list: true },
    { m: 'textDocument/colorPresentation',    list: true },
    // documentLink's row IS anyDoc, but its handler answers [] for a plain
    // doc (it links only in class files and journals), so the plain-doc
    // answer here is the empty one. The .jrl request further down is what
    // proves the row lets a non-class document through.
    { m: 'textDocument/documentLink',         list: true }
  ];

  // The context carries a real diagnostic because codeAction is diagnostic-
  // driven end to end (CodeActionHandler.handle returns [] the moment
  // context.diagnostics is empty). Without one it answers [] on every
  // document, which would make its anyDoc guard untestable — the same blind
  // spot that let foldingRange's flag go unchecked. Every other route ignores
  // context, so one shared params shape stays fine.
  var QUOTE_DIAG = {
    message: "Use single quotes for FOAM class references: 'foam.u2.View'",
    range:   { start: { line: 0, character: 0 }, end: { line: 0, character: 9 } },
    severity: 2
  };

  function routeParams(uri) {
    return { textDocument: { uri: uri }, position: { line: 2, character: 4 },
             newName: 'Renamed', range: QUOTE_DIAG.range,
             context: { diagnostics: [ QUOTE_DIAG ] } };
  }

  for ( var ri = 0 ; ri < ROUTED.length ; ri++ ) {
    var route = ROUTED[ri];
    var onClass = await request(route.m, routeParams(CLASS_URI));
    test(! onClass.error && onClass.result !== undefined,
      route.m + ' answers a class doc without an error');

    // The plain-doc answer is where the guard is actually pinned, and the two
    // guards need OPPOSITE assertions. A class-gated route must answer empty.
    // An anyDoc route must answer NON-empty — skipping the check for those (an
    // earlier version of this file did) let a row silently lose its anyDoc
    // flag, because "guard refused" and "handler ran and found nothing" are
    // the same empty answer over the wire. So the plain fixture is built to
    // give every anyDoc route something real to find.
    var onPlain = await request(route.m, routeParams(PLAIN_URI));
    if ( route.anyDoc ) {
      test(Array.isArray(onPlain.result) && onPlain.result.length > 0,
        route.m + ' RAN on a non-class doc, proving its anyDoc guard');
    } else {
      test(route.list ? ( Array.isArray(onPlain.result) && onPlain.result.length === 0 )
                      : onPlain.result === null,
        route.m + ' answers the empty ' + ( route.list ? '[]' : 'null' ) + ' on a non-class doc');
    }
  }

  // Three routes whose answer on this fixture is NON-empty, so each one
  // separates "the row is right" from "the handler ran and found nothing".
  var syms = await request('textDocument/documentSymbol', routeParams(CLASS_URI));
  test(Array.isArray(syms.result) && syms.result.length > 0,
    'documentSymbol returns real symbols, so its row passes text and uri');

  // An unsaved line above the class: rename answers for the buffer, not the disk.
  var DEF = h.index.getFilePath('foam.dao.ResetListener'), DEF_URI = 'file://' + DEF;
  var onDisk = fs.readFileSync(DEF, 'utf8');
  send('textDocument/didOpen', { textDocument: { uri: DEF_URI, languageId: 'javascript', version: 1,
    text: "// 'foam.dao.ResetListener'\n" + onDisk } });
  var ren = await request('textDocument/rename', { textDocument: { uri: DEF_URI },
    position: { line: 0, character: 6 }, newName: 'Renamed' });
  var nameLine = onDisk.split('\n').findIndex(function(l) { return /name: 'ResetListener'/.test(l); }) + 1;
  test(ren.result && ren.result.changes[DEF_URI].some(function(e) { return e.newText === 'Renamed' && e.range.start.line === nameLine; }),
    'rename reads the open buffer, not the file on disk');

  var folds = await request('textDocument/foldingRange', routeParams(CLASS_URI));
  test(Array.isArray(folds.result) && folds.result.length > 0,
    'foldingRange returns real ranges for the multi-line properties array');

  // documentHighlight is the anyDoc proof: the plain doc names `alpha` twice,
  // and the position below sits on the first one. A row that lost anyDoc
  // would answer the empty [] here instead.
  var hl = await request('textDocument/documentHighlight',
    { textDocument: { uri: PLAIN_URI }, position: { line: 0, character: 5 } });
  test(Array.isArray(hl.result) && hl.result.length > 1,
    'documentHighlight runs on a NON-class doc and finds both uses of alpha');

  // documentLink's anyDoc proof: a journal is not a class doc, so a row that
  // lost anyDoc answers [] here instead of the link on the "class" value.
  var LINK_JRL_URI = 'file://' + path.join(root, 'links.jrl');
  send('textDocument/didOpen', { textDocument: {
    uri: LINK_JRL_URI, languageId: 'javascript', version: 1,
    text: 'p({"class":"foam.dao.MDAO"})\n' } });
  var jl = await request('textDocument/documentLink', { textDocument: { uri: LINK_JRL_URI } });
  test(Array.isArray(jl.result) && jl.result.length === 1 &&
       /MDAO\.js#L\d+$/.test(jl.result[0].target),
    'documentLink runs on a .jrl doc and links its "class" value to the class file');

  // pom-file-missing is a DISK check, so the save that clears it is the save
  // creating the named file — a file the pom's own axiom state knows nothing
  // about, which is why the open-pom re-push can't be gated on the
  // affected-class set the way the class lane is.
  send('textDocument/didChange', {
    textDocument: { uri: POM_URI, version: 3 },
    contentChanges: [ { text: MISSING_POM } ]
  });
  var d4 = await diagsFor(POM_URI, 'the diagnostics push for a pom naming a missing file');
  test(d4.length === 1 && d4[0].code === 'pom-file-missing',
    'a pom entry naming a file that is not on disk reports pom-file-missing');

  fs.writeFileSync(CREATED, CREATED_SRC);
  send('textDocument/didOpen', { textDocument: {
    uri: CREATED_URI, languageId: 'javascript', version: 1, text: CREATED_SRC } });
  await diagsFor(CREATED_URI, 'the didOpen push for the newly created file');
  send('textDocument/didSave', { textDocument: { uri: CREATED_URI } });
  var d5 = await diagsFor(POM_URI, 're-push of the open pom after the missing file is saved');
  test(d5.length === 0,
    'saving the file a pom entry names clears pom-file-missing on the open pom');

  // The class->file map is built from the POMs at boot, and this fixture pom
  // is not one of them. The didSave above must index C.js itself: the save
  // re-registers d.C, so resolveSymbol finds the class, but its uri comes
  // from the file map and stays null until a restart. Same for
  // workspace/symbol, which drops any hit without a file.
  var byName = await request('foam/byName', { name: 'd.C', op: 'definition' });
  test(byName.result && byName.result[0] && byName.result[0].uri === CREATED_URI,
    'foam/byName definition reaches the file created after boot');
  var wsSym = await request('workspace/symbol', { query: 'C' });
  test(Array.isArray(wsSym.result) && wsSym.result.some(function(r) {
      return r.location && r.location.uri === CREATED_URI; }),
    'workspace/symbol lists the class created after boot');

  // A closed file the scan reaches gets the checks an open one gets: the
  // CSS tokens, which only the server's own handler is given.
  var CLOSED = path.join(root, 'E.js'), CLOSED_URI = 'file://' + CLOSED;
  var CLOSED_SRC = "foam.CLASS({\n  package: 'd',\n  name: 'E',\n  extends: 'd.C',\n" +
    "  css: `<< { color: $noSuchToken; }`\n});\n";
  fs.writeFileSync(CLOSED, CLOSED_SRC);
  send('textDocument/didOpen', { textDocument: {
    uri: CLOSED_URI, languageId: 'javascript', version: 1, text: CLOSED_SRC } });
  await diagsFor(CLOSED_URI, 'the didOpen push for the subclass');
  send('textDocument/didSave', { textDocument: { uri: CLOSED_URI } });
  await diagsFor(CLOSED_URI, 'the didSave push for the subclass');
  send('textDocument/didClose', { textDocument: { uri: CLOSED_URI } });
  await request('textDocument/hover', {
    textDocument: { uri: PLAIN_URI }, position: { line: 0, character: 5 } });
  backlog = backlog.filter(function(m) { return ! m.params || m.params.uri !== CLOSED_URI; });
  send('textDocument/didSave', { textDocument: { uri: CREATED_URI } });
  var scanned = await diagsFor(CLOSED_URI, 'the re-analysis of the closed subclass');
  test(scanned.some(function(d) { return d.message.indexOf('noSuchToken') !== -1; }),
    'the workspace scan reports the unknown CSS token the open file would');

  // Completion over the wire: server.js hands memberHandler its feature
  // config and the client's completionItem capability at initialize. This
  // client declared no capabilities, so the auto-require item (flag on by
  // default) arrives with its requires edit and without labelDetails.
  var AR_URI = 'file://' + path.join(root, 'D.js');
  var AR_SRC = "foam.CLASS({\n  package: 'd',\n  name: 'D',\n  methods: [\n" +
    "    function go() {\n      this.DAOControllerV\n    }\n  ]\n});\n";
  send('textDocument/didOpen', { textDocument: {
    uri: AR_URI, languageId: 'javascript', version: 1, text: AR_SRC } });
  await diagsFor(AR_URI, 'the didOpen push for the auto-require fixture');
  var comp = await request('textDocument/completion',
    { textDocument: { uri: AR_URI }, position: { line: 5, character: 23 } });
  var arItems = ( comp.result && comp.result.items ) || [];
  var arPick  = arItems.filter(function(i) { return i.detail === 'foam.comics.DAOControllerView'; })[0];
  test(!! arPick && Array.isArray(arPick.additionalTextEdits) &&
       arPick.additionalTextEdits[0].newText.indexOf("'foam.comics.DAOControllerView'") !== -1,
    'completion over the wire: unrequired class carries its requires edit');
  test(! arItems.some(function(i) { return i.labelDetails; }),
    'completion over the wire: no labelDetails for a client that did not declare labelDetailsSupport');

  // foam/byName op:'typeDefinition' on a Class.member used to have no case in
  // byNameResult's switch. The MCP symbol-mode foam_type_definition tool
  // never sent 'typeDefinition' to it — it sent op:'definition' explicitly
  // (`editors/mcp/server.js`), so a Class.member request resolved to the
  // property's OWN declaration line, not its type. Now the tool sends
  // 'typeDefinition' and this case resolves it to the property's type class.
  // User.email's type is foam.lang.EMail, declared in foam/lang/types.js;
  // the returned location's line must also be inside that file, not line 0.
  var tdByName = await request('foam/byName',
    { name: 'foam.core.auth.User.email', op: 'typeDefinition' });
  var tdLoc = tdByName.result && tdByName.result[0];
  var tdUri = tdLoc && tdLoc.uri;
  test(!! tdUri && tdUri.replace(/\\/g, '/').indexOf('foam/lang/types.js') !== -1,
    'foam/byName typeDefinition on User.email resolves to the EMail property class (types.js), got: ' +
    JSON.stringify(tdUri));
  test(!! tdLoc && tdLoc.range && tdLoc.range.start.line > 0,
    'foam/byName typeDefinition on User.email resolves to a real line, not the location_ line-0 default, got: ' +
    JSON.stringify(tdLoc && tdLoc.range));

  // foam3's MCPWebAgent is written in java only. Its definition is its .java
  // file.
  var javaDef = await request('foam/byName', { name: 'MCPWebAgent', op: 'definition' });
  var javaLoc = javaDef.result && javaDef.result[0];
  test(!! javaLoc && /\/foam\/core\/ai\/mcp\/MCPWebAgent\.java$/.test(javaLoc.uri) && javaLoc.range.start.line > 0,
    'foam/byName definition finds a class only a .java file declares, got: ' + JSON.stringify(javaLoc));
  var twins = await request('foam/byName', { name: 'StringParser', op: 'definition' });
  test([ 'json', 'query' ].every(function(d) { return ( twins.result || [] ).some(function(l) { return l.uri.endsWith('/foam/lib/' + d + '/StringParser.java'); }); }),
    'foam/byName definition lists each java class of a short name, got: ' + JSON.stringify(twins.result));
  test(( twins.result || [] ).some(function(l) { return l.uri.endsWith('/foam/swift/parse/json/StringParser.js'); }),
    'and the class of the name that is not loaded, got: ' + JSON.stringify(twins.result));
  var strings = await request('foam/byName', { name: 'String', op: 'definition' });
  test(/\/foam\/lang\//.test(( ( strings.result || [] )[0] || { uri: '' } ).uri) && strings.result.some(function(l) { return /\/foam\/parse\//.test(l.uri); }),
    'foam/byName definition lists each class of a short name, the foam.lang one first, got: ' + JSON.stringify(strings.result));
  var javaTypes = await request('foam/byName', { name: 'MCPWebAgent', op: 'typeHierarchy' });
  test(!! javaTypes.result && javaTypes.result.supertypes.length === 0,
    'foam/byName typeHierarchy answers for it: it extends nothing, got: ' + JSON.stringify(javaTypes.result));
  var javaHover = await request('foam/byName', { name: 'MCPWebAgent', op: 'hover' });
  test(javaHover.result === null, 'foam/byName hover on it stays unresolved, got: ' + JSON.stringify(javaHover.result));
  var constHover = await request('foam/byName', { name: 'foam.core.auth.User.SYSTEM_USER_ID', op: 'hover' });
  test(/\*\*SYSTEM_USER_ID\*\*[\s\S]*Value: `1`/.test(constHover.result.contents.value), 'foam/byName hover of a constant is the constant, not its class (got ' + JSON.stringify(constHover).slice(0, 200) + ')');
  var constRefs = await request('foam/byName', { name: 'foam.core.auth.User.SYSTEM_USER_ID', op: 'references' });
  test(constRefs.result.locations.some(function(l) { return ! l.uri.endsWith('/auth/User.js'); }), 'foam/byName references of a constant lists where it is used');
  var twinTypes = await request('foam/byName', { name: 'StringParser', op: 'typeHierarchy' });
  test(twinTypes.result === null, 'a name two java classes share has no one hierarchy, got: ' + JSON.stringify(twinTypes.result));
  // ProxyParser is made by `proxy: true`: a class with no file of its own.
  var noFile = await request('foam/byName', { name: 'foam.lib.parse.ProxyParser', op: 'typeHierarchy' });
  var noFileImpl = await request('foam/byName', { name: 'foam.lib.parse.ProxyParser', op: 'implementation' });
  test(noFile.result.subtypes.length > 0 && noFile.result.subtypes.length === noFileImpl.result.length,
    'a class with no known file has the same subtypes in both lookups, got: ' + noFile.result.subtypes.length + ' and ' + noFileImpl.result.length);
  // foam.core.test.Test is a test build's model: java classes name it as their parent.
  var unloaded = await request('foam/byName', { name: 'foam.core.test.Test', op: 'definition' });
  test(!! unloaded.result && /\/Test\.js$/.test(unloaded.result[0].uri), 'a class that is not loaded has its definition, got: ' + JSON.stringify(unloaded.result));
  var unloadedTypes = await request('foam/byName', { name: 'foam.core.test.Test', op: 'typeHierarchy' });
  test(!! unloadedTypes.result && unloadedTypes.result.supertypes[0].detail === 'foam.core.script.Script' &&
    unloadedTypes.result.subtypes.length > 0, 'and its hierarchy, from its files, got: ' + JSON.stringify(unloadedTypes.result).slice(0, 300));
  var unloadedHover = await request('foam/byName', { name: 'foam.core.test.Test.passed', op: 'hover' });
  test(!! unloadedHover.result && /foam\.core\.test\.Test\.passed/.test(unloadedHover.result.contents.value),
    'and a hover of its member, got: ' + JSON.stringify(unloadedHover.result));
  var unloadedCalls = await request('foam/byName', { name: 'foam.core.test.Test.passed', op: 'callHierarchy' });
  test(!! unloadedCalls.result && /not loaded/.test(unloadedCalls.result.unresolved), 'call hierarchy says it is not loaded, got: ' + JSON.stringify(unloadedCalls.result));
  var unloadedRefs = await request('foam/byName', { name: 'foam.core.test.Test.passed', op: 'references' });
  var passedIn = ( unloadedRefs.result && unloadedRefs.result.locations || [] ).map(function(l) { return l.uri.split('/').pop(); });
  test(passedIn.indexOf('Test.js') !== -1 && passedIn.length > 1, 'and the uses of its member, from the files, got: ' + JSON.stringify(unloadedRefs.result).slice(0, 300));
  var refinement = 'foam.layout.PropertySectionRefine';
  var refDef = await request('foam/byName', { name: refinement, op: 'definition' });
  test(!! refDef.result && refDef.result.length === 1, 'a refinement has its definition, got: ' + JSON.stringify(refDef.result));
  var refTypes = await request('foam/byName', { name: refinement, op: 'typeHierarchy' });
  test(!! refTypes.result && / is a refinement, .* ask for foam\.lang\.Property$/.test(refTypes.result.unresolved),
    'and names the class to ask for, got: ' + JSON.stringify(refTypes.result));
  var made = await request('foam/byName', { name: 'foam.lib.parse.ProxyParser', op: 'definition' });
  test(!! made.result && /\/Parser\.js$/.test(made.result[0].uri), 'a class that proxy: true makes is defined where its source is, got: ' + JSON.stringify(made.result));
  var detach = await request('foam/byName', { name: 'foam.core.partition.PartitionedDAO.DetachableSink', op: 'typeHierarchy' });
  test(!! detach.result && detach.result.supertypes.length > 0, 'a member class can be asked for, got: ' + JSON.stringify(detach.result));
  // toArray is in SimpleQueryParser.java only; AScriptParser inherits it.
  var uses = async function(cls) {
    var r = ( await request('foam/byName', { name: cls + '.toArray', op: 'references' }) ).result;
    return r && r.locations.map(function(l) { return l.uri.split('/').pop() + ':' + l.range.start.line; }).join();
  };
  var own = await uses('foam.parse.SimpleQueryParser'), inherited = await uses('foam.ascript.AScriptParser');
  test(/^SimpleQueryParser\.java:/.test(own) && inherited === own, 'foam/byName references of a method only a .java file has are its uses, also asked of a subclass (got ' + own + ' / ' + inherited + ')');
  var deeper = await request('foam/byName', { name: 'foam.lang.ContextAwareSupport', op: 'typeHierarchy' });
  test(!! deeper.result && deeper.result.subtypes.length > 0,
    'a java class that a hierarchy lists can be asked in turn, got: ' + JSON.stringify(deeper.result));
  var caches = fs.readdirSync(path.join(root, 'cache'));
  test(caches.some(function(n) { return /^models-/.test(n); }), 'the boot writes the model cache that worktrees share: ' + caches.join());
})().catch(function(e) {
  test(false, 'dispatch tests failed — ' + e.message);
}).then(function() {
  child.kill();
  try { fs.rmSync(root, { recursive: true, force: true }); } catch ( e ) {}
});
