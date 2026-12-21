/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Unit tests for the FOAM LSP MCP server's pure translation layer
// (editors/mcp/server.js): URI helpers, output shapers,
// tool schemas, and argument routing. These exercise the agent-facing
// surface WITHOUT spawning the LSP child — requiring the server module only
// loads its helpers because main() is guarded by `require.main === module`.

var h = require('./_harness');
var test = h.test, section = h.section;

var mcp = require('../editors/mcp/server');
var ROOT = '/proj';

section('MCP — URI helpers');

test(mcp.normalizeUri('src/Foo.js', ROOT) === 'file:///proj/src/Foo.js',
  'normalizeUri: project-relative path → file:// under root');
test(mcp.normalizeUri('/abs/Foo.js', ROOT) === 'file:///abs/Foo.js',
  'normalizeUri: absolute path → file://');
test(mcp.normalizeUri('file:///x/Foo.js', ROOT) === 'file:///x/Foo.js',
  'normalizeUri: existing file:// passes through');
test(mcp.uriToPath('file:///proj/src/Foo.js') === '/proj/src/Foo.js',
  'uriToPath: strips file:// scheme');
test(mcp.relPath('file:///proj/src/Foo.js', ROOT) === 'src/Foo.js',
  'relPath: project-relative output');
test(mcp.relPath('file:///other/Bar.js', ROOT) === '/other/Bar.js',
  'relPath: outside root → absolute path');

section('MCP — kind/severity names');

test(mcp.kindName(5) === 'class' && mcp.kindName(7) === 'property' && mcp.kindName(6) === 'method',
  'kindName: maps common SymbolKinds');
test(mcp.severityName(1) === 'error' && mcp.severityName(2) === 'warn',
  'severityName: maps diagnostic severities');

section('MCP — output shapers');

var locs = [
  { uri: 'file:///proj/a/X.js', range: { start: { line: 10, character: 2 } } },
  { uri: 'file:///proj/b/Y.js', range: { start: { line: 0,  character: 0 } } }
];
test(mcp.shapeLocations(locs, ROOT) === 'a/X.js:10:2\nb/Y.js:0:0',
  'shapeLocations: array → path:line:character lines');
test(mcp.shapeLocations(locs[0], ROOT) === 'a/X.js:10:2',
  'shapeLocations: single Location accepted');
test(mcp.shapeLocations([], ROOT) === 'No results.',
  'shapeLocations: empty → No results.');

test(mcp.shapeHover({ contents: { kind: 'markdown', value: 'HELLO' } }) === 'HELLO',
  'shapeHover: returns markdown value');
test(mcp.shapeHover({ contents: null }) === 'No hover information.',
  'shapeHover: null contents → message');

var docSyms = [
  { name: 'com.x.Foo', kind: 5, range: { start: { line: 17 } }, children: [
    { name: 'bar', kind: 7, range: { start: { line: 20 } } },
    { name: 'baz', kind: 6, range: { start: { line: 30 } } }
  ] }
];
var docOut = mcp.shapeDocumentSymbols(docSyms, ROOT);
test(docOut.indexOf('com.x.Foo [class] @17') === 0, 'shapeDocumentSymbols: class line');
test(docOut.indexOf('  bar [property] @20') !== -1, 'shapeDocumentSymbols: indented child property');
test(docOut.indexOf('  baz [method] @30') !== -1, 'shapeDocumentSymbols: indented child method');
// A property's range starts at its `{` line; the name sits on selectionRange.
var spanOut = mcp.shapeDocumentSymbols([ { name: 'qux', kind: 7,
  range: { start: { line: 40 } }, selectionRange: { start: { line: 41 } } } ], ROOT);
test(spanOut === 'qux [property] @41', 'shapeDocumentSymbols: prints the name line (selectionRange), not the range start');

var wsHits = [
  { name: 'data', kind: 7, containerName: 'foam.u2.DetailView',
    location: { uri: 'file:///proj/src/DetailView.js', range: { start: { line: 17 } } } }
];
test(mcp.shapeWorkspaceSymbols(wsHits, ROOT, 60) === 'foam.u2.DetailView.data [property] src/DetailView.js:17',
  'shapeWorkspaceSymbols: container.name [kind] path:line');
var many = [];
for ( var i = 0 ; i < 70 ; i++ ) {
  many.push({ name: 'C' + i, kind: 5, containerName: 'p.C' + i,
    location: { uri: 'file:///proj/C' + i + '.js', range: { start: { line: i } } } });
}
var manyOut = mcp.shapeWorkspaceSymbols(many, ROOT, 60);
test(manyOut.split('\n').length === 61 && manyOut.indexOf('10 more') !== -1,
  'shapeWorkspaceSymbols: caps at 60 and appends a truncation note');

var fileDiags = [
  { range: { start: { line: 5, character: 4 } }, severity: 2, code: 'i18n', message: 'Hardcoded string' }
];
test(mcp.shapeDiagnostics(fileDiags, ROOT, 'file:///proj/src/Z.js') === 'src/Z.js:5:4 [warn i18n] Hardcoded string',
  'shapeDiagnostics: single-file array form');
var wsDiags = { 'file:///proj/A.js': [ { range: { start: { line: 1, character: 0 } }, severity: 1, message: 'boom' } ] };
test(mcp.shapeDiagnostics(wsDiags, ROOT) === 'A.js:1:0 [error] boom',
  'shapeDiagnostics: whole-workspace map form');
test(mcp.shapeDiagnostics([], ROOT, 'file:///proj/A.js') === 'No diagnostics.',
  'shapeDiagnostics: empty array → message');

var items = [ { name: 'Sub', detail: 'com.x.Sub', uri: 'file:///proj/Sub.js', range: { start: { line: 9, character: 0 } } } ];
test(mcp.shapeItems(items, ROOT)[0] === 'Sub (com.x.Sub) — Sub.js:9:0',
  'shapeItems: name (detail) — path:line:character');
test(mcp.shapeItems([], ROOT) === null, 'shapeItems: empty → null');

section('MCP — tool schemas');

var tools = mcp.toolSchemas();
var names = tools.map(function(t) { return t.name; });
test(tools.length === 15, 'toolSchemas: 15 tools — 7 original + 4 trace + 2 i18n + 1 lint + 1 permissions (got ' + tools.length + ')');
var permTool = tools.find(function(t) { return t.name === 'foam_permissions'; });
test(permTool && permTool.inputSchema.required.join() === 'symbol',
  'toolSchemas: foam_permissions is name-addressed and requires symbol');

test(mcp.shapePermissions({ classId: 'foam.core.auth.User',
  properties: [ { name: 'created', access: [ { access: 'read', flag: 'readPermissionRequired',
    permissions: [ 'user.ro.created', 'user.rw.created' ], from: 'foam.core.auth.User' } ] } ],
  sections: [ { name: 'admin', permission: 'user.section.admin' } ],
  actions: [ { name: 'deleteUser', availablePermissions: [ 'user.action.delete' ] } ] }) ===
  'foam.core.auth.User\n' +
  'property created read: user.ro.created | user.rw.created  (readPermissionRequired on foam.core.auth.User)\n' +
  'section admin shown: user.section.admin\n' +
  'action deleteUser available: user.action.delete',
  'shapePermissions: one line per check, any-of names joined with |');
test(mcp.shapePermissions({ classId: 'foam.u2.View', member: 'data', properties: [], sections: [], actions: [] }) ===
  'foam.u2.View.data: no permission checks.',
  'shapePermissions: nothing to check says so');
['foam_implementation','foam_type_definition','foam_type_hierarchy','foam_call_hierarchy'].forEach(function(n) {
  test(names.indexOf(n) !== -1, 'toolSchemas: includes new trace tool ' + n);
});
['foam_i18n_translate','foam_i18n_apply'].forEach(function(n) {
  test(names.indexOf(n) !== -1, 'toolSchemas: includes i18n tool ' + n);
});
var i18nApplyTool = tools.find(function(t) { return t.name === 'foam_i18n_apply'; });
test(i18nApplyTool && i18nApplyTool.inputSchema.required.indexOf('file') !== -1 &&
  i18nApplyTool.inputSchema.required.indexOf('translations') !== -1,
  'toolSchemas: foam_i18n_apply requires file + translations');
var hover = tools.find(function(t) { return t.name === 'foam_hover'; });
test(hover && hover.inputSchema.properties.symbol && hover.inputSchema.properties.uri,
  'toolSchemas: nav tools accept both symbol and uri (name-addressing)');
var ws = tools.find(function(t) { return t.name === 'foam_workspace_symbols'; });
test(ws && ws.inputSchema.required.indexOf('query') !== -1,
  'toolSchemas: workspace_symbols still requires query');

section('MCP — resolvePos (cursor-position addressing)');

// Name addressing is handled server-side by foam/byName; resolvePos only ever
// sees an explicit uri + line + character and resolves it synchronously.
var pos = mcp.resolvePos(ROOT, { uri: 'src/DetailView.js', line: 3, character: 5 });
test(pos && pos.uri.indexOf('file://') === 0 && pos.uri.endsWith('/src/DetailView.js'),
  'resolvePos: project-relative uri is normalized to file://');
test(pos && pos.line === 3 && pos.character === 5,
  'resolvePos: line/character pass through');

var threw = false;
try { mcp.resolvePos(ROOT, {}); } catch ( e ) { threw = true; }
test(threw, 'resolvePos: throws when neither symbol nor uri is provided');

section('MCP — applyWorkspaceEdit / posToOffset (i18n disk-apply helper)');

var fsMod = h.fs, osMod = require('os'), pathMod = h.path;

test(mcp.posToOffset('abc\ndef\nghi', { line: 1, character: 2 }) === 6,
  'posToOffset: line 1 char 2 lands past the first line + its newline');
test(mcp.posToOffset('abc\ndef', { line: 0, character: 0 }) === 0,
  'posToOffset: line 0 char 0 is offset 0');

// Out-of-range positions clamp to the end of the document instead of throwing
// on `lines[i].length` of undefined — one stale range (an edit built against
// text that has since shrunk) must not take down a whole apply.
var oorThrew = false, oorOff = -1;
try { oorOff = mcp.posToOffset('abc\ndef', { line: 99, character: 0 }); } catch ( e ) { oorThrew = true; }
test(! oorThrew && oorOff === 'abc\ndef'.length,
  'posToOffset: a line past the end of the document clamps to the document end, no throw');
// A non-final line, so the wrong-axis bug (clamping to the DOCUMENT end
// instead of the LINE end) is distinguishable: 'abc' ends at offset 3, well
// short of the document's end.
test(mcp.posToOffset('abc\ndef\nghi', { line: 0, character: 99 }) === 3,
  'posToOffset: a character past the end of a non-final line clamps to that LINE\'s end, not the document end');
test(mcp.posToOffset('abc\ndef', { line: -1, character: 0 }) === 0,
  'posToOffset: a negative line clamps to the start of the document');

// pid-suffixed so a concurrent run (or a leftover from a prior crashed run)
// never collides on the same tmp path.
var awTmp = pathMod.join(osMod.tmpdir(), 'mcp-applyWorkspaceEdit-target-' + process.pid + '.js');
try {
  fsMod.writeFileSync(awTmp, "line0\nline1 TARGET line1\nline2\n");
  var awUri = 'file://' + awTmp;
  // Two non-overlapping edits on the SAME line, given in ASCENDING start
  // order — applyWorkspaceEdit must sort them descending internally so the
  // earlier edit's offset survives the later one being applied first.
  var awEdit = { changes: {} };
  awEdit.changes[awUri] = [
    { range: { start: { line: 1, character: 0 }, end: { line: 1, character: 0 } }, newText: '[A]' },
    { range: { start: { line: 1, character: 6 }, end: { line: 1, character: 12 } }, newText: '[REPLACED]' }
  ];
  var changedPaths = mcp.applyWorkspaceEdit(awEdit);
  test(changedPaths.length === 1 && changedPaths[0] === awTmp,
    'applyWorkspaceEdit: returns the changed file path');
  var awResult = fsMod.readFileSync(awTmp, 'utf8');
  test(awResult.indexOf('[A]line1 [REPLACED] line1') !== -1,
    'applyWorkspaceEdit: both edits land correctly despite ascending input order (descending apply)');
} finally {
  fsMod.unlinkSync(awTmp);
}

test(mcp.applyWorkspaceEdit({}).length === 0, 'applyWorkspaceEdit: no changes → no-op, empty result');

h.section('MCP launches the LSP from this repo');
test(mcp.LSP_ENTRY === require('path').join(__dirname, '..', 'bin', 'lsp-start.js') &&
     require('fs').existsSync(mcp.LSP_ENTRY), 'LSP_ENTRY is bin/lsp-start.js in this repo');

section('MCP — foam_lint schema');
var lintSchema = mcp.toolSchemas().filter(function(t) { return t.name === 'foam_lint'; });
test(lintSchema.length === 1, 'foam_lint is in toolSchemas()');
test(lintSchema[0] && lintSchema[0].inputSchema.properties.checks !== undefined,
  'foam_lint schema exposes checks param');
// The schema enum derives from the shared lintChecks module — assert exact
// equality so any drift (either direction) fails loudly.
var canonicalChecks = require('../src/lintChecks');
test(lintSchema[0] && JSON.stringify(lintSchema[0].inputSchema.properties.checks.items.enum) === JSON.stringify(canonicalChecks),
  'foam_lint schema checks.items.enum matches the canonical lintChecks list exactly');

section('MCP — foam_lint syncs changed files before linting');
var lintSyncDone = Promise.resolve();
{
  var os3 = require('os'), fs3 = require('fs'), path3 = require('path'), cp3 = require('child_process');
  var lintRoot = fs3.mkdtempSync(path3.join(os3.tmpdir(), 'foam-lint-sync-'));
  try {
    cp3.execFileSync('git', [ 'init', '-q' ], { cwd: lintRoot });
    fs3.writeFileSync(path3.join(lintRoot, 'tracked.js'), 'x');
    cp3.execFileSync('git', [ '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', 'tracked.js' ], { cwd: lintRoot });
    cp3.execFileSync('git', [ '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'x' ], { cwd: lintRoot });
    fs3.writeFileSync(path3.join(lintRoot, 'MyAction.js'), 'x');   // untracked, new
    fs3.writeFileSync(path3.join(lintRoot, 'tracked.js'), 'y');    // modified
    fs3.writeFileSync(path3.join(lintRoot, 'notes.txt'), 'x');     // not FOAM

    var order = [];
    var lintStub = {
      syncFiles: async function(uris) { order.push({ sync: uris.slice().sort() }); },
      request:   async function(method) { order.push({ req: method }); return { findings: [] }; }
    };
    lintSyncDone = mcp.callTool(lintStub, lintRoot, 'foam_lint', {}).then(function() {
      test(order.length === 2 && order[0].sync && order[1].req === 'foam/lint',
        'foam_lint: syncFiles runs before foam/lint');
      test(order[0].sync.join() === [ 'file://' + path3.join(lintRoot, 'MyAction.js'),
                                      'file://' + path3.join(lintRoot, 'tracked.js') ].join(),
        'foam_lint: scope=all syncs the untracked and modified .js files, not notes.txt');
      order.length = 0;
      return mcp.callTool(lintStub, lintRoot, 'foam_lint', { scope: 'paths', paths: [ 'MyAction.js' ] });
    }).then(function() {
      test(order[0].sync.join() === 'file://' + path3.join(lintRoot, 'MyAction.js'),
        'foam_lint: scope=paths syncs exactly the given paths');
    }).catch(function(e) { test(false, 'foam_lint sync test threw: ' + e.message); })
      .then(function() { fs3.rmSync(lintRoot, { recursive: true, force: true }); });
  } catch (e) {
    test(false, 'foam_lint sync test setup threw: ' + e.message);
  }
}

// A file the server has never seen needs didOpen AND didSave: the first only
// caches text, the second registers the class (src/server.js reindexFile).
{
  var syncTmp = require('path').join(require('os').tmpdir(), 'FoamLintSyncNew-' + process.pid + '.js');
  require('fs').writeFileSync(syncTmp, 'x');
  var sent = [];
  var client = Object.create(mcp.FoamLSPClient.prototype);
  client.openedUris = new Map();
  client.diagnosticsByUri = new Map();
  client.whenReady = async function() {};
  client._notify = function(m) { sent.push(m); };
  var syncDone = client.syncFiles([ 'file://' + syncTmp ]).then(function() {
    test(sent.join() === 'textDocument/didOpen,textDocument/didSave',
      'syncFiles: a never-opened file gets didOpen then didSave (got ' + sent.join() + ')');
    sent.length = 0;
    return client.syncFiles([ 'file://' + syncTmp ]);
  }).then(function() {
    test(sent.length === 0, 'syncFiles: an unchanged open file sends nothing');
  }).catch(function(e) { test(false, 'syncFiles test threw: ' + e.message); })
    .then(function() { require('fs').unlinkSync(syncTmp); });
  lintSyncDone = Promise.all([ lintSyncDone, syncDone ]);
}

// foam_permissions: a call with no symbol, and a symbol foam/byName cannot
// resolve, each say why instead of returning an empty answer.
{
  var permStub = { request: async function() { return null; } };
  var permDone = mcp.callTool(permStub, ROOT, 'foam_permissions', {})
    .then(function() { test(false, 'foam_permissions: no symbol should throw'); },
          function(e) { test(/provide "symbol"/.test(e.message), 'foam_permissions: no symbol asks for one: ' + e.message); })
    .then(function() { return mcp.callTool(permStub, ROOT, 'foam_permissions', { symbol: 'no.such.Class' }); })
    .then(function() { test(false, 'foam_permissions: unknown symbol should throw'); },
          function(e) { test(e.message === 'could not resolve symbol: no.such.Class',
            'foam_permissions: unknown symbol names it: ' + e.message); });
  lintSyncDone = Promise.all([ lintSyncDone, permDone ]);
}

// The resident daemon (src/daemon.js): one socket per project and LSP version.
section('resident daemon — socket path');
(function() {
  var daemon = require('../src/daemon');
  var a = daemon.socketPath('/proj/a'), b = daemon.socketPath('/proj/b');
  test(a === daemon.socketPath('/proj/a'), 'the daemon socket path is stable for a project');
  test(a !== b, 'another project reaches another daemon');
  test(/\.sock$/.test(a) && a.length < 100, 'the socket path ends in .sock and fits the unix-socket limit');
})();

// A connection's server runs over any stream pair, as the daemon serves each client.
section('resident daemon — server over a stream pair');
var daemonDone = new Promise(function(resolve) {
  var PassThrough = require('stream').PassThrough;
  var input = new PassThrough(), output = new PassThrough();
  var quit = false, got = '';
  require('../src/server').start({ input: input, output: output, quit: function() { quit = true; } });
  output.on('data', function(c) { got += c; });
  var body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { rootUri: null, capabilities: {} } });
  input.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
  setTimeout(function() {
    test(/"id":1/.test(got) && /capabilities/.test(got), 'initialize is answered on the given output stream');
    input.end();
    setTimeout(function() {
      test(quit, 'closing the input calls the given quit instead of exiting the process');
      resolve();
    }, 50);
  }, 300);
});
lintSyncDone = Promise.all([ lintSyncDone, daemonDone ]);

var fs = require('fs');

// The daemon serves many clients from one process: what a server starts must stop
// with it, and the FTypechecks watcher exists once, not once per client.
section('resident daemon — a stopped server holds no watcher');
var stopDone = daemonDone.then(async function() {
  var os = require('os'), path = require('path');
  var PassThrough = require('stream').PassThrough;
  var ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-daemon-stop-')));
  // Count only the recursive watches on ws: other categories watch in this process too, and
  // on Linux Node implements a recursive watch with one plain fs.watch per folder.
  var realWatch = fs.watch, wsWatchers = new Set();
  var watchers = function() { return wsWatchers.size; };
  var settle = function() { return new Promise(function(r) { setTimeout(r, 100); }); };
  fs.watch = function(p, opts) {
    var w = realWatch.apply(fs, arguments);
    if ( opts && opts.recursive && String(p).indexOf(ws) === 0 ) { wsWatchers.add(w); w.on('close', function() { wsWatchers.delete(w); }); }
    return w;
  };
  try {
    fs.mkdirSync(path.join(ws, 'src'));
    fs.writeFileSync(path.join(ws, 'foam-check.config.json'), JSON.stringify({ app: '.', 'package': 'lsp.stop', sources: [ 'src' ] }));
    var base = watchers();
    var open = function() {
      var input = new PassThrough(), output = new PassThrough();
      var server = require('../src/server').start({ input: input, output: output, quit: function() {} });
      var body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { rootUri: 'file://' + ws, capabilities: {} } });
      input.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
      return server;
    };
    var a = open(), b = open();
    await settle();
    test(watchers() === base + 1, 'two clients of one process share one FTypechecks watcher (got ' + ( watchers() - base ) + ')');
    a.stop();
    await settle();
    test(watchers() === base + 1, 'when its owner stops, the other client takes the watcher over (got ' + ( watchers() - base ) + ')');
    b.stop();
    await settle();
    test(watchers() === base, 'when every client stopped, no watcher is left (got ' + ( watchers() - base ) + ')');
  } catch ( e ) {
    test(false, 'stop threw: ' + ( e && e.stack || e ));
  } finally {
    fs.watch = realWatch;
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

section('resident daemon — socket folder and key');
(function() {
  var os = require('os'), path = require('path');
  var daemon = require('../src/daemon');
  var tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-daemon-dir-')));
  try {
    var open = path.join(tmp, 'open');
    fs.mkdirSync(open, { mode: 0o755 }); fs.chmodSync(open, 0o755);
    var refused = null;
    try { daemon.privateDir(path.join(open, 'x.sock')); } catch ( e ) { refused = e.message; }
    test(/not a private folder/.test(refused || ''), 'a socket folder others can open is refused (got ' + refused + ')');
    var mine = path.join(tmp, 'mine');
    test(daemon.privateDir(path.join(mine, 'x.sock')) === mine && ( fs.statSync(mine).mode & 0o777 ) === 0o700,
      'a missing socket folder is made, mode 0700');

    // Two fake foam3 checkouts: FOAM3_ROOT picks which one a project builds with.
    [ 'f1', 'f2' ].forEach(function(n) { fs.mkdirSync(path.join(tmp, n, 'src'), { recursive: true }); fs.writeFileSync(path.join(tmp, n, 'src', 'foam.js'), ''); });
    var was = process.env.FOAM3_ROOT;
    try {
      process.env.FOAM3_ROOT = path.join(tmp, 'f1'); var p1 = daemon.socketPath(tmp);
      process.env.FOAM3_ROOT = path.join(tmp, 'f2'); var p2 = daemon.socketPath(tmp);
    } finally {
      if ( was === undefined ) delete process.env.FOAM3_ROOT; else process.env.FOAM3_ROOT = was;
    }
    test(p1 !== p2, 'another FOAM3_ROOT on one project reaches another daemon');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();

// A boot that dies must fail the connect at once with what it logged, not after 180 s.
section('resident daemon — a failed boot');
var failedBoot = function(exitCode) {
  var os = require('os'), path = require('path');
  var root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-daemon-boot-')));
  var entry = path.join(root, 'dies.js');
  fs.writeFileSync(entry, "console.error('boot failed: no pom here'); process.exit(" + exitCode + ");\n");
  var sockPath = require('../src/daemon').socketPath(root);
  return new Promise(function(resolve) {
    var t0 = Date.now(), child = mcp.connectDaemon(root, entry), timer;
    var finish = function(code) {
      clearTimeout(timer);
      test(code === ( exitCode || 1 ) && Date.now() - t0 < 10000, 'a boot that exits ' + exitCode + ' without listening ends the connect at once (code ' + code + ', ' + ( Date.now() - t0 ) + ' ms)');
      test(/boot failed: no pom here/.test(child.exitReason || ''), 'the error carries the last lines of the daemon log');
      test(! fs.existsSync(sockPath + '.lock'), 'the failed boot leaves no lock behind');
      fs.rmSync(sockPath.replace(/\.sock$/, '.log'), { force: true });
      fs.rmSync(sockPath + '.lock', { recursive: true, force: true });
      fs.rmSync(root, { recursive: true, force: true });
      resolve();
    };
    child.on('exit', finish);
    timer = setTimeout(function() { child.removeAllListeners('exit'); child.kill(); finish('none'); }, 10000);
  });
};
var bootDone = stopDone.then(function() { return failedBoot(3); }).then(function() { return failedBoot(0); });

// A daemon that closes before it answers (it found a pom changed) loses nothing:
// the next one gets the same requests.
section('resident daemon — a daemon that closes before answering');
var resendDone = bootDone.then(function() {
  var os = require('os'), path = require('path'), net = require('net');
  var daemon = require('../src/daemon');
  var root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-daemon-resend-')));
  var sockPath = daemon.socketPath(root), n = 0;
  daemon.privateDir(sockPath);
  var server = net.createServer(function(sock) {
    sock.on('error', function() {});   // the client end's reset reaches this side too
    if ( ++n === 1 ) return;           // the client's end errors below, as a reset would

    sock.on('data', function(d) { sock.write('got:' + d); });
  });
  return new Promise(function(resolve) {
    server.listen(sockPath, function() {
      // The first socket fails with an error and then closes, as a reset does
      // (a daemon that destroys a socket with unread data, on Linux).
      var realConnect = net.connect, k = 0;
      net.connect = function() {
        var sock = realConnect.apply(net, arguments);
        if ( ++k === 1 ) sock.once('connect', function() {
          setTimeout(function() { sock.destroy(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })); }, 50);
        });
        return sock;
      };
      var child = mcp.connectDaemon(root, path.join(root, 'never-spawned.js')), got = '';
      setTimeout(function() { net.connect = realConnect; }, 500);
      child.stdout.on('data', function(c) { got += c; });
      child.stdin.write('hello');
      var t0 = Date.now();
      (function check() {
        if ( got === '' && Date.now() - t0 < 10000 ) return setTimeout(check, 50);
        setTimeout(function() {      // a second copy would arrive in this time
          test(got === 'got:hello' && n === 2, 'the request reaches the second daemon once (got "' + got + '" over ' + n + ' connects)');
          child.kill();
          server.close();
          fs.rmSync(root, { recursive: true, force: true });
          resolve();
        }, 300);
      })();
    });
  });
});

section('resident daemon — a daemon that keeps closing before answering');
var loopDone = resendDone.then(function() {
  var os = require('os'), path = require('path'), net = require('net');
  var daemon = require('../src/daemon');
  var root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-daemon-loop-')));
  var sockPath = daemon.socketPath(root), n = 0;
  daemon.privateDir(sockPath);
  var server = net.createServer(function(sock) { n++; sock.on('error', function() {}); sock.once('data', function() { sock.destroy(); }); });
  return new Promise(function(resolve) {
    server.listen(sockPath, function() {
      var t0 = Date.now(), child = mcp.connectDaemon(root, path.join(root, 'never-spawned.js'));
      var timer = setTimeout(function() { child.kill(); }, 5000);
      child.stdin.write('hello');
      child.once('exit', function(code) {
        clearTimeout(timer);
        test(code === 1 && n === 3 && /closed 3 times before answering/.test(child.exitReason || ''),
          'the connect ends after two resends (code ' + code + ', ' + n + ' connects, ' + ( Date.now() - t0 ) + ' ms)');
        server.close();
        fs.rmSync(sockPath.replace(/\.sock$/, '.log'), { force: true });
        fs.rmSync(root, { recursive: true, force: true });
        resolve();
      });
    });
  });
});

section('resident daemon — a connect checks the socket folder');
var dirDone = loopDone.then(function() {
  var os = require('os'), path = require('path');
  // Under the Mac's default TMPDIR the socket path passes the 104-character limit.
  var tmp = fs.realpathSync(fs.mkdtempSync(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'lsp-')));
  var was = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  var sockPath = require('../src/daemon').socketPath(tmp), seen = 0;
  fs.mkdirSync(path.dirname(sockPath)); fs.chmodSync(path.dirname(sockPath), 0o755);
  // A socket someone else could have bound in that folder.
  var other = require('net').createServer(function(sock) { seen++; sock.destroy(); });
  return new Promise(function(resolve) {
    other.once('error', function(e) {
      if ( was === undefined ) delete process.env.TMPDIR; else process.env.TMPDIR = was;
      test(false, 'a socket in an open folder is never connected to (listen failed: ' + e.message + ', ' + sockPath.length + ' characters)');
      fs.rmSync(tmp, { recursive: true, force: true });
      resolve();
    });
    other.listen(sockPath, function() {
      var child = mcp.connectDaemon(tmp, path.join(tmp, 'never-spawned.js'));
      if ( was === undefined ) delete process.env.TMPDIR; else process.env.TMPDIR = was;
      var timer = setTimeout(function() { child.kill(); }, 3000);
      child.once('exit', function(code) {
        clearTimeout(timer);
        test(code === 1 && /not a private folder/.test(child.exitReason || '') && seen === 0,
          'a socket in an open folder is never connected to (code ' + code + ', ' + seen + ' connects)');
        other.close();
        fs.rmSync(tmp, { recursive: true, force: true });
        resolve();
      });
    });
  });
});
// A start that fails before the daemon runs must not leave the lock: the next
// connect would wait for it to go stale (120 s).
section('resident daemon — a start that fails before the daemon runs');
var failedStart = function(name, setup, reason) {
  var os = require('os'), path = require('path');
  var root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-daemon-start-')));
  var cleanup = setup(root);
  // After setup: with FOAM3_ROOT set, a removed root resolves to another socket path.
  var sockPath = require('../src/daemon').socketPath(root);
  var once = function() {
    return new Promise(function(resolve) {
      var t0 = Date.now(), child = mcp.connectDaemon(root, path.join(root, 'never-runs.js'));
      var timer = setTimeout(function() { child.kill(); }, 5000);
      child.once('exit', function(code) { clearTimeout(timer); resolve({ code: code, ms: Date.now() - t0, why: child.exitReason || '' }); });
    });
  };
  return once().then(function(first) {
    test(first.code === 1 && first.ms < 3000 && reason.test(first.why), name + ': the connect ends at once (code ' + first.code + ', ' + first.ms + ' ms, ' + first.why.split('\n')[0] + ')');
    test(! fs.existsSync(sockPath + '.lock'), name + ': no lock is left behind');
    return once();
  }).then(function(second) {
    test(second.code === 1 && second.ms < 3000, name + ': the next connect ends at once too (code ' + second.code + ', ' + second.ms + ' ms)');
    cleanup();
    fs.rmSync(sockPath + '.lock', { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });
};
var startDone = dirDone.then(function() {
  // A folder where the log file goes: opening it fails with EISDIR.
  return failedStart('a log file that cannot be opened', function(root) {
    var sockPath = require('../src/daemon').socketPath(root);
    require('../src/daemon').privateDir(sockPath);
    var logPath = sockPath.replace(/\.sock$/, '.log');
    fs.rmSync(logPath, { force: true });
    fs.mkdirSync(logPath);
    return function() { fs.rmSync(logPath, { recursive: true, force: true }); };
  }, /EISDIR/);
}).then(function() {
  // A missing working folder: the spawn emits 'error' and 'close', never 'exit'.
  return failedStart('a spawn that fails', function(root) {
    fs.rmSync(root, { recursive: true, force: true });
    return function() { fs.rmSync(require('../src/daemon').socketPath(root).replace(/\.sock$/, '.log'), { force: true }); };
  }, /could not start: spawn node ENOENT/);
});
lintSyncDone = Promise.all([ lintSyncDone, startDone ]);

module.exports = { done: lintSyncDone };
