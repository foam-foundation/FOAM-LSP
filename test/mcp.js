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

module.exports = { done: lintSyncDone };
