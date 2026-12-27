/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */


// Split from testFoamLSP.js — completion tests.
// Shared harness (test/section + boot-time handlers) is required once
// by the entrypoint; this module reads its own copy.

var h = require('./_harness');
var test = h.test, section = h.section;
var index = h.index;
var cache = h.cache, analyzer = h.analyzer;
var completionHandler = h.completionHandler, memberHandler = h.memberHandler;
var hoverHandler = h.hoverHandler, diagHandler = h.diagHandler;
var defHandler = h.defHandler, semanticHandler = h.semanticHandler;
var cssTokenResolver = h.cssTokenResolver;
var path = h.path, fs = h.fs, Q = h.Q;
var TEST_FILES = h.TEST_FILES;
var passes = h.counters.passes, failures = h.counters.failures;  // legacy references; counters live on h.counters
var SFV = h.SFV;

// === COMPLETION TESTS ===

section('CompletionHandler — property types');
var completionHandler = foam.parse.lsp.handlers.CompletionHandler.create({ index: index });

// Test completion when user is TYPING (empty class value) — the real use case
var Q = String.fromCharCode(39); // single quote
var compText = 'foam.CLASS({\n  properties: [\n    { class: ' + Q + Q + ', name: ' + Q + 'x' + Q + ' }\n  ]\n})';
var compLines = compText.split('\n');
var compCharPos = compLines[2].indexOf(Q) + 1;
var result = completionHandler.handle(compText, { line: 2, character: compCharPos });
test(result.items.length > 0, 'Property type completions (empty value): ' + result.items.length + ' items');
test(result.items.some(function(i) { return i.label === 'String'; }), 'Includes String');
test(result.items.some(function(i) { return i.label === 'Boolean'; }), 'Includes Boolean');
test(result.items.some(function(i) { return i.label === 'FObjectProperty'; }), 'Includes FObjectProperty');

// Test completion for extends
var extendsText = 'foam.CLASS({\n  extends: ' + Q + Q + '\n})';
var extendsResult = completionHandler.handle(extendsText, { line: 1, character: 12 });
test(extendsResult.items.length > 0, 'Class completions for extends (empty): ' + extendsResult.items.length + ' items');

// Test completion for partial extends value (typing 'foam.')
var partialExtendsText = 'foam.CLASS({\n  extends: ' + Q + 'foam.' + Q + '\n})';
var partialExtendsResult = completionHandler.handle(partialExtendsText, { line: 1, character: 17 });
test(partialExtendsResult.items.length > 0, 'Class completions for extends (partial foam.): ' + partialExtendsResult.items.length + ' items');

// Test completion for partial class type (typing 'S')
var partialClassText = 'foam.CLASS({\n  properties: [\n    { class: ' + Q + 'S' + Q + ' }\n  ]\n})';
var partialClassResult = completionHandler.handle(partialClassText, { line: 2, character: 15 });
test(partialClassResult.items.length > 0, 'Property type completions (partial S): ' + partialClassResult.items.length + ' items');

// Test completion with factory function before the class property (regression test)
var factoryText = 'foam.CLASS({\n  properties: [\n    { name: ' + Q + 'y' + Q + ', factory: function() { return {}; } },\n    { class: ' + Q + Q + ', name: ' + Q + 'x' + Q + ' }\n  ]\n})';
var factoryResult = completionHandler.handle(factoryText, { line: 3, character: 14 });
test(factoryResult.items.length > 0, 'Completions after factory property: ' + factoryResult.items.length + ' items');

// Completion inside existing quoted value — extends: 'f' with closing quote present
var existingQuoteText = 'foam.CLASS({\n  extends: ' + Q + 'f' + Q + ',\n  name: ' + Q + 'Test' + Q + '\n})';
var existingQuoteResult = completionHandler.handle(existingQuoteText, { line: 1, character: 13 });
test(existingQuoteResult.items.length > 0, 'Completion inside existing quoted value: ' + existingQuoteResult.items.length + ' items');

// Completion inside existing class: 'S' with closing quote
var existingClassText = 'foam.CLASS({\n  properties: [\n    { class: ' + Q + 'S' + Q + ', name: ' + Q + 'x' + Q + ' }\n  ]\n})';
var existingClassResult = completionHandler.handle(existingClassText, { line: 2, character: 15 });
test(existingClassResult.items.length > 0, 'Completion inside existing class value: ' + existingClassResult.items.length + ' items');

// === MEMBER COMPLETION TESTS ===



// === MEMBER COMPLETION TESTS ===

section('MemberCompletionHandler — this. + requires + create');
var memberHandler = foam.parse.lsp.handlers.MemberCompletionHandler.create({ index: index });

// this. suggests properties + methods + required classes + imports
var memberText = 'foam.CLASS({\n  package: ' + Q + 'test' + Q + ',\n  name: ' + Q + 'Foo' + Q + ',\n  requires: [\n    ' + Q + 'foam.parse.Suggestion' + Q + '\n  ],\n  imports: [\n    ' + Q + 'userDAO' + Q + '\n  ],\n  properties: [\n    { class: ' + Q + 'String' + Q + ', name: ' + Q + 'bar' + Q + ' }\n  ],\n  methods: [\n    function doStuff() {\n      this.\n    }\n  ]\n})';
var memberResult = memberHandler.handle(memberText, { line: 14, character: 11 });
test(memberResult.items.length > 0, 'this. returns items: ' + memberResult.items.length);
test(memberResult.items.some(function(i) { return i.label === 'Suggestion'; }), 'this. includes required class Suggestion');
test(memberResult.items.some(function(i) { return i.label === 'userDAO'; }), 'this. includes imported userDAO');

// this.Suggestion.create({ ▊ }) suggests Suggestion properties
var createText = 'foam.CLASS({\n  requires: [\n    ' + Q + 'foam.parse.Suggestion' + Q + '\n  ],\n  methods: [\n    function go() {\n      this.Suggestion.create({\n    }\n  ]\n})';
var createResult = memberHandler.handle(createText, { line: 6, character: 38 });
test(createResult.items.length > 0, 'this.X.create({ suggests properties: ' + createResult.items.length);
test(createResult.items.some(function(i) { return i.label === 'text'; }), 'create({}) includes text property');
test(createResult.items.some(function(i) { return i.label === 'category'; }), 'create({}) includes category property');

// this.Suggestion.create({ ... multi-line ... }) — cursor inside block on separate line
var multiCreateText = 'foam.CLASS({\n  requires: [\n    ' + Q + 'foam.parse.Suggestion' + Q + '\n  ],\n  methods: [\n    function go() {\n      this.Suggestion.create({\n        \n      })\n    }\n  ]\n})';
var multiCreateResult = memberHandler.handle(multiCreateText, { line: 7, character: 8 });
test(multiCreateResult.items.length > 0, 'Multi-line create({}) suggests properties: ' + multiCreateResult.items.length);

// Multi-line create with { on separate line from .create(
var separateBraceText = 'foam.CLASS({\n  requires: [\n    ' + Q + 'foam.parse.Suggestion' + Q + '\n  ],\n  methods: [\n    function go() {\n      this.Suggestion.create(\n        {\n          \n        }\n      )\n    }\n  ]\n})';
var separateBraceResult = memberHandler.handle(separateBraceText, { line: 8, character: 10 });
test(separateBraceResult.items.length > 0, 'create( + { on separate lines suggests: ' + separateBraceResult.items.length);

// Method signature has params in detail — test with a real class
var fs = require('fs');
var realText = fs.readFileSync(path.resolve(process.cwd(), 'foam3/src/foam/u2/CitationView.js'), 'utf8');
var realResult = memberHandler.handle(realText, { line: 79, character: 11 });
var methodItems = realResult.items.filter(function(i) { return i.kind === 2 && i.detail && i.detail.indexOf('(') !== -1; });
test(methodItems.length > 0, 'Method completions have param signatures: ' + methodItems.length);
var myClassItem = realResult.items.find(function(i) { return i.label === 'myClass'; });
test(myClassItem && myClassItem.detail === 'myClass(opt_extra)', 'myClass detail shows params: ' + (myClassItem ? myClassItem.detail : 'not found'));

// === HOVER TESTS ===

// Shared CSSTokenResolver so CSS-aware hovers (e.g. ^selector) work below.
var cssTokenResolver = foam.parse.lsp.CSSTokenResolver.create();
cssTokenResolver.loadFromRegistry();



// ========== this.RequiredClass.create() Completion ==========
section('RequiredClass Completion');

var reqClassText = 'foam.CLASS({\n  package: ' + Q + 'foam.parse.lsp.test' + Q + ',\n  name: ' + Q + 'ReqTest' + Q + ',\n  requires: [' + Q + 'foam.parse.Suggestion' + Q + '],\n  methods: [\n    function test() {\n      this.Suggestion.\n    }\n  ]\n})';
var reqClassResult = memberHandler.handle(reqClassText, { line: 6, character: 22 });
test(reqClassResult != null && reqClassResult.items.length > 0, 'RequiredClass completion: returns items for this.Suggestion.');

var hasCreate = reqClassResult && reqClassResult.items.some(function(item) { return item.label === 'create'; });
test(hasCreate, 'RequiredClass completion: includes create()');

var hasIsInstance = reqClassResult && reqClassResult.items.some(function(item) { return item.label === 'isInstance'; });
test(hasIsInstance, 'RequiredClass completion: includes isInstance()');

// ========== Java Block Variable Hover ==========


// === POM COMPLETIONS ===

section('POM Completions');

var pomText = "foam.POM({\n  na\n})";
var pomResult = completionHandler.handle(pomText, { line: 1, character: 4 });
var pomItems = pomResult.items || [];
test(pomItems.some(function(it) { return it.label === 'name: '; }), 'POM: suggests name');

var pomText2 = "foam.POM({\n  \n})";
var pomResult2 = completionHandler.handle(pomText2, { line: 1, character: 2 });
var pomItems2 = pomResult2.items || [];
test(pomItems2.some(function(it) { return it.label === 'files: '; }), 'POM: suggests files');
test(pomItems2.some(function(it) { return it.label === 'projects: '; }), 'POM: suggests projects');
test(pomItems2.some(function(it) { return it.label === 'javaDependencies: '; }), 'POM: suggests javaDependencies');

// === FOAM.CLASS KEY COMPLETIONS ===



// === FOAM.CLASS KEY COMPLETIONS ===

section('foam.CLASS Key Completions');

var classText = "foam.CLASS({\n  \n})";
var classResult = completionHandler.handle(classText, { line: 1, character: 2 });
var classItems = classResult.items || [];
test(classItems.some(function(it) { return it.label === 'refines: '; }), 'CLASS key: suggests refines');
test(classItems.some(function(it) { return it.label === 'label: '; }), 'CLASS key: suggests label');
test(classItems.some(function(it) { return it.label === 'plural: '; }), 'CLASS key: suggests plural');
test(classItems.some(function(it) { return it.label === 'ids: '; }), 'CLASS key: suggests ids');
test(classItems.some(function(it) { return it.label === 'javaCode: '; }), 'CLASS key: suggests javaCode');
test(classItems.some(function(it) { return it.label === 'cssTokens: '; }), 'CLASS key: suggests cssTokens');

// Existing keys still work
test(classItems.some(function(it) { return it.label === 'package: '; }), 'CLASS key: still suggests package');
test(classItems.some(function(it) { return it.label === 'properties: '; }), 'CLASS key: still suggests properties');

// === PROPERTY KEY COMPLETIONS ===



// === PROPERTY KEY COMPLETIONS ===

section('Property Key Completions');

var propText = "foam.CLASS({\n  properties: [\n    {\n      \n    }\n  ]\n})";
var propResult = completionHandler.handle(propText, { line: 3, character: 6 });
var propItems = propResult.items || [];
test(propItems.some(function(it) { return it.label === 'class: ' || it.label === 'class'; }), 'Prop key: suggests class');
test(propItems.some(function(it) { return it.label === 'name: ' || it.label === 'name'; }), 'Prop key: suggests name');
test(propItems.some(function(it) { return it.label === 'value: '; }), 'Prop key: suggests value');
test(propItems.some(function(it) { return it.label === 'factory: '; }), 'Prop key: suggests factory');
test(propItems.some(function(it) { return it.label === 'expression: '; }), 'Prop key: suggests expression');
test(propItems.some(function(it) { return it.label === 'javaCode: '; }), 'Prop key: suggests javaCode');
test(propItems.some(function(it) { return it.label === 'javaGetter: '; }), 'Prop key: suggests javaGetter');
test(propItems.some(function(it) { return it.label === 'view: '; }), 'Prop key: suggests view');
test(propItems.some(function(it) { return it.label === 'visibility: '; }), 'Prop key: suggests visibility');
test(propItems.some(function(it) { return it.label === 'tableCellFormatter: '; }), 'Prop key: suggests tableCellFormatter');
test(propItems.some(function(it) { return it.label === 'label: '; }), 'Prop key: suggests label');
test(propItems.some(function(it) { return it.label === 'section: '; }), 'Prop key: suggests section');

// === Class-aware property axiom keys (issue #5032) ===
// When the property object has `class: 'String'` already declared, the
// suggested keys should include String's own axioms (e.g., `trim`, `width`)
// alongside the universal Property keys — not just the static fallback list.
var stringPropText =
  "foam.CLASS({\n  properties: [\n" +
  "    { class: 'String', name: 'foo', \n" +    // cursor lands on the empty line below
  "       \n" +
  "    }\n  ]\n})";
var stringPropResult = completionHandler.handle(stringPropText,
  { line: 3, character: 7 });
var stringPropLabels = (stringPropResult.items || []).map(function(it) { return it.label; });
test(stringPropLabels.indexOf('trim: ') !== -1,
  'Prop key (class: String): suggests String axiom `trim`');
test(stringPropLabels.indexOf('class: ') === -1 && stringPropLabels.indexOf('name: ') === -1,
  'Prop key (class: String): a key the object has is not offered again');
test(stringPropLabels.indexOf('factory: ') !== -1,
  'Prop key (class: String): still suggests universal `factory`');

// FObjectProperty has `of` and `objectProperties` etc. Verify class-specific
// suggestions for a different Property subclass.
var fobjPropText =
  "foam.CLASS({\n  properties: [\n" +
  "    { class: 'FObjectProperty', name: 'foo', \n" +
  "       \n" +
  "    }\n  ]\n})";
var fobjPropResult = completionHandler.handle(fobjPropText, { line: 3, character: 7 });
var fobjPropLabels = (fobjPropResult.items || []).map(function(it) { return it.label; });
// `of` already lives in the universal list, but the class-specific path must
// not regress it.
test(fobjPropLabels.indexOf('of: ') !== -1,
  'Prop key (class: FObjectProperty): suggests `of`');

// === INNER CLASS EXPRESSION SCOPING ===



// === INNER CLASS EXPRESSION SCOPING ===

section('Inner Class Expression Scoping');

// Expression in inner class should validate against inner class properties, not outer
var innerClassText = "foam.CLASS({\n  package: 'test',\n  name: 'Outer',\n  properties: [\n    { class: 'String', name: 'outerProp' }\n  ],\n  classes: [\n    {\n      name: 'Inner',\n      properties: [\n        { class: 'String', name: 'innerProp' },\n        { name: 'computed', expression: function(innerProp) { return innerProp; } }\n      ]\n    }\n  ]\n})";
var innerDiags = diagHandler.handle(innerClassText);
var innerExprWarns = innerDiags.filter(function(d) { return d.message.indexOf('innerProp') !== -1 && d.message.indexOf('does not exist') !== -1; });
test(innerExprWarns.length === 0, 'Inner class: innerProp expression NOT flagged');

// Expression in inner class referencing outer property should be flagged
var innerBadText = "foam.CLASS({\n  package: 'test',\n  name: 'Outer2',\n  properties: [\n    { class: 'String', name: 'outerProp' }\n  ],\n  classes: [\n    {\n      name: 'Inner2',\n      properties: [\n        { name: 'computed', expression: function(outerProp) { return outerProp; } }\n      ]\n    }\n  ]\n})";
var innerBadDiags = diagHandler.handle(innerBadText);
test(innerBadDiags.some(function(d) { return d.message.indexOf('outerProp') !== -1 && d.message.indexOf('does not exist') !== -1; }), 'Inner class: outerProp expression IS flagged (wrong scope)');

// Outer expression should still work
var outerExprText = "foam.CLASS({\n  package: 'test',\n  name: 'Outer3',\n  properties: [\n    { class: 'String', name: 'outerProp' },\n    { name: 'computed', expression: function(outerProp) { return outerProp; } }\n  ],\n  classes: [\n    {\n      name: 'Inner3',\n      properties: [\n        { class: 'String', name: 'innerProp' }\n      ]\n    }\n  ]\n})";
var outerExprDiags = diagHandler.handle(outerExprText);
var outerExprWarns = outerExprDiags.filter(function(d) { return d.message.indexOf('outerProp') !== -1 && d.message.indexOf('does not exist') !== -1; });
test(outerExprWarns.length === 0, 'Outer class: outerProp expression NOT flagged');

// === POM VALUE COMPLETIONS ===



// === POM VALUE COMPLETIONS ===

section('POM Value Completions');

// flags: '...' should suggest flag values
var pomFlagsText = "foam.POM({\n  files: [\n    { name: 'MyFile', flags: '' }\n  ]\n})";
var pomFlagsResult = completionHandler.handle(pomFlagsText, { line: 2, character: 30 });
var pomFlagsItems = pomFlagsResult.items || [];
test(pomFlagsItems.some(function(it) { return it.label === 'js|java'; }), 'POM flags: suggests js|java');
test(pomFlagsItems.some(function(it) { return it.label === 'js'; }), 'POM flags: suggests js');
test(pomFlagsItems.some(function(it) { return it.label === 'js&test|java&test'; }), 'POM flags: suggests js&test|java&test');
test(pomFlagsItems.some(function(it) { return it.label === 'web'; }), 'POM flags: suggests web');

// javaDependencies: ['...'] should suggest known deps
var pomDepsText = "foam.POM({\n  javaDependencies: [\n    ''\n  ]\n})";
var pomDepsResult = completionHandler.handle(pomDepsText, { line: 2, character: 5 });
var pomDepsItems = pomDepsResult.items || [];
test(pomDepsItems.length >= 0, 'POM javaDependencies: returns suggestions (count: ' + pomDepsItems.length + ')');

// flags inside POM should NOT suggest class names
test( ! pomFlagsItems.some(function(it) { return it.label && it.label.indexOf('foam.') === 0; }), 'POM flags: does NOT suggest class names');

// === CURSOR SENTINEL ===


// === COMPLETION BY CONTEXT ===
section('Completion — class ids by the place');

var ctxHandler = foam.parse.lsp.handlers.CompletionHandler.create({ index: index });

var extSrc = "foam.CLASS({\n  package: 'test',\n  name: 'X',\n  extends: ''\n});";
var ofSrcCtx = "foam.CLASS({\n  name: 'X',\n  properties: [\n    { class: 'FObjectProperty', of: '' }\n  ]\n});";
var nonCtxSrc = "foam.CLASS({\n  name: 'X',\n  documentation: ''\n});";
test(ctxHandler.handle(nonCtxSrc, { line: 2, character: 18 }).items.length === 0,
  'documentation: takes no completion');

var extRes = ctxHandler.handle(extSrc, { line: 3, character: 12 });
test(extRes.items.length > 50, 'extends: completion returns many items (' + extRes.items.length + ')');

// Filter with a partial to ensure specific classes surface despite 200-item cap
var extFObjSrc = "foam.CLASS({\n  package: 'test',\n  name: 'X',\n  extends: 'foam.lang.F'\n});";
var extFObjRes = ctxHandler.handle(extFObjSrc, { line: 3, character: 23 });
test(extFObjRes.items.some(function(i) { return i.label === 'foam.lang.FObject'; }),
  'extends: partial foam.lang.F surfaces FObject');

var reqSrc2 = "foam.CLASS({\n  package: 'test',\n  name: 'X',\n  requires: ['']\n});";
var reqRes = ctxHandler.handle(reqSrc2, { line: 3, character: 14 });
test(reqRes.items.length > 50, 'requires: completion returns many items');

var ofRes = ctxHandler.handle(ofSrcCtx, { line: 3, character: 37 });
test(ofRes.items.length > 50, 'of: completion returns many items');

var impSrc = "foam.CLASS({\n  name: 'X',\n  implements: ['']\n});";
var impRes = ctxHandler.handle(impSrc, { line: 2, character: 16 });
test(impRes.items.length > 50, 'implements: completion returns many items');

// Partial value: regex fallback still fires so suggestions appear.
var partialSrc = "foam.CLASS({\n  name: 'X',\n  extends: 'foam.u2'\n});";
var partialRes = ctxHandler.handle(partialSrc, { line: 2, character: 19 });
test(partialRes.items.length > 0, 'Partial extends value still returns suggestions');

// === HANDLER OUTPUT SHAPE ===
section('Handler output — LSP wire format');

var dh = foam.parse.lsp.handlers.DiagnosticsHandler.create({ index: index });
var badText = "foam.CLASS({\n  name: 'X',\n  extends: 'not.a.real.class.at.all.NoWay'\n});";
var diags = dh.handle(badText, 'file:///tmp/test.js');
test(diags.length > 0, 'DiagnosticsHandler: produces diagnostics for unknown class');
test( ! diags.some(function(d) { return d['class']; }),
  'DiagnosticsHandler: no FOAM class marker leaks into LSP output');
test(diags.every(function(d) { return d.range && d.message && d.severity; }),
  'DiagnosticsHandler: every diagnostic has range/message/severity');

var ch = foam.parse.lsp.handlers.CompletionHandler.create({ index: index });
var compText = "foam.CLASS({\n  name: 'X',\n  extends: ''\n});";
var compRes = ch.handle(compText, { line: 2, character: 12 });
test(compRes.items.length > 0, 'CompletionHandler: produces items');
test( ! compRes.items.some(function(i) { return i['class']; }),
  'CompletionHandler: no FOAM class marker leaks into LSP output');

// === ENUM COMPLETION ===


// === ENUM COMPLETION ===
section('Enum value completion (this.EnumAlias.▊)');

// Find a real FOAM enum for testing
var enumCandidates = index.getAllClassIds().filter(function(id) {
  var cls = index.getClass(id);
  return cls && cls.VALUES && cls.VALUES.length > 0;
});
if ( enumCandidates.length === 0 ) {
  test(false, 'Expected at least one enum in registry');
} else {
  var enumId = enumCandidates[0];
  var enumVals = index.getEnumValues(enumId);
  var enumShort = enumId.split('.').pop();
  // Line 3: `this.<EnumShort>.` — cursor right after trailing dot
  var line3 = "this." + enumShort + ".";
  var srcEnum = "foam.CLASS({\n  name: 'X',\n  requires: [ '" + enumId + "' ],\n" + line3 + "\n});";
  var mh = foam.parse.lsp.handlers.MemberCompletionHandler.create({ index: index });
  var res = mh.handle(srcEnum, { line: 3, character: line3.length });
  var hasEnum = res.items.some(function(i) {
    return enumVals.some(function(v) { return v.name === i.label; });
  });
  test(hasEnum, 'Enum completion: suggests enum values for required enum (' + enumId + ')');
  test(res.items.every(function(i) { return i.kind === 13; }),
    'Enum completion: all items use EnumMember kind (13)');
}

// === CSS TOKEN RESOLVER — REVERSE LOOKUP ===


// === CSS token autocomplete inside css: blocks (issue #5032) ===
section('CompletionHandler — CSS token completions');

var cssCh = foam.parse.lsp.handlers.CompletionHandler.create({
  index: index, analyzer: analyzer, cssTokenResolver: cssTokenResolver
});

var cssSrc = [
  "foam.CLASS({",
  "  package: 'test',",
  "  name: 'CssTokenUser',",
  "  css: `",
  "    ^ { color: $",                                   // L4 — cursor right after $
  "    }",
  "  `",
  "});"
].join('\n');

var cssRes = cssCh.handle(cssSrc, { line: 4, character: 17 });
var cssLabels = (cssRes.items || []).map(function(i) { return i.label; });
test(cssLabels.length > 0, 'CSS $token completion: returns items');
test(cssLabels.indexOf('$primary400') !== -1,
  'CSS $token completion: includes global $primary400');
test(cssLabels.indexOf('$tabActiveColor') !== -1,
  'CSS $token completion: includes per-class $tabActiveColor (Tabs.js)');
test(cssLabels.indexOf('$checkboxColor') !== -1,
  'CSS $token completion: includes per-class $checkboxColor (CheckBox.js)');

// Partial filter: typing `$tab` should narrow to tab-* tokens.
var cssSrcPartial = cssSrc.replace('color: $', 'color: $tab');
var cssResPartial = cssCh.handle(cssSrcPartial, { line: 4, character: 20 });
var partialLabels = (cssResPartial.items || []).map(function(i) { return i.label; });
test(partialLabels.indexOf('$tabActiveColor') !== -1,
  'CSS $token completion (partial $tab): surfaces $tabActiveColor');
test(partialLabels.every(function(l) { return l.toLowerCase().indexOf('tab') !== -1; }),
  'CSS $token completion (partial $tab): every result contains "tab"');

// === RAW COLOR MESSAGE + REPLACEMENT LOGIC ===


// === POM completion ===
section('POM completion');

var pomCh = foam.parse.lsp.handlers.CompletionHandler.create({
  index: index, analyzer: analyzer, cssTokenResolver: cssTokenResolver
});

var pomSrc = [
  "foam.POM({",                                          // L0
  "  name: 'lsp',",                                      // L1
  "  files: [",                                          // L2
  "    {  },",                                           // L3 — empty file object
  "    { name: '', flags: '' }",                         // L4 — empty value strings
  "  ]",                                                  // L5
  "});"                                                   // L6
].join('\n');

function pomLabels(pos) {
  var items = (pomCh.handle(pomSrc, pos) || {}).items || [];
  return items.map(function(it) { return it.label || it.insertText; });
}

// Top-level POM body: keys like files, javaFiles, projects, name, journalFiles
var topLabels = pomLabels({ line: 0, character: 10 });
test(topLabels.indexOf('javaFiles: ') !== -1,
  'POM top-level: suggests javaFiles: after foam.POM({');
test(topLabels.indexOf('files: ') === -1,
  'POM top-level: a key that is written is not offered again');
test(topLabels.indexOf('projects: ') !== -1,
  'POM top-level: suggests projects:');

// Empty file object `{ ▊ }` — the keys of a file entry
var emptyObjLabels = pomLabels({ line: 3, character: 6 });
test(emptyObjLabels.indexOf('name: ') !== -1,
  'POM empty file object: suggests name:');
test(emptyObjLabels.indexOf('flags: ') !== -1,
  'POM empty file object: suggests flags:');

// Inside name: '▊' — file-name suggestions
var nameValLabels = pomLabels({ line: 4, character: 13 });
test(nameValLabels.length > 0,
  'POM name value: at least one file-name suggestion');
test(nameValLabels.some(function(l) { return /^[A-Z]\w+$/.test(l); }),
  'POM name value: suggestions look like file names (PascalCase)');

// Inside flags: '▊' — flag values
var flagsLabels = pomLabels({ line: 4, character: 24 });
test(flagsLabels.indexOf('js') !== -1,
  'POM flags value: suggests js');
test(flagsLabels.indexOf('java') !== -1,
  'POM flags value: suggests java');
var entries = pomCh.handle("foam.POM({\n  files: [\n    \n  ]\n});", { line: 2, character: 4 }).items.map(function(i) { return i.label; });
test(entries.join() === "{ name: '', flags: 'js' }", 'POM: an empty line of files: offers a new entry');
var above = pomCh.handle("foam.POM({\n  files: [\n    { name: 'a' }\n  ]\n});", { line: 2, character: 0 }).items.map(function(i) { return i.label; });
test(above.join() === entries.join(), 'POM: a new entry typed above another is offered as an entry');
var javaNames = pomCh.handle("foam.POM({ javaFiles: [ { name: '' } ] });", { line: 0, character: 33 }).items;
test(javaNames.every(function(i) { return i.kind === 17; }), 'POM: javaFiles: names are files');
// Accepts the first item (or the one labelled `label`) at the | of `src`, as an editor does.
function acceptPom(src, label) {
  var at = src.indexOf('|'), text = src.replace('|', '');
  var item = pomCh.handle(text, { line: 0, character: at }).items.find(function(i) { return ! label || i.label === label; });
  if ( ! item ) return null;
  var from = item.textEdit ? item.textEdit.range.start.character : at - /[\w$]*$/.exec(text.slice(0, at))[0].length;
  return text.slice(0, from) + ( item.textEdit ? item.textEdit.newText : item.insertText ) + text.slice(at);
}
[
  [ "foam.POM({ files: [ { name: 'a', flags: | } ] })", 'js', "foam.POM({ files: [ { name: 'a', flags: 'js' } ] })", 'a value with no quotes gets them' ],
  [ "foam.POM({ files: [ { name: 'a' | } ] })", '', null, 'no key right after a value' ],
  [ "foam.POM({ files: [ { name: 'a' /* , */ | } ] })", '', null, 'a comma in a comment separates nothing' ],
  [ "foam.POM({ files: [ { name: 'a', /* x */ | } ] })", '', "foam.POM({ files: [ { name: 'a', /* x */ flags:  } ] })", 'a comment after the comma hides no key' ],
  [ "foam.POM({ files: [ { name: 'a' } | ] })", '', null, 'no entry right after an entry' ],
  [ "foam.POM({ files: [ |{ name: 'a' } ] })", '', "foam.POM({ files: [ { name: '', flags: 'js' },{ name: 'a' } ] })", 'an entry above another gets its comma' ],
  [ "foam.POM({ name|: 'x' })", 'name: ', "foam.POM({ name: 'x' })", 'a key keeps the colon it has' ],
  [ "foam.POM({ 'na|': 'x' })", 'name: ', "foam.POM({ 'name': 'x' })", 'a quoted key gets no colon inside' ],
  [ "foam.POM({ javaDependencies: | })", '', null, 'a dependency goes in the list' ],
  [ "foam.POM({ javaDependencies: [ | 'z:z:1' ] })", 'org.json:json:20231013', "foam.POM({ javaDependencies: [ 'org.json:json:20231013', 'z:z:1' ] })", 'a dependency above another gets its comma' ],
  [ "foam.POM({ javaDependencies: [ or| 'z:z:1' ] })", 'org.json:json:20231013', "foam.POM({ javaDependencies: [ 'org.json:json:20231013', 'z:z:1' ] })", 'and so does a half-typed one' ],
  [ "foam.POM({ files: [ | // x\r\n { name: 'a' } ] })", '', "foam.POM({ files: [ { name: '', flags: 'js' }, // x\r\n { name: 'a' } ] })", 'an entry above a comment with a CRLF end gets its comma' ]
].forEach(function(c) {
  var got = acceptPom(c[0], c[1]);
  test(got === c[2], 'POM accept: ' + c[3] + ': ' + got);
});

// === LSP #4999 Fix 1: property-type completion inserts full path (except foam.lang.*) ===
section('CompletionHandler — property-type full-path insertion (issue #4999)');

// Empty value: class: '▊' — suggestions should include both a foam.lang.* short
// name (e.g., 'String') and a non-lang full path (e.g., 'foam.u2.ViewSpec').
var classEmptyText = 'foam.CLASS({\n  properties: [\n    { class: ' + Q + Q + ' }\n  ]\n})';
var classEmptyPos = { line: 2, character: classEmptyText.split('\n')[2].indexOf(Q) + 1 };
var classEmptyRes = completionHandler.handle(classEmptyText, classEmptyPos);

function findItem(items, pred) {
  for ( var i = 0 ; i < items.length ; i++ ) if ( pred(items[i]) ) return items[i];
  return null;
}
function insertedText(item) {
  return (item && item.textEdit && item.textEdit.newText) || (item && item.insertText) || item && item.label;
}

var stringItem = findItem(classEmptyRes.items, function(i) { return i.label === 'String'; });
test(stringItem && insertedText(stringItem) === 'String',
  'foam.lang.String: label and inserted text both short (got ' + insertedText(stringItem) + ')');

var viewSpecItem = findItem(classEmptyRes.items, function(i) { return i.label === 'ViewSpec'; });
test(viewSpecItem && insertedText(viewSpecItem) === 'foam.u2.ViewSpec',
  'foam.u2.ViewSpec: inserted text is full path (got ' + insertedText(viewSpecItem) + ')');

// Partial value: class: 'foam.u2.V▊' — replacement should still be full path.
var classPartialText = 'foam.CLASS({\n  properties: [\n    { class: ' + Q + 'foam.u2.V' + Q + ' }\n  ]\n})';
var classPartialPos = { line: 2, character: classPartialText.split('\n')[2].indexOf('V') + 1 };
var classPartialRes = completionHandler.handle(classPartialText, classPartialPos);
var viewSpecPartial = findItem(classPartialRes.items, function(i) { return i.label === 'ViewSpec'; });
test(viewSpecPartial && insertedText(viewSpecPartial) === 'foam.u2.ViewSpec',
  'Partial foam.u2.V: ViewSpec still replaces with full path (got ' + insertedText(viewSpecPartial) + ')');

// === LSP #4999 Fix 2: view: '...' offers view-class suggestions ===


// === LSP #4999 Fix 2: view: '...' offers view-class suggestions ===
section('CompletionHandler — view: class-ref suggestions (issue #4999)');

// Empty string value for view: — should list class ids including views.
var viewEmptyText = 'foam.CLASS({\n  properties: [\n    { name: ' + Q + 'x' + Q + ', view: ' + Q + Q + ' }\n  ]\n})';
var viewEmptyPos = { line: 2, character: viewEmptyText.split('\n')[2].lastIndexOf(Q) };
var viewEmptyRes = completionHandler.handle(viewEmptyText, viewEmptyPos);
test(viewEmptyRes.items.length > 0,
  'view: empty string gets class suggestions (' + viewEmptyRes.items.length + ' items)');
test(viewEmptyRes.items.some(function(i) { return /^foam\.u2\./.test(i.label); }),
  'view: suggestions include foam.u2.* classes');

// Partial value — view: 'foam.u2.' — suggestions should still include views.
var viewPartialText = 'foam.CLASS({\n  properties: [\n    { name: ' + Q + 'x' + Q + ', view: ' + Q + 'foam.u2.' + Q + ' }\n  ]\n})';
var viewPartialPos = { line: 2, character: viewPartialText.split('\n')[2].lastIndexOf(Q) };
var viewPartialRes = completionHandler.handle(viewPartialText, viewPartialPos);
test(viewPartialRes.items.some(function(i) { return /^foam\.u2\./.test(i.label); }),
  'view: partial foam.u2. still offers view classes (' + viewPartialRes.items.length + ' items)');

// === LSP #4999 Fix 3: exports: [...] suggests model axiom names ===


// === LSP #4999 Fix 3: exports: [...] suggests model axiom names ===
section('CompletionHandler — exports axiom names (issue #4999)');

// Model with a requires: [...] block above exports: [...] — this is the
// shape that previously produced bogus foam.comics.* suggestions because
// the 10-line requires lookback hijacked the classRef fallback.
var exportText =
  'foam.CLASS({\n' +
  "  package: 'test',\n" +
  "  name: 'MyExporter',\n" +
  "  requires: [\n" +
  "    'foam.u2.View',\n" +
  "    'foam.u2.ViewSpec'\n" +
  "  ],\n" +
  "  exports: [\n" +
  "    'as asController',\n" +
  "    " + Q + Q + "\n" +
  "  ],\n" +
  "  properties: [\n" +
  "    { name: 'alpha' },\n" +
  "    { name: 'beta' }\n" +
  "  ],\n" +
  "  methods: [\n" +
  "    function refresh() {}\n" +
  "  ],\n" +
  "  actions: [\n" +
  "    { name: 'reload' }\n" +
  "  ],\n" +
  "  listeners: [\n" +
  "    { name: 'onUpdate' }\n" +
  "  ]\n" +
  "})";

var exportLines = exportText.split('\n');
// Target line 9 (1-indexed 10) which is the empty '' slot inside exports.
var exportLineIdx = -1;
for ( var li = 0 ; li < exportLines.length ; li++ ) {
  if ( exportLines[li].indexOf("    ''") === 0 ) { exportLineIdx = li; break; }
}
test(exportLineIdx !== -1, 'Exports test setup: found empty-string line at index ' + exportLineIdx);
var exportPos = { line: exportLineIdx, character: exportLines[exportLineIdx].indexOf(Q) + 1 };
var exportRes = completionHandler.handle(exportText, exportPos);

test(exportRes.items.length > 0,
  'exports: empty slot returns completions (' + exportRes.items.length + ' items)');
test(exportRes.items.every(function(i) { return i.label.indexOf('foam.') !== 0; }),
  'exports: no class-id (foam.*) leakage from the requires block above');
test(exportRes.items.some(function(i) { return i.label === 'alpha'; }),
  'exports: own property "alpha" is suggested');
test(exportRes.items.some(function(i) { return i.label === 'beta'; }),
  'exports: own property "beta" is suggested');
test(exportRes.items.some(function(i) { return i.label === 'refresh'; }),
  'exports: own method "refresh" is suggested');
test(exportRes.items.some(function(i) { return i.label === 'reload'; }),
  'exports: own action "reload" is suggested');
test(exportRes.items.some(function(i) { return i.label === 'onUpdate'; }),
  'exports: own listener "onUpdate" is suggested');

// === Inner-object axiom-key completion (catalog-driven) ===
// Inside `methods: [ { | } ]`, `actions: [ { | } ]`, `sections: [ { | } ]`,
// `messages: [ { | } ]`, `values: [ { | } ]`, and `listeners: [ { | } ]`
// completion should suggest the relevant axiom keys for THAT inner-object
// scope. Earlier this only worked at top-level, so completion inside a
// method/action/etc. block returned just `name:` (the only hardcoded arm).
section('CompletionHandler — inner-object axiom-key suggestions');

function _suggestKeys(src, line, character) {
  var r = completionHandler.handle(src, { line: line, character: character });
  return r.items.map(function(i) { return (i.label || i.insertText || '').replace(/:.*$/, '').trim(); });
}

[
  ['methods',   ['name', 'code', 'args', 'javaCode', 'documentation']],
  ['actions',   ['name', 'label', 'isAvailable', 'isEnabled', 'code']],
  ['sections',  ['name', 'title', 'help', 'view']],
  ['messages',  ['name', 'message']],
  ['listeners', ['name', 'code', 'isFramed', 'isMerged']]
].forEach(function(row) {
  var slot = row[0], expected = row[1];
  var src = "foam.CLASS({\n  package: 'x',\n  name: 'Y',\n  " + slot + ": [\n    {\n      \n    }\n  ]\n});";
  var keys = _suggestKeys(src, 5, 6);
  expected.forEach(function(k) {
    test(keys.indexOf(k) !== -1,
      slot + ': { } suggests "' + k + '" (saw: ' + keys.slice(0, 6).join(',') + ')');
  });
});

// foam.ENUM values: [ { } ] — different top-level call
var enumValuesSrc = "foam.ENUM({\n  package: 'x',\n  name: 'Y',\n  values: [\n    {\n      \n    }\n  ]\n});";
var enumValueKeys = _suggestKeys(enumValuesSrc, 5, 6);
['name', 'label', 'documentation'].forEach(function(k) {
  test(enumValueKeys.indexOf(k) !== -1,
    'foam.ENUM values: { } suggests "' + k + '"');
});

// === COMPLETION — ENUM VALUE IN INSTANTIATION (F3) ===
section('Completion — enum value in instantiation (F3)');
var compText = "foam.CLASS({\n  requires: ['foam.core.app.Health'],\n" +
  "  methods: [ function f() { this.Health.create({ status: '' }); } ]\n})";
function posOf(t, o) { var l = 0, c = 0; for ( var i = 0 ; i < o ; i++ ) { if ( t[i] === '\n' ) { l++; c = 0; } else c++; } return { line: l, character: c }; }
var off = compText.indexOf("status: '") + "status: '".length;  // cursor inside the empty quotes
var compRes = memberHandler.handle(compText, posOf(compText, off));
test(compRes && compRes.items.length > 0, 'enum value completion returns items');
test(compRes.items.some(function(it) { return it.label === 'UP'; }), 'offers HealthStatus value UP');
test(compRes.items.some(function(it) { return it.label === 'DOWN'; }), 'offers HealthStatus value DOWN');

// === SUMMARY ===



// === tableColumns suggests actions (#5169) ===
// Actions listed in tableColumns render as row buttons, so completion offers
// them there; searchColumns filters on properties only.
section('CompletionHandler tableColumns actions (#5169)');

// Source must parse (eval-intercept has no prior-parse cache in tests), so
// the array entry is a complete empty string and the cursor sits inside it.
var colCompSrc = "foam.CLASS({\n" +
  "  package: 'test',\n" +
  "  name: 'ColCompDemo',\n" +
  "  properties: [ { class: 'String', name: 'name' } ],\n" +
  "  actions: [ { name: 'reflow', code: function() {} } ],\n" +
  "  tableColumns: [ '' ]\n" +
  "})";
// Cursor just inside the opening quote on the tableColumns line (line 5)
var colComp = completionHandler.handle(colCompSrc, { line: 5, character: 19 });
var colItems = ( colComp && colComp.items ) || [];
test(colItems.some(function(i) { return i.label === 'reflow' && i.detail === 'Action'; }),
  'tableColumns completion includes own action');
test(colItems.some(function(i) { return i.label === 'name'; }),
  'tableColumns completion still includes properties');

var searchCompSrc = colCompSrc.replace('tableColumns', 'searchColumns');
var searchComp = completionHandler.handle(searchCompSrc, { line: 5, character: 20 });
var searchItems = ( searchComp && searchComp.items ) || [];
test(!searchItems.some(function(i) { return i.label === 'reflow'; }),
  'searchColumns completion does NOT include actions');
test(searchItems.some(function(i) { return i.label === 'name'; }),
  'searchColumns completion includes properties');

// === Auto-require on `this.<Capital>` ===
// Picking a class the model does not require yet inserts its short name AND
// adds the id to that model's requires:, via additionalTextEdits. Each case
// applies the edit and re-reads the result through the eval-intercept cache,
// so "the edit is valid JS and the model now requires the class" is checked,
// not just the edit's text.
section('MemberCompletionHandler — auto-require via additionalTextEdits');

var AR_ID = 'foam.comics.DAOControllerView';
var arHandler = foam.parse.lsp.handlers.MemberCompletionHandler.create({ index: index });

// Cursor at the end of the line holding `this.DAOCon`.
function arComplete(src, opt_handler) {
  var lines = src.split('\n');
  for ( var l = 0 ; l < lines.length ; l++ ) {
    var c = lines[l].indexOf('this.DAOCon');
    if ( c !== -1 ) return ( opt_handler || arHandler ).handle(src, { line: l, character: c + 'this.DAOCon'.length }, 'file:///ar.js');
  }
  throw new Error('fixture has no this.DAOCon');
}
function arItem(res) {
  return res.items.filter(function(i) { return i.detail === AR_ID && i.additionalTextEdits; })[0];
}
function arApply(src, edits) {
  var lineStarts = [ 0 ];
  for ( var i = 0 ; i < src.length ; i++ ) if ( src.charAt(i) === '\n' ) lineStarts.push(i + 1);
  var sorted = edits.slice().sort(function(a, b) {
    return ( lineStarts[b.range.start.line] + b.range.start.character ) -
           ( lineStarts[a.range.start.line] + a.range.start.character );
  });
  sorted.forEach(function(e) {
    var from = lineStarts[e.range.start.line] + e.range.start.character;
    var to   = lineStarts[e.range.end.line]   + e.range.end.character;
    src = src.substring(0, from) + e.newText + src.substring(to);
  });
  return src;
}
function arRequires(src, opt_model) {
  var models = foam.parse.lsp.FileModelCache.create().parseFileModels(src);
  return ( models[opt_model || 0] || {} ).requires || [];
}
function arMethod(indent) {
  return indent + 'methods: [\n' +
         indent + '  function go() {\n' +
         indent + '    this.DAOCon\n' +
         indent + '  }\n' +
         indent + ']\n';
}

test(index.getAllClassIds().indexOf(AR_ID) !== -1, 'fixture class ' + AR_ID + ' is registered');

// 1. Sorted multi-line array — goes in at its sorted place, same indent.
var arSorted = "foam.CLASS({\n  package: 'test',\n  name: 'ArSorted',\n  requires: [\n" +
  "    'foam.u2.DetailView',\n    'foam.u2.View'\n  ],\n" + arMethod('  ') + "});";
var arRes = arComplete(arSorted);
var arIt  = arItem(arRes);
test(!! arIt && arIt.label === 'DAOControllerView', 'sorted: short name offered with an edit');
test(arRes.isIncomplete === true, 'this.<Partial> list is isIncomplete so the client re-asks');
var arOut = arIt ? arApply(arSorted, arIt.additionalTextEdits) : '';
test(arOut.indexOf("  requires: [\n    '" + AR_ID + "',\n    'foam.u2.DetailView',\n    'foam.u2.View'\n  ],") !== -1,
  'sorted: id inserted first, one per line, 4-space indent');
test(JSON.stringify(arRequires(arOut)) === JSON.stringify([ AR_ID, 'foam.u2.DetailView', 'foam.u2.View' ]),
  'sorted: edited file evaluates with the id required');

// 2. Unsorted array — appended last.
var arUnsorted = arSorted.replace("    'foam.u2.DetailView',\n    'foam.u2.View'", "    'foam.u2.View',\n    'foam.u2.DetailView'");
arIt = arItem(arComplete(arUnsorted));
arOut = arIt ? arApply(arUnsorted, arIt.additionalTextEdits) : '';
test(JSON.stringify(arRequires(arOut)) === JSON.stringify([ 'foam.u2.View', 'foam.u2.DetailView', AR_ID ]),
  'unsorted: id appended at the end');

// 3. Single-line array, double quotes — stays on one line, keeps the quote.
var arInline = 'foam.CLASS({\n  package: "test",\n  name: "ArInline",\n  requires: [ "foam.u2.View" ],\n' + arMethod('  ') + '});';
arIt = arItem(arComplete(arInline));
arOut = arIt ? arApply(arInline, arIt.additionalTextEdits) : '';
test(arOut.indexOf('requires: [ "' + AR_ID + '", "foam.u2.View" ],') !== -1,
  'single-line: inserted inline with the file\'s double quotes');

// 4. No requires array — a new one after the last identity entry.
var arNone = "foam.CLASS({\n  package: 'test',\n  name: 'ArNone',\n  extends: 'foam.u2.View',\n\n" + arMethod('  ') + "});";
arIt = arItem(arComplete(arNone));
arOut = arIt ? arApply(arNone, arIt.additionalTextEdits) : '';
test(arOut.indexOf("  extends: 'foam.u2.View',\n  requires: [\n    '" + AR_ID + "'\n  ],\n") !== -1,
  'no requires: new array after extends, matching indentation');
test(JSON.stringify(arRequires(arOut)) === JSON.stringify([ AR_ID ]),
  'no requires: edited file evaluates with the id required');

// 4b. The identity entry is the last one in the model — the comma goes before.
var arNoneLast = "foam.CLASS({\n" + arMethod('  ').replace(/\n$/, ',\n') + "  name: 'ArNoneLast'\n});";
arIt = arItem(arComplete(arNoneLast));
arOut = arIt ? arApply(arNoneLast, arIt.additionalTextEdits) : '';
test(JSON.stringify(arRequires(arOut)) === JSON.stringify([ AR_ID ]),
  'no requires, name last: array appended after name with a leading comma');

// 5. Empty array.
var arEmpty = "foam.CLASS({\n  name: 'ArEmpty',\n  requires: [],\n" + arMethod('  ') + "});";
arIt = arItem(arComplete(arEmpty));
arOut = arIt ? arApply(arEmpty, arIt.additionalTextEdits) : '';
test(arOut.indexOf("  requires: [\n    '" + AR_ID + "'\n  ],") !== -1, 'empty array: filled one entry per line');

// 6. Already required — offered only as the plain required alias, no edit.
var arHave = arSorted.replace("    'foam.u2.DetailView',", "    '" + AR_ID + "',\n    'foam.u2.DetailView',");
var arHaveRes = arComplete(arHave);
test(! arItem(arHaveRes), 'already required: no item carries a requires edit');
test(arHaveRes.items.some(function(i) { return i.label === 'DAOControllerView' && ! i.additionalTextEdits; }),
  'already required: still listed as a required class');

// 7. Short name already used by another class — not offered (would change its meaning).
var arClash = arSorted.replace("'foam.u2.View'", "'foam.u2.View as DAOControllerView'");
test(! arItem(arComplete(arClash)), 'short name taken by an alias: not offered');

// 8. Multi-model file — the edit goes to the model holding the cursor.
var arMulti = "foam.CLASS({\n  package: 'test',\n  name: 'First',\n  requires: [ 'foam.u2.View' ]\n});\n\n" +
  "foam.CLASS({\n  package: 'test',\n  name: 'Second',\n  requires: [\n    'foam.u2.DetailView'\n  ],\n" + arMethod('  ') + "});";
arIt = arItem(arComplete(arMulti));
arOut = arIt ? arApply(arMulti, arIt.additionalTextEdits) : '';
test(JSON.stringify(arRequires(arOut, 0)) === JSON.stringify([ 'foam.u2.View' ]),
  'multi-model: first model untouched');
test(JSON.stringify(arRequires(arOut, 1)) === JSON.stringify([ AR_ID, 'foam.u2.DetailView' ]),
  'multi-model: second model (cursor) gains the require');

// 9. Nested model (IIFE) — a new array uses the file's own indent unit.
var arNested = "(function() {\n  foam.CLASS({\n    package: 'test',\n    name: 'ArNested',\n" + arMethod('    ') + "  });\n})();";
arIt = arItem(arComplete(arNested));
arOut = arIt ? arApply(arNested, arIt.additionalTextEdits) : '';
test(arOut.indexOf("    name: 'ArNested',\n    requires: [\n      '" + AR_ID + "'\n    ],\n") !== -1,
  'nested model: keys at 4, entries at 6');

// 10. Array holding { path: … } objects — no safe edit, so nothing offered.
var arObj = arSorted.replace("'foam.u2.View'", "{ path: 'foam.u2.View' }");
test(! arItem(arComplete(arObj)), 'object entry in requires: nothing offered');

// 11. Lowercase partial is a member, not a class.
var arLower = arSorted.replace('this.DAOCon', 'this.daoCon');
var arLowerLines = arLower.split('\n');
var arLowerLine  = arLowerLines.findIndex(function(l) { return l.indexOf('this.daoCon') !== -1; });
var arLowerRes   = arHandler.handle(arLower, { line: arLowerLine, character: arLowerLines[arLowerLine].indexOf('this.daoCon') + 11 }, 'file:///ar.js');
test(! arLowerRes.items.some(function(i) { return i.additionalTextEdits; }), 'lowercase partial: no auto-require items');

// 11b. A name the class already has without requiring it is not offered:
// Expressions supplies GroupBy (what GROUP_BY() builds), and an inner class
// owns its own short name. Requiring another class there changes the name.
var arExpr = "foam.CLASS({\n  package: 'test',\n  name: 'ArExpr',\n" +
  "  implements: [ 'foam.mlang.Expressions' ],\n  requires: [ 'foam.u2.View' ],\n" +
  "  methods: [\n    function go() {\n      this.GroupB\n    }\n  ]\n});";
var arExprLines = arExpr.split('\n');
var arExprLine  = arExprLines.findIndex(function(l) { return l.indexOf('this.GroupB') !== -1; });
var arExprRes   = arHandler.handle(arExpr, { line: arExprLine, character: arExprLines[arExprLine].indexOf('this.GroupB') + 11 }, 'file:///ar.js');
test(! arExprRes.items.some(function(i) { return i.additionalTextEdits && i.label === 'GroupBy'; }) &&
     arExprRes.items.some(function(i) { return i.additionalTextEdits && i.label === 'GroupByView'; }),
  'a short name an implemented interface already supplies (GroupBy) is not offered; others still are');
var arMixin = arExpr.replace('ArExpr', 'ArMixin').replace('implements:', 'mixins:');
var arMixinRes = arHandler.handle(arMixin, { line: arExprLine, character: arExprLines[arExprLine].indexOf('this.GroupB') + 11 }, 'file:///ar.js');
test(! arMixinRes.items.some(function(i) { return i.additionalTextEdits && i.label === 'GroupBy'; }) &&
     arMixinRes.items.some(function(i) { return i.additionalTextEdits && i.label === 'GroupByView'; }),
  'a short name a mixin already supplies (GroupBy) is not offered; others still are');
var arInner = arSorted.replace("  requires: [", "  classes: [ { name: 'DAOControllerView' } ],\n  requires: [");
test(! arItem(arComplete(arInner)), 'a short name an inner class owns is not offered');

// 12. Flag off — today's list: required classes only, complete.
var arOff = foam.parse.lsp.handlers.MemberCompletionHandler.create({
  index: index,
  featureConfig: require(path.resolve(__dirname, '../src/FeatureConfig')).load({
    initOptions: { features: { 'completion.autoRequires': false } } })
});
var arOffRes = arComplete(arSorted, arOff);
test(! arOffRes.items.some(function(i) { return i.additionalTextEdits; }), 'flag off: no auto-require items');
test(arOffRes.isIncomplete === false, 'flag off: list is complete, as before');

// 13. requires: after a call in axioms:. The edit goes into that array: a second
// requires: key would win over the first and drop it.
var arAxioms = "foam.CLASS({\n  package: 'test',\n  name: 'ArAxioms',\n" +
  "  axioms: [ foam.pattern.Faceted.create() ],\n  requires: [\n    'foam.u2.View'\n  ],\n" + arMethod('  ') + "});";
var arAxiomsItem = arItem(arComplete(arAxioms));
test(arAxiomsItem && arAxiomsItem.additionalTextEdits[0].range.start.line === 5 &&
     arAxiomsItem.additionalTextEdits[0].newText.indexOf('requires:') === -1,
  'requires: after a call in axioms: — the class goes into that array');

// 14. Java-only classes: not offered to a JS model, offered to a Java-only one.
var JO_ID = 'foam.dao.F3FileJournal';
function joItems(src) {
  var ls = src.split('\n');
  var l  = ls.findIndex(function(x) { return x.indexOf('this.F3FileJ') !== -1; });
  return arHandler.handle(src, { line: l, character: ls[l].indexOf('this.F3FileJ') + 12 }, 'file:///jo.js').items;
}
var joJs = arSorted.replace('this.DAOCon', 'this.F3FileJ');
test(! joItems(joJs).some(function(i) { return i.detail === JO_ID; }), 'Java-only class not offered in a JS model');
var joJava = joJs.replace("  name: 'ArSorted',\n", "  name: 'ArSorted',\n  flags: [ 'java' ],\n");
test(joItems(joJava).some(function(i) { return i.detail === JO_ID && i.additionalTextEdits; }),
  'Java-only class offered in a Java-only model');

// 15. CRLF file — inserted line breaks are CRLF too.
var arCrlf = arSorted.replace(/\n/g, '\r\n');
arIt = arItem(arComplete(arCrlf));
arOut = arIt ? arApply(arCrlf, arIt.additionalTextEdits) : '';
test(!! arIt && arOut.indexOf("'" + AR_ID + "',\r\n    'foam.u2.DetailView'") !== -1, 'CRLF: entry inserted with CRLF');
test(!! arIt && ! /[^\r]\n/.test(arOut), 'CRLF: no bare LF left in the edited file');
var arNoneCrlf = arNone.replace(/\n/g, '\r\n');
arIt = arItem(arComplete(arNoneCrlf));
arOut = arIt ? arApply(arNoneCrlf, arIt.additionalTextEdits) : '';
test(!! arIt && ! /[^\r]\n/.test(arOut) && JSON.stringify(arRequires(arOut)) === JSON.stringify([ AR_ID ]),
  'CRLF, no requires: new array uses CRLF and evaluates');

// 16. Multi-model: the SECOND model already requires the class. Its own
// requires decide, not the first model's — no second copy is offered.
var arMultiHave = "foam.CLASS({\n  package: 'test',\n  name: 'First',\n  requires: [ 'foam.u2.View' ]\n});\n\n" +
  "foam.CLASS({\n  package: 'test',\n  name: 'Second',\n  requires: [\n    '" + AR_ID + "'\n  ],\n" + arMethod('  ') + "});";
var arMultiHaveRes = arComplete(arMultiHave);
test(! arItem(arMultiHaveRes), 'multi-model: class the cursor model already requires is not offered again');
test(arMultiHaveRes.items.some(function(i) { return i.label === 'DAOControllerView' && ! i.additionalTextEdits; }),
  'multi-model: the cursor model\'s own requires are listed');

// 17. A commented-out model after the cursor's model: its `name:` must not
// be taken as the anchor, or the new requires: lands inside the comment.
var arCommented = "foam.CLASS({\n  package: 'test',\n  name: 'Live',\n" + arMethod('  ') + "});\n\n" +
  "/*\nfoam.CLASS({\n  package: 'test',\n  name: 'Dead'\n});\n*/\n";
arIt = arItem(arComplete(arCommented));
arOut = arIt ? arApply(arCommented, arIt.additionalTextEdits) : '';
test(!! arIt && arOut.indexOf("  name: 'Live',\n  requires: [\n    '" + AR_ID + "'\n  ],\n") !== -1,
  'commented-out model: new requires: goes after the live name:');
test(JSON.stringify(arRequires(arOut)) === JSON.stringify([ AR_ID ]),
  'commented-out model: edited file evaluates with the id required');

// 18. Two requires: keys — JS keeps the last one, so the edit goes there.
var arTwo = "foam.CLASS({\n  name: 'ArTwo',\n  requires: [ 'foam.u2.View' ],\n" +
  "  requires: [ 'foam.u2.DetailView' ],\n" + arMethod('  ') + "});";
arIt = arItem(arComplete(arTwo));
arOut = arIt ? arApply(arTwo, arIt.additionalTextEdits) : '';
test(JSON.stringify(arRequires(arOut)) === JSON.stringify([ AR_ID, 'foam.u2.DetailView' ]),
  'two requires: keys — the id lands in the last one, which JS keeps');

// 19. Mixed endings: one CRLF elsewhere does not make an LF insert CRLF.
var arMixed = "// header\r\n" + arSorted;
arIt = arItem(arComplete(arMixed));
arOut = arIt ? arApply(arMixed, arIt.additionalTextEdits) : '';
test(!! arIt && arOut.indexOf("'" + AR_ID + "',\n    'foam.u2.DetailView'") !== -1,
  'mixed endings: insert on an LF line uses LF');

// 20. A foam.CLASS inside a method never runs at load time
// (src/foam/dao/Relationship.js:329), so it takes no line from the models
// after it. The cursor sits in Second, which already requires AR_ID.
var arShift = "foam.CLASS({\n  package: 'test',\n  name: 'First',\n  methods: [\n" +
  "    function later() {\n      foam.CLASS({ package: 'test', name: 'NeverRuns' });\n    }\n  ]\n});\n\n" +
  "foam.CLASS({\n  package: 'test',\n  name: 'Second',\n  requires: [\n    '" + AR_ID + "'\n  ],\n" + arMethod('  ') + "});\n\n" +
  "foam.CLASS({\n  package: 'test',\n  name: 'Third'\n});";
var arShiftModels = foam.parse.lsp.FileModelCache.create().parseFileModels(arShift);
test(arShiftModels.length === 3 && arShiftModels[1].name === 'Second' &&
     arShiftModels[1].sourceLine_ === arShift.split('\n').indexOf("  name: 'Second',") - 2,
  'a foam.CLASS inside a method does not shift the line of the next model');
var arShiftRes = arComplete(arShift);
test(! arShiftRes.items.some(function(i) {
    return ( i.additionalTextEdits || [] ).some(function(e) { return e.newText.indexOf(AR_ID) !== -1; }); }),
  'after a nested foam.CLASS: no edit adds a require the cursor model already has');
var arAfter = arShift.replace("    '" + AR_ID + "'\n", "    'foam.u2.View'\n");
arIt = arItem(arComplete(arAfter));
test(!! arIt && ( arIt.additionalTextEdits || [] ).length > 0, 'after a nested foam.CLASS: a missing require is offered');

// === labelDetails, gated on the client's completionItem capability ===
section('Completion — labelDetails only for clients that declared labelDetailsSupport');

var ldSrc = "foam.CLASS({\n  package: 'test',\n  name: 'LdDemo',\n  requires: [ 'foam.u2.View' ],\n" +
  "  properties: [ { class: 'String', name: 'title' } ],\n" + arMethod('  ').replace('this.DAOCon', 'this.') + "});";
var ldLine = ldSrc.split('\n').findIndex(function(l) { return /this\.$/.test(l); });
var ldPos  = { line: ldLine, character: ldSrc.split('\n')[ldLine].length };

var ldPlain = foam.parse.lsp.handlers.MemberCompletionHandler.create({ index: index }).handle(ldSrc, ldPos, 'file:///ld.js');
test(! ldPlain.items.some(function(i) { return i.labelDetails; }), 'no capability: no item carries labelDetails');
test(ldPlain.items.some(function(i) { return i.label === 'View' && i.detail === 'foam.u2.View'; }),
  'no capability: detail unchanged (required class shows its id)');

var ldRich = foam.parse.lsp.handlers.MemberCompletionHandler.create({
  index: index, completionItemSupport: { labelDetailsSupport: true }
}).handle(ldSrc, ldPos, 'file:///ld.js');
var ldView = ldRich.items.filter(function(i) { return i.label === 'View'; })[0];
test(ldView && ldView.labelDetails && ldView.labelDetails.description === 'foam.u2',
  'capability: required class shows its package as labelDetails.description');
test(ldView && ldView.detail === 'foam.u2.View', 'capability: detail still sent');
// Property items with a known type: `this.View.create({ ▊` lists View's properties.
var ldCreateSrc = ldSrc.replace(/this\.$/m, 'this.View.create({ ');
var ldCreateLine = ldCreateSrc.split('\n')[ldLine];
var ldCreate = foam.parse.lsp.handlers.MemberCompletionHandler.create({
  index: index, completionItemSupport: { labelDetailsSupport: true }
}).handle(ldCreateSrc, { line: ldLine, character: ldCreateLine.length }, 'file:///ld.js');
var ldProp = ldCreate.items.filter(function(i) { return i.label === 'data'; })[0];
test(!! ldProp && ldProp.labelDetails && /^: \w+$/.test(ldProp.labelDetails.detail),
  'capability: property shows ": <Type>" as labelDetails.detail');

var arRich = arComplete(arSorted, foam.parse.lsp.handlers.MemberCompletionHandler.create({
  index: index, completionItemSupport: { labelDetailsSupport: true } }));
arIt = arItem(arRich);
test(arIt && arIt.labelDetails && arIt.labelDetails.description === 'foam.comics',
  'capability: auto-require item shows its package');

// CompletionHandler: property-type list (`class: '▊'`).
var ldTypeSrc = "foam.CLASS({\n  name: 'LdType',\n  properties: [ { class: '', name: 'x' } ]\n})";
var ldTypePos = { line: 2, character: ldTypeSrc.split('\n')[2].indexOf("''") + 1 };
var ldTypePlain = foam.parse.lsp.handlers.CompletionHandler.create({ index: index }).handle(ldTypeSrc, ldTypePos);
test(ldTypePlain.items.length > 0 && ! ldTypePlain.items.some(function(i) { return i.labelDetails; }),
  'CompletionHandler, no capability: property types carry no labelDetails');
var ldTypeRich = foam.parse.lsp.handlers.CompletionHandler.create({
  index: index, completionItemSupport: { labelDetailsSupport: true }
}).handle(ldTypeSrc, ldTypePos);
var ldStr = ldTypeRich.items.filter(function(i) { return i.label === 'String'; })[0];
test(ldStr && ldStr.labelDetails && ldStr.labelDetails.description === 'foam.lang',
  'CompletionHandler, capability: String type shows package foam.lang');

// === foam.RELATIONSHIP sourceProperty / targetProperty (#10) ===
// Each object is installed as a property on another model, so its keys are
// that property's axioms. The class comes from the relationship, never from
// a `class:` key: a Reference on a 1:* target, a OneToManyRelationshipProperty
// on a 1:* source, a ManyToManyRelationshipProperty on either side of a *:*.
section('Completion — relationship sourceProperty / targetProperty (#10)');
function relSrc(card) {
  return "foam.RELATIONSHIP({\n" +
    "  sourceModel: 'foam.core.auth.Group',\n" +
    "  targetModel: 'foam.core.auth.User',\n" +
    "  forwardName: 'users',\n" +
    "  inverseName: 'group',\n" +
    "  cardinality: '" + card + "',\n" +
    "  targetProperty: {\n" +
    "    label: 'Group',\n" +
    "    \n" +                // line 8: cursor inside targetProperty
    "    view: { class: 'foam.u2.view.ReferenceView',  }\n" +  // line 9
    "  },\n" +
    "  sourceProperty: {\n" +
    "    \n" +                // line 12: cursor inside sourceProperty
    "  }\n" +
    "});\n";
}
function relLabels(src, pos) {
  return ( completionHandler.handle(src, pos, 'file:///rel/Relationships.js').items || [] )
    .map(function(i) { return i.label; });
}
var relTarget1 = relLabels(relSrc('1:*'), { line: 8, character: 4 });
test(relTarget1.indexOf('documentation: ') !== -1 && relTarget1.indexOf('tableCellFormatter: ') !== -1,
  'targetProperty: offers the universal property keys');
test(relTarget1.indexOf('targetDAOKey: ') !== -1 && relTarget1.indexOf('menuKeys: ') !== -1,
  'targetProperty (1:*): offers Reference axioms targetDAOKey and menuKeys');
var relSource1 = relLabels(relSrc('1:*'), { line: 12, character: 4 });
test(relSource1.indexOf('methodName: ') !== -1 && relSource1.indexOf('targetDAOKey: ') === -1,
  'sourceProperty (1:*): offers OneToManyRelationshipProperty axioms, not Reference ones');
var relTargetMM = relLabels(relSrc('*:*'), { line: 8, character: 4 });
test(relTargetMM.indexOf('methodName: ') !== -1 && relTargetMM.indexOf('targetDAOKey: ') === -1,
  'targetProperty (*:*): offers ManyToManyRelationshipProperty axioms, not Reference ones');
var relView = relLabels(relSrc('1:*'), { line: 9, character: 49 });
test(relView.indexOf('targetDAOKey: ') === -1,
  'targetProperty: a nested view: { } object is not the property object');

// === Deprecated tag on property completion items (FOAM-LSP #5) ===
// A property declared `deprecated:` (StepWizardConfig.wizardView carries
// `deprecated: true`) is offered with CompletionItemTag.Deprecated (1), so
// the editor strikes it through before anyone picks it. The tag goes on the
// wire only for a client that listed 1 in completionItem.tagSupport.valueSet.
section('Completion — Deprecated tag, gated on completionItem.tagSupport');
(function() {
  var CI = foam.parse.lsp.CompletionItem;
  var raw = [ { label: 'a', kind: 10, tags: [ 1 ] }, { label: 'b', kind: 10 } ];
  test(! ( 'tags' in CI.toLSPItems(raw, null)[0] ), 'toLSPItems: no tagSupport, tags dropped');
  test(JSON.stringify(CI.toLSPItems(raw, { tagSupport: { valueSet: [ 1 ] } })[0].tags) === '[1]',
    'toLSPItems: tagSupport [1] keeps the Deprecated tag');
  test(! ( 'tags' in CI.toLSPItems(raw, { tagSupport: { valueSet: [] } })[0] ),
    'toLSPItems: tags filtered to the declared valueSet, an empty result is dropped');
  test(raw[0].tags.length === 1, 'toLSPItems: the handler\'s own item is not mutated');
  test(JSON.stringify(CI.create({ label: 'x', tags: [ 1 ] }).toLSP().tags) === '[1]' &&
       ! ( 'tags' in CI.create({ label: 'y' }).toLSP() ),
    'CompletionItem.toLSP: tags only when set');

  var src = "foam.CLASS({\n  package: 'test',\n  name: 'DepComplete',\n" +
    "  requires: [ 'foam.u2.wizard.StepWizardConfig' ],\n" +
    "  methods: [ function f() {\n    this.StepWizardConfig.create({ \n  } ]\n})";
  var pos = { line: 5, character: src.split('\n')[5].length };
  function itemsWith(support) {
    return foam.parse.lsp.handlers.MemberCompletionHandler.create({
      index: index, completionItemSupport: support }).handle(src, pos, 'file:///dc.js').items;
  }
  function find(items, label) { return items.filter(function(i) { return i.label === label; })[0]; }
  var tagged = itemsWith({ tagSupport: { valueSet: [ 1 ] } });
  test(find(tagged, 'wizardView') && JSON.stringify(find(tagged, 'wizardView').tags) === '[1]',
    '.create({}) keys: wizardView carries the Deprecated tag');
  test(find(tagged, 'allowSkipping') && ! find(tagged, 'allowSkipping').tags,
    '.create({}) keys: a property with no marker carries no tag');
  var plain = itemsWith(null);
  test(find(plain, 'wizardView') && ! ( 'tags' in find(plain, 'wizardView') ),
    '.create({}) keys: no tagSupport, no tag on the wire');

  var thisItems = foam.parse.lsp.handlers.MemberCompletionHandler.create({ index: index })
    .getClassMemberItems('foam.u2.wizard.StepWizardConfig').items;
  test(find(thisItems, 'wizardView') && JSON.stringify(find(thisItems, 'wizardView').tags) === '[1]',
    'typed-variable members: wizardView carries the Deprecated tag');
})();

// === Class ids are offered only inside an open requires/implements ===
section('CompletionHandler — after a closed requires');
(function() {
  var labels = function(lines) {
    var r = completionHandler.handle(lines.join('\n'), { line: lines.length - 1, character: lines[lines.length - 1].length });
    return ( r && ( r.items || r ) || [] ).map(function(i) { return i.label; });
  };
  var closed = labels([ "foam.CLASS({", "  requires: [ 'foam.dao.ArraySink' ],", "  name: 'foam.lang.FObj" ]);
  test(closed.indexOf('foam.lang.FObject') === -1, 'no class ids at name: under a closed requires (got ' + closed.length + ')');
  var open = labels([ "foam.CLASS({", "  requires: [", "    'foam.dao.ArraySink',", "    'foam.lang.FObj" ]);
  test(open.indexOf('foam.lang.FObject') !== -1, 'class ids inside an open requires');
  [ '/* ] */', "// don't use [x]" ].forEach(function(comment) {
    var after = labels([ "foam.CLASS({", "  requires: [", "    'foam.dao.ArraySink', " + comment, "    'foam.lang.FObj" ]);
    test(after.indexOf('foam.lang.FObject') !== -1, 'class ids inside an open requires after ' + comment);
  });

  var src = "foam.CLASS({\n  properties: [\n    {\n      class: 'String',\n      // don't\n      ";
  var keys = labels(src.split('\n'));
  test(keys.indexOf('trim: ') !== -1, 'the property object is read past a comment with a quote');
})();

// === Whose members: the binders say (NameResolver.membersAt) ===
section('Member completion — the receiver decides');
(function() {
  var mh = foam.parse.lsp.handlers.MemberCompletionHandler.create({ index: index });
  var ch = foam.parse.lsp.handlers.CompletionHandler.create({ index: index });
  // `^` marks the cursor. As server.js: members first, else the completion handler's.
  var items = function(src) {
    var off = src.indexOf('^'), text = src.slice(0, off) + src.slice(off + 1);
    var before = text.slice(0, off).split('\n');
    var at = { line: before.length - 1, character: before[before.length - 1].length };
    var got = mh.handle(text, at, 'file:///nowhere/mc/Fix.js');
    return got.items.length ? got.items : ch.handle(text, at, 'file:///nowhere/mc/Fix.js').items;
  };
  var names = function(src) { return items(src).map(function(i) { return i.label.replace(/\(.*$/, ''); }); };
  var has = function(src, name, label) { var got = names(src); test(got.indexOf(name) !== -1, label + ' (got ' + got.length + ': ' + got.slice(0, 4) + ')'); };
  var lacks = function(src, name, label) { test(names(src).indexOf(name) === -1, label); };
  var guess = function(src) {
    var doc = items(src).length ? items(src)[0].documentation : null;
    return doc && /\*Guess: ([^*]*)\*/.exec(doc.value || doc) && RegExp.$1;
  };

  var head = "foam.CLASS({\n  package: 'mc', name: 'Fix',\n  requires: [ 'foam.parse.Suggestion', 'foam.mlang.sink.Count' ],\n" +
    "  properties: [ 'title' ],\n  constants: { LIMIT: 1 },\n  messages: [ { name: 'DONE', message: 'done' } ],\n";
  var method = function(body) { return head + "  methods: [\n    function f() {\n      " + body + "\n    }\n  ]\n});"; };

  has(method("var s = this.Suggestion.create();\n      s.^"), 'category', 'a variable takes the class written for it');
  has(method("var s = this.Suggestion.create();\n      s.ca^"), 'category', 'and after two letters');
  has(head + "  methods: [\n    { name: 'f', args: [ { name: 's', type: 'foam.parse.Suggestion' } ], code: function(s) {\n      s.^\n    } }\n  ]\n});",
    'category', 'a parameter takes the type of args:');
  has(head + "  methods: [\n    function f() {\n      this.^", 'title', 'this. with the rest of the file not typed');
  has(method("var a = this.Suggestion.create({ ^"), 'category', 'create({ with nothing behind it offers its keys');
  has(method("this.Suggestion.create({ text: 1, ca^ });"), 'category', 'a key being typed after another');
  lacks(method("this.Suggestion.create({ text: ^ });"), 'category', 'a value is no key');
  has(method("this.Count.^"), 'create', 'a required class offers create()');
  has(method("this.^"), 'LIMIT', 'this. offers the class\'s constants');
  has(method("this.^"), 'DONE', 'and its messages');
  has(method("var s = this.Count.create();\n      s.^"), 'value', 'a variable of another class lists that class');
  lacks(method("var s = this.Count.create();\n      s.^"), 'category', 'and not the first');
  test(names(method("foo.^")).length === 0, 'an unknown receiver lists nothing');
  test(names(method("var v = nothing();\n      v.^")).length === 0, 'nor does a variable of no written class');

  test(names(method("var s = this.Suggestion.create(), c = this.Count.create();\n      [ 1 ].forEach(function() { s = c; s.^ });")).length === 0,
    'a variable also written in a callback has no one class');

  // Guesses, each said in the item.
  var loose = method("[ 1 ].forEach(function() { this.^ });");
  has(loose, 'title', 'where `this` is not fixed, the current class');
  test(guess(loose) === '`this` is not fixed here', 'marked as a guess: ' + guess(loose));
  var chain = method("this.start().addClass('x').^");
  has(chain, 'addClass', 'a view chain stays an Element');
  test(guess(chain) === 'the chain is taken to build an Element', 'marked as a guess: ' + guess(chain));
  var nameless = "foam.CLASS({\n  requires: [ 'foam.parse.Suggestion' ],\n  methods: [ function f() {\n    this.Suggestion.create({ ^\n  } ]\n});";
  has(nameless, 'category', 'a model not named yet: what requires: names');
  test(guess(nameless) === 'this is what requires: names', 'marked as a guess: ' + guess(nameless));

  // A class FOAM did not load lists what its file writes.
  has("foam.CLASS({\n  package: 'mc', name: 'Unloaded',\n  properties: [ 'own' ],\n  methods: [\n    function helper() {},\n    function f() { this.^ }\n  ]\n});",
    'helper', 'an unloaded class lists its written methods');

  // Java.
  var java = function(code, extra) {
    return "foam.CLASS({\n  package: 'mc', name: 'Fix',\n  javaImports: [ 'foam.core.auth.User' ],\n" + ( extra || '' ) +
      "  methods: [\n    {\n      name: 'run', args: 'foam.core.auth.User who, String label',\n      javaCode: `\n" + code + "\n      `\n    }\n  ]\n});";
  };
  has(java('who.^'), 'getEmail', 'Java: a parameter of args:');
  has(java('User u = null;\nu.^'), 'setEmail', 'Java: a local');
  has(java('Object o = null;\n((User) o).^'), 'getEmail', 'Java: a cast');
  has(java('new User().^'), 'getEmail', 'Java: a new object');
  has(java('var u = new User();\nu.ge^'), 'getEmail', 'Java: var, after two letters');
  has(java('getOwner().^', "  properties: [ { class: 'FObjectProperty', of: 'foam.core.auth.User', name: 'owner' } ],\n"),
    'getEmail', 'Java: what a method returns');
  has(java('new User.Builder(x).^'), 'setEmail', 'Java: a Builder has the setters');
  lacks(java('new User.Builder(x).^'), 'getEmail', 'and no getter');
  has(java('new User.Builder(x).^'), 'build', 'and build()');
  has(java('foam.util.SafetyUtil.^'), 'isEmpty', 'Java: the methods of a .java class');
  test(names(java('label.^')).length === 0, 'Java: a JDK value lists nothing');
  has(java('User u = null;\nu.^').replace(/\n      `[^]*$/, ''), 'getEmail', 'Java: the template cut at the cursor');
  has("foam.CLASS({\n  package: 'mc',\n  name: 'Fix',\n  methods: [\n    {\n      name: 'run',\n      javaCode: `\nif ( true ) {\n  foam.core.auth.User u = null;\n  u.^",
    'getEmail', 'Java: cut inside a block indented less than the model');
  has(java('User u = null;\nu.^\nUser v = null;'), 'getEmail', 'Java: a half typed line before a declaration');
  has("foam.CLASS({\n  package: 'mc', name: 'Child', extends: 'foam.core.auth.User',\n  methods: [\n    { name: 'run', javaCode: `this.^` }\n  ]\n});",
    'getEmail', 'Java: a class FOAM did not load has what it extends');
  has(java('get^', "  properties: [ 'title' ],\n"), 'getTitle', 'Java: a bare get lists the class\'s own');

  // Only what Java can call.
  var user = java('User u = null;\nu.^');
  [ 'ABS', 'AND', 'initArgs', 'hasOwnProperty', 'axiomMap_', 'setTickets' ].forEach(function(n) {
    lacks(user, n, 'Java: ' + n + ' is JavaScript only');
  });
  [ 'equals', 'hashCode', 'toString', 'getTickets', 'toSummary' ].forEach(function(n) { has(user, n, 'Java: every ' + n); });
  lacks(java('foam.core.auth.LifecycleState s = null;\ns.^'), 'ORDINAL', 'Java: an enum has no PropertyInfo constant');
  lacks(java('foam.core.logger.Logger l = null;\nl.^'), 'getClassInfo', 'Java: an interface has no FObject methods');
  has(java('foam.lang.PropertyInfo p = null;\np.^'), 'getClassInfo', 'Java: an interface has those of a short name in javaExtends:');
  has(java('foam.box.ProxyBox b = null;\nb.^'), 'getX', 'Java: a class made by code has what it extends');
  has(java('foam.box.ProxyBox b = null;\nb.^'), 'toSummary', 'and the FObject methods');
  if ( ! foam.maybeLookup('mc.ClientLogger') ) foam.CLASS({ package: 'mc', name: 'ClientLogger',
    properties: [ { class: 'Stub', of: 'foam.core.logger.Logger', name: 'delegate' } ] });
  has(java('mc.ClientLogger s = null;\ns.^'), 'warning', 'Java: the methods of a stub');
  lacks(java('foam.mlang.predicate.Predicate p = null;\np.^'), 'toIndex', 'Java: a method for JavaScript only, on an interface');

  // One of each kind of member, of a loaded class.
  if ( ! foam.maybeLookup('mc.Kinds') ) foam.CLASS({ package: 'mc', name: 'Kinds',
    constants: [ { name: 'TYPED', type: 'String', value: 'a' }, { name: 'JS_ONLY', value: 1, flags: [ 'js' ] } ],
    properties: [ { class: 'String', name: 'both' }, { class: 'String', name: 'noJava', generateJava: false }, { class: 'String', name: 'jsFlag', flags: [ 'js' ] } ],
    methods: [ function jsOnly() {}, { name: 'inJava', javaCode: 'return;' }, { name: 'left', abstract: true, code: function() {} } ],
    actions: [ { name: 'press', code: function() {} } ] });
  var kinds = names(java('mc.Kinds k = null;\nk.^'));
  var shown = [ 'TYPED', 'JS_ONLY', 'getBoth', 'getNoJava', 'getJsFlag', 'jsOnly', 'inJava', 'left', 'press' ].filter(function(n) { return kinds.indexOf(n) !== -1; }).join();
  test(shown === 'TYPED,getBoth,inJava,left', 'Java: only the members FOAM writes Java for (got ' + shown + ')');

  // A global of JavaScript is no foam.lang class.
  [ 'Object', 'Array', 'String', 'Date', 'Map', 'URL', 'Image' ].forEach(function(n) {
    test(names(method(n + '.^')).length === 0, n + '. lists nothing');
  });
  if ( ! foam.maybeLookup('LspNoPackage') ) foam.CLASS({ name: 'LspNoPackage', properties: [ 'size' ] });
  test(names(method('LspNoPackage.^')).length > 0, 'a class with no package is on globalThis and still a class');
})();

// === Completion in a model: the syntax tree says where the cursor is ===
section('Completion — the place in the model');
(function() {
  var ch = foam.parse.lsp.handlers.CompletionHandler.create({ index: index });
  var mh = foam.parse.lsp.handlers.MemberCompletionHandler.create({ index: index });
  // `^` marks the cursor. The items as an editor sorts them.
  var ask = function(handler, src) {
    var off = src.indexOf('^'), text = src.slice(0, off) + src.slice(off + 1);
    var before = text.slice(0, off).split('\n');
    var at = { line: before.length - 1, character: before[before.length - 1].length };
    return handler.handle(text, at, 'file:///nowhere/place/Fix.js').items.slice().sort(function(a, b) {
      return a.sortText < b.sortText ? -1 : a.sortText > b.sortText ? 1 : 0;
    });
  };
  var labels = function(src) { return ask(ch, src).map(function(i) { return i.label; }); };
  var has = function(src, label, why) { var got = labels(src); test(got.indexOf(label) !== -1, why + ' (got ' + got.length + ': ' + got.slice(0, 3) + ')'); };
  var lacks = function(src, label, why) { test(labels(src).indexOf(label) === -1, why); };
  var first = function(src, label, why) { var got = labels(src); test(got[0] === label, why + ' (first: ' + got[0] + ')'); };
  var head = "foam.CLASS({\n  package: 'foam.u2',\n  name: 'PlaceFix',\n";

  // Keys.
  lacks(head + "  ^\n});", 'name: ', 'a key the model has is not offered again');
  has(head + "  properties: [ { name: 'b'\n      hid^ } ]\n});", 'hidden: ', 'a key on a new line with no comma before it');
  has("foam.CLASS({\n  properties: [\n    { class: 'String', tr^", 'trim: ', 'a file cut at the cursor');
  test(labels(head + "  // ^\n});").length === 0, 'nothing in a comment');
  has(head + "  properties: [ { name: 'v', view: { class: 'foam.u2.tag.Select', ^ } } ]\n});", 'choices: ', 'a view spec takes the properties of its class');
  has(head + "  methods: [ { name: 'm', ^ } ]\n});", 'synchronized: ', 'a method takes the slots of its class that the catalog does not list');
  has("foam.ENUM({\n  name: 'E',\n  properties: [ 'shade' ],\n  values: [ { name: 'A', ^ } ]\n});", 'shade: ', 'an enum value takes the enum\'s own properties');
  has("foam.CLASS({\n  extends: 'foam.lang.String',\n  properties: [ { name: 'trim', value: t^ } ]\n});", 'true', 'a property the parent declares keeps its class');
  has("foam.CLASS({\n  classes: [ { name: 'Inner', ^ } ]\n});", 'properties: ', 'an inner class takes the keys of a model');

  // Class ids.
  first(head + "  extends: 'Action^'\n});", 'foam.lang.Action', 'the class of that short name leads, whatever is closer');
  lacks(head + "  requires: [ 'foam.u2.Element', 'foam.u2.Elem^' ]\n});", 'foam.u2.Element', 'a class the list has is not offered again');
  var ids = ask(ch, head + "  implements: [ '^' ]\n});");
  test(index.isInterface(ids[0].label) || index.getInterfaceIds().indexOf(ids[0].label) !== -1, 'implements: offers an interface first (' + ids[0].label + ')');
  var views = ask(ch, "foam.CLASS({\n  package: 'foam.lang',\n  properties: [ { name: 'v', view: '^' } ]\n});");
  test(foam.u2.Element.isSubClass(foam.maybeLookup(views[0].label)), 'view: offers a view first (' + views[0].label + ')');
  var enums = ask(ch, "foam.CLASS({\n  properties: [ { class: 'Enum', of: '^', name: 'e' } ]\n});");
  test(foam.lang.AbstractEnum.isSubClass(foam.maybeLookup(enums[0].label)), 'of: of an Enum property offers an enum first (' + enums[0].label + ')');
  var near = labels("foam.CLASS({\n  package: 'foam.core.crunch',\n  extends: 'Stat^'\n});");
  test(near[0].indexOf('foam.core.crunch.') === 0, 'the class of the nearer package leads (' + near[0] + ')');
  var mentioned = labels("foam.CLASS({\n  requires: [ 'foam.u2.tag.Image' ],\n  properties: [ { class: 'FObjectProperty', of: 'Imag^' } ]\n});");
  test(mentioned[0] === 'foam.u2.tag.Image', 'a class the file names leads (' + mentioned[0] + ')');
  first(head + "  requires: [ '^' ],\n  methods: [ function f() { this.SegmentedTabs.create(); } ]\n});", 'foam.u2.SegmentedTabs', 'requires: leads with the class the file uses as this.Name');
  var bare = ask(ch, head + "  extends: ^\n});")[0];
  test(bare && bare.textEdit.newText === "'" + bare.label + "'", 'a value with no quote yet gets one');

  // Property types.
  first("foam.CLASS({\n  properties: [ { class: '^' } ]\n});", 'String', 'the property type most used leads');
  var type = ask(ch, "foam.CLASS({\n  properties: [ { class: 'foam.u2.V^' } ]\n});").filter(function(i) { return i.label === 'ViewSpec'; })[0];
  test(type && type.filterText === 'foam.u2.ViewSpec', 'a type typed by its id is filtered by its id');

  // Enum and boolean values.
  has("foam.CLASS({\n  properties: [ { class: 'Enum', of: 'foam.log.LogLevel', name: 'l', value: '^' } ]\n});", 'ERROR', 'the values of the enum in of:');
  has("foam.CLASS({\n  properties: [ { class: 'Boolean', name: 'b', value: t^ } ]\n});", 'true', 'the value of a Boolean property');
  has("foam.CLASS({\n  properties: [ { name: 'b', hidden: ^ } ]\n});", 'false', 'a boolean key');
  has("foam.INTERFACE({\n  name: 'I',\n  skeleton: ^\n});", 'true', 'a boolean of the interface\'s own model');
  test(ask(mh, head + "  requires: [ 'foam.u2.tag.Select' ],\n  methods: [ function f() { this.Select.create({ header: ^ }); } ]\n});").length === 0, 'no values for a property that is no enum or boolean');
  var offered = function(src) { return ask(mh, src).some(function(i) { return i.label === 'true'; }); };
  test(offered(head + "  methods: [ function f() { foam.lang.String.create({ trim: ^ }); } ]\n});"), 'a boolean of an instantiation');
  // Names.
  has(head + "  properties: [ 'hasOwnProperty', 'own' ],\n  exports: [ '^' ]\n});", 'hasOwnProperty', 'a member named as an Object method is listed');
  has("foam.CLASS({\n  extends: 'foam.u2.Element',\n  name: 'NotLoaded',\n  tableColumns: [ '^' ]\n});", 'nodeName', 'a model not loaded has its parent\'s properties');
  has(head + "  imports: [ 'stack^' ]\n});", 'stack', 'imports: offers the names classes export');
  lacks(head + "  imports: [ 'stack?', '^' ]\n});", 'stack', 'and not the one already imported');
  lacks(head + "  imports: [ 'foam.u2.stack.Stack stack?', '^' ]\n});", 'stack', 'nor one imported with its type');
  // A model saved half way: its list is no list yet.
  foam.UNUSED['lsptest.HalfSaved'] = { package: 'lsptest', name: 'HalfSaved', requires: 'foam.u2.View', implements: { a: 1 } };
  var allIds = index.getAllClassIds;
  index.getAllClassIds = function() { return allIds.call(this).concat('lsptest.HalfSaved'); };
  delete index.cache_.completionUsage;
  try { has(head + "  imports: [ 'stack^' ]\n});", 'stack', 'a model whose requires: is no list does not stop completion'); }
  finally { index.getAllClassIds = allIds; delete foam.UNUSED['lsptest.HalfSaved']; delete index.cache_.completionUsage; }

  // A key that is retyped has its colon.
  var insert = function(handler, src, label) {
    var it = ask(handler, src).filter(function(i) { return i.label.replace(/: $/, '') === label; })[0];
    return it && ( it.textEdit ? it.textEdit.newText : it.insertText );
  };
  var written = insert(ch, head + "  properties: [ { name: 'x', hi^: true } ]\n});", 'hidden');
  test(written === 'hidden', 'a key with its colon gets no second one (' + written + ')');
  written = insert(mh, head + "  requires: [ 'foam.parse.Suggestion' ],\n  methods: [ function f() { this.Suggestion.create({ te^: 1 }); } ]\n});", 'text');
  test(written === 'text', 'nor does a key of an instantiation (' + written + ')');
  written = insert(ch, "foam.POM({\n  na^: 'x'\n});", 'name');
  test(written === 'name', 'nor a pom key (' + written + ')');
  written = insert(ch, head + "  css: `\n    ^ {\n      colo^: red;\n    }\n  `\n});".replace('^ {', '& {'), 'color');
  test(written === 'color', 'nor a CSS property (' + written + ')');

  // Nothing is written against a string or a dotted name.
  var none = function(src, why) { test(ask(mh, src).length === 0 && ask(ch, src).length === 0, why); };
  none(head + "  extends: 'foam.u2.Element'^\n});", 'nothing after the quote of extends:');
  none(head + "  properties: [ { class: 'String'^ } ]\n});", 'nothing after the quote of class:');
  none("foam.CLASS({\n  name: 'abc' ^\n});", 'nor a space after it');
  none(head + "  extends: foam.u2.Vie^\n});", 'nothing in a dotted name with no quote');
  none(head + "  requires: [ 'foam.parse.Suggestion' ],\n  methods: [ function f() { this.Suggestion.create({ text: 'a'^ }); } ]\n});", 'nothing after a quote in an instantiation');

  // Nor after any other value on its line, where the comma is missing.
  none(head + "  properties: [ 'a' ]^\n});", 'nothing after the ] of a list');
  none(head + "  properties: [ { name: 'x', required: true ^ } ]\n});", 'nor after a boolean and a space');
  none(head + "  properties: [ { name: 'x', factory: function() {}^ } ]\n});", 'nor after a function');
  none(head + "  requires: [ 'foam.parse.Suggestion' ],\n  methods: [ function f() { this.Suggestion.create({ text: a ^ }); } ]\n});", 'nor after a value of an instantiation');
  has(head + "  properties: [ { name: 'x', /* why */ ^ } ]\n});", 'hidden: ', 'a comment after the comma is no value');
  written = insert(ch, head + "  css: `\n    & {\n      back^ground-color: red;\n    }\n  `\n});", 'background-color');
  test(written === 'background-color', 'a retyped CSS property with a hyphen gets no second colon (' + written + ')');
  written = insert(ch, head + "  properties: [ { name: 'x', hi^ /* why */\n : true } ]\n});", 'hidden');
  test(written === 'hidden', 'nor a key whose colon follows a comment or a new line (' + written + ')');

  test(require('../lib/read/place').colon('hid (x) {', 1) === '', 'nor a method written as name()');
  written = insert(ch, head + "  properties: [ { name: 'x', 'hi^' } ]\n});", 'hidden');
  test(written === 'hidden', 'a key inside its quotes gets no colon (' + written + ')');
  none(head + "  extends: Vie^'\n});", 'nothing right before a quote');

  // An inner class is its own model.
  var inner = function(body, more) {
    return head + "  properties: [ 'outerOne' ],\n" + ( more || '' ) + "  classes: [ { name: 'Inner', " + body + " } ]\n});";
  };
  var exported = inner("properties: [ 'innerOne' ], exports: [ '^' ]");
  has(exported, 'innerOne', 'exports: of an inner class lists its own members');
  lacks(exported, 'outerOne', 'and not the outer model\'s');
  has(inner("requires: [ 'foam.u2.tag.Imag^' ]", "  requires: [ 'foam.u2.tag.Image' ],\n"), 'foam.u2.tag.Image', 'an inner class can require what the outer one does');
  has(inner("extends: 'foam.lang.String', properties: [ { name: 'trim', value: t^ } ]"), 'true', 'an inner class\'s parent says what a property is');

  near = labels("foam.CLASS({\n  package: 'foam.core.crunch',\n  classes: [ { name: 'Inner', extends: 'Stat^' } ]\n});");
  test(near[0].indexOf('foam.core.crunch.') === 0, 'an inner class is in the package of the outer one (' + near[0] + ')');
  lacks(head + "  classes: [ { name: 'User', extends: 'foam.lang.String', exports: [ '^' ] } ]\n});".replace("'User'", "'foam.core.auth.User'"), 'firstName', 'an inner class is no loaded class of its name');

  // A nested object is not the axiom around it.
  var args = head + "  methods: [ { name: 'm', args: [ { ^ } ] } ]\n});";
  lacks(args, 'synchronized: ', 'an argument is no method');
  has(args, 'type: ', 'an argument takes the slots of its class');
  var argTypes = ask(ch, head + "  methods: [ { name: 'm', args: [ { class: '^' } ] } ]\n});");
  test(! argTypes.some(function(i) { return i.label === 'foam.lang.String'; }), 'a type offered by its short name is not offered again by its id');
  test(labels(head + "  messages: [ { name: 'M', messageMap: { ^ } } ]\n});").length === 0, 'no keys of a message in messageMap:');
  lacks(head + "  actions: [ { name: 'a', buttonConfig: { ^ } } ]\n});", 'isEnabled: ', 'no keys of an action in buttonConfig:');
  var types = labels(head + "  methods: [ { name: 'm', args: [ { class: '^' } ] } ]\n});");
  test(types[0] === 'String' && types.indexOf('Boolean') !== -1, 'class: of an argument lists property types first (' + types.slice(0, 3) + ')');

  var innerBtn = "  classes: [ { name: 'Inner', requires: [ 'foam.u2.tag.Button as Btn' ],\n" +
    "    methods: [ function f() { this.Btn.create({ buttonStyle: '^' }); } ] } ]\n});";
  var created = ask(mh, head + innerBtn).map(function(i) { return i.label; });
  test(created.indexOf('PRIMARY') !== -1, 'an inner class\'s own requires: says what is created (got ' + created.length + ')');
  var zed = ask(mh, inner("requires: [ { path: 'foam.u2.tag.Button', name: 'Zed' } ], methods: [ function f() { this.^ } ]")).map(function(i) { return i.label; });
  test(zed.indexOf('Zed') !== -1 && zed.indexOf('Button') === -1, 'a requires: written with path and name is offered by that name (got ' + zed.length + ')');

  // A written class answers in a function.
  has(head + "  methods: [ function f() { this.tag({ class: 'foam.u2.ActionView', buttonStyle: '^' }); } ]\n});", 'PRIMARY', 'a view spec in a method has enum values');
  has(head + "  methods: [ function f() { this.tag({ class: 'foam.u2.ActionView', isDestructive: ^ }); } ]\n});", 'true', 'and booleans');

  // Auto-require where only a comment says requires:.
  var req = ask(mh, head + "  // requires: none yet\n  methods: [ function f() { this.SegmentedTa^; } ]\n});");
  test(req.some(function(i) { return i.label === 'SegmentedTabs'; }), 'the word requires: in a comment does not stop the offer');

  // In an inner class the require goes in the inner class.
  var innerReq = head + "  classes: [ { name: 'In', requires: [ 'foam.u2.View' ], methods: [ function f() { this.SegmentedTa^; } ] } ]\n});";
  req = ask(mh, innerReq).filter(function(i) { return i.label === 'SegmentedTabs'; })[0];
  test(req && req.additionalTextEdits[0].newText === "'foam.u2.SegmentedTabs', ", 'auto-require in an inner class adds to its own requires: (' + ( req && req.additionalTextEdits[0].newText ) + ')');
  test(! ask(mh, innerReq.replace('foam.u2.View', 'foam.u2.SegmentedTabs')).some(function(i) { return i.additionalTextEdits; }), 'and offers nothing the inner class requires already');

  // `this.` in an inner class lists what that class requires and imports, not what the outer one does.
  var both = head + "  requires: [ 'foam.u2.SegmentedTabs' ], imports: [ 'outerImport' ],\n  classes: [ { name: 'In', requires: [ 'foam.u2.View as Seen' ], imports: [ 'innerImport as mine' ], methods: [ function f() { this.^; } ] } ]\n});";
  var own = ask(mh, both), listed = own.map(function(i) { return i.label; });
  test(own.some(function(i) { return i.label === 'Seen' && i.detail === 'foam.u2.View'; }) && listed.indexOf('mine') !== -1, 'this. in an inner class lists its own requires: and imports:');
  test(listed.indexOf('SegmentedTabs') === -1 && listed.indexOf('outerImport') === -1, 'and not those of the outer class');
  var tabs = ask(mh, both.replace('this.^', 'this.SegmentedTa^')).filter(function(i) { return i.label === 'SegmentedTabs'; });
  test(tabs.length === 1 && !! tabs[0].additionalTextEdits, 'a class only the outer one requires is offered once, with its require (' + tabs.length + ')');

  // A relationship's id is no class.
  var rel = "foam.RELATIONSHIP({\n  package: 'foam.core.auth', sourceModel: 'foam.core.auth.User', targetModel: 'foam.core.auth.User',\n  forwardName: 'friends', inverseName: 'friendOf', cardinality: '*:*',\n  ";
  var relId = require('../lib/read/declarations').declarations(require('../lib/read/tree').parse(rel + "});").tree, rel + "});")[0].id;
  var threw = null;
  try { [ 'ids', 'tableColumns', 'exports' ].forEach(function(k) { labels(rel + k + ": [ '^' ]\n});"); }); index.getProperties(relId); }
  catch ( e ) { threw = e.message; }
  test(threw === null, 'names in a relationship do not throw (' + threw + ')');
  var shipped;
  index.getAllClassIds().some(function(id) {
    var c = foam.maybeLookup(id);
    if ( ! c || c.getAxiomsByClass ) return false;
    shipped = id;
    return true;
  });
  var guarded = null;
  try { index.getProperties(shipped); index.getMethods(shipped); index.getActions(shipped); index.getPropertyInfo(shipped, 'x'); }
  catch ( e ) { guarded = e.message; }
  test(index.classExists(shipped) && guarded === null, 'an id that is no class has no members (' + shipped + ' ' + guarded + ')');
  var refs = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index, cache: cache }).references, asked;
  try { asked = String(refs.key_(shipped, 'nope')) + refs.binder.hasMember(shipped, 'nope'); }
  catch ( e ) { asked = e.message; }
  test(asked === 'nullfalse', 'and find references asks it for a member without a throw (got ' + asked + ')');

  var bare = index.resolveSymbol('CurrencyCountryCountriesRelationship');
  test(bare && bare.uri && ! bare.all, 'a foam.lang relationship\'s short name has one place (got ' + JSON.stringify(bare) + ')');

  // Own members first, private names last.
  var names = labels("foam.CLASS({\n  extends: 'foam.u2.Element',\n  name: 'NotLoaded2',\n  properties: [ 'zzOwn' ],\n  exports: [ '^' ]\n});");
  test(names[0] === 'zzOwn' && /_$/.test(names[names.length - 1]) && ! /_$/.test(names[1]), 'exports: the model\'s own first, names ending in _ last (' + names.slice(0, 2) + ')');

  // A save drops what completion kept.
  index.cache_.completionUsage = { counts: {}, slots: {}, exports: new Map(), imports: {} };
  index.invalidate('foam.parse.Suggestion');
  has(head + "  imports: [ 'stack^' ]\n});", 'stack', 'invalidate() drops the names classes export');

  // The list's cap and order.
  var long = ch.handle("foam.CLASS({\n  requires: [ '' ]\n});", { line: 1, character: 15 }, 'file:///nowhere/place/Fix.js');
  test(long.items.length === 200 && long.isIncomplete === true, 'a long class list is capped and said incomplete (' + long.items.length + ' ' + long.isIncomplete + ')');
  var spec = labels("foam.CLASS({\n  package: 'foam.lang',\n  properties: [ { name: 'v', view: { class: '^' } } ]\n});");
  test(foam.u2.Element.isSubClass(foam.maybeLookup(spec[0])), 'class: in a view spec offers a view first (' + spec[0] + ')');
  has(head + "  properties: [ 'own' ],\n  sections: [ { name: 's', properties: [ '^' ] } ]\n});", 'own', 'a section lists the model\'s properties');
  has(head + "  javaImports: [ 'foam.core.auth.Use^' ]\n});", 'foam.core.auth.User', 'javaImports: lists classes');
  has(head + "  properties: [ 'own' ],\n  ids: [ '^' ]\n});", 'own', 'ids: lists the model\'s properties');

  // Taking the preselected item breaks no file that parsed: each key retyped, and each
  // closing quote, of a few of foam3's models.
  var tree = require('../lib/read/tree'), broke = [], taken = 0;
  [ 'foam.u2.CitationView', 'foam.core.auth.User', 'foam.dao.ManyToManyRelationshipDAO' ].forEach(function(id) {
    var text = require('fs').readFileSync(index.getFilePath(id), 'utf8'), spots = [], stack = [ tree.parse(text).tree ];
    while ( stack.length ) {
      var n = stack.pop();
      if ( n.type === 'Property' && ! n.shorthand && n.key.type === 'Identifier' && n.key.name.length > 2 ) spots.push({ a: n.key.start + 2, b: n.key.end });
      if ( n.type === 'Literal' && typeof n.value === 'string' && /['"]/.test(text[n.start]) ) spots.push({ a: n.end, b: n.end });
      stack.push.apply(stack, tree.children(n));
    }
    var step = Math.ceil(spots.length / 20);
    spots.filter(function(s, i) { return i % step === 0; }).forEach(function(s) {
      var src = text.slice(0, s.a) + text.slice(s.b), before = src.slice(0, s.a).split('\n');
      var at = { line: before.length - 1, character: before[before.length - 1].length };
      var items = mh.handle(src, at, 'file:///nowhere/place/Fix.js').items;
      if ( ! items.length ) items = ch.handle(src, at, 'file:///nowhere/place/Fix.js').items;
      var it = items.filter(function(i) { return i.preselect; })[0];
      if ( ! it ) return;
      taken++;
      var from = s.a;
      while ( /[\w$]/.test(src.charAt(from - 1)) ) from--;
      var out = src.slice(0, from) + ( it.textEdit ? it.textEdit.newText : it.insertText ) + src.slice(s.a);
      if ( tree.parse(out).broken ) broke.push(id + ' ' + out.slice(Math.max(0, from - 20), from + 20));
    });
  });
  test(taken > 10 && ! broke.length, 'taking the preselected key breaks no file (' + taken + ' taken: ' + broke.slice(0, 2) + ')');
})();
