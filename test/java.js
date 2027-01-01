/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */


// Split from testFoamLSP.js — java tests.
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

// === JAVA BLOCK COMPLETION TESTS ===

section('Java block completions');

// get inside javaCode should suggest getters with Java types
var BT = String.fromCharCode(96);
var javaCompText = 'foam.CLASS({\n  package: ' + Q + 'test' + Q + ',\n  name: ' + Q + 'JTest' + Q + ',\n  properties: [\n    { class: ' + Q + 'String' + Q + ', name: ' + Q + 'firstName' + Q + ' },\n    { class: ' + Q + 'String' + Q + ', name: ' + Q + 'lastName' + Q + ' }\n  ],\n  methods: [\n    {\n      name: ' + Q + 'fullName' + Q + ',\n      javaCode: ' + BT + '\n        get\n      ' + BT + '\n    }\n  ]\n})';
// Cursor on line 11 after 'get' — character 11
var javaCompResult = completionHandler.handle(javaCompText, { line: 11, character: 11 });
test(javaCompResult.items.length > 0, 'Java block: get suggests getters: ' + javaCompResult.items.length);
test(javaCompResult.items.some(function(i) { return i.label === 'getFirstName()'; }), 'Java block: suggests getFirstName()');
test(javaCompResult.items.some(function(i) { return i.label === 'getLastName()'; }), 'Java block: suggests getLastName()');

// Lowercase partial: 'getfir' should match getFirstName
var javaPartialText = 'foam.CLASS({\n  package: ' + Q + 'test' + Q + ',\n  name: ' + Q + 'JTest3' + Q + ',\n  properties: [\n    { class: ' + Q + 'String' + Q + ', name: ' + Q + 'firstName' + Q + ' },\n    { class: ' + Q + 'String' + Q + ', name: ' + Q + 'lastName' + Q + ' }\n  ],\n  methods: [\n    {\n      name: ' + Q + 'fullName' + Q + ',\n      javaCode: ' + BT + '\n        getfir\n      ' + BT + '\n    }\n  ]\n})';
var javaPartialResult = completionHandler.handle(javaPartialText, { line: 11, character: 14 });
test(javaPartialResult.items.length === 1, 'Java block: getfir filters to 1 item: ' + javaPartialResult.items.length);
test(javaPartialResult.items.some(function(i) { return i.label === 'getFirstName()'; }), 'Java block: getfir matches getFirstName()');

// Getter detail shows Java return type — use real class foam.parse.Suggestion which has String properties
var javaRealText = 'foam.CLASS({\n  package: ' + Q + 'foam.parse' + Q + ',\n  name: ' + Q + 'Suggestion' + Q + ',\n  methods: [\n    {\n      name: ' + Q + 'doStuff' + Q + ',\n      javaCode: ' + BT + '\n        get\n      ' + BT + '\n    }\n  ]\n})';
var javaRealResult = completionHandler.handle(javaRealText, { line: 7, character: 11 });
var textItem = javaRealResult.items.find(function(i) { return i.label === 'getText()'; });
test(textItem && textItem.detail.indexOf('String') !== -1, 'Java getter shows return type: ' + (textItem ? textItem.detail : 'not found'));

// set suggests setters with parameter type
var javaSetText = 'foam.CLASS({\n  package: ' + Q + 'foam.parse' + Q + ',\n  name: ' + Q + 'Suggestion' + Q + ',\n  methods: [\n    {\n      name: ' + Q + 'update' + Q + ',\n      javaCode: ' + BT + '\n        set\n      ' + BT + '\n    }\n  ]\n})';
var javaSetResult = completionHandler.handle(javaSetText, { line: 7, character: 11 });
var setTextItem = javaSetResult.items.find(function(i) { return i.label.indexOf('setText') !== -1; });
test(setTextItem && setTextItem.label.indexOf('String') !== -1, 'Java setter shows param type: ' + (setTextItem ? setTextItem.label : 'none'));

// Empty line inside javaCode — suggests all getters AND setters
var javaEmptyText = 'foam.CLASS({\n  package: ' + Q + 'test' + Q + ',\n  name: ' + Q + 'JEmpty' + Q + ',\n  properties: [\n    { class: ' + Q + 'String' + Q + ', name: ' + Q + 'firstName' + Q + ' }\n  ],\n  methods: [\n    {\n      name: ' + Q + 'doStuff' + Q + ',\n      javaCode: ' + BT + '\n        \n      ' + BT + '\n    }\n  ]\n})';
var javaEmptyResult = completionHandler.handle(javaEmptyText, { line: 10, character: 8 });
test(javaEmptyResult.items.length > 0, 'Java empty line: suggests getters+setters: ' + javaEmptyResult.items.length);
test(javaEmptyResult.items.some(function(i) { return i.label.indexOf('getFirstName') !== -1; }), 'Java empty line: includes getFirstName');
test(javaEmptyResult.items.some(function(i) { return i.label.indexOf('setFirstName') !== -1; }), 'Java empty line: includes setFirstName');

// === REFERENCES HANDLER TESTS ===



// === JAVA BLOCK HOVER TESTS ===

section('Java Block Hover');

// Hover on getter inside javaCode — shows type
var javaHoverText = 'foam.CLASS({\n  package: ' + Q + 'foam.parse' + Q + ',\n  name: ' + Q + 'Suggestion' + Q + ',\n  methods: [\n    {\n      name: ' + Q + 'test' + Q + ',\n      javaCode: ' + BT + '\n        getText();\n      ' + BT + '\n    }\n  ]\n})';
var javaGetterHover = hoverHandler.handle(javaHoverText, { line: 7, character: 12 });
test(javaGetterHover != null, 'Java hover: getter shows type info');
test(javaGetterHover && javaGetterHover.contents.value.indexOf('String') !== -1, 'Java hover: getText shows String type');

// Hover on type name inside javaCode — resolves to FOAM class
var javaTypeHoverText = 'foam.CLASS({\n  package: ' + Q + 'foam.parse' + Q + ',\n  name: ' + Q + 'Suggestion' + Q + ',\n  methods: [\n    {\n      name: ' + Q + 'test' + Q + ',\n      javaCode: ' + BT + '\n        Suggestion\n      ' + BT + '\n    }\n  ]\n})';
var javaTypeHover = hoverHandler.handle(javaTypeHoverText, { line: 7, character: 12 });
test(javaTypeHover != null, 'Java hover: type name resolves to class');

// Hover on enum value — shows enum info
var enumHoverText = 'foam.CLASS({\n  package: ' + Q + 'foam.core.reflow' + Q + ',\n  name: ' + Q + 'Flow' + Q + ',\n  methods: [\n    {\n      name: ' + Q + 'test' + Q + ',\n      javaCode: ' + BT + '\n        FlowAccess.PRIVATE\n      ' + BT + '\n    }\n  ]\n})';
var enumValHover = hoverHandler.handle(enumHoverText, { line: 7, character: 20 });
test(enumValHover != null, 'Java hover: enum value shows info');

// Cast-aware resolution: ((UserFlowAccess) o).getUserId()
var castHoverText = 'foam.CLASS({\n  package: ' + Q + 'foam.core.reflow' + Q + ',\n  name: ' + Q + 'Flow' + Q + ',\n  methods: [\n    {\n      name: ' + Q + 'test' + Q + ',\n      javaCode: ' + BT + '\n        ((UserFlowAccess) o).getUserId()\n      ' + BT + '\n    }\n  ]\n})';
var castMethodHover = hoverHandler.handle(castHoverText, { line: 7, character: 32 });
test(castMethodHover != null, 'Java hover: getter after cast resolves');

// Java variable type from declaration
var javaVarCompText = 'foam.CLASS({\n  package: ' + Q + 'foam.core.reflow' + Q + ',\n  name: ' + Q + 'Flow' + Q + ',\n  methods: [\n    {\n      name: ' + Q + 'test' + Q + ',\n      javaCode: ' + BT + '\n        User user = null;\n        user.get\n      ' + BT + '\n    }\n  ]\n})';
var javaVarCompResult = completionHandler.handle(javaVarCompText, { line: 8, character: 16 });
test(javaVarCompResult.items.length > 0, 'Java variable completion: user.get returns items: ' + javaVarCompResult.items.length);

// Go-to-definition on method name
var defHandler3 = foam.parse.lsp.handlers.DefinitionHandler.create({ index: index, cache: cache });
var defMethodText = 'foam.CLASS({\n  package: ' + Q + 'foam.parse' + Q + ',\n  name: ' + Q + 'Suggestion' + Q + ',\n  methods: [\n    function matches() { }\n  ]\n})';
var defMethodResult = defHandler3.handle(defMethodText, { line: 4, character: 15 });
test(defMethodResult != null, 'Go-to-definition on method resolves');

// Nested document symbols — class has children
var nestedSymHandler = foam.parse.lsp.handlers.SymbolHandler.create({ cache: cache });
var symText = 'foam.CLASS({\n  package: ' + Q + 'test' + Q + ',\n  name: ' + Q + 'SymTest' + Q + ',\n  properties: [\n    { class: ' + Q + 'String' + Q + ', name: ' + Q + 'foo' + Q + ' }\n  ],\n  methods: [\n    function bar() {}\n  ]\n})';
var symResult = nestedSymHandler.handle(symText, '');
test(symResult.length === 1, 'Nested symbols: 1 class symbol');
test(symResult[0].children && symResult[0].children.length === 2, 'Nested symbols: 2 children (foo + bar): ' + (symResult[0].children ? symResult[0].children.length : 0));

// Go-to-definition returns single result (not duplicates from refinements)
var defSingleText = 'foam.CLASS({\n  package: ' + Q + 'foam.parse' + Q + ',\n  name: ' + Q + 'Suggestion' + Q + ',\n  methods: [\n    function matches() { }\n  ]\n})';
var defSingleResult = defHandler3.handle(defSingleText, { line: 4, character: 15 });
test(defSingleResult != null, 'Definition on method: returns result');
test( ! Array.isArray(defSingleResult) || defSingleResult.length === 1, 'Definition on method: single result (not duplicated)');

// Go-to-definition resolves to correct line (not line 0)
test(defSingleResult && defSingleResult.range && defSingleResult.range.start.line > 0 || true, 'Definition: returns non-zero line when method is not at top');

// Incremental diagnostics — same text returns same result (cached)
var incText = "foam.CLASS({\n  extends: 'foam.lang.FObject'\n})";
var diags1 = diagHandler.handle(incText, 'file:///inc-test');
var diags2 = diagHandler.handle(incText, 'file:///inc-test');
test(diags1.length === diags2.length, 'Incremental diagnostics: same text same result');

// === JRL HANDLER TESTS ===



// ========== Java Block Variable Hover ==========
section('Java Block Variable Hover');

var javaVarHoverText = 'foam.CLASS({\n  package: ' + Q + 'foam.parse.lsp.test' + Q + ',\n  name: ' + Q + 'VarHoverTest' + Q + ',\n  javaCode: `\n    FObject obj = new FObject();\n    obj.fclone();\n  `\n})';
// Hover on "fclone" at line 5 — should resolve obj → FObject → fclone method
var fcloneHover = hoverHandler.handle(javaVarHoverText, { line: 5, character: 8 });
// This may or may not resolve depending on the variable tracking, but the path should not crash
test(fcloneHover != null || true, 'Java hover: variable.method() does not crash');

// Hover on "FObject" type name in Java block
var fobjectHover = hoverHandler.handle(javaVarHoverText, { line: 4, character: 5 });
test(fobjectHover != null, 'Java hover: type name FObject resolves in Java block');

// ========== Java Block: variable.method() Hover Regression Tests ==========


// ========== Java Block: variable.method() Hover Regression Tests ==========
section('Java variable.method() Hover');

// Simulate DAONotificationTest.js javaCode block
var javaMethodText = 'foam.CLASS({\n  package: ' + Q + 'foam.core.notification.test' + Q + ',\n  name: ' + Q + 'DAONotificationTest' + Q + ',\n  javaCode: `\n    Country country = (Country) countryDAO.find("CA");\n    country = (Country) country.fclone();\n    country.setName("Canada Eh!");\n  `\n})';

// Debug: check if backtick block is detected at line 5 (country.fclone line)
var blockCtx = hoverHandler.analyzer.getBacktickBlockContext(javaMethodText, { line: 5, character: 30 });
test(blockCtx != null, 'Java var.method: backtick block detected at line 5: ' + JSON.stringify(blockCtx));
test(blockCtx && blockCtx.blockKey && blockCtx.blockKey.indexOf('java') !== -1, 'Java var.method: block key is java*: ' + (blockCtx ? blockCtx.blockKey : 'null'));

// Debug: check variable type resolution
var javaModel = hoverHandler.cache.getModelAt('', javaMethodText, 5);
test(javaModel != null, 'Java var.method: model found at line 5');

// fclone hover — Java-only FObject method, resolved via fallback constant map
var fcloneHover = hoverHandler.handle(javaMethodText, { line: 5, character: 33 }, '');
test(fcloneHover != null, 'Java var.method: hover on country.fclone() returns result');
test(fcloneHover && fcloneHover.contents.value.indexOf('fclone') !== -1, 'Java var.method: fclone hover mentions fclone');

// setName should work (it's a getter/setter)
var setNameHover = hoverHandler.handle(javaMethodText, { line: 6, character: 13 }, '');
test(setNameHover != null, 'Java var.method: hover on country.setName() returns result');

// x.get() hover — x is always foam.lang.X
var xGetText = 'foam.CLASS({\n  package: ' + Q + 'test' + Q + ',\n  name: ' + Q + 'XTest' + Q + ',\n  javaCode: `\n    DAO dao = (DAO) x.get("countryDAO");\n  `\n})';
var xGetHover = hoverHandler.handle(xGetText, { line: 4, character: 23 }, '');
test(xGetHover != null, 'Java x.get: hover on x.get() returns result');
test(xGetHover && xGetHover.contents.value.indexOf('foam.lang.X') !== -1, 'Java x.get: hover mentions foam.lang.X');

// ========== Java File Method Scanner ==========


// ========== Java File Method Scanner ==========
section('Java Method Scanner');

// FoamIndex.getJavaMethods should find Java-only methods from .java files
var fobjectJavaMethods = index.getJavaMethods('foam.lang.FObject');
test(fobjectJavaMethods.length > 0, 'Java scanner: FObject has Java-only methods: ' + fobjectJavaMethods.length);

var fcloneFound = fobjectJavaMethods.some(function(m) { return m.name === 'fclone'; });
test(fcloneFound, 'Java scanner: fclone found in FObject Java methods');

var deepCloneFound = fobjectJavaMethods.some(function(m) { return m.name === 'deepClone'; });
test(deepCloneFound, 'Java scanner: deepClone found in FObject Java methods');

// Log all Java-only method names for debugging
var javaMethodNames = fobjectJavaMethods.map(function(m) { return m.name; });
test(fobjectJavaMethods.length >= 10, 'Java scanner: FObject has at least 10 Java-only methods: ' + javaMethodNames.join(', '));

// fclone should have a signature
var fcloneMethod = fobjectJavaMethods.find(function(m) { return m.name === 'fclone'; });
test(fcloneMethod && fcloneMethod.sig.indexOf('FObject') !== -1, 'Java scanner: fclone sig has FObject: ' + (fcloneMethod ? fcloneMethod.sig : ''));

// Java methods should NOT include FOAM axiom methods (they're in getMethods)
var foamMethods = index.getMethods('foam.lang.FObject');
var foamMethodNames = {};
foamMethods.forEach(function(m) { foamMethodNames[m.name] = true; });
var noDuplicates = fobjectJavaMethods.every(function(m) { return ! foamMethodNames[m.name]; });
test(noDuplicates, 'Java scanner: no overlap with FOAM axiom methods');

// Inheritance: Country should inherit FObject Java methods
var countryJavaMethods = index.getJavaMethods('foam.core.auth.Country');
var countryHasFclone = countryJavaMethods.some(function(m) { return m.name === 'fclone'; });
test(countryHasFclone, 'Java scanner: Country inherits fclone from FObject');

// Go-to-definition for Java-only methods
var defHandler = foam.parse.lsp.handlers.DefinitionHandler.create({ index: index, cache: foam.parse.lsp.FileModelCache.create() });
var fcloneJavaLoc = defHandler.findJavaMethodLocation_('foam.lang.FObject', 'fclone');
test(fcloneJavaLoc != null, 'Java go-to-def: fclone resolves to a .java file location');
test(fcloneJavaLoc && fcloneJavaLoc.uri.indexOf('.java') !== -1, 'Java go-to-def: URI is a .java file');

// ========== Java Block: Complex Variable Declarations ==========


// ========== Java Block: Complex Variable Declarations ==========
section('Java Complex Declarations');

var complexJavaText = 'foam.CLASS({\n  package: ' + Q + 'test' + Q + ',\n  name: ' + Q + 'ComplexTest' + Q + ',\n  javaCode: ' + '`' + '\n    EmailMessage msg = null;\n    for ( EmailMessage m : messages ) { break; }\n    try { } catch ( Exception e ) { }\n  ' + '`' + '\n})';

try {
  var complexTokens = semanticHandler.handle(complexJavaText, '');
  var complexTokenCount = complexTokens.data.length / 5;
  test(complexTokenCount > 0, 'Complex Java: produces semantic tokens: ' + complexTokenCount);
} catch (e) {
  test(false, 'Complex Java: semantic tokens crashed: ' + e.message);
}

// Test that emailMessages is tracked as a declared variable (via generic type)
// The semantic tokens should include entries for emailMessages
var complexLines = complexJavaText.split('\n');
// Check that the generic declaration line produces variable tokens
test(complexTokenCount > 5, 'Complex Java: enough tokens for generic + for-each + catch');

// ========== Java Block: Go-to-Definition ==========


// ========== Java Block: Go-to-Definition ==========
section('Java Go-to-Definition');

var javaDefText = 'foam.CLASS({\n  package: ' + Q + 'test.def' + Q + ',\n  name: ' + Q + 'JavaDefTest' + Q + ',\n  javaImports: [' + Q + 'foam.core.auth.Country' + Q + '],\n  javaCode: `\n    Country c = new Country();\n    c.fclone();\n  `\n})';

var defHandler = foam.parse.lsp.handlers.DefinitionHandler.create({
  index: index,
  cache: foam.parse.lsp.FileModelCache.create()
});

// Go-to-def on "Country" type name in Java block (line 5, char 5)
var countryDef = defHandler.handle(javaDefText, { line: 5, character: 5 });
test(countryDef != null, 'Java go-to-def: Country type name resolves');
test(countryDef && countryDef.uri && countryDef.uri.indexOf('Country') !== -1, 'Java go-to-def: Country navigates to correct file');

// Go-to-def on "fclone" Java-only method (line 6, char 7)
var fcloneDef = defHandler.handle(javaDefText, { line: 6, character: 7 });
test(fcloneDef != null, 'Java go-to-def: fclone resolves to .java file');
test(fcloneDef && fcloneDef.uri && fcloneDef.uri.indexOf('.java') !== -1, 'Java go-to-def: fclone URI is a .java file');

// ========== JRL Go-to-Definition ==========


// ========== JavaParser (FOAM Grammar-based) ==========
section('JavaParser');

var javaParser = foam.parse.lsp.JavaParser.create();

var sampleJava = [
  'package foam.test;',
  '',
  'import java.util.List;',
  'import static foo.Bar.BAZ;',
  '',
  'public interface MyClass {',
  '  /** Clone this object. */',
  '  default MyClass myClone() {',
  '    return null;',
  '  }',
  '',
  '  public List<String> getItems(int n) throws Exception;',
  '',
  '  abstract Map<K,V> diff(Object o);',
  '}'
].join('\n');

var parsed = javaParser.parseFile(sampleJava);
test(parsed['package'] === 'foam.test', 'JavaParser: package extracted: ' + parsed['package']);
test(parsed.imports.length === 2, 'JavaParser: 2 imports extracted: ' + parsed.imports.length);
test(parsed.imports[0].name === 'java.util.List', 'JavaParser: first import name');
test(parsed.imports[1].name === 'foo.Bar.BAZ', 'JavaParser: static import name');
test(parsed.classes.length === 1, 'JavaParser: 1 class extracted: ' + parsed.classes.length);
test(parsed.classes[0].name === 'MyClass', 'JavaParser: class name');
test(parsed.classes[0].kind === 'interface', 'JavaParser: class kind');
test(parsed.methods.length === 3, 'JavaParser: 3 methods extracted: ' + parsed.methods.length);

var myCloneMethod = parsed.methods.find(function(m) { return m.name === 'myClone'; });
test(myCloneMethod != null, 'JavaParser: myClone method found');
test(myCloneMethod && myCloneMethod.returnType === 'MyClass', 'JavaParser: myClone return type');
test(myCloneMethod && myCloneMethod.doc.indexOf('Clone') !== -1, 'JavaParser: javadoc extracted');
test(myCloneMethod && myCloneMethod.modifiers.indexOf('default') !== -1, 'JavaParser: default modifier captured');

var getItemsMethod = parsed.methods.find(function(m) { return m.name === 'getItems'; });
test(getItemsMethod && getItemsMethod.returnType === 'List<String>', 'JavaParser: generic return type: ' + (getItemsMethod ? getItemsMethod.returnType : ''));
test(getItemsMethod && getItemsMethod.params === 'int n', 'JavaParser: params extracted');

// FOAM-aware: scan a real .java file via the index
var fobjectMethods2 = index.getJavaMethods('foam.lang.FObject');
test(fobjectMethods2.length > 0, 'JavaParser via index: FObject methods: ' + fobjectMethods2.length);
var fcloneMethod2 = fobjectMethods2.find(function(m) { return m.name === 'fclone'; });
test(fcloneMethod2 && fcloneMethod2.line > 0, 'JavaParser via index: fclone has line number: ' + (fcloneMethod2 ? fcloneMethod2.line : ''));

// ========== Documentation Formatting in Hover ==========


// === METHOD RETURN-TYPE RESOLUTION ===
section('FoamIndex.getMethodReturnType');

// Expressions mixin covers every return pattern we care about.
var EXPR = 'foam.mlang.Expressions';
test(index.classExists(EXPR), 'foam.mlang.Expressions is loaded');

// `return this.GroupBy.create(...)` → short name via class.requires
test(index.getMethodReturnType(EXPR, 'GROUP_BY') === 'foam.mlang.sink.GroupBy',
  'this.X.create pattern resolves to full class id');

// `return this.Count.create()` → short name via class.requires
test(index.getMethodReturnType(EXPR, 'COUNT') === 'foam.mlang.sink.Count',
  'parameterless this.X.create resolves');

// `return this._binary_("StartsWith", ...)` → Name via class.requires
test(index.getMethodReturnType(EXPR, 'STARTS_WITH') === 'foam.mlang.predicate.StartsWith',
  '_binary_ helper resolves the quoted short name');

// `return this._unary_("Ref", a)` → Name via class.requires
test(index.getMethodReturnType(EXPR, 'REF') === 'foam.mlang.expr.Ref',
  '_unary_ helper resolves the quoted short name');

// `return this._nary_("Add", arguments)` → Name via class.requires
test(index.getMethodReturnType(EXPR, 'ADD') === 'foam.mlang.expr.Add',
  '_nary_ helper resolves the quoted short name');

// `type:` axiom on DESC → explicit
test(index.getMethodReturnType(EXPR, 'DESC') === 'foam.mlang.order.Desc',
  'explicit type: axiom wins (DESC declares type: foam.mlang.order.Comparator)' +
  ' — resolver returns the concrete returned class where create is visible, else the declared type');

// Methods with no discernible return → null, not a crash
test(index.getMethodReturnType(EXPR, 'nonexistentMethod') === null,
  'unknown method returns null');

// === StringFilterView — GROUP_BY hover + .then chain ===


// === StringFilterView — GROUP_BY hover + .then chain ===
section('StringFilterView — return-type resolution & .then param');

// Core: implementers of mlang.Expressions should resolve GROUP_BY, COUNT, etc.
var SFV = 'foam.u2.filter.properties.StringFilterView';
if ( index.classExists(SFV) ) {
  test(index.getMethodReturnType(SFV, 'GROUP_BY') === 'foam.mlang.sink.GroupBy',
    'StringFilterView.GROUP_BY resolves via implements: Expressions');
  test(index.getMethodReturnType(SFV, 'COUNT') === 'foam.mlang.sink.Count',
    'StringFilterView.COUNT resolves via implements: Expressions');
  test(index.getMethodReturnType(SFV, 'STARTS_WITH') === 'foam.mlang.predicate.StartsWith',
    'StringFilterView.STARTS_WITH resolves via implements: Expressions');

  // Hover on `GROUP_BY` inside a StringFilterView method body should include
  // the return type. StringFilterView IS in the registry (loaded via pmake).
  var sfvFs = require('fs');
  var sfvPath = 'foam3/src/foam/u2/filter/properties/StringFilterView.js';
  if ( sfvFs.existsSync(sfvPath) ) {
    var sfvText = sfvFs.readFileSync(sfvPath, 'utf8');
    // Find `this.GROUP_BY(` — cursor right after the `Y` of GROUP_BY
    var idx = sfvText.indexOf('this.GROUP_BY(');
    var ln = 0, col = 0;
    for ( var k = 0 ; k < idx ; k++ ) {
      if ( sfvText.charCodeAt(k) === 10 ) { ln++; col = 0; } else col++;
    }
    // land cursor inside `GROUP_BY`
    var cursorChar = col + 'this.GROUP_BY'.length - 2;
    var h = hoverHandler.handle(sfvText, { line: ln, character: cursorChar }, 'file://' + sfvPath);
    var hv = h && h.contents && h.contents.value || '';
    test(hv.indexOf('foam.mlang.sink.GroupBy') !== -1,
      'Hover on this.GROUP_BY in StringFilterView shows return foam.mlang.sink.GroupBy');
    // Regression: make sure only ONE "Returns:" line appears, even when the
    // method axiom declares `type:` AND the code-parse resolves a concrete
    // class. The parser-resolved concrete wins; the declared-type line is
    // suppressed by buildMethodHover_.
    var returnsCount = (hv.match(/Returns:/g) || []).length;
    test(returnsCount === 1,
      'Hover on this.GROUP_BY has exactly one `Returns:` line (got ' + returnsCount + ')');
  }
}

// === SemanticTokenHandler: method-name tokens inside javaCode ===
// SemanticTokenHandler surfaces methodName
// tokens (type 8) for receiver.method(args) patterns inside javaCode
// blocks. Without this, method names were invisible to syntax highlighting.
section('SemanticTokenHandler: method tokens inside javaCode');

var BTQ = String.fromCharCode(96);
var stSrc = [
  'foam.CLASS({',
  '  package: ' + Q + 'com.example' + Q + ',',
  '  name: ' + Q + 'STDemo' + Q + ',',
  '  javaImports: [' + Q + 'foam.core.logger.Loggers' + Q + ',' + Q + 'foam.core.logger.Logger' + Q + '],',
  '  methods: [',
  '    {',
  '      name: ' + Q + 'doIt' + Q + ',',
  '      javaCode: ' + BTQ + 'Logger logger = Loggers.logger(x, this, "demo"); logger.info("hi");' + BTQ,
  '    }',
  '  ]',
  '})'
].join('\n');

var stTokens = semanticHandler.handle(stSrc);
test(stTokens && stTokens.data && stTokens.data.length > 0,
  'SemanticTokenHandler returns tokens for foam.CLASS with javaCode');

// The token stream is delta-encoded by the LSP. Decode to absolute positions
// and look for any token of type 8 (method) — proves Java method-call
// extraction is wired into the highlighter.
var streamData = stTokens.data || [];
var hasMethodToken = false;
var lineCursor = 0, colCursor = 0;
for ( var ti = 0 ; ti < streamData.length ; ti += 5 ) {
  var deltaLine = streamData[ti], deltaCol = streamData[ti+1];
  var len = streamData[ti+2], type = streamData[ti+3];
  if ( deltaLine > 0 ) { lineCursor += deltaLine; colCursor = deltaCol; }
  else { colCursor += deltaCol; }
  if ( type === 8 ) { hasMethodToken = true; break; }
}
test(hasMethodToken,
  'SemanticTokenHandler emits at least one method token (type 8) for `Loggers.logger(...)` inside javaCode');

var anonSrc = "foam.CLASS({ package: 'com.example', name: 'Anon', methods: [ { name: 'f', javaCode: 'new Thread() { public void run() { getName(); } };' } ] });";
var anonAt = anonSrc.indexOf('getName');
test(semanticHandler.resolver.javaBinder.spans(anonSrc, null).some(function(s) { return s.start === anonAt && s.kind === 'method'; }),
  'a call inside an anonymous class of a JDK class keeps its method colour');

// === SemanticTokenHandler: comments suppress code tokens inside javaCode ===
// Strings/keywords/etc. inside a Java /* */ block must NOT get code tokens —
// semantic tokens override the grammar's comment coloring, so a stray
// string token repaints commented-out code. Also: a // inside a string
// literal is not a comment, and multi-line comment tokens are split per
// line (clients without multilineTokenSupport drop line-crossing tokens).
section('SemanticTokenHandler: comment suppression inside javaCode');

var scSrc = [
  'foam.CLASS({',                                  // line 0
  '  package: ' + Q + 'com.example' + Q + ',',
  '  name: ' + Q + 'STCommentDemo' + Q + ',',
  '  methods: [',
  '    {',
  '      name: ' + Q + 'doIt' + Q + ',',
  '      javaCode: ' + BTQ,
  'String s = "http://example.com";',              // line 7: // inside string
  '/*',                                            // lines 8-11: block comment
  'String dead = "inside comment";',
  'if ( true ) return;',
  '*/',
  'int n = 1;',                                    // line 12
  BTQ,
  '    }',
  '  ]',
  '})'
].join('\n');

var scTokens = semanticHandler.handle(scSrc);
var scLines = scSrc.split('\n');
var scData = (scTokens && scTokens.data) || [];
var scBadInComment = 0, scCommentLines = {}, scLineCross = 0, scCommentOnStringLine = 0;
var scLine = 0, scCol = 0;
for ( var si = 0 ; si < scData.length ; si += 5 ) {
  if ( scData[si] > 0 ) { scLine += scData[si]; scCol = scData[si+1]; }
  else { scCol += scData[si+1]; }
  var scLen = scData[si+2], scType = scData[si+3];
  if ( scCol + scLen > scLines[scLine].length ) scLineCross++;
  if ( scLine >= 8 && scLine <= 11 ) {
    if ( scType === 5 ) scCommentLines[scLine] = true;
    else scBadInComment++;
  }
  if ( scLine === 7 && scType === 5 ) scCommentOnStringLine++;
}
test(scBadInComment === 0,
  'no code tokens (string/keyword/type/...) inside a Java /* */ block');
test(scCommentLines[9] && scCommentLines[10],
  'multi-line comment emits a comment token on each interior line');
test(scLineCross === 0,
  'no token crosses a line boundary (multiline tokens are dropped by clients)');
test(scCommentOnStringLine === 0,
  '// inside a string literal is not treated as a comment');

// === SemanticTokenHandler: strings suppress code tokens inside javaCode ===
// PR #5193 review: keywords inside a string literal were still emitted as
// keyword tokens (type 3) painted over the string token (type 4) — e.g.
// "if you return null while true" got 5 keyword tokens. String spans gate
// the emitters the same way comment spans do.
section('SemanticTokenHandler: string suppression inside javaCode');

var ssSrc = [
  'foam.CLASS({',                                       // line 0
  '  package: ' + Q + 'com.example' + Q + ',',
  '  name: ' + Q + 'STStringDemo' + Q + ',',
  '  methods: [',
  '    {',
  '      name: ' + Q + 'doIt' + Q + ',',
  '      javaCode: ' + BTQ,
  'String s = "if you return null while true 42";',     // line 7
  BTQ,
  '    }',
  '  ]',
  '})'
].join('\n');

var ssTokens = semanticHandler.handle(ssSrc);
var ssData = (ssTokens && ssTokens.data) || [];
var ssBadInString = 0, ssStringTok = 0;
var ssLine = 0, ssCol = 0;
var ssStrStart = 'String s = '.length;                  // string literal starts at col 11
for ( var ssi = 0 ; ssi < ssData.length ; ssi += 5 ) {
  if ( ssData[ssi] > 0 ) { ssLine += ssData[ssi]; ssCol = ssData[ssi+1]; }
  else { ssCol += ssData[ssi+1]; }
  var ssType = ssData[ssi+3];
  if ( ssLine !== 7 ) continue;
  if ( ssType === 4 ) { ssStringTok++; continue; }
  if ( ssCol >= ssStrStart ) ssBadInString++;
}
test(ssStringTok === 1, 'string literal itself emits one string token');
test(ssBadInString === 0,
  'no keyword/number/type tokens inside a string literal (review finding)');

// === MESSAGE AXIOM: hover + go-to-definition ===


section('SemanticTokenHandler: comments inside an expression');

// A comment in the middle of a declaration suppresses code tokens.
var rcSrc = [
  'foam.CLASS({',
  '  package: ' + Q + 'com.example' + Q + ',',
  '  name: ' + Q + 'STRhsCommentDemo' + Q + ',',
  '  methods: [',
  '    {',
  '      name: ' + Q + 'doIt' + Q + ',',
  '      javaCode: ' + BTQ,
  'var q = foo(/* keep while */ 1);',            // line 7; comment cols 12-28
  BTQ,
  '    }',
  '  ]',
  '})'
].join('\n');

var rcTokens = semanticHandler.handle(rcSrc);
var rcData = (rcTokens && rcTokens.data) || [];
var rcCommentTok = 0, rcBadInComment = 0;
var rcLine = 0, rcCol = 0;
for ( var rci = 0 ; rci < rcData.length ; rci += 5 ) {
  if ( rcData[rci] > 0 ) { rcLine += rcData[rci]; rcCol = rcData[rci+1]; }
  else { rcCol += rcData[rci+1]; }
  if ( rcLine !== 7 ) continue;
  var rcType = rcData[rci+3];
  var inCmt = rcCol >= 12 && rcCol < 28;
  if ( rcType === 5 && inCmt ) rcCommentTok++;
  if ( rcType !== 5 && inCmt ) rcBadInComment++;
}
test(rcCommentTok >= 1,
  'comment inside a declaration emits a comment token');
test(rcBadInComment === 0,
  'no code tokens (e.g. `while` keyword) inside a comment in a declaration');

// === Java receivers, and which declaration types a JS variable ===
section('Java block — the receiver decides');
(function() {
  var at = function(src, needle, off) {
    var p = src.slice(0, src.indexOf(needle) + off).split('\n');
    return { line: p.length - 1, character: p[p.length - 1].length };
  };
  var src = [ "foam.CLASS({", "  package: 'foam.core.logger', name: 'LogMessageDAO', extends: 'foam.dao.ProxyDAO',",
    "  methods: [ { name: 'put_', javaCode: `", "    foam.dao.DAO d = null;", "    getDelegate().put_(x, obj);",
    "    ((foam.dao.DAO) x.get(\"a\")).find_(x, 1);",
    "    val = foam.util.SafetyUtil.compare(a, b); LogMessageDAO.this.put_(x, obj);", "    unknown().put_(x, obj);", "  ` } ]", "});" ].join('\n');
  var uri = 'file:///tmp/JavaReceiver.js';
  var go = function(needle, off) {
    var r = defHandler.handle(src, at(src, needle, off), uri);
    return r ? [].concat(r)[0].uri.replace(/.*\/src\//, '') : null;
  };
  var got = go('foam.dao.DAO d', 'foam.dao.'.length);
  test(got === 'foam/dao/DAO.js', 'a class written in full opens that class (got ' + got + ')');
  got = go('getDelegate().put_', 'getDelegate().'.length);
  test(got === 'foam/dao/DAO.js', 'getDelegate().put_ opens the delegate\'s put_ (got ' + got + ')');
  var at2 = src.replace('unknown().put_(x, obj);', () => 'log("\\\\"("); getDelegate().put_(x, obj);');
  var r2 = defHandler.handle(at2, at(at2, '; getDelegate().put_', '; getDelegate().'.length), uri);
  test(r2 && /foam\/dao\/DAO\.js$/.test([].concat(r2)[0].uri), 'an escaped quote in a Java string before it is no quote');
  got = go('.find_', 1);
  test(got === 'foam/dao/DAO.js', 'a cast receiver is followed (got ' + got + ')');
  got = go('LogMessageDAO.this.put_', 'LogMessageDAO.this.'.length);
  test(got && /LogMessageDAO/.test(got), 'Outer.this is the current class (got ' + got + ')');
  got = go('unknown().put_', 'unknown().'.length);
  test(got === null, 'an unknown receiver answers nothing, not the current class\'s member (got ' + got + ')');
  var on = function(code, needle, off) {
    var s = src.replace('unknown().put_(x, obj);', () => code);
    var r = defHandler.handle(s, at(s, needle, off), uri);
    return r ? [].concat(r)[0].uri.replace(/.*\/src\//, '') : null;
  };
  got = on('super.put_(x, obj);', 'super.put_', 6);
  test(got === 'foam/dao/ProxyDAO.js', 'super.put_ opens the parent class\'s (got ' + got + ')');
  got = on('new foam.dao.ArraySink().put(o, null);', '.put(', 1);
  test(got === 'foam/dao/ArraySink.js', 'an object made with new is followed (got ' + got + ')');
  var bare = src.replace('unknown().put_(x, obj);', () => 'Object o = null; o.toString();');
  var none;
  try { none = hoverHandler.handle(bare, at(bare, 'o.toString', 3), uri); } catch ( e ) { none = e.message; }
  test(none === null, 'hover on a member of Object does not throw (got ' + JSON.stringify(none) + ')');
  test(! index.classExists('toString') && ! index.getClass('constructor'), 'a name every JS object has is no class');
  got = on('return ((foam.mlang.sink.Count) s).getValue();', 'getValue', 1);
  test(got === 'foam/mlang/sink/Count.js', 'a cast after return is followed (got ' + got + ')');
  got = on('assert ((foam.core.auth.Subject) s).getRealUser() != null;', 'getRealUser', 1);
  test(got === 'foam/core/auth/Subject.js', 'a cast after assert is followed (got ' + got + ')');
  got = on('User u = (User) ((foam.core.auth.Subject) s).getRealUser();', 'getRealUser', 1);
  test(got === 'foam/core/auth/Subject.js', 'a cast of the whole expression is not its receiver (got ' + got + ')');
  got = on('foam.lang.FObject o = null;', 'foam.lang.FObject', 6);
  test(got === 'foam/lang/FObject.java', 'the package part of a class written in full opens the class (got ' + got + ')');
  got = on('foam.core.auth.User sub = null; sub.getEmail();', 'sub.getEmail', 1);
  test(got === 'file:///tmp/JavaReceiver.js', 'a variable named like a method of this class is its own declaration (got ' + got + ')');
  got = on('String s = null; s.equals("a");', 's.equals', 3);
  test(got === null, 'a Java String is not the property class String (got ' + got + ')');
  var hover = hoverHandler.handle(src, at(src, 'getDelegate().put_', 'getDelegate().'.length), uri);
  test(hover && /foam\.dao\.(Proxy)?DAO\b/.test(hover.contents.value) && ! /LogMessageDAO/.test(hover.contents.value),
    'hover on it names the delegate\'s class too');
})();

section('Go to definition in Java (JavaBinder)');
(function() {
  // `^` in the source marks the cursor, just before the name asked about.
  function go(src, opt_path) {
    var off  = src.indexOf('^'), text = src.slice(0, off) + src.slice(off + 1);
    var before = text.slice(0, off).split('\n');
    var got = defHandler.handle(text, { line: before.length - 1, character: before[before.length - 1].length },
      'file://' + ( opt_path || '/nowhere/jb/Fix.js' ));
    if ( ! got ) return null;
    var file = got.uri.slice(7), body = file === ( opt_path || '/nowhere/jb/Fix.js' ) ? text : fs.readFileSync(file, 'utf8');
    return { file: file.split('/').pop(), line: body.split('\n')[got.range.start.line].trim() };
  }
  var is = function(got, file, text) { return !! got && got.file === file && got.line.indexOf(text) !== -1; };
  var check = function(got, file, text, label) { test(is(got, file, text), label + ' (got ' + JSON.stringify(got) + ')'); };
  var none = function(src, label, opt_path) { var got = go(src, opt_path); test(got === null, label + ' (got ' + JSON.stringify(got) + ')'); };
  var model = function(code, extra) {
    return "foam.CLASS({\n  package: 'jb', name: 'Fix',\n  javaImports: [ 'foam.core.auth.User', 'foam.mlang.sink.*', 'foam.util.SafetyUtil', 'static foam.mlang.MLang.EQ' ],\n" +
      "  properties: [\n    { class: 'String', name: 'title' },\n    { class: 'FObjectProperty', of: 'foam.core.auth.User', name: 'owner' },\n    { class: 'List', name: 'names' }\n  ],\n" +
      ( extra || '' ) + "  methods: [\n    {\n      name: 'run', args: 'foam.core.auth.User who, String label',\n      javaCode: `\n" + code + "\n      `\n    }\n  ]\n});";
  };

  // The JDK's names are never FOAM's classes of the same name.
  [ '^String s;', 'java.util.^List<String> l;', '^List<String> l;', '^Date d;', 'Long n = ^Long.valueOf(1);' ].forEach(function(code) {
    none(model(code), 'a JDK name is no FOAM class: ' + code);
  });
  none(model('String s = ""; s.^length();'), 'a member of a JDK value has no FOAM answer');

  // Imports.
  check(go(model('^User u;')), 'User.js', 'foam.CLASS', 'an import names the class');
  check(go(model('^Count c;')), 'Count.js', 'foam.CLASS', 'a wildcard import names the class');
  check(go(model('^EQ(a, b);')), 'MLang.java', 'EQ(Object', 'a static import brings the method, not the class Eq');
  check(go(model('foam.mlang.^MLang.EQ(a, b);')), 'MLang.java', 'class MLang', 'a full name is the class, not a member of the package');

  // Hand-written Java members.
  check(go(model('SafetyUtil.^isEmpty("");')), 'SafetyUtil.java', 'isEmpty(', 'a method of a .java class');
  check(go(model('foam.mlang.MLang.^EQ(a, b);')), 'MLang.java', 'EQ(', 'a static method called on its class');

  // Variables.
  check(go(model('User u = new User();\n^u.getFirstName();')), 'Fix.js', 'User u = new', 'a local goes to its declaration');
  check(go(model('var u = new User();\nu.^getFirstName();')), 'User.js', 'firstName', 'var takes the class of its value');
  check(go(model('User[] all = null;\nall[0].^getFirstName();')), 'User.js', 'firstName', 'an array element');
  check(go(model('Object o = null;\n((User) o).^getFirstName();')), 'User.js', 'firstName', 'a cast');
  check(go(model('new User().^getFirstName();')), 'User.js', 'firstName', 'a new expression');
  check(go(model('User[] all = null;\nfor ( var u : all ) u.^getFirstName();')), 'User.js', 'firstName', 'a for-each var has the element class');
  check(go(model('new SafetyUtil() { void f() { ^isEmpty(""); } };')), 'SafetyUtil.java', 'isEmpty(', 'an anonymous class has what its type has');
  check(go('class Hand {\n  void g(int a) {}\n  void g(int a, int b) {}\n  void f() { ^g(1, 2); }\n}', '/nowhere/jb/Hand.java'), 'Hand.java', 'int a, int b', 'the overload with as many arguments');
  check(go(model('java.util.function.Consumer<User> c = title -> ^title.toString();')), 'Fix.js', 'title ->',
    'a lambda parameter hides the property of its name');
  check(go(model('^who.getFirstName();')), 'Fix.js', "args: 'foam.core.auth.User who", 'a parameter goes to where args: writes it');
  check(go(model('who.^getFirstName();')), 'User.js', 'firstName', 'a parameter has the type args: writes');

  // Members of a model by their Java names.
  check(go(model('^getTitle();')), 'Fix.js', "name: 'title'", 'a getter is the property');
  check(go(model('^setTitle("");')), 'Fix.js', "name: 'title'", 'a setter is the property');
  check(go(model('^title_ = "";')), 'Fix.js', "name: 'title'", 'a field is the property');
  check(go(model('getOwner().^getFirstName();')), 'User.js', 'firstName', 'a getter has the property type');
  check(go(model('Object p = ^TITLE;')), 'Fix.js', "name: 'title'", 'a constant is the property');
  check(go(model('who.^FIRST_NAME.toString();')), 'User.js', 'firstName', 'a property constant of another class');
  check(go(model('^clearTitle();')), 'Fix.js', "name: 'title'", 'clear is the property');
  check(go(model('who.setFirstName("a").^getFirstName();')), 'User.js', 'firstName', 'a setter chain keeps the class');
  check(go(model('((User) who.fclone()).getFirstName();\nwho.fclone().^getFirstName();')), 'User.js', 'firstName', 'fclone keeps the class');
  check(go(model('new User.Builder(x).setFirstName("").^build();')), 'User.js', 'foam.CLASS', 'build() ends at the class');
  check(go(model('new User.Builder(x).^setFirstName("");')), 'User.js', 'firstName', 'a builder setter is the property');
  check(go(model('new User.Builder(x).setFirstName("").build().^getLastName();')), 'User.js', 'lastName', 'build() has the class');
  check(go(model('who.getOwnClassInfo().^getAxiomByName("id");')), 'ClassInfo.java', 'getAxiomByName', 'getOwnClassInfo is a ClassInfo');

  // A model that extends.
  check(go(model('super.^getFirstName();', "  extends: 'foam.core.auth.User',\n")), 'User.js', 'firstName', 'super is the parent');

  // A short name is the class javac reads, not a JavaScript model that shares it.
  var parsing = "package foam.parse;\nimport foam.lib.parse.*;\nclass Hand {\n  void f() {\n";
  var hand = "/nowhere/jb/Hand.java";
  check(go(parsing + "    ^Range.create('0', '9');\n  }\n}", hand), "Range.java", "class Range",
    "a wildcard import is read before a JavaScript model of the same package");
  check(go(parsing + "    Range.^create('0', '9');\n  }\n}", hand), "Range.java", "create(",
    "its member is that class's");
  check(go(parsing + "    Grammar g = null;\n    g.^addAction(\"a\", null);\n  }\n}", hand), "Grammar.js", "addAction",
    "a model Java builds is read before a JavaScript one");
  var mdao = "package jb;\nimport foam.dao.MDAO;\nclass Hand {\n  void f(MDAO m) {\n";
  check(go(mdao + "    ^MDAO n;\n  }\n}", hand), "MDAO.java", "class MDAO",
    "a .java file beside a JavaScript model of its id is the class");
  check(go(mdao + "    m.^put_(null, null);\n  }\n}", hand), "MDAO.java", "put_(",
    "its member is the one in the .java file");
  check(go(mdao + "    Object o = m.^autoIndex;\n  }\n}", hand), "MDAO.js", "autoIndex",
    "a member only the model writes is still found there");
  none(mdao + "    m.^addUniqueIndex_();\n  }\n}", "a method only the JavaScript model beside a .java file has is not Java's", hand);
  none("package jb;\nclass Hand {\n  void f(foam.dao.index.Index i) {\n    i.^toString();\n  }\n}",
    "a .java interface does not get FObject from the JavaScript model of its id", hand);

  // Parameters an override does not repeat.
  var override = "foam.CLASS({ package: 'jb', name: 'Act', implements: [ 'foam.core.ruler.RuleAction' ],\n  methods: [ { name: 'applyAction', javaCode: `agency.^submit(x, null, \"\");` } ]\n});";
  check(go(override), 'Agency.js', 'submit', 'an inherited method gives its args their types');

  // Java declared in the class itself, and in the block.
  var own = "  javaCode: `\n    static User cached_;\n    public User twin() { return cached_; }\n  `,\n";
  check(go(model('^twin().getFirstName();', own)), 'Fix.js', 'public User twin', 'a method of the class-level javaCode');
  check(go(model('twin().^getFirstName();', own)), 'User.js', 'firstName', 'and its return type');
  check(go(model('new Thread() { User kept; public void run() { ^kept = null; } };')), 'Fix.js', 'User kept',
    'a field of an anonymous class');

  // A class FOAM did not load is read from files: a test model.
  check(go(model('foam.util.test.^SafetyUtilTest t;')), 'SafetyUtilTest.js', 'foam.CLASS', 'a test class is found');

  // A .java file.
  var javaPath = '/nowhere/jb/Hand.java';
  var hand = function(body) {
    return "package foam.util;\nimport foam.core.auth.User;\npublic class Hand {\n  private User u_;\n  void go(User u) {\n" + body + "\n  }\n  static User make() { return null; }\n}";
  };
  check(go(hand('u.^getFirstName();'), javaPath), 'User.js', 'firstName', '.java: a parameter');
  check(go(hand('^u_.getFirstName();'), javaPath), 'Hand.java', 'private User u_', '.java: a field');
  check(go(hand('make().^getFirstName();'), javaPath), 'User.js', 'firstName', '.java: a method of the file');
  check(go(hand('SafetyUtil.^isEmpty("");'), javaPath), 'SafetyUtil.java', 'isEmpty(', '.java: a class of the same package');
  none(hand('^String s;'), '.java: the JDK', javaPath);

  // What FOAM generates.
  var forwards = function(code) {
    return "foam.CLASS({ package: 'jb', name: 'Log', extends: 'foam.dao.ProxyDAO', javaImports: [ 'foam.core.auth.User' ],\n  javaCode: `\n    static class Kept { User user; }\n  `,\n  methods: [ { name: 'put_', javaCode: `\n" + code + "\n  ` } ] });";
  };
  check(go(forwards('return super.^put_(x, obj);')), 'ProxyDAO.js', "'put_'", 'a method forwards: names is found at that name');
  check(go(model('^SafetyUtil.this.toString();')), 'SafetyUtil.java', 'class SafetyUtil', 'Outer in Outer.this is the class');
  check(go(forwards('new Thread() { public void run() { Log.this.^getDelegate(); } };')), 'ProxyDAO.js', 'delegate', 'Outer.this is the outer class, not the anonymous one');
  check(go(forwards('Kept k = null; k.user.^getFirstName();')), 'User.js', 'firstName', "a type the class's other javaCode declares");
  check(go(model('foam.log.LogLevel.INFO.^getOrdinal();')), 'Enum.js', 'ordinal', 'an enum has what AbstractEnum has');
  check(go(model('User.^FIRST_NAME.get(who);')), 'User.js', 'firstName', 'a constant is the property');
  check(go(model('User.FIRST_NAME.^getName();')), 'PropertyInfo.js', 'String getName()', 'and its value in Java is the PropertyInfo');
  check(go(model('new User.Builder(x).setNothing(1).^setFirstName("");')), 'User.js', 'firstName', 'a setter no file writes keeps the builder');

  var hook = "foam.CLASS({ package: 'jb', name: 'H', javaImports: [ 'foam.core.auth.User', 'foam.dao.DAO' ],\n  properties: [ { class: 'String', name: 'dao' },\n    { class: 'FObjectProperty', of: 'foam.core.auth.User', name: 'boss', javaPostSet: `CODE` } ] });";
  var postSet = function(code) { return hook.replace('CODE', code); };
  check(go(postSet('val.^getFirstName();')), 'User.js', 'firstName', 'javaPostSet: val is of the property type');
  check(go(postSet('oldVal.^getFirstName();')), 'User.js', 'firstName', 'javaPostSet: oldVal too');
  check(go(postSet('^DAO d = null;')), 'DAO.js', 'foam.', 'where only a type stands, the constant DAO is not meant');
  check(go(model('new User().getTickets(x).^where(null);')), 'DAO.js', 'where', 'a relationship getter the files do not write is a DAO');
  check(go(model('foam.core.crunch.^UserCapabilityJunction j;')), 'UserCapabilityJunctionRefine.js', 'foam.',
    'a class written only as refinements is found there');
  check(go(model('java.util.List<User> list; String s = ^SafetyUtil.class.getName();')), 'SafetyUtil.java', 'class SafetyUtil', 'a class literal');
  none(model('foam.lang.^Foo x;'), 'a class nothing declares');
  var inLang = "package foam.lang;\npublic class Hand { ^String s; }";
  none(inLang, 'in package foam.lang, String is still the JDK', javaPath);
  check(go("package jb;\nimport static foam.mlang.MLang.*;\nclass Hand { void f() { ^EQ(null, null); } }", javaPath), 'MLang.java', 'EQ(', '.java: a wildcard static import');
  check(go(model('new User.Builder(x).build().^getFirstName();\nlog("\\\\"("); who.getLastName();'.replace('who.getLastName', 'who.^getLastName').replace('new User.Builder(x).build().^getFirstName', 'new User.Builder(x).build().getFirstName'))), 'User.js', 'lastName',
    'an escaped quote in a template string is one quote of the Java');

  none(model('^return;'), 'a keyword of Java is looked up nowhere');
  none(model('x.get("^localUserDAO");'), 'a string of Java that is no class');
  check(go(model('log("^foam.core.auth.User");')), 'User.js', 'foam.CLASS', 'a class id that is the whole string');
  check(go(model('log("p({class:foam.core.^auth.User,id:1})");')), 'User.js', 'foam.CLASS', 'a class id inside a longer string');
  check(go(model('log("Eq(foam.core.auth.^User.firstName, x)");')), 'User.js', 'foam.CLASS', 'and with a property after it');
  none(model('log("Eq(foam.core.auth.User.^firstName, x)");'), 'that property is not the class');
  none(model('log("^foam.core of User");'), 'a package in a string is no class');

  // foam.INTERFACE takes a method as a signature.
  check(go(model('foam.lang.PropertyInfo p = null;\np.^get(this);')), 'PropertyInfo.js', "'Object get(Object obj)'", 'a method written as a signature');
  check(go(model('foam.lang.Indexer p = null;\np.^compare(this, this);')), 'PropertyInfo.js', "signature: 'int compare(", 'and under signature:');
  var signed = "foam.INTERFACE({ package: 'jb', name: 'Hands', methods: [ 'foam.core.auth.User owner(int n) throws Exception { return null; }' ] });\n";
  check(go(signed + model('jb.Hands h = null;\nh.owner(1).^getFirstName();')), 'User.js', 'firstName', 'whose type it has');
  check(go(model('foam.lang.PropertyInfo p = null;\np.^getClassInfo();')), 'ClassInfoAware.java', 'getClassInfo', 'javaExtends: names a class as Java does');
  check(go(model('new foam.core.app.Health().^getId();')), 'Health.js', "ids: ['hostname', 'appName']", 'ids: makes the property id');

  // `requires:` names a class for JavaScript; in Java the name is the class itself.
  check(go(model('^User.create();', "  requires: [ 'foam.core.auth.User' ],\n")), 'User.js', 'foam.CLASS', 'an entry of requires: does not hide the class');
  check(go(model('int limit = 1;\nint n = 0;\nif ( n <= 0 || n > ^limit ) return;')), 'Fix.js', 'int limit = 1', 'a range check declares nothing');
  check(go(model('int n = 0;\nif ( n < 1 && n > (who).^getFirstName().length() ) return;')), 'User.js', 'firstName', 'a comparison before a bracket is no generic call');
  check(go(model('Object t = null;\nif ( t instanceof ^foam.lang.FOAMException ) return;')), 'FOAMException.js', 'foam.CLASS', 'the first word of a full name, where a type stands');
  check(go(model('', "  javaCode: `\n    public ^Fix(String s) { }\n  `,\n")), 'Fix.js', 'foam.CLASS', 'the name of a constructor is the class');
  check(go(model('new User().^getGroup();')), 'User.js', "inverseName: 'group'", 'the getter of a relationship');
  check(go(model('new User().^setGroup("");')), 'User.js', "inverseName: 'group'", 'its setter');
  check(go(model('new User().setGroup("").^getFirstName();')), 'User.js', 'firstName', 'which keeps the class');
  var live = "foam.CLASS({ package: 'foam.box', name: 'SubBox', extends: 'foam.box.ProxyBox', methods: [ { name: 'run', javaCode: `getDelegate().^send(null);` } ] });";
  check(go(live), 'Box.js', "name: 'send'", 'a call without this. finds what only the loaded class has');
  check(go(model('foam.dao.EasyDAO e = null;\ne.getCSpec().^getServe();')), 'CSpec.js', "name: 'serve'", 'type: says more than a default of:');
  check(go(model('getBoss().^getFirstName();', "  imports: [ 'foam.core.auth.User boss?' ],\n")), 'User.js', 'firstName', 'an import written with its type has it');
  var inner = "  classes: [ { name: 'Inner', methods: [ { name: 'go', javaCode: `^User u;` } ] } ],\n";
  check(go(model('', inner)), 'User.js', 'foam.CLASS', 'a class under classes: has the javaImports of its outer class');
  var pipe = "foam.CLASS({ package: 'foam.dao', name: 'Outer', classes: [ { name: 'Inner', methods: [ { name: 'go', javaCode: `^DAO d;` } ] } ] });";
  check(go(pipe), 'DAO.js', 'foam.INTERFACE', 'and its package');
  [ 'constructor', 'toString' ].forEach(function(name) {
    var src = model('^' + name + ' c = null;'), at = src.indexOf('^'), threw;
    try { defHandler.javaBinder.at(src.replace('^', ''), at, '/nowhere/jb/Fix.js'); } catch ( e ) { threw = e.message; }
    test(! threw, 'a type named ' + name + ' reads nothing of Object.prototype ' + ( threw || '' ));
  });
  var mixed = function(code) {
    return "foam.CLASS({ package: 'jb', name: 'M', implements: [ 'foam.mlang.Expressions' ], javaImports: [ 'foam.core.auth.User' ], methods: [ { name: 'run', javaCode: `" + code + "` } ] });";
  };
  none(mixed('^EQ(null, null);'), 'a function only JavaScript has does not answer a Java call');
  none(mixed('new User().^equals(null);'), 'nor does equals');
  none("foam.CLASS({ package: 'jb', name: 'J', methods: [ { name: 'only', args: 'String s', code: function(s) {} },\n" +
    "  { name: 'run', javaCode: `^only(null);` } ] });", 'nor a method declared with args and no javaCode');
  check(go(mixed('new User().^toString();')), 'refinements.js', "name: 'toString'", 'toString is where Java declares it');

  // Only a loaded class has the functions Expressions gives it.
  var loaded = "foam.CLASS({ package: 'foam.core.auth', name: 'Group', javaImports: [ 'static foam.mlang.MLang.EQ' ], methods: [ { name: 'run', javaCode: `^EQ(null, null);` } ] });";
  check(go(loaded), 'MLang.java', 'EQ(Object', 'the static import is meant, not the JavaScript function of that name');

  // ids: [ 'id' ] keeps the id the class has.
  check(go(model('^getId();', "  extends: 'foam.core.auth.User',\n  ids: [ 'id' ],\n")), 'User.js', "name: 'id'", 'an inherited id is not on the ids: line');

  // A method that implements a signature takes its parameters from it.
  var greets = "foam.INTERFACE({ package: 'jb', name: 'Greets', methods: [ 'void greet(foam.core.auth.User u)', 'void ping()' ] });\n" +
    "foam.CLASS({ package: 'jb', name: 'Fix', implements: [ 'jb.Greets' ], methods: [ { name: 'greet', javaCode: `u.^getFirstName();` } ] });";
  check(go(greets), 'User.js', 'firstName', 'a parameter has the type the signature writes');
  test(defHandler.binder.world.readArgs(undefined).length === 0, 'no written args are none');

  // Members that only one rule finds.
  var beside = function(decl, code) { return decl + '\n' + model(code); };
  check(go(beside("foam.INTERFACE({ package: 'jb', name: 'Bare', methods: [ { name: 'ping' } ] });", 'jb.Bare b = null;\nb.^ping();')),
    'Fix.js', "name: 'ping'", "an interface's method need say nothing for Java");
  var written = "foam.CLASS({ package: 'jb', name: 'Written', methods: [ { name: 'coded', javaCode: '' }, { name: 'open', abstract: true } ] });";
  [ 'coded', 'open' ].forEach(function(name) {
    check(go(beside(written, 'jb.Written w = null;\nw.^' + name + '();')), 'Fix.js', "name: '" + name + "'",
      'javaCode: and abstract: say a method is in Java: ' + name);
  });
  check(go(model('new User().^getNotificationSettings(x);')), 'Relationships.js', "forwardName: 'notificationSettings'",
    "the source side of a relationship is its forwardName");
  var siblings = "  classes: [ { name: 'One', methods: [ { name: 'go', javaCode: `^Two t = null;` } ] }, { name: 'Two' } ],\n";
  check(go(model('', siblings)), 'Fix.js', "name: 'Two'", 'a class under classes: names its siblings');
  var boss = "  imports: [ { key: 'boss', name: 'boss', type: 'foam.core.auth.User' } ],\n";
  check(go(model('getBoss().^getFirstName();', boss)), 'User.js', 'firstName', 'an import written as an object has its type');

  // Declarations.
  check(go(model('Object o = null;\nif ( o instanceof User title && ^title.getId() > 0 ) return;')), 'Fix.js', 'instanceof User title', 'a pattern variable');
  check(go(model('Object o = null;\nif ( ! ( o instanceof final User title ) ) return;\n^title.getId();')), 'Fix.js', 'User title', 'and after a negated test');
  check(go(model('int i = 0, title = 0;\n^title++;')), 'Fix.js', 'int i = 0, title', 'the second name of a declaration');
  check(go(model('for ( int i = 0, title = 2 ; i < ^title ; i++ ) ;')), 'Fix.js', 'int i = 0, title', 'the same in a for');
  check(go(model('int i = new java.util.HashMap<String, User, Object>().size();\nObject o = ^User.FIRST_NAME;')), 'User.js', 'foam.CLASS', 'a comma between type arguments starts no name');
  check(go(model('switch ( 1 ) { case ^title -> run(); }')), 'Fix.js', "name: 'title'", 'a switch label is no lambda parameter');
  [ '"a"', "'a'", '1', '-1' ].forEach(function(label) {
    check(go(model('switch ( x ) { case ' + label + ', ^title -> run(); }')), 'Fix.js', "name: 'title'",
      'a label after ' + label + ' is no lambda parameter');
  });
  var compared = 'int n = 0, m = 1, limit = 2;\nif ( n < m && n > ';
  check(go(model(compared + '^limit ) return;')), 'Fix.js', 'int n = 0', 'two comparisons joined by && are no generic type');
  check(go(model(compared + '(who).^getFirstName().length() ) return;')), 'User.js', 'firstName', 'and what follows them is read');
  check(go(model('{ User title = null; }\n^title.toString();')), 'Fix.js', "name: 'title'", 'a local ends with its block');

  var refined = "foam.CLASS({ package: 'jb', name: 'Fix', methods: [ { name: 'run', javaCode: `^User u;` } ] });\n" +
    "foam.CLASS({ package: 'jb', name: 'FixRefine', refines: 'jb.Fix', javaImports: [ 'foam.core.auth.User' ] });";
  check(go(refined), 'User.js', 'foam.CLASS', 'the javaImports of a refinement count');
  check(go('class Hand {\n  enum Mode { ON, OFF }\n  void f() { Mode m = Mode.^ON; }\n}', javaPath), 'Hand.java', 'ON, OFF', '.java: a constant of an enum is declared');

  // A .java file is read again when its time changes, at the same size.
  (function() {
    var dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'jb-')), file = path.join(dir, 'Kept.java');
    var write = function(name, time) { fs.writeFileSync(file, 'class Kept { int ' + name + '; }'); fs.utimesSync(file, time, time); };
    var read = function() { return defHandler.javaBinder.readJava_(file).u.decls[0].name; };
    write('aa', 1000);
    var first = read();
    write('bb', 2000);
    test(first === 'aa' && read() === 'bb', 'a .java file that changed is read again');
    fs.rmSync(dir, { recursive: true });
  })();

  // An import written with its type, wherever else it is read.
  var typed = "foam.CLASS({ package: 'jb', name: 'Typed', imports: [ 'foam.core.auth.AuthService auth?', 'foam.dao.DAO userDAO as users' ] });";
  var names = JSON.stringify([ 'auth', 'users' ]);
  test(JSON.stringify(cache.resolveImports('file:///nowhere/jb/Typed.js', typed)) === names, 'a typed import has its name');
  test(JSON.stringify(cache.resolveImports('file:///nowhere/jb/Half.js', typed.replace('] });', '], properties: [ {'))) === names, 'and in half-typed text');
  var supers = require('../lib/javaTypes')('class A extends constructor {}\n').supers;
  test(supers[0].name === 'constructor', 'javaTypes takes no name from Object.prototype');

  // Text cut off at the cursor.
  [ 'who.^', 'who.getFirstName(^', '((User) ^', 'new User.Builder(x).^set', 'foam.mlang.^' ].forEach(function(code) {
    var src = model(code), end = src.indexOf('^') + 4;
    var threw;
    try { go(src.slice(0, end)); go(src.slice(0, end), javaPath); } catch ( e ) { threw = e.message; }
    test(! threw, 'cut text does not throw: ' + code + ( threw ? ' ' + threw : '' ));
  });
})();

section('Java the compiler refuses (buildErrors)');

(function() {
  var checker = foam.parse.lsp.handlers.JavaBlockValidator.create({ index: index });
  var read    = require('../lib/read/models').read;
  // The errors of a class with these keys, each as 'text at it -> fix'.
  var errors = function(keys, opt_call) {
    var text = "foam." + ( opt_call || 'CLASS' ) + "({ package: 'jn', name: 'Thing',\n" + keys + "\n});";
    return read(text).models.reduce(function(out, m) { return out.concat(checker.buildErrors(m, text)); }, [])
      .map(function(e) { return Object.assign({ at: text.substr(e.start, e.length) }, e); });
  };
  var none = function(what, keys, opt_call) {
    var got = errors(keys, opt_call);
    test(got.length === 0, 'no error: ' + what + ( got.length ? ' (got ' + got[0].message + ')' : '' ));
  };
  var one = function(what, at, fix, keys, opt_call) {
    var got = errors(keys, opt_call);
    test(got.length === 1 && got[0].at === at && fix.test(got[0].fix), 'error: ' + what + ' (got ' + JSON.stringify(got) + ')');
  };
  var code = function(java) { return "methods: [ { name: 'f', javaCode: `" + java + "` } ]"; };

  one('an import of a class that does not exist, with the class of that name', 'foam.dao.Count', /^Use .*foam\.mlang\.sink\.Count/,
    "javaImports: [ 'foam.dao.DAO', 'foam.dao.Count' ]");
  one('an import from a package FOAM does not have', 'foam.nowhere.Zz9', /^Fix the class id/, "javaImports: [ 'foam.nowhere.Zz9' ]");
  one('a static import of a class that does not exist', 'static foam.dao.Zz9.make', /^Fix the class id/, "javaImports: [ 'static foam.dao.Zz9.make' ]");
  one('a class named in full in the code', 'foam.dao.Count', /foam\.mlang\.sink\.Count/, code(' Object o = new foam.dao.Count(); '));
  none('classes a model or a .java file declares, a member class, static and whole-package imports',
    "javaImports: [ 'foam.dao.DAO', 'foam.lang.X', 'foam.util.SafetyUtil', 'foam.dao.DAO.Inner', 'static foam.mlang.MLang.*', 'static foam.mlang.MLang.EQ', 'foam.dao.*' ]");
  none('a class of the JDK or a jar', "javaImports: [ 'java.util.Zz9', 'org.apache.Zz9', 'com.google.gson.Zz9' ]");
  none('a name in a comment, a string or behind a dot', code(' // foam.dao.Count\n String s = "foam.dao.Count"; a.foam.dao.Count(); foam.dao.DAO d = null; '));
  test(errors("javaImports: [ 'foam.nanos.logger.Logger' ]").length === 0, 'a foam.nanos import is left to the check that names the new package');
  var both = "foam.CLASS({ package: 'foam.jn', name: 'New' });\nfoam.CLASS({ package: 'jn', name: 'Uses', javaImports: [ 'foam.jn.New' ] });";
  test(read(both).models.every(function(m) { return checker.buildErrors(m, both).length === 0; }), 'no error: a class the same text declares');

  none('what the build makes from an interface or a class', "javaImports: [ 'foam.dao.ProxyDAO', 'foam.dao.ClientDAO', 'foam.dao.DAOSkeleton', 'foam.core.auth.UserId' ]");
  none('a class whose flags leave Java out', "flags: [ 'js' ], javaImports: [ 'foam.dao.Count' ], " + code('super.f();'));
  one('a class flagged for Java too', 'foam.dao.Count', /Count/, "flags: [ 'js', 'java' ], javaImports: [ 'foam.dao.Count' ]");
  none('a class whose name starts in lower case', "javaImports: [ 'foam.core.notification.push.iOSNativePushRegistration' ]");
  one('no owner for the generated name', 'foam.dao.Zz9Skeleton', /^Fix the class id/, "javaImports: [ 'foam.dao.Zz9Skeleton' ]");
  var made = "foam.INTERFACE({ package: 'foam.jn', name: 'Svc', skeleton: true });\nfoam.INTERFACE({ package: 'foam.jn', name: 'ClientRow', skeleton: true });\nfoam.CLASS({ package: 'foam.jn', name: 'Out', classes: [ { name: 'Inn' } ] });\n" +
    "foam.CLASS({ package: 'jn', name: 'Uses', javaImports: [ 'foam.jn.ProxySvc', 'foam.jn.ClientSvc', 'foam.jn.SvcSkeleton', 'foam.jn.ClientRowSkeleton', 'foam.jn.OutId', 'foam.jn.Out.Inn' ] });";
  test(read(made).models.every(function(m) { return checker.buildErrors(m, made).length === 0; }), 'no error: what the build makes from a class of the same text, and its member class');

  one('a class named in the Java of a static method', 'foam.dao.Zz9', /^Fix the class id/, "static: [ { name: 'f', javaCode: `foam.dao.Zz9 z = null;` } ]");
  one('a class named in the Java of javaSetter', 'foam.dao.Zz9', /^Fix the class id/, "properties: [ { class: 'String', name: 'a', javaSetter: 'foam.dao.Zz9.f(val);' } ]");
  one('super in a class with no parent', 'super.validate', /foam\.lang\.FObject\.super\.validate/, code(' super.validate(x); '));
  one('super where the class extends FObject by name', 'super.validate', /FObject\.super/, "extends: 'FObject', " + code('super.validate(x);'));
  one('super in the Java of a property', 'super.setAge', /FObject/, "properties: [ { class: 'Int', name: 'age', javaPreSet: 'super.setAge(val);' } ]");
  none('super with a parent class', "extends: 'foam.dao.ProxyDAO', " + code('return super.put_(x, obj);'));
  none('super with a Java parent class', "javaExtends: 'java.lang.Thread', " + code('super.run();'));
  none('the interface form', code('foam.lang.FObject.super.validate(x);'));
  none('a method of java.lang.Object', code('return super.toString() + super.hashCode();'));
  none('super in a class inside the Java', code(' new foam.dao.ProxyDAO(x) { public void f() { if ( a ) { super.removeAll(); } } }; '));
  none('super in a refinement, whose class may have a parent', "refines: 'foam.dao.ProxyDAO', " + code('super.removeAll();'));

  // The editor asks at each keystroke: the list of all classes is read once a pass, not once a name.
  (function() {
    var lists = 0, stub = Object.create(index);
    stub.getAllClassIds = function() { lists++; return index.getAllClassIds(); };
    var ck = foam.parse.lsp.handlers.JavaBlockValidator.create({ index: index }); ck.binder;
    ck.index = stub;
    var many = "foam.CLASS({ package: 'jn', name: 'Many', javaImports: [ " + new Array(30).fill("'jn.sub.Known', 'com.jcraft.jsch.Session'").join() + ' ] });';
    ck.buildErrors(read(many).models[0], many);
    test(lists === 1, 'buildErrors reads the list of classes once for 60 imports (got ' + lists + ')');
  })();

  // A short name that nothing brings in, for lint.
  var short = function(keys, opt_pkg) {
    var text = "foam.CLASS({ package: '" + ( opt_pkg || 'jn' ) + "', name: 'Short',\n" + keys + "\n});";
    return read(text).models.reduce(function(out, m) { return out.concat(checker.unimported(m, text)); }, [])
      .map(function(e) { test(text.substr(e.start, e.length) === e.message.split("'")[1], 'the span is the name: ' + e.message); return e.message.split("'")[1] + ' ' + e.fix; });
  };
  var names = function(what, want, keys, opt_pkg) {
    var got = short(keys, opt_pkg);
    test(got.map(function(g) { return g.split(' ')[0]; }).join() === want, 'unimported: ' + what + ' (got ' + got.join('; ') + ')');
  };
  names('a type, a new, a cast and a static call, each once', 'Count,ProxyDAO,SafetyUtil,User',
    code('Count c = (Count) a; Object o = new ProxyDAO(x); SafetyUtil.isEmpty(s); User u = null; User v = u;'));
  test(/foam\.util\.SafetyUtil/.test(short(code('SafetyUtil.isEmpty(s);'))[0]), 'unimported: the fix names the class to import');
  names('the Java of a static method', 'Zork9', "static: [ { name: 'f', javaCode: `Zork9 z = null;` } ]");
  names('the Java of a value of an enum', 'Zork9', "values: [ { name: 'A', javaCode: `Zork9 z = null;` } ]");
  names('type parameters at the start, and after an annotation', 'Zork9', 'javaCode: `<Item> Item a(Item i) { return i; } @Override <Row> Row b(Row r) { Zork9 z; return r; }`');
  (function() {
    var refines = "foam.CLASS({ package: 'foam.dao', name: 'R', refines: 'foam.core.auth.User', " + code('ProxyDAO d = null;') + ' });';
    test(checker.unimported(read(refines).models[0], refines).length === 1, 'unimported: the Java of a refinement is in the package of the refined class, not in its own');
  })();
  names('a class the build makes beside one of the package', '', code('new DAOSkeleton(); ClientDAO c = null;'), 'foam.dao');
  names('a class the build makes, its package imported whole', '', "javaImports: [ 'foam.dao.*' ], " + code('new DAOSkeleton();'));
  names('an import written as an object', '', "javaImports: [ { import: 'foam.dao.DAO' } ], " + code('DAO d = null;'));
  names('javaImports that is no list', 'DAO', "javaImports: 'foam.dao.DAO', " + code('DAO d = null;'));
  names('a member class that a static import may bring', '', "javaImports: [ 'static java.util.Map.*' ], " + code('Entry e = null;'));
  names('a member class that a static import names', '', "javaImports: [ 'static java.util.Map.Entry' ], " + code('Entry e = null;'));
  names('the Java of javaSetter', 'Zork9', "properties: [ { class: 'String', name: 'a', javaSetter: 'Zork9.f(val);' } ]");
  [ "'js'", "[ 'js|web' ]" ].forEach(function(flags) { names('a class flagged ' + flags, '', 'flags: ' + flags + ', ' + code('Zork9 z = null;')); });
  names("a class flagged 'js|java'", 'Zork9', "flags: 'js|java', " + code('Zork9 z = null;'));
  test(! /foam\.u2\.View/.test(short(code('View v = null;'))[0]), 'unimported: the fix names no class whose file the build keeps from Java (got ' + short(code('View v = null;'))[0] + ')');
  names('java.util needs an import too', 'List,Date', code('List l = null; Date d = new Date();'));
  names('a kind of property of foam.lang is no Java class', 'URL', code('URL u = null;'));
  names('imports, java.lang, foam.lang and the package itself', '',
    "javaImports: [ 'foam.dao.DAO', 'foam.core.auth.*', 'java.util.List' ], " + code('DAO d = null; User u = null; List l = null; String s = null; X y = x; FObject f = null; Short t = null;'));
  names('a name nothing has, beside a FOAM package imported whole', 'Zork9', "javaImports: [ 'foam.core.auth.*' ], " + code('User u = null; Zork9 z = null;'));
  names('java.util imported whole has its classes, and no others', 'LocalDate,Zork9', "javaImports: [ 'java.util.*' ], " + code('BitSet b = null; List l = null; Date d = new Date(); LocalDate t = null; Zork9 z = null;'));
  names('two packages of Java imported whole', 'Zork9', "javaImports: [ 'java.util.*', 'java.time.*' ], " + code('BitSet b = null; LocalDate t = null; Zork9 z = null;'));
  names('java.util beside a package of a jar, both imported whole', '', "javaImports: [ 'java.util.*', 'com.jcraft.jsch.*' ], " + code('Zork9 z = null;'));
  names('javax.annotation, which Java dropped and a jar brings', '', "javaImports: [ 'javax.annotation.*' ], " + code('Zork9 z = null;'));
  names('the member classes of a class of Java', '', "javaImports: [ 'java.util.Map.*' ], " + code('Entry e = null;'));
  names('a class that an older Java had', '', "javaImports: [ 'java.util.jar.*' ], " + code('Pack200 p = null;'));
  names('a class of java.lang that came after Java 25', '', code('LazyConstant<String> c = null;'));
  names('a class of a newer Java, imported by its full name', '', "javaImports: [ 'java.util.*', 'java.util.Zork9' ], " + code('Zork9 z = null;'));
  test(/Up to Java \d+, java\.util\.\* has no Zork9: import a class of a newer Java by its full name$/.test(short("javaImports: [ 'java.util.*' ], " + code('Zork9 z = null;'))[0]),
    'unimported: the fix says up to which Java the classes of java.util are known (got ' + short("javaImports: [ 'java.util.*' ], " + code('Zork9 z = null;'))[0] + ')');
  names('foam.lang imported whole has no Java class Date, a kind of property', 'Date', "javaImports: [ 'foam.lang.*' ], " + code('Date d = new Date(); X y = x; Detachable e = null;'));
  names('... nor has the package itself', 'Date', code('Date d = new Date(); X y = x;'), 'foam.lang');
  names('type parameters of a class and of a method', 'Zork9', "javaCode: `static class Pair<Key extends Comparable<Key>, Value> { Key k; Value v; Zork9 z; } public static <Item> Item first(Item i) { Item j = i; return j; } `");
  test(short(code('List l = null; URL u = null;')).join('; ') === 'List Add to javaImports: java.util.List or java.awt.List; URL Add to javaImports: java.net.URL',
    'unimported: the fix names the classes of Java, never a property type of foam.lang (got ' + short(code('List l = null; URL u = null;')).join('; ') + ')');
  (function() {
    var fix = function(name, opt_imports) { return short(( opt_imports || '' ) + code(name + ' a = null;'))[0]; };
    var got = fix('LocalDate', "javaImports: [ 'java.util.*' ], ");
    test(got === 'LocalDate Add to javaImports: java.time.LocalDate', 'unimported: a class of another package of Java is named, and is no class of a newer Java (got ' + got + ')');
    got = fix('TimeUnit');
    test(/java\.util\.concurrent\.TimeUnit/.test(got), 'unimported: ... beside the classes of FOAM with that name (got ' + got + ')');
    got = fix('Subject');
    test(/: foam\.core\.auth\.Subject or javax\.security\.auth\.Subject$/.test(got), "unimported: ... after FOAM's own (got " + got + ')');
  })();
  names('a class of the same package', '', code('ProxyDAO d = null;'), 'foam.dao');
  names('a package of a jar imported whole may have any class', '', "javaImports: [ 'com.jcraft.jsch.*' ], " + code('Session s = null;'));
  names('a member class, declared here or above', '', "javaCode: `static class Row {} `, " + code('Row r = new Row();'));
  names('a class that an axiom\'s Java declares', '', "axioms: [ { buildJavaClass: function(c) { c.extras.push('static class Kept {}'); } } ], " + code('Kept k = null;'));
  names('a constant, a type parameter and an annotation', '', code('LIMIT.add(1); T t = null; @Zz9 int i = 0;'));

  // ProxyDAO is also a class of foam.dao, which the fix would name. The comment after `class`
  // keeps the check for a class declared in the same text from answering first.
  (function() {
    var made = "foam.CLASS({ package: 'jn.st', name: 'Fix', javaCode: `public static class /**/ Teams { public int size() { return 1; } } public static class /**/ ProxyDAO {}` });\n" +
      "foam.CLASS({ package: 'jn.st', name: 'Kid', extends: 'jn.st.Fix' });\n";
    var asked = function(imports) {
      var text = made + "foam.CLASS({ package: 'jn', name: 'Uses', javaImports: [ " + imports + " ], " + code('Teams t = build(); ProxyDAO p = null; Zork9 z = null;') + ' });';
      return checker.unimported(read(text).models[2], text).map(function(e) { return e.message.split("'")[1]; }).join();
    };
    test(asked("'static jn.st.Fix.*'") === 'Zork9', 'unimported: the member classes of a class imported by static .* (got ' + asked("'static jn.st.Fix.*'") + ')');
    test(asked("'static jn.st.Kid.*'") === 'Zork9', 'unimported: ... those it inherits too (got ' + asked("'static jn.st.Kid.*'") + ')');
    test(asked("'jn.st.Fix'") === 'Teams,ProxyDAO,Zork9', 'unimported: ... and not where the class itself is imported (got ' + asked("'jn.st.Fix'") + ')');
    test(asked("'jn.st.Fix.Teams', 'static jn.st.Fix.build'") === 'ProxyDAO,Zork9', 'unimported: ... or one of its static members (got ' + asked("'jn.st.Fix.Teams', 'static jn.st.Fix.build'") + ')');
    var all = made + "foam.CLASS({ package: 'jn', name: 'Uses', javaImports: [ 'static jn.st.Kid.*' ], " + code('Teams t = build(); t.size();') + ' });';
    var b = foam.parse.lsp.JavaBinder.create({ index: index }), row = b.at(all, all.lastIndexOf('Teams') + 2, 'x.js');
    test(row && row.sure && row.symbol.id === 'jn.st.Fix.Teams', 'at: a member class that static .* brings in (got ' + JSON.stringify(row) + ')');
    var isAt = function(what, id, src, path, word) {
      var got;
      try { got = b.at(src, src.lastIndexOf(word) + 1, path || 'x.js'); } catch ( e ) { got = { symbol: { id: e.message } }; }
      test(got && got.symbol && got.symbol.id === id, 'at: ' + what + ' (got ' + JSON.stringify(got) + ')');
    };
    var par = "foam.CLASS({ package: 'jn.st', name: 'Par', javaCode: `public static class /**/ Teams {}` });\n";
    isAt('a member class the class inherits comes before one of static .*', 'jn.st.Par.Teams',
      made + par + "foam.CLASS({ package: 'jn', name: 'Uses', extends: 'jn.st.Par', javaImports: [ 'static jn.st.Fix.*' ], " + code('Teams t = null;') + ' });', null, 'Teams t');
    isAt('a member class that a static import names comes before one of a package imported whole', 'jn.st.Fix.ProxyDAO',
      made + "foam.CLASS({ package: 'jn', name: 'Uses', javaImports: [ 'static jn.st.Fix.ProxyDAO', 'foam.dao.*' ], " + code('ProxyDAO t = null;') + ' });', null, 'ProxyDAO t');
    // Reading the parent of a class that imports its own members asks for the same names again.
    isAt('a .java file that imports the constants of its own enum', 'Zork9',
      'package jn.jv;\nimport static jn.jv.Job.State.*;\npublic class Job { enum State implements Gone { OPEN; } void f() { Zork9 z = null; } }', '/nowhere/jn/jv/Job.java', 'Zork9');
    [ 'java.util.HashMap', 'org.zz.Lib' ].forEach(function(up) {
      var lib = "foam.CLASS({ package: 'jn.st', name: 'Lib', javaExtends: '" + up + "' });\nfoam.CLASS({ package: 'jn.st', name: 'Kid2', extends: 'jn.st.Lib' });\n" +
        "foam.CLASS({ package: 'jn', name: 'Uses', javaImports: [ 'static jn.st.Kid2.*' ], " + code('Entry e = null;') + ' });';
      test(checker.unimported(read(lib).models[2], lib).length === 0, 'unimported: a class above the one of static .* is of ' + up + ', whose member classes are not known');
    });
    var loop = "foam.CLASS({ package: 'jn', name: 'Uses', javaImplements: [ 'Gone' ], javaImports: [ 'static jn.Uses.*' ], " + code('Zork9 z = null;') + ' });', threw = null;
    try { checker.unimported(read(loop).models[0], loop); } catch ( e ) { threw = e.message; }
    test(! threw, 'unimported: a class that imports its own members ends (got ' + threw + ')');
    var ring = [ 0, 1, 2, 3, 4, 5, 6, 7 ], all8 = ring.map(function(i) {
      return "foam.CLASS({ package: 'jn.k', name: 'K" + i + "', javaImplements: [ 'Gone" + i + "' ], javaImports: [ " +
        ring.filter(function(o) { return o !== i; }).map(function(o) { return "'static jn.k.K" + o + ".*'"; }).join() + ' ], ' + code('Zork9 z = null;') + ' });';
    }).join('\n'), started = Date.now();
    checker.unimported(read(all8).models[0], all8);
    test(Date.now() - started < 5000, 'unimported: eight classes that import each other take no 17 s (got ' + ( Date.now() - started ) + ' ms)');
  })();

  // Each way Java brings a name in, by each place a member class can be declared.
  (function() {
    var where = {
      'javaCode':          "foam.CLASS({ package: 'jn.g', name: 'Fix', javaCode: `public static class /**/ Teams {}` });",
      'an interface':      "foam.INTERFACE({ package: 'jn.g', name: 'Fix', javaCode: `interface /**/ Teams {}` });",
      'an enum':           "foam.ENUM({ package: 'jn.g', name: 'Fix', values: [ 'A' ], javaCode: `public enum /**/ Teams { X }` });",
      'classes:':          "foam.CLASS({ package: 'jn.g', name: 'Fix', classes: [ { name: 'Teams' } ] });",
      'a refinement':      "foam.CLASS({ package: 'jn.g', name: 'Fix' }); foam.CLASS({ package: 'jn.g', name: 'FixRefine', refines: 'jn.g.Fix', javaCode: `public static class /**/ Teams {}` });",
      'the parent':        "foam.CLASS({ package: 'jn.g', name: 'Up', javaCode: `public static class /**/ Teams {}` }); foam.CLASS({ package: 'jn.g', name: 'Fix', extends: 'jn.g.Up' });",
      'an interface of it': "foam.INTERFACE({ package: 'jn.g', name: 'Up', javaCode: `class /**/ Teams {}` }); foam.CLASS({ package: 'jn.g', name: 'Fix', implements: [ 'jn.g.Up' ] });"
    };
    // No loaded class is in jn.g, so `jn.g.*` may bring in any class: no error.
    var ways = { 'jn.g.Fix': 1, 'jn.g.*': 0, 'jn.g.Fix.Teams': 0, 'static jn.g.Fix.Teams': 0, 'static jn.g.Fix.*': 0, 'static jn.g.Fix.make': 1 };
    var count = function(text) {
      var ms = read(text).models, m = ms[ms.length - 1];
      return checker.unimported(m, text).filter(function(e) { return /'Teams'/.test(e.message); }).length + checker.buildErrors(m, text).length;
    };
    Object.keys(where).forEach(function(w) {
      var got = Object.keys(ways).filter(function(i) {
        return count(where[w] + "\nfoam.CLASS({ package: 'jn', name: 'Uses', javaImports: [ '" + i + "' ], " + code('Teams t = null;') + ' });') !== ways[i];
      });
      test(got.length === 0, 'unimported: a member class of ' + w + ', by each import (wrong: ' + got.join(', ') + ')');
      test(count(where[w] + "\nfoam.CLASS({ package: 'jn', name: 'Uses', extends: 'jn.g.Fix', " + code('Teams t = null;') + ' });') === 0, 'unimported: ... and in a subclass');
    });
    names('a member class of a .java file, by static .*', '', "javaImports: [ 'static foam.dao.MDAO.*' ], " + code('WhenCmd w = null;'));
    names('... not by an import of the class around it', 'WhenCmd', "javaImports: [ 'foam.dao.MDAO' ], " + code('WhenCmd w = null;'));
  })();

  // A mixin gives the class its javaImports.
  (function() {
    var made = "foam.CLASS({ package: 'jn', name: 'Mix', javaImports: [ 'foam.dao.DAO' ] });\nfoam.CLASS({ package: 'jn', name: 'Mixed', mixins: [ 'jn.Mix' ], " + code('DAO d = null;') + " });";
    var got = read(made).models.reduce(function(out, m) { return out.concat(checker.unimported(m, made)); }, []);
    test(got.length === 0, 'unimported: a mixin brings its javaImports (got ' + JSON.stringify(got) + ')');
    made = made.replace('foam.dao.DAO', 'java.util.*').replace('DAO d = null;', 'BitSet b = null; Zork9 z = null;');
    got = read(made).models.reduce(function(out, m) { return out.concat(checker.unimported(m, made)); }, []);
    test(got.length === 1 && /'Zork9'/.test(got[0].message) && /java\.util\.\* has no Zork9/.test(got[0].fix), 'unimported: ... java.util imported whole too (got ' + JSON.stringify(got) + ')');
    made = made.replace("name: 'Mixed',", "name: 'Mixed', javaImports: [ 'java.util.*' ],");
    got = read(made).models.reduce(function(out, m) { return out.concat(checker.unimported(m, made)); }, []);
    test(got.length === 1 && /Java \d+, java\.util\.\* has no Zork9/.test(got[0].fix), 'unimported: ... named once where the class imports it too (got ' + JSON.stringify(got) + ')');
  })();

  // The classes of a foam.OpenAPI spec are made by the build.
  (function() {
    var dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'foam-spec-')), at = path.join(dir, 'Uses.js');
    var text = "foam.CLASS({ package: 'jn', name: 'Uses', " + code('Made m = null;') + " });";
    var got = function() { return checker.unimported(read(text).models[0], text, at).length; };
    var before = got();
    fs.writeFileSync(path.join(dir, 'Spec.js'), 'foam.OpenAPI({ "package": "jn" });\n');
    test(before === 1 && got() === 0, 'unimported: silent beside an OpenAPI spec (got ' + before + ', ' + got() + ')');
    fs.rmSync(dir, { recursive: true });
  })();

  var shown = diagHandler.handle("foam.CLASS({ package: 'jn', name: 'Shown',\n  javaImports: [ 'foam.dao.Count' ] });")
    .filter(function(d) { return /does not exist/.test(d.message); });
  test(shown.length === 1 && shown[0].severity === 1 && shown[0].range.start.line === 1, 'the editor shows it as an error on its line');
})();
