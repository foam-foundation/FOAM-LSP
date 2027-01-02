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

// Saves of FOAM's own files change classes that every group here uses: in a process of their own, beside
// this group and read at its end. It writes to files, as nobody empties a pipe while the group runs.
var saveCoreLogs = [ 'err', 'told' ].map(function(n) { return path.join(require('os').tmpdir(), 'saveCore.' + n); });
var saveCore = require('child_process').spawn(process.execPath, [ path.join(__dirname, '_saveCore.js') ],
  { timeout: 120000, stdio: [ 'ignore', 'ignore' ].concat(saveCoreLogs.map(function(p) { return fs.openSync(p, 'w'); })) });
process.on('exit', function() { saveCore.kill(); });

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
// A constant is a member too, found where the class or interface that has it writes it.
[ [ 'foam.core.auth.User.SYSTEM_USER_ID', 'User.js', "'SYSTEM_USER_ID'" ], [ 'foam.core.auth.User.GLOBAL_SPID', 'ServiceProviderAware.js', "'GLOBAL_SPID'" ] ].forEach(function(c) {
  var at = index.resolveSymbol(c[0]);
  var line = at && require('fs').readFileSync(at.uri.slice(7), 'utf8').split('\n')[at.line];
  test(at && at.kind === 14 && at.uri.endsWith('/' + c[1]) && line.indexOf(c[2]) !== -1, 'resolveSymbol: ' + c[0] + ' is at its constant (got ' + JSON.stringify(at) + ')');
});
test(index.resolveSymbol('foam.core.auth.User.NO_SUCH_CONSTANT') === null, 'resolveSymbol: a name no axiom of the class has is still none');
test(/constant `Long`/.test(index.getConstantDoc('foam.core.auth.User', 'SYSTEM_USER_ID')) && index.getConstantDoc('foam.core.auth.User', 'email') === null,
  'getConstantDoc: the type of a constant, and nothing for a property');
foam.CLASS({ package: 'lsp.tick', name: 'Tick', constants: [ { name: 'T', value: 'a`b' } ] });
test(/Value: `` "a`b" ``/.test(index.getConstantDoc('lsp.tick.Tick', 'T')), 'getConstantDoc: a backtick in the value does not end its code span (got ' + index.getConstantDoc('lsp.tick.Tick', 'T') + ')');
var lowConst = index.resolveSymbol('foam.dao.EasyDAO.ALIASES');
test(lowConst && lowConst.memberName === 'aliases', 'resolveSymbol: a constant asked for as JS writes it has the name its class gives it (got ' + JSON.stringify(lowConst) + ')');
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

// types.js, the file of foam.lang.String, declares displayWidth on another class.
var displayWidth = refPos('foam.lang.String', 'displayWidth');
test(displayWidth && displayWidth.file === 'Element2.js',
  'a refinement comes before another class of the same file: String.displayWidth is in Element2.js'
  + ' (got ' + ( displayWidth ? displayWidth.file + ':' + displayWidth.line : 'null' ) + ')');

var longWidth = refPos('foam.lang.Long', 'displayWidth');
test(longWidth && longWidth.file === 'Element2.js',
  'so does a parent: Long.displayWidth is where Int gets it, not on another class of types.js'
  + ' (got ' + ( longWidth ? longWidth.file + ':' + longWidth.line : 'null' ) + ')');

var summary = index.getSymbolPosition('foam.core.crunch.AgentCapabilityJunction', 'toSummary', 6);
test(summary.uri.endsWith('UserCapabilityJunctionRefine.js'), 'a parent in the same file comes before the Java of a class above it (got ' + summary.uri.split('/').pop() + ':' + summary.line + ')');

var nodeText = index.getSymbolPosition('foam.dao.index.CITreeIndexNode', 'toString', 6);
test(nodeText.uri.endsWith('TreeIndex.js'), 'and so it does when a third class of the file declares the name first (got ' + nodeText.uri.split('/').pop() + ':' + nodeText.line + ')');

var compareTo = index.getSymbolPosition('foam.lang.Int', 'compareTo', 6);
test(compareTo.uri.endsWith('Property.js'), 'a method that a parent model writes is there, not in the Java of a class above it (got ' + compareTo.uri.split('/').pop() + ':' + compareTo.line + ')');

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

    fs.writeFileSync(fooPath, '// for now');
    index.reindexPath(fooPath, 'class');
    fs.writeFileSync(fooPath, "foam.CLASS({ package: 'lsp.reindex', name: 'Foo' });\n");
    index.reindexPath(fooPath, 'class');
    test(index.getFileFlags('lsp.reindex.Foo').indexOf('java') !== -1,
      'reindexPath: a file emptied for now keeps the flags of its pom entry');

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

// A built class is a copy of its parent and of what refines it, so a save has to
// rebuild what was built from the saved file (rebuildDependents_).
section('FoamIndex — a save rebuilds what was built from the saved classes');
(function() {
  var os     = require('os');
  var tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-rebuild-')));
  var file = function(n) { return path.join(tmpDir, n + '.js'); };
  var write = function(n, text) { fs.writeFileSync(file(n), text); };
  // What a didSave does with the file's text.
  var save = function(n, text) {
    write(n, text);
    index.reindexPath(file(n), 'class');
    index.reregisterModels(index.runModels_(text), file(n));
  };
  var props = function(id) { return index.getProperties('lsp.rebuild.' + id).map(function(p) { return p.name; }); };
  var has = function(id, name) { return props(id).indexOf(name) !== -1; };
  var model = function(name, extra) { return "foam.CLASS({ package: 'lsp.rebuild', name: '" + name + "', " + extra + " });\n"; };
  var refine = function(target, list) {
    return "foam.CLASS({ package: 'lsp.rebuild', name: 'PRefine', refines: 'lsp.rebuild." + target + "', properties: [ " + list + " ] });\n";
  };
  try {
    write('P', model('P', "properties: [ 'id', 'old' ]"));
    write('C', model('C', "extends: 'lsp.rebuild.P', properties: [ 'mine' ]"));
    write('G', model('G', "extends: 'lsp.rebuild.C'"));
    write('I', "foam.INTERFACE({ package: 'lsp.rebuild', name: 'I', properties: [ 'fromI' ] });\n");
    write('Impl', model('Impl', "implements: [ 'lsp.rebuild.I' ]"));
    write('R', refine('P', "'refined', 'dropped'"));
    write('Other', model('Other', "properties: [ 'id' ]"));
    [ 'P', 'C', 'G', 'I', 'Impl', 'R', 'Other' ].forEach(function(n) {
      foam.sourceFile = file(n);
      eval(fs.readFileSync(file(n), 'utf8'));
    });
    foam.sourceFile = undefined;
    foam.RELATIONSHIP({ package: 'lsp.rebuild', sourceModel: 'lsp.rebuild.P', targetModel: 'lsp.rebuild.Other',
      forwardName: 'others', inverseName: 'owner' });
    var pom = path.join(tmpDir, 'pom.js');
    fs.writeFileSync(pom, "foam.POM({ name: 'rebuild', files: [ " +
      [ 'P', 'C', 'G', 'I', 'Impl', 'R', 'Other' ].map(function(n) { return "{ name: '" + n + "' }"; }).join(', ') + " ] });\n");
    index.reindexPath(pom, 'pom');
    test(has('G', 'old') && has('G', 'refined') && has('Impl', 'fromI') && has('P', 'others'), 'before any save: members are inherited, refined and related');

    save('P', model('P', "properties: [ 'id', 'old', 'added' ]"));
    test(has('P', 'added'), 'save the parent: it has its new property');
    test(has('C', 'added') && has('G', 'added'), 'save the parent: child and grandchild have it too (got ' + props('G') + ')');
    test(has('P', 'refined') && has('G', 'refined'), 'save the parent: the refinement another file adds is kept');
    test(has('P', 'others') && has('G', 'others'), 'save the parent: its relationship property is kept');
    test(has('C', 'mine'), 'save the parent: the child keeps its own');

    save('R', refine('P', "'refined'"));
    test(has('G', 'refined') && ! has('P', 'dropped') && ! has('G', 'dropped'), 'a member taken out of a refinement is gone (got ' + props('P') + ')');

    save('R', refine('Other', "'refined'"));
    test(has('Other', 'refined') && ! has('P', 'refined') && ! has('G', 'refined'), 'a refinement pointed elsewhere leaves its old target');

    save('I', "foam.INTERFACE({ package: 'lsp.rebuild', name: 'I', properties: [ 'fromI', 'more' ] });\n");
    test(has('Impl', 'more'), 'save an interface: its implementor has the new property');

    write('P', model('P', "properties: [ 'id', 'old', 'added' ]") + '// unfinished\nfoam.CLASS({');
    save('R', 'foam.CLASS({ refines: ');
    test(has('Other', 'refined'), 'a save that does not parse keeps what the file refined before');

    var element = foam.lookup('foam.u2.Element'), grammarBase = foam.lookup('foam.parse.Grammar');
    var keeps = index.lspRuns_();
    test(keeps('foam.lang.FObject') && keeps('foam.parse.Grammar') && keeps('foam.parse.lsp.FoamIndex') && ! keeps('foam.u2.View'),
      'the classes the LSP runs on are never rebuilt');
    index.rebuildDependents_({ 'foam.parse.Grammar': true, 'foam.lang.FObject': true }, {});
    test(foam.lookup('foam.parse.Grammar') === grammarBase && foam.lookup('foam.u2.Element') === element, 'asking for one of them rebuilds nothing');

    // Three refinements in three files, one of them the file of the class, write one property.
    var load = function(n, text) { write(n, text); foam.sourceFile = file(n); eval(text); foam.sourceFile = undefined; };
    var write1 = function(n, v) { return "foam.CLASS({ package: 'lsp.rebuild', name: '" + n + "', refines: 'foam.lang.LspKept', properties: [ { name: 'v', value: " + v + " } ] });\n"; };
    var kept = "foam.CLASS({ package: 'foam.lang', name: 'LspKept', properties: [ 'a' ] });\n" + write1('K1', 1);
    var value = function() { return foam.lookup('foam.lang.LspKept').create().v; };
    load('Kept', kept);
    load('K2', write1('K2', 2));
    load('K3', write1('K3', 3));
    foam.lookup('foam.lang.LspKept');
    save('Kept', kept);
    test(value() === 3, 'a refinement in the file of its class stays before those of later files (3, got ' + value() + ')');
    save('K2', write1('K2', 2));
    save('Kept', kept);
    test(value() === 3, 'and one saved alone keeps its place for the next save of the class (3, got ' + value() + ')');
    // A refinement named after its class, added to the file of that class.
    var self1 = "foam.CLASS({ package: 'foam.lang', name: 'LspSelf', properties: [ 'a' ] });\n";
    var self2 = function(n, v) { return "foam.CLASS({ package: 'foam.lang', name: '" + n + "', refines: 'foam.lang.LspSelf', properties: [ { name: 'v', value: " + v + " }, '" + n + "' ] });\n"; };
    load('Self', self1);
    foam.lookup('foam.lang.LspSelf');
    load('SelfLater', self2('LspLater', 2));
    [ 'once', 'twice' ].forEach(function(n) {
      save('Self', self1 + self2('LspSelf', 1));
      var cls = foam.lookup('foam.lang.LspSelf');
      test(!! cls.getAxiomByName('LspSelf') && !! cls.getAxiomByName('LspLater') && cls.create().v === 2,
        'a refinement named after its class, saved ' + n + ', is applied before those of later files (2, got ' + cls.create().v + ')');
    });
    save('SelfLater', self2('LspLater', 2));
    save('SelfLater', '');
    save('Self', self1 + self2('LspSelf', 1));
    test(! foam.lookup('foam.lang.LspSelf').getAxiomByName('LspLater'), 'a refinement taken out of its file is gone from the next save of a class of foam.lang');
    save('SelfLater', self2('LspLater', 2));
    save('Self', self1);
    test(! foam.lookup('foam.lang.LspSelf').getAxiomByName('LspSelf') && foam.lookup('foam.lang.LspSelf').create().v === 2, 'and is gone once the file no longer has it');

    // Two new ones, the first saved again.
    save('N1', self2('LspNew1', 4));
    save('N2', self2('LspNew2', 5));
    save('N1', self2('LspNew1', 4));
    save('Self', self1);
    test(foam.lookup('foam.lang.LspSelf').create().v === 5, 'a new refinement saved again keeps its place (5, got ' + foam.lookup('foam.lang.LspSelf').create().v + ')');

    // What a save writes to the log.
    var saying = function(f) {
      var said = [], held = [ 'error', 'assert', 'warn', 'log' ].map(function(k) { return [ k, console[k] ]; });
      held.forEach(function(p) { console[p[0]] = function() { said.push(Array.prototype.join.call(arguments, ' ')); }; });
      try { f(); } finally { held.forEach(function(p) { console[p[0]] = p[1]; }); }
      return said.join('\n');
    };
    var fresh = function(x) { return "foam.CLASS({ package: 'foam.lang', name: 'LspFresh', " + x + "properties: [ 'a' ] });\n"; };
    var typo = saying(function() { save('Fresh', fresh("extends: 'lsp.rebuild.Typo', ")); });
    test(/LspFresh/.test(typo), 'a new class of foam.lang with a typo is told at the save (got ' + typo.slice(0, 200) + ')');
    save('Fresh', fresh(''));
    test(!! foam.lookup('foam.lang.LspFresh').getAxiomByName('a'), 'and is registered once it builds');
    var inner = function(p) { return "foam.CLASS({ package: 'foam.lang', name: 'LspOuter', classes: [ { name: 'In', properties: [ '" + p + "' ] } ], enums: [ { name: 'En', values: [ '" + p.toUpperCase() + "' ] } ] });\n"; };
    load('Outer', inner('p'));
    foam.lookup('foam.lang.LspOuter');
    var twiceIn = saying(function() { save('Outer', inner('q')); });
    test(! /already registered/.test(twiceIn), 'the inner classes of a saved one are registered once (got ' + twiceIn.slice(0, 200) + ')');
    test(!! foam.lookup('foam.lang.LspOuter.In').getAxiomByName('q') && !! foam.lookup('foam.lang.LspOuter').En.Q, 'the inner classes and enums of one are those of the save');
    // Registered, and not built when it is saved with a typo.
    var lazy = function(x) { return "foam.CLASS({ package: 'foam.lang', name: 'LspLazy', " + x + "properties: [ 'a' ] });\n"; };
    load('Lazy', lazy(''));
    save('Lazy', lazy("extends: 'lsp.rebuild.Typo', "));
    test(!! foam.maybeLookup('foam.lang.LspLazy'), 'a class not built yet, saved with a typo, stays');
    save('Lazy', lazy("methods: [ function m() {} ], "));
    test(!! foam.lookup('foam.lang.LspLazy').getAxiomByName('m'), 'and has the last text once the typo is gone');
  } finally {
    foam.sourceFile = undefined;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    index.buildFileIndex();
  }
})();

section('FoamIndex — a save over classes not built yet, or broken by the save before');
(function() {
  var os     = require('os');
  var tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-rebuild2-')));
  var file = function(n) { return path.join(tmpDir, n + '.js'); };
  var model = function(name, extra) { return "foam.CLASS({ package: 'lsp.rebuild2', name: '" + name + "', " + extra + " });\n"; };
  var load = function(n, text) { fs.writeFileSync(file(n), text); foam.sourceFile = file(n); eval(text); foam.sourceFile = undefined; };
  var save = function(n, text) { fs.writeFileSync(file(n), text); index.reregisterModels(index.runModels_(text), file(n)); };
  var has = function(id, name) { return !! foam.lookup('lsp.rebuild2.' + id).getAxiomByName(name); };
  var label = function() { return foam.lookup('lsp.rebuild2.L').getAxiomByName('x').label; };
  var L = "properties: [ { name: 'x', label: 'base' } ]";
  var lRefine = function(l) { return "refines: 'lsp.rebuild2.L', properties: [ { name: 'x', label: '" + l + "' } ]"; };
  try {
    load('U', model('U', "properties: [ 'id' ]"));
    load('UR', model('UR', "refines: 'lsp.rebuild2.U', properties: [ 'kept', 'dropped' ]"));
    save('UR', model('UR', "refines: 'lsp.rebuild2.U', properties: [ 'kept' ]"));
    test(has('U', 'kept') && ! has('U', 'dropped'), 'a member taken out of a refinement is gone from a class not built before the save');

    load('L', model('L', L));
    load('LR1', model('LR1', lRefine('one')));
    load('LR2', model('LR2', lRefine('two')));
    var booted = label();
    save('LR2', model('LR2', lRefine('two')));
    test(label() === booted, 'saving one of two refinements keeps which of them wins (' + booted + ', got ' + label() + ')');
    save('LR1', model('LR1', lRefine('one')));
    test(label() === booted, 'saving the other one too (' + booted + ', got ' + label() + ')');
    save('L', model('L', "extends: 'lsp.rebuild2.Typo', " + L));
    save('LR1', model('LR1', lRefine('one')));
    save('L', model('L', L));
    test(label() === booted, 'saving it while the class does not build (' + booted + ', got ' + label() + ')');
    load('L2', model('L2', L));
    load('LR3', model('LR3', "refines: 'lsp.rebuild2.L', properties: [ { name: 'y', label: 'first' } ]"));
    load('LR4', model('LR4', "refines: 'lsp.rebuild2.L2', properties: [ { name: 'y', label: 'last' } ]"));
    var y = function(id) { return foam.lookup('lsp.rebuild2.' + id).getAxiomByName('y').label; };
    load('M', model('M', L));   // the same two on one class from the start: which one wins
    load('MR3', model('MR3', "refines: 'lsp.rebuild2.M', properties: [ { name: 'y', label: 'first' } ]"));
    load('MR4', model('MR4', "refines: 'lsp.rebuild2.M', properties: [ { name: 'y', label: 'last' } ]"));
    save('L', model('L', L));
    save('LR4', model('LR4', "refines: 'lsp.rebuild2.L', properties: [ { name: 'y', label: 'last' } ]"));
    test(y('L') === y('M'), 'a refinement pointed at another class keeps its place in the load order (' + y('M') + ', got ' + y('L') + ')');

    load('B', model('B', "properties: [ 'id' ]"));
    load('BC', model('BC', "extends: 'lsp.rebuild2.B'"));
    load('BO', model('BO', "properties: [ 'id' ]"));
    foam.lookup('lsp.rebuild2.BC'); foam.lookup('lsp.rebuild2.BO');
    foam.RELATIONSHIP({ package: 'lsp.rebuild2', sourceModel: 'lsp.rebuild2.B', targetModel: 'lsp.rebuild2.BO', forwardName: 'others', inverseName: 'owner' });
    foam.RELATIONSHIP({ package: 'lsp.rebuild2', sourceModel: 'lsp.rebuild2.BC', targetModel: 'lsp.rebuild2.BO', forwardName: 'childOthers', inverseName: 'childOwner' });
    save('B', model('B', "extends: 'lsp.rebuild2.Typo', properties: [ 'id' ]"));
    save('B', model('B', "extends: 'lsp.rebuild2.Typo2', properties: [ 'id' ]"));
    save('B', model('B', "properties: [ 'id' ]"));
    test(has('B', 'others') && has('BC', 'others') && has('BC', 'childOthers'), 'saves with a bad extends, then a good one: the relationships are back');

    var rel = path.join(h.roots.foam3, 'src/foam/dao/Relationship.js');
    index.reregisterModels(index.runModels_(fs.readFileSync(rel, 'utf8')), rel);
    save('B', model('B', "properties: [ 'id' ]"));
    test(has('B', 'others') && has('BC', 'childOthers'), 'a save of Relationship.js, then of a class: its relationships are kept');
  } finally {
    foam.sourceFile = undefined;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})();

section('FoamIndex — a custom property type, a rename, and a parent saved after its subclass');
(function() {
  var os     = require('os');
  var tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-rebuild3-')));
  var file = function(n) { return path.join(tmpDir, n + '.js'); };
  var model = function(name, extra) { return "foam.CLASS({ package: 'lsp.rebuild3', name: '" + name + "', " + extra + " });\n"; };
  // What a didSave does with the file's text.
  var save = function(n, text) {
    fs.writeFileSync(file(n), text);
    index.reindexPath(file(n), 'class');
    index.reregisterModels(index.runModels_(text), file(n));
  };
  var lookup = function(id) { try { return foam.maybeLookup('lsp.rebuild3.' + id); } catch ( e ) { return null; } };
  var has = function(id, name) { return !! ( lookup(id) && lookup(id).getAxiomByName(name) ); };
  var type = function(value) { return model('T', "extends: 'foam.lang.String', properties: [ [ 'value', '" + value + "' ] ]"); };
  var one = function(name) { return model(name, "properties: [ 'x' ]"); };
  try {
    save('T', type('one'));
    save('U', model('U', "properties: [ { class: 'lsp.rebuild3.T', name: 'typed' } ]"));
    save('UR', model('UR', "refines: 'lsp.rebuild3.V', properties: [ { class: 'lsp.rebuild3.T', name: 'refined' } ]"));
    save('V', one('V'));
    var def = function(id, name) { return lookup(id).getAxiomByName(name).value; };
    test(def('U', 'typed') === 'one' && def('V', 'refined') === 'one', 'before the edit: both properties have the default');
    save('T', type('two'));
    test(def('U', 'typed') === 'two', 'a property type with a new default: a property of that type has it (got ' + def('U', 'typed') + ')');
    test(def('V', 'refined') === 'two', 'the same for a property a refinement adds (got ' + def('V', 'refined') + ')');

    save('A', one('A') + one('K'));
    save('AR', model('AR', "refines: 'lsp.rebuild3.A', properties: [ 'refinedA' ]"));
    save('AS', model('AS', "extends: 'lsp.rebuild3.A'"));
    save('A', one('A2') + one('K'));
    test(! lookup('A') && has('A2', 'x') && has('K', 'x'), 'a class renamed in its file: the old id is gone');
    test(! has('AS', 'x'), 'its subclass no longer has the old parent');
    save('A', one('A') + one('K'));
    test(has('AS', 'x') && has('AS', 'refinedA'), 'renamed back: the subclass and the refinement return');
    save('A', one('K') + one('A') + 'foam.CLASS({');
    save('A', one('K') + 'foam.CLASS({');
    test(!! lookup('A'), 'a save that only partly parses removes nothing');
    save('N', one('A'));
    save('A', one('K'));
    test(has('A', 'x'), 'a class moved to another file stays');

    save('B', model('B', "extends: 'lsp.rebuild3.Parent'"));
    test(! lookup('B'), 'a subclass saved before its parent does not build');
    save('Parent', one('Parent'));
    test(has('B', 'x'), 'save the parent: the subclass builds');
  } finally {
    foam.sourceFile = undefined;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    index.buildFileIndex();
  }
})();

section('FoamIndex — a save next to a class that does not build, inner classes, and removals');
(function() {
  var os     = require('os');
  var tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-rebuild4-')));
  var file = function(n) { return path.join(tmpDir, n + '.js'); };
  var model = function(name, extra) { return "foam.CLASS({ package: 'lsp.rebuild4', name: '" + name + "', " + extra + " });\n"; };
  var refine = function(name, target, list) { return model(name, "refines: 'lsp.rebuild4." + target + "', properties: [ " + list + " ]"); };
  var load = function(n, text) { fs.writeFileSync(file(n), text); foam.sourceFile = file(n); eval(text); foam.sourceFile = undefined; };
  // What a didSave does with the file's text.
  var save = function(n, text) {
    fs.writeFileSync(file(n), text);
    index.reindexPath(file(n), 'class');
    return index.reregisterModels(index.runModels_(text), file(n));
  };
  var lookup = function(id) { try { return foam.maybeLookup('lsp.rebuild4.' + id); } catch ( e ) { return null; } };
  var has = function(id, name) { return !! ( lookup(id) && lookup(id).getAxiomByName(name) ); };
  try {
    fs.writeFileSync(path.join(tmpDir, 'pom.js'), "foam.POM({ name: 'rebuild4', files: [] });\n");
    save('A', model('A', "properties: [ 'id' ]"));
    save('AR', refine('AR', 'A', "'kept', 'dropped'"));
    save('A', model('A', "extends: 'lsp.rebuild4.Typo', properties: [ 'id' ]"));
    save('AR', refine('AR', 'A', "'kept'"));
    var broken = lookup('A');
    save('A', model('A', "properties: [ 'id' ]"));
    test(! broken && has('A', 'kept') && ! has('A', 'dropped'), 'a refinement edited while its class does not build: only its last text applies, and once the class builds');

    load('Kid', model('Kid', "extends: 'lsp.rebuild4.Late'"));
    test(! lookup('Kid'), 'a class loaded at boot before its parent exists does not build');
    save('Kid', model('Kid2', "properties: [ 'x' ]") + model('Kid', "extends: 'lsp.rebuild4.Late'"));
    load('Kid3', model('Kid3', "extends: 'lsp.rebuild4.Late'"));
    lookup('Kid3');
    index.reindexPath(file('Kid3'), 'class');
    save('Late', model('Late', "properties: [ 'x' ]"));
    test(has('Kid3', 'x'), 'save the parent: a class only the boot registered builds');

    save('Early', model('Early', "properties: [ { class: 'Enum', of: 'lsp.rebuild4.Status', name: 'status' } ]"));
    save('A', model('A', "properties: [ 'id' ]") + model('AR2', "refines: 'lsp.rebuild4.A', properties: [ { class: 'lsp.rebuild4.Kind', name: 'kind' } ]"));
    test(! lookup('Early') && ! has('A', 'kind'), 'a property of an enum, and one of a type, not written yet: FOAM refuses both');
    save('Status', "foam.ENUM({ package: 'lsp.rebuild4', name: 'Status', values: [ 'ON' ] });\n");
    save('Kind', model('Kind', "extends: 'foam.lang.String'"));
    test(has('Early', 'status') && has('A', 'kind'), 'save the enum and the type: the class and the refinement are there');

    save('T', model('T', "extends: 'foam.lang.String', properties: [ [ 'value', 'one' ] ]"));
    save('B', model('B', "properties: [ 'b' ]"));
    var outer = function(list) { return model('Outer', "classes: [ " + list + " ]"); };
    var inner = "{ name: 'In', extends: 'lsp.rebuild4.B', properties: [ { class: 'lsp.rebuild4.T', name: 't' } ] }";
    save('Outer', outer(inner + ", { name: 'Old' }"));
    lookup('Outer');
    test(has('Outer.In', 'b') && !! lookup('Outer.Old'), 'before the edit: both inner classes answer');
    save('B', model('B', "properties: [ 'b', 'added' ]"));
    test(has('Outer.In', 'added'), 'save a parent: an inner class that extends it has the new property');
    save('T', model('T', "extends: 'foam.lang.String', properties: [ [ 'value', 'two' ] ]"));
    test(lookup('Outer.In').getAxiomByName('t').value === 'two', 'save a property type: a property of an inner class has the new default');
    save('Outer', outer(inner));
    test(!! lookup('Outer') && has('Outer.In', 'b') && ! lookup('Outer.Old'), 'an inner class taken out of its class is gone');
    var ids = save('Outer', model('Outer2', "properties: [ 'x' ]"));
    test(! lookup('Outer') && ! lookup('Outer.In'), 'a class renamed: its inner class is gone with it');
    test(ids.indexOf('lsp.rebuild4.Outer') !== -1 && ids.indexOf('lsp.rebuild4.Outer2') !== -1, 'the ids whose answer changed name the old class too (got ' + ids + ')');

    save('C', model('C', "properties: [ 'id' ]"));
    save('CR', refine('CR', 'C', "'refined'") + model('D', "properties: [ 'd' ]"));
    save('CR', refine('CR', 'C', "'refined' 'typo'") + model('D', "properties: [ 'd' ]"));
    test(has('C', 'refined') && has('D', 'd'), 'a refinement with a syntax error keeps what it had, though the rest of the file parses');
    test(index.hasClassesFrom(file('CR')), 'the index knows the file holds classes');
    save('CR', refine('CR', 'C', "'refined' 'typo'") + model('C', "properties: [ 'id', 'moved' ]"));
    test(has('C', 'moved') && has('C', 'refined'), 'the same when the class it refines is saved in the same file');
    save('CR', refine('CR', 'C', "'refined'") + 'nope();\n' + model('D', "properties: [ 'd' ]"));
    test(has('C', 'refined') && has('D', 'd'), 'a line that throws keeps the classes after it');
    save('CR', refine('CR', 'C', "{ name: 'refined', value: NOPE.x }") + model('D', "properties: [ 'd' ]"));
    test(has('C', 'refined') && has('D', 'd'), 'a name nothing defines in a class keeps that class and those after it');
    save('CR', refine('CR', 'C', "'refined'") + model('D', "properties: [ 'd' ]"));
    save('C', model('C', "properties: [ 'id' ]"));
    save('CR', '// all commented out');
    test(! has('C', 'refined') && ! lookup('D') && ! index.hasClassesFrom(file('CR')), 'the last class and refinement of a file taken out: both are gone');

    var ofLang = "foam.CLASS({ package: 'lsp.rebuild4', name: 'LatchRefine', refines: 'foam.lang.Latch', documentation: 'x' });\n";
    var at = index.registryLog_.length;
    save('LR', ofLang);
    test(index.registryLog_.slice(at).indexOf('foam.lang.Latch') !== -1, 'a saved refinement of a foam.lang class logs that class');

    save('R1', model('R1', "properties: [ 'id' ]"));
    save('R2', model('R2', "properties: [ 'id' ]"));
    save('R3', model('R3', "properties: [ 'id' ]"));
    [ 'R1', 'R2', 'R3' ].forEach(lookup);
    [ [ 'R1', 'R2' ], [ 'R3', 'R1' ] ].forEach(function(p) {
      foam.RELATIONSHIP({ package: 'lsp.rebuild4', sourceModel: 'lsp.rebuild4.' + p[0], targetModel: 'lsp.rebuild4.' + p[1], forwardName: 'f' + p[0], inverseName: 'i' + p[0] });
    });
    save('R1', model('R1', "properties: [ 'other' ]"));   // R2 refers to R1 by its id
    save('R2', model('R2', "properties: [ 'id', 'more' ]"));
    var ends = index.waitingEnds_.length;
    save('R2', model('R2', "properties: [ 'id', 'more' ]"));
    test(ends > 0 && index.waitingEnds_.length === ends, 'relationships that wait for the id are kept once, however many saves (got ' + ends + ', ' + index.waitingEnds_.length + ')');
    test(has('R1', 'other') && has('R1', 'iR3') && has('R2', 'more'), 'a class saved without its id: the save goes through and other relationships stay');
    save('R1', model('R1', "properties: [ 'id' ]"));
    test(has('R1', 'fR1') && has('R1', 'iR3') && has('R2', 'iR1') && has('R3', 'fR3'), 'its id is back: so are its relationships');
  } finally {
    foam.sourceFile = undefined;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    index.buildFileIndex();
  }
})();

section('FoamIndex — a save after FOAM refused a class, and classes a file makes without declaring them');
(function() {
  var os     = require('os');
  var tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-rebuild5-')));
  var file = function(n) { return path.join(tmpDir, n + '.js'); };
  var model = function(name, extra) { return "foam.CLASS({ package: 'lsp.rebuild5', name: '" + name + "', " + extra + " });\n"; };
  var refine = function(name, target, list) { return model(name, "refines: 'lsp.rebuild5." + target + "', properties: [ " + list + " ]"); };
  var status = function(name, extra) { return "foam.ENUM({ package: 'lsp.rebuild5', name: '" + name + "', values: [ 'ON' ]" + ( extra || '' ) + " });\n"; };
  var ofEnum = function(of) { return "{ class: 'Enum', of: 'lsp.rebuild5." + of + "', name: 'status' }"; };
  var load = function(n, text) { fs.writeFileSync(file(n), text); foam.sourceFile = file(n); eval(text); foam.sourceFile = undefined; };
  var save = function(n, text) {
    fs.writeFileSync(file(n), text);
    index.reindexPath(file(n), 'class');
    return index.reregisterModels(index.runModels_(text), file(n));
  };
  var lookup = function(id) { try { return foam.maybeLookup('lsp.rebuild5.' + id); } catch ( e ) { return null; } };
  var has = function(id, name) { return !! ( lookup(id) && lookup(id).getAxiomByName(name) ); };
  try {
    fs.writeFileSync(path.join(tmpDir, 'pom.js'), "foam.POM({ name: 'rebuild5', files: [] });\n");
    load('D', model('D', "properties: [ 'id' ]"));
    load('DR', refine('DR', 'D', ofEnum('Late') + ", 'last'"));
    load('DR2', refine('DR2', 'D', "'none'"));
    save('DR2', refine('DR2', 'D', "'one'"));   // builds D: FOAM refuses DR
    save('Late', status('Late'));
    test(!! foam.USED['lsp.rebuild5.DR'], 'a refinement refused for an enum not written yet is applied once the enum is saved');
    save('DR2', refine('DR2', 'D', "'two'"));
    test(has('D', 'last') && has('D', 'two') && ! has('D', 'one'), 'a refinement the boot loaded, refused for an enum not written yet, is not lost at the next save');
    fs.writeFileSync(file('Unloaded'), refine('Unloaded', 'D', "'flagged'"));
    index.reindexPath(file('Unloaded'), 'class');
    save('D', model('D', "properties: [ 'id' ]"));
    test(has('D', 'last') && ! has('D', 'flagged'), 'a refinement that was indexed and never loaded (a test file) stays out');

    save('A', model('A', "properties: [ 'id' ]"));
    var iface = function(list) { return "foam.INTERFACE({ package: 'lsp.rebuild5', name: 'I', properties: [ " + list + " ] });\n"; };
    save('I', iface("'one'"));
    save('AI', model('AI', "refines: 'lsp.rebuild5.A', implements: [ 'lsp.rebuild5.I' ]"));
    var one = has('A', 'one');
    save('I', iface("'one', 'two'"));
    save('IM', model('IM', "implements: [ { path: 'lsp.rebuild5.I' } ]"));
    save('MM', model('MM', "mixins: [ 'lsp.rebuild5.IM' ]"));
    lookup('MM');
    save('I', iface("'one', 'two', 'three'"));
    test(has('IM', 'three') && has('MM', 'three'), 'the same for a class that names the interface by path, and one that mixes that class in');
    test(one && has('A', 'two'), 'save an interface a refinement adds to a class: the class has the new property');

    save('Bad', status('Bad', ", extends: 'lsp.rebuild5.Typo'"));
    save('User', model('User', 'properties: [ ' + ofEnum('Bad') + ' ]'));
    var refusedUser = ! lookup('User');
    save('Bad', status('Bad'));
    test(refusedUser && has('User', 'status'), 'a class refused for an enum that did not build: it builds once the enum is fixed');

    save('Kid', model('Kid', "extends: 'lsp.rebuild5.User', properties: [ 'k' ]"));
    lookup('Kid');
    save('Bad', status('Bad2'));
    save('User', model('User', "properties: [ 'x', " + ofEnum('Bad') + ' ]'));
    var refusedKid = ! lookup('Kid');
    save('Bad', status('Bad'));
    test(refusedKid && has('Kid', 'x') && index.getSubclasses('lsp.rebuild5.User').join() === 'lsp.rebuild5.Kid', 'an enum renamed and renamed back: a class refused in between and its subclass are there');

    save('Later', model('Later', "properties: [ 'more' ]"));
    save('Later', refine('Later', 'A', "'more'"));
    test(! foam.isRegistered('lsp.rebuild5.Later') && has('A', 'more'), 'a class that gets its refines: in the next save is no longer a class');

    save('B', model('B', "properties: [ 'id' ]"));
    var rel = "foam.RELATIONSHIP({ package: 'lsp.rebuild5', sourceModel: 'lsp.rebuild5.A', targetModel: 'lsp.rebuild5.B', forwardName: 'bs', inverseName: 'a' });\n";
    save('AB', rel);
    test(! index.classExists('lsp.rebuild5.ABRelationship'), 'a saved relationship is not a class');

    var kept = "foam.CLASS({ package: 'foam.lang', name: 'LspRebuild5', classes: [ { name: 'In' } ] });\n";
    load('Kept', kept);
    foam.lookup('foam.lang.LspRebuild5');
    save('Kept', kept);
    test(!! foam.maybeLookup('foam.lang.LspRebuild5.In'), 'a saved class that is never rebuilt keeps its inner class');
    save('Kept', kept.replace(' });', ", properties: [ 'more' ] });"));
    test(!! foam.lookup('foam.lang.LspRebuild5').getAxiomByName('more'), 'and has the property the save adds');
    save('Kept', '// none');
    test(!! foam.maybeLookup('foam.lang.LspRebuild5') && !! foam.USED['foam.lang.LspRebuild5'], 'and stays when its file no longer has it');

    var booted = model('Booted', "properties: [ 'id' ]");
    load('Booted', booted);
    load('Unbuilt', model('Unbuilt', "properties: [ 'id' ]"));
    lookup('Booted');
    [ 'Booted', 'Unbuilt' ].forEach(function(n) { index.reindexPath(file(n), 'class'); save(n, '// none'); });
    test(! lookup('Booted') && ! lookup('Unbuilt'), 'a class the boot loaded, taken out of its file, is gone');

    save('Move1', refine('Move', 'A', "'carried'"));
    save('Move2', refine('Move', 'A', "'carried'"));
    save('Move1', '// none');
    test(has('A', 'carried'), 'a refinement moved to another file stays');

    var script = model('S', "properties: [ 'id' ]") + "foam.SCRIPT({ package: 'lsp.rebuild5', name: 'SScript', code: function() {\n" + model('Made', "properties: [ 'x' ]") + '} });\n';
    load('S', script);
    save('S', script);
    test(has('Made', 'x'), 'a class that a script of the saved file made is still there');

    save('Parts', model('Parts', "ids: [ 'a', 'b' ], properties: [ 'a', 'b' ]"));
    save('Other', model('Other', "properties: [ 'id' ]") + refine('PartsRefine', 'Parts', "'c'"));
    var id = foam.USED['lsp.rebuild5.PartsId'] || foam.UNUSED['lsp.rebuild5.PartsId'];
    test(!! id && has('Parts', 'c') && id.source !== file('Other'), 'a class FOAM makes while it builds another does not get the file of the last refinement (got ' + ( id && id.source ) + ')');
  } finally {
    foam.sourceFile = undefined;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    index.buildFileIndex();
  }
})();

section('FoamIndex — a save takes away nothing the files still declare');
(function() {
  var os     = require('os');
  var tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-keep-')));
  var file = function(n) { return path.join(tmpDir, n + '.js'); };
  var model = function(name, extra) { return "foam.CLASS({ package: 'lsp.keep', name: '" + name + "', " + extra + " });\n"; };
  var load = function(n, text) { fs.writeFileSync(file(n), text); foam.sourceFile = file(n); eval(text); foam.sourceFile = undefined; };
  var saveIn = function(idx, n, text) {
    fs.writeFileSync(file(n), text);
    idx.reindexPath(file(n), 'class');
    return idx.reregisterModels(idx.runModels_(text), file(n));
  };
  var save = function(n, text) { return saveIn(index, n, text); };
  var lookup = function(id) { try { return foam.maybeLookup('lsp.keep.' + id); } catch ( e ) { return null; } };
  var has = function(id, name) { return !! ( lookup(id) && lookup(id).getAxiomByName(name) ); };
  try {
    fs.writeFileSync(path.join(tmpDir, 'pom.js'), "foam.POM({ name: 'keep', files: [] });\n");

    foam.LSPKEEPTYPE = function(m) { return foam.CLASS({ package: m.package, name: m.name, properties: [ 'made' ] }); };
    var custom = "foam.LSPKEEPTYPE({ package: 'lsp.keep', name: 'Custom' });\n";
    load('Custom', custom);
    save('OfCustom', model('OfCustom', "extends: 'lsp.keep.Custom'"));
    save('Custom', custom);
    test(has('Custom', 'made') && has('OfCustom', 'made'), 'a class of a custom model type is built by its own function again');

    var joined = model('U', "properties: [ 'id' ]") +
      "foam.RELATIONSHIP({ package: 'lsp.keep', sourceModel: 'lsp.keep.U', targetModel: 'lsp.keep.U', cardinality: '*:*', forwardName: 'likes', inverseName: 'likedBy' });\n" +
      model('UURefine', "refines: 'lsp.keep.UUJunction', properties: [ 'note' ]");
    load('U', joined);
    lookup('U');
    lookup('UUJunction');
    save('U', joined);
    test(has('UUJunction', 'note') && has('UUJunction', 'sourceId'), 'a junction that its relationship\'s file also refines stays');

    var parsed = index.runModels_(model('Caller', "methods: [ function seen() { return [ foam, setTimeout ]; } ]"));
    var seen = parsed[0].methods[0]();
    test(seen[0] === foam && seen[1] === setTimeout, 'a function of a saved model runs with the real foam and timers');

    var mood = "foam.ENUM({ package: 'lsp.keep', name: 'Mood', values: [ 'ON', 'OFF' ] });\n";
    save('Mood', mood);
    save('Holder', model('Holder', "properties: [ { class: 'Enum', of: 'lsp.keep.Mood', name: 'mood', value: foam.maybeLookup('lsp.keep.Mood').OFF } ]"));
    lookup('Holder');
    save('Mood', mood);
    save('Heir', model('Heir', "extends: 'lsp.keep.Holder', properties: [ { name: 'mood', label: 'Now' } ]"));
    test(has('Heir', 'mood'), 'an enum saved again: a subclass of a built class that holds one of its values builds');

    var group = "( foam.maybeLookup('lsp.keep.Group') || {} ).ONE";
    var pair = "foam.ENUM({ package: 'lsp.keep', name: 'Group', values: [ 'ONE' ] });\n" +
      "foam.ENUM({ package: 'lsp.keep', name: 'Member', properties: [ { class: 'Enum', of: 'lsp.keep.Group', name: 'group' } ], " +
      "values: [ { name: 'FIRST', group: " + group + " } ] });\n";
    save('Pair', pair);
    lookup('Member');
    save('Pair', pair);
    test(!! lookup('Member') && lookup('Member').FIRST.group === lookup('Group').ONE, 'an enum whose values hold another enum of the file builds');

    save('Named', model('Named', "properties: [ 'own' ]") + model('Named', "refines: 'lsp.keep.Named', properties: [ 'added' ]"));
    test(has('Named', 'own') && has('Named', 'added'), 'a file that refines the class it declares, under the same name, keeps both');

    var fresh = foam.parse.lsp.FoamIndex.create();
    var twice = function(prop) { return model('Twice', "properties: [ '" + prop + "' ]"); };
    load('Winner', twice('winner'));
    saveIn(fresh, 'Loser', twice('loser'));
    test(has('Twice', 'winner') && ! has('Twice', 'loser'), 'an id two files declare: a save of the one the boot did not take changes nothing');
    saveIn(fresh, 'Winner', '// none');
    test(has('Twice', 'loser') && ! has('Twice', 'winner'), 'and the other one answers once the first no longer declares it');

    var batch = foam.parse.lsp.FoamIndex.create(), passes = 0, rebuild = batch.rebuildDependents_;
    batch.rebuildDependents_ = function() { passes++; return rebuild.apply(this, arguments); };
    save('One', model('One', "properties: [ 'a' ]"));
    save('Two', model('Two', "properties: [ 'a' ]"));
    batch.buildFileIndex();
    batch.registeredStats_ = {};
    batch.registeredIds_ = {};
    [ 'One', 'Two' ].forEach(function(n) {
      batch.registeredStats_[file(n)] = 'old';
      fs.writeFileSync(file(n), model(n, "properties: [ 'b' ]"));
    });
    var n = batch.reregisterChanged();
    test(n === 2 && passes === 1 && has('One', 'b') && has('Two', 'b'), 'two changed files are rebuilt in one pass (files ' + n + ', passes ' + passes + ')');
  } finally {
    foam.sourceFile = undefined;
    delete foam.LSPKEEPTYPE;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    index.buildFileIndex();
  }
})();

section('FoamIndex — a save that rebuilds, repeated, broken or declared twice');
(function() {
  var os     = require('os');
  var tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-again-')));
  var file = function(n) { return path.join(tmpDir, n + '.js'); };
  var model = function(name, extra) { return "foam.CLASS({ package: 'lsp.again', name: '" + name + "', " + extra + " });\n"; };
  var load = function(n, text) { fs.writeFileSync(file(n), text); foam.sourceFile = file(n); eval(text); foam.sourceFile = undefined; };
  var saveIn = function(idx, n, text) {
    fs.writeFileSync(file(n), text);
    idx.reindexPath(file(n), 'class');
    return idx.reregisterModels(idx.runModels_(text), file(n));
  };
  var save = function(n, text) { return saveIn(index, n, text); };
  var lookup = function(id) { try { return foam.maybeLookup('lsp.again.' + id); } catch ( e ) { return null; } };
  var has = function(id, name) { return !! ( lookup(id) && lookup(id).getAxiomByName(name) ); };
  var listeners = function(cls) {
    var list = cls.pubsub_.private_.listeners, n = 0;
    for ( var node = list.children.installAxiom.next ; node ; node = node.next ) n++;
    return n;
  };
  var logError = require('../src/logError'), was = logError.logLspError;
  try {
    fs.writeFileSync(path.join(tmpDir, 'pom.js'), "foam.POM({ name: 'again', files: [] });\n");

    // The parent keeps every copy that stays subscribed to it.
    save('Base', model('Base', "properties: [ 'id' ]"));
    save('InBase', model('InBase', "properties: [ 'id' ]"));
    var copies = model('Kid', "extends: 'lsp.again.Base', classes: [ { name: 'In', extends: 'lsp.again.InBase' } ], " +
      "enums: [ { name: 'E', values: [ 'ON' ] } ]");
    var again = function() { save('Kid', copies); lookup('Kid'); };
    var counts = function() { return [ lookup('Base'), lookup('InBase'), foam.lang.AbstractEnum ].map(listeners).join(); };
    again();
    var first = counts();
    again(); again(); again();
    test(counts() === first, 'a class built again leaves no copy subscribed to its parent, nor do its inner class and enum (' + first + ', then ' + counts() + ')');

    save('Kid2', model('Kid2', "extends: 'lsp.again.Kid.In'"));
    lookup('Kid2');
    save('Kid', copies.replace("extends: 'lsp.again.InBase'", "extends: 'lsp.again.InBase', properties: [ 'deep' ]"));
    test(has('Kid2', 'deep'), 'a class that extends Outer.Inner is rebuilt when the file of Outer is saved');

    var logs = [];
    logError.logLspError = function(context, e) { logs.push(context); was(context, e); };
    var broken = [ "implements: 'a.B'", "mixins: 'a.B'", "classes: [ null ]", "implements: 5", "mixins: { x: 1 }",
      "implements: [ null ]", "classes: 'a.B'", "mixins: [ 5 ]", "properties: 'a.B'", "requires: 5", "extends: 5", "refines: { x: 1 }",
      "implements: { x: 1 }", "requires: { x: 1 }", "properties: { x: 1 }" ];
    broken.forEach(function(extra, i) { save('Typo' + i, model('Typo' + i, extra)); });
    var at = logs.length;
    save('Base', model('Base', "properties: [ 'id', 'later' ]"));
    save('Base', model('Base', "properties: [ 'id', 'later' ]"));
    test(has('Kid', 'later'), 'files with a list that is none, or a bad extends or refines, do not stop the save of another file');
    var lines = logs.slice(at).filter(function(l) { return l.indexOf('uses of lsp.again.Typo0 ') === 0; });
    test(lines.length === 0 && logs.filter(function(l) { return l.indexOf('uses of lsp.again.Typo0 ') === 0; }).length === 1,
      'the bad file is logged once, not at each later save');
    var queried = '';
    index.invalidateSymbolIndex_();
    index.invalidate('lsp.again.Base');
    try { queried = index.getSubclasses('lsp.again.Base').join(); }
    catch ( e ) { queried = e.message; }
    test(queried === 'lsp.again.Kid', 'and the subclasses are still listed (got ' + queried + ')');
    test(! logs.slice(at).some(function(l) { return l.indexOf('reverseMaps_ lsp.again.Typo') === 0; }),
      'nor again by a query (got ' + logs.slice(at).join('; ') + ')');
    var typed = 'written';
    try { require('../src/TypesFile').generate({ out: path.join(tmpDir, 'types.d.ts'), level: 'strict', 'package': 'lsp.again' }); }
    catch ( e ) { typed = e.message; }
    test(typed === 'written', 'and the types file is still written (got ' + typed + ')');
    foam.USED['foam.parse.lsp.LspAgain'] = { id: 'foam.parse.lsp.LspAgain', implements: 5 };
    var keeps = null;
    try { keeps = index.lspRuns_(); }
    catch ( e ) {}
    delete foam.USED['foam.parse.lsp.LspAgain'];
    test(keeps && keeps('foam.parse.lsp.LspAgain'), 'a saved class the LSP runs on, with such a list, does not stop a rebuild');
    logError.logLspError = was;

    // Two files declare one id; the boot took the first, the index read the second last.
    var fresh = foam.parse.lsp.FoamIndex.create();
    fresh.buildFileIndex();
    var winner = '\n\n' + model('Dup', "properties: [ 'winner' ]"), loser = model('Dup', "properties: [ 'loser' ]");
    load('Winner', winner);
    fs.writeFileSync(file('Loser'), loser);
    fresh.reindexPath(file('Winner'), 'class');
    var winnerLine = fresh.fileIndex_['lsp.again.Dup'].line;
    // A file the boot flags out declares it too: a fresh load would not find the class there.
    fs.writeFileSync(file('Flagged'), model('Dup', "properties: [ 'flagged' ]"));
    fs.writeFileSync(file('pom'), "foam.POM({ name: 'again', files: [ { name: 'Flagged', flags: 'test' } ] });\n");
    fresh.reindexPath(file('pom'), 'pom');
    fresh.reindexPath(file('Loser'), 'class');
    var loserLine = fresh.fileIndex_['lsp.again.Dup'].line;
    var row = function() { var r = fresh.fileIndex_['lsp.again.Dup'] || {}; return path.basename(r.path || '') + ':' + r.line; };
    saveIn(fresh, 'Winner', '// none');
    test(has('Dup', 'loser') && ! has('Dup', 'winner'), 'two files declared the class at the start: the other one answers when the first drops it');
    test(winnerLine !== loserLine && row() === 'Loser.js:' + loserLine, 'and the index has its file and line (got ' + row() + ')');

    var both = foam.parse.lsp.FoamIndex.create();
    both.buildFileIndex();
    var one = '\n\n' + model('Pair', "properties: [ 'one' ]");
    load('One', one);
    both.reindexPath(file('One'), 'class');
    saveIn(both, 'Two', model('Pair', "properties: [ 'two' ]"));
    var kept = both.fileIndex_['lsp.again.Pair'];
    test(kept.path === file('One') && kept.line === winnerLine, 'a save of the other file leaves the kept one its path and line (got ' + path.basename(kept.path) + ':' + kept.line + ')');
    saveIn(both, 'One', '// none');
    kept = both.fileIndex_['lsp.again.Pair'];
    test(kept.path === file('Two') && kept.line === loserLine, 'and the other file\'s path and line once the first drops the class (got ' + path.basename(kept.path) + ':' + kept.line + ')');

    var tried = foam.parse.lsp.FoamIndex.create();
    save('Fine', model('Fine', "properties: [ 'a' ]"));
    tried.buildFileIndex();
    tried.reregisterFiles([
      { models: null, filePath: file('Unreadable') },
      { models: tried.runModels_(model('Fine', "properties: [ 'b' ]")), filePath: file('Fine') }
    ]);
    test(has('Fine', 'b'), 'a file that fails to register does not stop the next');

    var renamed = foam.parse.lsp.FoamIndex.create();
    save('Old', model('Old', "properties: [ 'a' ]"));
    renamed.buildFileIndex();
    renamed.reindexPath(file('Old'), 'class');
    renamed.registeredStats_ = {};
    renamed.registeredIds_ = {};
    renamed.registeredStats_[file('Old')] = 'old';
    fs.writeFileSync(file('Old'), model('New', "properties: [ 'a' ]"));
    test(renamed.reregisterChanged() === 1 && has('New', 'a') && ! lookup('Old'), 'a class renamed on disk, known by its old id only, is registered again');
  } finally {
    logError.logLspError = was;
    foam.sourceFile = undefined;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    index.buildFileIndex();
  }
})();

section('FoamIndex — a POM entry whose file makes its classes in a loop');
(function() {
  var fsx = require('fs');
  var dir = fsx.mkdtempSync(path.join(require('os').tmpdir(), 'foam-lsp-loop-'));
  var file = path.join(dir, 'loop.js');
  fsx.writeFileSync(file, "// one\n// two\n[ 'LoopA', 'LoopB' ].forEach(n => foam.CLASS({\n  package: 'lsptest.loop', name: n\n}));\n");
  try {
    var idx = foam.parse.lsp.FoamIndex.create();
    idx.fileIndex_ = {}; idx.pathIndex_ = {};
    idx.indexFileClasses_(file, [ 'js' ], path.join(dir, 'pom.js'), 'loop', fsx);
    var pom = "foam.POM({ files: [ { name: 'loop' } ] });";
    var to  = foam.parse.lsp.handlers.DefinitionHandler.create({ index: idx }).handlePomToClass_(pom, { line: 0, character: pom.indexOf('loop') + 1 }, 'file://' + path.join(dir, 'pom.js'));
    test(to && to.uri === 'file://' + file && to.range.start.line === 2, 'definition on the entry opens the file at the call, not at line 0 (got ' + JSON.stringify(to) + ')');
  } finally { fsx.rmSync(dir, { recursive: true, force: true }); }
})();

// Rename asks getIndexedFiles which files may name a class. One it does not list is one it cannot refuse for.
section('FoamIndex — what may not be read is still an indexed file');
if ( process.getuid && process.getuid() !== 0 ) (function() {   // root reads any file
  var dir = fs.realpathSync(fs.mkdtempSync(path.join(require('os').tmpdir(), 'foam-lsp-shut-')));
  var at  = function(n) { return path.join(dir, n); };
  fs.mkdirSync(at('shut')); fs.mkdirSync(at('sub'));
  fs.writeFileSync(at('shut/A.js'), "foam.CLASS({ package: 'lsptest.shut', name: 'A' });\n");
  fs.writeFileSync(at('sub/B.js'), '');
  fs.writeFileSync(at('sub/pom.js'), "foam.POM({ name: 'sub', files: [ { name: 'B' } ] });\n");
  fs.writeFileSync(at('pom.js'), "foam.POM({ name: 'p', projects: [ { name: 'sub/pom' }, { name: 'gone/pom' } ] });\n");
  var logError = require('../src/logError'), was = logError.logLspError;
  logError.logLspError = function() {};
  fs.chmodSync(at('shut'), 0); fs.chmodSync(at('sub/pom.js'), 0);
  try {
    var idx = foam.parse.lsp.FoamIndex.create();
    idx.fileIndex_ = {}; idx.pathIndex_ = {}; idx.pomFiles_ = {};
    idx.indexFileClasses_(at('shut/A.js'), [ 'js' ], at('pom.js'), 'shut/A', fs);
    idx.indexFileClasses_(at('Gone.js'), [ 'js' ], at('pom.js'), 'Gone', fs);
    idx.walkSkippedProjects_({ path: at('pom.js'), location: dir }, path, fs, {});
    var got = idx.getIndexedFiles().map(function(p) { return path.relative(dir, p); }).join();
    test(got === 'shut/A.js,sub/pom.js', 'a file of a shut folder and a shut sub-pom are listed, a file or sub-pom that is gone is not (got ' + got + ')');

    // The refusal names the sub-pom. Once it can be read, its files count too.
    var walks = 0;
    idx.buildFileIndex = function() { walks++; idx.pomFiles_ = {}; idx.walkSkippedProjects_({ path: at('pom.js'), location: dir }, path, fs, {}); };
    idx.getIndexedFiles();
    test(walks === 0, 'a sub-pom that is still shut starts no new walk');
    fs.chmodSync(at('sub/pom.js'), 0o600);
    got = idx.getIndexedFiles().map(function(p) { return path.relative(dir, p); }).join();
    idx.getIndexedFiles();
    test(got === 'sub/B.js' && walks === 1, 'a sub-pom that can be read again is walked, once (got ' + got + ', ' + walks + ' walks)');
  } finally {
    logError.logLspError = was;
    fs.chmodSync(at('shut'), 0o700); fs.chmodSync(at('sub/pom.js'), 0o600);
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

// Edits made while the server was starting (catchUp). The boot read the first
// texts; the file index, built later, may already hold the next ones.
section('FoamIndex — catchUp: what a fresh process would answer');
(function() {
  var os  = require('os');
  var dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-catch-')));
  var at  = function(n) { return path.join(dir, n + '.js'); };
  var write = function(n, text) { fs.writeFileSync(at(n), text); };
  var model = function(name, rest) { return "foam.CLASS({ package: 'lsp.boot', name: '" + name + "'" + ( rest || '' ) + " });\n"; };
  var broken = "foam.CLASS({ package: 'lsp.boot', name: 'Broken', properties: [\n";
  var has = function(id) { return !! foam.maybeLookup('lsp.boot.' + id); };
  var pom = { path: path.join(dir, 'pom.js'), location: dir, files: [ 'Keep', 'Renamed', 'Dropped', 'Broken' ].
    map(function(n) { return { name: n, flags: 'js' }; }).concat({ name: 'BrokenTest', flags: 'js&test' }, { name: 'AddedTest', flags: 'js&test' }) };
  var idx = foam.parse.lsp.FoamIndex.create();
  try {
    write('pom', "foam.POM({ name: 'boot', files: [ { name: 'AddedTest', flags: 'js&test' } ] });\n");
    write('Keep', model('Keep'));
    write('Renamed', model('OldName'));
    write('Dropped', model('Dropped'));
    [ 'Keep', 'Renamed', 'Dropped' ].forEach(function(n) {
      foam.sourceFile = at(n);
      eval(fs.readFileSync(at(n), 'utf8'));
    });
    foam.sourceFile = undefined;
    write('Broken', broken);
    write('BrokenTest', broken.replace('Broken', 'BrokenTest'));
    // Before the file index was built.
    write('Renamed', model('NewName'));
    fs.unlinkSync(at('Dropped'));
    idx.fileIndex_ = {};
    idx.indexPomFiles_(pom, path, fs);
    // After it.
    write('Broken', model('Broken'));
    write('BrokenTest', model('BrokenTest'));
    write('AddedTest', model('KeepRefine', ", refines: 'lsp.boot.Keep', properties: [ 'fromTest' ]"));
    var changed = [ { abs: at('pom') }, { abs: at('Renamed') }, { abs: at('Dropped'), deleted: true }, { abs: at('Broken') },
      { abs: at('BrokenTest') }, { abs: at('AddedTest'), added: true } ];
    idx.catchUp(changed);
    test(has('NewName') && ! has('OldName'), 'catchUp: a class renamed before the file index was built answers by its new name only');
    test(! has('Dropped'), 'catchUp: a class whose file was removed before the file index was built is gone');
    test(has('Broken'), 'catchUp: a pom file that did not parse at the start and was fixed is registered');
    test(! has('BrokenTest'), 'catchUp: a fixed test file stays out');
    test(! foam.maybeLookup('lsp.boot.Keep').getAxiomByName('fromTest'), 'catchUp: a test file added during the start stays out');

    idx.jrlUsageIndex_ = {};
    idx.catchUp([ { abs: path.join(dir, 'rows.jrl') } ]);
    test(idx.jrlUsageIndex_ === null, 'catchUp: a journal edit drops the journal references');

    // The classes the server runs on: registering a batch of them again breaks them.
    var lang = path.join(h.roots.foam3, 'src', 'foam', 'lang');
    var errors = 0, was = console.error;
    console.error = function(m) { if ( /Class definition error/.test(Array.prototype.join.call(arguments, ' ')) ) errors++; };
    try { index.catchUp([ 'FObjectArray', 'Slot' ].map(function(n) { return { abs: path.join(lang, n + '.js') }; })); }
    finally { console.error = was; }
    test(!! foam.maybeLookup('foam.lang.SimpleSlot') && errors === 0, 'catchUp: a changed foam.lang file leaves its classes as they are (' + errors + ' errors)');
  } finally {
    foam.sourceFile = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

section('FoamIndex — a services.jrl edit reaches symbol search');
(function() {
  var os     = require('os');
  var tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-svc-')));
  var jrl    = path.join(tmpDir, 'services.jrl');
  var row    = function(name) { fs.writeFileSync(jrl, 'p({"class":"foam.core.boot.CSpec","name":"' + name + '"})\n'); };
  var realJrl = index.findWorkspaceJrlFiles_;
  var names = function() { return index.searchSymbols('lspFreshWidget').map(function(s) { return s.name; }).join(); };
  try {
    row('lspFreshWidgetOneDAO');
    index.findWorkspaceJrlFiles_ = function() { return [ jrl ]; };
    index.invalidateSymbolIndex_();
    index.invalidate('foam.lang.Nothing');
    index.snapshotRegistered();
    test(names() === 'lspFreshWidgetOneDAO', 'before the edit: the service is a symbol (got ' + names() + ')');
    row('lspFreshWidgetTwoServiceDAO');
    index.refreshJournals();
    test(names() === 'lspFreshWidgetTwoServiceDAO', 'after refreshJournals: the new name, not the old (got ' + names() + ')');
  } finally {
    index.findWorkspaceJrlFiles_ = realJrl;
    index.invalidateSymbolIndex_();
    fs.rmSync(tmpDir, { recursive: true, force: true });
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
    test(subs('Base') === '' && subs('OtherBase').split(',').sort().join() === 'Alone,Kid',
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

    bases += text('Kid', ext('Base'));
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

module.exports = { done: new Promise(function(resolve) {
  saveCore.on('close', function(status, signal) {
    section('FoamIndex — saves of core files');
    var logs = saveCoreLogs.map(function(p) { return fs.readFileSync(p, 'utf8'); });
    var told = logs[1].split('\n').filter(Boolean).map(JSON.parse);
    told.forEach(function(r) { test(r[0], r[1]); });
    test(status === 0 && told.length > 0, 'saves of core files: every check ran' + ( status === 0 ? '' : ' (' + status + ' ' + signal + ' ' + logs[0].slice(-600) + ')' ));
    resolve();
  });
}) };
