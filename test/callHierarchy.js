/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// textDocument/prepareCallHierarchy + callHierarchy/{incoming,outgoing}Calls.
// Answered by References: the calls among the references, and in the method's body.

var h = require('./_harness');
var test = h.test, section = h.section;
var index = h.index, cache = h.cache;

index.buildFileIndex();

var ch = foam.parse.lsp.handlers.CallHierarchyHandler.create({ index: index, cache: cache });


// Synthetic class: methodA calls methodB; methodC calls methodB.
foam.CLASS({
  package: 'foam.parse.lsp.callhtest',
  name:    'CallHierarchyFixture',
  methods: [
    function methodA() { return this.methodB(); },
    function methodB() { return 1; },
    function methodC() { return this.methodB() + 1; },
    function isolated() { return 0; }
  ]
});

// Force rebuild of caches that depend on the new class.
index.invalidateSymbolIndex_();


// === prepare ===

section('CallHierarchyHandler.prepare');

// Build text whose cursor lands on methodB inside the methods array.
var prepText = "foam.CLASS({\n  package: 'foam.parse.lsp.callhtest',\n  name: 'CallHierarchyFixture',\n  methods: [\n    function methodB() { return 1; }\n  ]\n});";
// Cursor lands somewhere inside the methodB identifier on line 4.
var preps = ch.prepare(prepText, { line: 4, character: 16 }, 'file:///synthetic');
test(Array.isArray(preps), 'prepare returns an array');
test(preps.length === 1 && preps[0].data.classId === 'foam.parse.lsp.callhtest.CallHierarchyFixture',
  'prepare resolves the cursor method to the synthetic class');
test(preps.length === 1 && preps[0].data.memberName === 'methodB',
  'prepare records the method name');

// Negative: cursor on a non-method identifier returns null.
var nonPrep = ch.prepare("var x = 1;", { line: 0, character: 4 }, '');
test(nonPrep === null, 'prepare returns null when the cursor is not on a method');


// === Real method positions (itemFor_) ===

section('CallHierarchy — real method positions');
var realCls = index.getClass('foam.core.controller.ApplicationController');
if ( realCls && index.getFilePath('foam.core.controller.ApplicationController') ) {
  var realMethods = realCls.getOwnAxiomsByClass(foam.lang.Method);
  var named = realMethods.filter(function(m) { return typeof m.name === 'string' && m.name; });
  if ( named.length ) {
    var mItem = ch.itemFor_('foam.core.controller.ApplicationController', named[0].name);
    test(mItem.range.start.line > 0,
      'itemFor_: real method ' + named[0].name + ' has a non-zero line (@' + mItem.range.start.line + ')');
  } else {
    test(true, 'method position test skipped (no named own methods)');
  }
} else {
  test(true, 'method position test skipped (ApplicationController not in file index)');
}

// === itemFor_ uses the position's own uri ===
// A method need not live in its class's file: the position's own uri goes with its
// line. The method asked here is written in FObject.java only.
var javaItem = ch.itemFor_('foam.lang.FObject', index.getJavaMethods('foam.lang.FObject')[0].name);
test(javaItem && javaItem.uri.endsWith('.java'),
  'itemFor_: a Java-resolved method keeps the .java uri its position came from'
  + ' (got ' + ( javaItem ? javaItem.uri.split('/').pop() : 'null' ) + ')');
test(javaItem && javaItem.range.start.line > 0,
  'itemFor_: and a real line inside it (@' + ( javaItem ? javaItem.range.start.line : '?' ) + ')');

// === Calls ===

// The fixture is in a file, for the references to read.
var fs = require('fs'), path = require('path');
var dir = fs.realpathSync(fs.mkdtempSync(path.join(require('os').tmpdir(), 'foam-lsp-calls-')));
var fixture = path.join(dir, 'Calls.js');
fs.writeFileSync(fixture, [
  "foam.CLASS({",
  "  package: 'test.calls',",
  "  name: 'Calls',",
  "  properties: [",
  "    { name: 'made', factory: function() { return this.methodB(); } }",
  "  ],",
  "  methods: [",
  "    function methodA() { return this.methodB(); },",
  "    { name: 'methodB', type: 'Integer', code: function() { return 1; }, javaCode: 'return 1;' },",
  "    function methodC() { return this.methodB() + this.methodD(); },",
  "    function methodD() { return 1; },",
  "    function isolated() { var f = this.methodB; },",
  "    function callsInner() { return this.Inner.create().inner(); }",
  "  ],",
  "  classes: [",
  "    { name: 'Inner', extends: 'test.calls.Calls', methods: [",
  "      function inner() {",
  "        return this.methodB();",
  "      }",
  "    ] }",
  "  ]",
  "});",
  "" ].join('\n'));
var hand = path.join(dir, 'Hand.java');
fs.writeFileSync(hand, [
  "package test.calls;",
  "",
  "public class Hand {",
  "  public void go(test.calls.Calls c) {",
  "    c.methodB();",
  "  }",
  "}",
  "" ].join('\n'));
// No pom lists this one, so it is not loaded and only its declaration says where it is.
var unlisted = path.join(dir, 'CallsCase.js');
fs.writeFileSync(unlisted, [
  "foam.CLASS({",
  "  package: 'test.calls',",
  "  name: 'CallsCase',",
  "  extends: 'test.calls.Calls',",
  "  methods: [",
  "    function cased() { return this.methodB(); }",
  "  ]",
  "});",
  "" ].join('\n'));
var pom = path.join(dir, 'pom.js');
fs.writeFileSync(pom, "foam.POM({ name: 'calls', files: [ { name: 'Calls', flags: 'js' } ] });\n");
var calls = foam.parse.lsp.handlers.CallHierarchyHandler.create({ index: index, cache: cache });
calls.references.roots = [ dir ];
var itemOf = function(name) { return { data: { classId: 'test.calls.Calls', memberName: name } }; };

module.exports.done = (async function() {
  try {
    // Categories loaded after this one rebuild the index; wait them out, then add the fixture.
    await new Promise(setImmediate);
    index.reindexPath(pom, 'pom');
    // As the walk of src/ reads a file.
    index.declarations_();
    index.readDeclarations_(unlisted);
    index.declIndex_ = null;
    var incoming = await calls.incomingCalls(itemOf('methodB'));
    var from = incoming.map(function(c) { return c.from.name; }).sort().join();
    test(from === 'cased,go,inner,made,methodA,methodC', 'incomingCalls: the methods that call methodB, not the one that only reads it (got ' + from + ')');
    var placeOf = function(name) { var c = incoming.find(function(c) { return c.from.name === name; }); return c && c.from.uri.split('/').pop() + ':' + c.from.range.start.line; };
    test(placeOf('go') === 'Hand.java:3', 'incomingCalls: a .java caller is its file, at its method (got ' + placeOf('go') + ')');
    test(placeOf('made') === 'Calls.js:4', 'incomingCalls: a call in a factory is at the property (got ' + placeOf('made') + ')');
    test(placeOf('cased') === 'CallsCase.js:5', 'incomingCalls: a caller in a class not loaded is at its method (got ' + placeOf('cased') + ')');
    test(placeOf('inner') === 'Calls.js:17', 'incomingCalls: a caller in an inner class is at its call (got ' + placeOf('inner') + ')');
    test(incoming.every(function(c) { return c.fromRanges.length === 1 && c.fromRanges[0].start.line > 0; }), 'incomingCalls: where each call is written');
    var toInner = ( await calls.outgoingCalls(itemOf('callsInner')) ).find(function(c) { return c.to.name === 'inner'; });
    test(toInner && toInner.to.uri === 'file://' + fixture && toInner.to.range.start.line === 16, 'outgoingCalls: a method of an inner class is at its line (got ' + JSON.stringify(toInner && toInner.to) + ')');
    var out = await calls.outgoingCalls(itemOf('methodA'));
    test(out.map(function(c) { return c.to.name; }).join() === 'methodB', 'outgoingCalls: methodA calls methodB');
  } catch (e) {
    test(false, 'calls threw: ' + e.stack);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();
