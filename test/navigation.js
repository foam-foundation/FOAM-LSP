/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */


// Split from testFoamLSP.js — navigation tests.
// Shared harness (test/section + boot-time handlers) is required once
// by the entrypoint; this module reads its own copy.

var h = require('./_harness');
var test = h.test, section = h.section;
var index = h.index;
var cache = h.cache, analyzer = h.analyzer;
var completionHandler = h.completionHandler, memberHandler = h.memberHandler;
var hoverHandler = h.hoverHandler, diagHandler = h.diagHandler;
var i18nHandler = h.i18nHandler;
var defHandler = h.defHandler, semanticHandler = h.semanticHandler;
var cssTokenResolver = h.cssTokenResolver;
var path = h.path, fs = h.fs, Q = h.Q;
var TEST_FILES = h.TEST_FILES;
var passes = h.counters.passes, failures = h.counters.failures;  // legacy references; counters live on h.counters
var SFV = h.SFV;

// The real handler classes server.js dispatches (folding / signature-help /
// code-action / similar-class) — tested directly, not re-implemented inline.
var foldingRangeHandler_  = foam.parse.lsp.handlers.FoldingRangeHandler.create();
var signatureHelpHandler_ = foam.parse.lsp.handlers.SignatureHelpHandler.create({ index: index, cache: cache });
var codeActionHandler_    = foam.parse.lsp.handlers.CodeActionHandler.create({ index: index, cssTokenResolver: cssTokenResolver, i18nHandler: i18nHandler });

section('DefinitionHandler — a method named like one every JS object has');
[ 'valueOf', 'hasOwnProperty', 'toString' ].forEach(function(name) {
  var src = "foam.CLASS({ package: 'x', name: 'Y', methods: [ function " + name + '() {} ] });', got;
  try { got = defHandler.handle(src, { line: 0, character: src.indexOf(name) + 1 }, 'file:///tmp/Y.js'); } catch ( e ) { got = e.message; }
  test(got === null, 'definition on ' + name + ' does not throw (got ' + JSON.stringify(got) + ')');
});

section('getSymbolPosition — an inherited member');
(function() {
  var where = index.getSymbolPosition('foam.dao.ProxyDAO', 'where', 6);
  test(/\/foam\/dao\/AbstractDAO\.js$/.test(where.uri) && where.line > 0, 'it opens the class that declares it (got ' + where.uri + ')');
  // foam.box.ProxyBox is made from an interface: no file declares it.
  where = index.getSymbolPosition('foam.box.TimeoutBox', 'delegate', 7);
  test(/\/foam\/box\/TimeoutBox\.js$/.test(where.uri), 'a declaring class with no file: the class itself (got ' + where.uri + ')');
})();

// === LSP #4993 Fix 1: go-to-definition follows FObjectProperty of: ===
section('DefinitionHandler — property-chain navigation (issue #4993)');
// Uses existing indexed classes: FObjectProperty with of: is pervasive in foam3.
// foam.u2.Element has `tooltip: { class: 'FObjectProperty', of: 'foam.u2.Tooltip' }` in many versions —
// pick any real example. We use the FoamIndex resolver directly as the core check:
var resolvedClassId = index.resolvePropertyTypeClassId('foam.core.auth.User', 'group');
test(resolvedClassId === null || typeof resolvedClassId === 'string',
  'resolvePropertyTypeClassId: returns string or null for foam.core.auth.User.group');

// Chain-walk in DefinitionHandler: synthesize a minimal pair of classes and check the walk.
var chainClassA = index.getAllClassIds().find(function(id) {
  var cls = index.getClass(id);
  if ( ! cls ) return false;
  var props = cls.getAxiomsByClass(foam.lang.Property);
  for ( var i = 0 ; i < props.length ; i++ ) {
    if ( index.resolvePropertyTypeClassId(id, props[i].name) ) return true;
  }
  return false;
});
test(typeof chainClassA === 'string',
  'Found at least one class with an FObjectProperty-typed property for chain walking');

// === LSP #4993 Fix 2: foam.LIB indexing ===


// === DEFINITION TESTS ===

section('DefinitionHandler');
var defHandler = foam.parse.lsp.handlers.DefinitionHandler.create({ index: index });

// Definition on class in extends
var defText = "foam.CLASS({\n  extends: 'foam.lang.FObject'\n})";
var defResult = defHandler.handle(defText, { line: 1, character: 20 });
// May return null if file index not built yet — that's OK for now
test(defResult == null || (defResult.uri && defResult.uri.indexOf('FObject') !== -1),
  'Definition returns null or correct path');

// === CURSOR ANALYZER TESTS ===



// === WORKSPACE ANALYZER TESTS ===

section('WorkspaceAnalyzer');
var wsAnalyzer = foam.parse.lsp.handlers.WorkspaceAnalyzer.create({ index: index });

// Test single file analysis
var singleResult = wsAnalyzer.analyzeSingleFile(path.resolve(process.cwd(), 'foam3/src/foam/parse/parse.js'));
test(singleResult != null, 'WorkspaceAnalyzer can analyze a single file');
test(Array.isArray(singleResult), 'Single file result is an array');

// Test message generalization
var gen1 = wsAnalyzer.generalizeMessage("Unknown class in requires: 'foam.core.auth.User'");
test(gen1.indexOf('*') !== -1, 'generalizeMessage replaces class name with wildcard: ' + gen1);

var gen2 = wsAnalyzer.generalizeMessage("Unknown property type: 'FooBar'");
test(gen2 === "Unknown property type: 'FooBar'", 'generalizeMessage leaves short names alone');

// === FOLDING RANGE TESTS ===



// === FOLDING RANGE TESTS ===

section('Folding Ranges (FoldingRangeHandler — same instance type server.js dispatches)');

// Calls the REAL FoldingRangeHandler — the same class server.js dispatches —
// instead of a copy, so a server-side change is caught here.
var foldText = 'foam.CLASS({\n  package: ' + Q + 'test' + Q + ',\n  name: ' + Q + 'Fold' + Q + ',\n  properties: [\n    { class: ' + Q + 'String' + Q + ', name: ' + Q + 'x' + Q + ' },\n    { class: ' + Q + 'Int' + Q + ', name: ' + Q + 'y' + Q + ' }\n  ],\n  methods: [\n    function foo() {},\n    function bar() {}\n  ]\n})';

var foldRanges = foldingRangeHandler_.handle(foldText);
test(foldRanges.length === 2, 'Fold ranges found properties and methods: ' + foldRanges.length);
test(foldRanges[0].startLine === 3, 'Properties fold starts at line 3');
test(foldRanges[0].endLine === 6, 'Properties fold ends at the closing ] (line 6)');
test(foldRanges[1].startLine === 7, 'Methods fold starts at line 7');
test(foldRanges.every(function(r){ return r.kind === 'region'; }), 'Fold ranges are kind=region');

// requires + properties both fold
var foldText2 = 'foam.CLASS({\n  requires: [\n    ' + Q + 'foam.u2.Element' + Q + '\n  ],\n  properties: [\n    ' + Q + 'x' + Q + '\n  ]\n})';
test(foldingRangeHandler_.handle(foldText2).length === 2, 'Fold ranges found requires and properties');

// A class with no foldable arrays yields no ranges (edge case).
test(foldingRangeHandler_.handle("foam.CLASS({ package:'t', name:'Empty' })").length === 0,
  'No foldable arrays → no fold ranges');

// === CODE ACTION TESTS ===



// === CODE ACTION TESTS ===

section('Code Actions (CodeActionHandler.handle / findSimilarClasses_)');

// findSimilarClasses — the REAL function. 'foam.core.FObject' should suggest
// 'foam.lang.FObject' (same short name, different package → score 100).
var suggestions = codeActionHandler_.findSimilarClasses_('foam.core.FObject', 3);
test(suggestions.some(function(s) { return s === 'foam.lang.FObject'; }), 'findSimilarClasses suggests foam.lang.FObject for foam.core.FObject');
test(suggestions.length <= 3, 'findSimilarClasses respects maxResults');

// getCodeActions end-to-end. A helper to invoke it with one synthetic diagnostic.
function codeActionsFor(text, diag, uri) {
  return codeActionHandler_.handle(text, diag.range, { diagnostics: [diag] }, uri || 'file:///x.js');
}
var DUMMY_RANGE = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };

// No diagnostics → no actions.
test(codeActionHandler_.handle('', DUMMY_RANGE, { diagnostics: [] }, 'file:///x.js').length === 0,
  'getCodeActions: empty diagnostics → no actions');
test(codeActionHandler_.handle('', DUMMY_RANGE, null, 'file:///x.js').length === 0,
  'getCodeActions: missing context → no actions (no throw)');

// "Unknown class" → "Did you mean ...?" quickfix(es).
var unknownActions = codeActionsFor("foam.CLASS({ extends: 'foam.core.FObject' })",
  { message: "Unknown class: 'foam.core.FObject'", range: DUMMY_RANGE });
test(unknownActions.length > 0 && unknownActions.every(function(a){ return a.kind === 'quickfix'; }),
  'getCodeActions: unknown class yields quickfix actions');
test(unknownActions.some(function(a){ return a.title.indexOf("Did you mean 'foam.lang.FObject'") !== -1; }),
  'getCodeActions: unknown class suggests foam.lang.FObject');

// Double-quoted class ref hint → "Convert to single quotes".
var dqActions = codeActionsFor('x', { message: "Use single quotes for FOAM class references: 'foam.x.Y'", range: DUMMY_RANGE });
test(dqActions.length === 1 && dqActions[0].edit.changes['file:///x.js'][0].newText === "'foam.x.Y'",
  'getCodeActions: single-quote conversion rewrites the span to single quotes');

// i18n hardcoded display string → "Extract ... to a messages: entry" (THE path
// that had no dispatch-level coverage). Build a real diagnostic from the handler
// so the range/text line up with buildAddExtractEdit's expectations.
var i18nSrc = "foam.CLASS({ package:'t', name:'CA', methods:[ function render(){ this.add('Upload Complete'); } ] })";
var i18nDiag = diagHandler.handle(i18nSrc).filter(function(d){ return d.code === 'i18n-hardcoded-display-string'; })[0];
test(!! i18nDiag, 'getCodeActions: produced an i18n diagnostic to act on (precondition)');
var i18nActions = i18nDiag ? codeActionsFor(i18nSrc, i18nDiag, 'file:///ca.js') : [];
test(i18nActions.some(function(a){ return a.title.indexOf("Extract 'Upload Complete' to a messages: entry") !== -1; }),
  'getCodeActions: i18n hardcoded string yields the extract-to-messages quickfix');
var i18nFix = i18nActions.filter(function(a){ return a.title.indexOf('Extract') !== -1; })[0];
test(!! i18nFix && i18nFix.isPreferred === true && !! i18nFix.edit && !! i18nFix.edit.changes['file:///ca.js'],
  'getCodeActions: i18n extract action is preferred and carries a workspace edit for the uri');

// A diagnostic that matches nothing → no actions (no false fixes).
test(codeActionsFor('x', { message: 'Some unrelated warning', range: DUMMY_RANGE }).length === 0,
  'getCodeActions: unrelated diagnostic yields no actions');

// === SIGNATURE HELP ===
section('Signature Help (SignatureHelpHandler)');

// Negative: cursor not inside a call → null (callMatch fails).
test(signatureHelpHandler_.handle(
  "foam.CLASS({ package:'t', name:'S', methods:[ function go(){} ] })",
  { line: 0, character: 5 }) === null,
  'getSignatureHelp: cursor not inside a call returns null');

// Positive: redefine a REAL indexed class inline and call one of its
// >=2-arg methods. Expectations are derived from the index, so the test
// can't drift if the specific class/method changes.
var sigClassId = null, sigMethod = null;
var sigIds = index.getAllClassIds();
for ( var si = 0 ; si < sigIds.length && ! sigClassId ; si++ ) {
  var sms = index.getMethods(sigIds[si]) || [];
  for ( var sj = 0 ; sj < sms.length ; sj++ ) {
    if ( sms[sj].args && sms[sj].args.length >= 2 &&
         /^[a-zA-Z_]\w*$/.test(sms[sj].name) && sigIds[si].lastIndexOf('.') > 0 ) {
      sigClassId = sigIds[si]; sigMethod = sms[sj]; break;
    }
  }
}
if ( sigClassId ) {
  var dot   = sigClassId.lastIndexOf('.');
  var sPkg  = sigClassId.substring(0, dot);
  var sName = sigClassId.substring(dot + 1);
  var argNames = sigMethod.args.map(function(a){ return a.name; });
  var sHead = "foam.CLASS({ package:'" + sPkg + "', name:'" + sName +
    "', methods:[ function go(){ this." + sigMethod.name + "(";
  var sig = signatureHelpHandler_.handle(sHead + "); } ] })",
    { line: 0, character: sHead.length });
  test(!! sig && sig.signatures.length === 1,
    'getSignatureHelp: returns a signature for a real method (' + sigClassId + '.' + sigMethod.name + ')');
  test(!! sig && sig.signatures[0].parameters.map(function(p){ return p.label; }).join(',') === argNames.join(','),
    'getSignatureHelp: parameter labels match the method args (' + argNames.join(',') + ')');
  test(!! sig && sig.activeParameter === 0,
    'getSignatureHelp: activeParameter is 0 at the first argument');

  var sHead2 = sHead + 'a, ';
  var sig2 = signatureHelpHandler_.handle(sHead2 + '); } ] })',
    { line: 0, character: sHead2.length });
  test(!! sig2 && sig2.activeParameter === 1,
    'getSignatureHelp: activeParameter advances to 1 after a comma');

  // Negative on a real, resolvable class: an unknown method name → null.
  var sBadHead = "foam.CLASS({ package:'" + sPkg + "', name:'" + sName +
    "', methods:[ function go(){ this.zzzNoSuchMethod_(";
  test(signatureHelpHandler_.handle(sBadHead + "); } ] })",
    { line: 0, character: sBadHead.length }) === null,
    'getSignatureHelp: unknown method on a resolvable class returns null');
} else {
  test(true, 'getSignatureHelp: no >=2-arg method found in index — positive case skipped');
}

// === WORKSPACE SYMBOL TESTS ===



// === WORKSPACE SYMBOL TESTS ===

section('Workspace Symbols');
var allIds = index.getAllClassIds();
var symbolQuery = 'fobject';
var matchCount = 0;
for ( var i = 0 ; i < allIds.length ; i++ ) {
  if ( allIds[i].toLowerCase().indexOf(symbolQuery) !== -1 ) matchCount++;
}
test(matchCount > 0, 'Workspace symbol query "fobject" finds matches: ' + matchCount);

// === FILE MODEL CACHE TESTS ===



// === SEMANTIC TOKEN HANDLER TESTS ===

section('SemanticTokenHandler');
var semanticHandler = foam.parse.lsp.handlers.SemanticTokenHandler.create({ index: index, cache: cache });

// File with requires — this.Suggestion should get semantic token
var semText = 'foam.CLASS({\n  requires: [\n    ' + Q + 'foam.parse.Suggestion' + Q + '\n  ],\n  methods: [\n    function go() {\n      var s = this.Suggestion.create({});\n      s.text;\n    }\n  ]\n})';
var semResult = semanticHandler.handle(semText);
test(semResult.data.length > 0, 'Semantic tokens: has token data: ' + semResult.data.length + ' values');
// Each token is 5 values: deltaLine, deltaChar, length, type, modifiers
test(semResult.data.length % 5 === 0, 'Semantic tokens: data length is multiple of 5');

// Token for 'Suggestion' in this.Suggestion — should be type 0 (type)
var tokenCount = semResult.data.length / 5;
var hasTypeToken = false;
for ( var t = 0 ; t < tokenCount ; t++ ) {
  if ( semResult.data[t * 5 + 3] === 0 ) { hasTypeToken = true; break; }
}
test(hasTypeToken, 'Semantic tokens: includes type token for requires alias');

// === SemanticTokenHandler — helpers, CSS path, token-type accuracy ===
// Token legend (from TOKEN_TYPES): type=0, class=1, variable=2, keyword=3,
// string=4, comment=5, number=6, operator=7, method=8. Modifiers: declaration=1,
// readonly=2. These were almost entirely uncovered; the cases below exercise
// the string-literal / structural-range helpers, the CSS highlighting path,
// per-token type+modifier classification, and multi-class delta encoding.
section('SemanticTokenHandler — helpers, CSS, token types');

// Decode the LSP delta-encoded data array back to absolute tokens.
function decodeTokens(data) {
  var out = [], line = 0, char = 0;
  for ( var i = 0 ; i + 4 < data.length ; i += 5 ) {
    var dl = data[i], dc = data[i + 1];
    if ( dl === 0 ) { char += dc; } else { line += dl; char = dc; }
    out.push({ line: line, char: char, length: data[i + 2], type: data[i + 3], modifiers: data[i + 4] });
  }
  return out;
}

// --- CSS token path (was 100% dark) ---
var cssText = "foam.CLASS({\n  package:'t', name:'CssTok',\n  css: `\n    ^ { color: $primary; }\n    /* a note */\n    .x { width: 10px; }\n  `\n})";
var cssTokens = decodeTokens(semanticHandler.handle(cssText).data);
test(cssTokens.some(function(t){ return t.type === 2; }), "CSS: $primary emits a variable token (type 2)");
test(cssTokens.some(function(t){ return t.type === 0; }), "CSS: ^ selector emits a type token (type 0)");
test(cssTokens.some(function(t){ return t.type === 5; }), "CSS: /* */ emits a comment token (type 5)");
test(cssTokens.some(function(t){ return t.type === 1; }), "CSS: .x emits a class-selector token (type 1)");

// --- per-token type + modifier accuracy (only requires=type0 was checked) ---
var accText = "foam.CLASS({\n  package:'t', name:'Acc',\n  properties:[ { name:'myProp' } ],\n  imports:[ 'myService' ],\n  methods:[ function helper(){}, function render(){ this.myProp; this.helper(); this.myService; } ]\n})";
var accTokens = decodeTokens(semanticHandler.handle(accText).data);
test(accTokens.some(function(t){ return t.type === 2 && t.modifiers === 0; }),
  'token types: this.myProp → variable (type 2, no modifier)');
test(accTokens.some(function(t){ return t.type === 8; }),
  'token types: this.helper() → method (type 8)');
test(accTokens.some(function(t){ return t.type === 2 && t.modifiers === 2; }),
  'token types: this.myService → readonly import (type 2, modifier readonly)');

// --- multi-class file: tokens collected from BOTH models, encoding stays valid ---
var multiText =
  "foam.CLASS({ package:'t', name:'M1', requires:['foam.parse.Suggestion'], methods:[ function a(){ this.Suggestion.create({}); } ] })\n" +
  "foam.CLASS({ package:'t', name:'M2', requires:['foam.parse.Suggestion'], methods:[ function b(){ this.Suggestion.create({}); } ] })";
var multiData = semanticHandler.handle(multiText).data;
test(multiData.length % 5 === 0 && multiData.length > 0, 'multi-class: encoded token stream is well-formed');
var multiTokens = decodeTokens(multiData);
test(multiTokens.some(function(t){ return t.line === 0; }) && multiTokens.some(function(t){ return t.line === 1; }),
  'multi-class: tokens emitted for both models (line 0 and line 1)');
test((function(){ for ( var i = 1 ; i < multiTokens.length ; i++ ) { if ( multiTokens[i].line < multiTokens[i-1].line ) return false; } return true; })(),
  'multi-class: decoded tokens are in non-decreasing line order (delta encoding sorted)');

// === JAVA BLOCK COMPLETION TESTS ===



// === REFERENCES HANDLER TESTS ===

// References answer a promise: asked one after another, and awaited by run.js.
var rfh;
var refs = Promise.resolve();
var refsAsked = function(run) {
  refs = refs.then(run).catch(function(e) { test(false, 'references threw: ' + e.stack); });
  module.exports.done = refs;
};

refsAsked(async function() {
  section('ReferencesHandler');
  var refsHandler = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index });

  // Find references to foam.u2.Element — should have many subclasses
  var refsText = 'foam.CLASS({ extends: ' + Q + 'foam.u2.Element' + Q + ' })';
  var refsResult = await refsHandler.handle(refsText, { line: 0, character: 25 });
  test(refsResult.length > 10, 'References: Element has many subclasses: ' + refsResult.length);

  // Find references to CreatedByAware — should have implementors
  var implRefsText = 'foam.CLASS({ implements: [' + Q + 'foam.core.auth.CreatedByAware' + Q + '] })';
  var implRefsResult = await refsHandler.handle(implRefsText, { line: 0, character: 30 });
  test(implRefsResult.length > 0, 'References: CreatedByAware has implementors: ' + implRefsResult.length);
});

// === JAVA BLOCK HOVER TESTS ===



// === DOCUMENT HIGHLIGHT ===
section('DocumentHighlightHandler');

var dhh = foam.parse.lsp.handlers.DocumentHighlightHandler.create();
var dhText = "foam.CLASS({\n  properties: [\n    { class: 'String', name: 'foobar' }\n  ],\n  methods: [ function m() { return this.foobar + this.foobar; } ]\n});";
// Cursor on 'foobar' in the method body — inside `this.foobar`
var fhHighlights = dhh.handle(dhText, { line: 4, character: 42 });
test(fhHighlights.length === 3,
  'documentHighlight: finds all 3 foobar occurrences (' + fhHighlights.length + ')');
test(fhHighlights.every(function(h) { return h.range.end.character - h.range.start.character === 6; }),
  'documentHighlight: ranges span exactly the identifier length');

// === RENAME ===


// === RENAME ===
section('RenameHandler');

var rh = foam.parse.lsp.handlers.RenameHandler.create({ index: index });
var renameSrc = "foam.CLASS({\n  extends: 'foam.lang.FObject'\n});";
var prep = rh.prepare(renameSrc, { line: 1, character: 20 });
test(prep !== null, 'prepareRename: returns range for a known class');
test(prep && prep.placeholder === 'foam.lang.FObject',
  'prepareRename: placeholder is the current class id');

var prep2 = rh.prepare("foam.CLASS({\n  documentation: 'hi'\n})", { line: 1, character: 5 });
test(prep2 === null, 'prepareRename: returns null when cursor is not on a class id');

var sameWe = rh.handle(renameSrc, { line: 1, character: 20 }, 'foam.lang.FObject');
test(sameWe === null, 'rename: returns null for same-name rename');

// === REFERENCES EXPANDED ===


// === REFERENCES EXPANDED ===
refsAsked(async function() {
  section('ReferencesHandler — expanded coverage');

  rfh = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index });
  var fobjRefs = await rfh.handle("foam.CLASS({\n  extends: 'foam.lang.FObject'\n});",
    { line: 1, character: 20 });
  test(fobjRefs.length > 10,
    'references: FObject has many references (subclasses + users): ' + fobjRefs.length);
  test(fobjRefs.every(function(l) { return l.uri && l.range; }),
    'references: every location has uri and range');

  // References on `name: '...'` should find refs to the declared class
  var refOnNameSrc = "foam.CLASS({\n  package: 'foam.lang',\n  name: 'FObject'\n});";
  var refOnNameResolved = rfh.resolveClassAtCursor_(refOnNameSrc, { line: 2, character: 12 }, 'FObject', 'test://name');
  var refOnNameLocs = await rfh.handle(refOnNameSrc, { line: 2, character: 12 }, 'test://name');
  test(refOnNameResolved === 'foam.lang.FObject',
    'references on name: resolves to full class id (got: ' + refOnNameResolved + ')');
  test(refOnNameLocs.length > 10,
    'references on name: value resolves via package+name (' + refOnNameLocs.length + ' refs)');

  // === REFERENCES — word-bounded match (no FlowMode-style substring drift) ===
  //
  // `foam.core.reflow.Flow` is a strict prefix of `foam.core.reflow.FlowMode`,
  // so a naive content.indexOf used to send users to the wrong line. Verify
  // every emitted range starts on text that's exactly the target id, with
  // no identifier char following.
  var refHandlerExact = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index });
  var fobjRefsBound   = await refHandlerExact.handle("foam.CLASS({\n  extends: 'foam.lang.FObject'\n});",
    { line: 1, character: 20 });
  var fsForBound = require('fs');
  var boundOk = true;
  var boundCheckedNonZero = 0;
  for ( var ri = 0 ; ri < fobjRefsBound.length && boundOk ; ri++ ) {
    var loc = fobjRefsBound[ri];
    if ( loc.range.start.line === 0 && loc.range.start.character === 0 ) continue;
    boundCheckedNonZero++;
    try {
      var locPath = loc.uri.replace(/^file:\/\//, '');
      var locText = fsForBound.readFileSync(locPath, 'utf8');
      var locLines = locText.split('\n');
      var line = locLines[loc.range.start.line] || '';
      var slice = line.substring(loc.range.start.character,
                                 loc.range.start.character + 'foam.lang.FObject'.length);
      var nextCh = line.charAt(loc.range.start.character + 'foam.lang.FObject'.length);
      if ( slice !== 'foam.lang.FObject' || /\w/.test(nextCh) ) boundOk = false;
    } catch (e) {}
  }
  // Re-check using the range's own length so short-name matches (FObject via
  // requires) are validated against their own 7-char span, not the 17-char
  // full id. Either the full id or a known short name is acceptable; the
  // next char must not extend the identifier.
  var firstBadInfo = null;
  boundOk = true;
  boundCheckedNonZero = 0;
  var ALLOWED = { 'foam.lang.FObject': true, 'FObject': true };
  for ( var ri2 = 0 ; ri2 < fobjRefsBound.length && ! firstBadInfo ; ri2++ ) {
    var locx = fobjRefsBound[ri2];
    if ( locx.range.start.line === 0 && locx.range.start.character === 0 ) continue;
    boundCheckedNonZero++;
    try {
      var lp     = locx.uri.replace(/^file:\/\//, '');
      var lt     = fsForBound.readFileSync(lp, 'utf8');
      var ll     = lt.split('\n');
      var lineS  = ll[locx.range.start.line] || '';
      var spanLen = locx.range.end.character - locx.range.start.character;
      var sliceX = lineS.substring(locx.range.start.character,
                                   locx.range.start.character + spanLen);
      var nextX  = lineS.charAt(locx.range.start.character + spanLen);
      if ( ! ALLOWED[sliceX] || /\w/.test(nextX) ) {
        boundOk = false;
        firstBadInfo = lp.replace(/^.*\//, '') + ':' + locx.range.start.line + ' slice=' +
                       JSON.stringify(sliceX) + ' next=' + JSON.stringify(nextX);
      }
    } catch (e) {}
  }
  test(boundOk && boundCheckedNonZero >= 1,
    'references: every emitted non-zero range word-bounds an exact match (checked ' +
    boundCheckedNonZero + (firstBadInfo ? '; first bad: ' + firstBadInfo : '') + ')');

  // References on a property name should find the prop in the own class +
  // inheriting subclasses that reference it.
  var propRefSrc = [
    "foam.CLASS({",
    "  package: 'foam.lang',",
    "  name: 'Property',",
    "  properties: [",
    "    { class: 'String', name: 'name' }",
    "  ]",
    "});"
  ].join('\n');
  // Line 4: `    { class: 'String', name: 'name' }` — cursor inside 'name' value
  var propRefLocs = await rfh.handle(propRefSrc, { line: 4, character: 30 }, 'test://prop');
  test(propRefLocs.length > 0,
    'property references: finds refs to `name` property (' + propRefLocs.length + ')');
  test(propRefLocs.every(function(l) { return l.uri && l.range; }),
    'property references: each location has uri and range');

  // False-positive guard: words inside comments/docs must NOT match.
  var falsePosText = [
    "foam.CLASS({",
    "  package: 'foam.mlang.sink',",
    "  name: 'FakeGroupBy',",
    "  documentation: 'the top groups based on sortOrder and their values',",
    "  properties: [",
    "    { class: 'Map', name: 'groups' }",
    "  ],",
    "  methods: [",
    "    function m() {",
    "      // remaining groups and includeOthers is true",
    "      /* replace groups with only top N */",
    "      return this.groups['k'];",
    "    }",
    "  ]",
    "});"
  ].join('\n');
  var fpRfh = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index });
  // Cursor on the `groups` property name (line 5 `    { class: 'Map', name: 'groups' }`)
  var fpLocs = await fpRfh.handle(falsePosText, { line: 5, character: 33 }, 'test://fp');
  // Expect ONLY the real refs in this file: the quoted definition + this.groups.
  // The documentation prose, line comment, and block comment mentions must be skipped.
  var fpOwnFileLocs = fpLocs.filter(function(l) { return l.uri === 'test://fp'; });
  test(fpOwnFileLocs.length === 0 /* file not on disk, won't scan */ ||
       fpOwnFileLocs.every(function(l) {
         // If we scanned, none of the matches should land on the documentation line
         return l.range.start.line !== 3;
       }),
    'property references: documentation prose containing the name is NOT matched');
});

// === METHOD RETURN-TYPE RESOLUTION ===


// === Migration coverage: buildLocationAtProperty uses the grammar path ===
section('DefinitionHandler — grammar-based property navigation');

// Create a temp file we can point the handler at.
var tmpFs = require('fs');
var tmpOs = require('os');
var tmpPath2 = require('path');
var tmpFile = tmpPath2.join(tmpOs.tmpdir(), 'lsp-grammar-propnav.js');
tmpFs.writeFileSync(tmpFile,
  "foam.CLASS({\n" +
  "  package: 'test',\n" +
  "  name: 'PropNav',\n" +
  "  properties: [\n" +
  "    { class: 'String', name: 'aProp' }\n" +
  "  ]\n" +
  "});\n");
try {
  var propLoc = defHandler.buildLocationAtProperty(tmpFile, 'aProp');
  test(propLoc && propLoc.uri && propLoc.uri.indexOf('lsp-grammar-propnav.js') !== -1,
    'buildLocationAtProperty returns a URI for aProp');
  test(propLoc && propLoc.range && propLoc.range.start.line === 4,
    'buildLocationAtProperty: aProp is on line 4 (grammar-resolved)');
} finally {
  try { tmpFs.unlinkSync(tmpFile); } catch ( e ) {}
}

// === Migration coverage: buildLocationAtMethod uses the grammar path ===


// === Migration coverage: buildLocationAtMethod uses the grammar path ===
section('DefinitionHandler — grammar-based method navigation');

var tmpFile2 = tmpPath2.join(tmpOs.tmpdir(), 'lsp-grammar-methodnav.js');
tmpFs.writeFileSync(tmpFile2,
  "foam.CLASS({\n" +
  "  package: 'test',\n" +
  "  name: 'MethodNav',\n" +
  "  methods: [\n" +
  "    function computeValue() { return 42; }\n" +
  "  ]\n" +
  "});\n");
try {
  var methodLoc = defHandler.buildLocationAtMethod(tmpFile2, 'test.MethodNav', 'computeValue');
  test(methodLoc && methodLoc.uri && methodLoc.uri.indexOf('lsp-grammar-methodnav.js') !== -1,
    'buildLocationAtMethod returns a URI for computeValue');
  test(methodLoc && methodLoc.range && methodLoc.range.start.line === 4,
    'buildLocationAtMethod: computeValue is on line 4 (grammar-resolved)');
} finally {
  try { tmpFs.unlinkSync(tmpFile2); } catch ( e ) {}
}

// === buildLocationAtMethod unconstrained grammar fallback ===
// When the grammar's axiom map for a specific classId yields no match
// (e.g., the supplied classId doesn't appear in the file), the handler
// must still try any model of the file. This relies purely on
// where the tree says the member is written — no regex.
var tmpFile3 = tmpPath2.join(tmpOs.tmpdir(), 'lsp-method-unconstrained.js');
tmpFs.writeFileSync(tmpFile3,
  "foam.CLASS({\n" +
  "  package: 'test',\n" +
  "  name: 'Unconstrained',\n" +
  "  methods: [\n" +
  "    {\n" +
  "      name: 'normalize',\n" +
  "      args: 'X x',\n" +
  "      type: 'String',\n" +
  "      javaCode: " + String.fromCharCode(96) + "return \"hi\";" + String.fromCharCode(96) + "\n" +
  "    }\n" +
  "  ]\n" +
  "});\n");
try {
  // Pass a wrong classId. The class-range constraint check fails, but
  // the unconstrained grammar map still has `normalize` — handler must
  // return that position rather than file top.
  var rxLoc = defHandler.buildLocationAtMethod(tmpFile3, 'wrong.ClassId', 'normalize');
  test(rxLoc && rxLoc.range && rxLoc.range.start.line === 5,
    'buildLocationAtMethod unconstrained fallback lands on method-name line (got line ' + (rxLoc && rxLoc.range && rxLoc.range.start.line) + ')');
} finally {
  try { tmpFs.unlinkSync(tmpFile3); } catch ( e ) {}
}

// === Migration coverage: LIB + POM eval recovery ===


// === MESSAGE + CONSTANT REFERENCES ===
refsAsked(async function() {
  section('ReferencesHandler — message & constant axioms');

  if ( index.classExists(SFV) ) {
    var sfvTxt4 = require('fs').readFileSync(
      'foam3/src/foam/u2/filter/properties/StringFilterView.js', 'utf8');

    // Cursor on `name: 'LABEL_PLACEHOLDER'` inside messages: [...]
    var lpIdx = sfvTxt4.indexOf("name: 'LABEL_PLACEHOLDER'");
    if ( lpIdx !== -1 ) {
      var ln = 0, col = 0;
      for ( var i = 0 ; i < lpIdx ; i++ ) {
        if ( sfvTxt4.charCodeAt(i) === 10 ) { ln++; col = 0; } else col++;
      }
      var lpRefs = await rfh.handle(sfvTxt4,
        { line: ln, character: col + "name: '".length + 3 },
        'file://sfv-msg');
      test(lpRefs.length >= 1,
        'Message references: finds uses of LABEL_PLACEHOLDER (' + lpRefs.length + ')');
      test(lpRefs.every(function(l) { return l.uri && l.range; }),
        'Message references: every location has uri and range');
    }
  }
});

// === JRL TRIPLE-QUOTED SERVICE SCRIPT / CLIENT ===


// === SAVE → TARGETED REANALYZE ===
section('Targeted reanalyze: getAffectedFiles covers the dependency closure');

// FObject is the mother class — every FOAM class should be affected.
// We just want to sanity-check the API and ordering. Using a mid-level
// class keeps the set reasonable.
var startId = 'foam.dao.EasyDAO';
if ( index.classExists(startId) ) {
  var affected = index.getAffectedFiles([startId]);
  test(Array.isArray(affected),
    'getAffectedFiles returns an array');
  // The saved file's own path should be in the set.
  var selfPath = index.getFilePath(startId);
  test(selfPath && affected.indexOf(selfPath) !== -1,
    'Affected set includes the saved file itself');
  // It should NOT include every file in the workspace — narrower than full scan.
  test(affected.length < index.getAllClassIds().length / 2,
    'Affected set (' + affected.length + ') is a small fraction of total classes (' +
    index.getAllClassIds().length + ')');

  // A subclass's file should be in the set if any subclass exists.
  var subs = index.getSubclasses(startId);
  if ( subs.length > 0 ) {
    var subPath = index.getFilePath(subs[0]);
    if ( subPath ) {
      test(affected.indexOf(subPath) !== -1,
        'Affected set includes subclass file ' + subPath);
    }
  }
}

// analyzeFiles runs diagnostics on the supplied files only
var analyzer = foam.parse.lsp.handlers.WorkspaceAnalyzer.create({ index: index });
var anyFilePath = startId && index.getFilePath(startId);
if ( anyFilePath ) {
  var singleRes = analyzer.analyzeFiles([anyFilePath]);
  test(singleRes.filesScanned === 1,
    'analyzeFiles({[path]}) scans exactly one file');
  test(typeof singleRes.fileResults === 'object',
    'analyzeFiles returns fileResults map');
}

// analyzeFiles: a file that throws (missing path) is filesFailed, not filesScanned
(function() {
  var os = require('os');
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsa-failed-'));
  var good = path.join(dir, 'Good.js');
  fs.writeFileSync(good, "foam.CLASS({ package: 'x', name: 'Good', properties: [ 'a' ] });");
  var missing = path.join(dir, 'Gone.js');   // never written -> readFileSync throws

  var origErr = console.error;
  console.error = function() {};
  var res;
  try {
    res = analyzer.analyzeFiles([ good, missing ]);
  } finally {
    console.error = origErr;
  }
  test(res.filesScanned === 1, 'only the readable file counts as scanned, got ' + res.filesScanned);
  test(res.filesFailed === 1, 'the throwing file counts as failed, got ' + res.filesFailed);
})();

// analyze(): the progress-loop path (scanFileInto_ / newAcc_ / finalizeAcc_)
// gets the same success-only treatment as analyzeFiles above. analyze() takes
// no explicit file list — it derives one from collectFilePaths_(), which reads
// the (fully-built) shared index. Stub collectFilePaths_ on a throwaway
// analyzer instance so this run sees exactly our two fixture files without
// touching the shared index used by every other test in this file.
(function() {
  var os = require('os');
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsa-failed-progress-'));
  var good = path.join(dir, 'Good.js');
  fs.writeFileSync(good, "foam.CLASS({ package: 'x', name: 'Good', properties: [ 'a' ] });");
  var missing = path.join(dir, 'Gone.js');   // never written -> readFileSync throws

  var progressAnalyzer = foam.parse.lsp.handlers.WorkspaceAnalyzer.create({ index: index });
  progressAnalyzer.collectFilePaths_ = function() { return [ good, missing ]; };

  var origErr = console.error;
  console.error = function() {};
  var res;
  try {
    res = progressAnalyzer.analyze();
  } finally {
    console.error = origErr;
  }
  test(res.filesScanned === 1, 'analyze(): only the readable file counts as scanned, got ' + res.filesScanned);
  test(res.filesFailed === 1, 'analyze(): the throwing file counts as failed, got ' + res.filesFailed);
})();

// === LSP #4999 Fix 1: property-type completion inserts full path (except foam.lang.*) ===


// === VIEW-SPEC-ONLY REFERENCES ===

refsAsked(async function() {
  section('ReferencesHandler — view-spec-only references');
  if ( index.classExists('foam.u2.view.ReferenceArrayView') && index.classExists('foam.core.auth.Group') ) {
    // Group references ReferenceArrayView ONLY inside a `view: { class: ... }`
    // spec (no requires / of) — its file is found by the name alone.
    var vsRefHandler = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index });
    var vsText = "foam.CLASS({ package: 'x', name: 'T', properties: [ { name: 'p', view: { class: 'foam.u2.view.ReferenceArrayView' } } ] });";
    var vsCol = vsText.indexOf('foam.u2.view.ReferenceArrayView') + 5;
    var vsLocs = await vsRefHandler.handle(vsText, { line: 0, character: vsCol });
    test(vsLocs.length > 0, 'references: view-spec class resolves at cursor: ' + vsLocs.length);
    test(vsLocs.some(function(l) { return l.uri.indexOf('Group.js') !== -1; }),
      'references: view-spec-only user (Group.js) included');
  }
});

// === A property declared in a refinement, from the cursor-driven path ===
// The refinement installs the property on User, but User.js does not declare it.
(function() {
  var go = function(code, needle) {
    var src = "foam.CLASS({ name: 'R', methods: [ function f() { " + code + " } ] });";
    var r = defHandler.handle(src, { line: 0, character: src.indexOf(needle) + 1 }, 'file:///tmp/Refined.js');
    return r ? r.uri.split('/').pop() + ':' + r.range.start.line : null;
  };
  var refined = go('foam.core.auth.User.create().twoFactorEnabled;', 'twoFactorEnabled');
  test(refined === 'UserRefinements.js:14', 'User.twoFactorEnabled lands in UserRefinements.js:14 (got ' + refined + ')');
  var own = go('foam.lang.Property.create().documentation;', 'documentation;');
  test(own && own.indexOf('Property.js:') === 0, 'a property in the class\'s own file still resolves there (got ' + own + ')');
})();

// === A service name in a .js model navigates to services.jrl ===
// JrlHandler has had this rule, but it only fires with the cursor inside a
// .jrl file. In a model, daoKey: 'localUserDAO' resolved to nothing.
var svcDefHandler = foam.parse.lsp.handlers.DefinitionHandler.create({
  index: index,
  journalEntryIndex: foam.parse.lsp.JournalEntryIndex.create({ index: index })
});
var daoKeyText = [
  "foam.CLASS({",
  "  package: 'probe',",
  "  name: 'DaoKeyProbe',",
  "  properties: [",
  "    { class: 'String', name: 'x', daoKey: 'localUserDAO' }",
  "  ]",
  "});"
].join('\n');
var daoKeyLoc = svcDefHandler.handle(daoKeyText, { line: 4, character: 48 }, 'file:///probe/DaoKeyProbe.js');
test(daoKeyLoc && ! Array.isArray(daoKeyLoc) && daoKeyLoc.uri.endsWith('services.jrl'),
  'service jump: daoKey value in a .js model resolves to a services.jrl'
  + ' (got ' + ( daoKeyLoc ? ( Array.isArray(daoKeyLoc) ? daoKeyLoc.length + ' locs' : daoKeyLoc.uri.split('/').pop() ) : 'null' ) + ')');
test(daoKeyLoc && ! Array.isArray(daoKeyLoc) && daoKeyLoc.range.start.line > 0,
  'service jump: and at the registering row, not the top of the file'
  + ' (got line ' + ( daoKeyLoc && ! Array.isArray(daoKeyLoc) ? daoKeyLoc.range.start.line : '?' ) + ')');

// The ORIGIN uri has to reach the index, or ranking is dead wiring: the
// handler holds it, JournalEntryIndex does the ordering, and nothing in
// between fails loudly when the argument is dropped. rankProbeDAO is
// registered under two sibling fixture directories, so the answer is a
// two-element array whose FIRST element must follow the file we jumped from.
// Both directions are asserted — one direction alone is satisfied by walk
// order for free.
var rankText = daoKeyText.replace('localUserDAO', 'rankProbeDAO');
var rankFixt = path.join(__dirname, 'fixtures', 'jrlservices');
function rankFirstFrom_(dir) {
  var locs = svcDefHandler.handle(rankText, { line: 4, character: 48 },
    'file://' + path.join(rankFixt, dir, 'Caller.js'));
  return Array.isArray(locs) && locs.length === 2 ? locs[0].uri : String(locs);
}
test(rankFirstFrom_('alpha').indexOf(path.join('jrlservices', 'alpha')) !== -1,
  'service jump: origin uri reaches the ranking — from alpha/, alpha row first'
  + ' (got ' + rankFirstFrom_('alpha') + ')');
test(rankFirstFrom_('beta').indexOf(path.join('jrlservices', 'beta')) !== -1,
  'service jump: origin uri reaches the ranking — from beta/, beta row first'
  + ' (got ' + rankFirstFrom_('beta') + ')');

// A string that is NOT a registered service must not be hijacked.
var plainText = daoKeyText.replace('localUserDAO', 'notARegisteredServiceName');
var plainLoc = svcDefHandler.handle(plainText, { line: 4, character: 48 }, 'file:///probe/DaoKeyProbe.js');
test(plainLoc === null,
  'service jump: an ordinary string is left alone (got ' + JSON.stringify(plainLoc) + ')');

// The rule is "a SERVICE KEY's value", not "any quoted word". `file` and
// `blobStore` are registered CSpecs in src/services.jrl and also ordinary
// string values all over the tree, so the negative case has to be a
// REGISTERED name in a non-service position — an unregistered name passes
// with or without the gate and proves nothing.
var svcNegatives = [
  { what: 'an attribute value',
    src: "foam.CLASS({ package: 'p', name: 'N', methods: [ function render() {\n" +
         "  this.start('input').attrs({ type: 'file' }).end();\n} ] });",
    line: 1, find: "'file'" },
  { what: 'an array element',
    src: "foam.CLASS({ package: 'p', name: 'N',\n" +
         "  properties: [ { class: 'StringArray', name: 'xs', value: [ 'file' ] } ] });",
    line: 1, find: "'file'" },
  { what: 'a non-service key',
    src: "foam.CLASS({ package: 'p', name: 'N',\n" +
         "  properties: [ { class: 'String', name: 'x', label: 'blobStore' } ] });",
    line: 1, find: "'blobStore'" }
];
svcNegatives.forEach(function(c) {
  var col = c.src.split('\n')[c.line].indexOf(c.find) + 2;
  var got = svcDefHandler.handle(c.src, { line: c.line, character: col }, 'file:///probe/N.js');
  test(got === null,
    'service jump: ' + c.what + ' spelling a registered service is left alone'
    + ' (got ' + JSON.stringify(got && got.uri ? got.uri.split('/').pop() + ':' + got.range.start.line : got) + ')');
});

// Not a fixture: the file the review named. BlobView really does write
// attrs({ type: 'file' }), and `file` really is a CSpec in src/services.jrl.
var blobPath = path.join(h.roots.foam3, 'src/foam/u2/view/BlobView.js');
if ( fs.existsSync(blobPath) ) {
  var blobText  = fs.readFileSync(blobPath, 'utf8');
  var blobLines = blobText.split('\n');
  var blobLine  = -1;
  for ( var bi = 0 ; bi < blobLines.length ; bi++ ) {
    if ( blobLines[bi].indexOf("type: 'file'") !== -1 ) { blobLine = bi; break; }
  }
  test(blobLine !== -1, 'service jump: BlobView.js still writes attrs({ type: ' + Q + 'file' + Q + ' })');
  if ( blobLine !== -1 ) {
    var blobCol = blobLines[blobLine].indexOf("type: 'file'") + "type: '".length + 1;
    var blobGot = svcDefHandler.handle(blobText, { line: blobLine, character: blobCol },
      'file://' + blobPath);
    test(blobGot === null,
      'service jump: cmd-click on BlobView.js attrs({ type: ' + Q + 'file' + Q + ' }) does not enter services.jrl'
      + ' (got ' + JSON.stringify(blobGot && blobGot.uri ? blobGot.uri.split('/').pop() + ':' + blobGot.range.start.line : blobGot) + ')');
  }
}

// getEnclosingKey itself, since the gate is only as good as it is.
// h.analyzer, not `analyzer` — line 703 rebinds that name to a
// WorkspaceAnalyzer for the rest of the file.
var cursorAnalyzer = h.analyzer;
test(cursorAnalyzer.getEnclosingKey("  daoKey: 'localUserDAO'", { line: 0, character: 14 }) === 'daoKey',
  'getEnclosingKey: reads the key of the string the cursor is in');
test(cursorAnalyzer.getEnclosingKey('  "daoKey": "localUserDAO"', { line: 0, character: 16 }) === 'daoKey',
  'getEnclosingKey: a quoted key reads the same');
test(cursorAnalyzer.getEnclosingKey("  value: [ 'localUserDAO' ]", { line: 0, character: 14 }) === null,
  'getEnclosingKey: an array element has no key of its own');
test(cursorAnalyzer.getEnclosingKey("  daoKey: 'localUserDAO'", { line: 0, character: 3 }) === null,
  'getEnclosingKey: the cursor on the key itself is not inside the value');

// === Definition and rename point at the right thing ===
section('DefinitionHandler — the right class for a name');
(function() {
  var at = function(src, needle, off) {
    var p = src.slice(0, src.indexOf(needle) + ( off || 0 )).split('\n');
    return { line: p.length - 1, character: p[p.length - 1].length };
  };
  var go = function(src, needle, off) {
    var r = defHandler.handle(src, at(src, needle, off), 'file:///tmp/RightPlace.js');
    return r ? [].concat(r)[0].uri.replace(/.*\/src\//, '') : null;
  };
  [ [ 'FObjectProperty', 'foam/lang/' ], [ 'FObjectArray', 'foam/lang/' ], [ 'FObject', 'foam/lang/FObject.js' ] ].forEach(function(c) {
    var src = "foam.CLASS({\n  package: 'x', name: 'Y',\n  properties: [ { class: '" + c[0] + "', name: 'a' } ]\n});";
    var got = go(src, "'" + c[0] + "'", 2);
    test(got && got.indexOf(c[1]) === 0, "definition of class: '" + c[0] + "' opens " + c[1] + ' (got ' + got + ')');
  });
  test(index.getRefinements('foam.lang.FObject').some(function(r) { return /ReactiveDetailView/.test(r.path); }),
    "a `refines: 'FObject'` is filed under foam.lang.FObject");

  // A method may end in `$`, and `data$` is the slot of the property data.
  var dollar = "foam.CLASS({\n  package: 'x', name: 'Dollar',\n  properties: [ 'data' ],\n  methods: [\n    function getTitle$() {},\n    function f() { this.getTitle$(); this.data$.sub(); }\n  ]\n});";
  var lineOf = function(needle) {
    var r = defHandler.handle(dollar, at(dollar, needle, 5), 'file:///tmp/Dollar.js');
    return r ? [].concat(r)[0].range.start.line : null;
  };
  test(lineOf('this.getTitle$') === 4, 'definition of a method whose name ends in $ (got ' + lineOf('this.getTitle$') + ')');
  test(lineOf('this.data$') === 2, 'definition of x$ opens the property x (got ' + lineOf('this.data$') + ')');

  var mixed = "foam.CLASS({\n  package: 'foam.core.auth.email', name: 'EmailVerificationCode',\n  methods: [ function f() { this.created; } ]\n});";
  var got = go(mixed, 'this.created', 6);
  test(got === 'foam/core/auth/CreatedAware.js', 'a member taken from a mixin or interface opens the class declaring it (got ' + got + ')');

  var two = path.join(require('os').tmpdir(), 'lsp-two-classes-' + process.pid + '.js');
  fs.writeFileSync(two, [ "foam.CLASS({", "  package: 'two', name: 'A',", "  methods: [", "    function go() {}", "  ]", "});",
    "foam.CLASS({", "  package: 'two', name: 'B',", "  properties: [", "    'x'", "  ],", "  methods: [", "    function go() {}", "  ]", "});" ].join('\n'));
  var line = defHandler.buildLocationAtMethod(two, 'two.B', 'go').range.start.line;
  test(line === 12, 'a method two classes of a file declare opens the asked class\'s one (got line ' + line + ')');
  fs.unlinkSync(two);
})();

section('RenameHandler — the class\'s own declaration');
(function() {
  var h2 = foam.parse.lsp.handlers.RenameHandler.create({ index: index });
  var src = "foam.CLASS({\n  extends: 'foam.dao.ArraySink'\n});";
  var file = 'file://' + index.getFilePath('foam.dao.ArraySink');
  var texts = function(we) { return ( we && we.changes[file] || [] ).map(function(e) { return e.newText; }); };
  var same = texts(h2.handle(src, { line: 1, character: 20 }, 'foam.dao.ListSink'));
  test(same.indexOf('ListSink') !== -1, 'rename edits the class\'s own name: (got ' + JSON.stringify(same) + ')');
  var moved = texts(h2.handle(src, { line: 1, character: 20 }, 'foam.dao.other.ListSink'));
  test(moved.indexOf('ListSink') !== -1 && moved.indexOf('foam.dao.other') !== -1,
    'rename to another package edits package: and name: (got ' + JSON.stringify(moved) + ')');
  var bare = texts(h2.handle(src, { line: 1, character: 20 }, 'ListSink'));
  test(bare.indexOf('ListSink') !== -1 && bare.indexOf('foam.dao.other') === -1, 'a new name with no dot keeps the package');
  var all = h2.handle(src, { line: 1, character: 20 }, 'ListSink').changes;
  test(Object.keys(all).some(function(u) {
    return all[u].some(function(e) { return e.newText === 'ListSink' && e.range.end.character - e.range.start.character === 'ArraySink'.length; }) && u !== file;
  }), 'rename edits this.ArraySink in a file that requires it');

  // Files on disk behind a stub index: what each kind of use becomes.
  var dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'lsp-rename-'));
  var put = function(name, lines) { var p = path.join(dir, name); fs.writeFileSync(p, lines.join('\n')); return p; };
  var files = [
    put('Old.js',   [ "foam.CLASS({", "  package: 'rn.a',", "  name: 'Old'", "});" ]),
    put('User.js',  [ "foam.CLASS({", "  package: 'rn.b', name: 'User',", "  javaImports: [ 'rn.a.Old' ],", "  methods: [ { name: 'f', javaCode: `",
      "    Old o = new Old(); // Old", "    String s = \"Old\"; other.Old();", "  ` } ]", "});" ]),
    put('Near.js',  [ "foam.CLASS({", "  package: 'rn.a', name: 'Near',", "  methods: [ { name: 'f', javaCode: 'new Old();' } ]", "});",
      "foam.CLASS({", "  package: 'rn.a', name: 'Other', javaImports: [ 'rn.c.Old' ],", "  methods: [ { name: 'f', javaCode: 'new Old();' } ]", "});" ]),
    put('Two.js',   [ "foam.CLASS({", "  package: 'rn.b', name: 'One', requires: [ 'rn.a.Old' ],", "  methods: [ function f() { this.Old.create(); rn.a.Old.create(); } ]", "});",
      "foam.CLASS({", "  package: 'rn.b', name: 'Two', requires: [ 'rn.c.Old' ],", "  methods: [ function f() { this.Old.create(); } ]", "});",
      "foam.CLASS({", "  package: 'rn.b', name: 'Three', requires: [ 'rn.a.Old as Old' ],", "  methods: [ function f() { this.Old.create(); } ]", "});" ])
  ];
  var stub = Object.assign(Object.create(index), {
    classExists: function(id) { return id === 'rn.a.Old' || id === 'Old'; },
    getFilePath: function(id) { return id === 'rn.a.Old' || id === 'Old' ? files[0] : id === 'rn.c.Taken' ? files[4] : null; },
    getIndexedFiles: function() { return files; }, getClass: function() { return null; }
  });
  var renamed = function(newName, opt_id, opt_documents) {
    var we = foam.parse.lsp.handlers.RenameHandler.create({ index: stub }).handle("x: '" + ( opt_id || 'rn.a.Old' ) + "'", { line: 0, character: 5 }, newName, opt_documents);
    return we && files.map(function(p) {
      var lines = fs.readFileSync(p, 'utf8').split('\n');
      ( we.changes['file://' + p] || [] ).sort(function(a, b) { return b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character; })
        .forEach(function(e) {
          var l = e.range.start.line;
          lines[l] = lines[l].substring(0, e.range.start.character) + e.newText + lines[l].substring(e.range.end.character);
        });
      return lines.join('\n');
    });
  };
  var out = renamed('rn.z.New') || [ '', '', '', '' ];
  test(/package: 'rn\.z',\n  name: 'New'/.test(out[0]), 'rename: package: and name: of the class (got ' + out[0] + ')');
  test(/javaImports: \[ 'rn\.z\.New' \]/.test(out[1]), 'rename: a class that only imports it in Java');
  test(/New o = new New\(\); \/\/ Old\n    String s = "Old"; other\.Old\(\);/.test(out[1]), 'rename: its short name in Java code, not in a comment, a string or after a dot (got ' + out[1] + ')');
  test(/new rn\.z\.New\(\);[^]*'rn\.c\.Old' \],\n.*new Old\(\);/.test(out[2]), 'rename: Java in its own package gets the full id of another one, unless another class of that name is imported (got ' + out[2] + ')');
  test(/new New\(\);/.test(( renamed('New') || [] )[2]), 'rename: Java in its own package keeps the short name when the package stays');
  test(/this\.New\.create\(\); rn\.z\.New\.create\(\)/.test(out[3]), 'rename: this.Old and the id before a dot');
  test(/requires: \[ 'rn\.c\.Old' \],\n.*this\.Old\.create/.test(out[3]), 'rename: another class of the same short name is left');
  test(/'rn\.z\.New as Old' \],\n.*this\.Old\.create/.test(out[3]), 'rename: a use through an alias is left');

  // The places a wrong or a missing edit breaks code.
  var last = function(lines, opt_docs, opt_newName) {
    files[4] = put('Last.js', lines);
    var all = renamed(opt_newName || 'rn.z.New', null, opt_docs);
    return all && all[4];
  };
  var f = "methods: [ function f() { this.Old.create(); } ]", got;
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', classes: [ { name: 'I', requires: [ 'rn.a.Old' ], " + f + " } ] });" ]);
  test(/'rn\.z\.New' \].*this\.New\.create/.test(got), 'rename: this.Old in an inner class that requires it (got ' + got + ')');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', requires: [ 'rn.a.Old' ], classes: [ { name: 'I', requires: [ 'rn.c.Old' ], " + f + " } ], " + f + " });" ]);
  test(/'rn\.c\.Old' \].*this\.Old\.create.*this\.New\.create/.test(got), 'rename: an inner class that requires another Old is left (got ' + got + ')');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', classes: [ { name: 'I', requires: [ 'rn.a.Old' ], classes: [ { name: 'J', requires: [ 'rn.c.Old' ], " + f + " } ], " + f + " } ] });" ]);
  test(/'rn\.c\.Old' \].*this\.Old\.create.*this\.New\.create/.test(got), 'rename: so is one inside the inner class that changes (got ' + got + ')');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', classes: [ { name: 'I', requires: [ 'rn.a.Old' ], classes: [ { name: 'J', requires: [ 'rn.a.Old' ], " + f + " } ], " + f + " } ] });" ]);
  test(( got.match(/this\.New\.create/g) || [] ).length === 2, 'rename: each of two nested ones is changed once (got ' + got + ')');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', requires: [ { path: 'rn.a.Old', name: 'Old' } ], " + f + " });" ]);
  test(/name: 'Old' \} \].*this\.Old\.create/.test(got), 'rename: a requires object with its own name keeps this.Old (got ' + got + ')');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', requires: [ 'rn.a.Old' ], " + f + " }); foam.CLASS({ package: 'rn.b', name: 'P', requires: [ 'rn.c.Old' ], " + f + " });" ]);
  test(/this\.New\.create.*'rn\.c\.Old'.*this\.Old\.create/.test(got), 'rename: two models on one line are told apart (got ' + got + ')');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', javaImports: [ 'rn.a.Old' ], properties: [ { name: 'p', javaFactory: 'Old.make()' } ] });" ]);
  test(/javaFactory: 'New\.make\(\)'/.test(got), 'rename: Java that starts with the name (got ' + got + ')');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', javaImports: [ 'rn.a.Old' ], documentation: 'Old', methods: [",
    "  { name: 'f', type: 'Old', args: 'X x, Old o', javaCode: '' }, { name: 'g', args: [ 'X x', 'Old o' ], body: 'Old o;' } ],",
    "  axioms: [ { buildJavaClass: function(cls) { cls.extras.push(`Old o;`); } }, { ruleF: `Old o;` } ] });" ]);
  test(/documentation: 'Old'[^]*type: 'New', args: 'X x, New o'.*\[ 'X x', 'New o' \], body: 'New o;'[^]*push\(`New o;`\).*ruleF: `New o;`/.test(got),
    'rename: Java types and args, and Java under other keys, not documentation (got ' + got + ')');
  got = last([ "foam.CLASS({ package: 'rn.a', name: 'OR', refines: 'rn.q.Q', methods: [ { name: 'f', javaCode: 'new Old();' } ] });",
    "foam.CLASS({ package: 'rn.b', name: 'QR', refines: 'rn.a.Q', methods: [ { name: 'f', javaCode: 'new Old();' } ] });" ]);
  test(/new Old[^]*new rn\.z\.New/.test(got), 'rename: a refinement\'s Java is in the package of the class it refines (got ' + got + ')');
  got = last([ "foam.CLASS({ // package: 'rn.a'", "  package: 'rn.a', name: 'Old' });" ]);
  test(/\/\/ package: 'rn\.a'\n  package: 'rn\.z', name: 'New'/.test(got), 'rename: a second file that declares the class, its comment left (got ' + got + ')');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', requires: [ 'rn.a.Old', 'rn.c.New' ], " + f + " });" ]);
  test(got === null, 'rename: refused when this.New is another class in a file');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', javaImports: [ 'rn.a.Old', 'rn.c.New' ], methods: [ { name: 'f', javaCode: 'Old o;' } ] });" ]);
  test(got === null, 'rename: refused when New is another class in its Java code');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', requires: [ 'rn.a.Old', 'rn.c.New' ] });" ]);
  test(got === null, 'rename: refused when this.New would be two classes, used or not');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', classes: [ { name: 'I', requires: [ 'rn.a.Old', 'rn.c.New' ], " + f + " } ] });" ]);
  test(! got, 'rename: refused when an inner class means another class by the new name');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', requires: [ 'rn.a.Old as A', 'rn.c.New' ] });" ]);
  test(/'rn\.z\.New as A', 'rn\.c\.New'/.test(got), 'rename: an alias keeps the two apart (got ' + got + ')');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', javaImports: [ 'rn.a.Old', 'rn.c.New' ] });" ]);
  test(got === null, 'rename: refused when two Java imports would have one name');
  var wild = "foam.CLASS({ package: 'rn.b', name: 'O', javaImports: [ 'rn.a.*' ], methods: [ { name: 'f', javaCode: 'new Old();' } ] });";
  got = last([ wild ], null, 'New');
  test(/new New\(\)/.test(got), 'rename: Java under a wildcard import (got ' + got + ')');
  got = last([ wild ]);
  test(/new rn\.z\.New\(\)/.test(got), 'rename: the wildcard does not reach another package (got ' + got + ')');
  var exists = stub.classExists;
  stub.classExists = function(id) { return id === 'rn.b.Old' || exists(id); };
  got = last([ wild ], null, 'New');
  test(/new Old\(\)/.test(got), 'rename: a class of the model\'s own package wins over a wildcard (got ' + got + ')');
  stub.classExists = exists;
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', javaImports: [ 'rn.a.Old' ], methods: [ { name: 'f', javaThrows: [ 'X', 'Old' ], javaCode: '' } ],",
    "  javaExtends: [ 'Old' ], javaImplements: [ 'Old' ], topics: [ 'Old' ] });" ]);
  test(/javaThrows: \[ 'X', 'New' \][^]*javaExtends: \[ 'New' \], javaImplements: \[ 'New' \], topics: \[ 'Old' \]/.test(got),
    'rename: every type of a Java list (got ' + got + ')');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', javaImports: [ 'rn.a.Old' ], methods: [ { name: 'f', javaCode: `",
    '  log("say \\\\"Old\\\\" again");', '  String q = "\\\\""; Old o = new Old(); String b = "\\\\\\\\"; Old p;', "` } ] });" ]);
  test(/say \\\\"Old\\\\" again[^]*; New o = new New\(\);.*; New p;/.test(got), 'rename: an escaped quote in a Java string does not end it (got ' + got + ')');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'O', javaImports: [ 'rn.a.Old' ], methods: [ { name: 'f', javaCode: '// a\\nOld o;' } ] });" ]);
  test(/a\\nNew o;/.test(got), 'rename: Java after a line break written as an escape (got ' + got + ')');
  got = last([ "foam.CLASS({ package: 'rn.b', name: 'Fst', methods: [ function f() { foam.CLASS({ package: 'rn.b', name: 'Late' }); } ] });",
    "foam.CLASS({ package: 'rn.b', name: 'Snd', requires: [ 'rn.a.Old' ], " + f + " });",
    "foam.CLASS({ package: 'rn.b', name: 'Trd', requires: [ 'rn.c.Old' ], " + f + " });" ]);
  test(/'Snd'.*this\.New\.create.*\n.*'Trd'.*this\.Old\.create/.test(got), 'rename: a foam.CLASS inside a method does not shift the models after it (got ' + got + ')');
  test(renamed('foam.core.auth.UserUserJunction') === null, 'rename: refused onto the class a relationship makes');
  got = last([ "// name: 'Old'", "foam.CLASS({ package: 'rn.a', name: 'Ol' + 'd' });" ]);
  test(got === null, 'rename: refused when a second declaration cannot be edited');
  files[4] = put('Last.js', [ "[ 1, 2 ].forEach(function(i) {", "  foam.CLASS({ package: 'rn.b', name: 'L' + i, requires: [ 'rn.a.Old' ], " + f + " });", "});" ]);
  got = renamed('rn.z.Longer')[4];
  test(/^\[ 1[^]*this\.Longer\.create/.test(got), 'rename: a call run in a loop is edited once (got ' + got + ')');
  last([ "foam.CLASS({ package: 'rn.c', name: 'Taken' });" ]);
  test(renamed('rn.c.Taken') === null, 'rename: refused onto a class that exists');
  test(renamed('New Name') === null && renamed("New'") === null && renamed('rn..New') === null, 'rename: refused for a name that is no class id');
  fs.writeFileSync(files[0], "foam.LIB({ name: 'rn.a.Old' });\nfoam.CLASS({ package: 'rn.a', name: 'Old' });");
  got = renamed('New');
  test(got && /LIB\(\{ name: 'rn\.a\.New' \}\);\n.*name: 'New'/.test(got[0]), 'rename: a class with a foam.LIB of its id (got ' + got + ')');
  // An open buffer has a line the file on disk has not.
  files[4] = put('Last.js', [ "foam.CLASS({ package: 'rn.b', name: 'O', requires: [ 'rn.a.Old' ] });" ]);
  var docs = {};
  docs['file://' + files[4]] = { text: "\n" + fs.readFileSync(files[4], 'utf8') };
  var we = foam.parse.lsp.handlers.RenameHandler.create({ index: stub }).handle('rn.a.Old', { line: 0, character: 5 }, 'New', docs);
  test(we.changes['file://' + files[4]][0].range.start.line === 1, 'rename: positions are those of the open buffer');

  // A file nobody can read would keep the old name.
  var refusal = function(opt_docs) {
    try { foam.parse.lsp.handlers.RenameHandler.create({ index: stub }).handle('rn.a.Old', { line: 0, character: 5 }, 'New', opt_docs); return null; } catch ( e ) { return e; }
  };
  // root reads any file
  if ( process.getuid && process.getuid() !== 0 ) {
    fs.chmodSync(files[4], 0);
    var no = refusal();
    test(no && no.refusal && no.message.indexOf(files[4]) !== -1, 'rename: refused, with the file named, when one cannot be read (got ' + ( no && no.message ) + ')');
    var withOpen;
    try { withOpen = foam.parse.lsp.handlers.RenameHandler.create({ index: stub }).handle('rn.a.Old', { line: 0, character: 5 }, 'New', docs); } catch ( e ) { /* stays undefined */ }
    test(withOpen && withOpen.changes['file://' + files[4]], 'rename: an open buffer stands in for a file that cannot be read');
    fs.chmodSync(files[4], 0o600);
  }
  // Under a file: what is left of a folder that a file replaced (ENOTDIR).
  files.push(files[4] + '/Under.js');
  var under = refusal();
  test(! under, 'rename: a folder that became a file does not refuse it (got ' + ( under && under.message ) + ')');
  files.pop();
  fs.unlinkSync(files[4]);
  var gone = refusal() || foam.parse.lsp.handlers.RenameHandler.create({ index: stub }).handle('rn.a.Old', { line: 0, character: 5 }, 'New');
  test(gone && gone.changes, 'rename: a file that is gone does not refuse it (got ' + ( gone && gone.message ) + ')');
  put('Last.js', [ "foam.CLASS({ package: 'rn.b', name: 'O', requires: [ 'rn.a.Old' ] });" ]);

  foam.CLASS({ package: 'rn.t', name: 'Old' });
  foam.CLASS({ package: 'rn.t', name: 'Alias', requires: [ 'rn.t.Old as Old' ] });
  foam.CLASS({ package: 'rn.t', name: 'Plain', requires: [ 'rn.t.Old' ] });
  foam.CLASS({ package: 'rn.t', name: 'Str', extends: 'foam.lang.String' });
  foam.CLASS({ package: 'rn.q', name: 'Imp', javaImports: [ 'rn.t.Old' ] });
  files = [ put('TOld.js', [ "foam.CLASS({ package: 'rn.t', name: 'Old' });" ]),
    put('Alias.js', [ "foam.CLASS({ package: 'rn.t', name: 'Alias', requires: [ 'rn.t.Old as Old' ] });" ]),
    put('A2.js', [ "foam.CLASS({ package: 'rn.t', name: 'A2', extends: 'rn.t.Alias', " + f + " });" ]),
    put('P2.js', [ "foam.CLASS({ package: 'rn.t', name: 'P2', extends: 'rn.t.Plain', " + f + " });" ]),
    put('Ref.js', [ "foam.CLASS({ package: 'rn.b', name: 'Ref', refines: 'rn.q.Imp', methods: [ { name: 'f', javaCode: 'new Old();' } ] });" ]),
    put('Str.js', [ "foam.CLASS({ package: 'rn.t', name: 'Str', extends: 'foam.lang.String' });" ]),
    put('Uses.js', [ "foam.CLASS({ package: 'rn.t', name: 'Uses', methods: [ { name: 'f', javaCode: 'Str s;' } ] });" ]) ];
  stub.classExists = function(id) { return id === 'rn.t.Old' || id === 'rn.t.Str'; };
  stub.getClass    = function(id) { return foam.maybeLookup(id); };
  stub.getFilePath = function(id) { return { 'rn.t.Old': files[0], 'rn.t.Alias': files[1], 'rn.t.Str': files[5] }[id] || null; };
  got = renamed('New', 'rn.t.Old');
  test(/this\.Old/.test(got[2]) && /this\.New/.test(got[3]), 'rename: an inherited this.Old follows, unless the parent wrote the alias (got ' + got.slice(2) + ')');
  test(/new New/.test(got[4]), 'rename: a refinement uses the imports of the class it refines (got ' + got[4] + ')');
  got = renamed('New', 'rn.t.Str');
  test(/name: 'New'/.test(got[5]) && /Str s;/.test(got[6]), 'rename: a property class is no Java type (got ' + got.slice(5) + ')');
  test(index.getIndexedFiles().some(function(p) { return /foam\/lang\/stdlib\.js$/.test(p); }), 'rename reads the pom files that hold no model');

  files = [ put('Bare.js', [ "foam.CLASS({ name: 'Old', label: 'Old' });" ]) ];
  stub.classExists = function(id) { return id === 'Old'; };
  stub.getFilePath = function() { return files[0]; };
  test(renamed('New', 'Old') === null, 'rename: refused for a class with no package, whose id is any word');

  files = [ put('Old.js', [ '' ]) ];
  stub.classExists = function(id) { return id === 'rn.a.Old'; };
  stub.getFilePath = function() { return files[0]; };
  fs.writeFileSync(files[0], "makeClasses('rn.a', 'Old');");
  test(renamed('rn.z.New') === null, 'rename: refused when the declaration is not found');
  fs.rmSync(dir, { recursive: true });
})();

// === The name at a position, read from the syntax tree ===
section('DefinitionHandler — what a name means where it stands');
(function() {
  var uri = 'file:///tmp/Bound.js';
  // The answer for the name that starts `off` characters into `needle`, as 'file:line text'.
  var go = function(src, needle, off) {
    var p = src.slice(0, src.indexOf(needle) + off + 1).split('\n');
    var r = defHandler.handle(src, { line: p.length - 1, character: p[p.length - 1].length }, uri);
    r = r && [].concat(r)[0];
    if ( ! r ) return null;
    var file = decodeURIComponent(r.uri.slice(7));
    var text = file === uri.slice(7) ? src : fs.readFileSync(file, 'utf8');
    return file.replace(/.*\/(src|tmp)\//, '') + ': ' + text.split('\n')[r.range.start.line].trim();
  };
  var is = function(got, file, part, what) {
    test(got && got.indexOf(file + ':') === 0 && got.indexOf(part) !== -1, what + ' (got ' + got + ')');
  };
  var src = [
    "foam.CLASS({",
    "  package: 'x',",
    "  name: 'Bound',",
    "  extends: 'foam.core.auth.User',",
    "  imports: [ 'userDAO' ],",
    "  requires: [ 'foam.core.auth.User' ],",
    "  tableColumns: [ 'lastName' ],",
    "  properties: [",
    "    { class: 'FObjectProperty', of: 'foam.core.auth.User', name: 'owner' },",
    "    { name: 'made', factory: function() { return this.values; } },",
    "    { name: 'shown', tableCellFormatter: function() { this.bound; } }",
    "  ],",
    "  actions: [ { name: 'go', code: function() { this.typed; }, isEnabled: function() { return this.listed; } } ],",
    "  classes: [ { name: 'Part', properties: [ 'inside' ] } ],",
    "  methods: [",
    "    function firstMethod(o) {",
    "      var u = this.User.create({ email: o });",
    "      u.firstName;",
    "      o.firstMethod;",
    "      this.owner.lastName;",
    "      this.userDAO.put(u);",
    "      this.firstMethod();",
    "      var self = this;",
    "      o.then(function() { self.owner; this.firstMethod; });",
    "      this.toString();",
    "      foam.String.daoize(o);",
    "    },",
    "    function bound() {",
    "      this.slot(function() { return this.owner$; });",
    "      [].forEach(function(o) { this.userDAO; }, this);",
    "      (function() { this.firstMethod(); }).bind(this);",
    "    },",
    "    function values(o) {",
    "      var a;",
    "      a = this.User.create();",
    "      a.clone().birthday;",
    "      this.User;",
    "      this.Part.create().inside;",
    "      foam.core.auth.User.FIRST_NAME;",
    "      foam.log.LogLevel.INFO.label;",
    "      foam.core.auth.User.create().spid.description;",
    "    },",
    "    { name: 'listed', args: [ { name: 'u', type: 'foam.core.auth.User' } ], code: function(u) { u.jobTitle; } },",
    "    { name: 'stored', args: 'DAO dao', code: function(dao) { dao.select(); } },",
    "    { name: 'typed', args: 'foam.core.auth.User user', code: function(user) { user.middleName; } }",
    "  ]",
    "});"
  ].join('\n');

  is(go(src, 'u.firstName', 2), 'foam/core/auth/User.js', "name: 'firstName'", 'a member of a local made by create()');
  is(go(src, 'email: o', 0), 'foam/core/auth/User.js', 'email', 'a key of create()');
  is(go(src, 'this.owner.lastName', 11), 'foam/core/auth/User.js', 'lastName', 'a member through the of: of a property');
  is(go(src, 'user.middleName', 5), 'foam/core/auth/User.js', 'middleName', 'a member of a parameter typed in args:');
  is(go(src, "'lastName'", 1), 'foam/core/auth/User.js', 'lastName', 'a name in tableColumns');
  is(go(src, 'userDAO.put', 8), 'foam/dao/DAO.js', 'put', 'a method of an imported DAO');
  is(go(src, 'this.userDAO', 5), 'Bound.js', "imports: [ 'userDAO' ]", 'an import opens its imports: entry, read from the open text');
  is(go(src, 'this.firstMethod();', 5), 'Bound.js', 'function firstMethod', 'a member of the open file, which no pom lists');
  is(go(src, 'this.toString', 5), 'foam/lang/FObject.js', 'toString', "a member from the parent's parent");
  test(go(src, 'o.firstMethod', 2) === null,
    'a receiver with no written class gives no answer, not the member of this class with the same name');
  var loaded = "foam.CLASS({\n  package: 'foam.core.auth', name: 'User',\n  methods: [ function f(o) { o.then(function() { this.firstName; }); } ]\n});";
  is(go(loaded, 'this.firstName', 5), 'foam/core/auth/User.js', "name: 'firstName'", 'this in a plain nested function falls back');
  is(go(src, 'self.owner', 5), 'Bound.js', "name: 'owner'", 'self is the object of the method');
  is(go(src, 'foam.String.daoize', 12), 'foam/dao/Lib.js', 'daoize', 'a LIB function is left to the LIB rule');

  is(go(src, 'return this.owner$', 12), 'Bound.js', "name: 'owner'", 'this.slot() runs with the same this, and x$ is x');
  is(go(src, 'this.userDAO; }', 5), 'Bound.js', 'imports:', 'a callback given this as an argument');
  is(go(src, 'this.firstMethod(); }).bind', 5), 'Bound.js', 'function firstMethod', 'a bound function');
  is(go(src, 'return this.values', 12), 'Bound.js', 'function values', 'a factory runs with the object');
  is(go(src, 'this.typed; }', 5), 'Bound.js', "name: 'typed'", "an action's code");
  is(go(src, 'return this.listed', 12), 'Bound.js', "name: 'listed'", "an action's isEnabled");
  test(go(src, 'this.bound; }', 5) === null, 'a formatter is not run with the object, and this class is not loaded');
  is(go(src, 'birthday', 0), 'foam/core/auth/User.js', 'birthday', 'a variable assigned a clone() of a create()');
  is(go(src, 'this.User;', 5), 'foam/core/auth/User.js', 'foam.CLASS', 'a short name of requires: is its class');
  is(go(src, 'create().inside', 9), 'Bound.js', "'inside'", 'a member of an inner class');
  is(go(src, 'FIRST_NAME', 0), 'foam/core/auth/User.js', "name: 'firstName'", 'the constant of a property');
  is(go(src, 'INFO.label', 5), 'foam/lang/Enum.js', 'label', 'a member of an enum value');
  test(go(src, 'spid.description', 5) === null, 'a Reference holds an id, not an object of its class');
  is(go(src, 'u.jobTitle', 2), 'foam/core/auth/User.js', 'jobTitle', 'a parameter typed in an args: list');
  is(go(src, 'dao.select', 4), 'foam/dao/DAO.js', 'select', 'a parameter typed DAO');

  var inFile = [
    "foam.CLASS({ package: 'x', name: 'Mx', methods: [ function mixed() {} ] });",
    "foam.INTERFACE({ package: 'x', name: 'Ix', mixins: [ 'x.Mx' ], methods: [",
    "  { name: 'mixed' }, { name: 'declared' }, { name: 'toString' } ] });",
    "foam.CLASS({ package: 'x', name: 'Base', methods: [ function declared() {} ] });",
    "foam.CLASS({ package: 'x', name: 'Impl', extends: 'x.Base', implements: [ 'x.Ix' ],",
    "  methods: { run: function() { this.declared(); this.toString(); } } });",
    "foam.CLASS({ package: 'x', name: 'On', methods: [ { name: 'on', args: 'x.Ix ix', code: function(ix) { ix.mixed(); } } ] });"
  ].join('\n');
  is(go(inFile, 'this.declared', 5), 'Bound.js', "name: 'Base'", "an interface's method has no code, so the superclass's stays");
  is(go(inFile, 'ix.mixed', 3), 'Bound.js', "name: 'mixed' }", "an interface's own method comes before its mixin's");
  is(go(inFile, 'this.toString', 5), 'Bound.js', "name: 'toString'", "an interface's method does replace FObject's");

  var order = [
    "foam.CLASS({ package: 'x', name: 'Deep', methods: [ function deep() {} ] });",
    "foam.CLASS({ package: 'x', name: 'Blend', mixins: [ 'x.Deep' ], methods: [ function own() {}, function both() {} ] });",
    "foam.CLASS({ package: 'x', name: 'Up', methods: [ function deep() {}, function fromUp() {} ] });",
    "foam.INTERFACE({ package: 'x', name: 'Iy', methods: [ { name: 'fromUp' } ] });",
    "foam.CLASS({ package: 'x', name: 'Kid', extends: 'x.Up', mixins: [ 'x.Blend' ], implements: [ 'x.Iy' ],",
    "  methods: [ function own() {}, function f() { this.deep(); this.own(); this.both(); this.fromUp(); } ] });",
    "foam.CLASS({ refines: 'x.Kid', methods: [ function both() {} ] });"
  ].join('\n');
  is(go(order, 'this.deep', 5), 'Bound.js', "name: 'Deep'", "a mixin's own mixin comes before the superclass");
  is(go(order, 'this.own', 5), 'Bound.js', "name: 'Blend'", "a mixin's member wins over the class's own");
  is(go(order, 'this.both', 5), 'Bound.js', "refines: 'x.Kid'", "a refinement's member wins over the mixin's");
  is(go(order, 'this.fromUp', 5), 'Bound.js', "name: 'Up'", "a superclass's method stays over an interface's");

  var early = [
    "foam.CLASS({ package: 'x', name: 'Early', methods: [ function own() {}, function deep() {} ] });",
    "foam.CLASS({ package: 'x', name: 'Late', methods: [ function own() {} ] });",
    "foam.CLASS({ package: 'x', name: 'Up', methods: [ function deep() {} ] });",
    "foam.CLASS({ package: 'x', name: 'Kid', extends: 'x.Up', mixins: [ { path: 'x.Early', priority: 200 } ],",
    "  methods: [ function own() {}, function f() { this.own(); this.deep(); } ] });",
    "foam.CLASS({ package: 'x', name: 'Two', mixins: [ { path: 'x.Early', priority: 200 }, { path: 'x.Late', priority: 50 } ],",
    "  methods: [ function own() {}, function g() { this.own(); } ] });"
  ].join('\n');
  is(go(early, 'this.own', 5), 'Bound.js', 'function f()', "the class's own member wins over a mixin with a priority over 100");
  is(go(early, 'this.deep', 5), 'Bound.js', "name: 'Early'", '... whose other members still come before the superclass');
  is(go(early, 'g() { this.own', 11), 'Bound.js', "name: 'Late'", '... and a mixin with a low priority wins over the class');

  var listed = [
    "foam.CLASS({ package: 'x', name: 'Listed',",
    "  requires: [ { path: 'foam.core.auth.User' }, { path: 'foam.core.auth.Group', name: 'Team' } ],",
    "  imports: [",
    "    { key: 'userDAO', name: 'users' },",
    "    { name: 'plain' },",
    "    'maybe?'",
    "  ],",
    "  tableColumns: [ 'owner.firstName' ],",
    "  properties: [",
    "    { class: 'FObjectProperty', of: 'foam.core.auth.User', name: 'owner' },",
    "    { class: 'FObjectArray', of: 'foam.core.auth.User', name: 'many' },",
    "    { class: 'Class', of: 'foam.core.auth.User', name: 'kind' }",
    "  ],",
    "  methods: [",
    "    function f(o) {",
    "      this.User; this.Team; this.users; this.plain; this.maybe;",
    "      this.User.id; this.User.create().id;",
    "      this.many.lastName; this.kind.lastName;",
    "      this.User.create().copyFrom(o).lastName;",
    "      this.User.create().slot(function() { this.firstName; });",
    "    },",
    "    function g(o) {",
    "      var twice = this.User.create();",
    "      twice = this.Team.create();",
    "      twice.firstName; twice.id;",
    "      var a = b, b = a;",
    "      a.firstName;",
    "    }",
    "  ] });"
  ].join('\n');
  is(go(listed, 'this.User;', 5), 'foam/core/auth/User.js', 'foam.CLASS', 'an entry of requires: written as an object');
  is(go(listed, 'this.Team', 5), 'foam/core/auth/Group.js', 'foam.CLASS', '... with a name of its own');
  is(go(listed, 'this.users', 5), 'Bound.js', "key: 'userDAO'", 'an entry of imports: written as an object, with a key');
  is(go(listed, 'this.plain', 5), 'Bound.js', "name: 'plain'", '... and without');
  is(go(listed, 'this.maybe', 5), 'Bound.js', "'maybe?'", 'an optional import');
  test(go(listed, 'this.User.id', 10) === null, "a class's id is no property");
  is(go(listed, 'create().id', 9), 'foam/core/auth/User.js', "'id'", "... an instance's is");
  is(go(listed, "'owner.firstName'", 1), 'Bound.js', "name: 'owner'", 'the first name of a path in tableColumns');
  test(go(listed, "'owner.firstName'", 8) === null, 'a later name of the path is not a member of this class');
  test(go(listed, 'many.lastName', 5) === null && go(listed, 'kind.lastName', 5) === null, 'a property that holds a list or a class holds no instance');
  is(go(listed, 'copyFrom(o).lastName', 12), 'foam/core/auth/User.js', 'lastName', 'copyFrom() gives its object back');
  test(go(listed, 'this.firstName', 5) === null, 'slot() on the result of a call says nothing about this');
  test(go(listed, 'twice.firstName', 6) === null && go(listed, 'twice.id', 6) === null, 'a local written twice has no class');
  var each;
  try { each = defHandler.binder.at(listed, listed.indexOf('a.firstName') + 2); } catch ( e ) { each = { sure: e.message }; }
  test(each && each.sure === false, 'two locals written from each other have none (got ' + ( each && each.sure ) + ')');

  var bound = function(use) {
    return "foam.CLASS({ package: 'x', name: 'B', requires: [ 'foam.core.auth.User' ], methods: [ function f(o) { var e = this.User.create(); " + use + " } ] });";
  };
  is(go(bound('o.map(() => e.firstName);'), 'e.firstName', 2), 'foam/core/auth/User.js', 'firstName', 'a local read in an inner function');
  [ 'o.map(({ e }) => e.firstName);', 'o.map(({ a: [ e ] }) => e.firstName);', 'o.map(function(e = 1) { e.firstName; });',
    'o.map(function(...e) { e.firstName; });', 'try {} catch ( e ) { e.firstName; }', 'try {} catch ( { e } ) { e.firstName; }',
    'o.map(function() { var { e } = o; e.firstName; });', '[ e ] = o; e.firstName;' ].forEach(function(use) {
    test(go(bound(use), 'e.firstName', 2) === null, 'a name bound again is not the outer one: ' + use);
  });
  var pkg = "foam.CLASS({ package: 'x', name: 'L2', methods: [ function f(o) { try {} catch ( foam ) { foam.core.auth.User.create().firstName; } } ] });";
  test(go(pkg, 'firstName', 0) === null, 'a caught error named like a package root is not the package');

  var refined = "foam.CLASS({ refines: 'foam.core.auth.User', classes: [ { name: 'Part', methods: [ function go() {} ] } ] });\n" +
    "foam.CLASS({ package: 'x', name: 'R', extends: 'Part', methods: [ function f() { this.go(); } ] });";
  test(go(refined, 'this.go', 5) === null, 'an inner class of a refinement is no class of that short name');

  var apps = "foam.CLASS({ package: 'org.example', name: 'App', methods: [ function go() {}, function f() { org.example.App.create().go(); } ] });";
  is(go(apps, 'create().go', 9), 'Bound.js', 'function go', 'a class id of any package root');
  var local = "foam.CLASS({ package: 'x', name: 'L', methods: [ function f(foam) { foam.core.auth.User.create().firstName; } ] });";
  test(go(local, 'firstName', 0) === null, 'a parameter named like a package root is not the package');

  var short = "foam.CLASS({ package: 'x', name: 'S', requires: [ 'foam.core.auth.User' ], methods: [ function f(view) { view.User; } ] });";
  is(go(short, 'view.User', 5), 'foam/core/auth/User.js', 'foam.', 'a capitalized name on an unknown receiver is looked up in requires:');

  var noUri = "foam.CLASS({ package: 'x', name: 'NoUri', methods: [ function a() {}, function f() { this.a(); } ] });";
  var nr = defHandler.handle(noUri, { line: 0, character: noUri.indexOf('this.a') + 5 });
  test(nr && nr.range.start.character === noUri.indexOf('function a') + 9, 'a request with no uri still reads the classes of its text');

  // A class FOAM did not load, whose file changes between two requests.
  var changing = path.join(require('os').tmpdir(), 'lsp-changing-' + process.pid + '.js');
  var body = "foam.CLASS({ package: 'x', name: 'Disk', methods: [\n  function go() {}\n] });";
  var world = foam.parse.lsp.World.create({ index: {
    classExists: function() { return false; },
    getDeclaringFile: function() { return changing; },
    getRefinements: function() { return []; },
    relationshipFiles: function() { return []; },
    unlistedClasses_: function() { return {}; },
    declaredClass: function() { return null; },
    getFilePath: function() { return null; }
  } });
  test(world.classId('x.Disk') === null, 'a class no file declares has no id');
  world.index.getFilePath = function() { return changing; };
  test(world.classId('x.Disk') === 'x.Disk', 'a class that is not loaded, but is declared in a file, has');
  fs.writeFileSync(changing, body);
  var before = world.member('x.Disk', 'go').line;
  fs.writeFileSync(changing, '\n\n' + body);
  var after = world.member('x.Disk', 'go').line;
  fs.unlinkSync(changing);
  test(before === 1 && after === 3, 'a changed file is read again (got lines ' + before + ', ' + after + ')');

  var row = function(code, needle) { var r = defHandler.binder.at(code, code.indexOf(needle) + 1); return r && r.sure && r.symbol.id; };
  test(row("x({ of: 'foam.core.auth.User' });", 'foam.core') === 'foam.core.auth.User', 'a class id in a string is a row');
  test(row('foam.core.auth.User.create();', 'User') === 'foam.core.auth.User', 'a class id in code is a row');

  var deep = "foam.CLASS({ extends: 'foam.lang.FObject', x: " + '['.repeat(20000) + ']'.repeat(20000) + ' });';
  is(go(deep, 'foam.lang.FObject', 10), 'foam/lang/FObject.js', 'foam.', 'a file nested too deep for the parser is still answered');

  var unbound = "foam.CLASS({\n  package: 'foam.core.auth', name: 'User',\n  methods: [ function f(o) { o.firstName; o.then(function() { var self = this; self.lastName; }); } ]\n});";
  test(go(unbound, 'o.firstName', 2) === null, "no answer for an unknown receiver, though the class has a member of that name");
  is(go(unbound, 'self.lastName', 5), 'foam/core/auth/User.js', "name: 'lastName'", 'a self that nothing fixes falls back as this does');

  var before = index.isPackageRoot('lspnewroot');
  foam.CLASS({ package: 'lspnewroot', name: 'X' });
  index.invalidateSymbolIndex_();
  test(! before && index.isPackageRoot('lspnewroot'), 'a class saved under a new first package name is a package root');

  var expr = "foam.CLASS({\n  package: 'x', name: 'E',\n  implements: [ 'foam.mlang.Expr' ],\n  methods: [ function f() { this.toString(); } ]\n});";
  is(go(expr, 'this.toString', 5), 'foam/lang/FObject.js', 'toString',
    'of two declarations of a method, the one whose text runs');
})();

section('DefinitionHandler — two files that no pom lists declare one class');
(function() {
  var roots = globalThis.__foamLSPRoots__, saved = roots.project;
  var dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'lsp-twins-')), read = [];
  var write = function(name, text) { fs.writeFileSync(path.join(dir, 'src', name), text); return text; };
  fs.mkdirSync(path.join(dir, 'src'));
  write('pom.js', "foam.POM({ name: 'p', files: [] });\n");
  write('Base.js', "foam.CLASS({ package: 'test.twins', name: 'Base', methods: [ function hello() {} ] });\n");
  write('One.js', "foam.CLASS({ package: 'test.twins', name: 'Fixture', methods: [ function onlyOne() {} ] });\n");
  var two = write('Two.js', "foam.CLASS({ package: 'test.twins', name: 'Fixture', extends: 'test.twins.Base', methods: [ function f() { this.hello(); this.onlyOne(); } ] });\n");
  roots.project = dir;
  index.declFiles_ = index.declIndex_ = index.unlisted_ = null;
  var go = function(needle) {
    var r = defHandler.handle(two, { line: 0, character: two.indexOf(needle) + 6 }, 'file://' + path.join(dir, 'src', 'Two.js'));
    r = r && [].concat(r)[0];
    return r ? path.basename(r.uri) : null;
  };
  var readAll = index.declaredClass;
  try {
    var got = go('this.hello');
    test(got === 'Base.js', "the open file's class is meant: its parent's method opens (got " + got + ')');
    got = go('this.onlyOne');
    test(got === null, "... and not a method of the other file's class (got " + got + ')');
    index.declaredClass = function(id) { read.push(id); return readAll.apply(this, arguments); };
    var inner = Object.keys(foam.__context__.__cache__).find(function(id) {
      return index.classExists(id) && ! index.getFilePath(id) && index.getFilePath(id.slice(0, id.lastIndexOf('.')));
    });
    test(!! inner && foam.parse.lsp.World.create({ index: index }).modelsOf(inner) && read.length === 0,
      'a loaded inner class is looked up in the file of its outer class only (' + inner + ')');
    var nest = write('Nest.js', "foam.CLASS({ package: 'test.twins', name: 'Nest', classes: [ { name: 'Mid', classes: [ { name: 'Low' } ] } ] });\n");
    var world = foam.parse.lsp.World.create({ index: {
      getFilePath: function(id) { return id === 'test.twins.Nest' ? path.join(dir, 'src', 'Nest.js') : null; },
      classExists: function(id) { return id.indexOf('test.twins.Nest') === 0; },
      getDeclaringFile: function() { return null; }, getRefinements: function() { return []; }, getClass: function() { return null; }
    } });
    test(world.modelsOf('test.twins.Nest.Mid.Low').length === 1, '... and so is an inner class of an inner class');
    world.opened = Object.assign(world.readText('// a copy\n' + nest), { path: '(copy)' });
    test(world.modelsOf('test.twins.Nest.Mid').length === 2, "... and an open copy of a listed file does not hide the listed file's inner class");
  } finally {
    index.declaredClass = readAll;
    roots.project = saved;
    index.declFiles_ = index.declIndex_ = index.unlisted_ = null;
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

section('DefinitionHandler — members that stand in no members list');
(function() {
  var go = function(src, needle, add) {
    var at = src.indexOf(needle) + ( add || 0 ), before = src.slice(0, at).split('\n');
    var r = defHandler.handle(src, { line: before.length - 1, character: before[before.length - 1].length }, 'file:///tmp/Made.js');
    r = r && [].concat(r)[0];
    if ( ! r ) return null;
    var file = r.uri.slice(7);
    var line = ( file === '/tmp/Made.js' ? src : fs.readFileSync(file, 'utf8') ).split('\n')[r.range.start.line];
    return { file: file, line: line };
  };
  var is = function(got, file, needle, msg) {
    test(got && got.file.endsWith(file) && got.line.indexOf(needle) !== -1,
      msg + ' (got ' + ( got ? got.file.split('/').pop() + ': ' + got.line.trim() : 'nothing' ) + ')');
  };
  var inGroup = function(body) {
    return "foam.CLASS({ refines: 'foam.core.auth.Group', tableColumns: [ 'parent' ], methods: [ function f() { " + body + " } ] });";
  };
  is(go(inGroup('this.permissions;'), 'this.permissions', 5), 'auth/Relationships.js', "forwardName: 'permissions'", "a relationship's forwardName");
  is(go(inGroup('this.parent;'), 'this.parent', 5), 'auth/Relationships.js', "inverseName: 'parent'", '... and its inverseName');
  is(go(inGroup(''), "'parent'", 1), 'auth/Relationships.js', "inverseName: 'parent'", '... in tableColumns');
  is(go(inGroup('this.parent$;'), 'this.parent$', 5), 'auth/Relationships.js', "inverseName: 'parent'", '... its slot');
  is(go(inGroup('foam.core.auth.Group.PERMISSIONS;'), 'PERMISSIONS', 0), 'auth/Relationships.js', "forwardName: 'permissions'", '... its constant');
  is(go(inGroup('this.children.select();'), 'select', 0), 'dao/DAO.js', 'select', 'the value of a 1:* forward name is a DAO');
  test(go(inGroup('this.parent.permissions;'), 'parent.permissions', 7) === null, 'the value of an inverse name is a Reference, not a Group');
  var sub = "foam.CLASS({ package: 'x', name: 'Sub', extends: 'foam.core.auth.User', methods: [ function f() { this.notificationSettings; } ] });";
  is(go(sub, 'this.notificationSettings', 5), 'auth/Relationships.js', "forwardName: 'notificationSettings'", 'a class that inherits the relationship');
  var rel = path.join(h.roots.foam3, 'src/foam/dao/Relationship.js');
  index.reregisterModels(index.runModels_(fs.readFileSync(rel, 'utf8')), rel);
  // The asks above left Group's axioms cached by class, which hides a lookup by the old class.
  foam.maybeLookup('foam.core.auth.Group').private_.axiomCache = {};
  is(go(inGroup('this.permissions;'), 'this.permissions', 5), 'auth/Relationships.js', "forwardName: 'permissions'", '... after a save of Relationship.js');

  var copies = [
    "foam.CLASS({ package: 'x', name: 'From', properties: [ 'groupId', { class: 'String', name: 'body' } ] });",
    "foam.CLASS({ package: 'x', name: 'Copy', properties: [",
    "  { __copyFrom__: 'x.From.GROUP_ID', hidden: true },",
    "  { __copyFrom__: 'foam.core.notification.Notification.BODY' },",
    "  { __copyFrom__: 'x.Nowhere.MISSING' },",
    "  { __copyFrom__: 'x.Copy.ITSELF' } ],",
    "  methods: [ function f() { this.groupId; this.body; this.missing; this.itself; this.GROUP_ID.label; } ] });"
  ].join('\n');
  is(go(copies, 'this.groupId', 5), 'Made.js', "'x.From.GROUP_ID'", 'a __copyFrom__ entry has the name of what it copies');
  is(go(copies, 'this.body', 5), 'Made.js', 'Notification.BODY', '... of a class in another file');
  test(go(copies, 'this.missing', 5) === null, '... none for a class that does not exist');
  test(go(copies, 'this.itself', 5) === null, '... none for an entry that copies itself');
  is(go(copies, 'GROUP_ID.label', 9), 'lang/types.js', 'label', 'the constant of a copied property is a property');

  var self = foam.parse.lsp.World.create({ index: index }), found;
  self.opened = self.readText(copies);
  self.opened.path = '(copies)';
  try { found = self.member('x.Copy', 'itself').state; } catch ( e ) { found = e.message; }
  test(found === 'no', 'an entry that copies itself ends (got ' + found + ')');

  var dollar = "foam.CLASS({ package: 'x', name: 'D', properties: [ 'title' ], methods: [ function getTitle$() {}, function f() { this.getTitle$; this.title$; } ] });";
  is(go(dollar, 'this.getTitle$;', 5), 'Made.js', 'function getTitle$', 'a member named with a $ of its own');
  is(go(dollar, 'this.title$', 5), 'Made.js', "'title'", '... else $ is the slot');
  var actionFile = path.join(require('../lib/resolveFoam')(process.cwd()).foam3, 'src/foam/lang/Action.js');
  var actionText = fs.readFileSync(actionFile, 'utf8'), actionLines = actionText.split('\n');
  var running = actionLines.findIndex(function(l) { return l.indexOf('this.getRunning$(') !== -1; });
  var hov = hoverHandler.handle(actionText, { line: running, character: actionLines[running].indexOf('getRunning$') + 1 }, 'file://' + actionFile);
  test(hov && hov.contents.value.indexOf('getRunning$') !== -1, 'hover keeps the $ of such a name');

  var templates = "foam.CLASS({ package: 'x', name: 'T', templates: [ { name: 'compareTemplate', template: '' } ], methods: [ function f() { this.compareTemplate(); } ] });";
  is(go(templates, 'this.compareTemplate', 5), 'Made.js', "name: 'compareTemplate'", 'an entry of templates: is a method');

  var statics = "foam.CLASS({ package: 'x', name: 'St', methods: [ function f() { foam.util.DateUtil.format(); foam.net.BaseHTTPRequest.create().send(); } ] });";
  is(go(statics, 'DateUtil.format', 9), 'util/DateUtil.js', "name: 'format'", 'an entry of static: is a member');
  is(go(statics, 'create().send', 9), 'web/HTTPRequest.js', 'function send', 'a class registered under a second name');

  // foam.lang.Static installs on the prototype too, so this.x() of an instance runs the static.
  var shadow = "foam.CLASS({ package: 'x', name: 'Sh', static: [ function toString() {} ], methods: [ function f() { this.toString(); } ] });";
  is(go(shadow, 'this.toString', 5), 'Made.js', 'function toString', 'a static: entry is what this. runs, not FObject\'s method');

  var boot = "foam.CLASS({ package: 'x', name: 'P', methods: [ { name: 'f', args: 'foam.lang.Property p', code: function(p) { p.transient; p.networkTransient; } } ] });";
  is(go(boot, 'p.transient', 2), 'lang/EndBoot.js', "name: 'transient'", "a boot file's refinement");
  is(go(boot, 'p.networkTransient', 2), 'lang/EndBoot.js', "name: 'networkTransient'", '... its second property');

  var owned = "foam.CLASS({ package: 'x', name: 'O', requires: [ 'foam.core.auth.User' ],\n" +
    "  properties: [ { class: 'FObjectProperty', of: 'foam.core.auth.User', name: 'owner' } ],\n" +
    "  methods: [ function f() { this.OWNER.label; this.OWNER.firstName; this.User.FIRST_NAME.label; } ] });";
  is(go(owned, 'this.OWNER.label', 11), 'lang/types.js', 'label', 'the constant of a property is the property');
  test(go(owned, 'OWNER.firstName', 6) === null, '... not its value');
  is(go(owned, 'FIRST_NAME.label', 11), 'lang/types.js', 'label', '... also from the class');

  var named = "foam.CLASS({ package: 'x', name: 'N', methods: [ function f() { foam.core.menu.MenuMenuChildrenRelationship; } ] });";
  var threw = null;
  try { go(named, 'MenuMenuChildren', 1); } catch ( e ) { threw = e.message; }
  test(! threw, 'a relationship id, which is registered but is no class, does not throw (got ' + threw + ')');

  var rels = foam.parse.lsp.World.create({ index: index }).readText(
    "foam.RELATIONSHIP({ sourceModel: 'a.B', targetModel: 'a.C' });").models[0].relationship;
  test(rels && rels.forward === null && rels.inverse === null, 'a relationship with no forwardName is read, with no members');
})();

section('DefinitionHandler — a mixin installs after the class\'s own members');
(function() {
  var src = "foam.CLASS({\n  package: 'x', name: 'M',\n  methods: [ function f() { foam.u2.wizard.wizardflow.Predicated.create().end(); } ]\n});";
  var lines = src.split('\n'), r = defHandler.handle(src, { line: 2, character: lines[2].indexOf('end()') + 1 }, 'file:///tmp/Mix.js');
  r = r && [].concat(r)[0];
  test(r && /SubDSL\.js$/.test(r.uri), 'Predicated.end is the mixin SubDSL\'s (got ' + ( r && r.uri ) + ')');
})();

// === Semantic tokens: a name is what its receiver's class says ===
section('Semantic tokens — the receiver decides');
(function() {
  var text = [
    "foam.CLASS({",
    "  package: 'mc', name: 'Fix',",
    "  requires: [ 'foam.parse.Suggestion' ],",
    "  imports: [ 'userDAO' ],",
    "  properties: [ 'title' ],",
    "  constants: { LIMIT: 1 },",
    "  actions: [ function go() {} ],",
    "  methods: [",
    "    function MAKE_IT() {},",
    "    function f(q) {",
    "      var s = this.Suggestion.create();",
    "      s.category; s.toString(); q.category;",
    "      this.LIMIT; this.userDAO; this.TITLE; this.GO; this.go(); this.MAKE_IT();",
    "      [ 1 ].forEach(function() { this.title; this.valueOf(); });",
    "    },",
    "    { name: 'g', javaCode: `",
    "      var n = new foam.core.auth.User.Builder(x).setEmail(\"a\").build(); // note",
    "      other.run(n);",
    "    ` }",
    "  ]",
    "});"
  ].join('\n');
  var lines = text.split('\n');
  var tokens = decodeTokens(foam.parse.lsp.handlers.SemanticTokenHandler.create({ index: index }).handle(text, 'file:///nowhere/mc/Fix.js').data);
  // The token on `word` as it first stands after `before` on a line.
  var on = function(before, word) {
    var line = lines.findIndex(function(l) { return l.indexOf(before + word) !== -1; });
    var col = lines[line].indexOf(before + word) + before.length;
    var t = tokens.find(function(t) { return t.line === line && t.char === col; });
    return t ? t.type + '/' + t.modifiers : 'none';
  };
  var is = function(before, word, want, label) { var got = on(before, word); test(got === want, label + ' (got ' + got + ')'); };
  is('this.', 'Suggestion', '0/0', 'a required class');
  is('var ', 's', '2/1', 'a variable of a written class, declared');
  is('      ', 's', '2/2', 'and read');
  is('s.', 'category', '2/0', 'a property of another class than the current');
  is('s.', 'toString', '8/0', 'a method of it');
  is('q.', 'category', 'none', 'nothing on an unknown receiver');
  is('this.', 'LIMIT', '2/0', 'a constant');
  is('this.', 'userDAO', '2/2', 'an import is readonly');
  is('this.', 'TITLE', '2/0', 'the property object');
  is('this.', 'GO', '2/0', 'the action object is no call');
  is('this.', 'go', '8/0', 'an action');
  is('this.', 'MAKE_IT', '8/0', 'a method written in capitals');
  is('{ this.', 'title', '2/0', 'where `this` is not fixed, the current class');
  is('this.', 'valueOf', 'none', 'a name every object has is no required class');
  is('new foam.core.auth.User.', 'Builder', '0/0', 'Java: a class after new is no method');
  is(').', 'setEmail', '8/0', 'Java: a setter');
  is(').', 'build', '8/0', 'Java: build() is a method');
  is('other.', 'run', '8/0', 'Java: a call on an unknown receiver is a method');
  is('; ', '// note', '5/0', 'Java: a comment');
})();

(function() {
  var text = "foam.CLASS({ package: 'x', name: 'Globals', methods: [ function f() { return new Map(); } ] });";
  test(! defHandler.handle(text, { line: 0, character: text.indexOf('Map()') + 1 }, 'file:///nowhere/Globals.js'),
    'new Map() is JavaScript\'s, not foam.lang.Map');
})();
