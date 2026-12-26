/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */


// Split from testFoamLSP.js — utilities tests.
// Shared harness (test/section + boot-time handlers) is required once
// by the entrypoint; this module reads its own copy.

var h = require('./_harness');
var test = h.test, section = h.section;
var index = h.index;
var classifier = foam.parse.lsp.FileClassifier.create();
var cache = h.cache, analyzer = h.analyzer;
var completionHandler = h.completionHandler, memberHandler = h.memberHandler;
var hoverHandler = h.hoverHandler, diagHandler = h.diagHandler;
var defHandler = h.defHandler, semanticHandler = h.semanticHandler;
var cssTokenResolver = h.cssTokenResolver;
var path = h.path, fs = h.fs, Q = h.Q;
var TEST_FILES = h.TEST_FILES;
var passes = h.counters.passes, failures = h.counters.failures;  // legacy references; counters live on h.counters
var SFV = h.SFV;

// === CURSOR ANALYZER TESTS ===

section('CursorAnalyzer');
var analyzer = foam.parse.lsp.CursorAnalyzer.create();

// offsetToPosition
var testText = 'line0\nline1\nline2';
var pos = analyzer.offsetToPosition(testText, 6); // start of line1
test(pos.line === 1 && pos.character === 0, 'offsetToPosition: line 1 start');

// positionToOffset
var offset = analyzer.positionToOffset(testText, { line: 1, character: 3 });
test(offset === 9, 'positionToOffset: line1 char3 = offset 9, got: ' + offset);

// classId resolution (tree based — no more analyzer.resolveClassId regex)
var classText = 'foam.CLASS({ package: ' + Q + 'foam.parse' + Q + ', name: ' + Q + 'Suggestion' + Q + ' })';
test(cache.getClassIdAt('test:///x', classText, 0) === 'foam.parse.Suggestion',
  'cache.getClassIdAt extracts class id from captured model');

// requires resolution via cache.resolveRequiresMap (was analyzer.parseRequires regex)
var reqText = 'foam.CLASS({ package: ' + Q + 'x' + Q + ', name: ' + Q + 'Y' + Q + ', requires: [' + Q + 'foam.u2.DetailView' + Q + ', ' + Q + 'foam.u2.Element as El' + Q + '] })';
var reqMap = cache.resolveRequiresMap('test:///req', reqText, 0);
test(reqMap['DetailView'] === 'foam.u2.DetailView', 'cache.resolveRequiresMap: DetailView');
test(reqMap['El'] === 'foam.u2.Element', 'cache.resolveRequiresMap: alias El');
test(cache.resolveShortName('test:///req', reqText, 'DetailView', 0) === 'foam.u2.DetailView',
  'cache.resolveShortName: DetailView → foam.u2.DetailView');
test(cache.resolveShortName('test:///req', reqText, 'Nonexistent', 0) === null,
  'cache.resolveShortName: unknown short name returns null');

// getMethodSignature
var mockMethod = { name: 'start', code: function start(spec, args) {} };
test(analyzer.getMethodSignature(mockMethod) === 'start(spec, args)', 'getMethodSignature from code');

// getAllPropertiesForFile — includes implements interfaces
// FOAM JS doesn't merge interface props into class — we need to check separately
var implText = 'foam.CLASS({ package: ' + Q + 'foam.core.auth' + Q + ', name: ' + Q + 'User' + Q + ', implements: [' + Q + 'foam.core.auth.CreatedByAware' + Q + '] })';
var allProps = index.getAllPropertiesForFile('foam.core.auth.User', implText);
test(allProps['createdby'] != null, 'getAllPropertiesForFile includes createdBy from interface');

// === REAL FILE COVERAGE ===



// === REAL FILE COVERAGE ===

section('Real file coverage');

// Go-to-definition on real file
var defHandler2 = foam.parse.lsp.handlers.DefinitionHandler.create({ index: index });
index.buildFileIndex();
var defText2 = 'foam.CLASS({ extends: ' + Q + 'foam.core.auth.User' + Q + ' })';
var defResult2 = defHandler2.handle(defText2, { line: 0, character: 25 });
test(defResult2 != null && defResult2.uri.indexOf('User.js') !== -1, 'Go-to-definition finds User.js');

// this. on real class shows 200+ items
var realMemberText = fs.readFileSync(path.resolve(process.cwd(), 'foam3/src/foam/u2/CitationView.js'), 'utf8');
var realMemberHandler = foam.parse.lsp.handlers.MemberCompletionHandler.create({ index: index });
var realMemberResult = realMemberHandler.handle(realMemberText, { line: 79, character: 11 });
test(realMemberResult.items.length > 100, 'this. on real file: ' + realMemberResult.items.length + ' items');

// === FLAG-AWARE FILE INDEX TESTS ===



// === SEMANTIC TOKEN HANDLER TESTS ===



// === CSS TOKEN RESOLUTION ===

section('CSSTokenResolver — value resolution');
// cssTokenResolver is declared earlier (before HoverHandler init).

// Test resolveTokenValue on base tokens
var resolvedPrimary = cssTokenResolver.resolveTokenValue('primary400');
test(resolvedPrimary != null && resolvedPrimary !== '', 'resolveTokenValue: primary400 resolves to a value');
test(resolvedPrimary && resolvedPrimary.charAt(0) === '#', 'resolveTokenValue: primary400 resolves to hex color');

// Test resolveTokenValue on unknown token
var resolvedUnknown = cssTokenResolver.resolveTokenValue('totallyFakeToken');
test(resolvedUnknown === null, 'resolveTokenValue: unknown token returns null');

// Test resolveTokenValue on recursive $-references
var resolvedBg = cssTokenResolver.resolveTokenValue('backgroundDefault');
test(resolvedBg != null && resolvedBg.charAt(0) === '#', 'resolveTokenValue: backgroundDefault resolves through $white to hex');

// Test that loadFromJournals still works (uses JrlLoader internally now)
var resolver2 = foam.parse.lsp.CSSTokenResolver.create();
resolver2.loadFromRegistry();
resolver2.loadFromJournals();
test(Object.keys(resolver2.themeNames_).length >= 0, 'loadFromJournals: runs without error using JrlLoader');

// === TABLE COLUMNS / SEARCH COLUMNS ===



// === TABLE COLUMNS / SEARCH COLUMNS ===

section('tableColumns / searchColumns');

// Register a test model for column validation
foam.CLASS({
  package: 'foam.parse.lsp.test',
  name: 'ColumnTestModel',
  extends: 'foam.lang.FObject',
  properties: [
    { class: 'Long', name: 'id' },
    { class: 'String', name: 'firstName' },
    { class: 'String', name: 'lastName' },
    { class: 'Boolean', name: 'active' }
  ]
});

// Completion: cursor inside tableColumns array with partial 'fi' should filter matches
var colCompText = "foam.CLASS({\n  package: 'foam.parse.lsp.test',\n  name: 'ColumnTestModel',\n  extends: 'foam.lang.FObject',\n  properties: [\n    { class: 'Long', name: 'id' },\n    { class: 'String', name: 'firstName' },\n    { class: 'String', name: 'lastName' },\n    { class: 'Boolean', name: 'active' }\n  ],\n  tableColumns: ['fi']\n})";
var colCompResult = completionHandler.handle(colCompText, { line: 10, character: 20 });
var colItems = colCompResult.items || [];
test(colItems.some(function(it) { return it.label === 'firstName'; }), 'tableColumns: partial "fi" suggests firstName');

// Completion: empty partial should suggest all own properties
var colCompText2 = "foam.CLASS({\n  package: 'foam.parse.lsp.test',\n  name: 'ColumnTestModel',\n  extends: 'foam.lang.FObject',\n  properties: [\n    { class: 'Long', name: 'id' },\n    { class: 'String', name: 'firstName' },\n    { class: 'String', name: 'lastName' },\n    { class: 'Boolean', name: 'active' }\n  ],\n  tableColumns: ['']\n})";
var colCompResult2 = completionHandler.handle(colCompText2, { line: 10, character: 19 });
var colItems2 = colCompResult2.items || [];
test(colItems2.some(function(it) { return it.label === 'firstName'; }), 'tableColumns: suggests firstName');
test(colItems2.some(function(it) { return it.label === 'lastName'; }), 'tableColumns: suggests lastName');
test(colItems2.some(function(it) { return it.label === 'id'; }), 'tableColumns: suggests id');

// Completion: searchColumns too
var searchCompText = "foam.CLASS({\n  package: 'foam.parse.lsp.test',\n  name: 'ColumnTestModel',\n  extends: 'foam.lang.FObject',\n  properties: [\n    { class: 'Long', name: 'id' },\n    { class: 'String', name: 'firstName' }\n  ],\n  searchColumns: ['']\n})";
var searchCompResult = completionHandler.handle(searchCompText, { line: 8, character: 19 });
var searchItems = searchCompResult.items || [];
test(searchItems.some(function(it) { return it.label === 'firstName'; }), 'searchColumns: suggests firstName');

// tableColumns with requires above — should suggest props, not classes
var colWithReqText = "foam.CLASS({\n  package: 'test',\n  name: 'ColReqTest',\n  requires: ['foam.u2.DetailView'],\n  properties: [\n    { class: 'String', name: 'myProp' }\n  ],\n  tableColumns: ['']\n})";
var colWithReqResult = completionHandler.handle(colWithReqText, { line: 7, character: 19 });
var colWithReqItems = colWithReqResult.items || [];
test(colWithReqItems.some(function(it) { return it.label === 'myProp'; }), 'tableColumns: suggests props not classes when requires is above');
test( ! colWithReqItems.some(function(it) { return it.label === 'foam.u2.DetailView'; }), 'tableColumns: does NOT suggest class names');

// Diagnostics: valid column name — no warning
var validColText = "foam.CLASS({\n  package: 'foam.parse.lsp.test',\n  name: 'ColDiagTest',\n  extends: 'foam.lang.FObject',\n  properties: [\n    { class: 'String', name: 'firstName' }\n  ],\n  tableColumns: ['firstName']\n})";
var validColDiags = diagHandler.handle(validColText);
var colWarns = validColDiags.filter(function(d) { return d.message.indexOf('firstName') !== -1 && d.message.indexOf('does not exist') !== -1; });
test(colWarns.length === 0, 'tableColumns: valid property NOT flagged');

// Diagnostics: invalid column name — should warn
var invalidColText = "foam.CLASS({\n  package: 'foam.parse.lsp.test',\n  name: 'ColDiagTest2',\n  extends: 'foam.lang.FObject',\n  properties: [\n    { class: 'String', name: 'firstName' }\n  ],\n  tableColumns: ['nonExistent']\n})";
var invalidColDiags = diagHandler.handle(invalidColText);
test(invalidColDiags.some(function(d) { return d.message.indexOf('nonExistent') !== -1 && d.message.indexOf('does not exist') !== -1; }), 'tableColumns: invalid property IS flagged');

// Diagnostics: inherited property — should NOT warn
var inheritedColText = "foam.CLASS({\n  package: 'foam.parse.lsp.test',\n  name: 'ColDiagTest3',\n  extends: 'foam.parse.lsp.test.ColumnTestModel',\n  tableColumns: ['firstName']\n})";
var inheritedColDiags = diagHandler.handle(inheritedColText);
var inheritedWarns = inheritedColDiags.filter(function(d) { return d.message.indexOf('firstName') !== -1 && d.message.indexOf('does not exist') !== -1; });
test(inheritedWarns.length === 0, 'tableColumns: inherited property NOT flagged');

// Diagnostics: searchColumns works too
var invalidSearchText = "foam.CLASS({\n  package: 'foam.parse.lsp.test',\n  name: 'ColDiagTest4',\n  extends: 'foam.lang.FObject',\n  properties: [\n    { class: 'String', name: 'x' }\n  ],\n  searchColumns: ['bogus']\n})";
var invalidSearchDiags = diagHandler.handle(invalidSearchText);
test(invalidSearchDiags.some(function(d) { return d.message.indexOf('bogus') !== -1; }), 'searchColumns: invalid property IS flagged');

// === RAW CSS VALUE DIAGNOSTICS ===



// === CSS TOKEN RESOLVER — REVERSE LOOKUP ===
section('CSSTokenResolver.findTokenForValue');

var resolver = foam.parse.lsp.CSSTokenResolver.create();
resolver.loadFromRegistry();
resolver.loadFromJournals();

// Pick a known ColorToken and verify round-trip
var allNames = resolver.getAllTokenNames();
var colorName = null;
for ( var i = 0 ; i < allNames.length ; i++ ) {
  var info = resolver.getTokenInfo(allNames[i]);
  if ( info && info.type === 'ColorToken' ) {
    var val = resolver.resolveTokenValue(allNames[i]);
    if ( val && val.charAt(0) === '#' ) { colorName = allNames[i]; break; }
  }
}
if ( colorName ) {
  var colorVal = resolver.resolveTokenValue(colorName);
  test(resolver.findTokenForValue(colorVal) === colorName,
    'findTokenForValue: exact-hex match returns token name (' + colorName + ')');
  test(resolver.findTokenForValue(colorVal.toUpperCase()) === colorName,
    'findTokenForValue: case-insensitive');
}
test(resolver.findTokenForValue('#deadbeef') === null,
  'findTokenForValue: unknown color returns null');
test(resolver.findTokenForValue(null) === null,
  'findTokenForValue: null input returns null');

// 3-char hex normalization: '#f00' → '#ff0000'
var f00 = resolver.findTokenForValue('#ff0000');
var f00Short = resolver.findTokenForValue('#f00');
test(f00 === f00Short, 'findTokenForValue: 3-char hex normalizes to 6-char');

// === CREATE CONTEXT (DEEP + STRINGS + COMMENTS) ===

// === Tree-sitter grammar parity (VS Code TextMate + Zed scm) ===
// The LSP handles foam.<X> generically AND treats refines /
// sourceModel / targetModel / view / class as class-id slots. The
// VS Code TextMate grammar and the Zed tree-sitter highlights MUST
// follow suit so syntax highlighting matches LSP behavior. These
// regex/text checks pin the grammar files so future grammar tweaks
// can't silently drop coverage.
section('Tree-sitter parity: foam.<X> highlight + class-id slots');

var fs_ts  = require('fs');
var path_ts = require('path');

// VS Code TextMate grammar
var vscodeJs = JSON.parse(fs_ts.readFileSync(
  path_ts.join(__dirname, '../editors/vscode/syntaxes/foam-js.tmLanguage.json'),
  'utf8'));
var vscodePatterns = (vscodeJs.patterns || []).map(function(p) { return p.match || ''; }).join('\n');

test(/foam.+\[A-Z\].*A-Z0-9_/.test(vscodePatterns),
  'VS Code foam-js grammar matches generic foam.<UPPER>(...) call (not hardcoded names)');
test(! /CLASS\|ENUM\|INTERFACE\|RELATIONSHIP\)\\\\s\*\(\?=/.test(vscodePatterns) ||
     /\[A-Z\]\[A-Z0-9_\]\*/.test(vscodePatterns),
  'VS Code foam-js grammar no longer hardcodes the model-type list');

['refines', 'sourceModel', 'targetModel', 'view', 'class'].forEach(function(slot) {
  test(vscodePatterns.indexOf(slot) >= 0,
    'VS Code foam-js grammar lists "' + slot + '" as a class-id slot');
});

// Zed tree-sitter highlights
var zedHi = fs_ts.readFileSync(
  path_ts.join(__dirname, '../editors/zed-foam3/languages/foam-javascript/highlights.scm'),
  'utf8');

test(/#match\?\s+@function\.macro\s+"\^\[A-Z\]\[A-Z0-9_\]\*\$"/.test(zedHi) ||
     /\[A-Z\]\[A-Z0-9_\]\*/.test(zedHi),
  'Zed foam-javascript highlights match generic foam.<UPPER> call');
test(/foam.*function\.macro/.test(zedHi.replace(/\s+/g, ' ')) ||
     /\(\#eq\?\s+@\S+\s+"foam"\)/.test(zedHi),
  'Zed foam-javascript highlights bind the receiver `foam` for the macro');
['refines', 'sourceModel', 'targetModel', 'view', 'class'].forEach(function(slot) {
  test(new RegExp('"' + slot + '"').test(zedHi),
    'Zed foam-javascript highlights list "' + slot + '" as a class-id slot');
});

section('class-file gate routes through the injected classifier');

var REAL_MODEL = 'foam.CLASS({ package: ' + Q + 'com.example' + Q +
                 ', name: ' + Q + 'GateProbe' + Q + ', properties: [] });';

// Sanity: the shared classifier does call this a class file.
test(classifier.classify('file:///GateProbe.js', REAL_MODEL) === 'class',
  'gate probe: the real model classifies as a class file');

// classify is the gate. significantCalls is reached only past it, from
// DiagnosticsHandler's model-offset scan, so a stub carrying classify alone
// still passes every test below — but a handler sabotaged to ignore the gate
// then dies on the missing method instead of answering, and the red run that
// is supposed to prove these tests proves nothing. Both stay.
var refusingClassifier = {
  classify:         function() { return 'other'; },
  significantCalls: function() { return []; }
};

var gateSymbol = foam.parse.lsp.handlers.SymbolHandler.create({
  cache: cache, fileClassifier: refusingClassifier });
test(gateSymbol.handle(REAL_MODEL, 'file:///GateProbe.js').length === 0,
  'SymbolHandler asks the classifier, not a regex of its own');

// Character 6 sits where hover answers null whichever gate is in force, so
// the refusing half alone passed against a handler with no gate at all.
// Character 13 answers, which makes the pair mean something.
var hoverArgs = { index: index, cache: cache,
  cssTokenResolver: cssTokenResolver };
var gateHoverOn = foam.parse.lsp.handlers.HoverHandler.create(
  Object.assign({ fileClassifier: classifier }, hoverArgs));
var gateHover = foam.parse.lsp.handlers.HoverHandler.create(
  Object.assign({ fileClassifier: refusingClassifier }, hoverArgs));
var HOVER_AT = { line: 0, character: 13 };
test(gateHoverOn.handle(REAL_MODEL, HOVER_AT, 'file:///GateProbe.js') !== null,
  'gate probe: Hover answers on the real model through the shared classifier');
test(gateHover.handle(REAL_MODEL, HOVER_AT, 'file:///GateProbe.js') === null,
  'HoverHandler asks the classifier, not a regex of its own');

var gateCodeLens = foam.parse.lsp.handlers.CodeLensHandler.create({
  index: index, cache: cache, fileClassifier: refusingClassifier });
test(gateCodeLens.handle(REAL_MODEL, 'file:///GateProbe.js').length === 0,
  'CodeLensHandler asks the classifier, not a regex of its own');

// REAL_MODEL has no member to complete, so both gates answered with an empty
// list and the refusing half passed against a handler with no gate at all.
// This fixture is the one the completion category already proves answers.
var MEMBER_MODEL = 'foam.CLASS({\n  package: ' + Q + 'test' + Q + ',\n  name: ' +
  Q + 'Foo' + Q + ',\n  requires: [\n    ' + Q + 'foam.parse.Suggestion' + Q +
  '\n  ],\n  imports: [\n    ' + Q + 'userDAO' + Q + '\n  ],\n  properties: [\n    { class: ' +
  Q + 'String' + Q + ', name: ' + Q + 'bar' + Q + ' }\n  ],\n  methods: [\n    function doStuff() {\n      this.\n    }\n  ]\n})';
var MEMBER_AT = { line: 14, character: 11 };
var memberArgs = { index: index, cache: cache };
var gateMemberOn = foam.parse.lsp.handlers.MemberCompletionHandler.create(
  Object.assign({ fileClassifier: classifier }, memberArgs));
var gateMember = foam.parse.lsp.handlers.MemberCompletionHandler.create(
  Object.assign({ fileClassifier: refusingClassifier }, memberArgs));
test(gateMemberOn.handle(MEMBER_MODEL, MEMBER_AT, 'file:///GateProbe.js')
  .items.length > 0,
  'gate probe: MemberCompletion answers on the real model through the shared classifier');
test(gateMember.handle(MEMBER_MODEL, MEMBER_AT, 'file:///GateProbe.js')
  .items.length === 0,
  'MemberCompletionHandler asks the classifier, not a regex of its own');

// The three below answer with something on a real model, so each pair pins the
// gate from both sides: the shared classifier lets the answer through, the
// refusing stub takes the same answer away. A one-sided assertion would pass
// on a handler that had simply stopped answering.

// Completion takes two values ('class' and 'pom'), the only gate here that
// does, so a handler that kept a private single-value regex would diverge on
// exactly this one.
var completionArgs = { index: index, cache: cache,
  cssTokenResolver: cssTokenResolver };
var gateCompletionOn = foam.parse.lsp.handlers.CompletionHandler.create(
  Object.assign({ fileClassifier: classifier }, completionArgs));
var gateCompletionOff = foam.parse.lsp.handlers.CompletionHandler.create(
  Object.assign({ fileClassifier: refusingClassifier }, completionArgs));
var COMPLETE_AT = { line: 0, character: REAL_MODEL.indexOf('GateProbe') + 11 };
test(gateCompletionOn.handle(REAL_MODEL, COMPLETE_AT, 'file:///GateProbe.js')
  .items.length > 0,
  'gate probe: Completion answers on the real model through the shared classifier');
test(gateCompletionOff.handle(REAL_MODEL, COMPLETE_AT, 'file:///GateProbe.js')
  .items.length === 0,
  'CompletionHandler asks the classifier, not a regex of its own');

// Diagnostics routes three ways ('pom' to the pom scan, 'class' to the model
// scan, anything else to nothing), so it needs a model that actually reports
// something for the shared-classifier half to mean anything.
var BAD_MODEL = 'foam.CLASS({ package: ' + Q + 'com.example' + Q +
                ', name: ' + Q + 'GateProbe' + Q + ', properties: [ { class: ' +
                Q + 'NoSuchClassAtAll' + Q + ', name: ' + Q + 'x' + Q + ' } ] });';
var diagArgs = { index: index, cache: cache, cssTokenResolver: cssTokenResolver,
  i18nHandler: h.i18nHandler };
var gateDiagOn = foam.parse.lsp.handlers.DiagnosticsHandler.create(
  Object.assign({ fileClassifier: classifier }, diagArgs));
var gateDiagOff = foam.parse.lsp.handlers.DiagnosticsHandler.create(
  Object.assign({ fileClassifier: refusingClassifier }, diagArgs));
test(gateDiagOn.handle(BAD_MODEL, 'file:///GateProbe.js').some(function(d) {
    return d.message.indexOf('NoSuchClassAtAll') !== -1;
  }),
  'gate probe: Diagnostics reports the unknown property type through the shared classifier');
test(gateDiagOff.handle(BAD_MODEL, 'file:///GateProbe.js').length === 0,
  'DiagnosticsHandler asks the classifier, not a regex of its own');

// Definition resolves the extends target, so the shared half lands on a real
// file location rather than an empty list.
var EXT_MODEL = 'foam.CLASS({ package: ' + Q + 'com.example' + Q + ', name: ' +
                Q + 'GateProbe' + Q + ', extends: ' + Q + 'foam.lang.FObject' +
                Q + ', properties: [] });';
var EXT_AT = { line: 0, character: EXT_MODEL.indexOf('foam.lang.FObject') + 3 };
var gateDefOn = foam.parse.lsp.handlers.DefinitionHandler.create({
  index: index, fileClassifier: classifier });
var gateDefOff = foam.parse.lsp.handlers.DefinitionHandler.create({
  index: index, fileClassifier: refusingClassifier });
var defHit = gateDefOn.handle(EXT_MODEL, EXT_AT, 'file:///GateProbe.js');
test(defHit && defHit.uri && defHit.uri.indexOf('FObject.js') !== -1,
  'gate probe: Definition resolves the extends target through the shared classifier');
test(gateDefOff.handle(EXT_MODEL, EXT_AT, 'file:///GateProbe.js') === null,
  'DefinitionHandler asks the classifier, not a regex of its own');
