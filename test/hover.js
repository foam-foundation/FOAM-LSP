/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */


// Split from testFoamLSP.js — hover tests.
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


section('HoverHandler — class hover');
var hoverHandler = foam.parse.lsp.handlers.HoverHandler.create({ index: index, cssTokenResolver: cssTokenResolver });

var hoverText = "foam.CLASS({\n  requires: ['foam.parse.Suggestion']\n})";
var hoverResult = hoverHandler.handle(hoverText, { line: 1, character: 20 });
test(hoverResult != null, 'Hover returns result for class name');
test(hoverResult && hoverResult.contents.value.indexOf('foam.parse.Suggestion') !== -1, 'Hover contains class name');

// Hover on property type
var propTypeHover = hoverHandler.handle("foam.CLASS({\n  properties: [\n    { class: 'FObjectProperty' }\n  ]\n})", { line: 2, character: 18 });
test(propTypeHover != null, 'Hover returns result for property type');

// Hover on short name from requires (e.g., 'Suggestion' resolves to foam.parse.Suggestion)
var requiresHoverText = 'foam.CLASS({ package: ' + Q + 'x' + Q + ', name: ' + Q + 'Y' + Q + ',\n  requires: [\n    ' + Q + 'foam.parse.Suggestion' + Q + '\n  ],\n  methods: [\n    function go() {\n      this.Suggestion.create();\n    }\n  ]\n})';
var docText = "foam.CLASS({\n  documentation: 'foam.u2.View',\n  requires: [ 'foam.u2.View' ]\n})";
test(! hoverHandler.handle(docText, { line: 1, character: 22 }) && hoverHandler.handle(docText, { line: 2, character: 22 }),
  'nothing hovers inside a documentation string');
var joinedDoc = "foam.CLASS({\n  documentation: 'see ' +\n    'foam.u2.View'\n})";
test(! hoverHandler.handle(joinedDoc, { line: 2, character: 8 }), 'nothing hovers inside a documentation string joined with +');
var shortNameHover = hoverHandler.handle(requiresHoverText, { line: 6, character: 12 });
test(shortNameHover != null, 'Hover on required short name resolves');
test(shortNameHover && shortNameHover.contents.value.indexOf('foam.parse.Suggestion') !== -1, 'Short name hover shows full class info');

// Hover on 'create' shows class properties
var createHover = hoverHandler.handle(requiresHoverText, { line: 6, character: 22 });
test(createHover != null, 'Hover on create shows class info');
test(createHover && createHover.contents.value.indexOf('create') !== -1, 'Create hover mentions create');

// Hover on method name in synthetic text (avoids file line number issues)
var methodHoverText2 = 'foam.CLASS({\n  package: ' + Q + 'foam.parse' + Q + ',\n  name: ' + Q + 'Suggestion' + Q + ',\n  methods: [\n    function matches() {}\n  ]\n})';
var methodHover2 = hoverHandler.handle(methodHoverText2, { line: 4, character: 15 });
test(methodHover2 != null, 'Hover on method name shows info');

// === DIAGNOSTICS TESTS ===



// ========== Hover UI Format ==========
section('Hover UI Format');

// Class hover should use code block
var classHover = hoverHandler.handle(requiresHoverText, { line: 2, character: 20 });
test(classHover != null && classHover.contents.value.indexOf('```foam') !== -1, 'Hover UI: class hover uses code block');
test(classHover != null && classHover.contents.value.indexOf('| Property') !== -1, 'Hover UI: class hover has property table');

// Method hover format check — buildMethodHover_ should use JS code block
var fakeMethod = { name: 'testMethod', args: ['x', 'y'], documentation: 'A test method.' };
var methodMd = hoverHandler.buildMethodHover_(fakeMethod, 'foam.test.FakeClass');
test(methodMd.indexOf('```javascript') !== -1, 'Hover UI: method hover uses JS code block');
test(methodMd.indexOf('foam.test.FakeClass') !== -1, 'Hover UI: method hover shows class name');

// Create hover should use code block with .create()
var createHover = hoverHandler.handle(requiresHoverText, { line: 6, character: 22 });
test(createHover != null && createHover.contents.value.indexOf('.create()') !== -1, 'Hover UI: create hover shows .create()');

// ========== this.RequiredClass.create() Completion ==========


// ========== Documentation Formatting in Hover ==========
section('Hover Doc Formatting');

var multiParagraphDoc = '\n    First paragraph line.\n    Continues here.\n\n    Entry points:\n      - one\n      - two\n\n    Final paragraph.\n  ';
var formatted = hoverHandler.formatDocumentation_(multiParagraphDoc);
test(formatted.indexOf('First paragraph line.') === 0, 'Doc format: dedents leading indent');
test(formatted.indexOf('\n\nEntry points:') !== -1, 'Doc format: preserves paragraph breaks');
test(formatted.indexOf('  - one  ') !== -1 || formatted.indexOf('- one  ') !== -1, 'Doc format: indented list items get hard break');
test(formatted.indexOf('Final paragraph.') !== -1, 'Doc format: keeps last paragraph');

// Class hover should wrap docs in blockquote
var docHoverClassId = 'foam.parse.lsp.JavaGrammar';
if ( index.classExists(docHoverClassId) ) {
  var docClassHover = hoverHandler.buildClassHover(docHoverClassId);
  test(docClassHover != null, 'Doc hover: class hover returned');
  test(docClassHover && docClassHover.contents.value.indexOf('> ') !== -1, 'Doc hover: documentation rendered as quoted block');
  test(docClassHover && docClassHover.contents.value.indexOf('> ') !== -1, 'Doc hover: blockquote for docs');
}

// ========== Class Signature Multi-line Format ==========


// ========== Class Signature Multi-line Format ==========
section('Hover Signature Format');

// Inline test class with multiple implements
foam.INTERFACE({ package: 'foam.parse.lsp.test', name: 'IFoo' });
foam.INTERFACE({ package: 'foam.parse.lsp.test', name: 'IBar' });
foam.INTERFACE({ package: 'foam.parse.lsp.test', name: 'IBaz' });
foam.CLASS({
  package: 'foam.parse.lsp.test',
  name: 'MultiImplTest',
  implements: ['foam.parse.lsp.test.IFoo', 'foam.parse.lsp.test.IBar', 'foam.parse.lsp.test.IBaz']
});

var multiImplHover = hoverHandler.buildClassHover('foam.parse.lsp.test.MultiImplTest');
test(multiImplHover != null, 'Sig format: hover returned');
test(multiImplHover && multiImplHover.contents.value.indexOf('implements foam.parse.lsp.test.IFoo, foam.parse.lsp.test.IBar') !== -1,
  'Sig format: multiple implements on same line, comma-separated');

// Single implement stays on one line
foam.CLASS({
  package: 'foam.parse.lsp.test',
  name: 'SingleImplTest',
  implements: ['foam.parse.lsp.test.IFoo']
});
var singleImplHover = hoverHandler.buildClassHover('foam.parse.lsp.test.SingleImplTest');
test(singleImplHover && singleImplHover.contents.value.indexOf('implements foam.parse.lsp.test.IFoo') !== -1, 'Sig format: single implement inline');

// ========== Property types carry their of: target ==========
section('Hover Property Of');

foam.ENUM({
  package: 'foam.parse.lsp.test',
  name: 'OfEnum',
  values: [ { name: 'ONE' }, { name: 'TWO' } ]
});
foam.CLASS({ package: 'foam.parse.lsp.test', name: 'OfTarget' });
foam.CLASS({
  package: 'foam.parse.lsp.test',
  name: 'OfCarrier',
  properties: [
    { class: 'Enum', of: 'foam.parse.lsp.test.OfEnum', name: 'mood' },
    { class: 'FObjectProperty', of: 'foam.parse.lsp.test.OfTarget', name: 'target' },
    { class: 'StringArray', name: 'tags' },
    { class: 'String', name: 'label' }
  ]
});

var ofHover = hoverHandler.buildClassHover('foam.parse.lsp.test.OfCarrier');
var ofMd = ofHover ? ofHover.contents.value : '';

test(ofMd.indexOf('Enum<OfEnum>') !== -1,
  'Hover: an Enum property names the enum it is of, not just "Enum"');
test(ofMd.indexOf('FObjectProperty<OfTarget>') !== -1,
  'Hover: an FObjectProperty names the class it holds');
test(ofMd.indexOf('StringArray<String>') === -1 && ofMd.indexOf('`StringArray`') !== -1,
  'Hover: StringArray drops its redundant of: String');
test(ofMd.indexOf('`String`') !== -1,
  'Hover: a property with no of: still prints its bare type');

// The case the bench asks about: buttonStyle is declared in a refinement in
// ActionView.js as `class: 'Enum', of: 'foam.u2.ButtonStyle'`.
if ( index.classExists('foam.lang.Action') ) {
  var actionHover = hoverHandler.buildClassHover('foam.lang.Action');
  var actionMd = actionHover ? actionHover.contents.value : '';
  test(actionMd.indexOf('Enum<ButtonStyle>') !== -1,
    'Hover: Action.buttonStyle reads Enum<ButtonStyle>, the refinement\'s of:');
}

// === JRL LOADER ===



// === HOVER ON ^selector IN CSS BLOCK ===
section('Hover — CSS ^selector vs same-named property');

var selSrc = [
  "foam.CLASS({",
  "  package: 'test',",
  "  name: 'SelTest',",
  "  properties: [ { class: 'Boolean', name: 'centered' } ],",
  "  css: `",
  "    ^centered > * { align-self: center; }",
  "  `",
  "})"
].join('\n');
// Line 5: `    ^centered > * { align-self: center; }`, cursor on `centered`
var selHover = hoverHandler.handle(selSrc, { line: 5, character: 8 });
test(selHover != null, 'CSS ^centered: hover returned');
test(selHover && selHover.contents.value.indexOf('Expands to') !== -1,
  'CSS ^centered: hover explains selector expansion');
test(selHover && selHover.contents.value.indexOf('Boolean') === -1,
  'CSS ^centered: hover does NOT confuse it with the Boolean property');
test(selHover && selHover.contents.value.indexOf('Not a reference') !== -1,
  'CSS ^centered: hover clarifies it is not a property reference');

// === DOCUMENT HIGHLIGHT ===


// === MESSAGE AXIOM: hover + go-to-definition ===
section('Message axiom hover + go-to-definition');

if ( index.classExists(SFV) ) {
  var sfvFs2 = require('fs');
  var sfvFile = 'foam3/src/foam/u2/filter/properties/StringFilterView.js';
  var sfvTxt  = sfvFs2.readFileSync(sfvFile, 'utf8');

  // FoamIndex layer
  var allMsgs = index.getMessages(SFV);
  test(allMsgs.length >= 7,
    'getMessages returns StringFilterView messages (' + allMsgs.length + ')');
  var lm = index.findMessage(SFV, 'LABEL_PLACEHOLDER');
  test(lm && lm.message === 'Search', 'findMessage returns LABEL_PLACEHOLDER with its text');
  test(index.findMessage(SFV, 'NOT_A_MESSAGE') === null,
    'findMessage returns null for unknown names');

  // Hover — cursor on `this.LABEL_PLACEHOLDER` inside render()
  var hIdx = sfvTxt.indexOf('this.LABEL_PLACEHOLDER');
  var hLine = 0, hCol = 0;
  for ( var i = 0 ; i < hIdx ; i++ ) {
    if ( sfvTxt.charCodeAt(i) === 10 ) { hLine++; hCol = 0; } else hCol++;
  }
  // land cursor inside LABEL_PLACEHOLDER (pos = after `this.`)
  var msgHover = hoverHandler.handle(sfvTxt,
    { line: hLine, character: hCol + 'this.'.length + 5 }, 'file://' + sfvFile);
  var mv = msgHover && msgHover.contents && msgHover.contents.value || '';
  test(mv.indexOf('LABEL_PLACEHOLDER') !== -1,
    'Message hover: includes the message name');
  test(mv.indexOf('Search') !== -1,
    'Message hover: includes the message text');

  // Definition — same cursor jumps to the `{ name: 'LABEL_PLACEHOLDER', … }` entry
  var defHandler = foam.parse.lsp.handlers.DefinitionHandler.create({ index: index });
  var msgDef = defHandler.handle(sfvTxt,
    { line: hLine, character: hCol + 'this.'.length + 5 }, 'file://' + sfvFile);
  test(msgDef && msgDef.uri && msgDef.uri.indexOf('StringFilterView.js') !== -1,
    'Message go-to-def: lands in StringFilterView.js');
  test(msgDef && msgDef.range && typeof msgDef.range.start.line === 'number',
    'Message go-to-def: has a valid range');
}

// === Axiom-key hover from AxiomCatalog ===
// Single source of truth: HoverHandler reads from AxiomCatalog, the
// same place completion takes its hints from. So hovering
// an axiom key (`requires:`, `sections:`, `messages:`, `searchColumns:`,
// `properties:`, etc.) shows the same text the completion popup would.
section('HoverHandler — axiom-key hover from AxiomCatalog');

var axiomSrc =
  "foam.CLASS({\n" +
  "  package: 'test',\n" +
  "  name: 'A',\n" +
  "  extends: 'foam.lang.FObject',\n" +
  "  requires: [],\n" +
  "  imports: [],\n" +
  "  properties: [],\n" +
  "  methods: [],\n" +
  "  actions: [],\n" +
  "  listeners: [],\n" +
  "  messages: [],\n" +
  "  sections: [],\n" +
  "  tableColumns: [],\n" +
  "  searchColumns: [],\n" +
  "  javaImports: [],\n" +
  "  documentation: 'doc'\n" +
  "});";

[
  'package', 'name', 'extends', 'requires', 'imports', 'properties',
  'methods', 'actions', 'listeners', 'messages', 'sections',
  'tableColumns', 'searchColumns', 'javaImports', 'documentation'
].forEach(function(slot) {
  var aLines = axiomSrc.split('\n');
  var ln = -1, cl = -1;
  for ( var i = 0 ; i < aLines.length ; i++ ) {
    var idx = aLines[i].indexOf(slot + ':');
    if ( idx !== -1 ) { ln = i; cl = idx; break; }
  }
  if ( ln === -1 ) {
    test(false, 'fixture missing slot ' + slot);
    return;
  }
  // Cursor in the middle of the axiom key
  var h = hoverHandler.handle(axiomSrc, { line: ln, character: cl + 2 });
  test(h && h.contents && typeof h.contents.value === 'string' && h.contents.value.indexOf(slot) !== -1,
    'Hover on `' + slot + ':` returns axiom description');
});

// Negative case: cursor on a value (not a key) should not show axiom hover
var noKeySrc = "foam.CLASS({ package: 'x', name: 'Y' });";
var nameValueHover = hoverHandler.handle(noKeySrc, { line: 0, character: noKeySrc.indexOf("'Y'") + 2 });
// This should not be the axiom-key hover ("**name** — Class name (CamelCase)")
var noKeyOk = ! nameValueHover || ! (nameValueHover.contents && nameValueHover.contents.value && nameValueHover.contents.value.indexOf('Class name (CamelCase)') !== -1);
test(noKeyOk, 'Cursor on a string value does NOT trigger axiom-key hover');

// === Scope-aware axiom hover ===
// The same key (e.g. `javaCode`, `name`) appears at multiple scopes:
// top-level, per-property, per-method, per-action, etc. The hover
// must use the scope that matches the cursor's container, not the
// first scope alphabetically. Otherwise hovering `javaCode:` inside a
// methods: [{ }] block would wrongly say "Class-level Java code".
section('HoverHandler — scope-aware axiom hover');

var BTQ = String.fromCharCode(96);
var scopeCases = [
  // [label, src, line, col, expected substring in hover]
  ['javaCode @ top-level',
   "foam.CLASS({\n  javaCode: " + BTQ + "static {}" + BTQ + "\n});",
   1, 4, 'Class-level'],
  ['javaCode @ method',
   "foam.CLASS({\n  methods: [\n    {\n      javaCode: " + BTQ + "x" + BTQ + "\n    }\n  ]\n});",
   3, 8, 'Java implementation body'],
  ['javaCode @ property',
   "foam.CLASS({\n  properties: [\n    { javaCode: " + BTQ + "x" + BTQ + " }\n  ]\n});",
   2, 8, 'Java statement'],
  ['name @ section',
   "foam.CLASS({\n  sections: [\n    { name: 's' }\n  ]\n});",
   2, 8, 'Section identifier'],
  ['label @ action',
   "foam.CLASS({\n  actions: [\n    { label: 'L' }\n  ]\n});",
   2, 8, 'action button'],
  ['name @ message',
   "foam.CLASS({\n  messages: [\n    { name: 'M' }\n  ]\n});",
   2, 8, 'Message identifier'],
  ['name @ enum value',
   "foam.ENUM({\n  values: [\n    { name: 'V' }\n  ]\n});",
   2, 8, 'Enum value identifier'],
  ['code @ listener',
   "foam.CLASS({\n  listeners: [\n    { code: function() {} }\n  ]\n});",
   2, 8, 'listener body']
];

scopeCases.forEach(function(c) {
  var label = c[0], src = c[1], ln = c[2], col = c[3], needle = c[4];
  var h = hoverHandler.handle(src, { line: ln, character: col });
  var got = h && h.contents && h.contents.value || '';
  test(got.indexOf(needle) !== -1,
    label + ' hover mentions "' + needle + '" (got: ' + got.slice(0, 90) + ')');
});

section('Hover — relationships section (#5091)');
if ( index.classExists('foam.core.demo.relationship.Professor') ) {
  var relSrc = "foam.CLASS({\n  requires: ['foam.core.demo.relationship.Professor']\n})";
  // char 40 lands inside the class id string on line 1
  var relHover = hoverHandler.handle(relSrc, { line: 1, character: 40 });
  var relText = ( relHover && relHover.contents && relHover.contents.value ) || '';
  test(relText.indexOf('Relationship') !== -1, 'Professor hover shows a Relationships section');
  test(relText.indexOf('courses') !== -1, 'Professor hover lists the forward relationship courses');
} else {
  test(true, 'demo relationship classes not loaded — relationship hover fixture skipped');
}

section('Hover — suppressed in comments + documentation (F1)');
var docText = "foam.CLASS({\n  documentation: 'see FObject for details'\n})";
// line 1: "  documentation: 'see FObject..." — 'FObject' begins at char 22
var docHover = hoverHandler.handle(docText, { line: 1, character: 24 });
test(docHover == null, 'no hover inside a documentation value');
// the documentation KEY itself still hovers (char 5 is inside 'documentation')
var keyHover = hoverHandler.handle(docText, { line: 1, character: 5 });
test(keyHover != null, 'documentation key still hovers');
var cmtText = "foam.CLASS({\n  methods: [\n    function f() {\n" +
  "      // uses FObject here\n      return 1;\n    }\n  ]\n})";
// line 3: "      // uses FObject here" — 'FObject' begins at char 14
var cmtHover = hoverHandler.handle(cmtText, { line: 3, character: 16 });
test(cmtHover == null, 'no hover inside a line comment');

// === GRAMMAR-DRIVEN AXIOM POSITIONS ===


section('Hover — class own name value shows class info');
var ownNameText = "foam.CLASS({\n  package: 'foam.parse',\n  name: 'Suggestion'\n})";
// line 2: "  name: 'Suggestion'" — 'Suggestion' value begins at char 9
var ownHover = hoverHandler.handle(ownNameText, { line: 2, character: 12 });
test(ownHover != null, 'hovering the class own name value shows class info');
test(ownHover && ownHover.contents.value.indexOf('foam.parse.Suggestion') !== -1,
  'own-name hover shows the full class id');

section('Hover — string-literal sub-word does not resolve (label vs reference)');
// 'Reset Password' is a label; 'Password' is a property type but only a sub-word
var labelText = "foam.CLASS({\n  package: 'x',\n  name: 'Y',\n  methods: [ function f(e) { e.add('Reset Password'); } ]\n})";
var pwOff = labelText.indexOf('Reset Password') + 'Reset '.length + 2; // inside 'Password'
function posOfH(t, o) { var l = 0, c = 0; for ( var i = 0 ; i < o ; i++ ) { if ( t[i] === '\n' ) { l++; c = 0; } else c++; } return { line: l, character: c }; }
var labelHover = hoverHandler.handle(labelText, posOfH(labelText, pwOff));
test(labelHover == null, "no hover on a sub-word ('Password') of a label string");
// control: a class id that IS the whole string still hovers
var idStrText = "foam.CLASS({\n  requires: ['foam.parse.Suggestion']\n})";
var idStrHover = hoverHandler.handle(idStrText, { line: 1, character: 20 });
test(idStrHover != null, 'whole-string class reference still hovers');

section('Hover — relationship cardinality renders literally');
if ( index.classExists('foam.core.auth.Group') ) {
  var grpSrc = "foam.CLASS({\n  requires: ['foam.core.auth.Group']\n})";
  var grpHover = hoverHandler.handle(grpSrc, { line: 1, character: 30 });
  var grpText = ( grpHover && grpHover.contents && grpHover.contents.value ) || '';
  test(grpText.indexOf('*:*') !== -1 || grpText.indexOf('1:*') !== -1,
    'cardinality (*:* or 1:*) appears verbatim in relationship hover');
}

// === Deprecated marker in hover (FOAM-LSP #5) ===
// `deprecated:` is read back from the declaring source file
// (FoamIndex.getDeprecation); hover says so, with the marker's text when it
// has one. foam.u2.DetailView: `deprecated: 'Use SectionedDetailView or
// VerticalDetailView.'`; StepWizardConfig.wizardView: `deprecated: true`.
section('Hover — deprecated class and property');
(function() {
  var clsMd = ( hoverHandler.buildClassHover('foam.u2.DetailView') || { contents: {} } ).contents.value || '';
  test(clsMd.indexOf('**Deprecated.** Use SectionedDetailView or VerticalDetailView.') !== -1,
    'class hover: a deprecated class says Deprecated with its replacement');
  var okMd = ( hoverHandler.buildClassHover('foam.u2.View') || { contents: {} } ).contents.value || '';
  test(okMd && okMd.indexOf('Deprecated') === -1, 'class hover: a class with no marker says nothing');

  var depSrc = "foam.CLASS({\n  package: 'test',\n  name: 'HoverDep',\n" +
    "  requires: [ 'foam.u2.wizard.StepWizardConfig' ],\n" +
    "  methods: [ function f() {\n" +
    "    this.StepWizardConfig.create({\n      wizardView: 'x',\n      allowSkipping: true\n    });\n  } ]\n})";
  var wv = hoverHandler.handle(depSrc, { line: 6, character: 8 });
  var wvMd = ( wv && wv.contents && wv.contents.value ) || '';
  test(wvMd.indexOf('**wizardView**') === 0 && wvMd.indexOf('**Deprecated.**') !== -1,
    'property hover: a .create({}) key naming a deprecated property says Deprecated: ' + JSON.stringify(wvMd.substring(0, 60)));
  var as = hoverHandler.handle(depSrc, { line: 7, character: 8 });
  var asMd = ( as && as.contents && as.contents.value ) || '';
  test(asMd.indexOf('**allowSkipping**') === 0 && asMd.indexOf('Deprecated') === -1,
    'property hover: a property with no marker says nothing');
})();


// === Permission flags in hover (foam3 #5260) ===
// readPermissionRequired and its siblings decide who may see a property, but
// the flag is often set on a superclass or interface, out of sight. Hover
// names the permissions the runtime checks: the CONCRETE class's short name
// plus the property name, lowercased (PermissionedPropertyDAO, Element2).
section('Hover — permission flags (foam3 #5260)');
(function() {
  var created = index.getPermissions('foam.core.auth.User', 'created');
  test(created && created.length === 1 && created[0].access === 'read' &&
    created[0].permissions.join() === 'user.ro.created,user.rw.created' &&
    created[0].from === 'foam.core.auth.User',
    'User.created needs user.ro.created or user.rw.created, set on User: ' + JSON.stringify(created));

  test(index.getPermissions('foam.core.auth.User', 'firstName') === null,
    'a property with no flag needs no permission');

  var agent = index.getPermissions('foam.core.notification.Notification', 'createdByAgent');
  // Notification sets read and write itself; the column flag comes from
  // CreatedByAware.
  test(agent && agent.map(function(p) { return p.access; }).join() === 'read,write,column' &&
    agent[1].permissions.join() === 'notification.rw.createdbyagent' &&
    agent[0].from === 'foam.core.notification.Notification' && agent[2].from === 'foam.core.auth.CreatedByAware',
    'every flag listed, names lowercased, each with its own source: ' + JSON.stringify(agent));

  // Notification re-declares createdBy without the flag; CreatedByAware,
  // the interface it implements, sets columnPermissionRequired on it.
  var createdBy = index.getPermissions('foam.core.notification.Notification', 'createdBy');
  test(createdBy && createdBy.length === 1 && createdBy[0].access === 'column' &&
    createdBy[0].permissions.join() === 'notification.column.createdby' &&
    createdBy[0].from === 'foam.core.auth.CreatedByAware',
    'an inherited flag names the class that sets it: ' + JSON.stringify(createdBy));

  var md = index.getPropertyDoc('foam.core.auth.User', 'created') || '';
  test(md.indexOf('**Needs permission.** read: `user.ro.created` or `user.rw.created` (set on `foam.core.auth.User`)') !== -1,
    'property hover carries the permission line: ' + JSON.stringify(md.substring(0, 160)));
  var plain = index.getPropertyDoc('foam.core.auth.User', 'firstName') || '';
  test(plain && plain.indexOf('Needs permission') === -1, 'property hover without a flag says nothing');

  var surface = index.getPermissionSurface('foam.core.auth.User');
  var del = surface && surface.actions.filter(function(a) { return a.name === 'deleteUser'; })[0];
  test(del && del.availablePermissions.indexOf('user.action.delete') !== -1,
    'the class surface lists action permissions: ' + JSON.stringify(del));
  test(surface && surface.properties.some(function(p) { return p.name === 'created'; }) &&
    ! surface.properties.some(function(p) { return p.name === 'firstName'; }),
    'the class surface lists flagged properties only');

  // UserLifecycleTicket inherits createdBy from Ticket without re-declaring
  // it; a row of it is checked under its own short name, not Ticket's.
  var sub = index.getPermissions('foam.core.auth.UserLifecycleTicket', 'createdBy') || [];
  var subWrite = sub.filter(function(p) { return p.access === 'write'; })[0];
  test(subWrite && subWrite.permissions.join() === 'userlifecycleticket.rw.createdby' &&
    subWrite.from === 'foam.core.ticket.Ticket',
    'a subclass is named by its own short name, the flag by its parent: ' + JSON.stringify(sub));

  // No object's class is an interface, so CreatedByAware's name is never
  // checked; the implementing class takes the placeholder's place.
  var iface = index.getPermissions('foam.core.auth.CreatedByAware', 'createdBy');
  test(iface && iface[0].permissions.join() === '<class>.column.createdby',
    'an interface prints <class>, not its own name: ' + JSON.stringify(iface));
  // Ruled is an abstract class: a predicate on a subclass that does not
  // re-declare priority checks ruled.ro.priority, so the name stays.
  var abs = index.getPermissions('foam.core.ruler.Ruled', 'priority');
  test(abs && abs[0].permissions[0] === 'ruled.ro.priority',
    'an abstract class keeps its own name: ' + JSON.stringify(abs));

  // A flag set by a refinement has no declaring class or interface.
  var refined = index.getPermissions('foam.core.auth.User', 'twoFactorEnabled');
  test(refined && refined.length && refined[0].from === null,
    'a flag set by a refinement reports from: null: ' + JSON.stringify(refined));

  var flow = index.getPermissionSurface('foam.core.reflow.Flow');
  test(flow && flow.sections.some(function(s) { return s.permission === 'flow.section.scriptsection'; }),
    'a permissionRequired section is listed as <class>.section.<name>: ' + JSON.stringify(flow && flow.sections));

  // GroupUserUsersRelationship is a foam.dao.Relationship in the registry,
  // not a class: it has no axioms, and asking must not throw.
  test(index.getPermissionSurface('foam.core.auth.GroupUserUsersRelationship') === null &&
    index.getPermissions('foam.core.auth.GroupUserUsersRelationship', 'sourceId') === null,
    'a relationship id answers null instead of throwing');
})();


// A foam.RELATIONSHIP's targetProperty is a property spec of the target
// model: its keys hover as property keys, not class-body keys, and code in it
// reads the target model's properties (#10).
section('Hover — relationship targetProperty (#10)');
var relHoverSrc = "foam.RELATIONSHIP({\n" +
  "  sourceModel: 'foam.core.auth.Group',\n" +
  "  targetModel: 'foam.core.auth.User',\n" +
  "  forwardName: 'users',\n" +
  "  inverseName: 'group',\n" +
  "  targetProperty: {\n" +
  "    label: 'Group',\n" +                                         // line 6
  "    documentation: 'x',\n" +                                     // line 7
  "    expression: function(firstName) { return firstName; }\n" +  // line 8
  "  }\n" +
  "});\n";
function relPropHover(line, character) {
  var r = hoverHandler.handle(relHoverSrc, { line: line, character: character }, 'file:///rel/HoverRel.js');
  return ( r && r.contents && r.contents.value ) || '';
}
test(relPropHover(6, 5).indexOf('Display label for UI') !== -1,
  'targetProperty: `label` hovers with the property-key hint');
test(relPropHover(7, 6).indexOf('Property docstring') !== -1,
  'targetProperty: `documentation` hovers as a property docstring, not class documentation');
var relArg = relPropHover(8, 27);
test(relArg.indexOf('**firstName**') !== -1 && relArg.indexOf('String') !== -1,
  'targetProperty: an expression argument hovers as the target model\'s property');
var relFilled = hoverHandler.handle(relHoverSrc.replace('expression: function(firstName) { return firstName; }', 'visibility: function(firstName) {}'),
  { line: 8, character: 27 }, 'file:///rel/HoverRel.js');
test(!! relFilled && relFilled.contents.value.indexOf('**firstName**') !== -1,
  'targetProperty: a filled argument hovers as the target model\'s property');


// === byName hover answers about the member, not the whole class ===
//
// Tested through the wire rather than through HoverHandler: getPropertyDoc was
// always right and buildClassHover was always right — the gate in server.js's
// byNameResult decided which one a property reached, so the handler cannot
// show the bug. A lane boots server.js in-process and asks foam/byName.

var byNameHoverDone = h.withServerLane(async function() {
  var origWrite = process.stdout.write;
  try {
    var frames = [];
    var inBuf  = Buffer.alloc(0);
    function drain() {
      while ( true ) {
        var headerEnd = inBuf.indexOf('\r\n\r\n');
        if ( headerEnd === -1 ) return;
        var m = /Content-Length:\s*(\d+)/i.exec(inBuf.slice(0, headerEnd).toString('utf8'));
        if ( ! m ) { inBuf = inBuf.slice(headerEnd + 4); continue; }
        var len = parseInt(m[1], 10), bodyStart = headerEnd + 4;
        if ( inBuf.length < bodyStart + len ) return;
        var body = inBuf.slice(bodyStart, bodyStart + len).toString('utf8');
        inBuf = inBuf.slice(bodyStart + len);
        try { frames.push(JSON.parse(body)); } catch ( e ) {}
      }
    }
    process.stdout.write = function(chunk) {
      inBuf = Buffer.concat([ inBuf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8') ]);
      drain();
      return true;
    };

    var nextId = 1;
    function request(method, params, what) {
      var msg = { jsonrpc: '2.0', method: method, params: params, id: nextId++ };
      var json = JSON.stringify(msg);
      process.stdin.emit('data', Buffer.from(
        'Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json, 'utf8'));
      return new Promise(function(resolve, reject) {
        var deadline = Date.now() + h.WAIT_MS;
        (function poll() {
          for ( var i = 0 ; i < frames.length ; i++ ) {
            if ( frames[i].id === msg.id ) return resolve(frames[i]);
          }
          if ( Date.now() > deadline ) return reject(new Error('timed out waiting for ' + what));
          setTimeout(poll, 10);
        })();
      });
    }

    process.stdin.removeAllListeners('data');
    require('../src/server').start();
    process.stdin.removeAllListeners('end');
    frames = [];
    inBuf  = Buffer.alloc(0);

    section('byName hover — a property answers about itself');

    // foam.core.auth.User.email resolves as kind 7 with getPropertyDoc
    // '**email** (`EMail`)'; the class hover for User is ~5.3k characters.
    var propRes = await request('foam/byName',
      { name: 'foam.core.auth.User.email', op: 'hover' }, 'byName property hover');
    var propVal = ( propRes && propRes.result && propRes.result.contents &&
                    propRes.result.contents.value ) || '';

    test(propVal.indexOf('**email**') === 0,
      'byName hover on User.email opens with the property, got: ' +
      JSON.stringify(propVal.slice(0, 40)));
    test(propVal.indexOf('(`EMail`)') !== -1,
      'byName hover on User.email names its property type');
    // The bug was a whole-class dump. Assert the shape it must NOT have:
    // the class hover carries other properties' names and runs into the
    // thousands of characters.
    test(propVal.length < 1000,
      'byName hover on User.email is the property, not the class dump (' +
      propVal.length + ' chars)');

    // getPropertyDoc (the by-name single-property path) used to drop `of:`
    // entirely — '**buttonStyle** (Enum)' with no hint of WHICH enum, even
    // though the class-table path (ActionEnumRefinement assertion above)
    // already rendered it as Enum<ButtonStyle>. Both paths now share
    // FoamIndex.ofName_.
    var buttonStyleRes = await request('foam/byName',
      { name: 'foam.lang.Action.buttonStyle', op: 'hover' }, 'byName buttonStyle hover');
    var buttonStyleVal = ( buttonStyleRes && buttonStyleRes.result &&
      buttonStyleRes.result.contents && buttonStyleRes.result.contents.value ) || '';
    test(buttonStyleVal.indexOf('Enum<ButtonStyle>') !== -1,
      'byName hover on Action.buttonStyle names its enum via the single-property path, got: ' +
      JSON.stringify(buttonStyleVal.slice(0, 40)));

    // foam_permissions rides foam/byName (foam3 #5260): Class.member keeps
    // that member's rows, a bare class lists every check it drives.
    var permRes = await request('foam/byName',
      { name: 'foam.core.auth.User.created', op: 'permissions' }, 'byName permissions member');
    var permVal = permRes && permRes.result;
    test(permVal && permVal.member === 'created' && permVal.properties.length === 1 &&
      permVal.properties[0].access[0].permissions.join() === 'user.ro.created,user.rw.created' &&
      permVal.actions.length === 0,
      'byName permissions on User.created answers that property only: ' + JSON.stringify(permVal).slice(0, 200));
    var permClsRes = await request('foam/byName',
      { name: 'foam.core.auth.User', op: 'permissions' }, 'byName permissions class');
    var permCls = permClsRes && permClsRes.result;
    test(permCls && permCls.properties.length > 1 &&
      permCls.actions.some(function(a) { return a.name === 'deleteUser'; }),
      'byName permissions on the bare class lists every flagged property and action');

    // A relationship's id is registered and stands for no class: it is not "not loaded".
    var relId = 'foam.core.menu.MenuMenuChildrenRelationship';
    var relHover = await request('foam/byName', { name: relId, op: 'hover' }, 'byName relationship hover');
    var relText = JSON.stringify(relHover && relHover.result);
    test(relText.indexOf(relId) !== -1 && relText.indexOf('Not loaded') === -1,
      'byName hover on a relationship does not call it unloaded: ' + relText.slice(0, 200));
    var relPerm = await request('foam/byName', { name: relId, op: 'permissions' }, 'byName relationship permissions');
    var relWhy = relPerm && relPerm.result && relPerm.result.unresolved || '';
    test(relWhy.indexOf('is no class that FOAM built') !== -1,
      'byName permissions on a relationship says it is no class: ' + relWhy);

    // A .java file written since the last lint is no save: lint looks at the disk again.
    var live = globalThis.__foamLSPIndex__, refreshed = 0, realRefresh = live.refreshDeclarations;
    live.refreshDeclarations = function() { refreshed++; return realRefresh.apply(live, arguments); };
    var lintRes = await request('foam/lint', { scope: 'paths', paths: [], checks: [ 'java-names' ] }, 'foam/lint');
    live.refreshDeclarations = realRefresh;
    test(lintRes && lintRes.result && refreshed === 1, 'foam/lint reads the .java files again: ' + refreshed + ' ' + JSON.stringify(lintRes).slice(0, 200));

    // Non-regression: a class with no member still gets the class hover.
    var clsRes = await request('foam/byName',
      { name: 'foam.core.auth.User', op: 'hover' }, 'byName class hover');
    var clsVal = ( clsRes && clsRes.result && clsRes.result.contents &&
                   clsRes.result.contents.value ) || '';
    test(clsVal.indexOf('foam.core.auth.User') !== -1 && clsVal.length > 1000,
      'byName hover on the bare class still returns the class hover (' +
      clsVal.length + ' chars)');

    // A refusal reaches the editor with its reason; null would only say that nothing can be
    // renamed. Here since this server runs in the test's process, where a read can be made to fail.
    section('rename — a refusal is an error with its reason');
    var fs_ = require('fs'), realRead = fs_.readFileSync;
    var defFile = index.getFilePath('foam.dao.ResetListener'), defUri = 'file://' + defFile;
    var shutFile = index.getIndexedFiles().find(function(p) { return p !== defFile; });
    process.stdin.emit('data', ( function(json) { return Buffer.from('Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json, 'utf8'); } )(JSON.stringify({
      jsonrpc: '2.0', method: 'textDocument/didOpen', params: { textDocument: { uri: defUri, languageId: 'javascript', version: 1,
        text: "// 'foam.dao.ResetListener'\n" + realRead(defFile, 'utf8') } } })));
    fs_.readFileSync = function(p) {
      if ( p === shutFile ) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      return realRead.apply(fs_, arguments);
    };
    try {
      var refused = await request('textDocument/rename', { textDocument: { uri: defUri }, position: { line: 0, character: 6 }, newName: 'Renamed' }, 'refused rename');
    } finally { fs_.readFileSync = realRead; }
    test(refused.error && refused.error.code === -32803 && refused.error.message.indexOf(shutFile) !== -1,
      'rename over a file that cannot be read answers an error that names it (got ' + JSON.stringify(refused).slice(0, 300) + ')');
  } finally {
    process.stdout.write = origWrite;
    process.stdin.removeAllListeners('data');
    process.stdin.removeAllListeners('end');
  }
});

// === The names are the binders' ===
section('Hover, type definition and parameter help name what definition opens');
(function() {
  var typeHandler = foam.parse.lsp.handlers.TypeDefinitionHandler.create({ index: index, cache: cache });
  var sigHandler  = foam.parse.lsp.handlers.SignatureHelpHandler.create({ index: index, cache: cache });
  // The class of this file is a loaded one; User is another with members of the same names.
  var src = [
    "foam.CLASS({",
    "  package: 'foam.core.auth', name: 'Group',",
    "  requires: [ 'foam.core.auth.User' ],",
    "  properties: [",
    "    { class: 'String', name: 'id' },",
    "    { class: 'String', name: 'description', expression: function(id) { return id; } }",
    "  ],",
    "  methods: [",
    "    function run(a) {",
    "      var u = this.User.create({ email: a });",
    "      u.id = u.firstName;",
    "      a.id = 1;",
    "      var id = 2; use(id);",
    "      Other.create({ id: 3 });",
    "      later(function() { this.description; this.User; });",
    "      this.start().addClass('b');",
    "      var t = x ? a.value : 0;",
    "      save();",
    "    },",
    "    { name: 'go', javaCode: `",
    "      foam.core.auth.User user = null;",
    "      user.getFirstName(); user.setFirstName(\"a\");",
    "      thing.getFirstName();",
    "      new foam.core.auth.User.Builder(x).setFirstName(\"b\");",
    "      x.get(\"userDAO\");",
    "      getX().put(\"k\", user);",
    "      foam.log.LogLevel.INFO.getName();",
    "    ` }",
    "  ]",
    "});"
  ].join('\n');
  var at = function(needle, off) {
    var p = src.slice(0, src.indexOf(needle) + ( off || 0 )).split('\n');
    return { line: p.length - 1, character: p[p.length - 1].length };
  };
  var uri = 'file:///tmp/Names.js';
  var md = function(needle, off) {
    var r = hoverHandler.handle(src, at(needle, off), uri);
    return r ? r.contents.value : null;
  };
  var is = function(needle, off, want, msg) {
    var got = md(needle, off);
    var ok  = want === null ? got === null : !! got && want.test(got);
    test(ok, 'names: ' + msg + ' (got ' + JSON.stringify(got && got.slice(0, 90)) + ')');
  };
  var user = /^```foam\nfoam\.core\.auth\.User\n/;
  var ownId = /^\*\*id\*\* \(`String`\)/;

  is('u.id =', 2, /^\*\*id\*\* \(`Long`\)/, 'a property of another object is that class\'s, not this one\'s of the name');
  is('a.id', 2, null, 'an unknown receiver says nothing');
  is('use(id)', 4, null, 'a local is no member of the same name');
  [ 'try {} catch ( u ) { use(u); }', 'o.map(({ u }) => use(u));', 'o.map(function(u = 1) { use(u); });' ].forEach(function(code) {
    var text = "foam.CLASS({ package: 'x', name: 'Bound', requires: [ 'foam.core.auth.User' ], methods: [ function f(o) { var u = this.User.create(); " + code + " } ] });";
    var r = hoverHandler.handle(text, { line: 0, character: text.indexOf('use(u)') + 4 }, uri);
    test(r === null, 'names: a name bound again is not the outer local: ' + code);
  });
  is('var u = ', 4, user, 'a local shows its class');
  is('u.id =', 0, user, 'also where it is read');
  is('id: 3', 0, null, 'a key of another object\'s create says nothing');
  is('email: a', 0, /^\*\*email\*\*/, 'a key of create is the created class\'s');
  is('return id', 7, ownId, 'a name FOAM passes in by name is the property');
  is('this.description;', 5, /^\*\*description\*\*[^]*\*Guess: `this` is not fixed here\.\*$/, 'where this is not fixed the answer says it is a guess');
  is('this.User;', 5, /foam\.core\.auth\.User[^]*\*Guess: /, 'and a required short name is still its class');
  is('.addClass', 1, /addClass[^]*foam\.u2\.Element[^]*\*Guess: the chain/, 'a view builder chain is an Element');
  is('a.value :', 2, null, 'a member before ? : is no key');
  is("name: 'id'", 7, ownId, 'a declaration is the current class\'s');

  is('user.getFirstName', 5, /get FirstName|getFirstName\(\)[^]*foam\.core\.auth\.User/, 'a Java getter of another object');
  is('user.setFirstName', 5, /void setFirstName/, 'a Java setter returns nothing');
  is('Builder(x).setFirstName', 11, /foam\.core\.auth\.User\.Builder setFirstName/, 'a Builder\'s returns the Builder');
  is('thing.getFirstName', 6, null, 'an unknown Java receiver says nothing');
  is('user = null', 0, user, 'a Java local shows its class');
  is('x.get(', 2, /Object get\(String key\)/, 'x.get is described');
  is('getX().put(', 7, /X put\(String key, Object value\)/, 'and so is put on any context');
  is('LogLevel.INFO', 9, /LogLevel\.INFO\*\*\n\nEnum value/, 'a Java enum constant');
  (function() {
    var text = "foam.CLASS({ package: 'x', name: 'Const', javaImports: [ 'foam.core.auth.User' ], methods: [ { name: 'f', javaCode: 'return User.SYSTEM_USER_ID;' } ] });";
    var r = hoverHandler.handle(text, { line: 0, character: text.indexOf('SYSTEM_USER_ID') + 3 }, uri), v = r && r.contents.value;
    test(/constant `Long`/.test(v), 'names: a constant at the cursor (got ' + JSON.stringify(v && v.slice(0, 90)) + ')');
  })();
  is('INFO.getName', 5, /getName\(\)/, 'an accessor the loaded class has');

  var type = function(needle, off) {
    var r = typeHandler.handle(src, at(needle, off), uri);
    return r ? r.uri.replace(/.*\/src\//, '') : null;
  };
  var t = type('u.id =', 2);
  test(t === 'foam/lang/Long.js' || t === 'foam/lang/types.js' || /Long/.test(t), 'names: type definition goes by the other object\'s property (got ' + t + ')');
  t = type('var u = ', 4);
  test(t === 'foam/core/auth/User.js', 'names: and by the class of a local (got ' + t + ')');
  t = type('a.id', 2);
  test(t === null, 'names: and nowhere for an unknown receiver (got ' + t + ')');

  var help = function(body) {
    var s = src.replace("save();", function() { return body + '▮'; });
    var p = s.split('▮')[0].split('\n');
    var r = sigHandler.handle(s.replace('▮', ''), { line: p.length - 1, character: p[p.length - 1].length }, uri);
    return r ? r.signatures[0].label + ( /^Guess:/.test(r.signatures[0].documentation) ? ' (guess)' : '' ) : null;
  };
  var h1 = help('u.copyFrom(');
  test(h1 === 'copyFrom(o, opt_warn)', 'names: parameter help of another object\'s method (got ' + h1 + ')');
  h1 = help('a.run(');
  test(h1 === null, 'names: none for an unknown receiver, though this class has the method (got ' + h1 + ')');
  h1 = help('run(');
  test(h1 === null, 'names: none for a bare call of the same name (got ' + h1 + ')');

  h1 = help('this.start().addClass(');
  test(/^addClass\(.*\(guess\)$/.test(h1), 'names: parameter help in a view builder chain says it is a guess (got ' + h1 + ')');

  // A class only the registry has, as one a program makes; a field written in javaCode.
  foam.CLASS({ package: 'foam.parse.lsp.test', name: 'MadeByCode', flags: [ 'js', 'java' ], properties: [ { class: 'String', name: 'label' } ] });
  var made = [
    "foam.CLASS({",
    "  package: 'foam.core.auth', name: 'Group',",
    "  javaCode: `",
    "    protected foam.dao.DAO cache_;",
    "  `,",
    "  methods: [",
    "    { name: 'go', javaCode: `",
    "      foam.parse.lsp.test.MadeByCode m = null;",
    "      m.getLabel(); m.setLabel(\"a\");",
    "      foam.core.auth.GroupPermissionJunction j = null;",
    "      j.getSourceId(); cache_.put(null);",
    "    ` }",
    "  ]",
    "});"
  ].join('\n');
  var on = function(needle, off, handler) {
    var p = made.slice(0, made.indexOf(needle) + off).split('\n');
    var r = handler.handle(made, { line: p.length - 1, character: p[p.length - 1].length }, 'file:///tmp/Made.js');
    return r ? r.uri ? r.uri.replace(/.*\/src\//, '') : r.contents.value : null;
  };
  var got = on('MadeByCode m', 1, hoverHandler);
  test(/^```foam\nfoam\.parse\.lsp\.test\.MadeByCode\n/.test(got), 'names: a class no file writes (got ' + JSON.stringify(got && got.slice(0, 60)) + ')');
  got = on('m.getLabel', 3, hoverHandler);
  test(/getLabel\(\)/.test(got), 'names: its getter (got ' + JSON.stringify(got) + ')');
  got = on('m.setLabel', 3, hoverHandler);
  test(/setLabel\(String val\)/.test(got), 'names: and its setter (got ' + JSON.stringify(got) + ')');
  got = on('j.getSourceId', 3, hoverHandler);
  test(/getSourceId\(\)[^]*GroupPermissionJunction/.test(got), 'names: a member with no written place (got ' + JSON.stringify(got && got.slice(0, 60)) + ')');
  got = on('cache_.put', 1, hoverHandler);
  test(/^```foam\nfoam\.dao\.DAO\n/.test(got), 'names: a Java field shows the class it holds (got ' + JSON.stringify(got && got.slice(0, 60)) + ')');
  got = on('cache_.put', 1, typeHandler);
  test(got === 'foam/dao/DAO.js', 'names: and type definition goes there (got ' + got + ')');

  // Neither an enum constant nor a class where one is expected.
  foam.CLASS({ package: 'foam.parse.lsp.test', name: 'HasValues', constants: { VALUES: 3 } });
  var odd = "foam.CLASS({\n  package: 'x', name: 'Y',\n  methods: [ function f() { foam.parse.lsp.test.HasValues.create().VALUES; foam.core.menu.MenuMenuChildrenRelationship; } ]\n});";
  [ 'VALUES;', 'MenuMenuChildrenRelationship' ].forEach(function(needle) {
    var col = odd.split('\n')[2].indexOf(needle) + 1, got;
    try { got = typeof hoverHandler.handle(odd, { line: 2, character: col }, 'file:///tmp/Odd.js'); } catch ( e ) { got = e.message; }
    test(got === 'object', 'names: ' + needle + ' does not throw (got ' + got + ')');
  });

  var java = "package x;\nimport foam.core.auth.User;\nclass Hand {\n  void go(User u) { u.getFirstName(); }\n}";
  var r = hoverHandler.handle(java, { line: 3, character: 22 }, 'file:///tmp/x/Hand.java');
  test(r && /getFirstName/.test(r.contents.value), 'names: a .java file is hovered too (got ' + JSON.stringify(r && r.contents.value.slice(0, 60)) + ')');
})();

// === Names FOAM fills that no file writes there ===
section('HoverHandler — members FOAM fills by name');
(function() {
  foam.CLASS({ package: 'foam.parse.lsp.test', name: 'Mixed', properties: [ 'mixedIn' ] });
  foam.CLASS({ package: 'foam.parse.lsp.test', name: 'Filled', extends: 'foam.dao.ProxyDAO', mixins: [ 'foam.parse.lsp.test.Mixed' ],
    properties: [ { class: 'String', name: 'label' } ], methods: [ function getTitle$() {} ] });
  foam.ENUM({ package: 'foam.parse.lsp.test', name: 'Colored', properties: [ { class: 'String', name: 'background' } ], values: [ { name: 'A' } ] });
  // `|` marks the cursor.
  var hover = function(body, handler) {
    var src = "foam.CLASS({\n  package: 'foam.parse.lsp.test', name: 'Filled', extends: 'foam.dao.ProxyDAO',\n" + body + "\n});";
    var p = src.split('|')[0].split('\n');
    var r = ( handler || hoverHandler ).handle(src.replace('|', ''), { line: p.length - 1, character: p[p.length - 1].length }, 'file:///tmp/Filled.js');
    return r ? r.contents.value : null;
  };
  var has = function(got, name, msg) { test(!! got && got.indexOf(name) !== -1, msg + ' (got ' + JSON.stringify(got && got.slice(0, 60)) + ')'); };
  var props = "  properties: [ { class: 'String', name: 'label', ";
  has(hover(props + "validateObj: function(la|bel) {} } ]"), '**label**', 'filled: validateObj');
  has(hover(props + "visibility: function(la|bel) {} } ]"), '**label**', 'filled: visibility');
  has(hover(props + "createVisibility: function(la|bel) {} } ]"), '**label**', 'filled: createVisibility');
  has(hover(props.replace('[ {', "[ 'ok', {") + "} ],\n  actions: [ { name: 'go', isAvailable: async function(la|bel) {} } ]"), '**label**', 'filled: isAvailable');
  has(hover(props + "} ],\n  actions: [ { name: 'go', isEnabled: function(dele|gate) {} } ]"), '**delegate**', 'filled: a member only the loaded class writes');
  test(hover(props + "validateObj: function(noSuch|Name) {} } ]") === null, 'filled: a name that is no member says nothing');
  [ 'internalIsAvailable', 'internalIsEnabled' ].forEach(function(key) {
    has(hover(props + "} ],\n  actions: [ { name: 'go', " + key + ": function(la|bel) {} } ]"), '**label**', 'filled: ' + key);
  });
  has(hover("  methods: [ function f() { this.dele|gate; } ]"), '**delegate**', 'this.x of a member the class inherits');
  has(hover("  mixins: [ 'foam.parse.lsp.test.Mixed', 'foam.parse.lsp.test.Gone' ],\n  methods: [ function f() { this.mixed|In; } ]"), 'mixedIn', 'this.x where another mixin is not loaded');
  has(hover("  methods: [ function getTitle$() {}, function f() { this.getTi|tle$(); } ]"), 'getTitle$(', 'a method whose name ends in $');
  has(hover(props + "} ],\n  methods: [ function f() { this.la|bel$.sub(null); } ]"), '**label**', 'x$ is the property x');
  test(hover("  requires: [ 'foam.core.auth.User' ],\n  methods: [ function f() { this.User.i|d; } ]") === null, 'a property of instances is no member of the class');

  has(hover("  mixins: [ 'foam.parse.lsp.test.Mixed' ],\n  methods: [ function f() { this.mixed|In; } ]"), 'mixedIn', 'this.x of a member a mixin adds');
  [ 'constructor', 'valueOf', '__proto__' ].forEach(function(name) {
    test(hover("  methods: [ function f() { this.nope." + name.slice(0, 2) + "|" + name.slice(2) + "; } ]") === null, 'a name of Object is no member: ' + name);
    var got;
    try { got = hover("  methods: [ function f() { var o = function() { this." + name.slice(0, 2) + "|" + name.slice(2) + "(); }; } ]"); } catch ( e ) { got = e.message; }
    test(got === null, 'nor a short name of requires: ' + name + ' (got ' + got + ')');
  });
  var binder = foam.parse.lsp.Binder.create({ index: index });
  [ 'valueOf', 'constructor' ].forEach(function(name) {
    test(binder.hasMember('foam.core.auth.User', name) === false, 'hasMember: ' + name + ' of Object is no member');
  });
  test(binder.hasMember('foam.core.auth.User', 'email') === true, 'hasMember: email is one');
  var sig = foam.parse.lsp.handlers.SignatureHelpHandler.create({ index: index, cache: cache });
  var call = "foam.CLASS({\n  package: 'foam.parse.lsp.test', name: 'Filled',\n  methods: [ function f() { var o = function() { this.hasOwnProperty(); }; } ]\n});";
  var help = sig.handle(call, { line: 2, character: call.split('\n')[2].indexOf('hasOwnProperty(') + 15 }, 'file:///tmp/Filled.js');
  test(help && help.signatures[0].label.indexOf('hasOwnProperty(') === 0, 'signature help of this.hasOwnProperty, where `this` is not fixed (got ' + JSON.stringify(help) + ')');

  var en = "foam.ENUM({\n  package: 'foam.parse.lsp.test', name: 'Colored',\n  properties: [ { class: 'String', name: 'background' } ],\n  values: [ { name: 'A', background: 'red' } ]\n});";
  var r = hoverHandler.handle(en, { line: 3, character: en.split('\n')[3].indexOf('background') + 1 }, 'file:///tmp/Colored.js');
  test(r && r.contents.value.indexOf('**background**') === 0, 'a key of an enum value is the property (got ' + JSON.stringify(r && r.contents.value.slice(0, 60)) + ')');
})();

// === Key hover reads no comment ===
section('HoverHandler — key scope past a comment');
(function() {
  var src = "foam.CLASS({\n  properties: [\n    {\n      // don't\n      value: 1\n    }\n  ]\n});";
  var scope = hoverHandler.detectKeyScope_(src, { line: 4, character: 8 });
  test(scope === 'propKey', 'value: under a comment with a quote is a property key (got ' + scope + ')');
})();

module.exports = { done: byNameHoverDone.catch(function(e) {
  test(false, 'byName hover lane failed — ' + ( e && e.message ? e.message : e ));
}) };
