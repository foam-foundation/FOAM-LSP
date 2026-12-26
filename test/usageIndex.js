/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Workspace usage indexes. FoamIndex walks every class's axioms and
// records who references each class via JavaScript method bodies, Java
// code blocks, and string-keyed context names. Builds the data plane
// behind ReferencesHandler / CallHierarchyHandler.

var h = require('./_harness');
var test = h.test, section = h.section;
var index = h.index, cache = h.cache, analyzer = h.analyzer;

index.buildFileIndex();


// === Synthetic usage detection ===
//
// Building the workspace-wide usage index walks every class's function
// bodies (~thousands of fn.toString() calls). To stay within the 30s
// test watchdog, we use a small synthetic scanner that exercises the
// extraction logic without forcing a full registry walk.

section('FoamIndex JS usage detection — synthetic');

// Register synthetic Target + Source classes.
foam.CLASS({
  package: 'foam.parse.lsp.usagetest',
  name:    'UsageTestTarget'
});
foam.CLASS({
  package: 'foam.parse.lsp.usagetest',
  name:    'UsageTestSource',
  requires: [ 'foam.parse.lsp.usagetest.UsageTestTarget' ],
  methods: [
    function build() {
      return this.UsageTestTarget.create();
    }
  ]
});

// Exercise scanFunctions_ directly on the synthetic Source model — checks
// that we visit the methods array and emit the function body.
var src    = foam.maybeLookup('foam.parse.lsp.usagetest.UsageTestSource');
var seen   = [];
index.scanFunctions_(src, function(text, axiomName) {
  seen.push({ axiomName: axiomName, hasTarget: text.indexOf('this.UsageTestTarget') !== -1 });
});
test(seen.length > 0, 'scanFunctions_: visits at least one function axiom on the synthetic source');
test(seen.some(function(s) { return s.axiomName.indexOf('methods.build') === 0; }),
  'scanFunctions_: emits the methods.build axiom name');
test(seen.some(function(s) { return s.hasTarget; }),
  'scanFunctions_: function body contains the this.UsageTestTarget reference');

// invalidateSymbolIndex_ is the public entry point that drops both the
// symbol cache and the usage cache. Just verify it doesn't crash.
index.invalidateSymbolIndex_();
test(true, 'invalidateSymbolIndex_ executes without throwing');

// End-to-end: walk every registered class via getJsUsages, then assert that
// our synthetic Source shows up as a user of synthetic Target. This drives
// scanFunctions_ across the full workspace.

section('FoamIndex.getJsUsages — workspace build (end-to-end)');
try {
  var none = index.getJsUsages('nonexistent.NoSuchClass');
  test(Array.isArray(none), 'getJsUsages returns array');
  test(none.length === 0, 'getJsUsages returns empty array for unknown class');

  var uses = index.getJsUsages('foam.parse.lsp.usagetest.UsageTestTarget');
  test(uses.some(function(u) { return u.sourceClassId === 'foam.parse.lsp.usagetest.UsageTestSource'; }),
    'workspace build: synthetic Source recorded as JS user of synthetic Target');
  test(uses.some(function(u) { return u.kind === 'usage-js'; }),
    'workspace build: usage entry tagged kind=usage-js');
} catch (err) {
  test(false, 'getJsUsages workspace build threw: ' + err.message + ' :: ' + (err.stack || '').split('\n').slice(0,5).join(' | '));
}


// === FoamIndex Java usage scanner — synthetic ===
//
// LSPMaker sets flags.genjava=true at boot so the Java refinements
// (foam/java/refinements.js — gated on the genjava flag in foam/src/pom.js)
// load alongside the LSP. With those in place, Method and Property carry
// javaCode / javaPostSet / javaFactory / etc. — the scanner reads them
// straight off the FOAM axioms, no regex over file text.

section('FoamIndex Java usage detection — synthetic');

foam.CLASS({
  package: 'foam.parse.lsp.javausagetest',
  name:    'JavaUsageTarget'
});

foam.CLASS({
  package: 'foam.parse.lsp.javausagetest',
  name:    'JavaUsageSource',
  javaImports: [ 'foam.parse.lsp.javausagetest.JavaUsageTarget' ],
  methods: [
    {
      name:     'doIt',
      javaCode: 'JavaUsageTarget t = new JavaUsageTarget();\nreturn t.toString();'
    }
  ],
  properties: [
    {
      class:        'String',
      name:         'foo',
      javaPostSet:  'JavaUsageTarget t = new JavaUsageTarget(); System.out.println(t);'
    }
  ]
});

var srcCls = foam.maybeLookup('foam.parse.lsp.javausagetest.JavaUsageSource');
var seenJava = [];
index.scanJavaBlocks_(srcCls, function(text, axiomName) {
  seenJava.push({ axiomName: axiomName, hasTarget: text.indexOf('JavaUsageTarget') !== -1 });
});

test(seenJava.length >= 2, 'scanJavaBlocks_: visits at least the method + property java slots (' + seenJava.length + ')');
test(seenJava.some(function(s) { return s.axiomName === 'methods.doIt.javaCode' && s.hasTarget; }),
  'scanJavaBlocks_: methods.doIt.javaCode references the target class');
test(seenJava.some(function(s) { return s.axiomName === 'properties.foo.javaPostSet' && s.hasTarget; }),
  'scanJavaBlocks_: properties.foo.javaPostSet references the target class');


// === FoamIndex.getJavaUsages — workspace build (end-to-end) ===

section('FoamIndex.getJavaUsages — workspace build');

index.invalidateSymbolIndex_();

try {
  var noneJava = index.getJavaUsages('nonexistent.NoSuchClass');
  test(Array.isArray(noneJava), 'getJavaUsages returns array');
  test(noneJava.length === 0, 'getJavaUsages returns empty array for unknown class');

  var javaUses = index.getJavaUsages('foam.parse.lsp.javausagetest.JavaUsageTarget');
  test(javaUses.some(function(u) { return u.sourceClassId === 'foam.parse.lsp.javausagetest.JavaUsageSource'; }),
    'workspace build: synthetic Source recorded as Java user of Target (via javaImports)');
  test(javaUses.some(function(u) { return u.kind === 'usage-java'; }),
    'workspace build: usage entry tagged kind=usage-java');
} catch (err) {
  test(false, 'getJavaUsages workspace build threw: ' + err.message + ' :: ' + (err.stack || '').split('\n').slice(0,5).join(' | '));
}


// === FoamIndex.getStringUsages — exports / imports ===
//
// String references travel through exports: → imports:. We declare a
// Producer that exports a name and a Consumer that imports it, then
// assert the index links them.

section('FoamIndex.getStringUsages — exports/imports');

foam.CLASS({
  package: 'foam.parse.lsp.stringusagetest',
  name:    'StringProducer',
  exports: [ 'as producerProp' ],
  properties: [
    { class: 'String', name: 'producerProp' }
  ]
});

foam.CLASS({
  package: 'foam.parse.lsp.stringusagetest',
  name:    'StringConsumer',
  imports: [ 'producerProp' ]
});

index.invalidateSymbolIndex_();

try {
  var stringUses = index.getStringUsages('producerProp');
  test(Array.isArray(stringUses), 'getStringUsages returns array');
  test(stringUses.some(function(u) {
    return u.sourceClassId === 'foam.parse.lsp.stringusagetest.StringConsumer' && u.kind === 'usage-string';
  }), 'getStringUsages: Consumer recorded as importer of producerProp');
  test(stringUses.some(function(u) {
    return u.sourceClassId === 'foam.parse.lsp.stringusagetest.StringProducer' && u.kind === 'export';
  }), 'getStringUsages: Producer recorded as exporter of producerProp');
} catch (err) {
  test(false, 'getStringUsages threw: ' + err.message);
}

// Unknown name returns empty array.
var noStr = index.getStringUsages('nonexistent_context_key');
test(Array.isArray(noStr), 'getStringUsages: unknown name returns array');
test(noStr.length === 0, 'getStringUsages: unknown name returns empty array');


// === FoamIndex.getMemberUsages — this.<prop|method> inside class ===
//
// Per-class view: where inside class X do methods reference property Y
// or method Y via this.Y? Answers "find references" for a property name
// scoped to its class — without false positives from unrelated files.

section('FoamIndex.getMemberUsages — this.X within a class');

foam.CLASS({
  package: 'foam.parse.lsp.membertest',
  name:    'MemberOwner',
  properties: [
    { class: 'String', name: 'someField' },
    { class: 'String', name: 'unrelatedField' }
  ],
  methods: [
    function readField() {
      // Body reads someField in two distinct axioms.
      return this.someField + ' suffix';
    },
    function writeField() {
      this.someField = 'x';
      return this.someField;
    },
    function ignoresIt() {
      return 42;
    }
  ]
});

index.invalidateSymbolIndex_();

try {
  var memberUses = index.getMemberUsages('foam.parse.lsp.membertest.MemberOwner', 'someField');
  test(Array.isArray(memberUses), 'getMemberUsages: returns array');
  test(memberUses.length >= 2,
    'getMemberUsages: someField is referenced from at least readField + writeField (got ' + memberUses.length + ')');
  test(memberUses.some(function(u) { return u.axiomName === 'methods.readField'; }),
    'getMemberUsages: readField referenced as methods.readField');
  test(memberUses.some(function(u) { return u.axiomName === 'methods.writeField'; }),
    'getMemberUsages: writeField referenced as methods.writeField');
  test(memberUses.every(function(u) { return u.kind === 'usage-member'; }),
    'getMemberUsages: every entry tagged kind=usage-member');
  test(memberUses.every(function(u) { return u.memberKind === 'property'; }),
    'getMemberUsages: someField identified as memberKind=property');

  var noField = index.getMemberUsages('foam.parse.lsp.membertest.MemberOwner', 'unrelatedField');
  test(noField.length === 0,
    'getMemberUsages: unrelatedField (declared but unreferenced) returns no usages');
} catch (err) {
  test(false, 'getMemberUsages threw: ' + err.message);
}


// === ReferencesHandler wired to usage indexes ===
//
// Confirms the handler picks up the new usage edges, not just the
// declaration-site graph. The synthetic UsageTestSource references
// UsageTestTarget via this.UsageTestTarget.create() inside its build()
// method — find references on Target should now surface Source.

section('ReferencesHandler — includes JS/Java/string usages');

try {
  var refsHandler = foam.parse.lsp.handlers.ReferencesHandler.create({
    index: index, cache: cache, analyzer: analyzer
  });

  var refsText  = "foam.CLASS({\n  extends: 'foam.parse.lsp.usagetest.UsageTestTarget'\n});";
  var refsResult = refsHandler.handle(refsText, { line: 1, character: 45 }, 'file:///t');
  test(Array.isArray(refsResult), 'ReferencesHandler: returns array');

  // The Source class references Target via this.UsageTestTarget.create();
  // the references handler should now surface its file path (when indexed).
  var sourcePath = index.getFilePath('foam.parse.lsp.usagetest.UsageTestSource');
  if ( sourcePath ) {
    var sourceUri = 'file://' + sourcePath;
    test(refsResult.some(function(loc) { return loc.uri === sourceUri; }),
      'ReferencesHandler: surfaces Source via JS usage (uri=' + sourceUri + ')');
  } else {
    test(true, 'ReferencesHandler: synthetic Source has no indexed file (covered by getJsUsages test)');
  }
} catch (err) {
  test(false, 'ReferencesHandler threw: ' + err.message + ' :: ' + (err.stack || '').split('\n').slice(0,3).join(' | '));
}


// === referencesForClassId — a foam.lang class written by its short name ===
section('referencesForClassId — short names of foam.lang classes');
(function() {
  var refs  = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index, cache: h.cache });
  var lines = refs.referencesForClassId('foam.lang.Int').map(function(l) {
    var text = require('fs').readFileSync(l.uri.slice(7), 'utf8').split('\n')[l.range.start.line];
    return { file: l.uri.split('/').pop(), code: text.trim(), at: text.slice(l.range.start.character, l.range.end.character) };
  });
  test(lines.some(function(l) { return l.file === 'types.js' && l.code === "extends: 'Int',"; }),
    "a class that writes extends: 'Int' is listed (got " + lines.length + ' places)');
  test(lines.some(function(l) { return l.file === 'CView.js' && /class: 'Int'/.test(l.code) && l.at === 'Int'; }),
    "a property that writes class: 'Int' is listed, at the name");
  test(lines.some(function(l) { return /\.jrl$/.test(l.file); }), 'a journal row that names Int is listed');
  var dates = refs.referencesForClassId('foam.lang.Date').filter(function(l) {
    var text = require('fs').readFileSync(l.uri.slice(7), 'utf8').split('\n')[l.range.start.line];
    return /new Date\(/.test(text) && ! /['"]Date['"]|foam\.lang\.Date/.test(text);
  });
  test(dates.length === 0, "JavaScript's own Date is not listed (got " + dates.length + ')');
})();

// === referencesForClassId — no duplicate rows + javaCode consumer file ===
//
// Dup cause: a file defining multiple classes gets a full-file
// buildLocations_ scan once per defined class (live measurement 2026-08-23:
// Commands.js:338:15 repeated for foam.core.boot.CSpec).

section('referencesForClassId — dedup + java consumer locations');

try {
  var dedupHandler = foam.parse.lsp.handlers.ReferencesHandler.create({
    index: index, cache: cache, analyzer: analyzer
  });

  // T2c: no repeated uri:line:char row for a class defined among multi-class files.
  var cspecLocs = dedupHandler.referencesForClassId('foam.core.boot.CSpec');
  var locSeen = {}, dupCount = 0;
  for ( var li = 0 ; li < cspecLocs.length ; li++ ) {
    var lk = cspecLocs[li].uri + ':' + cspecLocs[li].range.start.line + ':' + cspecLocs[li].range.start.character;
    if ( locSeen[lk] ) dupCount++;
    locSeen[lk] = true;
  }
  test(dupCount === 0, 'referencesForClassId(CSpec): no duplicate uri:line:char rows (dups: ' + dupCount + ')');
} catch (err) {
  test(false, 'dedup section threw: ' + err.message);
}


// === referencesForClassId — index failures logged, not swallowed ===
//
// The four usage-index lookups were wrapped in bare catch(e){} — a broken
// index was indistinguishable from "no usages" (how #5265 shipped unseen).

section('referencesForClassId — index failures are logged');

var lcOrigErr = console.error;
try {
  var lcHandler = foam.parse.lsp.handlers.ReferencesHandler.create({
    index: index, cache: cache, analyzer: analyzer
  });

  var lcOrig = index.getJavaUsages;
  index.getJavaUsages = function() { throw new Error('boom-java-index'); };
  var lcMsgs = [];
  console.error = function(m) { lcMsgs.push(String(m)); };

  var lcLocs = lcHandler.referencesForClassId('foam.dao.ArraySink');

  console.error = lcOrigErr;
  index.getJavaUsages = lcOrig;

  test(Array.isArray(lcLocs) && lcLocs.length > 0,
    'throwing index still returns the other indexes\' locations');
  test(lcMsgs.some(function(m) { return m.indexOf('boom-java-index') !== -1 && m.indexOf('foam.dao.ArraySink') !== -1; }),
    'index failure logged with error message and target class');
} catch (err) {
  console.error = lcOrigErr;
  test(false, 'logged-catch section threw: ' + err.message);
}


// === FoamIndex Java usage — cross-package via javaImports (issue #5265) ===
//
// The fixture above puts Source and Target in the SAME package, so it
// resolves through the package fallback and never exercises the javaImports
// lookup. These classes are cross-package on purpose: only javaImports can
// resolve the short name. Fixture provenance: at boot the java refinements
// adapt each javaImports string into a foam.java.JavaImport object
// ({ name: generated 'javaimport_'+import label, import: full path }) —
// the form production hands buildJavaUsageIndex_, and the form these
// runtime-declared classes carry too (probed 2026-08-23).

section('FoamIndex Java usage — cross-package javaImports (issue #5265)');

foam.CLASS({
  package: 'foam.parse.lsp.javausagetest.pkga',
  name:    'CrossPkgTarget'
});

foam.CLASS({
  package: 'foam.parse.lsp.javausagetest.pkgb',
  name:    'CrossPkgSource',
  javaImports: [ 'foam.parse.lsp.javausagetest.pkga.CrossPkgTarget' ],
  methods: [
    {
      name:     'doIt',
      javaCode: 'CrossPkgTarget t = new CrossPkgTarget();\nreturn t.toString();'
    }
  ]
});

index.invalidateSymbolIndex_();

try {
  // Provenance guard: if FOAM ever stops adapting strings to JavaImport
  // objects, this fixture no longer represents production — fail loudly.
  var xSrc = foam.maybeLookup('foam.parse.lsp.javausagetest.pkgb.CrossPkgSource');
  var xJi  = xSrc.model_.javaImports[0];
  test(xJi && typeof xJi !== 'string' && typeof xJi.import === 'string',
    'fixture provenance: javaImports adapted to JavaImport objects at boot');

  // T1a: cross-package javaCode consumer recorded.
  var xUses = index.getJavaUsages('foam.parse.lsp.javausagetest.pkga.CrossPkgTarget');
  test(xUses.some(function(u) { return u.sourceClassId === 'foam.parse.lsp.javausagetest.pkgb.CrossPkgSource'; }),
    'cross-package javaCode consumer recorded via JavaImport object (issue #5265)');

  // T1b: the generated JavaImport.name label is never a usage key.
  test(index.getJavaUsages('javaimport_foam.parse.lsp.javausagetest.pkga.CrossPkgTarget').length === 0,
    'generated javaimport_ label is not a usage key');
} catch (err) {
  test(false, 'cross-package java usage threw: ' + err.message);
}


// === Spec acceptance (issue #5265 repro): real workspace consumer ===
//
// Pinned to real foam3 classes on purpose — this is the literal issue repro.
// If upstream churn ever removes DisableOldReferralCodesRuleAction, replace
// with a committed fixture file registered under a test pom (spec, Testing).

section('getJavaUsages — real workspace acceptance (issue #5265)');

try {
  var arraySinkUses = index.getJavaUsages('foam.dao.ArraySink');
  test(arraySinkUses.some(function(u) {
    return u.sourceClassId === 'foam.core.referral.DisableOldReferralCodesRuleAction';
  }), 'issue #5265 repro: DisableOldReferralCodesRuleAction recorded as javaCode consumer of ArraySink');

  // Location level (T2a): the consumer's FILE appears at usage lines —
  // depends on the index fix; the handler + dedup landed in the earlier
  // stacked tasks (execution order: Task 2 -> Task 3 -> this task).
  var asHandler = foam.parse.lsp.handlers.ReferencesHandler.create({
    index: index, cache: cache, analyzer: analyzer
  });
  var drcLocs = asHandler.referencesForClassId('foam.dao.ArraySink').filter(function(l) {
    return l.uri.indexOf('DisableOldReferralCodesRuleAction.js') !== -1;
  });
  test(drcLocs.length >= 2,
    'referencesForClassId(ArraySink): javaCode-only consumer file present at usage lines (got ' + drcLocs.length + ')');
} catch (err) {
  test(false, 'ArraySink acceptance threw: ' + err.message);
}


// === memberReferencesForClassId — property call-site LINES (byName path) ===
//
// foam/byName `references` ignored memberName: Class.member returned class
// references, never the member's call-site lines (#5265-adjacent blind spot,
// verified 2026-08-23: byNameResult had no member branch). The by-id core of
// propertyReferences_ now serves it. Truth is self-derived: the expected
// line is found by scanning the real source file, so upstream churn moves
// the expectation instead of breaking it.

section('memberReferencesForClassId — property call-site lines (byName member path)');

try {
  var mrHandler = foam.parse.lsp.handlers.ReferencesHandler.create({
    index: index, cache: cache, analyzer: analyzer
  });

  var mrLocs = mrHandler.memberReferencesForClassId('foam.dao.ArraySink', 'array');
  test(Array.isArray(mrLocs) && mrLocs.length > 0,
    'memberReferencesForClassId(ArraySink, array): returns locations');

  var mrFs    = require('fs');
  var mrPath  = index.getFilePath('foam.dao.ArraySink');
  var mrLines = mrFs.readFileSync(mrPath, 'utf8').split('\n');
  var mrPushLine = -1;
  for ( var mi = 0 ; mi < mrLines.length ; mi++ ) {
    if ( mrLines[mi].indexOf('this.array.push') !== -1 ) { mrPushLine = mi; break; }
  }
  test(mrPushLine !== -1, 'fixture: ArraySink.js still has a this.array.push call site');
  test((mrLocs || []).some(function(l) {
    return l.uri === 'file://' + mrPath && l.range.start.line === mrPushLine;
  }), 'usage LINE matched: this.array.push call site at line ' + mrPushLine + ' (not the declaration)');

  // Not an own property/message/constant: null so the caller falls back to
  // class references (methods keep going through callHierarchy).
  test(mrHandler.memberReferencesForClassId('foam.dao.ArraySink', 'noSuchMember') === null,
    'unknown member returns null (falls back to class references)');

  // CONSTANT-case call sites: mlang predicate code writes `EQ(Ticket.CREATED_FOR, x)`,
  // never `EQ(Ticket.createdFor, x)`. None of the five original patterns
  // (.propName / propName: / 'propName' / getPropName( / setPropName() ever
  // matched that CONSTANT form — though PIIReportRequestView.js is not proof
  // of it by itself: the file already has a `createdFor: user.id` key-position
  // hit at :41 that pattern 2 (`propName\s*:`) matches with or without the
  // CONSTANT-case fix. Only the line-level assertion below, pinned to the
  // `this.Ticket.CREATED_FOR` call site at :122, is specific to this change.
  var cfLocs = mrHandler.memberReferencesForClassId('foam.core.ticket.Ticket', 'createdFor');

  var cfFs    = require('fs');
  var cfPath  = index.getFilePath('foam.core.pii.PIIReportRequestView');
  var cfLines = cfFs.readFileSync(cfPath, 'utf8').split('\n');
  var cfLine = -1;
  for ( var ci = 0 ; ci < cfLines.length ; ci++ ) {
    if ( cfLines[ci].indexOf('this.Ticket.CREATED_FOR') !== -1 ) { cfLine = ci; break; }
  }
  test(cfLine !== -1, 'fixture: PIIReportRequestView.js still has a this.Ticket.CREATED_FOR call site');
  test((cfLocs || []).some(function(l) {
    return l.uri === 'file://' + cfPath && l.range.start.line === cfLine;
  }), 'CONSTANT-case usage LINE matched: this.Ticket.CREATED_FOR call site at line ' + cfLine);
} catch (err) {
  test(false, 'member references section threw: ' + err.message);
}


// === memberScanLocations_ — javaImports-only requirer via getJavaUsages ===
//
// `memberScanLocations_` (ReferencesHandler.js) adds every class whose
// javaCode names the owner through `javaImports` (`index.getJavaUsages`) to
// the scan set, alongside subclasses and `requires:`/`of:` requirers.
// UserPropertyAvailabilityService.js is a real, un-fixtured example: it has
// NO `requires:` array at all, lists `foam.core.auth.User` only in
// `javaImports`, and its javaCode calls `EQ(User.SPID, spid)`. If the
// getJavaUsages addition were removed, this file would drop out of
// User.spid's scan set entirely (it is not a requirer, not a subclass, not
// an of-user).

section('memberScanLocations_ — javaImports-only requirer scanned via getJavaUsages');

try {
  var jcCls = foam.maybeLookup('foam.core.auth.UserPropertyAvailabilityService');
  test(!! jcCls, 'fixture: UserPropertyAvailabilityService is registered');

  var jcModel = jcCls && jcCls.model_;
  test(jcModel && ! jcModel.requires,
    'precondition: UserPropertyAvailabilityService has no requires: array (User reaches it only via javaImports)');

  var jcRequirers = index.getRequirers('foam.core.auth.User');
  test(jcRequirers.indexOf('foam.core.auth.UserPropertyAvailabilityService') === -1,
    'precondition: getRequirers(User) does not include it (confirms the requires:/of: paths do not already cover this file)');

  var jcFs   = require('fs');
  var jcPath = index.getFilePath('foam.core.auth.UserPropertyAvailabilityService');
  var jcLines = jcFs.readFileSync(jcPath, 'utf8').split('\n');
  var jcLine = -1;
  for ( var ji = 0 ; ji < jcLines.length ; ji++ ) {
    if ( jcLines[ji].indexOf('EQ(User.SPID') !== -1 ) { jcLine = ji; break; }
  }
  test(jcLine !== -1, 'fixture: UserPropertyAvailabilityService.js still has an EQ(User.SPID, ...) call site');

  var jcLocs = mrHandler.memberReferencesForClassId('foam.core.auth.User', 'spid');
  test((jcLocs || []).some(function(l) {
    return l.uri === 'file://' + jcPath && l.range.start.line === jcLine;
  }), 'memberReferencesForClassId(User, spid) includes the javaImports-only javaCode site in ' +
    'UserPropertyAvailabilityService.js at line ' + jcLine + ' (got ' +
    (jcLocs ? jcLocs.length : jcLocs) + ' locations)');
} catch (err) {
  test(false, 'javaImports-only member scan section threw: ' + err.message);
}


// === getRequirers — a refines: block's requires: is otherwise invisible ===
//
// `foam.CLASS({ refines: ... })` returns before `registerFactory` runs
// (`src/foam/lang/EndBoot.js`), so the refinement's own id never lands in
// `foam.__context__.__cache__`, and `getAllClassIds` (which `getRequirers`
// walks) never sees it — a refinement's OWN `requires:` array used to be
// invisible to `getRequirers`, even though the refined class's `model_` is
// untouched by the refinement so the class-walk loop can't find it either
// way. `UserRefine.js` is the real, un-fixtured miss: `PIIReportUserRefines`
// refines `foam.core.auth.User`, `requires: [ ..., 'foam.core.ticket.Ticket' ]`,
// and its action code calls `this.EQ(this.Ticket.CREATED_FOR, this.id)`.

section('getRequirers — refines: block requires: (refinement-only requirer)');

try {
  var rfModel = foam.USED['foam.core.pii.PIIReportUserRefines'];
  test(!! rfModel && rfModel.refines === 'foam.core.auth.User',
    'fixture: PIIReportUserRefines is a registered refines: block for User');
  test(!! rfModel && Array.isArray(rfModel.requires) &&
    rfModel.requires.indexOf('foam.core.ticket.Ticket') !== -1,
    'fixture: PIIReportUserRefines requires foam.core.ticket.Ticket');

  var rfRequirers = index.getRequirers('foam.core.ticket.Ticket');
  test(rfRequirers.indexOf('foam.core.pii.PIIReportUserRefines') !== -1,
    'getRequirers(Ticket) includes the refinement id itself, got: ' + JSON.stringify(rfRequirers));

  var rfFs   = require('fs');
  var rfPath = index.getFilePath('foam.core.pii.PIIReportUserRefines');
  test(!! rfPath && rfPath.indexOf('UserRefine.js') !== -1,
    'getFilePath resolves the refinement id to UserRefine.js, got: ' + JSON.stringify(rfPath));

  var rfLines = rfFs.readFileSync(rfPath, 'utf8').split('\n');
  var rfLine = -1;
  for ( var ri = 0 ; ri < rfLines.length ; ri++ ) {
    if ( rfLines[ri].indexOf('this.Ticket.CREATED_FOR') !== -1 ) { rfLine = ri; break; }
  }
  test(rfLine !== -1, 'fixture: UserRefine.js still has a this.Ticket.CREATED_FOR call site');

  var rfLocs = mrHandler.memberReferencesForClassId('foam.core.ticket.Ticket', 'createdFor');
  test((rfLocs || []).some(function(l) {
    return l.uri === 'file://' + rfPath && l.range.start.line === rfLine;
  }), 'memberReferencesForClassId(Ticket, createdFor) includes the refines: block\'s call site in ' +
    'UserRefine.js at line ' + rfLine + ' (got ' + (rfLocs ? rfLocs.length : rfLocs) + ' locations)');
} catch (err) {
  test(false, 'refines: requires: member scan section threw: ' + err.message);
}


// === memberScanLocations_ — dedup when multiple classes share a file ===
//
// Same dup shape as referencesForClassId's fix, but for the member scan:
// filesToScan can list several class ids (the defining class + a subclass +
// a requirer) that all resolve to the SAME source file, and each id is
// scanned unconditionally — every real call-site row then repeats once per
// class id that maps to that file.

section('memberScanLocations_ — dedup when multiple classes share a file');

(function() {
  var os = require('os'), fs = require('fs'), path = require('path');
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'member-dedup-'));
  var f = path.join(dir, 'Pair.js');
  // TwoA extends lsptest.dedup.Base and TwoB requires it — BOTH ids resolve
  // to this one file, which without dedup is scanned once per id, doubling
  // every `.payload` row.
  fs.writeFileSync(f, [
    "foam.CLASS({ package: 'lsptest.dedup', name: 'TwoA', extends: 'lsptest.dedup.Base',",
    "  methods: [ function m() { return this.payload; } ] });",
    "foam.CLASS({ package: 'lsptest.dedup', name: 'TwoB',",
    "  requires: [ 'lsptest.dedup.Base' ],",
    "  methods: [ function n() { var b = this.Base.create(); return b.payload; } ] });"
  ].join('\n'));

  foam.CLASS({ package: 'lsptest.dedup', name: 'Base', properties: [ 'payload' ] });
  foam.CLASS({ package: 'lsptest.dedup', name: 'TwoA', extends: 'lsptest.dedup.Base' });
  foam.CLASS({ package: 'lsptest.dedup', name: 'TwoB', requires: [ 'lsptest.dedup.Base' ] });

  // Point all three classes' fileIndex entries at the one fixture file:
  index.fileIndex_ = index.fileIndex_ || {};
  index.fileIndex_['lsptest.dedup.Base'] = { path: f, line: 0 };
  index.fileIndex_['lsptest.dedup.TwoA'] = { path: f, line: 0 };
  index.fileIndex_['lsptest.dedup.TwoB'] = { path: f, line: 2 };

  var dedupMemberHandler = foam.parse.lsp.handlers.ReferencesHandler.create({
    index: index, cache: cache, analyzer: analyzer
  });
  var locs = dedupMemberHandler.memberScanLocations_('lsptest.dedup.Base', 'payload');
  var keys = {};
  var dups = 0;
  for ( var i = 0 ; i < locs.length ; i++ ) {
    var k = locs[i].uri + ':' + locs[i].range.start.line + ':' + locs[i].range.start.character;
    if ( keys[k] ) dups++;
    keys[k] = true;
  }
  test(locs.length > 0, 'memberScanLocations_: member scan found rows in the fixture');
  test(dups === 0, 'memberScanLocations_: no duplicate member rows for a shared file, found ' + dups + ' dups');
})();


// === logLspError helper ===
//
// Single logging idiom for degraded-but-not-fatal LSP failures — every
// catch-and-fallback site routes through this so a broken feature is never
// silently indistinguishable from an empty result.

section('logLspError helper');

(function() {
  var leLogLspError = require('../src/logError').logLspError;
  var leOrigErr = console.error;
  var leCaptured = [];
  console.error = function(msg) { leCaptured.push(msg); };
  try {
    leLogLspError('test op for X', new Error('boom'));
  } finally {
    console.error = leOrigErr;
  }
  test(leCaptured.length === 1 && leCaptured[0] === '[foam-lsp] test op for X: boom',
    'logLspError formats [foam-lsp] context: message');
})();

// === locationSink_ — the dedup guard lives in the sink, not the call sites ===
// Every collector feeding one references result pushes through this sink, so
// a future collector can't silently reintroduce duplicate rows.
section('ReferencesHandler.locationSink_ — gated dedup');

try {
  var sinkHandler = foam.parse.lsp.handlers.ReferencesHandler.create({
    index: index, analyzer: analyzer, cache: cache
  });
  var sk = sinkHandler.locationSink_();
  var mkLoc = function(line) {
    return { uri: 'file:///x.js', range: { start: { line: line, character: 2 }, end: { line: line, character: 5 } } };
  };
  test(sk.push(mkLoc(1)) === true,  'first push of a location is kept (returns true)');
  test(sk.push(mkLoc(1)) === false, 'second push of the same position is dropped (returns false)');
  test(sk.push(mkLoc(2)) === true,  'different position is kept');
  test(sk.locations.length === 2 && sk.length === 2,
    'sink.locations holds kept rows and sink.length mirrors it (for capped collectors)');
} catch (err) {
  test(false, 'locationSink_ section threw: ' + err.message);
}

// A restart reads each file's usage names from disk instead of reparsing it.
section('FoamIndex.usageNames_ — on-disk cache');

var shellCacheDir = process.env.FOAM_LSP_CACHE_DIR, cacheDir = null;
try {
  cacheDir = process.env.FOAM_LSP_CACHE_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'foam-lsp-cache-'));
  index.diskCaches_ = {};
  var KINDS = ['memberRef', 'instCreateReceiver', 'instTagClass', 'instClassRef'];
  var viewFile = index.getFilePath('foam.u2.DetailView');
  var fresh = index.usageNames_(viewFile, KINDS);
  test(fresh && fresh.memberRef.length > 0, 'usageNames_ harvests the names of a real class file');
  index.saveDiskCaches_();

  // A new boot has an empty in-memory state; the saved file must answer.
  index.diskCaches_ = {};
  index.filePosCache_ = {};
  var parses = 0, orig = index.getFilePosMap_;
  index.getFilePosMap_ = function() { parses++; return orig.apply(this, arguments); };
  var again = index.usageNames_(viewFile, KINDS);
  index.getFilePosMap_ = orig;
  test(parses === 0, 'a second boot answers from the saved cache with no grammar parse (parses: ' + parses + ')');
  test(JSON.stringify(again) === JSON.stringify(fresh), 'cached names equal the parsed names');

  // An edited file (new mtime, or new size alone) is parsed again.
  [ 'mtimeMs', 'size' ].forEach(function(field) {
    index.diskCaches_['usage-names'].files[viewFile][field] = 1;
    index.filePosCache_ = {};
    parses = 0;
    index.getFilePosMap_ = function() { parses++; return orig.apply(this, arguments); };
    index.usageNames_(viewFile, KINDS);
    index.getFilePosMap_ = orig;
    test(parses === 1, 'a file whose ' + field + ' changed is reparsed (parses: ' + parses + ')');
  });

  function countParses(fn) {
    var n = 0;
    index.filePosCache_ = {};
    index.getFilePosMap_ = function() { n++; return orig.apply(this, arguments); };
    try { fn(); } finally { index.getFilePosMap_ = orig; }
    return n;
  }

  // A class registered since the save can change what an unchanged file
  // harvests, so a boot with one more class must not use the saved file.
  index.diskCaches_ = {};
  parses = countParses(function() { index.usageNames_(viewFile, KINDS); });
  test(parses === 0, 'fixture: the saved cache answers before a class is added (parses: ' + parses + ')');
  foam.CLASS({ package: 'lsptest.usagecache', name: 'Added' });
  index.diskCaches_ = {};
  parses = countParses(function() { index.usageNames_(viewFile, KINDS); });
  test(parses === 1, 'a boot with a newly registered class ignores the saved cache (parses: ' + parses + ')');
  index.saveDiskCaches_();

  // The grammars extend foam3's foam.parse classes: a change to one of their
  // files is a new key.
  var fsT = require('fs'), pathT = require('path'), roots = globalThis.__foamLSPRoots__;
  var sourceHash = require('../src/sourceHash');
  var realParse = pathT.join(roots.foam3, 'src', 'foam', 'parse');
  var copyRoot  = pathT.join(cacheDir, 'foam3');
  var copyParse = pathT.join(copyRoot, 'src', 'foam', 'parse');
  var copyParseJs = pathT.join(copyParse, 'parse.js');
  fsT.mkdirSync(copyParse, { recursive: true });
  fsT.readdirSync(realParse).filter(function(f) { return /\.js$/.test(f); }).forEach(function(f) {
    fsT.copyFileSync(pathT.join(realParse, f), pathT.join(copyParse, f));
  });
  // The cache a process opens with foam3 at root. opt_initHash: the hash
  // LSPMaker.init took; omitted, a new boot (both hashes of the files as they are).
  function cacheWithFoam3(root, opt_boot, opt_initHash) {
    var real = roots.foam3, key = index.sourceKey__, init = globalThis.__foamLSPInitSourceHash__;
    roots.foam3 = root;
    index.diskCaches_ = {};
    if ( opt_boot ) {
      index.sourceKey__ = undefined;
      globalThis.__foamLSPInitSourceHash__ = opt_initHash !== undefined ? opt_initHash : sourceHash(root);
    }
    try { return index.diskCache_('usage-names', 'usageCacheKey_'); } finally {
      roots.foam3 = real; index.sourceKey__ = key; globalThis.__foamLSPInitSourceHash__ = init; index.diskCaches_ = {};
    }
  }
  test(cacheWithFoam3(roots.foam3, true).loaded === true, 'fixture: the saved usage cache loads with the real foam3');
  test(cacheWithFoam3(copyRoot, true).loaded === true, 'fixture: an unchanged copy of foam3/src/foam/parse loads the same cache');
  var initHash = sourceHash(copyRoot);
  fsT.appendFileSync(copyParseJs, '\n// changed\n');
  test(cacheWithFoam3(copyRoot, true).loaded === false, 'a change to a foam3 foam/parse file invalidates the saved usage cache at the next boot');
  // The running process still holds the grammar it loaded at boot.
  test(cacheWithFoam3(copyRoot).loaded === true, 'a foam/parse file changed after boot does not re-key the running process');

  // A source that changed between LSPMaker.init and buildFileIndex may not be
  // the code that loaded, and a folder that can't be read gives no hash: no
  // cache either way.
  function offWithLog(root, initHash) {
    var logs = [], origErr = console.error, cache;
    console.error = function(m) { logs.push(String(m)); };
    try { cache = cacheWithFoam3(root, true, initHash); } finally { console.error = origErr; }
    return cache === null && logs.some(function(l) { return l.indexOf('cache source key') !== -1; });
  }
  test(offWithLog(copyRoot, initHash), 'a foam/parse file changed during boot turns the cache off, with a log line');
  test(offWithLog(pathT.join(copyRoot, 'missing'), initHash), 'an unreadable foam3 parse folder turns the cache off, with a log line');

  // No pom walk: the hash must come from buildFileIndex itself, not a cache it opens.
  var bootIndex = foam.parse.lsp.FoamIndex.create();
  bootIndex.indexPomFiles_ = bootIndex.walkSkippedProjects_ = function() {};
  bootIndex.buildFileIndex();
  test(typeof bootIndex.sourceKey__ === 'string' && bootIndex.sourceKey__ === index.sourceKey_(),
    'buildFileIndex takes the source hash at boot, before any cache opens');

  // FOAM_LSP_NO_CACHE: no cache object, every call parses.
  process.env.FOAM_LSP_NO_CACHE = '1';
  var noCache, names;
  try {
    index.diskCaches_ = {};
    noCache = index.diskCache_('usage-names', 'usageCacheKey_');
    parses = countParses(function() { names = index.usageNames_(viewFile, KINDS); });
  } finally {
    delete process.env.FOAM_LSP_NO_CACHE;
  }
  test(noCache === null, 'FOAM_LSP_NO_CACHE turns the disk cache off');
  test(parses === 1 && names && names.memberRef.length > 0, 'FOAM_LSP_NO_CACHE still harvests by parsing (parses: ' + parses + ')');
} catch (err) {
  test(false, 'usageNames_ cache section threw: ' + err.message);
} finally {
  index.diskCaches_ = {};
  if ( cacheDir ) require('fs').rmSync(cacheDir, { recursive: true, force: true });
  if ( shellCacheDir === undefined ) delete process.env.FOAM_LSP_CACHE_DIR; else process.env.FOAM_LSP_CACHE_DIR = shellCacheDir;
}

// buildFileIndex evals every pom file; a restart reads the summary from disk instead.
section('FoamIndex.fileModelSummary_ — on-disk cache');

try {
  process.env.FOAM_LSP_CACHE_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'foam-lsp-cache-'));
  index.diskCaches_ = {};
  var fs2 = require('fs');
  var viewFile2 = index.getFilePath('foam.u2.DetailView');
  var rows = index.fileModelSummary_(viewFile2, fs2);
  test(rows.length > 0 && rows[0].name === 'DetailView', 'fileModelSummary_ names the models of a real class file');
  index.saveDiskCaches_();

  index.diskCaches_ = {};
  var evals = 0, origParse = foam.parse.lsp.FileModelCache.prototype.parseFileModels;
  foam.parse.lsp.FileModelCache.prototype.parseFileModels = function() { evals++; return origParse.apply(this, arguments); };
  var rows2 = index.fileModelSummary_(viewFile2, fs2);
  test(evals === 0, 'a second boot answers from the saved cache with no eval (evals: ' + evals + ')');
  test(JSON.stringify(rows2) === JSON.stringify(rows), 'cached rows equal the evaluated rows');

  index.diskCaches_['file-models'].files[viewFile2].mtimeMs = 1;
  index.fileModelSummary_(viewFile2, fs2);
  test(evals === 1, 'a file whose mtime changed is evaluated again (evals: ' + evals + ')');
  foam.parse.lsp.FileModelCache.prototype.parseFileModels = origParse;
  index.diskCaches_ = {};
  delete process.env.FOAM_LSP_CACHE_DIR;
} catch (err) {
  test(false, 'fileModelSummary_ cache section threw: ' + err.message);
}

// The jrl usage index reads a journal again only when its mtime or size changed.
section('FoamIndex.buildJrlUsageIndex_ — on-disk cache');

try {
  var fsJ = require('fs'), pathJ = require('path'), osJ = require('os');
  process.env.FOAM_LSP_CACHE_DIR = fsJ.mkdtempSync(pathJ.join(osJ.tmpdir(), 'foam-lsp-cache-'));
  var jdir = fsJ.mkdtempSync(pathJ.join(osJ.tmpdir(), 'foam-lsp-jrl-'));
  var jf = pathJ.join(jdir, 'a.jrl');
  fsJ.writeFileSync(jf, 'p({"class":"foam.u2.DetailView","id":"x"})\n');
  index.diskCaches_ = {};
  index.buildJrlUsageIndex_([jf]);
  var first = JSON.stringify(index.jrlUsageIndex_.byTarget['foam.u2.DetailView']);
  test(first && first.indexOf('a.jrl') > 0, 'a journal row naming a class is indexed');

  index.diskCaches_ = {};
  var reads = 0, origRead = index.jrlFileUsages_;
  index.jrlFileUsages_ = function() { reads++; return origRead.apply(this, arguments); };
  index.buildJrlUsageIndex_([jf]);
  test(reads === 0, 'a second boot answers from the saved cache with no read (reads: ' + reads + ')');
  test(JSON.stringify(index.jrlUsageIndex_.byTarget['foam.u2.DetailView']) === first, 'cached refs equal the scanned refs');

  fsJ.writeFileSync(jf, 'p({"class":"foam.u2.DetailView","id":"x"})\np({"class":"foam.u2.DetailView","id":"y"})\n');
  index.buildJrlUsageIndex_([jf]);
  test(reads === 1 && index.jrlUsageIndex_.byTarget['foam.u2.DetailView'].length === 2, 'an edited journal is read again (reads: ' + reads + ')');
  index.jrlFileUsages_ = origRead;

  // A class registered after the first build (the save of a new class file)
  // must show in the usages of a journal that has not changed since.
  var lf = pathJ.join(jdir, 'later.jrl');
  fsJ.writeFileSync(lf, 'p({"class":"lsptest.jrlcache.Later","id":"one"})\n');
  index.buildJrlUsageIndex_([lf]);
  test(! index.jrlUsageIndex_.byTarget['lsptest.jrlcache.Later'], 'an unregistered class id is not a journal usage');
  foam.CLASS({ package: 'lsptest.jrlcache', name: 'Later' });
  index.invalidate('lsptest.jrlcache.Later');
  index.buildJrlUsageIndex_([lf]);
  var later = index.jrlUsageIndex_.byTarget['lsptest.jrlcache.Later'] || [];
  test(later.length === 1, 'a class registered after the first build is found in an unchanged journal (usages: ' + later.length + ')');

  // A journal save (server.js didSave) drops the indexes but must not
  // throw away the cached refs of the journals that did not change.
  index.buildJrlUsageIndex_([jf, lf]);
  index.invalidateSymbolIndex_();
  index.invalidateJrlUsageIndex(jf);
  reads = 0;
  index.jrlFileUsages_ = function() { reads++; return origRead.apply(this, arguments); };
  index.buildJrlUsageIndex_([jf, lf]);
  index.jrlFileUsages_ = origRead;
  test(reads === 0, 'a journal save keeps the cached refs of unchanged journals (reads: ' + reads + ')');

  // The save of a class file that registers no new class (reindexFile calls
  // invalidate for each class in the file) keeps them too.
  index.invalidate('foam.u2.DetailView');
  reads = 0;
  index.jrlFileUsages_ = function() { reads++; return origRead.apply(this, arguments); };
  index.buildJrlUsageIndex_([jf, lf]);
  index.jrlFileUsages_ = origRead;
  test(reads === 0, 'saving an existing class keeps the cached journal refs (reads: ' + reads + ')');
  index.diskCaches_ = {};
  delete process.env.FOAM_LSP_CACHE_DIR;
} catch (err) {
  test(false, 'jrl usage cache section threw: ' + err.message);
}

// A cold start parses the files in forked workers; their rows must equal the in-process rows.
section('bin/harvest.js — parallel cold-start parse');

try {
  var fsH = require('fs'), osH = require('os'), pathH = require('path');
  // The whole result file: { results, skipped, failed }.
  var runHarvestFull = function(mode, files, extra) {
    var dir = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-harvest-test-'));
    var out = pathH.join(dir, 'out.json');
    fsH.writeFileSync(pathH.join(dir, 'params.json'), JSON.stringify(Object.assign({
      mode: mode, roots: globalThis.__foamLSPRoots__, files: files, out: out, workers: 2, bootDeadlineMs: h.WAIT_MS
    }, extra)));
    require('child_process').spawnSync(process.execPath,
      [ pathH.join(__dirname, '..', 'bin', 'harvest.js'), pathH.join(dir, 'params.json') ], { stdio: 'ignore', timeout: h.WAIT_MS });
    var got = JSON.parse(fsH.readFileSync(out, 'utf8'));
    fsH.rmSync(dir, { recursive: true, force: true });
    return got;
  };
  var runHarvest = function(mode, files, extra) { return runHarvestFull(mode, files, extra).results; };
  var sample = [ 'foam.u2.DetailView', 'foam.u2.View', 'foam.dao.EasyDAO', 'foam.lang.Property' ]
    .map(function(id) { return index.getFilePath(id); });
  var KINDS_H = index.USAGE_GRAMMAR_KINDS;

  process.env.FOAM_LSP_CACHE_DIR = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-cache-'));
  index.diskCaches_ = {};
  var usage = runHarvest('usage', sample, {
    kinds: KINDS_H, classIds: index.getAllClassIds(), propTypes: index.getPropertyTypes(),
    slotNames: index.getClassTypedPropertyNames()
  });
  test(Object.keys(usage).length === sample.length, 'workers return a row for every sample file');
  test(sample.every(function(f) {
    return JSON.stringify(usage[f].value) === JSON.stringify(index.usageNames_(f, KINDS_H));
  }), 'worker usage names equal the in-process names');
  test(sample.every(function(f) { var st = fsH.statSync(f); return usage[f].mtimeMs === st.mtimeMs && usage[f].size === st.size; }),
    'worker rows carry the file mtime and size the cache is keyed on');

  var models = runHarvest('models', sample, {});
  test(sample.every(function(f) {
    return models[f] && JSON.stringify(models[f].value) === JSON.stringify(index.fileModelSummary_(f, fsH));
  }), 'workers return a model row for every sample file, equal to the in-process row');
  test(sample.every(function(f) { return models[f] && models[f].sha === require('../lib/manifest').blobSha(fsH.readFileSync(f)); }),
    'a model row carries the blob sha of its file, which the shared cache is keyed on');
  // The LSP itself refuses to start a job once its checkout differs from what it booted on.
  var cpS = require('child_process'), spawnS = cpS.spawn, spawnsS = 0, noWorkersS = process.env.FOAM_LSP_NO_WORKERS, errS = console.error;
  var staleFiles = [];
  for ( var sf = 0 ; sf < 200 ; sf++ ) staleFiles.push('/nonexistent/s' + sf + '.js');
  delete process.env.FOAM_LSP_NO_WORKERS;
  cpS.spawn = function() { spawnsS++; return spawnS.apply(this, arguments); };
  index.sourceKey_ = function() { return 'not-this-checkout'; };
  var staleTraces = [];
  console.error = function(m) { staleTraces.push(String(m)); };
  try {
    var staleJob = index.startJob_('usage', staleFiles, {});
    // A job whose checkout changed while it ran: its rows are dropped.
    var staleDir = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-stale-'));
    fsH.writeFileSync(pathH.join(staleDir, 'out.json'), JSON.stringify({ results: { a: 1 }, skipped: 0, failed: [] }));
    var staleGot = index.waitJob_({ mode: 'usage', dir: staleDir, out: pathH.join(staleDir, 'out.json'), startedAt: Date.now(),
      child: { exitCode: 0, signalCode: null, kill: function() {} } });
  } finally {
    cpS.spawn = spawnS;
    delete index.sourceKey_;
    console.error = errS;
    if ( noWorkersS !== undefined ) process.env.FOAM_LSP_NO_WORKERS = noWorkersS;
    if ( staleJob ) fsH.rmSync(staleJob.dir, { recursive: true, force: true });
  }
  test(staleJob === null && spawnsS === 0 && staleTraces.some(function(t) { return /harvest usage: the LSP or foam3 parse sources changed since the LSP started; the LSP parses the files itself$/.test(t); }),
    'startJob_ spawns nothing once the checkout differs from the boot key, and says so (spawns: ' + spawnsS + ')');
  test(staleGot === null && ! fsH.existsSync(staleDir) && staleTraces.some(function(t) { return /its rows are dropped/.test(t); }),
    'rows that come back after the checkout changed are dropped, and the drop is logged');

  // The cache key moves when either harvest worker file changes: their rows are cached too.
  var keyRoot = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-key-'));
  fsH.cpSync(pathH.join(__dirname, '..', 'src'), pathH.join(keyRoot, 'src'), { recursive: true });
  fsH.cpSync(pathH.join(__dirname, '..', 'lib'), pathH.join(keyRoot, 'lib'), { recursive: true });
  fsH.mkdirSync(pathH.join(keyRoot, 'bin'));
  fsH.copyFileSync(pathH.join(__dirname, '..', 'bin', 'harvest.js'), pathH.join(keyRoot, 'bin', 'harvest.js'));
  fsH.copyFileSync(pathH.join(__dirname, '..', 'HarvestMaker.js'), pathH.join(keyRoot, 'HarvestMaker.js'));
  var keyOf = function() { return require('../src/sourceHash')(globalThis.__foamLSPRoots__.foam3, keyRoot); };
  var key0 = keyOf();
  fsH.appendFileSync(pathH.join(keyRoot, 'bin', 'harvest.js'), '\n');
  var key1 = keyOf();
  fsH.appendFileSync(pathH.join(keyRoot, 'HarvestMaker.js'), '\n');
  var key2 = keyOf();
  fsH.appendFileSync(pathH.join(keyRoot, 'lib', 'read', 'declarations.js'), '\n');
  var key3 = keyOf();
  fsH.rmSync(keyRoot, { recursive: true, force: true });
  test(key0 === require('../src/sourceHash')(globalThis.__foamLSPRoots__.foam3) && key1 !== key0 && key2 !== key1,
    'the source key covers bin/harvest.js and HarvestMaker.js');
  test(key3 !== key2, 'and lib/read, which writes cached rows');

  var grid = index.getFilePath('foam.demos.grid.Controller');
  if ( grid ) test(! ( grid in runHarvest('models', [ grid ], {}) ),
    'a file whose eval needs classes the worker lacks is left for the LSP (Grid.js)');

  // A file whose eval never returns stalls its worker; the coordinator must still finish.
  var stallDir  = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-stall-'));
  var stallFile = pathH.join(stallDir, 'Stall.js');
  fsH.writeFileSync(stallFile, "foam.CLASS({ package: 'test.stall', name: 'Stall' });\nwhile ( true ) {}\n");
  // The short limit is for the batch only: a loaded machine can take long to boot the worker.
  var t0H     = Date.now();
  var stalled = runHarvestFull('models', [ stallFile ], { workers: 1, deadlineMs: 1000 });
  test(Date.now() - t0H < h.WAIT_MS, 'a stalled worker does not hold the coordinator past its deadline');
  test(! ( stallFile in stalled.results ), 'the stalled file is left for the LSP');
  test(stalled.failed.length === 1 && /over 1000 ms and was killed with 1 files/.test(stalled.failed[0]),
    'the result says the worker was killed holding the stalled file: ' + JSON.stringify(stalled.failed));

  // The LSP's blocking wait sees only the result file, so a coordinator stopped mid-run must still write one.
  var earlyDir = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-early-'));
  var earlyOut = pathH.join(earlyDir, 'out.json');
  fsH.writeFileSync(pathH.join(earlyDir, 'params.json'), JSON.stringify({
    mode: 'models', roots: globalThis.__foamLSPRoots__, files: [ stallFile ], out: earlyOut, workers: 1, deadlineMs: 60000, bootDeadlineMs: h.WAIT_MS }));
  // Runs harvest.js, waits for its worker to boot, then stops it with `stop`.
  var untilWorkerUp = function(dir, stop) {
    return 'var fs = require("fs"), cp = require("child_process");' +
      'var c = cp.spawn(process.execPath, process.argv.slice(1), { stdio: [ "ignore", "ignore", "ignore", "ipc" ],' +
      ' env: Object.assign({}, process.env, { FOAM_LSP_TIMING: "1" }) });' +
      'var log = ' + JSON.stringify(pathH.join(dir, 'out.json.log')) + ';' +
      'setInterval(function() { if ( fs.existsSync(log) && /worker ready/.test(fs.readFileSync(log, "utf8")) ) { ' + stop + ' } }, 50);';
  };
  require('child_process').spawnSync(process.execPath, [ '-e',
    untilWorkerUp(earlyDir, 'c.kill("SIGTERM"); c.on("exit", function() { process.exit(0); });'),
    pathH.join(__dirname, '..', 'bin', 'harvest.js'), pathH.join(earlyDir, 'params.json') ],
    { stdio: 'ignore', timeout: h.WAIT_MS });
  var early = fsH.existsSync(earlyOut) && JSON.parse(fsH.readFileSync(earlyOut, 'utf8'));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  var orphans = ( require('child_process').spawnSync('pgrep', [ '-f', earlyDir ], { encoding: 'utf8' }).stdout || '' ).trim();
  fsH.rmSync(earlyDir, { recursive: true, force: true });
  fsH.rmSync(stallDir, { recursive: true, force: true });
  test(early && /ended before every worker finished/.test(early.failed.join()),
    'a coordinator stopped mid-run still writes its result: ' + JSON.stringify(early));
  test(orphans === '', 'no worker outlives a coordinator stopped mid-run: ' + orphans);

  // The LSP that started a job exits mid-run: the job stops and removes its folder (startJob_'s ipc channel).
  var goneDir = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-gone-'));
  var goneStall = pathH.join(goneDir, 'Stall.js');
  fsH.writeFileSync(goneStall, "foam.CLASS({ package: 'test.stall', name: 'Stall' });\nwhile ( true ) {}\n");
  fsH.writeFileSync(pathH.join(goneDir, 'params.json'), JSON.stringify({
    mode: 'models', roots: globalThis.__foamLSPRoots__, files: [ goneStall ], out: pathH.join(goneDir, 'out.json'), workers: 1, deadlineMs: 60000, bootDeadlineMs: h.WAIT_MS }));
  require('child_process').spawnSync(process.execPath, [ '-e',
    untilWorkerUp(goneDir, 'process.exit(0);'),
    pathH.join(__dirname, '..', 'bin', 'harvest.js'), pathH.join(goneDir, 'params.json') ], { stdio: 'ignore', timeout: h.WAIT_MS });
  var goneLeft = '';
  for ( var g = 0 ; g < 50 ; g++ ) {
    goneLeft = ( require('child_process').spawnSync('pgrep', [ '-f', goneDir ], { encoding: 'utf8' }).stdout || '' ).trim();
    if ( ! goneLeft && ! fsH.existsSync(goneDir) ) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  }
  var goneKept = fsH.existsSync(goneDir);
  if ( goneLeft ) require('child_process').spawnSync('pkill', [ '-9', '-f', goneDir ]);
  fsH.rmSync(goneDir, { recursive: true, force: true });
  // A job past its time is killed and writes what it has done (nothing here): waitJob_ still cleans up.
  var lateDir = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-late-'));
  var lateStall = pathH.join(lateDir, 'Stall.js'), lateFiles = [];
  fsH.writeFileSync(lateStall, "foam.CLASS({ package: 'test.stall', name: 'Stall' });\nwhile ( true ) {}\n");
  for ( var lf = 0 ; lf < 200 ; lf++ ) lateFiles.push(lateStall);
  var noWorkersL = process.env.FOAM_LSP_NO_WORKERS, errLate = console.error;
  delete process.env.FOAM_LSP_NO_WORKERS;
  index.jobEnded_ = function(job) { return Date.now() - job.startedAt >= 800; };
  console.error = function() {};
  try {
    var lateJob = index.startJob_('models', lateFiles, { workers: 1 });
    var lateGot = lateJob ? index.waitJob_(lateJob) : 'no job';
  } catch ( e ) {
    var lateThrew = e.message;
  } finally {
    delete index.jobEnded_;
    console.error = errLate;
    if ( noWorkersL !== undefined ) process.env.FOAM_LSP_NO_WORKERS = noWorkersL;
  }
  var lateLeft     = !! lateJob && fsH.existsSync(lateJob.dir);
  var lateListener = !! lateJob && process.listeners('exit').indexOf(lateJob.drop) !== -1;
  if ( lateJob ) {
    require('child_process').spawnSync('pkill', [ '-9', '-f', lateJob.dir ]);
    fsH.rmSync(lateJob.dir, { recursive: true, force: true });
    process.removeListener('exit', lateJob.drop);
  }
  fsH.rmSync(lateDir, { recursive: true, force: true });
  test(! lateThrew && ( lateGot === null || ( lateGot && Object.keys(lateGot).length === 0 ) ) && ! lateLeft && ! lateListener && !! lateJob && lateJob.killed === true,
    'a killed late job answers no rows and is cleaned up (threw: ' + lateThrew + ', got: ' + JSON.stringify(lateGot) + ', folder left: ' + lateLeft + ', exit listener left: ' + lateListener + ')');

  // A killed usage job keeps the rows it finished, and is not started again.
  var killedFile = '/nonexistent/killed.js', harvestH2 = index.harvest_;
  index.waitJob_ = function(job) { job.killed = true; var r = {}; r[killedFile] = { mtimeMs: 1, size: 1, value: {} }; return r; };
  index.harvest_ = { mode: 'usage' };
  try {
    index.waitHarvest_();
    var killedDisk = index.diskCache_('usage-names', 'usageCacheKey_');
    var killedKept = !! killedDisk && !! killedDisk.files[killedFile];
    var killedFailed = index.harvestFailed_ === true;
  } finally {
    delete index.waitJob_;
    index.harvest_ = harvestH2;
    index.harvestFailed_ = false;
    if ( killedDisk ) delete killedDisk.files[killedFile];
  }
  test(killedKept && killedFailed, 'a killed usage job keeps its rows and is not started again (kept: ' + killedKept + ', failed: ' + killedFailed + ')');

  // A cleanup that fails is logged, and leaves the exit listener to drop the folder later.
  var cleanDir = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-clean-'));
  var cleanJob = { mode: 'models', dir: cleanDir, out: pathH.join(cleanDir, 'out.json'), startedAt: Date.now(),
    drop: function() {}, child: { exitCode: 1, signalCode: null, kill: function() {} } };
  process.once('exit', cleanJob.drop);
  var rmH = fsH.rmSync, cleanTraces = [], errC = console.error, cleanThrew = null;
  fsH.rmSync = function() { fsH.rmSync = rmH; throw new Error('ENOTEMPTY: directory not empty'); };
  console.error = function(m) { cleanTraces.push(String(m)); };
  try {
    var t2H = Date.now();
    var cleanGot = index.waitJob_(cleanJob);
    var cleanMs  = Date.now() - t2H;
  } catch ( e ) {
    cleanThrew = e.message;
  } finally {
    fsH.rmSync = rmH;
    console.error = errC;
  }
  var cleanKept = process.listeners('exit').indexOf(cleanJob.drop) !== -1;
  process.removeListener('exit', cleanJob.drop);
  fsH.rmSync(cleanDir, { recursive: true, force: true });
  test(! cleanThrew && cleanGot === null && cleanKept && cleanTraces.some(function(t) { return /harvest cleanup/.test(t); }),
    'a failed cleanup is logged and keeps the exit listener (threw: ' + cleanThrew + ', kept: ' + cleanKept + ')');
  test(cleanMs < 500, 'a job that already exited is not waited for after the deadline (' + cleanMs + ' ms)');

  test(goneLeft === '' && ! goneKept, 'a job whose LSP exited stops its workers and removes its folder (left: ' + goneLeft + ', folder kept: ' + goneKept + ')');

  // startJob_ is what opens that channel, and drops the job folder if the LSP exits before reading it.
  // A spawn that fails (EMFILE) has no pid and no channel: startJob_ must still listen for its error and return null.
  var cpH = require('child_process'), spawnH = cpH.spawn, spawnOpts = null, failEvents = [];
  var noWorkersH = process.env.FOAM_LSP_NO_WORKERS, errL = console.error, mkdtempH = fsH.mkdtempSync, madeDir = null;
  delete process.env.FOAM_LSP_NO_WORKERS;
  try {
    var fakeFiles = [];
    for ( var ff = 0 ; ff < 200 ; ff++ ) fakeFiles.push('/nonexistent/f' + ff + '.js');
    cpH.spawn = function(cmd, args, opts) {
      spawnOpts = opts;
      return { pid: 1, exitCode: 0, signalCode: null, on: function() {}, kill: function() {} };
    };
    var ipcJob = index.startJob_('usage', fakeFiles, {});
    var dropOnExit = !! ipcJob && process.listeners('exit').indexOf(ipcJob.drop) !== -1;
    if ( ipcJob ) ipcJob.drop();
    var dropRemoved = !! ipcJob && ! fsH.existsSync(ipcJob.dir);
    console.error = function() {};
    if ( ipcJob ) index.waitJob_(ipcJob);
    var dropAfterWait = !! ipcJob && process.listeners('exit').indexOf(ipcJob.drop) !== -1;
    cpH.spawn = function() { return { pid: undefined, channel: undefined, on: function(ev) { failEvents.push(ev); } }; };
    fsH.mkdtempSync = function(p) { return madeDir = mkdtempH.apply(fsH, arguments); };
    var failedJob = index.startJob_('usage', fakeFiles, {});
  } catch ( e ) {
    var failedThrew = e.message;
  } finally {
    cpH.spawn = spawnH;
    fsH.mkdtempSync = mkdtempH;
    console.error = errL;
    if ( noWorkersH !== undefined ) process.env.FOAM_LSP_NO_WORKERS = noWorkersH;
    if ( ipcJob ) { fsH.rmSync(ipcJob.dir, { recursive: true, force: true }); process.removeListener('exit', ipcJob.drop); }
  }
  test(ipcJob && spawnOpts && spawnOpts.stdio[3] === 'ipc',
    'startJob_ gives the job an ipc channel (stdio: ' + JSON.stringify(spawnOpts && spawnOpts.stdio) + ')');
  test(dropOnExit && dropRemoved && ! dropAfterWait, 'a job folder is dropped on LSP exit until waitJob_ has read it (on exit: ' + dropOnExit + ', drop removes it: ' + dropRemoved + ', after the wait: ' + dropAfterWait + ')');
  test(! failedThrew && failedJob === null && failEvents.indexOf('error') !== -1 && !! madeDir && ! fsH.existsSync(madeDir),
    'a spawn with no pid is listened to, cleaned up and answered null (threw: ' + failedThrew + ', events: ' + failEvents + ', folder: ' + madeDir + ')');

  // waitJob_ leaves a trace whenever a harvest fell short.
  var jobDir  = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-job-'));
  var fakeJob = function(exitCode) {
    return { mode: 'models', dir: jobDir, out: pathH.join(jobDir, 'out.json'), startedAt: Date.now(),
      child: { exitCode: exitCode, signalCode: null, kill: function() {} } };
  };
  var traces = [], errH = console.error;
  console.error = function(m) { traces.push(String(m)); };
  try {
    fsH.writeFileSync(pathH.join(jobDir, 'out.json'), JSON.stringify({
      results: { a: 1 }, skipped: 2, failed: [ 'a worker exited with 1 holding 40 files: boom' ] }));
    var shortGot = index.waitJob_(fakeJob(0));
    // The prewarm poll runs the event loop, so it sees the exit code of a coordinator that wrote nothing.
    fsH.mkdirSync(jobDir);
    var harvestH = index.harvest_;
    index.harvest_ = fakeJob(1);
    var pollDone = index.harvestDone_();
    var t1H   = Date.now();
    var noOut = index.waitJob_(index.harvest_);
    var noOutMs = Date.now() - t1H;

    // A harvest that returned nothing is not started again: its wait would block the LSP a second time.
    fsH.mkdirSync(jobDir);
    var jobs = 0;
    index.startJob_ = function() { jobs++; return null; };
    index.harvest_ = fakeJob(1);
    index.waitHarvest_();
    var retried = index.startHarvest_();
  } finally {
    index.harvest_ = harvestH;
    delete index.startJob_;
    index.harvestFailed_ = false;
    console.error = errH;
  }
  test(retried === false && jobs === 0, 'a harvest that returned nothing is not started again (jobs: ' + jobs + ')');
  test(shortGot && shortGot.a === 1, 'waitJob_ returns the results part of the file');
  test(traces.some(function(t) { return /harvest models: 2 files skipped; a worker exited with 1 holding 40 files: boom/.test(t); }),
    'skipped files and a dead worker are logged as harvest models: ' + JSON.stringify(traces));
  test(pollDone && noOut === null && noOutMs < 5000,
    'the prewarm poll stops at a coordinator that exited without a result (' + noOutMs + ' ms)');
  test(traces.some(function(t) { return /harvest models: no result after/.test(t); }), 'a missing result is logged');
  fsH.rmSync(jobDir, { recursive: true, force: true });

  index.diskCaches_ = {};
  delete process.env.FOAM_LSP_CACHE_DIR;
} catch (err) {
  test(false, 'harvest section threw: ' + err.message);
}

// The CSpec rows of a services.jrl are read again when the file changes.
section('FoamIndex.cspecRows_ — on-disk cache');

var origSvc = index.getServiceJournalFiles;
try {
  var fsS = require('fs'), pathS = require('path'), osS = require('os');
  process.env.FOAM_LSP_CACHE_DIR = fsS.mkdtempSync(pathS.join(osS.tmpdir(), 'foam-lsp-cache-'));
  var sf = pathS.join(fsS.mkdtempSync(pathS.join(osS.tmpdir(), 'foam-lsp-svc-')), 'services.jrl');
  fsS.writeFileSync(sf, 'p({"class":"foam.core.boot.CSpec","name":"lsptestSvcOne"})\n');
  index.getServiceJournalFiles = function() { return [ sf ]; };
  index.diskCaches_ = {};
  index.stringUsageIndex_ = null;
  test(index.getStringUsages('lsptestSvcOne').length === 1, 'a CSpec name in a services.jrl is a string usage');
  index.saveDiskCaches_();

  // A restart, then the save of an edited services.jrl (what reindexFile calls).
  index.diskCaches_ = {};
  fsS.writeFileSync(sf, 'p({"class":"foam.core.boot.CSpec","name":"lsptestSvcOne"})\np({"class":"foam.core.boot.CSpec","name":"lsptestSvcTwo"})\n');
  index.invalidateJrlUsageIndex(sf);
  test(index.getStringUsages('lsptestSvcTwo').length === 1, 'a CSpec added to a services.jrl shows in getStringUsages after the save');
  test(index.getStringUsages('lsptestSvcOne').length === 1, 'the CSpec already there still shows');
  index.getServiceJournalFiles = origSvc;
  index.stringUsageIndex_ = null;
  index.diskCaches_ = {};
  delete process.env.FOAM_LSP_CACHE_DIR;
} catch (err) {
  index.getServiceJournalFiles = origSvc;
  test(false, 'cspecRows_ cache section threw: ' + err.message);
}

// A warm cache prewarms at once; a cold one starts the worker harvest instead of a ~20 s blocking build.
section('FoamIndex.prewarmUsageIndexes — cold and warm cache');

var origImmediate = global.setImmediate;
try {
  var fsP = require('fs'), pathP = require('path'), osP = require('os');
  process.env.FOAM_LSP_CACHE_DIR = fsP.mkdtempSync(pathP.join(osP.tmpdir(), 'foam-lsp-cache-'));
  var scheduled = 0;
  global.setImmediate = function() { scheduled++; };
  var harvests = 0, harvestStarts = true;
  index.startHarvest_ = function() { harvests++; return harvestStarts; };
  index.diskCaches_ = {};
  index.prewarmUsageIndexes();
  test(scheduled === 0 && harvests === 1, 'a cold cache starts the harvest, not a build (scheduled: ' + scheduled + ', harvests: ' + harvests + ')');
  harvestStarts = false;
  index.prewarmUsageIndexes();
  test(scheduled === 0, 'a cold cache with no harvest (workers off) schedules no build (scheduled: ' + scheduled + ')');

  index.usageNames_(index.getFilePath('foam.u2.DetailView'), [ 'memberRef' ]);
  index.saveDiskCaches_();
  index.diskCaches_ = {};
  index.prewarmUsageIndexes();
  test(scheduled === 1 && harvests === 2, 'a warm cache schedules the prewarm and no harvest (scheduled: ' + scheduled + ', harvests: ' + harvests + ')');

  // A daemon booted on a cold cache: the harvest fills it, and a later client's prewarm builds.
  process.env.FOAM_LSP_CACHE_DIR = fsP.mkdtempSync(pathP.join(osP.tmpdir(), 'foam-lsp-cache-'));
  index.diskCaches_ = {};
  index.harvest_  = { killed: false };
  index.waitJob_  = function() { return { '/harvested.js': { mtimeMs: 1, size: 1, value: {} } }; };
  index.waitHarvest_();
  delete index.waitJob_;
  index.prewarmUsageIndexes();
  test(scheduled === 2 && harvests === 2, 'a cache the harvest filled schedules the next prewarm, with no second harvest (scheduled: ' + scheduled + ', harvests: ' + harvests + ')');
  fsP.rmSync(process.env.FOAM_LSP_CACHE_DIR, { recursive: true, force: true });
  global.setImmediate = origImmediate;
  delete index.startHarvest_;
  index.diskCaches_ = {};
  delete process.env.FOAM_LSP_CACHE_DIR;
} catch (err) {
  global.setImmediate = origImmediate;
  delete index.startHarvest_;
  delete index.waitJob_;
  index.harvest_ = null;
  index.diskCaches_ = {};
  delete process.env.FOAM_LSP_CACHE_DIR;
  test(false, 'prewarm section threw: ' + err.message);
}

// A hand-written .java class has no FOAM model, so the registry never lists
// it as an implementor; find-references must still reach its `implements`.
section('Java supertypes + javaOnly implementors');

try {
  var jp = foam.parse.lsp.JavaParser.create();
  var parsedJ = jp.parseFile([
    'package a.b;',
    'public class Impl<T> extends Base<T> implements Svc, foam.lang.ContextAware {',
    '  public void run() { /* implements Nope */ }',
    '}'
  ].join('\n'));
  var jc = parsedJ.classes[0];
  test(jc && jc.name === 'Impl', 'class name still parsed with generics and clauses');
  test(jc && jc['extends'].map(function(t) { return t.name; }).join() === 'Base', 'extends names the base without its generics');
  test(jc && jc['implements'].map(function(t) { return t.name; }).join() === 'Svc,foam.lang.ContextAware',
    'implements lists every interface, qualified or not');
  test(jc && jc['implements'][0].line === 1 && jc['implements'][0].col === 48, 'implements position is the name\'s own (got ' + (jc && jc['implements'][0].col) + ')');

  // The scan that the index reads (lib/javaTypes.js): `of clause name@line:col`.
  var scanned = require('../lib/javaTypes')([
    'package a.b;',
    'import c.d.Base;',
    'import e.f.*;',
    'public class Impl<T extends Comparable<T>> extends Base<Map<T, T>>',
    '  implements Svc<T, List<T>>, foam.lang.ContextAware {',
    '  public void run() { /* class No implements Nope { */ }',
    '  static class Mid {',
    '    record Deep(int at) implements Svc {}',
    '  }',
    '  interface After extends One, Base {}',
    '}',
    'class Beside extends Impl {}'
  ].join('\n'));
  var spans = scanned.supers.map(function(s) { return s.of + ' ' + s.clause + ' ' + s.name + '@' + s.line + ':' + s.col; });
  test(spans.slice(0, 3).join() === 'a.b.Impl extends c.d.Base@4:52,a.b.Impl implements Svc@5:14,a.b.Impl implements foam.lang.ContextAware@5:31',
    'the scan has each supertype at its own place: in full from an import, generics skipped (got ' + spans.slice(0, 3) + ')');
  test(scanned.supers[0].written === 'Base', 'and the name as the file writes it (got ' + scanned.supers[0].written + ')');
  test(spans.slice(3).join() === 'a.b.Impl.Mid.Deep implements Svc@8:36,a.b.Impl.After extends One@10:27,a.b.Impl.After extends c.d.Base@10:32,a.b.Beside extends Impl@12:22',
    'a member class carries the names of all classes around it, a second top-level class none (got ' + spans.slice(3) + ')');
  test(scanned.types.map(function(t) { return t.id; }).join() === 'a.b.Impl,a.b.Beside' && scanned.package === 'a.b' && scanned.wild.join() === 'e.f',
    'types has the top-level ones only');

  var tmp = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'foam-lsp-java-'));
  require('fs').writeFileSync(require('path').join(tmp, 'ServerFoo.java'), [
    'package foam.lang;',
    'public class ServerFoo implements ContextAware {',
    '}'
  ].join('\n'));
  var fakePom = { location: tmp, javaFiles: [ { name: 'ServerFoo' } ] };
  foam.poms.push(fakePom);
  index.javaOnlyRefIndex_ = null;
  var jrefs = index.getJavaOnlySupertypeRefs('foam.lang.ContextAware');
  foam.poms.pop();
  index.javaOnlyRefIndex_ = null;
  require('fs').rmSync(tmp, { recursive: true, force: true });
  var mine = jrefs.filter(function(r) { return r.sourceClassId === 'foam.lang.ServerFoo'; });
  test(mine.length === 1 && mine[0].line === 1 && mine[0].character === 34,
    'a javaFiles class implementing a same-package interface is found (got ' + JSON.stringify(mine) + ')');
} catch (err) {
  test(false, 'javaOnly implementors section threw: ' + err.message);
}

// What the scan reads is kept per file by mtime and size, in one cache for
// getJavaOnlySupertypeRefs and getJavaOnlyClasses: an edit shows with no reindex,
// whichever of the two is asked first, and a class save (invalidateSymbolIndex_)
// reads nothing again.
section('javaOnly implementors: per-file cache');

(function() {
  var fs_ = require('fs'), path_ = require('path');
  var tmp  = fs_.mkdtempSync(path_.join(require('os').tmpdir(), 'foam-lsp-java-'));
  var pom  = { location: tmp, javaFiles: [ { name: 'ServerBar' }, { name: 'Outer' }, { name: 'Gone' } ] };
  var bar  = path_.join(tmp, 'ServerBar.java');
  var CA   = 'foam.lang.ContextAware';
  var readFileSync = fs_.readFileSync, consoleError = console.error;
  var reads = [];
  function mineOf(src) {
    return index.getJavaOnlySupertypeRefs(CA).filter(function(r) { return r.sourceClassId === src; });
  }
  try {
    fs_.writeFileSync(bar, 'package foam.lang;\npublic class ServerBar implements ContextAware {\n}\n');
    fs_.writeFileSync(path_.join(tmp, 'Outer.java'), [
      'package foam.lang;',
      'public class Outer {',
      '  public static class Inner implements ContextAware {',
      '  }',
      '}',
      'class Beside implements ContextAware {}'
    ].join('\n'));
    foam.poms.push(pom);
    fs_.readFileSync = function(file) {
      if ( String(file).slice(-5) === '.java' ) reads.push(path_.basename(file));
      return readFileSync.apply(this, arguments);
    };

    var logged = [];
    console.error = function(m) { logged.push(String(m)); };
    var first = mineOf('foam.lang.ServerBar');
    index.getJavaOnlySupertypeRefs(CA);
    index.getJavaOnlyClasses();
    console.error = consoleError;
    test(reads.sort().join() === 'Outer.java,ServerBar.java',
      'each new file is read once for the supertypes and the classes (got ' + reads + ')');
    test(first.length === 1 && first[0].line === 1, 'the class is found before the edit (got ' + JSON.stringify(first) + ')');
    var gone = logged.filter(function(m) { return m.indexOf('Gone.java') !== -1; });
    test(gone.length === 1 && gone[0].indexOf('javaFiles entry') !== -1,
      'an unreadable javaFiles entry is logged once over two calls (got ' + JSON.stringify(gone) + ')');

    var inner = mineOf('foam.lang.Outer.Inner');
    test(inner.length === 1 && inner[0].line === 2, 'a member class is listed under Outer.Inner (got ' + JSON.stringify(inner) + ')');
    var beside = mineOf('foam.lang.Beside');
    test(beside.length === 1 && beside[0].line === 5, 'a second top-level class of the file is listed under its own id (got ' + JSON.stringify(beside) + ')');

    fs_.writeFileSync(bar, 'package foam.lang;\n\n\n\npublic class ServerBar implements ContextAware {\n}\n');
    var moved = mineOf('foam.lang.ServerBar');
    test(moved.length === 1 && moved[0].line === 4, 'a moved clause shows its new line with no reindex (got ' + JSON.stringify(moved) + ')');

    fs_.writeFileSync(bar, 'package foam.lang;\npublic class ServerBar {\n}\n');
    index.getJavaOnlyClasses();
    test(mineOf('foam.lang.ServerBar').length === 0, 'a removed implements drops the reference with no reindex, also when getJavaOnlyClasses read the edit first');

    reads = [];
    index.invalidateSymbolIndex_();
    var afterSave = mineOf('foam.lang.Outer.Inner');
    test(reads.length === 0 && afterSave.length === 1,
      'a class save reruns name resolution only: ' + reads.length + ' files read again, ' + afterSave.length + ' ref kept');
  } catch (err) {
    test(false, 'javaOnly per-file cache section threw: ' + err.message);
  } finally {
    fs_.readFileSync = readFileSync;
    console.error = consoleError;
    var at = foam.poms.indexOf(pom);
    if ( at !== -1 ) foam.poms.splice(at, 1);
    index.javaOnlyRefIndex_ = null;
    fs_.rmSync(tmp, { recursive: true, force: true });
  }
})();

// A class only a hand-written .java file declares is found by name: by id, by
// short name and in a symbol search, with no reindex after an edit.
section('java-only classes by name');

(function() {
  var fs_ = require('fs'), path_ = require('path');
  var tmp  = fs_.mkdtempSync(path_.join(require('os').tmpdir(), 'foam-lsp-java-'));
  var pom  = { location: tmp, javaFiles: [ { name: 'OnlyJavaProbe' }, { name: 'DetailView' } ] };
  var file = path_.join(tmp, 'OnlyJavaProbe.java');
  try {
    test(index.resolveSymbol('OnlyJavaProbe') === null, 'a name nothing declares resolves to null');
    fs_.writeFileSync(file, 'package lsp.probe;\n\npublic class OnlyJavaProbe {\n  public void run() {}\n}\nrecord ProbeRow(int a) {}\n');
    fs_.writeFileSync(path_.join(tmp, 'DetailView.java'), 'package foam.u2;\npublic class DetailView {}\n');
    foam.poms.push(pom);

    var byId = index.resolveSymbol('lsp.probe.OnlyJavaProbe');
    test(byId && byId.uri === 'file://' + file && byId.line === 2 && byId.kind === 5 && byId.javaOnly.length === 1, 'by id: its file and line (got ' + JSON.stringify(byId) + ')');
    test(JSON.stringify(index.resolveSymbol('OnlyJavaProbe')) === JSON.stringify(byId), 'by short name');
    test(( index.resolveSymbol('ProbeRow') || {} ).line === 5, 'a second type of the file, a record');
    test(index.resolveSymbol('OnlyJavaProbe.run') === null, 'its method does not resolve');

    fs_.writeFileSync(path_.join(tmp, 'Twin.java'), 'package lsp.other;\nclass OnlyJavaProbe {}\n');
    pom.javaFiles.push({ name: 'Twin' });
    var both = index.resolveSymbol('OnlyJavaProbe');
    test(both.classId === byId.classId && both.javaOnly.map(function(c) { return c.classId; }).join() === 'lsp.probe.OnlyJavaProbe,lsp.other.OnlyJavaProbe',
      'a short name two java classes share: the first, and a list of both (got ' + JSON.stringify(both) + ')');
    test(index.resolveSymbol('lsp.other.OnlyJavaProbe').javaOnly.length === 1, 'an id is one class');
    pom.javaFiles.pop();

    var view = index.resolveSymbol('DetailView');
    test(view && view.uri.slice(-3) === '.js' && ! view.javaOnly, 'a class with a model keeps the model\'s file (got ' + JSON.stringify(view) + ')');

    var hits = foam.parse.lsp.handlers.WorkspaceSymbolHandler.create({ index: index }).handle('OnlyJavaPro');
    test(hits.length === 1 && hits[0].location.uri === 'file://' + file && hits[0].location.range.start.line === 2 && hits[0].containerName === 'lsp.probe.OnlyJavaProbe',
      'a symbol search by part of the name finds it (got ' + JSON.stringify(hits) + ')');

    fs_.writeFileSync(file, 'package lsp.probe;\n\n\n\npublic class OnlyJavaProbe {}\n');
    test(( index.resolveSymbol('OnlyJavaProbe') || {} ).line === 4 && index.resolveSymbol('ProbeRow') === null, 'an edit shows with no reindex: the new line, and a removed type is gone');
  } catch (err) {
    test(false, 'java-only classes section threw: ' + err.message);
  } finally {
    var at = foam.poms.indexOf(pom);
    if ( at !== -1 ) foam.poms.splice(at, 1);
    fs_.rmSync(tmp, { recursive: true, force: true });
  }
  test(index.resolveSymbol('OnlyJavaProbe') === null, 'gone with its pom entry');
})();

// === A package name is not a member read ===
section('member references — package names');
(function() {
  var rh = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index, cache: cache, analyzer: analyzer });
  var fs = require('fs');
  var file = require('path').join(require('os').tmpdir(), 'lsp-pkg-' + process.pid + '.js');
  fs.writeFileSync(file, "requires: 'x';\nfoam.core.auth.email.EmailService;\nimport foam.core.auth.email.*;\nuser.email;\nthis.user.email.toString();\n");
  var sink = rh.locationSink_();
  var real = index.getFilePath;
  index.getFilePath = function() { return file; };
  try { rh.scanPropertyRefs_('x', 'email', sink); } finally { index.getFilePath = real; fs.unlinkSync(file); }
  var lines = sink.locations.map(function(l) { return l.range.start.line; }).sort().join();
  test(lines === '3,4', 'member references leave package names out (got lines ' + lines + ')');
})();
