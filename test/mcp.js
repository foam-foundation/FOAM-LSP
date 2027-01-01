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
test(tools.length === 16, 'toolSchemas: 16 tools — 7 original + 4 trace + 2 i18n + 1 lint + 1 permissions + 1 journal values (got ' + tools.length + ')');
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
  client.pushedUris = new Set();
  client.whenReady = async function() {};
  client._notify = function(m) { sent.push(m); };
  var syncDone = client.syncFiles([ 'file://' + syncTmp ]).then(function() {
    test(sent.join() === 'textDocument/didOpen,textDocument/didSave',
      'syncFiles: a never-opened file gets didOpen then didSave (got ' + sent.join() + ')');
    sent.length = 0;
    return client.syncFiles([ 'file://' + syncTmp ]);
  }).then(function() {
    test(sent.length === 0, 'syncFiles: an unchanged open file sends nothing');
    // It is there and cannot be read: a folder stands in its place.
    require('fs').unlinkSync(syncTmp);
    require('fs').mkdirSync(syncTmp);
    return client.syncFiles([]);
  }).then(function() {
    test(sent.join() === 'textDocument/didClose', 'syncFiles: a file that cannot be read any more is closed (got ' + sent.join() + ')');
  }).catch(function(e) { test(false, 'syncFiles test threw: ' + e.message); })
    .then(function() { require('fs').rmSync(syncTmp, { recursive: true, force: true }); });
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
  var why = 'x is declared but not loaded';
  var whyStub = { request: async function() { return { unresolved: why }; } };
  var whyDone = Promise.all([ 'foam_type_hierarchy', 'foam_implementation', 'foam_permissions' ].map(function(tool) {
    return mcp.callTool(whyStub, ROOT, tool, { symbol: 'x' })
      .then(function() { test(false, tool + ': a name with no answer should throw'); },
            function(e) { test(e.message === why, tool + ': says why a name has no answer: ' + e.message); });
  }));
  lintSyncDone = Promise.all([ lintSyncDone, permDone, whyDone ]);
}

// Another group's work can hold this process for a minute; a lock left behind costs 120 s.
var AT_ONCE_MS = 100000;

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
      test(code === ( exitCode || 1 ) && Date.now() - t0 < AT_ONCE_MS, 'a boot that exits ' + exitCode + ' without listening ends the connect at once (code ' + code + ', ' + ( Date.now() - t0 ) + ' ms)');
      test(/boot failed: no pom here/.test(child.exitReason || ''), 'the error carries the last lines of the daemon log');
      test(! fs.existsSync(sockPath + '.lock'), 'the failed boot leaves no lock behind');
      fs.rmSync(sockPath.replace(/\.sock$/, '.log'), { force: true });
      fs.rmSync(sockPath + '.lock', { recursive: true, force: true });
      fs.rmSync(root, { recursive: true, force: true });
      resolve();
    };
    child.on('exit', finish);
    timer = setTimeout(function() { child.removeAllListeners('exit'); child.kill(); finish('none'); }, h.WAIT_MS);
  });
};
var bootDone = stopDone.then(function() { return failedBoot(3); }).then(function() { return failedBoot(0); });

// A daemon whose query never ends would otherwise stay, one more per timed-out call.
section('resident daemon — a stuck daemon ends itself');
(function() {
  var run = function(body) {
    return require('child_process').spawnSync(process.execPath, [ '-e',
      "require(" + JSON.stringify(require.resolve('../src/daemon')) + ").endIfStuck(1000);" + body ], { timeout: 20000, encoding: 'utf8' });
  };
  var stuck = run('setTimeout(function() { for (;;); }, 100);');
  test(stuck.signal === 'SIGKILL' && /daemon stuck/.test(stuck.stderr), 'a main thread that never returns ends the process (' + stuck.signal + ')');
  var busy = run('var n = 0; setInterval(function() { var t = Date.now(); while ( Date.now() - t < 200 ); if ( ++n === 12 ) process.exit(0); }, 50);');
  test(busy.status === 0, 'work that returns, longer in total than the limit, is left alone (' + busy.status + ' ' + busy.signal + ')');
  var slept = run("require('child_process').spawn('sh', [ '-c', 'sleep 0.3; kill -STOP ' + process.pid + '; sleep 2.5; kill -CONT ' + process.pid ], { stdio: 'ignore' });" +
    'setTimeout(function() { process.exit(0); }, 4000);');
  test(slept.status === 0, 'a process that was stopped for longer than the limit (a machine asleep) goes on (' + slept.status + ' ' + slept.signal + ')');
})();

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
        if ( got === '' && Date.now() - t0 < h.WAIT_MS ) return setTimeout(check, 50);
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
      var timer = setTimeout(function() { child.kill(); }, h.WAIT_MS);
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
  // Set for one call only: the other groups of this process use the temp folder too.
  var inTmp = function(fn) {
    var was = process.env.TMPDIR;
    process.env.TMPDIR = tmp;
    try { return fn(); } finally { if ( was === undefined ) delete process.env.TMPDIR; else process.env.TMPDIR = was; }
  };
  var sockPath = inTmp(function() { return require('../src/daemon').socketPath(tmp); }), seen = 0;
  fs.mkdirSync(path.dirname(sockPath)); fs.chmodSync(path.dirname(sockPath), 0o755);
  // A socket someone else could have bound in that folder.
  var other = require('net').createServer(function(sock) { seen++; sock.destroy(); });
  return new Promise(function(resolve) {
    other.once('error', function(e) {
      test(false, 'a socket in an open folder is never connected to (listen failed: ' + e.message + ', ' + sockPath.length + ' characters)');
      fs.rmSync(tmp, { recursive: true, force: true });
      resolve();
    });
    other.listen(sockPath, function() {
      var child = inTmp(function() { return mcp.connectDaemon(tmp, path.join(tmp, 'never-spawned.js')); });
      var timer = setTimeout(function() { child.kill(); }, h.WAIT_MS);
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
      var timer = setTimeout(function() { child.kill(); }, h.WAIT_MS);
      child.once('exit', function(code) { clearTimeout(timer); resolve({ code: code, ms: Date.now() - t0, why: child.exitReason || '' }); });
    });
  };
  return once().then(function(first) {
    test(first.code === 1 && first.ms < AT_ONCE_MS && reason.test(first.why), name + ': the connect ends at once (code ' + first.code + ', ' + first.ms + ' ms, ' + first.why.split('\n')[0] + ')');
    test(! fs.existsSync(sockPath + '.lock'), name + ': no lock is left behind');
    return once();
  }).then(function(second) {
    test(second.code === 1 && second.ms < AT_ONCE_MS, name + ': the next connect ends at once too (code ' + second.code + ', ' + second.ms + ' ms)');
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

// foam_journal_values / foam/journalValues: the effective value of one
// property per journal row. The fixture holds an Enum with a declared default,
// on a NESTED action object, which one row sets by ordinal and the others
// leave alone.
section('JournalValuesHandler — SET versus DEFAULT');
foam.ENUM({
  package: 'foam.parse.lsp.test', name: 'JvStrictMode',
  values: [ { name: 'STRICT' }, { name: 'SKIP' } ]
});
foam.CLASS({
  package: 'foam.parse.lsp.test', name: 'JvAction',
  properties: [
    { class: 'Enum', of: 'foam.parse.lsp.test.JvStrictMode', name: 'strictMode', value: 'STRICT' },
    { class: 'Boolean', name: 'debug' }
  ]
});
foam.CLASS({
  package: 'foam.parse.lsp.test', name: 'JvRule',
  properties: [ 'id', { class: 'FObjectProperty', of: 'foam.parse.lsp.test.JvAction', name: 'action' }, { class: 'Int', name: 'priority', value: 7 } ]
});
foam.CLASS({ package: 'foam.parse.lsp.test', name: 'JvOther', properties: [ 'id' ] });
foam.CLASS({ package: 'foam.parse.lsp.test', name: 'JvSubRule', extends: 'foam.parse.lsp.test.JvRule' });
{
  var jvDir = fsMod.realpathSync(fsMod.mkdtempSync(require('os').tmpdir() + '/foam-jv-'));
  fsMod.mkdirSync(jvDir + '/deployment/a', { recursive: true });
  fsMod.writeFileSync(jvDir + '/deployment/a/rules.jrl',
    '// a comment\n' +
    'p({"class":"foam.parse.lsp.test.JvRule","id":"csv","action":{"class":"foam.parse.lsp.test.JvAction","strictMode":1},"priority":3})\n' +
    'p({"class":"foam.parse.lsp.test.JvRule","id":"sre","action":{"class":"foam.parse.lsp.test.JvAction","debug":true}})\n' +
    'p({"class":"foam.parse.lsp.test.JvRule","id":"bare"})\n' +
    'p({"class":"foam.parse.lsp.test.JvOther","id":"other"})\n' +
    'p({"class":"foam.parse.lsp.test.JvAction","strictMode":"SKIP"})\n' +
    'p({"class":"foam.parse.lsp.test.JvSubRule","id":"sub"})\n' +
    'p({"class":"foam.parse.lsp.test.JvRule","id":"strnum","action":{"class":"foam.parse.lsp.test.JvAction","strictMode":"1"}})\n');
  var jvHandler = foam.parse.lsp.handlers.JournalValuesHandler.create({ root: jvDir });
  var byId = function(r, id) { return r.rows.filter(function(x) { return x.id === id; })[0]; };

  var jv = jvHandler.values({ path: 'deployment/a/rules.jrl', property: 'action.strictMode', class: 'foam.parse.lsp.test.JvRule' });
  test(jv.rows.length === 5 && jv.files === 1, 'journalValues: the class filter keeps JvRule and its subclass rows, not JvOther or JvAction (got ' + jv.rows.length + ')');
  test(byId(jv, 'csv').value === 'SKIP' && byId(jv, 'csv').source === 'SET' && byId(jv, 'csv').ordinal === 1,
    'journalValues: ordinal 1 reads as SKIP, SET, with its ordinal');
  test(byId(jv, 'sre').value === 'STRICT' && byId(jv, 'sre').source === 'DEFAULT',
    'journalValues: a nested action that leaves strictMode unset is STRICT by DEFAULT');
  test(byId(jv, 'strnum').value === 'SKIP' && byId(jv, 'strnum').ordinal === 1,
    'journalValues: an ordinal written as the string "1" reads as SKIP');
  test(/not set in the row/.test(byId(jv, 'bare').skipped || ''),
    'journalValues: no action object at all is marked, not guessed');
  test(byId(jv, 'csv').line === 2 && byId(jv, 'csv').file === 'deployment/a/rules.jrl',
    'journalValues: 1-based line of the row and its root-relative file');

  var jvAll = jvHandler.values({ path: 'deployment/*/rules.jrl', property: 'action.strictMode' });
  test(jvAll.rows.length === 7, 'journalValues: a glob reaches the file, no class filter lists every row');
  test(/no property action/.test(byId(jvAll, 'other').skipped || ''),
    'journalValues: a class without the property is skipped with the reason, not an error');

  var jvTop = jvHandler.values({ path: 'deployment/a/rules.jrl', property: 'strictMode', class: 'JvAction' });
  test(jvTop.rows.length === 1 && jvTop.rows[0].value === 'SKIP' && jvTop.rows[0].source === 'SET' && jvTop.rows[0].id === null,
    'journalValues: short class name filter; an enum stored by NAME is SET; a row with no id has a line');
  var jvPrio = jvHandler.values({ path: 'deployment/a/rules.jrl', property: 'priority', class: 'JvRule' });
  test(byId(jvPrio, 'csv').value === 3 && byId(jvPrio, 'csv').source === 'SET' &&
       byId(jvPrio, 'sre').value === 7 && byId(jvPrio, 'sre').source === 'DEFAULT',
    'journalValues: a non-enum default comes from the property value');
  test(jvHandler.values({ path: 'nope/*.jrl', property: 'x' }).files === 0, 'journalValues: a glob matching nothing reports 0 files');
  var jvErr; try { jvHandler.values({ path: 'deployment/a/rules.jrl' }); } catch (e) { jvErr = e.message; }
  test(/provide "property"/.test(jvErr || ''), 'journalValues: no property asks for one');

  var shaped = mcp.shapeJournalValues(jv);
  test(shaped.indexOf('deployment/a/rules.jrl:2  csv  foam.parse.lsp.test.JvRule  =  SKIP (ordinal 1)  SET') !== -1 &&
       shaped.indexOf('=  STRICT  DEFAULT') !== -1 && /3 rows in 1 journal\(s\): DEFAULT STRICT x1, SET SKIP x2/.test(shaped) && /2 skipped/.test(shaped),
    'shapeJournalValues: one line per row, a count line, the skipped rows listed');
  var jvTool = mcp.toolSchemas().filter(function(t) { return t.name === 'foam_journal_values'; })[0];
  test(jvTool && jvTool.inputSchema.required.join() === 'path,property' && /^Which journal rows/.test(jvTool.description) && /instead of grep/.test(jvTool.description),
    'foam_journal_values schema: needs path and property; the description opens with the question and says use instead of grep');
  var jvStub = { request: async function(m, p) { return m === 'foam/journalValues' ? jvHandler.values(p) : null; } };
  lintSyncDone = Promise.all([ lintSyncDone, mcp.callTool(jvStub, jvDir, 'foam_journal_values',
      { path: 'deployment/a/rules.jrl', property: 'action.strictMode', class: 'JvRule' })
    .then(function(t) { test(t.indexOf('csv  foam.parse.lsp.test.JvRule  =  SKIP (ordinal 1)  SET') !== -1, 'foam_journal_values: callTool returns the shaped text'); }) ]);
}

// Rows read as the server replays them: one id's rows merge, ids come from
// the class, triple-quoted text is kept, and what cannot be read is counted.
section('JournalValuesHandler — replay semantics');
foam.CLASS({
  package: 'foam.parse.lsp.test', name: 'JvSpec', ids: [ 'name' ],
  properties: [ 'name', { class: 'Int', name: 'priority' }, { class: 'String', name: 'script' } ]
});
{
  fsMod.mkdirSync(jvDir + '/deployment/b', { recursive: true });
  var R = '"class":"foam.parse.lsp.test.JvRule"', A = '"class":"foam.parse.lsp.test.JvAction"', S = '"class":"foam.parse.lsp.test.JvSpec"';
  fsMod.writeFileSync(jvDir + '/deployment/a/more.jrl',
    'p({' + R + ',"id":"m1","priority":3,"action":{' + A + ',"debug":true}})\n' +
    'p({' + S + ',"name":"tq","script":"""a\\tb "c"\nline2 \\u0041"""})\n' +
    'p({"id":"nc","priority":1})\n' +
    'p({' + R + ',"id":"bad", oops})\n' +
    'p({' + R + ',"id":"m1","action":{' + A + ',"strictMode":1}})\n' +
    'p({' + S + ',"name":"svc","priority":2})\n' +
    'p({' + S + ',"id":"alias","priority":4})\n' +
    'p({' + R + ',"id":"gone"})\n' +
    'r({' + R + ',"id":"gone"})\n');
  fsMod.writeFileSync(jvDir + '/deployment/b/more.jrl', 'p({' + R + ',"id":"m1","priority":5})\n');

  var mDebug = jvHandler.values({ path: 'deployment/a/more.jrl', property: 'action.debug' });
  test(byId(mDebug, 'm1').value === true && byId(mDebug, 'm1').source === 'SET' && byId(mDebug, 'm1').line === 1 &&
       String(byId(mDebug, 'm1').alsoAt) === '6',
    'journalValues: a later row of the same id merges into the nested object; the earlier value stays SET at its line');
  var mStrict = jvHandler.values({ path: 'deployment/a/more.jrl', property: 'action.strictMode' });
  test(byId(mStrict, 'm1').value === 'SKIP' && byId(mStrict, 'm1').line === 6 && String(byId(mStrict, 'm1').alsoAt) === '1' &&
       mStrict.rows.filter(function(x) { return x.id === 'm1'; }).length === 1,
    'journalValues: one row per id, pointing at the row that set the value');
  test(! byId(mStrict, 'gone'), 'journalValues: r() removes the id');
  test(String(( mStrict.unreadable || [] ).map(function(u) { return u.file + ':' + u.line; })) === 'deployment/a/more.jrl:5',
    'journalValues: an entry that does not evaluate is reported with its line');

  var mScript = jvHandler.values({ path: 'deployment/a/more.jrl', property: 'script', class: 'JvSpec' });
  test(( byId(mScript, 'tq') || {} ).value === 'a\tb "c"\nline2 A' && ( byId(mScript, 'tq') || {} ).source === 'SET',
    'journalValues: a triple-quoted value keeps its text, escapes read as FOAM reads them');
  test(byId(mScript, 'svc') && byId(mScript, 'svc').class === 'foam.parse.lsp.test.JvSpec' && byId(mScript, 'alias'),
    'journalValues: the id comes from the class ids (name), or from "id" written through the alias');
  test(/no class in the row/.test(( byId(mScript, 'nc') || {} ).skipped || ''),
    'journalValues: a row with no class is listed as skipped even under a class filter');

  var mPrio = jvHandler.values({ path: 'deployment/*/more.jrl', property: 'priority', class: 'JvRule' });
  var m1a = mPrio.rows.filter(function(x) { return x.id === 'm1' && x.file === 'deployment/a/more.jrl'; })[0];
  test(m1a && m1a.value === 3 && String(m1a.alsoIn) === 'deployment/b/more.jrl:1',
    'journalValues: the same id in another journal of that name is noted, not merged');

  var mShaped = mcp.shapeJournalValues(mStrict) + '\n' + mcp.shapeJournalValues(mScript) + '\n' + mcp.shapeJournalValues(mPrio);
  test(mShaped.indexOf('(also at line 1)') !== -1 && mShaped.indexOf('1 unreadable entry: deployment/a/more.jrl:5') !== -1 &&
       mShaped.indexOf('(no class)  no class in the row') !== -1 && /tq  foam\.parse\.lsp\.test\.JvSpec  =  "a\\tb \\"c\\"\\nline2 A"  SET/.test(mShaped) &&
       mShaped.indexOf('(also in deployment/b/more.jrl:1)') !== -1,
    'shapeJournalValues: merged lines, unreadable entries, rows with no class and a multi-line value on one line');

  foam.CLASS({ package: 'foam.parse.lsp.test', name: 'JvMulti', ids: [ 'x', 'y' ], properties: [ 'x', 'y', { class: 'Int', name: 'n' } ] });
  foam.CLASS({ package: 'foam.parse.lsp.test', name: 'JvInner', properties: [ { class: 'Int', name: 'a' }, { class: 'Int', name: 'b' } ] });
  foam.CLASS({ package: 'foam.parse.lsp.test', name: 'JvMid', properties: [ { class: 'FObjectProperty', of: 'foam.parse.lsp.test.JvInner', name: 'inner' } ] });
  foam.CLASS({ package: 'foam.parse.lsp.test', name: 'JvDeep', properties: [ 'id', { class: 'FObjectProperty', of: 'foam.parse.lsp.test.JvMid', name: 'mid' } ] });
  var M = '"class":"foam.parse.lsp.test.JvMulti"', D = '"class":"foam.parse.lsp.test.JvDeep"', I = '"class":"foam.parse.lsp.test.JvInner"';
  var LONG = new Array(101).join('x');
  fsMod.writeFileSync(jvDir + '/deployment/a/edge.jrl',
    'p({' + R + ',"id":"constructor","priority":1})\n' +
    'p({' + R + ',"id":"__proto__","priority":2})\n' +
    'p({' + R + ',"id":"__proto__","priority":4})\n' +
    'p({' + R + ',"id":"z","priority":7})\n' +
    'r({' + R + ',"id":"valueOf"})\n');
  fsMod.writeFileSync(jvDir + '/deployment/a/multi.jrl',
    'p({' + M + ',"x":"a-b","y":"c","n":1})\n' +
    'p({' + M + ',"x":"a","y":"b-c","n":2})\n' +
    'p({' + M + ',"x":"k","n":3})\n' +
    'p({' + M + ',"x":"k","n":4})\n' +
    'p({"x":"a","y":"b-c","n":9})\n');
  fsMod.writeFileSync(jvDir + '/deployment/a/spec.jrl',
    'p({' + S + ',"name":"x","priority":1})\n' +
    'p({"name":"x","priority":5})\n' +
    'p({' + S + ',"id":"y"})\n' +
    'p({' + S + ',"name":"l1","script":"' + LONG + '"})\n' +
    'p({' + S + ',"name":"l2","script":"' + LONG + '"})\n');
  fsMod.writeFileSync(jvDir + '/deployment/a/deep.jrl',
    'p({' + D + ',"id":"d","mid":{"inner":{' + I + ',"a":1}}})\n' +
    'p({' + D + ',"id":"d","mid":{"inner":{' + I + ',"b":2}}})\n');

  var eTwice = jvHandler.values({ path: 'deployment/a/edge.jrl', property: 'priority' });
  eTwice = jvHandler.values({ path: 'deployment/a/edge.jrl', property: 'priority' });
  test(( byId(eTwice, 'constructor') || {} ).value === 1 && ( byId(eTwice, '__proto__') || {} ).value === 4 &&
       String(( byId(eTwice, '__proto__') || {} ).alsoAt) === '2' && ( byId(eTwice, 'z') || {} ).value === 7 && eTwice.rows.length === 3,
    'journalValues: ids named like Object.prototype keys merge and remove like any other, run after run');

  var mMulti = jvHandler.values({ path: 'deployment/a/multi.jrl', property: 'n' });
  var atLine = function(r, l) { return r.rows.filter(function(x) { return x.line === l; })[0] || {}; };
  test(mMulti.rows.length === 3 && atLine(mMulti, 1).value === 1 && atLine(mMulti, 5).value === 9 &&
       String(atLine(mMulti, 5).alsoAt) === '2' && atLine(mMulti, 4).value === 4 && atLine(mMulti, 4).id === 'k-',
    'journalValues: a multi-part id keys on its parts (a-b|c is not a|b-c), an unset part reads its default, and a classless row keys through the file\'s class');

  var mSpec = jvHandler.values({ path: 'deployment/a/spec.jrl', property: 'priority' });
  test(byId(mSpec, 'x').value === 5 && byId(mSpec, 'x').line === 2 && ! mSpec.rows.some(function(x) { return x.skipped; }),
    'journalValues: a row with no class that writes the aliased key (name) merges into its id');
  var mName = jvHandler.values({ path: 'deployment/a/spec.jrl', property: 'name' });
  var mIdOf = jvHandler.values({ path: 'deployment/a/spec.jrl', property: 'id' });
  test(byId(mName, 'y').value === 'y' && byId(mName, 'y').source === 'SET' && byId(mIdOf, 'x').value === 'x' && byId(mIdOf, 'x').source === 'SET',
    'journalValues: "id" and the property it aliases read as one field, both ways');

  var mDeepA = jvHandler.values({ path: 'deployment/a/deep.jrl', property: 'mid.inner.a' });
  var mDeepB = jvHandler.values({ path: 'deployment/a/deep.jrl', property: 'mid.inner.b' });
  test(byId(mDeepA, 'd').value === 1 && byId(mDeepA, 'd').line === 1 && byId(mDeepB, 'd').value === 2 && byId(mDeepB, 'd').line === 2,
    'journalValues: a nested object with no class takes its class from the property and merges two levels down');

  var mShow = mcp.shapeJournalValues(jvHandler.values({ path: 'deployment/a/deep.jrl', property: 'mid' })) + '\n' +
              mcp.shapeJournalValues(jvHandler.values({ path: 'deployment/a/spec.jrl', property: 'script' }));
  test(mShow.indexOf('"a":1,"b":2}}  SET') !== -1 && /SET "x{50}\.\.\." \(100 chars, #[0-9a-f]{8}\) x2/.test(mShow),
    'shapeJournalValues: an object value prints whole; a long string shows its start, size and hash, and equal ones count together');

  foam.CLASS({ package: 'foam.parse.lsp.test', name: 'JvLong', properties: [ { class: 'Long', name: 'id' }, { class: 'Int', name: 'n' }, { class: 'Boolean', name: 'flag' } ] });
  fsMod.writeFileSync(jvDir + '/deployment/b/multi.jrl', 'p({' + M + ',"x":"a","y":"b-c","n":3})\n');
  fsMod.writeFileSync(jvDir + '/deployment/a/first.jrl',
    'p({"name":"x","priority":5})\n' +
    'p({' + S + ',"name":"x","script":"s"})\n' +
    'p({' + S + ',"name":"b","id":"a"})\n');
  fsMod.writeFileSync(jvDir + '/deployment/a/nope.jrl',
    'p({' + M + ',"x":"m","y":"n","n":1})\n' + 'p({"class":"zz.Nope","id":"u1"})\n' + 'p({"class":"zz.Nope","id":"u2"})\n');
  fsMod.writeFileSync(jvDir + '/deployment/a/count.jrl',
    'p({' + R + ',"id":"c1","priority":1})\n' + 'p({' + R + ',"id":"c2","priority":"1"})\n');
  fsMod.writeFileSync(jvDir + '/deployment/a/long.jrl',
    'p({"class":"foam.parse.lsp.test.JvLong","n":1})\n' + 'p({"class":"foam.parse.lsp.test.JvLong","flag":true})\n');

  var mMulti2 = jvHandler.values({ path: 'deployment/*/multi.jrl', property: 'n' });
  var inA = function(l) { return mMulti2.rows.filter(function(x) { return x.file === 'deployment/a/multi.jrl' && x.line === l; })[0] || {}; };
  test(inA(1).alsoIn === undefined && String(inA(5).alsoIn) === 'deployment/b/multi.jrl:1',
    'journalValues: the cross-file note keys on the id itself, so a-b|c and a|b-c are not "also in" each other');

  var mFirst = jvHandler.values({ path: 'deployment/a/first.jrl', property: 'priority' });
  test(byId(mFirst, 'x') && byId(mFirst, 'x').value === 5 && byId(mFirst, 'x').line === 1 && byId(mFirst, 'x').class === 'foam.parse.lsp.test.JvSpec',
    'journalValues: a classless row before the first classed row still keys with the file\'s class and merges');
  var mNope = jvHandler.values({ path: 'deployment/a/nope.jrl', property: 'n' });
  test(byId(mNope, 'u1') && byId(mNope, 'u2') && ! byId(mNope, 'u1').alsoAt,
    'journalValues: a row naming an unknown class keeps its own id, not the file class\'s');
  var mBoth = jvHandler.values({ path: 'deployment/a/first.jrl', property: 'name' });
  test(byId(mBoth, 'a') && byId(mBoth, 'a').value === 'a' && ! byId(mBoth, 'b'),
    'journalValues: a row writing both name and id takes the later key, as the parser does');

  test(/SET 1 x2/.test(mcp.shapeJournalValues(jvHandler.values({ path: 'deployment/a/count.jrl', property: 'priority' }))),
    'shapeJournalValues: values that print alike count together');

  var mLong = jvHandler.values({ path: 'deployment/a/long.jrl', property: 'n' });
  test(mLong.rows.length === 2 && mLong.rows[0].id === null && mLong.rows[0].value === 1 && ! mLong.rows[0].alsoAt,
    'journalValues: rows with no id stay apart (an id factory gives each its own id on the server)');

  foam.CLASS({
    package: 'foam.parse.lsp.test', name: 'JvShort', ids: [ 'locale', 'source' ],
    properties: [ { name: 'locale', shortName: 'l' }, { name: 'source', shortName: 's' }, { name: 'target', shortName: 't' } ]
  });
  var SH = '"class":"foam.parse.lsp.test.JvShort"';
  fsMod.writeFileSync(jvDir + '/deployment/a/short.jrl',
    'p({' + SH + ',"l":"fr","s":"k1","t":"one"})\n' +
    'p({' + SH + ',"l":"fr","s":"k2","t":"two"})\n' +
    'p({' + SH + ',"locale":"fr","source":"k1","target":"uno"})\n' +
    'p({"l":"fr","s":"k3","t":"three"})\n');
  var mShort = jvHandler.values({ path: 'deployment/a/short.jrl', property: 'target' });
  test(mShort.rows.length === 3 && byId(mShort, 'fr-k1').value === 'uno' && byId(mShort, 'fr-k1').line === 3 &&
       String(byId(mShort, 'fr-k1').alsoAt) === '1' && byId(mShort, 'fr-k2').value === 'two' && byId(mShort, 'fr-k2').source === 'SET' &&
       /no class/.test(( byId(mShort, 'fr-k3') || {} ).skipped || ''),
    'journalValues: short property names read as full names, so distinct ids stay apart and a full-name row merges');
  test(jvHandler.isNested_(foam.lang.Proxy.create({ name: 'x' })) && jvHandler.isNested_(foam.lang.Promised.create({ name: 'x' })) &&
       jvHandler.isNested_(foam.lang.FObjectProperty.create({ name: 'x' })) && ! jvHandler.isNested_(foam.lang.FObjectArray.create({ name: 'x' })),
    'journalValues: Proxy and Promised objects merge like FObjectProperty, as mergeProperty does; arrays are replaced');

  foam.CLASS({
    package: 'foam.parse.lsp.test', name: 'JvWrap',
    properties: [
      'id',
      { class: 'Proxy', of: 'foam.parse.lsp.test.JvInner', name: 'px' },
      { class: 'FObjectProperty', of: 'foam.parse.lsp.test.JvShort', name: 'sh' },
      { class: 'Reference', of: 'zz.NotLoaded', name: 'ref' },
      { class: 'Int', name: 'n' }
    ]
  });
  var WR = '"class":"foam.parse.lsp.test.JvWrap"';
  fsMod.writeFileSync(jvDir + '/deployment/a/wrap.jrl',
    'p({' + WR + ',"id":"w","px":{' + I + ',"a":1},"sh":{"l":"fr","t":"x"},"ref":"r1","n":1})\n' +
    'p({' + WR + ',"id":"w","px":{' + I + ',"b":2},"sh":{"s":"k"},"ref":"r2"})\n');
  var wA = jvHandler.values({ path: 'deployment/a/wrap.jrl', property: 'px.a' });
  var wB = jvHandler.values({ path: 'deployment/a/wrap.jrl', property: 'px.b' });
  var wT = jvHandler.values({ path: 'deployment/a/wrap.jrl', property: 'sh.target' });
  var wN = jvHandler.values({ path: 'deployment/a/wrap.jrl', property: 'n' });
  test(byId(wA, 'w').value === 1 && byId(wA, 'w').line === 1 && byId(wB, 'w').value === 2 && byId(wB, 'w').line === 2,
    'journalValues: two rows of one id merge a Proxy property\'s object');
  test(byId(wT, 'w').value === 'x' && byId(wT, 'w').source === 'SET' && byId(wT, 'w').line === 1,
    'journalValues: short names inside a nested object read as full names and merge');
  test(byId(wN, 'w').value === 1 && byId(wN, 'w').source === 'SET',
    'journalValues: a Reference to a class not loaded does not stop the answer');
  // A class of its own: FOAM stops calling a factory that threw more than ten times.
  foam.CLASS({ package: 'foam.parse.lsp.test', name: 'JvRefOnly', properties: [ { class: 'Reference', of: 'zz.AlsoNotLoaded', name: 'ref' }, { class: 'Int', name: 'n' } ] });
  var logErr = require('../src/logError'), logged = 0, realLog = logErr.logLspError;
  logErr.logLspError = function(ctx) { if ( /javaInfoType/.test(ctx) ) logged++; };
  try {
    fsMod.writeFileSync(jvDir + '/deployment/a/wrap50.jrl', new Array(51).join('p({"class":"foam.parse.lsp.test.JvRefOnly","ref":"r","n":1})\n'));
    jvHandler.values({ path: 'deployment/a/wrap50.jrl', property: 'n' });
  } finally { logErr.logLspError = realLog; }
  test(logged === 1, 'journalValues: a property whose javaInfoType throws logs once per call, not once per row (got ' + logged + ')');
}

// A references answer to another question than the one asked says so.
{
  var seen = [];
  var stale = {
    syncFiles: async function() { seen.push('sync'); },
    request: async function(method) {
      seen.push(method);
      if ( method === 'foam/byName' ) return seen.indexOf('call') === -1 ?
        { locations: [], unsure: [ { uri: 'file://' + ROOT + '/b.js', why: 'receiver unknown', range: { start: { line: 4, character: 0 }, end: { line: 4, character: 1 } } } ] } : { incoming: [], outgoing: [] };
      return null;
    }
  };
  var staleDone = mcp.callTool(stale, ROOT, 'foam_references', { symbol: 'a.B.c' }).then(function(out) {
    test(seen[0] === 'sync', 'foam_references: open documents are brought up to date first (got ' + seen.join() + ')');
    test(/receiver unknown/.test(out) && /b\.js:4/.test(out), 'foam_references: the unsure places are listed: ' + out);
    seen.length = 0;
    seen.push('call');
    return mcp.callTool(stale, ROOT, 'foam_call_hierarchy', { symbol: 'a.B.c' });
  }).then(function() {
    test(seen[1] === 'sync', 'foam_call_hierarchy: open documents are brought up to date first (got ' + seen.join() + ')');
  }, function(e) { test(false, 'open documents test threw: ' + e.message); });
  lintSyncDone = Promise.all([ lintSyncDone, staleDone ]);
}

// getDiagnostics asks the server: a push may arrive late, and a list that has
// not arrived read as "No diagnostics.".
{
  var pullTmp = require('path').join(require('os').tmpdir(), 'FoamPull-' + process.pid + '.js');
  require('fs').writeFileSync(pullTmp, 'x');
  var pullUri = 'file://' + pullTmp;
  var busy = function(answer) {
    var c = Object.create(mcp.FoamLSPClient.prototype);
    c.openedUris = new Map();
    c.pushedUris = new Set();   // nothing is ever pushed
    c.whenReady = async function() {};
    c._notify = function() {};
    c.request = answer;
    return c;
  };
  var pullDone = busy(async function() { return { kind: 'full', items: [ { message: 'found' } ] }; }).getDiagnostics(pullUri)
    .then(function(d) { test(d.length === 1 && d[0].message === 'found', 'getDiagnostics: a server that has not pushed yet is asked (got ' + JSON.stringify(d) + ')'); })
    .then(function() { return busy(async function() { throw new Error('diagnostic failed: boom'); }).getDiagnostics(pullUri); })
    .then(function(d) { test(false, 'getDiagnostics: a failing request must not read as ' + JSON.stringify(d)); },
          function(e) { test(/boom/.test(e.message), 'getDiagnostics: a failing request is an error (' + e.message + ')'); })
    .then(function() { require('fs').unlinkSync(pullTmp); });
  lintSyncDone = Promise.all([ lintSyncDone, pullDone ]);
}

// A server that stops answering fails the call, and is left behind.
{
  var deadDone = new Promise(function(resolve) {
    var client = new mcp.FoamLSPClient(ROOT), dropped = false;
    client.child = { stdin: { write: function() {} }, abandon: function() { dropped = true; } };
    client.isReady = true;
    client.whenReady = async function() {};
    var finish = function(ok, msg) {
      clearTimeout(giveUp);
      delete process.env.FOAM_LSP_REQUEST_TIMEOUT_MS;
      test(ok, msg);
      resolve();
    };
    // Long: the request starts only once the categories loaded after this one let go of the event loop.
    var giveUp = setTimeout(function() { finish(false, 'request deadline: a server that never answers left the call waiting'); }, h.WAIT_MS);
    process.env.FOAM_LSP_REQUEST_TIMEOUT_MS = '200';
    client.request('workspace/symbol', { query: 'x' }).then(
      function() { finish(false, 'request deadline: the call must fail'); },
      function(e) {
        finish(/did not answer workspace\/symbol/.test(e.message) && dropped && client.child === null && ! client.pending.size,
          'request deadline: the call fails, the server is dropped and the next call starts over (' + e.message + ')');
      });
  }).then(function() {
    // A whole file of translations takes minutes on a server that is not stuck.
    return new Promise(function(resolve) {
      var client = new mcp.FoamLSPClient(ROOT);
      client.child = { stdin: { write: function() {} }, abandon: function() {} };
      client.whenReady = async function() {};
      process.env.FOAM_LSP_REQUEST_TIMEOUT_MS = '100';
      var slow = client.request('foam/i18nTranslate', {}), other = client.request('workspace/symbol', {});
      client._drop = function() {};
      other.catch(function() {
        // Its limit has passed; the translation, sent before it, still waits for its answer.
        delete process.env.FOAM_LSP_REQUEST_TIMEOUT_MS;
        client._onMessage({ id: 1, result: 'translated' });
        return slow;
      }).then(function(r) { test(r === 'translated', 'request deadline: a translation gets longer than another request'); },
              function(e) { test(false, 'request deadline: a translation gets longer than another request (' + e.message + ')'); }).then(resolve);
    });
  });
  lintSyncDone = Promise.all([ lintSyncDone, deadDone ]);
}

// Right after an edit: the files the save reaches are in the first answer, and a clean one is asked once.
{
  var lateDir = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'foam-diag-late-'));
  var late_ = function(n) { return 'file://' + require('path').join(lateDir, n); };
  [ 'open.js', 'child.js', 'clean.js' ].forEach(function(n) { require('fs').writeFileSync(require('path').join(lateDir, n), 'x'); });
  var late = new mcp.FoamLSPClient(ROOT), asks = [], race = false, exits = false;
  late.child = { stdin: { write: function() {} } };
  late.openedUris = new Map([ [ late_('open.js'), { mtimeMs: 0, version: 1 } ] ]);
  late.whenReady = async function() {};
  // As the server does it: the files are pushed a while after the save, and the request is answered after the last.
  var pushes = Promise.resolve();
  late._notify = function(method) {
    if ( method !== 'textDocument/didSave' ) return;
    pushes = new Promise(function(r) { setTimeout(r, 900); }).then(function() {
      [ 'child.js', 'clean.js' ].forEach(function(n) {
        late._onMessage({ method: 'textDocument/publishDiagnostics', params: { uri: late_(n), diagnostics: [] } });
      });
    });
  };
  late._rawRequest = async function(method, params) {
    if ( method === 'foam/affectedChecked' ) {
      if ( ! exits ) return pushes;
      late._onMessage({ method: 'textDocument/publishDiagnostics', params: { uri: late_('clean.js'), diagnostics: [] } });
      late._onExit(late.child, 0, null);
      late.child = { stdin: { write: function() {} } };
      throw new Error('LSP exited');
    }
    var n = params.textDocument.uri.split('/').pop();
    asks.push(n);
    if ( n === 'child.js' && race ) {
      late._onMessage({ method: 'textDocument/publishDiagnostics', params: { uri: late_(n), diagnostics: [] } });
      return { kind: 'full', items: [] };
    }
    return { kind: 'full', items: n === 'child.js' ? [ { range: { start: { line: 0, character: 0 } }, severity: 1, message: 'broken by the edit' } ] : [] };
  };
  lintSyncDone = Promise.all([ lintSyncDone, mcp.callTool(late, ROOT, 'foam_diagnostics', {})
    .then(function(out) {
      test(/child\.js:.*broken by the edit/.test(out) && asks.indexOf('clean.js') !== -1, 'foam_diagnostics: a file that an edit broke is in the first answer: ' + out + ' ' + asks);
      asks = [];
      return mcp.callTool(late, ROOT, 'foam_diagnostics', {});
    })
    .then(function(out) {
      test(asks.join() === 'open.js,child.js' && /broken by the edit/.test(out), 'foam_diagnostics: a pushed file that is clean is not asked again: ' + asks);
      race = true;
      return mcp.callTool(late, ROOT, 'foam_diagnostics', {});
    })
    .then(function() {
      asks = []; race = false;
      return mcp.callTool(late, ROOT, 'foam_diagnostics', {});
    })
    .then(function() {
      test(asks.indexOf('child.js') !== -1, 'foam_diagnostics: a file pushed again during its own check is asked next time: ' + asks);
      asks = []; exits = true;
      return mcp.callTool(late, ROOT, 'foam_diagnostics', {});
    })
    .then(function(out) {
      test(/other files that the last edits reach: check failed: LSP exited/.test(out) && asks.join() === 'open.js,child.js,clean.js',
        'foam_diagnostics: a server that dies during the wait is told, and the names it pushed are still checked: ' + out + ' ' + asks);
    })
    .catch(function(e) { test(false, 'foam_diagnostics after an edit threw: ' + e.message); })
    .then(function() { require('fs').rmSync(lateDir, { recursive: true, force: true }); }) ]);
}

// foam_diagnostics answers only what the server checked: it asks and waits for
// the reply, so a slow first check never reads as a clean file.
{
  var diagTmp = require('path').join(require('os').tmpdir(), 'FoamDiagSlow-' + process.pid + '.js');
  require('fs').writeFileSync(diagTmp, 'x');
  var slow = Object.create(mcp.FoamLSPClient.prototype);
  slow.openedUris = new Map();
  slow.pushedUris = new Set();
  slow.whenReady = async function() {};
  slow._notify = function() {};
  slow._rawRequest = function(method) {
    if ( method === 'foam/affectedChecked' ) return Promise.resolve(null);
    return new Promise(function(resolve) {
      setTimeout(function() {
        resolve({ kind: 'full', items: [ { range: { start: { line: 0, character: 0 } }, severity: 1, message: 'late error' } ] });
      }, 1500);
    });
  };
  var none = mcp.callTool(slow, ROOT, 'foam_diagnostics', {})
    .then(function(out) { test(/^No file checked/.test(out), 'foam_diagnostics: with no file opened it does not say clean: ' + out); });
  var slowDone = none.then(function() { return mcp.callTool(slow, ROOT, 'foam_diagnostics', { uri: diagTmp }); })
    .then(function(out) { test(/late error/.test(out), 'foam_diagnostics: waits for a check slower than a second: ' + out); })
    .then(function() { return mcp.callTool(slow, ROOT, 'foam_diagnostics', {}); })
    .then(function(out) { test(/late error/.test(out), 'foam_diagnostics: without uri, checks each opened file: ' + out); })
    .catch(function(e) { test(false, 'foam_diagnostics test threw: ' + e.message); })
    .then(function() { require('fs').unlinkSync(diagTmp); });
  lintSyncDone = Promise.all([ lintSyncDone, slowDone ]);
}

// Without uri: every open file and every file a save pushed, each asked for.
{
  var allDir = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'foam-diag-all-'));
  var at_ = function(n) { return 'file://' + require('path').join(allDir, n); };
  [ 'bad.js', 'good.js', 'pushed.js', 'deleted.js' ].forEach(function(n) { require('fs').writeFileSync(require('path').join(allDir, n), 'x'); });
  var diag = function(message) { return { range: { start: { line: 0, character: 0 } }, severity: 1, message: message }; };
  var half = new mcp.FoamLSPClient(ROOT), wire = [];
  half.child = { stdin: { write: function() {} } };
  half.openedUris = new Map([ 'bad.js', 'good.js' ].map(function(n) { return [ at_(n), { mtimeMs: 0, version: 1 } ]; }));
  half.whenReady = async function() {};
  half._notify = function(method) { wire.push(method); };
  half._rawRequest = async function(method, params) {
    if ( method === 'foam/affectedChecked' ) return null;
    var u = params.textDocument.uri;
    wire.push(method);
    if ( /bad\.js$/.test(u) ) throw new Error('diagnostics failed: boom');
    return { kind: 'full', items: [ diag('asked ' + u.slice(u.lastIndexOf('/') + 1)) ] };
  };
  [ 'good.js', 'pushed.js', 'deleted.js' ].forEach(function(n) {
    half._onMessage({ method: 'textDocument/publishDiagnostics', params: { uri: at_(n), diagnostics: [ diag('stale') ] } });
  });
  require('fs').unlinkSync(require('path').join(allDir, 'deleted.js'));
  lintSyncDone = Promise.all([ lintSyncDone, mcp.callTool(half, ROOT, 'foam_diagnostics', {})
    .then(function(out) {
      test(/bad\.js: check failed: diagnostics failed: boom/.test(out) && /good\.js:.*asked good\.js/.test(out), 'foam_diagnostics: a failed check names its file, the rest are checked: ' + out);
      test(/pushed\.js:.*asked pushed\.js/.test(out) && out.indexOf('stale') === -1, 'foam_diagnostics: a pushed file is listed with what it is asked now, not what was pushed: ' + out);
      test(out.indexOf('deleted.js') === -1, 'foam_diagnostics: a pushed file that is deleted is not listed: ' + out);
      test(wire.join().indexOf('textDocument/diagnostic') > wire.join().lastIndexOf('textDocument/didSave'),
        'foam_diagnostics: every edit is sent before the first check: ' + wire.join());
      half._onExit(half.child, 0, null);
      return mcp.callTool(half, ROOT, 'foam_diagnostics', {});
    })
    .then(function(out) { test(/^No file checked/.test(out), 'foam_diagnostics: a server that exited takes its pushed names along: ' + out); })
    .catch(function(e) { test(false, 'foam_diagnostics without uri threw: ' + e.message); })
    .then(function() { require('fs').rmSync(allDir, { recursive: true, force: true }); }) ]);
}

// A server that dies and does not come back: every open file is named, a deleted one is not.
{
  var diesDir = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'foam-diag-dies-'));
  var inDir = function(n) { return require('path').join(diesDir, n); };
  [ 'one.js', 'two.js' ].forEach(function(n) { require('fs').writeFileSync(inDir(n), 'x'); });
  var dies = Object.create(mcp.FoamLSPClient.prototype), dead = false;
  dies.openedUris = new Map([ 'gone.js', 'one.js', 'two.js' ].map(function(n) { return [ 'file://' + inDir(n), { mtimeMs: 0, version: 1 } ]; }));
  dies.pushedUris = new Set();
  dies._notify = function() {};
  dies.whenReady = async function() { if ( dead ) throw new Error('LSP exited during init'); };
  require('fs').writeFileSync(inDir('pushed.js'), 'x');
  dies._onMessage({ method: 'textDocument/publishDiagnostics', params: { uri: 'file://' + inDir('pushed.js'), diagnostics: [] } });
  dies._rawRequest = async function() { dead = true; dies.pushedUris = new Set(); throw new Error('LSP exited'); };
  lintSyncDone = Promise.all([ lintSyncDone, mcp.callTool(dies, ROOT, 'foam_diagnostics', {})
    .then(function(out) { test(/one\.js: check failed/.test(out) && /two\.js: check failed: LSP exited during init/.test(out) && /pushed\.js: check failed/.test(out) && out.indexOf('gone.js') === -1,
            'foam_diagnostics: a server that stays down is told for every file: ' + out); },
          function(e) { test(false, 'foam_diagnostics threw for a dead server: ' + e.message); })
    .then(function() { require('fs').rmSync(diesDir, { recursive: true, force: true }); }) ]);
}

// What the tool texts print for agents.
{
  test(/a\/J\.java: not checked/.test(mcp.shapeDiagnostics(null, ROOT, 'file://' + ROOT + '/a/J.java')),
    'foam_diagnostics: a file nothing checks is not answered as clean');
  var at = { start: { line: 1, character: 0 } };
  var said = mcp.shapeLocations({ locations: [], unsure: [ { uri: 'file://' + ROOT + '/a.js', range: at, why: 'still computing' } ] }, ROOT);
  test(said.indexOf('call again') !== -1, 'foam_references: "still computing" says what to do');
  var named = mcp.shapeWorkspaceSymbols([ { name: 'Throttle', kind: 5, containerName: 'p.Throttle',
    location: { uri: 'file://' + ROOT + '/T.js', range: at } } ], ROOT);
  test(named.indexOf('p.Throttle [class]') === 0, 'foam_workspace_symbols: a class prints its id once: ' + named);
  var item = function(n) { return { name: n, detail: 'p.' + n, uri: 'file://' + ROOT + '/' + n + '.js', range: at }; };
  var javaStub = Object.create(mcp.FoamLSPClient.prototype);
  javaStub.openedUris = new Map();
  javaStub.whenReady = javaStub.ensureOpen = async function() {};
  javaStub._rawRequest = async function() { return { kind: 'full', items: [], foamUnchecked: true }; };
  lintSyncDone = Promise.all([ lintSyncDone,
    mcp.callTool({ request: async function() { return { supertypes: [], subtypes: [ item('A'), item('B') ] }; } },
      ROOT, 'foam_type_hierarchy', { symbol: 'p.X', direction: 'subtypes' })
      .then(function(out) { test(out.indexOf('Subtypes (2 direct):') === 0, 'foam_type_hierarchy: counts the direct subtypes: ' + out); }),
    mcp.callTool(javaStub, ROOT, 'foam_diagnostics', { uri: 'J.java' })
      .then(function(out) { test(out.indexOf('not checked') !== -1, 'foam_diagnostics: a .java file says not checked: ' + out); }) ]);
}

// A real resident LSP over a small git project: what a new session and a git
// command see.
var freshDone = resendDone.then(async function() {
  section('resident daemon — edits and git commands between sessions');
  var os = require('os'), path = require('path'), cp = require('child_process');
  var root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-fresh-')));
  var src = path.join(root, 'src');
  var git = function(args) { cp.execSync('git -c user.name=t -c user.email=t@t ' + args, { cwd: root, stdio: 'pipe' }); };
  var put = function(n, text) { fs.writeFileSync(path.join(src, n), text); };
  var sleep = function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); };
  var until = async function(ok) { for ( var i = 0 ; i < 100 && ! ok() ; i++ ) await sleep(100); };
  var children = [];
  var services = function(journal) {
    return 'p({"class":"foam.core.boot.CSpec","name":"widgetDAO","serviceScript":"""\n' +
      '    .setJournalName("' + journal + '")\n    .setOf(fresh.Widget.getOwnClassInfo())\n"""})\n';
  };
  var ROW = 'p({"id":"a","extra":"y"})\n';
  var CAPS = { textDocument: { publishDiagnostics: { relatedInformation: false } } };

  var connect = async function() {
    var child = mcp.connectDaemon(root, mcp.LSP_ENTRY), buf = Buffer.alloc(0), waiting = {}, pushed = {}, nextId = 1;
    children.push(child);
    child.stderr.resume();
    child.on('exit', function() { child.gone = true; });
    child.stdout.on('data', function(c) {
      buf = Buffer.concat([ buf, c ]);
      for ( var h ; ( h = buf.indexOf('\r\n\r\n') ) !== -1 ; ) {
        var n = Number(/Content-Length: (\d+)/.exec(buf.slice(0, h).toString())[1]);
        if ( buf.length < h + 4 + n ) return;
        var m = JSON.parse(buf.slice(h + 4, h + 4 + n).toString());
        buf = buf.slice(h + 4 + n);
        if ( m.method === 'textDocument/publishDiagnostics' ) pushed[m.params.uri] = m.params.diagnostics;
        else if ( waiting[m.id] ) { waiting[m.id](m); delete waiting[m.id]; }
      }
    });
    var send = function(msg) {
      var body = JSON.stringify(Object.assign({ jsonrpc: '2.0' }, msg));
      child.stdin.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
    };
    var c = {
      child: child, pushed: pushed,
      save: function(n, text) {
        var uri = 'file://' + path.join(src, n);
        put(n, text);
        send({ method: 'textDocument/didChange', params: { textDocument: { uri: uri, version: 2 }, contentChanges: [ { text: text } ] } });
        delete pushed['file://' + path.join(src, 'Kid.js')];
        send({ method: 'textDocument/didSave', params: { textDocument: { uri: uri } } });
      },
      request: function(method, params) {
        return new Promise(function(resolve, reject) {
          var id = nextId++, t = setTimeout(function() { reject(new Error('no answer to ' + method)); }, h.WAIT_MS);
          waiting[id] = function(m) { clearTimeout(t); resolve(m); };
          send({ id: id, method: method, params: params });
        });
      },
      open: async function(n, text) {
        var uri = 'file://' + path.join(src, n);
        delete pushed[uri];
        send({ method: 'textDocument/didOpen', params: { textDocument: { uri: uri, languageId: 'javascript', version: 1, text: text } } });
        await until(function() { return pushed[uri]; });
        return { uri: uri, pushed: pushed[uri] };
      }
    };
    await c.request('initialize', { rootUri: 'file://' + root, capabilities: CAPS, initializationOptions: { errorsAsErrors: true } });
    return c;
  };

  var idle = process.env.FOAM_LSP_DAEMON_IDLE_MS, poll = process.env.FOAM_LSP_HEAD_POLL_MS;
  process.env.FOAM_LSP_DAEMON_IDLE_MS = '5000';
  process.env.FOAM_LSP_HEAD_POLL_MS = '1000';
  try {
    fs.mkdirSync(src);
    fs.symlinkSync(h.roots.foam3, path.join(root, 'foam3'));
    fs.writeFileSync(path.join(root, 'pom.js'), "foam.POM({ name: 'fresh', projects: [ { name: 'foam3/pom' }, { name: 'src/pom' } ] });\n");
    put('pom.js', "foam.POM({ name: 'src', files: [ { name: 'Widget', flags: 'js' }, { name: 'Base', flags: 'js' }, { name: 'Kid', flags: 'js' } ] });\n");
    var base = function(name) { return "foam.CLASS({\n  package: 'fresh',\n  name: '" + name + "',\n  properties: [ 'id' ]\n});\n"; };
    var kid = "foam.CLASS({\n  package: 'fresh',\n  name: 'Kid',\n  extends: 'fresh.Base'\n});\n";
    put('Base.js', base('Base'));
    put('Kid.js', kid);
    put('Widget.js', "foam.CLASS({\n  package: 'fresh',\n  name: 'Widget',\n  properties: [ 'id' ]\n});\n");
    put('services.jrl', services('widgets'));
    put('widgets.jrl', ROW);
    fs.writeFileSync(path.join(root, '.gitignore'), 'foam3\n');
    git('init -q'); git('add -A'); git('commit -qm one'); git('branch -q other');
    git('checkout -q other'); fs.writeFileSync(path.join(root, 'note.txt'), 'x'); git('add note.txt'); git('commit -qm two'); git('checkout -q -');

    var a = await connect();
    var row = await a.open('widgets.jrl', ROW);
    test(row.pushed && row.pushed.length === 1, 'a journal row is checked against its class (got ' + JSON.stringify(row.pushed) + ')');
    var pulled = await a.request('textDocument/diagnostic', { textDocument: { uri: row.uri } });
    test(JSON.stringify(pulled.result.items) === JSON.stringify(row.pushed), 'journal diagnostics: asked for equals pushed');
    var bad = "foam.CLASS({\n  package: 'fresh',\n  name: 'Bad',\n  extends: 'fresh.Nothing'\n});\n";
    var cls = await a.open('Bad.js', bad);
    pulled = await a.request('textDocument/diagnostic', { textDocument: { uri: cls.uri } });
    test(cls.pushed && cls.pushed.length > 0 && JSON.stringify(pulled.result.items) === JSON.stringify(cls.pushed),
      'class diagnostics: asked for equals pushed');
    var broken = await a.request('textDocument/hover', { textDocument: { uri: cls.uri } });   // no position: the handler throws
    test(!! broken.error && /hover failed/.test(broken.error.message), 'a handler that throws answers an error, not an empty result (got ' + JSON.stringify(broken) + ')');

    var at = function(uri) { return { textDocument: { uri: uri } }; }, silent = [];
    var noId = { item: { data: { classId: { toString: 5, valueOf: 5 }, memberName: 'x' } } };   // no key, so a lookup by it throws
    var bads = [ [ 'textDocument/hover', at(row.uri) ], [ 'textDocument/definition', at(row.uri) ], [ 'textDocument/definition', at(cls.uri) ],
      [ 'textDocument/references', at(cls.uri) ], [ 'textDocument/diagnostic', at(5) ], [ 'foam/byName', { name: 5, op: 'hover' } ], [ 'workspace/symbol', { query: 5 } ],
      [ 'typeHierarchy/subtypes', noId ], [ 'callHierarchy/incomingCalls', noId ] ];
    for ( var bi = 0 ; bi < bads.length ; bi++ ) {
      var said = await a.request(bads[bi][0], bads[bi][1]);
      if ( ! said.error || ! / failed: /.test(said.error.message) ) silent.push(bads[bi][0] + ' ' + JSON.stringify(said.result || said.error));
    }
    test(! silent.length, 'a request whose handler throws answers an error (not: ' + silent.join('; ') + ')');

    // An open subclass is checked again when a save takes its parent away.
    var kidUri = ( await a.open('Kid.js', kid) ).uri;
    test(a.pushed[kidUri].length === 0, 'a subclass of a class that exists has no finding (got ' + JSON.stringify(a.pushed[kidUri]) + ')');
    await a.open('Base.js', base('Base'));
    var kidAfter = async function(text) { a.save('Base.js', text); await until(function() { return a.pushed[kidUri]; }); return ( a.pushed[kidUri] || [ 'no push' ] ).length; };
    var finds = [ await kidAfter(base('OtherBase')), await kidAfter(base('Base')), await kidAfter('// ' + base('Base').replace(/\n/g, ' ')), await kidAfter(base('Base')) ];
    test(finds.join() === '1,0,1,0', 'its parent renamed, back, commented out, back: a finding, none, a finding, none (got ' + finds + ')');

    var kids = async function() {
      var res = await a.request('typeHierarchy/subtypes', { item: { data: { classId: 'fresh.Base' } } });
      return ( res.result || [] ).map(function(i) { return i.name; }).join();
    };
    var before = await kids();
    a.save('Kid.js', '// ' + kid.replace(/\n/g, ' '));
    var after = await kids();
    a.save('Kid.js', kid);
    test(/Kid/.test(before) && ! /Kid/.test(after), 'a saved file with its class commented out: no longer listed as a subclass (' + before + ' / ' + after + ')');

    // The journal is renamed outside the editor; the next server was built before that, right after `a` connected.
    put('services.jrl', services('gadgets'));
    put('gadgets.jrl', ROW);
    var b = await connect();
    var gadget = await b.open('gadgets.jrl', ROW);
    test(gadget.pushed && gadget.pushed.length === 1, 'the next session reads the renamed journal (got ' + JSON.stringify(gadget.pushed) +
      ( gadget.pushed && gadget.pushed.length ? '' : ', daemon log: ' + fs.readFileSync(require('../src/daemon').socketPath(root).replace(/\.sock$/, '.log'), 'utf8').slice(-1500) ) + ')');

    git('add -A'); git('commit -qm three');
    await sleep(2500);
    var alive = await b.request('workspace/symbol', { query: 'Widget' });
    test(! b.child.gone && Array.isArray(alive.result), 'a plain commit keeps the resident LSP');
    git('merge -q --no-edit other');
    await until(function() { return b.child.gone; });
    test(!! b.child.gone, 'a merge on the same branch ends it, though HEAD still names that branch');
  } catch ( e ) {
    test(false, 'resident daemon freshness: ' + ( e && e.stack || e ));
  } finally {
    if ( idle === undefined ) delete process.env.FOAM_LSP_DAEMON_IDLE_MS; else process.env.FOAM_LSP_DAEMON_IDLE_MS = idle;
    if ( poll === undefined ) delete process.env.FOAM_LSP_HEAD_POLL_MS; else process.env.FOAM_LSP_HEAD_POLL_MS = poll;
    children.forEach(function(c) { c.kill(); });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

section('resident daemon — what listen and the server start');
(function() {
  var path = require('path'), os = require('os'), cp = require('child_process');
  var dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-listen-')));
  // listen with the worker and the server stubbed: the worker's tick is a tenth of the limit.
  var script = "var w = require('worker_threads'), every;" +
    "w.Worker = function(code, o) { every = o.workerData.every; return { unref: function() {} }; };" +
    "var p = require.resolve(" + JSON.stringify(path.join(__dirname, '..', 'src', 'server.js')) + ");" +
    "require.cache[p] = { id: p, filename: p, loaded: true, exports: { start: function() { return { stop: function() {} }; } } };" +
    "globalThis.__foamLSPIndex__ = { snapshotRegistered: function() {} };" +
    "require(" + JSON.stringify(require.resolve('../src/daemon')) + ").listen(process.argv[1]);" +
    "process.stdout.write(String(every), function() { process.exit(0); });";
  var limit = function(wait) {
    var env = Object.assign({}, process.env, { FOAM_LSP_REQUEST_TIMEOUT_MS: wait });
    return cp.spawnSync(process.execPath, [ '-e', script, path.join(dir, 's.sock') ], { env: env, timeout: 20000, encoding: 'utf8' }).stdout;
  };
  try {
    var plain = limit(''), longer = limit('600000');
    test(plain === '60000' && longer === '120000', 'listen ends a stuck daemon after 10 minutes, or twice a longer request limit (' + plain + ', ' + longer + ')');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }

  var gitPath = require.resolve('../src/gitWatch'), was = require.cache[gitPath], watched = null;
  var exitOn = process.env.FOAM_LSP_EXIT_ON_HEAD_CHANGE, rootsWere = globalThis.__foamLSPRoots__;
  require.cache[gitPath] = { id: gitPath, filename: gitPath, loaded: true,
    exports: function(roots) { watched = roots; return function() { return null; }; } };
  try {
    process.env.FOAM_LSP_EXIT_ON_HEAD_CHANGE = '1';
    globalThis.__foamLSPRoots__ = { project: '/a', foam3: '/b' };
    var PassThrough = require('stream').PassThrough;
    require('../src/server').start({ input: new PassThrough(), output: new PassThrough(), quit: function() {} }).stop();
    test(String(watched) === '/a,/b', 'the server watches the project\'s repository and foam3\'s (got ' + watched + ')');
  } finally {
    if ( was ) require.cache[gitPath] = was; else delete require.cache[gitPath];
    if ( exitOn === undefined ) delete process.env.FOAM_LSP_EXIT_ON_HEAD_CHANGE; else process.env.FOAM_LSP_EXIT_ON_HEAD_CHANGE = exitOn;
    globalThis.__foamLSPRoots__ = rootsWere;
  }
})();

// The bridge reads a failed request as an error only if it asks the server to answer one.
{
  var bridge = Object.create(mcp.FoamLSPClient.prototype), asked = null;
  var noDaemon = process.env.FOAM_LSP_NO_DAEMON;
  process.env.FOAM_LSP_NO_DAEMON = '1';
  bridge.projectRoot = require('os').tmpdir();   // the folder must exist: a failed spawn has no child to kill
  bridge._rejectReady = function() {};
  bridge._onExit = function() {};
  bridge._rawRequest = function(method, params) { if ( method === 'initialize' ) asked = params; return new Promise(function() {}); };
  bridge.start();
  if ( bridge.child ) bridge.child.kill();
  if ( noDaemon === undefined ) delete process.env.FOAM_LSP_NO_DAEMON; else process.env.FOAM_LSP_NO_DAEMON = noDaemon;
  test(!! ( asked && asked.initializationOptions && asked.initializationOptions.errorsAsErrors ), 'the MCP bridge asks for errors as errors');
}

// A server that was given up on may still write, and exit, after the next one started.
{
  var dropped = new mcp.FoamLSPClient(require('os').tmpdir()), read = 0;
  var env = process.env.FOAM_LSP_NO_DAEMON;
  process.env.FOAM_LSP_NO_DAEMON = '1';
  dropped._rawRequest = function() { return new Promise(function() {}); };
  dropped._onStdout = function() { read++; };
  dropped.start();
  if ( env === undefined ) delete process.env.FOAM_LSP_NO_DAEMON; else process.env.FOAM_LSP_NO_DAEMON = env;
  var old = dropped.child, next = {};
  old.kill();
  dropped.child = next;
  old.stdout.emit('data', Buffer.from('late'));
  test(read === 0, 'the MCP bridge ignores what a dropped server writes');
  old.emit('exit', 1, null);
  test(dropped.child === next, 'and its exit leaves the next server running');
}

section('resident daemon — a new client reads the changed files');
(function() {
  var path = require('path'), os = require('os'), cp = require('child_process');
  var dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-refresh-')));
  var script = "var p = require.resolve(" + JSON.stringify(path.join(__dirname, '..', 'src', 'server.js')) + ");" +
    "require.cache[p] = { id: p, filename: p, loaded: true, exports: { start: function() { return { stop: function() {} }; } } };" +
    "var nop = function() {}, said = false;" +
    "globalThis.__foamLSPIndex__ = { snapshotRegistered: nop, buildFileIndex: nop, registryStaleReason: nop," +
    "  reregisterChanged: nop, refreshJournals: nop, refreshDeclarations: function() { said = true; } };" +
    "require(" + JSON.stringify(require.resolve('../src/daemon')) + ").listen(process.argv[1]);" +
    "var net = require('net'), tries = 0;" +
    "(function connect() {" +
    "  var c = net.connect(process.argv[1]);" +
    "  c.on('error', function() { if ( ++tries < 200 ) setTimeout(connect, 25); else process.exit(1); });" +
    "  c.on('connect', function() { setTimeout(function() { process.stdout.write(String(said), function() { process.exit(0); }); }, 200); });" +
    "})();";
  try {
    var said = cp.spawnSync(process.execPath, [ '-e', script, path.join(dir, 's.sock') ], { timeout: 20000, encoding: 'utf8' }).stdout;
    test(said === 'true', 'each client of the daemon brings the declarations up to date (got ' + said + ')');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})();

section('gitWatch — which git commands move files');
(function() {
  var os = require('os'), path = require('path'), cp = require('child_process');
  var root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-gitwatch-')));
  var wt = root + '-wt';
  var git = function(args, cwd) { cp.execSync('git -c user.name=t -c user.email=t@t ' + args, { cwd: cwd || root, stdio: 'pipe' }); };
  var write = function(n, dir) { fs.writeFileSync(path.join(dir || root, n), n); git('add -A', dir); git('commit -qm ' + n, dir); };
  try {
    var watch = require('../src/gitWatch');
    git('init -q'); write('a'); write('b');
    git('worktree add -q -b side ' + wt);
    var main = watch([ root ]), side = watch([ wt ]);
    write('c'); git('checkout -q -b same');
    test(! main(), 'a commit and a new branch move no files');
    git('reset -q --hard HEAD~1');
    test(!! main(), 'reset moves files');
    test(! main() && ! side(), 'and is reported once, to its own worktree only');
    write('d', wt); git('reset -q --hard HEAD~1', wt);
    test(!! side(), 'a reset in a linked worktree is seen through its own reflog');

    var fails = function(args) { try { git(args); return false; } catch ( e ) { return true; } };
    var edit = function(text, branch) {
      if ( branch ) git('checkout -q -b ' + branch);
      fs.writeFileSync(path.join(root, 'a'), text); git('commit -qam ' + text);
    };
    git('checkout -q -b mine'); git('checkout -q -b clash'); edit('theirs'); git('checkout -q mine'); edit('ours');
    var stops = function(args, head, undo) {
      var w = watch([ root ]);
      var stopped = fails(args), first = w(), second = w(), booted = watch([ root ])();
      test(stopped && first && path.basename(first) === head && ! second && ! booted,
        args + ' stopped on a conflict is seen once, and not by a watch started during it (got ' + [ first, second, booted ] + ')');
      git(undo);
      w();
    };
    stops('merge -q clash', 'MERGE_HEAD', 'merge --abort');
    stops('cherry-pick clash', 'CHERRY_PICK_HEAD', 'cherry-pick --abort');
    edit('later');   // so that undoing the commit before it conflicts
    stops('revert --no-edit HEAD~1', 'REVERT_HEAD', 'revert --abort');
    // The rebase checks its base out first, which the reflog shows: the watch starts after that stop.
    git('checkout -q -b picks clash'); edit('third'); git('checkout -q mine');
    var during = watch([ root ]);
    fails('rebase clash');
    test(!! during(), 'a rebase that stops is seen');
    var stoppedAt = path.join(root, '.git', 'REBASE_HEAD'), at = fs.readFileSync(stoppedAt, 'utf8');
    fs.rmSync(stoppedAt);
    during();
    fs.writeFileSync(stoppedAt, at);
    test(path.basename(during() || '') === 'REBASE_HEAD', 'and so is its next stop, which only writes REBASE_HEAD');
    git('rebase --abort');
    git('checkout -q same');
    // Lines written here as git writes them: a reset to HEAD, then an amended commit.
    var reflog = function(from, to, action) { fs.appendFileSync(path.join(root, '.git', 'logs', 'HEAD'), from + ' ' + to + ' t <t@t> 1 +0000\t' + action + '\n'); };
    var sha = cp.execSync('git rev-parse HEAD', { cwd: root }).toString().trim();
    main();
    reflog(sha, sha, 'reset: moving to HEAD');
    test(!! main(), 'a reset to HEAD, which logs the same sha twice, moves files');
    reflog(sha, sha.replace(/./g, 'a'), 'commit (amend): again');
    test(! main(), 'an amended commit moves no files');
    var logFile = path.join(root, '.git', 'logs', 'HEAD'), headFile = path.join(root, '.git', 'HEAD');
    var headWas = fs.readFileSync(headFile, 'utf8'), expired = watch([ root ]);
    fs.writeFileSync(logFile, sha + ' ' + sha.replace(/./g, 'b') + ' t <t@t> 1 +0000\tcommit: x\n');
    fs.writeFileSync(headFile, 'ref: refs/heads/side\n');
    test(expired() === headFile, 'with the last line gone from the reflog, a changed HEAD counts');
    fs.writeFileSync(headFile, headWas);
    var both = watch([ root, wt ]);
    write('e', wt); git('reset -q --hard HEAD~1', wt);
    test(!! both(), 'a move in the second of two repositories is seen');
    git('config core.logAllRefUpdates false');
    fs.renameSync(path.join(root, '.git', 'logs'), path.join(root, '.git', 'logs-off'));
    var bare = watch([ root ]);
    git('checkout -q side~0');
    test(!! bare(), 'with no reflog a changed HEAD still counts');
  } catch ( e ) {
    test(false, 'gitWatch: ' + e.message);
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
})();

module.exports = { done: Promise.all([ lintSyncDone, freshDone ]) };
