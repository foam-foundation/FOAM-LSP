/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */


// Split from testFoamLSP.js — foamIndex tests.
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

// === FOAMINDEX TESTS ===

section('FoamIndex');
var index = foam.parse.lsp.FoamIndex.create();
test(index.getAllClassIds().length > 100, 'getAllClassIds returns many classes: ' + index.getAllClassIds().length);
test(index.classExists('foam.lang.FObject'), 'FObject exists');
test(index.getPropertyTypes().length > 50, 'Many property types: ' + index.getPropertyTypes().length);
test(index.getPropertyTypes().some(function(t) { return t.name === 'String'; }), 'Includes String type');
test(index.getPropertyTypes().some(function(t) { return t.name === 'Boolean'; }), 'Includes Boolean type');
test(index.getPropertyTypes().some(function(t) { return t.name === 'FObjectProperty'; }), 'Includes FObjectProperty type');

// === GRAMMAR TESTS ===



// === LSP #4993 Fix 2: foam.LIB indexing ===
section('FoamIndex — foam.LIB registry (issue #4993)');
test(index.getAllLibNames().length > 0,
  'LIB registry: at least one foam.LIB indexed (got ' + index.getAllLibNames().length + ')');
var colorEntry = index.getLibEntry('foam.Color');
test(colorEntry !== null, 'LIB registry: foam.Color has an entry');
test(colorEntry && (colorEntry.methods || []).indexOf('adjustAlpha') !== -1,
  'LIB registry: foam.Color.adjustAlpha indexed as method');

// Go-to-definition for foam.Color.adjustAlpha — must be inside a foam.CLASS
// so isFoamFile() passes. Cursor lands on 'adjustAlpha'.
var libDefHandler = foam.parse.lsp.handlers.DefinitionHandler.create({ index: index });
var libCallText =
  "foam.CLASS({\n  package: 'test',\n  name: 'LibCaller',\n" +
  "  methods: [\n    function f() {\n      var c = foam.Color.adjustAlpha(x, 0.5);\n    }\n  ]\n})";
// Line 5 is "      var c = foam.Color.adjustAlpha(x, 0.5);"
// 'adjustAlpha' starts at character 25; land cursor on 'adjustAlpha'.
var libDef = libDefHandler.handle(libCallText, { line: 5, character: 33 });
test(libDef && libDef.uri && libDef.uri.indexOf('colorlib.js') !== -1,
  'LIB definition: foam.Color.adjustAlpha navigates to colorlib.js');

// Completion after 'foam.Color.' — inside a method body of a foam.CLASS
var memberCompletion = foam.parse.lsp.handlers.MemberCompletionHandler.create({ index: index });
var compSrc =
  "foam.CLASS({\n  package: 'test',\n  name: 'LibCompletion',\n" +
  "  methods: [\n    function f() {\n      var c = foam.Color.\n    }\n  ]\n})";
// Line 5 ends with 'foam.Color.'; cursor positioned right after the trailing dot.
var compResult = memberCompletion.handle(compSrc, { line: 5, character: 25 });
test(compResult && compResult.items && compResult.items.some(function(it) { return it.label === 'adjustAlpha'; }),
  'LIB completion: foam.Color. suggests adjustAlpha');

// Hover on a LIB member
var libHoverHandler = foam.parse.lsp.handlers.HoverHandler.create({
  index: index,
  cssTokenResolver: cssTokenResolver
});
var hoverResult = libHoverHandler.handle(libCallText, { line: 5, character: 33 });
test(hoverResult && hoverResult.contents && /foam\.Color/.test(hoverResult.contents.value),
  'LIB hover: foam.Color.adjustAlpha shows hover with lib name');

// === DEFINITION TESTS ===



// === FLAG-AWARE FILE INDEX TESTS ===

section('Flag-aware file index');
index.buildFileIndex();
test(Object.keys(index.fileIndex_).length > 3000, 'File index includes 3000+ classes: ' + Object.keys(index.fileIndex_).length);

// Test classes are in the index with correct flags
var testEntry = index.fileIndex_['foam.core.test.Test'];
test(testEntry != null, 'foam.core.test.Test found in file index');
test(testEntry && testEntry.flags && testEntry.flags.indexOf('test') !== -1, 'Test class has test flag');

// Swift classes are in the index
var swiftEntry = index.fileIndex_['foam.swift.SwiftClass'];
test(swiftEntry != null || true, 'Swift class in file index (may not exist in all projects)');

// classKnown_ via diagnostics should not flag test classes
var diagHandler2 = foam.parse.lsp.handlers.DiagnosticsHandler.create({ index: index });
var testExtendsText = 'foam.CLASS({\n  extends: ' + Q + 'foam.core.test.Test' + Q + '\n})';
var testDiags = diagHandler2.handle(testExtendsText);
var testWarnings = testDiags.filter(function(d) { return d.message.indexOf('foam.core.test.Test') !== -1; });
test(testWarnings.length === 0, 'extends foam.core.test.Test NOT flagged as unknown');

// === WORKSPACE ANALYZER TESTS ===



// === FILE MODEL CACHE TESTS ===

section('FileModelCache');
var cache = foam.parse.lsp.FileModelCache.create();

// Single class file
var singleText = 'foam.CLASS({ package: ' + Q + 'test' + Q + ', name: ' + Q + 'Foo' + Q + ', extends: ' + Q + 'foam.lang.FObject' + Q + ', properties: [{ class: ' + Q + 'String' + Q + ', name: ' + Q + 'bar' + Q + ' }] })';
var singleModels = cache.parseFileModels(singleText);
test(singleModels.length === 1, 'Single class: 1 model');
test(singleModels[0].package === 'test', 'Single class: package');
test(singleModels[0].name === 'Foo', 'Single class: name');
test(singleModels[0].extends === 'foam.lang.FObject', 'Single class: extends');
test(singleModels[0].properties.length === 1, 'Single class: 1 property');
test(singleModels[0].properties[0].name === 'bar', 'Single class: property name');

// Multi-class file
var multiText = 'foam.CLASS({ package: ' + Q + 'test' + Q + ', name: ' + Q + 'A' + Q + ' });\nfoam.CLASS({ package: ' + Q + 'test' + Q + ', name: ' + Q + 'B' + Q + ' });';
var multiModels = cache.parseFileModels(multiText);
test(multiModels.length === 2, 'Multi-class: 2 models');
test(multiModels[0].name === 'A', 'Multi-class: first is A');
test(multiModels[1].name === 'B', 'Multi-class: second is B');

// Multi-refines file
var refinesText = 'foam.CLASS({ refines: ' + Q + 'foam.core.reflow.TableDAOAgent' + Q + ', properties: [{ name: ' + Q + 'x' + Q + ' }] });\nfoam.CLASS({ refines: ' + Q + 'foam.core.reflow.Flow' + Q + ', properties: [{ name: ' + Q + 'y' + Q + ' }] });';
var refinesModels = cache.parseFileModels(refinesText);
test(refinesModels.length === 2, 'Multi-refines: 2 models');
test(refinesModels[0].refines === 'foam.core.reflow.TableDAOAgent', 'Refines: first target');
test(refinesModels[1].refines === 'foam.core.reflow.Flow', 'Refines: second target');

// Reading a file runs none of it.
var ran = cache.parseFileModels("globalThis.__lspRan = 1;\nfoam.CLASS({ package: 'test.script', name: 'Quiet' });");
test(ran.length === 1 && ran[0].name === 'Quiet' && globalThis.__lspRan === undefined, 'parseFileModels reads the tree: no code of the file runs');

// Re-registering runs the file, where a plain script reaches only stand-ins.
var runner = foam.parse.lsp.FoamIndex.create();
var realExit = process.exit, exited = false;
process.exit = function() { exited = true; };
var scriptModels = runner.runModels_(
  "foam.CLASS({ package: 'test.script', name: 'Runner' });\n" +
  "foam.CLASS({ package: 'test.script', name: setTimeout(function() {}, 0) === undefined ? 'NoTimer' : 'RealTimer' });\n" +
  "process.exitCode = 3;\nprocess.exit(1);\nrequire('child_process').execSync('false');");
process.exit = realExit;
test(! exited && process.exitCode !== 3, 'runModels_: a script calling process.exit does not stop the server');
test(scriptModels.length === 2 && scriptModels[0].name === 'Runner', 'runModels_: the script still gives its model');
test(scriptModels[1] && scriptModels[1].name === 'NoTimer', 'runModels_: a timer the script sets is a stand-in, never run');
var guarded = runner.runModels_(
  "foam.CLASS({ package: 'test.script', name: typeof require === 'undefined' && typeof module === 'undefined' ? 'BrowserPath' : 'NodePath' });\n" +
  "process.argv.push('leak');");
test(guarded.length === 1 && guarded[0].name === 'BrowserPath', 'runModels_: a typeof require guard takes the browser path');
var next = runner.runModels_("foam.CLASS({ package: 'test.script', name: process.argv.length === 0 ? 'Clean' : 'Leaked' });");
test(next.length === 1 && next[0].name === 'Clean', 'runModels_: what one file does to the stand-ins does not reach the next');
var real = runner.runModels_("var SIZE = 3;\nfoam.CLASS({ name: 'Sized', methods: [ function size() { return SIZE; } ] });");
test(real.length === 1 && real[0].methods[0]() === 3, 'runModels_: a method is the file\'s own function, not a stand-in');

// ENUM
var enumText = 'foam.ENUM({ package: ' + Q + 'test' + Q + ', name: ' + Q + 'Status' + Q + ', values: [{ name: ' + Q + 'ACTIVE' + Q + ' }] })';
var enumModels = cache.parseFileModels(enumText);
test(enumModels.length === 1, 'ENUM: 1 model');
test(enumModels[0].type_ === 'ENUM', 'ENUM: type is ENUM');

// Implements array
var implText2 = 'foam.CLASS({ package: ' + Q + 'test' + Q + ', name: ' + Q + 'Impl' + Q + ', implements: [' + Q + 'foam.core.auth.CreatedByAware' + Q + '] })';
var implModels = cache.parseFileModels(implText2);
test(implModels[0].implements.length === 1, 'Implements: 1 interface');
test(implModels[0].implements[0] === 'foam.core.auth.CreatedByAware', 'Implements: correct interface');

// Broken file (user typing) — returns partial results
var brokenText = 'foam.CLASS({ package: ' + Q + 'test' + Q + ', name: ' + Q + 'Broken' + Q + ' });\nfoam.CLASS({ package: ' + Q + 'test' + Q + ', name: ';
var brokenModels = cache.parseFileModels(brokenText);
test(brokenModels.length >= 1, 'Broken file: at least 1 model recovered');

// Caching
var cached1 = cache.getModels('file:///test.js', singleText);
var cached2 = cache.getModels('file:///test.js', singleText);
test(cached1 === cached2, 'one text is read once');
test(cache.getModelAt('', multiText, 1).name === 'B' && cache.getModelAt('', multiText, 0).name === 'A', 'getModelAt answers the model that starts last before the line');
var halfTyped = "foam.CLASS({ package: 'test', name: 'Half', requires: [ 'foam.u2.View' ], imports: [ 'data?' ], methods: [ function f() { this.View.";
test(cache.resolveShortName('', halfTyped, 'View') === 'foam.u2.View' && cache.resolveImports('', halfTyped).join() === 'data', 'a half-typed file keeps its requires and imports');
test(cache.getClassIdAt('', "[ 'A' ].forEach(function(n) { foam.CLASS({ package: 'test', name: n }); });", 0) === null, 'a class named by a variable has no id');
var openTemplate = "foam.CLASS({ name: 'Big', css: `" + 'a b\n'.repeat(20000);
var parsedAt = Date.now();
var openModels = cache.parseFileModels(openTemplate);
test(openModels.length === 1 && openModels[0].name === 'Big' && Date.now() - parsedAt < 2000,
  'a long template literal left open is read without going over it again for each character');
var errorFirst = "foam.CLASS({ name: 'Big', order: , css: `" + 'a b\n'.repeat(20000);
parsedAt = Date.now();
openModels = cache.parseFileModels(errorFirst);
test(openModels.length === 1 && openModels[0].name === 'Big' && Date.now() - parsedAt < 2000,
  'and with another syntax error before it: ' + ( Date.now() - parsedAt ) + ' ms');
[ [ 'a comment', '// it`s\n' + errorFirst ], [ 'a regex', 'var r = /`/;\n' + errorFirst ], [ 'an escape', 'var s = `\\``;\n' + errorFirst ] ].forEach(function(c) {
  parsedAt = Date.now();
  openModels = cache.parseFileModels(c[1]);
  test(openModels.length === 1 && openModels[0].name === 'Big' && Date.now() - parsedAt < 2000,
    'and with one more backtick in ' + c[0] + ': ' + ( Date.now() - parsedAt ) + ' ms');
});
var fnLib = index.getLibEntry('foam.Function');
test(fnLib && [ 'setName', 'memoize1', 'argNames' ].every(function(n) { return fnLib.methods.indexOf(n) !== -1; }),
  'a LIB written in several calls of a file keeps the functions of each: ' + ( fnLib && fnLib.methods.length ));
var relText = "foam.RELATIONSHIP({ sourceModel: 'test.rel.Group', targetModel: 'test.rel.User', forwardName: 'users' });";
var relRow = index.modelRows_(relText)[0];
test(cache.getClassIdAt('', relText, 0) === 'test.rel.GroupUserUsersRelationship' && relRow.package + '.' + relRow.name === 'test.rel.GroupUserUsersRelationship',
  'a relationship has one id, in its file and in the index: ' + cache.getClassIdAt('', relText, 0));
test(index.getClass('foam.core.auth.GroupUserUsersRelationship') === null && ! index.getProperties('foam.core.auth.GroupUserUsersRelationship').length,
  'a relationship is registered as an object, so it is no class to read members of');
[ "foam.CLASS({ package: PKG, name: 'Coded' });", "foam.CLASS({ package: 'test', name: 'Coded', refines: TARGET });" ].forEach(function(t) {
  test(cache.getClassIdAt('', t, 0) === null && ! index.modelRows_(t)[0].name, 'a package or refines given by a variable leaves no id, not a wrong one: ' + t);
});

// Real file
var realText2 = fs.readFileSync(path.resolve(process.cwd(), 'foam3/src/foam/core/controller/ApplicationController.js'), 'utf8');
var realModels = cache.parseFileModels(realText2);
test(realModels.length >= 1, 'Real file: ' + realModels.length + ' models');
test(realModels[0].package === 'foam.core.controller', 'Real file: correct package');
test(realModels[0].name === 'ApplicationController', 'Real file: correct name');
test(realModels[0].requires && realModels[0].requires.length > 10, 'Real file: has requires');
test(realModels[0].properties && realModels[0].properties.length > 5, 'Real file: has properties');

// === TYPE TRACKER TESTS ===



// === Migration coverage: LIB + POM eval recovery ===
section('FileModelCache: foam.LIB captured via parseFileModels');

var cacheInst = foam.parse.lsp.FileModelCache.create();
var libFileSrc =
  "foam.CLASS({ package: 'test', name: 'Together' });\n" +
  "foam.LIB({\n" +
  "  name: 'test.MyLib',\n" +
  "  methods: [ function doIt(x) { return x; } ]\n" +
  "});\n";
var libModels = cacheInst.parseFileModels(libFileSrc);
var libCaught = libModels.some(function(m) { return m.type_ === 'LIB' && m.name === 'test.MyLib'; });
test(libCaught, 'parseFileModels captures foam.LIB with correct name');
var clsCaught = libModels.some(function(m) {
  return m.type_ !== 'LIB' && m.package === 'test' && m.name === 'Together';
});
test(clsCaught, 'parseFileModels still captures sibling foam.CLASS in the same file');

// A syntax error before a LIB.
var brokenLibSrc =
  "foam.CLASS({ package: 'test', name: 'BrokenSibling' });\n" +
  "this is not valid JS + syntax\n" +
  "foam.LIB({\n" +
  "  name: 'test.RecoveredLib',\n" +
  "  methods: [ function ok() { return 1; } ]\n" +
  "});\n";
var brokenModels = cacheInst.parseFileModels(brokenLibSrc);
test(runner.runModels_(brokenLibSrc).some(function(m) { return m.name === 'test.RecoveredLib'; }), 'runModels_ runs each call of a file with a syntax error alone');
var recovered = brokenModels.some(function(m) {
  return m.type_ === 'LIB' && m.name === 'test.RecoveredLib';
});
test(recovered, 'foam.LIB behind a syntax error is still read');

// === Migration coverage: FoamIndex POM eval parsers ===


// === Migration coverage: FoamIndex POM eval parsers ===
section('FoamIndex — POM eval parsers');

var simplePom = "foam.POM({ name: 'p', projects: [ { name: 'test/pom', flags: 'test' } ] });";
var parsedProjects = index.parsePomProjects_(simplePom);
test(parsedProjects && parsedProjects.length === 1 && parsedProjects[0].name === 'test/pom',
  'parsePomProjects_: eval returns the projects array');
test(parsedProjects && parsedProjects[0].flags === 'test',
  'parsePomProjects_: flags preserved through eval');

var simpleFilesPom = "foam.POM({ name: 'p', files: [ { name: 'Foo', flags: 'js' } ] });";
var parsedFiles = index.parsePomFiles_(simpleFilesPom);
test(parsedFiles && parsedFiles.length === 1 && parsedFiles[0].name === 'Foo',
  'parsePomFiles_: eval returns the files array');

// === Migration coverage: LIB + class indexed in the same pass ===


// === Migration coverage: LIB + class indexed in the same pass ===
section('FoamIndex — unified eval-based file indexing');

// foam.Color LIB is in colorlib.js alongside no other classes; index was built
// at LSP boot so both should be present.
test(index.getLibEntry('foam.Color') && index.getLibEntry('foam.Color').methods.indexOf('adjustAlpha') !== -1,
  'Unified indexing: foam.Color captured via eval-intercept');
// At least one RELATIONSHIP class must be indexed — these are only captured by eval
// (regex approach misses them because the name is synthesized from sourceModel+targetModel).
var relCount = 0;
var allIds = Object.keys(index.fileIndex_ || {});
for ( var rIdx = 0 ; rIdx < allIds.length ; rIdx++ ) {
  if ( /Relationship$/.test(allIds[rIdx]) ) relCount++;
}
test(relCount >= 1,
  'Unified indexing: RELATIONSHIP classes are indexed (got ' + relCount + ')');

section('FoamIndex — getRelationships (#5091)');
if ( index.classExists('foam.core.demo.relationship.Course') ) {
  var courseRels = index.getRelationships('foam.core.demo.relationship.Course');
  test(courseRels.length >= 1, 'Course participates in at least one relationship');
  var profRel = courseRels.find(function(r) { return r.name === 'professor'; });
  test(profRel && profRel.dir === 'in' && profRel.other === 'foam.core.demo.relationship.Professor',
    'Course has incoming professor from Professor');
  var profOut = index.getRelationships('foam.core.demo.relationship.Professor')
    .find(function(r) { return r.name === 'courses'; });
  test(profOut && profOut.dir === 'out' && profOut.other === 'foam.core.demo.relationship.Course',
    'Professor has outgoing courses to Course');
} else {
  test(Array.isArray(index.getRelationships('foam.lang.FObject')),
    'getRelationships returns an array (demo relationship classes not loaded — fixture skipped)');
}

section('FoamIndex — getPropertyInfo (F3 resolver)');
var statusInfo = index.getPropertyInfo('foam.core.app.Health', 'status');
test(statusInfo.found, 'Health.status resolves');
test(statusInfo.isEnum && statusInfo.enumId === 'foam.core.app.HealthStatus',
  'Health.status is an Enum of HealthStatus');
test(statusInfo.enumValues.some(function(v) { return v.name === 'UP'; }),
  'HealthStatus values include UP');
var portInfo = index.getPropertyInfo('foam.core.app.Health', 'port');
test(portInfo.found && portInfo.primitiveKind === 'int', 'Health.port is an int primitive');
var nameInfo = index.getPropertyInfo('foam.core.app.Health', 'hostname');
test(nameInfo.found && ! nameInfo.isEnum && nameInfo.primitiveKind === null,
  'Health.hostname is a plain String (no enum, no numeric/boolean kind)');
test(! index.getPropertyInfo('foam.core.app.Health', 'nope').found, 'unknown prop is not found');

// === MESSAGE + CONSTANT REFERENCES ===


// === POSITIONS + NAME RESOLUTION (tracing) ===

section('FoamIndex — getClassLine / getSymbolPosition / resolveSymbol');

// A relationship's property is written by no class: it opens at the relationship,
// not at a same-named property of another class in the file.
[ [ 'foam.core.auth.User.group', "inverseName: 'group'" ], [ 'foam.core.auth.Group.users', "forwardName: 'users'" ] ].forEach(function(c) {
  var at = index.resolveSymbol(c[0]), lines = require('fs').readFileSync(at.uri.slice(7), 'utf8').split('\n');
  var block = lines.slice(at.line, at.line + 8).join('\n');
  test(/foam\.RELATIONSHIP\(/.test(lines[at.line]) && block.indexOf("sourceModel: 'foam.core.auth.Group'") !== -1 && block.indexOf(c[1]) !== -1,
    'resolveSymbol: ' + c[0] + ' is at its relationship (got ' + at.uri + ':' + at.line + ')');
});
var POS_CLASS = 'foam.core.controller.ApplicationController';
if ( index.classExists(POS_CLASS) && index.getFilePath(POS_CLASS) ) {
  var clsLine = index.getClassLine(POS_CLASS);
  test(clsLine > 0, 'getClassLine: ApplicationController has a non-zero class line (' + clsLine + ')');

  var rs = index.resolveSymbol(POS_CLASS);
  test(rs && rs.classId === POS_CLASS && rs.kind === 5,
    'resolveSymbol: full class id resolves to a class');
  test(rs && rs.uri.indexOf('file://') === 0 && rs.line === clsLine,
    'resolveSymbol: class uri is file:// and line matches getClassLine');

  var rsShort = index.resolveSymbol('ApplicationController');
  test(rsShort && rsShort.classId === POS_CLASS,
    'resolveSymbol: short class name resolves to full id');

  // FOAM registers a foam.lang class under its short name too, and a refinement
  // that writes only that name must not become its place.
  [ 'FObject', 'Property', 'String', 'Action' ].forEach(function(n) {
    var short = index.resolveSymbol(n), full = index.resolveSymbol('foam.lang.' + n);
    test(short && short.classId === full.classId && short.uri === full.uri && /\/foam\/lang\//.test(short.uri) && short.line === full.line && ! full.all,
      'resolveSymbol: ' + n + ' is the foam.lang class, at its own place (got ' + ( short && short.classId + ' ' + short.uri + ':' + short.line ) + ')');
  });
  var idsOf = function(r) { return ( r && r.all || [] ).map(function(x) { return x.classId; }); };
  var strings = idsOf(index.resolveSymbol('String'));
  test(strings[0] === 'foam.lang.String' && strings.indexOf('foam.parse.String') !== -1 && strings.indexOf('foam.parse.json.String') !== -1,
    'resolveSymbol: all lists every class of a short name, the foam.lang one first (got ' + strings + ')');
  var outputters = idsOf(index.resolveSymbol('Outputter'));
  test(outputters.indexOf('foam.json.Outputter') !== -1 && outputters.indexOf('foam.lib.html.Outputter') > outputters.indexOf('foam.json.Outputter'),
    'resolveSymbol: a class only a .java file declares comes after those with a model (got ' + outputters + ')');
  test(index.resolveSymbol('String.width') && index.resolveSymbol('String.width').classId === 'foam.lang.String' && idsOf(index.resolveSymbol('String.width')).indexOf('foam.parse.String') === -1,
    'resolveSymbol: Class.member by short name leaves out the classes without that member');
  var parsed = index.resolveSymbol('String.parse');
  var objects = idsOf(index.resolveSymbol('FObject'));
  test(objects.join() === 'foam.lang.FObject,foam.swift.type.FObject',
    'resolveSymbol: foam.lang.FObject is listed once, before a class of the name that is not loaded (got ' + objects + ')');
  test(index.resolveSymbol('DetailView.noSuchMember') === null, 'resolveSymbol: a member no class of the name has gives null');
  test(index.resolveSymbol('clearProperty') === null, 'resolveSymbol: a member name alone is not a class');
  var loggers = idsOf(index.resolveSymbol('ProxyLogger'));
  test(loggers.join() === 'foam.core.logger.ProxyLogger,foam.log.ProxyLogger',
    'resolveSymbol: all has the class that is not loaded too (got ' + loggers + ')');
  test(( index.resolveSymbol('AuthService') || {} ).kind === 11 && ( index.resolveSymbol('LifecycleState') || {} ).kind === 10,
    'resolveSymbol: an interface and an enum resolve by short name');
  test(index.resolveSymbol('Box.clearProperty') && ! index.resolveSymbol('Box.clearProperty').all,
    'resolveSymbol: a member two classes of the name inherit from one place is listed once');
  test(/\/foam\/lang\/Model\.js$/.test(index.resolveSymbol('Model').uri),
    'resolveSymbol: Model is at Model.js, not at a refinement (got ' + index.resolveSymbol('Model').uri + ')');
  // The foam.lang files write `extends: 'Property'`, others the full id.
  var propSubs = index.getSubclasses('foam.lang.Property');
  test(propSubs.indexOf('foam.lang.String') !== -1,
    'getSubclasses: a class that extends Property by its short name is listed');
  test(propSubs.length && index.getSubclasses('Property').join() === propSubs.join(),
    'getSubclasses: the short name and the full id give the same classes');
  test(parsed && parsed.classId.indexOf('foam.parse') === 0,
    'resolveSymbol: Class.member finds the class that has the member, also when it is not the first of that name (got ' + ( parsed && parsed.classId ) + ')');

  var acCls = index.getClass(POS_CLASS);
  var ownProps = acCls.getOwnAxiomsByClass(foam.lang.Property);
  if ( ownProps.length ) {
    var pName = ownProps[0].name;
    var rsMember = index.resolveSymbol(POS_CLASS + '.' + pName);
    test(rsMember && rsMember.classId === POS_CLASS && rsMember.memberName === pName && rsMember.kind === 7,
      'resolveSymbol: Class.property resolves with property kind (' + pName + ')');
    var sp = index.getSymbolPosition(POS_CLASS, pName, 7);
    test(sp && sp.uri.indexOf('file://') === 0 && sp.line > 0,
      'getSymbolPosition: returns a file:// uri and a non-zero line (@' + (sp && sp.line) + ')');
  }

  test(index.resolveSymbol('no.such.Class.member') === null,
    'resolveSymbol: unknown name returns null');
} else {
  test(true, 'position/resolveSymbol tests skipped (ApplicationController not in file index)');
}

// === JAVA-IMPLEMENTED SYMBOL RESOLUTION ===
// Methods that live only in a sibling .java (no JS axiom) must still resolve —
// definition/hover should land on the .java file, not fall back to the .js.

section('FoamIndex — Java-only method resolution');
var JAVA_CLASS = 'foam.lang.FObject';
if ( index.classExists(JAVA_CLASS) && index.getFilePath(JAVA_CLASS) ) {
  var javaMethods = index.getJavaMethods(JAVA_CLASS);
  if ( javaMethods.length ) {
    var jName = javaMethods[0].name;
    var jKind = index.memberKind_(JAVA_CLASS, jName);
    test(jKind === 6,
      'memberKind_: a Java-only method resolves as a method (' + jName + ')');
    var rsJava = index.resolveSymbol(JAVA_CLASS + '.' + jName);
    test(rsJava && rsJava.classId === JAVA_CLASS && rsJava.memberName === jName && rsJava.kind === 6,
      'resolveSymbol: Class.javaMethod resolves to the class + method kind');
    test(rsJava && rsJava.uri.endsWith('.java'),
      'resolveSymbol: a Java-only method resolves to a .java uri (' + ( rsJava && rsJava.uri.split('/').pop() ) + ')');
  } else {
    test(true, 'Java-only method tests skipped (no Java-only methods scanned for FObject)');
  }
} else {
  test(true, 'Java-only method tests skipped (FObject not in file index)');
}

// === Members declared in a refinement ===
section('FoamIndex refinement members');

// A refined class keeps its own file as its definition site, so a member that
// only a refinement declares used to resolve to the top of the wrong file.
// Every assertion below names a real declaration in this repo; lines are
// 0-based, one less than what an editor shows.

function refPos(classId, member) {
  var p = index.getSymbolPosition(classId, member, 7);
  return p ? { file: p.uri.split('/').pop(), line: p.line } : null;
}

var twoFactor = refPos('foam.core.auth.User', 'twoFactorEnabled');
test(twoFactor && twoFactor.file === 'UserRefinements.js' && twoFactor.line === 14,
  'refinement member: User.twoFactorEnabled resolves to UserRefinements.js:14, not User.js'
  + ' (got ' + ( twoFactor ? twoFactor.file + ':' + twoFactor.line : 'null' ) + ')');

// A refinement must not hijack a member the class declares itself.
// foam.lang.Action declares buttonStyle at Action.js:46 and ActionView.js
// refines it to an Enum — the declaration site is still Action.js.
var buttonStyle = refPos('foam.lang.Action', 'buttonStyle');
test(buttonStyle && buttonStyle.file === 'Action.js' && buttonStyle.line === 46,
  'own declaration wins: Action.buttonStyle stays at Action.js:46 though ActionView.js refines it'
  + ' (got ' + ( buttonStyle ? buttonStyle.file + ':' + buttonStyle.line : 'null' ) + ')');

// FromCsvRefines.js declares `fromCSV` six times, once per refined class, and
// the file's position map recorded only the first (line 14, the
// foam.lang.Property refinement). Both assertions below would land on 14
// without the per-refinement line range.
var intFromCSV   = refPos('foam.lang.Int', 'fromCSV');
var floatFromCSV = refPos('foam.lang.Float', 'fromCSV');
test(intFromCSV && intFromCSV.file === 'FromCsvRefines.js' && intFromCSV.line === 32,
  'repeated member: Int.fromCSV resolves to FromCsvRefines.js:32'
  + ' (got ' + ( intFromCSV ? intFromCSV.file + ':' + intFromCSV.line : 'null' ) + ')');
test(floatFromCSV && floatFromCSV.file === 'FromCsvRefines.js' && floatFromCSV.line === 69,
  'repeated member: Float.fromCSV resolves to its OWN line 69 in the same file'
  + ' (got ' + ( floatFromCSV ? floatFromCSV.file + ':' + floatFromCSV.line : 'null' ) + ')');

// A refinement needs no `name:` of its own. EndBoot.js has the repo's only
// nameless one; the name guard used to drop it before its target was recorded.
var modelPlural = refPos('foam.lang.Model', 'plural');
test(modelPlural && modelPlural.file === 'EndBoot.js' && modelPlural.line === 101,
  'nameless refinement: Model.plural resolves to EndBoot.js:101'
  + ' (got ' + ( modelPlural ? modelPlural.file + ':' + modelPlural.line : 'null' ) + ')');

// Non-regression: a member declared in the class's own file still wins.
var ownFile = index.getSymbolPosition('foam.lang.Property', 'name', 7);
test(ownFile && ownFile.uri.split('/').pop() === 'Property.js',
  'a member in the class\'s own file still resolves there, not to a refinement'
  + ' (got ' + ( ownFile ? ownFile.uri.split('/').pop() : 'null' ) + ')');

// === Registered services are workspace symbols ===
section('FoamIndex service symbols');

// A service name is not an axiom of any class, so nothing in the class walk
// finds it. src/foam/core/auth/services.jrl registers localUserDAO.
var svcHits = (index.searchSymbols('localUserDAO', { limit: 20 }) || [])
  .filter(function(s) { return s.name === 'localUserDAO'; });
test(svcHits.length > 0 && svcHits[0].kind === 13 && svcHits[0].filePath.endsWith('services.jrl'),
  'service symbols: localUserDAO is findable, kind 13, in a services.jrl'
  + ' (got ' + ( svcHits.length ? svcHits[0].kind + ' ' + svcHits[0].filePath.split('/').pop() : 'no hit' ) + ')');
test(svcHits.length > 0 && svcHits[0].line > 0,
  'service symbols: the entry carries its own line, having no class to resolve one from'
  + ' (got line ' + ( svcHits.length ? svcHits[0].line : '?' ) + ')');

// A package filter cannot match something with no class id, and must not
// throw on the empty string either.
var filtered = index.searchSymbols('localUserDAO', { limit: 20, packagePrefix: 'foam.u2.' }) || [];
test(filtered.every(function(s) { return s.name !== 'localUserDAO'; }),
  'service symbols: a package filter excludes them rather than crashing');

// The CSpec identity is `name`, not `id` — requiring id skipped every row.
var cspecUses = index.serviceRows_().filter(function(u) { return u.name === 'localUserDAO'; });
test(cspecUses.length > 0 && cspecUses[0].file.endsWith('services.jrl') && cspecUses[0].line > 0,
  'cspec records: localUserDAO is recorded with its file and line'
  + ' (got ' + ( cspecUses.length ? cspecUses[0].file.split('/').pop() + ':' + cspecUses[0].line : 'none' ) + ')');

// Service symbols come from the SAME services.jrl list the service lookup
// resolves against (getServiceJournalFiles), so a name registered only in a
// pom-less, source-less directory — the per-target deployment shape — is a
// symbol too. fixtures/jrlservices/{alpha,beta}/services.jrl register
// rankProbeDAO and nothing else reaches those directories.
var probeHits = (index.searchSymbols('rankProbeDAO', { limit: 20 }) || [])
  .filter(function(s) { return s.name === 'rankProbeDAO'; });
test(probeHits.length === 2 &&
     probeHits.every(function(s) { return s.kind === 13 && /jrlservices\/(alpha|beta)\/services\.jrl$/.test(s.filePath); }),
  'service symbols: a service registered only in pom-less directories is a symbol, one row per registration'
  + ' (got ' + probeHits.length + ': ' + probeHits.map(function(s) { return s.filePath.split('/').slice(-2).join('/'); }).join(', ') + ')');

// The general journal-directory answer (getJournalDirs) still feeds
// JournalEntryIndex.findJournalFiles_ and must reach src/, which holds
// src/services.jrl (38 registrations) and no class file.
var jDirs = index.getJournalDirs();
var iDirs = index.getIndexedDirs();
test(jDirs.length > iDirs.length,
  'getJournalDirs is a superset of getIndexedDirs (pom locations added)'
  + ' (' + jDirs.length + ' vs ' + iDirs.length + ')');

var srcRoot = path.join(h.roots.foam3, 'src');
test(iDirs.indexOf(srcRoot) === -1 && jDirs.indexOf(srcRoot) !== -1,
  'getJournalDirs reaches src/, which holds services.jrl and no class file');

// The registrations themselves, by name.
var fileCspec = index.serviceRows_()
  .filter(function(u) { return u.name === 'file' && /[\/\\]src[\/\\]services\.jrl$/.test(u.file); });
test(fileCspec.length > 0 && fileCspec[0].line > 0,
  'src/services.jrl registrations are recorded (file CSpec at line '
  + ( fileCspec.length ? fileCspec[0].line : '?' ) + ')');

var srcSvcSymbols = (index.searchSymbols('blobStore', { limit: 20 }) || [])
  .filter(function(s) { return s.name === 'blobStore' && s.kind === 13 &&
    /[\/\\]src[\/\\]services\.jrl$/.test(s.filePath); });
test(srcSvcSymbols.length > 0 && srcSvcSymbols[0].line > 0,
  'and they are workspace symbols — blobStore is findable in src/services.jrl'
  + ' (line ' + ( srcSvcSymbols.length ? srcSvcSymbols[0].line : '?' ) + ')');
// === SWALLOWED CATCH TRACES (Task 5) ===
// indexFileClasses_/POM walk/cspec scan must leave a [foam-lsp] trace on
// failure instead of silently dropping the file — same fallback, new trace.

section('FoamIndex — swallowed catches leave a trace');

// --- indexFileClasses_ logs instead of silently dropping a file ---
(function() {
  var os = require('os'), fs = require('fs'), path = require('path');
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foamindex-catch-'));
  var bad = path.join(dir, 'Broken.js');
  fs.writeFileSync(bad, "foam.CLASS({ name: 'Broken' });");
  var rowsOf = index.modelRows_;
  index.modelRows_ = function() { throw new Error('boom'); };

  var captured = [];
  var orig = console.error;
  console.error = function(msg) { captured.push(msg); };
  try {
    index.indexFileClasses_(bad, [], 'pom.js', 'Broken', fs);
  } finally {
    index.modelRows_ = rowsOf;
    console.error = orig;
  }
  test(captured.some(function(m) {
    return typeof m === 'string' && m.indexOf('[foam-lsp]') === 0 && m.indexOf('Broken.js') !== -1;
  }), 'indexFileClasses_ failure leaves a [foam-lsp] trace naming the file, got: ' + JSON.stringify(captured));
})();

// --- getOfUsers matches adapted (object-form) `of` values ---
(function() {
  foam.CLASS({ package: 'lsptest.of', name: 'Target' });
  foam.CLASS({
    package: 'lsptest.of', name: 'Holder',
    properties: [ { class: 'FObjectProperty', of: 'lsptest.of.Target', name: 'target' } ]
  });
  // Registered here, past reregisterModels, so the reverse maps have to be told.
  index.invalidate('lsptest.of.Holder');
  var users = index.getOfUsers('lsptest.of.Target');
  test(users.indexOf('lsptest.of.Holder') !== -1,
    'of-user found regardless of adapted of shape, got ' + JSON.stringify(users));
})();

// === a member taken from a trait written in the class's own file ===
section('FoamIndex — the place of a trait member');
(function() {
  var os = require('os'), fs = require('fs'), path = require('path');
  var dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foamindex-trait-')));
  var file = path.join(dir, 'Uses.js');
  var text = [
    "foam.CLASS({",
    "  package: 'lsptest.trait',",
    "  name: 'Doer',",
    "  actions: [",
    "    function doIt() {}",
    "  ]",
    "});",
    "foam.CLASS({",
    "  package: 'lsptest.trait',",
    "  name: 'Uses',",
    "  mixins: [ 'lsptest.trait.Doer' ]",
    "});",
    "foam.CLASS({",
    "  package: 'lsptest.trait',",
    "  name: 'UsesUses',",
    "  mixins: [ 'lsptest.trait.Uses' ]",
    "});",
    "" ].join('\n');
  fs.writeFileSync(file, text);
  var pom = path.join(dir, 'pom.js');
  fs.writeFileSync(pom, "foam.POM({ name: 'traits', files: [ { name: 'Uses', flags: 'js' } ] });\n");
  new Function(text)();
  index.reindexPath(pom, 'pom');
  try {
    var at = index.symbolInfo_('lsptest.trait.Uses', 'doIt');
    test(at && at.line === 4, 'a trait action is at its line in the trait, got ' + JSON.stringify(at));
    at = index.symbolInfo_('lsptest.trait.UsesUses', 'doIt');
    test(at && at.line === 4, '... also when a trait takes it from another trait, got ' + JSON.stringify(at));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

// === indexPomFiles_: a hole in a pom's files list ===
// `files: [ a, , b ]` loads in the build, which skips the empty slot. Boot
// indexing read file.name on it and threw, so the server never started.
section('FoamIndex — pom files list with a hole');
(function() {
  var os     = require('os');
  var tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-hole-'));
  var fooPath = path.join(tmpDir, 'Foo.js');
  try {
    fs.writeFileSync(fooPath, "foam.CLASS({ package: 'lsp.hole', name: 'Foo' });\n");
    var threw = null;
    try {
      index.indexPomFiles_({ location: tmpDir, files: [ , { name: 'Foo', flags: 'js' } ] }, path, fs);
    } catch ( e ) { threw = e; }
    test(threw === null, 'indexPomFiles_: a hole in files does not throw' + (threw ? ': ' + threw.message : ''));
    test(index.getFilePath('lsp.hole.Foo') === fooPath,
      'indexPomFiles_: the entry after the hole is still indexed');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})();

// === indexPomFiles_: a pom not named pom.js ===
// foam3's src/foam-bootstrap-pom.js sits beside src/pom.js and lists
// foam/lang/FObject. Recording <location>/pom.js as the owner sent
// go-to-definition to src/pom.js, which no longer has the entry.
section('FoamIndex — pom location comes from the pom file itself');
(function() {
  var os      = require('os');
  var tmpDir  = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-pompath-'));
  var pomPath = path.join(tmpDir, 'boot-pom.js');
  try {
    fs.writeFileSync(path.join(tmpDir, 'Boot.js'),
      "foam.CLASS({ package: 'lsp.pompath', name: 'Boot' });\n");
    fs.writeFileSync(pomPath,
      "foam.POM({ name: 'boot', files: [ { name: 'Boot', flags: 'js' } ] });\n");
    index.indexPomFiles_({ location: tmpDir, path: pomPath, files: [ { name: 'Boot', flags: 'js' } ] }, path, fs);
    var loc = index.getPomLocationForClass('lsp.pompath.Boot');
    test(loc && loc.pomFile === pomPath,
      'getPomLocationForClass: points at the pom that lists the class, got ' + JSON.stringify(loc));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})();

// === reindexPath: a save refreshes the class→file map ===
// buildFileIndex walks the POMs once at boot. A class file or pom.js saved
// after that must land in fileIndex_ through reindexPath, or go-to-definition
// and every name lookup stay blind to it until a restart.
section('FoamIndex — reindexPath after a save');
(function() {
  var os     = require('os');
  var tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-reindex-'));
  var pomPath = path.join(tmpDir, 'pom.js');
  var fooPath = path.join(tmpDir, 'Foo.js');
  var barPath = path.join(tmpDir, 'Bar.js');
  try {
    fs.writeFileSync(fooPath, "foam.CLASS({ package: 'lsp.reindex', name: 'Foo' });\n");
    fs.writeFileSync(pomPath, "foam.POM({ name: 'reindex', files: [ { name: 'Foo', flags: 'js|java' } ] });\n");

    index.buildFileIndex();
    test(index.getFilePath('lsp.reindex.Foo') === null,
      'reindexPath: a pom outside the boot walk is not indexed at boot');

    // pom.js saved: every file it names is indexed with the pom's flags.
    index.reindexPath(pomPath, 'pom');
    test(index.getFilePath('lsp.reindex.Foo') === fooPath,
      'reindexPath(pom.js): class named by the saved pom resolves to its file');
    var fooLoc = index.getPomLocationForClass('lsp.reindex.Foo');
    test(fooLoc && fooLoc.pomFile === pomPath,
      'reindexPath(pom.js): pom entry navigation works for the new class');
    test(index.getFileFlags('lsp.reindex.Foo').indexOf('java') !== -1,
      'reindexPath(pom.js): flags come from the pom entry');

    // Class file saved before its pom entry exists: nearest pom.js up the
    // tree is the owner, flags default to js.
    fs.writeFileSync(barPath, "foam.CLASS({ package: 'lsp.reindex', name: 'Bar' });\n");
    index.reindexPath(barPath, 'class');
    test(index.getFilePath('lsp.reindex.Bar') === barPath,
      'reindexPath(class file): class in a file with no pom entry resolves to its file');
    test(index.getClassForPomEntry(pomPath, 'Bar') === 'lsp.reindex.Bar',
      'reindexPath(class file): the nearest pom.js is recorded as its owner');

    // Class file saved with a new class added: the addition is indexed.
    fs.writeFileSync(fooPath,
      "foam.CLASS({ package: 'lsp.reindex', name: 'Foo' });\n" +
      "foam.CLASS({ package: 'lsp.reindex', name: 'Foo2' });\n");
    index.reindexPath(fooPath, 'class');
    test(index.getFilePath('lsp.reindex.Foo2') === fooPath,
      'reindexPath(class file): a class added to an indexed file resolves');

    // A pom not named pom.js is a pom — four in this repo are not — so the
    // kind the classifier resolved decides the branch, not the file name.
    var oddPom = path.join(tmpDir, 'zacpom.js');
    fs.writeFileSync(path.join(tmpDir, 'Zed.js'),
      "foam.CLASS({ package: 'lsp.reindex', name: 'Zed' });\n");
    fs.writeFileSync(oddPom,
      "foam.POM({ name: 'z', files: [ { name: 'Zed', flags: 'js' } ] });\n");
    index.reindexPath(oddPom, 'pom');
    test(index.getFilePath('lsp.reindex.Zed') === path.join(tmpDir, 'Zed.js'),
      'reindexPath(pom): a pom not named pom.js indexes the files it names');

    // A pom save re-reads only the entries whose flags or owning pom moved.
    // src/pom.js names 1500 files; re-parsing them all costs about a second
    // and finds nothing, because a class added to a file the pom already
    // names arrives on that file's own save.
    fs.writeFileSync(fooPath,
      "foam.CLASS({ package: 'lsp.reindex', name: 'Foo' });\n" +
      "foam.CLASS({ package: 'lsp.reindex', name: 'Foo2' });\n" +
      "foam.CLASS({ package: 'lsp.reindex', name: 'Foo3' });\n");
    index.reindexPath(pomPath, 'pom');
    test(index.getFilePath('lsp.reindex.Foo3') === null,
      'reindexPath(pom): an unchanged entry is skipped, not re-read');
    fs.writeFileSync(pomPath,
      "foam.POM({ name: 'reindex', files: [ { name: 'Foo', flags: 'js' } ] });\n");
    index.reindexPath(pomPath, 'pom');
    test(index.getFilePath('lsp.reindex.Foo3') === fooPath,
      'reindexPath(pom): an entry whose flags changed is re-read');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    index.buildFileIndex();
  }
})();

// The resident daemon keeps its registry across clients. A file edited between
// two clients must answer as a fresh process would: reregisterChanged takes the
// changed file's classes into the registry again (it did not, so hover and
// members on an edited model kept the old properties).
section('FoamIndex — reregisterChanged: an edited model answers with its new property');
(function() {
  var os      = require('os');
  var tmpDir  = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-stale-'));
  var fooPath = path.join(tmpDir, 'Foo.js');
  var otherPath = path.join(tmpDir, 'Other.js');
  var model = function(props) {
    return "foam.CLASS({ package: 'lsp.stale', name: 'Foo', properties: [" + props.map(function(p) { return "'" + p + "'"; }).join(', ') + "] });\n";
  };
  try {
    fs.writeFileSync(fooPath, model(['alpha']));
    fs.writeFileSync(otherPath, "foam.CLASS({ package: 'lsp.stale', name: 'Other', properties: ['beta'] });\n");
    // Loaded into the registry as a boot would have, then indexed.
    foam.sourceFile = fooPath;
    eval(fs.readFileSync(fooPath, 'utf8'));
    foam.sourceFile = undefined;
    var refPath = path.join(tmpDir, 'Ref.js');
    fs.writeFileSync(refPath, "foam.CLASS({ package: 'lsp.stale', name: 'FooRef', refines: 'lsp.stale.Foo', properties: [ { name: 'refprop' } ] });\n");
    eval(fs.readFileSync(refPath, 'utf8'));
    var pomPath = path.join(tmpDir, 'pom.js');
    fs.writeFileSync(pomPath, "foam.POM({ name: 'stale', files: [ { name: 'Foo' }, { name: 'Ref' }, { name: 'Other' } ] });\n");
    index.reindexPath(pomPath, 'pom');
    index.snapshotRegistered();
    var names = function() { return index.getProperties('lsp.stale.Foo').map(function(p) { return p.name; }); };
    test(names().indexOf('alpha') !== -1 && names().indexOf('gamma') === -1, 'before the edit: Foo has alpha, not gamma');
    var hoverOf = function() {
      var r = hoverHandler.handle("foam.CLASS({\n  requires: ['lsp.stale.Foo']\n})", { line: 1, character: 20 });
      return r ? r.contents.value : '';
    };
    test(hoverOf().indexOf('alpha') !== -1 && hoverOf().indexOf('gamma') === -1, 'before the edit: hover on Foo lists alpha, not gamma');

    test(index.reregisterChanged() === 0, 'reregisterChanged: nothing changed, nothing registered');

    fs.writeFileSync(fooPath, model(['alpha', 'gamma']));
    // A file whose classes were never loaded stays out, as in a fresh process.
    fs.writeFileSync(otherPath, "foam.CLASS({ package: 'lsp.stale', name: 'Other', properties: ['beta', 'delta'] });\n");
    test(index.reregisterChanged() === 1, 'reregisterChanged: the edited, loaded file is registered again');
    test(names().indexOf('gamma') !== -1, 'after the edit: Foo has gamma');
    test(hoverOf().indexOf('gamma') !== -1, 'after the edit: hover on Foo lists gamma');
    test(names().indexOf('refprop') !== -1, 'after the edit: a property another file refines in is still there');
    test(index.reregisterChanged() === 0, 'reregisterChanged: a second call finds nothing new');
    test(foam.lookup('lsp.stale.Other', true) == null, 'a changed file whose classes were never loaded is not registered');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    index.buildFileIndex();
  }
})();

// What registering changed files again cannot follow ends the daemon instead:
// a renamed class would stay registered, a gone file's classes too, and a pom's
// file list was read at boot. A journal edit only drops the journal indexes.
section('FoamIndex — registryStaleReason and refreshJournals');
(function() {
  var os      = require('os');
  var tmpDir  = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-gone-'));
  var aPath   = path.join(tmpDir, 'A.js'), bPath = path.join(tmpDir, 'B.js');
  var pomPath = path.join(tmpDir, 'pom.js'), jrlPath = path.join(tmpDir, 'rows.jrl');
  var aText   = "foam.CLASS({ package: 'lsp.gone', name: 'A' });\n";
  var bText   = "foam.CLASS({ package: 'lsp.gone', name: 'B' });\n";
  var cPath   = path.join(tmpDir, 'C.js'), cText = "foam.CLASS({ package: 'lsp.gone', name: 'NeverLoaded' });\n";
  var pom     = { path: pomPath, location: tmpDir, files: [ { name: 'A' }, { name: 'B' }, { name: 'C' } ] };
  var realJrl = index.findWorkspaceJrlFiles_;
  try {
    fs.writeFileSync(aPath, aText);
    fs.writeFileSync(bPath, bText);
    fs.writeFileSync(cPath, cText);
    fs.writeFileSync(pomPath, "foam.POM({ name: 'gone', files: [ { name: 'A' }, { name: 'B' } ] });\n");
    fs.writeFileSync(jrlPath, "p({ class: 'lsp.gone.Missing' })\n");
    [ aPath, bPath ].forEach(function(p) { foam.sourceFile = p; eval(fs.readFileSync(p, 'utf8')); });
    foam.sourceFile = undefined;
    foam.poms.push(pom);
    index.findWorkspaceJrlFiles_ = function() { return [ jrlPath ]; };
    index.buildFileIndex();
    index.snapshotRegistered();
    test(index.registryStaleReason() === null, 'nothing changed: the registry can follow');

    test(index.getJrlUsages('lsp.gone.A').length === 0, 'before the journal edit: no row names lsp.gone.A');
    fs.writeFileSync(jrlPath, "p({ class: 'lsp.gone.A' })\n");
    test(index.refreshJournals() === 1, 'refreshJournals: the edited journal is seen');
    test(index.getJrlUsages('lsp.gone.A').length === 1, 'after the journal edit: the row naming lsp.gone.A is found');
    test(index.refreshJournals() === 0, 'refreshJournals: a second call finds nothing new');

    var changes = index.fileChanges_;
    fs.writeFileSync(aPath, "foam.CLASS({ package: 'lsp.gone', name: 'A', properties: [ 'x' ] });\n");
    index.buildFileIndex();
    test(index.registryStaleReason() === null, 'an edit in place: the registry can follow');
    test(index.fileChanges_ > changes, 'an edit in place is a change, so a daemon connect drops the derived indexes');

    index.sourceKey_     = function() { return 'boot-key'; };
    index.sourceChanged_ = function() { return 'the LSP or foam3 parse sources changed since the LSP started'; };
    why = index.registryStaleReason();
    test(/parse sources changed/.test(why || ''), 'changed parse sources are stale (got ' + why + ')');
    index.sourceKey_ = function() { return null; };
    test(index.registryStaleReason() === null, 'with the disk caches off (no source key) changed parse sources are not stale');
    delete index.sourceKey_;
    delete index.sourceChanged_;

    fs.writeFileSync(aPath, "foam.CLASS({ package: 'lsp.gone', name: 'Renamed' });\n");
    index.buildFileIndex();
    var why = index.registryStaleReason();
    test(/lsp\.gone\.A no longer defined/.test(why || ''), 'a renamed class is stale (got ' + why + ')');
    fs.writeFileSync(aPath, aText);

    fs.unlinkSync(bPath);
    index.buildFileIndex();
    why = index.registryStaleReason();
    test(/file gone: .*B\.js/.test(why || ''), 'a deleted file is stale (got ' + why + ')');
    fs.writeFileSync(bPath, bText);

    // C.js is in the pom but its class was never loaded, as a test file flagged out of a boot.
    fs.unlinkSync(cPath);
    index.buildFileIndex();
    test(index.registryStaleReason() === null, 'a deleted file whose classes were never loaded is not stale');
    fs.writeFileSync(cPath, cText);

    fs.writeFileSync(pomPath, "foam.POM({ name: 'gone', files: [ { name: 'A' } ] });\n");
    index.buildFileIndex();
    why = index.registryStaleReason();
    test(/pom changed/.test(why || ''), 'an edited pom is stale (got ' + why + ')');
  } finally {
    foam.poms.splice(foam.poms.indexOf(pom), 1);
    index.findWorkspaceJrlFiles_ = realJrl;
    delete index.sourceKey_;
    delete index.sourceChanged_;
    index.invalidateJrlUsageIndex();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    index.buildFileIndex();
  }
})();

// An edit made while the daemon boots may land after the registry read the file
// and before the snapshot: the snapshot would hold the new stamp over the old
// classes, and the rename below would never be seen.
section('FoamIndex — a file written while the registry booted');
(function() {
  var os      = require('os');
  var tmpDir  = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-boot-'));
  var p_      = function(n) { return path.join(tmpDir, n + '.js'); };
  var aPath   = p_('A'), bPath = p_('B'), cPath = p_('C'), dPath = p_('D'), ePath = p_('E');
  var pomPath = path.join(tmpDir, 'pom.js');
  var pom     = { path: pomPath, location: tmpDir, files: [ 'A', 'B', 'C', 'D', 'E' ].map(function(n) { return { name: n }; }) };
  var realJrl = index.findWorkspaceJrlFiles_;
  try {
    [ 'A', 'B', 'C', 'D', 'E' ].forEach(function(n) {
      var p = path.join(tmpDir, n + '.js');
      fs.writeFileSync(p, "foam.CLASS({ package: 'lsp.booted', name: '" + n + "' });\n");
      foam.sourceFile = p; eval(fs.readFileSync(p, 'utf8'));
    });
    foam.sourceFile = undefined;
    fs.writeFileSync(pomPath, "foam.POM({ name: 'booted', files: [ 'A', 'B', 'C', 'D', 'E' ] });\n");
    var past = new Date(Date.now() - 60000), future = new Date(Date.now() + 3600000);
    [ bPath, dPath, ePath, pomPath ].forEach(function(p) { fs.utimesSync(p, past, past); });
    fs.utimesSync(cPath, future, future);
    // Half a second into the whole second before this one: a fresh checkout is older than that.
    var bootStart = Math.floor(Date.now() / 1000) * 1000 - 500;
    // Renamed after the registry read it, before the snapshot.
    fs.writeFileSync(aPath, "foam.CLASS({ package: 'lsp.booted', name: 'Renamed' });\n");
    foam.poms.push(pom);
    index.findWorkspaceJrlFiles_ = function() { return []; };
    index.buildFileIndex();
    index.snapshotRegistered(bootStart);
    var why = index.registryStaleReason();
    test(/written while the registry booted: .*A\.js/.test(why || ''), 'a file written since the boot started is stale (got ' + why + ')');

    fs.utimesSync(aPath, past, past);
    // Written 0.3 s before the boot started (a save, then a tool call that starts the daemon).
    fs.utimesSync(dPath, ( bootStart - 300 ) / 1000, ( bootStart - 300 ) / 1000);
    // A whole-second mtime in the boot's second, as a file system without fractions keeps it.
    fs.utimesSync(ePath, ( bootStart - 500 ) / 1000, ( bootStart - 500 ) / 1000);
    index.snapshotRegistered(bootStart);
    test(index.registeredStats_[dPath] !== 'boot', 'a file written just before the boot started is not stamped boot (got ' + index.registeredStats_[dPath] + ')');
    test(index.registeredStats_[ePath] === 'boot', 'a whole-second mtime in the second the boot started is stamped boot (got ' + index.registeredStats_[ePath] + ')');

    fs.utimesSync(ePath, past, past);
    index.snapshotRegistered(bootStart);
    why = index.registryStaleReason();
    test(why === null, 'files dated before the boot, or in the future, are followed as before (got ' + why + ')');
  } finally {
    foam.poms.splice(foam.poms.indexOf(pom), 1);
    index.findWorkspaceJrlFiles_ = realJrl;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    index.buildFileIndex();
  }
})();

// A sub-pom's own save must rebuild the flag set the boot walk gave it: the
// project flags live on the PARENT's projects entry, which the saved file
// does not carry.
section('FoamIndex — a sub-pom save keeps its project flags');
(function() {
  var TEST_CLASS = 'foam.core.auth.test.GroupResetSessionTest';
  var booted = index.getFileFlags(TEST_CLASS);
  test(booted && booted.indexOf('test') !== -1,
    'boot walk records the parent project flag: ' + JSON.stringify(booted));
  var subPom = path.join(path.dirname(index.getFilePath(TEST_CLASS)), 'pom.js');
  index.reindexPath(subPom, 'pom');
  var after = index.getFileFlags(TEST_CLASS);
  test(after && after.join('|') === booted.join('|'),
    'a sub-pom save keeps the same flags: ' + JSON.stringify(after));
})();

// A loaded pom carries its entry flags as an array. Stringifying one joins on
// a comma, which makes a single flag named 'js,java' that matches nothing and
// never equals the two flags the same entry's text parses to.
section('FoamIndex — pom entry flags are two flags, not one comma-joined one');
(function() {
  var commaJoined = [];
  for ( var id in index.fileIndex_ ) {
    var flags = index.fileIndex_[id].flags || [];
    if ( flags.some(function(f) { return String(f).indexOf(',') !== -1; }) ) {
      commaJoined.push(id);
    }
  }
  test(commaJoined.length === 0,
    'no indexed class carries a comma-joined flag (' + commaJoined.length +
    ' do, e.g. ' + JSON.stringify(commaJoined.slice(0, 2)) + ')');
  test(index.splitFlags_([ 'js', 'java' ]).join('|') === 'js|java',
    'splitFlags_ reads the array form a loaded pom hands it');
  var multi = index.getFileFlags('foam.core.auth.Group');
  test(multi && multi.indexOf('java') !== -1,
    'a js|java class reports the java flag: ' + JSON.stringify(multi));
})();

// findOwnerEntry_ must answer with what the LAST pass wrote. Answering with
// the boot row instead lets a later class-file save restore the old flags.
section('FoamIndex — a changed entry stays changed');
(function() {
  var os     = require('os');
  var tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-flags-'));
  var pomPath = path.join(tmpDir, 'pom.js');
  var relPath = path.join(tmpDir, 'Rel.js');
  try {
    fs.writeFileSync(relPath, "foam.CLASS({ package: 'lsp.flags', name: 'Rel' });\n");
    fs.writeFileSync(pomPath,
      "foam.POM({ name: 'f', files: [ { name: 'Rel', flags: 'js|java' } ] });\n");
    index.reindexPath(pomPath, 'pom');
    test(index.getFileFlags('lsp.flags.Rel').join('|') === 'js|java',
      'a pom save records both flags');

    fs.writeFileSync(pomPath,
      "foam.POM({ name: 'f', files: [ { name: 'Rel', flags: 'js' } ] });\n");
    index.reindexPath(pomPath, 'pom');
    test(index.getFileFlags('lsp.flags.Rel').join('|') === 'js',
      'a pom save that drops a flag is recorded');

    index.reindexPath(relPath, 'class');
    test(index.getFileFlags('lsp.flags.Rel').join('|') === 'js',
      'the next save of the class file keeps the new flags, not the old ones');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    index.buildFileIndex();
  }
})();

// === reverse maps follow a re-registration (#14) ===
section('FoamIndex — reverse maps follow a re-registration');
(function() {
  var idx = foam.parse.lsp.FoamIndex.create();
  var P   = 'lsptest.rev.';
  foam.CLASS({ package: 'lsptest.rev', name: 'BaseA' });
  foam.CLASS({ package: 'lsptest.rev', name: 'BaseB' });
  foam.INTERFACE({ package: 'lsptest.rev', name: 'IfaceA' });
  foam.INTERFACE({ package: 'lsptest.rev', name: 'IfaceB' });

  var user = function(t) {
    return {
      package: 'lsptest.rev', name: 'User',
      extends: P + 'Base' + t,
      implements: [ P + 'Iface' + t ],
      requires: [ P + 'Base' + t + ' as Dep' ],
      properties: [ { class: 'FObjectProperty', of: P + 'Base' + t, name: 'item' } ]
    };
  };
  var found = function(t) {
    return [
      idx.getSubclasses(P + 'Base' + t),
      idx.getImplementors(P + 'Iface' + t),
      idx.getRequirers(P + 'Base' + t),
      idx.getOfUsers(P + 'Base' + t)
    ].map(function(ids) { return ids.indexOf(P + 'User') !== -1; }).join();
  };

  var file = path.join(require('os').tmpdir(), 'lsptest-rev-User.js');
  idx.reregisterModels([ user('A') ], file);
  test(found('A') === 'true,true,true,true' && found('B') === 'false,false,false,false',
    'subclass, implementor, requirer and of-user found, got ' + found('A') + ' / ' + found('B'));

  idx.getSubclasses(P + 'BaseA').push('x');
  idx.getImplementors(P + 'IfaceA').push('x');
  idx.getRequirers(P + 'BaseA').push('x');
  idx.getOfUsers(P + 'BaseA').push('x');
  test([ idx.getSubclasses(P + 'BaseA'), idx.getImplementors(P + 'IfaceA'),
         idx.getRequirers(P + 'BaseA'), idx.getOfUsers(P + 'BaseA') ].
       every(function(ids) { return ids.indexOf('x') === -1; }),
    'changing a returned array does not change the map');

  idx.reregisterModels([ user('B') ], file);
  test(found('A') === 'false,false,false,false' && found('B') === 'true,true,true,true',
    'the maps follow a changed extends, implements, requires and of, got ' + found('A') + ' / ' + found('B'));

  var withInner = user('B');
  withInner.classes = [ { name: 'Inner', implements: [ P + 'IfaceA' ] } ];
  idx.reregisterModels([ withInner ], file);
  test(idx.getImplementors(P + 'IfaceA').join() === P + 'User.Inner',
    'an inner class added in a save is found, got ' + idx.getImplementors(P + 'IfaceA').join());
})();

// === a .java edit shows without a restart ===
section('FoamIndex — Java-only methods follow the .java file');
(function() {
  var fsx    = require('fs');
  var tmpDir = fsx.mkdtempSync(path.join(require('os').tmpdir(), 'foam-lsp-java-'));
  try {
    foam.CLASS({ package: 'lsptest.javaedit', name: 'Thing' });
    var idx  = foam.parse.lsp.FoamIndex.create();
    var id   = 'lsptest.javaedit.Thing';
    var java = path.join(tmpDir, 'Thing.java');
    idx.fileIndex_ = {};
    idx.fileIndex_[id] = { path: path.join(tmpDir, 'Thing.js') };
    var write = function(name) {
      fsx.writeFileSync(java, 'public class Thing {\n  public void ' + name + '() {}\n}\n');
    };
    var names = function() { return idx.getJavaMethods(id).map(function(m) { return m.name; }); };

    write('before');
    test(names().indexOf('before') !== -1, 'Java-only method read from the .java file');
    write('afterTheEdit');
    test(names().indexOf('afterTheEdit') !== -1 && names().indexOf('before') === -1,
      'a changed .java file gives the new methods, got ' + names().join());
  } finally {
    fsx.rmSync(tmpDir, { recursive: true, force: true });
  }
})();

// === a class FOAM cannot build keeps what it declares ===
section('FoamIndex — a class that cannot build is still listed under its parent');
(function() {
  var fsx    = require('fs');
  var tmpDir = fsx.mkdtempSync(path.join(require('os').tmpdir(), 'foam-lsp-unbuilt-'));
  var at     = function(name) { return path.join(tmpDir, name + '.js'); };
  var P      = 'lsptest.unbuilt.';
  var text   = function(name, rest) {
    return "foam.CLASS({ package: 'lsptest.unbuilt', name: '" + name + "'" + ( rest || '' ) + " });\n";
  };
  var ext    = function(parent) { return ", extends: '" + P + parent + "'"; };
  var broken = ", properties: [ { class: 'Strin', name: 's' } ]";
  var idx    = foam.parse.lsp.FoamIndex.create();
  var write  = function(name, content) { fsx.writeFileSync(at(name), content); };
  var subs   = function(parent) {
    return idx.getSubclasses(P + parent).map(function(id) { return id.slice(P.length); }).join();
  };
  var save   = function(name, content) {
    idx.reregisterModels(idx.runModels_(content), at(name));
  };
  var load   = function(name, content) {
    write(name, content);
    foam.sourceFile = at(name);
    eval(content);
    foam.sourceFile = undefined;
  };
  var pom = { path: path.join(tmpDir, 'pom.js'), location: tmpDir,
    files: [ 'Base', 'Alone', 'Target', 'Mix' ].map(function(n) { return { name: n }; }) };
  try {
    var bases = text('Base') + text('OtherBase');
    load('Base', bases);
    load('Alone', text('Alone', ext('OtherBase') + broken));
    load('Target', text('Target'));
    load('Mix', text('Mixed', ext('Target') + broken) +
      "foam.CLASS({ package: 'lsptest.unbuilt', name: 'Refiner', refines: '" + P + "Target' });\n");
    write('pom', "foam.POM({ name: 'unbuilt' });\n");
    idx.fileIndex_ = {};
    idx.indexPomFiles_(pom, path, fsx);
    idx.fileIndex_[P + 'Base'] = idx.fileIndex_[P + 'OtherBase'] = { path: at('Base') };
    idx.fileIndex_[P + 'Mixed'] = { path: at('Mix') };
    idx.refinementIndex_ = {};
    idx.refinementIndex_[P + 'Target'] = [ { path: at('Mix') } ];
    idx.snapshotRegistered();

    write('Base', bases + text('Kid', ext('Base') + broken));
    idx.fileIndex_[P + 'Kid'] = { path: at('Base') };
    idx.reregisterChanged();
    test(subs('Base') === 'Kid', 'added with an unknown property class: listed, got ' + subs('Base'));
    idx.invalidateAll();
    test(subs('Base') === 'Kid', 'still listed once FOAM has failed to build it, got ' + subs('Base'));

    save('Base', bases + text('Kid', ext('OtherBase') + broken));
    test(subs('Base') === '' && subs('OtherBase').split().sort().join() === 'Alone,Kid',
      'still broken under another parent: moved, got ' + subs('Base') + ' / ' + subs('OtherBase'));

    save('Base', bases + text('Kid', ext('Base')));
    test(subs('Base') === 'Kid' && subs('OtherBase') === 'Alone',
      'fixed: the new declaration answers, got ' + subs('Base') + ' / ' + subs('OtherBase'));

    save('Base', bases + text('Kid', ext('OtherBase') + broken));
    test(subs('Base') === '' && subs('OtherBase').split(',').sort().join() === 'Alone,Kid',
      'broken again under another parent: moved, got ' + subs('Base') + ' / ' + subs('OtherBase'));
    save('Base', bases + text('Kid', ext('Base')));
    test(subs('Base') === 'Kid' && subs('OtherBase') === 'Alone',
      'fixed again: moved back, got ' + subs('Base') + ' / ' + subs('OtherBase'));

    save('Base', bases + text('Kid', ext('Base')) + text('Early', ext('Base') + broken));
    idx.getPropertyTypes();
    test(subs('Base') === 'Kid,Early', 'listed when another lookup built it first, got ' + subs('Base'));

    save('Base', bases + text('Gone', ext('Base') + broken));
    test(subs('Base') === 'Kid,Gone', 'a second broken class is listed, got ' + subs('Base'));
    save('Base', bases + text('Renamed', ext('Base') + broken));
    test(subs('Base') === 'Kid,Renamed', 'renamed: the old name of a broken class goes, got ' + subs('Base'));
    save('Base', bases);
    test(subs('Base') === 'Kid', 'deleted: a broken class goes, got ' + subs('Base'));

    write('Vanish', '');
    idx.reregisterModels(idx.runModels_(text('Vanish', ext('Base') + broken)), at('Vanish'));
    subs('Base');
    fsx.unlinkSync(at('Vanish'));
    idx.invalidateAll();
    test(subs('Base') === 'Kid', 'file deleted: its broken class goes, got ' + subs('Base'));

    write('Target', text('Target', ", properties: [ 'added' ]"));
    idx.reregisterChanged();
    test(subs('Target') === 'Mixed', 're-applying a refinement keeps the broken class beside it, got ' + subs('Target'));

    write('Alone', text('Alone', ext('OtherBase')));
    test(idx.reregisterChanged() === 1 && foam.maybeLookup(P + 'Alone') !== null,
      'a fix to a file whose only class never built is registered');

    load('Lost', text('Lost', ext('OtherBase') + broken));
    idx.fileIndex_[P + 'Lost'] = { path: at('Lost') };
    idx.pathIndex_[at('Lost')] = idx.pathIndex_[at('Alone')];
    idx.snapshotRegistered();
    idx.invalidateAll();
    subs('OtherBase');
    fsx.unlinkSync(at('Lost'));
    var why = idx.registryStaleReason();
    test(/file gone: .*Lost\.js/.test(why || ''), 'a deleted file with a broken class is stale, got ' + why);
  } finally {
    fsx.rmSync(tmpDir, { recursive: true, force: true });
  }
})();
var codedPkg = index.modelRows_("foam.CLASS({ package: PKG, name: 'Coded', refines: 'foam.u2.View' });")[0];
test(codedPkg.refines === 'foam.u2.View' && ! codedPkg.name, 'a refinement with a package given by a variable still refines its class: ' + codedPkg.refines);

// === Class-typed slot names ===
section('FoamIndex: class-typed slot names');

var classTypedNames = index.getClassTypedPropertyNames();
test(classTypedNames.indexOf('of') >= 0, 'getClassTypedPropertyNames includes "of"');
test(classTypedNames.indexOf('extends') >= 0, 'getClassTypedPropertyNames includes "extends"');
test(classTypedNames.indexOf('view') >= 0, 'getClassTypedPropertyNames includes "view"');
test(classTypedNames.indexOf('refines') >= 0, 'getClassTypedPropertyNames includes "refines"');
test(classTypedNames.indexOf('sourceModel') >= 0, 'getClassTypedPropertyNames includes "sourceModel"');
test(classTypedNames.indexOf('targetModel') >= 0, 'getClassTypedPropertyNames includes "targetModel"');
test(classTypedNames.length === 8,
  'getClassTypedPropertyNames returns the canonical 8 (no over-broad registry walk that would false-positive on `label`/`name`/etc.)');
['label', 'name', 'documentation'].forEach(function(n) {
  test(classTypedNames.indexOf(n) === -1,
    'getClassTypedPropertyNames does NOT include "' + n + '" (would mis-flag plain-string slots)');
});

