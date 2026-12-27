/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// textDocument/prepareTypeHierarchy + typeHierarchy/{supertypes,subtypes}
// + textDocument/implementation + textDocument/typeDefinition. All three
// handlers map directly to FoamIndex.getInheritanceChain / getSubclasses /
// getImplementors.

var h = require('./_harness');
var test = h.test, section = h.section;
var index = h.index, cache = h.cache;

index.buildFileIndex();

var tyHandler  = foam.parse.lsp.handlers.TypeHierarchyHandler.create({ index: index, cache: cache });
var implHandler = foam.parse.lsp.handlers.ImplementationHandler.create({ index: index, cache: cache });
var tdefHandler = foam.parse.lsp.handlers.TypeDefinitionHandler.create({ index: index, cache: cache });


// === TypeHierarchyHandler — prepare + supertypes + subtypes ===

section('TypeHierarchyHandler');

// prepare on a known FOAM class id mentioned in extends
var prepText = 'foam.CLASS({\n  package: ' + h.Q + 'x' + h.Q + ',\n  name: ' + h.Q + 'Y' + h.Q + ',\n  extends: ' + h.Q + 'foam.lang.FObject' + h.Q + '\n});';
var preps = tyHandler.prepare(prepText, { line: 3, character: 20 }, 'file:///t');
test(Array.isArray(preps), 'prepareTypeHierarchy returns an array');
test(preps.length === 1, 'prepareTypeHierarchy returns one item for a known class id');
test(preps.length === 1 && preps[0].data.classId === 'foam.lang.FObject',
  'prepareTypeHierarchy resolves cursor to FObject');

// prepare on plain text returns null
var emptyPrep = tyHandler.prepare('var x = 1;', { line: 0, character: 5 }, '');
test(emptyPrep === null, 'prepareTypeHierarchy returns null for non-FOAM cursor');

// supertypes for foam.core.auth.User → chain includes FObject ancestors
var userItem = tyHandler.itemFor_('foam.core.auth.User');
if ( userItem ) {
  var supers = tyHandler.supertypes(userItem);
  test(Array.isArray(supers), 'typeHierarchy/supertypes returns an array');
  test(supers.every(function(s) { return s.data && s.data.classId; }),
    'every supertype item carries data.classId');
  test(supers.some(function(s) { return s.data.classId === 'foam.lang.FObject'; }),
    'User → ancestors include foam.lang.FObject');
} else {
  test(true, 'supertypes test skipped (User class not loaded)');
}

// subtypes for FObject → many subclasses
var fobjectItem = tyHandler.itemFor_('foam.lang.FObject');
test(fobjectItem !== null && fobjectItem.data.classId === 'foam.lang.FObject',
  'itemFor_ resolves FObject to a TypeHierarchyItem');
if ( fobjectItem ) {
  var subs = tyHandler.subtypes(fobjectItem);
  // foam.USED is populated post-EndBoot.js — may be empty in some test
  // contexts. Assert shape only; the descendant-counting test that requires
  // a fully booted registry lives in LSPIntegrationTest.
  test(Array.isArray(subs), 'typeHierarchy/subtypes returns an array (count=' + subs.length + ')');
  test(subs.every(function(s) { return s.data && s.data.classId; }),
    'every subtype item carries data.classId');
}


// === ImplementationHandler ===

section('ImplementationHandler');

// On a class (not interface) — implementation falls back to subclasses
var implText = 'foam.CLASS({\n  package: ' + h.Q + 'x' + h.Q + ',\n  name: ' + h.Q + 'Y' + h.Q + ',\n  extends: ' + h.Q + 'foam.lang.FObject' + h.Q + '\n});';
var implResult = implHandler.handle(implText, { line: 3, character: 20 }, 'file:///t');
test(Array.isArray(implResult), 'implementation returns an array');
test(implResult.every(function(r) { return r.uri && r.uri.indexOf('file://') === 0; }),
  'implementation result locations use file:// URIs');

// On a plain word with no resolution → empty
var noImpl = implHandler.handle('var x;', { line: 0, character: 5 }, '');
test(noImpl.length === 0, 'implementation: empty when cursor not on a class');


// At a class's own name, not the foam.lang class of the same short name.
(function() {
  var file = index.getFilePath('foam.core.script.Script'), text = require('fs').readFileSync(file, 'utf8');
  var lines = text.split('\n'), line = lines.findIndex(function(l) { return /^\s*name: 'Script'/.test(l); });
  var at = { line: line, character: lines[line].indexOf("'Script'") + 2 };
  var item = tyHandler.prepare(text, at, 'file://' + file);
  test(item && item[0] && item[0].uri === 'file://' + file, 'type hierarchy at name: opens the file\'s own class (got ' + ( item && item[0] && item[0].uri ) + ')');
  var found = implHandler.handle(text, at, 'file://' + file);
  test(found.some(function(r) { return /\/core\/test\/Test\.js$/.test(r.uri); }), 'and implementation lists its subclasses (got ' + found.length + ')');
})();


// A class only a hand-written .java file declares is no class of the registry, but it
// extends and implements like one.
section('Subtypes that only a .java file declares');

(function() {
  var fs_ = require('fs'), path_ = require('path');
  var tmp = fs_.mkdtempSync(path_.join(require('os').tmpdir(), 'foam-lsp-java-'));
  // The last entry has no file: nothing of it is parsed.
  var pom = { location: tmp, javaFiles: [ { name: 'ProbeImpl' }, { name: 'ProbeHides' }, { name: 'ProbeGone' } ] };
  var CA  = 'foam.lang.ContextAware', uri = 'file://' + path_.join(tmp, 'ProbeImpl.java');
  fs_.writeFileSync(path_.join(tmp, 'ProbeImpl.java'), [
    'package foam.lang;',
    'import foam.lang.ProbeImpl.Inner;',
    'public class ProbeImpl',
    '  implements ContextAware {',
    '  static class Inner extends ProbeImpl implements ContextAware {}',
    '}',
    'interface ProbeSvc extends ContextAware {}',
    'interface ProbeTwo extends ContextAware, Detachable {}',
    'interface ProbeDiamond extends ProbeSvc, ProbeTwo {}',
    'interface ProbeLoop extends ProbeBack {}',
    'interface ProbeBack extends ProbeLoop {}',
    'class ProbeLeaf extends Inner {}',
    'class ProbeTask extends java.util.TimerTask {}',
    'class ProbeOuter {',
    '  static class Base {}',
    '  static class Sib extends Base {}',
    '  static class Deep { static class Sib2 extends ProbeOuter.Base {} }',
    '}',
    'class ProbeUses extends ProbeOuter.Base {}'
  ].join('\n'));
  fs_.writeFileSync(path_.join(tmp, 'ProbeHides.java'), [
    'package foam.lang;',
    'import foam.dao.ProxySink;',
    'import foam.dao.ProbeUses;',
    'class ProbeImports extends ProbeUses {}',
    'class ProbeHides { static class ProxySink {} static class Kid extends ProxySink {} }',
    'class ProbeApart { static class Kid extends ProxySink {} }'
  ].join('\n'));
  foam.poms.push(pom);
  try {
    var models = index.getImplementors(CA).length;
    var subs = tyHandler.subtypes(tyHandler.itemFor_(CA));
    var mine = subs.filter(function(s) { return s.uri === uri; });
    test(mine.map(function(s) { return s.detail + ':' + s.range.start.line + ':' + s.kind; }).join() ===
      'foam.lang.ProbeImpl:2:5,foam.lang.ProbeImpl.Inner:4:5,foam.lang.ProbeSvc:6:11,foam.lang.ProbeTwo:7:11',
      'subtypes has each java type at its own declaration, with its kind (got ' + JSON.stringify(mine) + ')');
    test(models > 0 && subs.some(function(s) { return s.uri.slice(-3) === '.js'; }), 'and still the models');
    var ids = subs.map(function(s) { return s.detail; });
    test(new Set(ids).size === ids.length, 'no subtype is listed twice');
    // foam3's OrderedDAO has a model and a .java file that both name ProxyDAO.
    var proxied = tyHandler.subtypes(tyHandler.itemFor_('foam.dao.ProxyDAO')).filter(function(s) { return s.detail === 'foam.dao.OrderedDAO'; });
    var located = implHandler.locationsForClassId('foam.dao.ProxyDAO').filter(function(l) { return /\/OrderedDAO\.\w+$/.test(l.uri); });
    test(index.getJavaOnlySupertypeRefs('foam.dao.ProxyDAO').some(function(r) { return r.sourceClassId === 'foam.dao.OrderedDAO'; }) &&
      proxied.length === 1 && /\.js$/.test(proxied[0].uri) && located.length === 1 && /\.js$/.test(located[0].uri),
      'a class with a model and a .java file is listed once, at its model (got ' + JSON.stringify([ proxied, located ]) + ')');
    var supers = tyHandler.supertypes(mine[1]).map(function(s) { return s.detail; });
    test(supers.join() === 'foam.lang.ProbeImpl', 'a java class has its java parent as supertype (got ' + supers + ')');
    // `proxy: true` makes ProxyParser: a class outside the file index.
    var proxyParents = tyHandler.supertypes({ data: { classId: 'foam.lib.json.AnyParser' } }).map(function(s) { return s.detail; });
    test(proxyParents[0] === 'foam.lib.parse.ProxyParser', 'a direct parent made by proxy: true is listed (got ' + proxyParents + ')');
    var relationship = tyHandler.itemFor_('foam.core.menu.MenuMenuChildrenRelationship');
    test(!! relationship && /\/menu\/Menu\.js$/.test(relationship.uri) && relationship.range.start.line > 0,
      'a class made by a relationship is at its declaration (got ' + JSON.stringify(relationship && [ relationship.uri, relationship.range.start.line ]) + ')');
    // FObject's model names no supertype; FObject.java extends Freezable.
    var viaJava = tyHandler.subtypes(tyHandler.itemFor_('foam.lang.Freezable')).filter(function(s) { return s.detail === 'foam.lang.FObject'; });
    test(viaJava.length === 1 && /\/FObject\.js$/.test(viaJava[0].uri), 'a model that only its .java file puts here is listed at its model');
    test(tyHandler.subtypes(mine[0]).map(function(s) { return s.detail; }).join() === 'foam.lang.ProbeImpl.Inner',
      'a java class opens to its own subtypes');
    var impls = implHandler.locationsForClassId(CA).filter(function(l) { return l.uri === uri; });
    test(impls.map(function(l) { return l.range.start.line; }).join() === '2,4',
      'implementation has the two that implement it, not the interface that extends it (got ' + JSON.stringify(impls) + ')');
    function parentsOf(name) {
      return tyHandler.supertypes({ data: { classId: 'foam.lang.' + name } }).map(function(s) { return s.detail.replace('foam.lang.', ''); }).join();
    }
    test(parentsOf('ProbeTwo') === 'ContextAware,Detachable,AbstractInterface,FObject', 'an interface has every interface it extends as supertype (got ' + parentsOf('ProbeTwo') + ')');
    test(parentsOf('ProbeDiamond') === 'ProbeSvc,ProbeTwo,ContextAware,Detachable,AbstractInterface,FObject', 'a parent two of them share is listed once (got ' + parentsOf('ProbeDiamond') + ')');
    test(parentsOf('ProbeLoop') === 'ProbeBack', 'a cycle ends, and no type is its own supertype (got ' + parentsOf('ProbeLoop') + ')');
    test(parentsOf('ProbeLeaf') === 'ProbeImpl.Inner,ProbeImpl', 'a member class is listed as a supertype (got ' + parentsOf('ProbeLeaf') + ')');
    test(parentsOf('ProbeImpl') === '', 'a java class that extends nothing has no supertype (got ' + parentsOf('ProbeImpl') + ')');
    test(parentsOf('ProbeTask') === '', 'a library parent has no place and is left out (got ' + parentsOf('ProbeTask') + ')');
    // `proxy: true` makes ProxyParser, which the file index has no file for.
    var PARSER = 'foam.lib.parse.Parser';
    var listedAt = tyHandler.subtypes(tyHandler.itemFor_(PARSER)).map(function(s) { return s.uri; })
      .concat(implHandler.locationsForClassId(PARSER).map(function(l) { return l.uri; }));
    var proxy = index.getDirectSubtypes(PARSER).find(function(s) { return s.id === 'foam.lib.parse.ProxyParser'; });
    test(!! proxy && /\/Parser\.js$/.test(proxy.file) && listedAt.every(function(u) { return u !== 'file://null'; }),
      'a class FOAM makes from an interface is at the interface (got ' + JSON.stringify(proxy) + ')');
    var BASE = 'foam.lang.ProbeOuter.Base';
    var users = index.getDirectSubtypes(BASE).map(function(s) { return s.id.replace('foam.lang.', ''); }).sort().join();
    test(users === 'ProbeOuter.Deep.Sib2,ProbeOuter.Sib,ProbeUses', 'a member class is found as a parent, written short or as Outer.Member (got ' + users + ')');
    test([ 'ProbeUses', 'ProbeOuter.Sib', 'ProbeOuter.Deep.Sib2' ].every(function(n) { return parentsOf(n) === 'ProbeOuter.Base'; }),
      'and is their supertype, though it names none itself');
    test(parentsOf('ProbeHides.Kid') === 'ProbeHides.ProxySink', 'a member class hides an import of its name (got ' + parentsOf('ProbeHides.Kid') + ')');
    test(parentsOf('ProbeApart.Kid').indexOf('foam.dao.ProxySink,') === 0, 'and only inside its class (got ' + parentsOf('ProbeApart.Kid') + ')');
    test(index.getDirectSubtypes('foam.dao.ProbeUses').map(function(s) { return s.id; }).join() === 'foam.lang.ProbeImports',
      'an import goes before a class of the same package, and need not be a known class');
    var bare = index.resolveSymbol(BASE);
    test(!! bare && bare.classId === BASE, 'a member class that names no supertype resolves (got ' + JSON.stringify(bare) + ')');
    var ofSvc = implHandler.locationsForClassId('foam.lang.ProbeSvc');
    test(index.getDirectSubtypes('foam.lang.ProbeSvc').length === 1 && ofSvc.length === 0,
      'an interface that extends a java interface is not its implementor (got ' + JSON.stringify(ofSvc) + ')');
    var inner = index.resolveSymbol('foam.lang.ProbeImpl.Inner');
    test(!! inner && inner.javaOnly.length === 1 && inner.line === 4 && inner.kind === 5,
      'a member class resolves by id, once though its header names two supertypes (got ' + JSON.stringify(inner) + ')');
    // MDAO is a model, so this name is first read as a member of it.
    var detach = index.resolveSymbol('foam.dao.MDAO.DetachSelect');
    test(!! detach && detach.classId === 'foam.dao.MDAO.DetachSelect' && /MDAO\.java$/.test(detach.uri),
      'a member class of a model\'s java resolves (got ' + JSON.stringify(detach) + ')');
    test(index.resolveSymbol('foam.dao.MDAO.NoSuchMember') === null, 'a name no java file declares stays unresolved');
  } catch ( err ) {
    test(false, 'java subtypes section threw: ' + err.stack);
  } finally {
    foam.poms.splice(foam.poms.indexOf(pom), 1);
    index.javaOnlyRefIndex_ = null;
    fs_.rmSync(tmp, { recursive: true, force: true });
  }
})();


(function() {
  var parsed = require('../lib/javaTypes')('package a.b;\nimport c.d.Outer;\nclass X extends Outer.Inner {}\n');
  test(parsed.supers[0].name === 'c.d.Outer.Inner', 'a supertype named by an imported outer class is in full (got ' + parsed.supers[0].name + ')');
})();


// === TypeDefinitionHandler ===

section('TypeDefinitionHandler');

// Case A: cursor on a known class id → jump to its file
var tdef1 = tdefHandler.handle(
  'foam.CLASS({\n  extends: ' + h.Q + 'foam.lang.FObject' + h.Q + '\n});',
  { line: 1, character: 22 },
  'file:///t'
);
// Result depends on whether the cursor lands on a registered short-name or
// resolves to a file in the index. We only assert "doesn't crash and shape
// is valid" — either null, or an LSP Location with a file:// URI.
test(tdef1 === null || (tdef1.uri && tdef1.uri.indexOf('file://') === 0),
  'typeDefinition on a class-id token: null or a file:// location');

// Case B: cursor on a property name → jump to its declared class
// (e.g. `id` of an FObject is a Long → jumps to foam.lang.Long if registered).
// We only assert no-crash + correct shape here since file resolution depends
// on whether foam.lang.Long has a file path in the index.
var propText = 'foam.CLASS({\n  package: ' + h.Q + 'x' + h.Q + ',\n  name: ' + h.Q + 'Y' + h.Q + ',\n  properties: [\n    { class: ' + h.Q + 'Long' + h.Q + ', name: ' + h.Q + 'myField' + h.Q + ' }\n  ]\n});';
var tdef2 = tdefHandler.handle(propText, { line: 4, character: 32 }, 'file:///prop');
test(tdef2 === null || (tdef2.uri && tdef2.uri.indexOf('file://') === 0),
  'typeDefinition on a property name returns null or a file:// location');


// === Real positions (no more hardcoded line:0) ===

section('TypeHierarchy/Implementation — real positions');
var posItem = tyHandler.itemFor_('foam.core.controller.ApplicationController');
if ( posItem ) {
  test(posItem.range.start.line > 0,
    'itemFor_ range carries a non-zero class line (' + posItem.range.start.line + ')');
  test(posItem.range.start.line === posItem.selectionRange.start.line,
    'itemFor_ range and selectionRange agree');
} else {
  test(true, 'itemFor_ position test skipped (ApplicationController not in file index)');
}


// === Name-addressing by-id cores (the foam/byName engine) ===
// These are the class-id-driven paths the MCP uses for symbol-addressed
// hover/references/implementation/typeHierarchy — independent of cursor
// position, which is what makes "trace by name" work.

section('Name-addressing by-id cores');

var refHandler = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index });
module.exports.done = refHandler.referencesFor({ id: 'foam.lang.FObject' }).then(function(fobjRefs) {
  test(Array.isArray(fobjRefs) && fobjRefs.length > 0,
    'references of FObject by class id (' + fobjRefs.length + ')');
});

// Use a class the harness has fully realized (getClass non-null), not just
// registered — buildClassHover walks the model so it needs the loaded class.
var BYID_CLASS = 'foam.core.controller.ApplicationController';
if ( index.getClass(BYID_CLASS) ) {
  // buildClassHover returns an LSP hover { contents: { kind, value } }.
  var byIdHover = h.hoverHandler.buildClassHover(BYID_CLASS);
  test(byIdHover && byIdHover.contents && typeof byIdHover.contents.value === 'string' &&
    byIdHover.contents.value.indexOf(BYID_CLASS) !== -1,
    'buildClassHover returns a hover naming the class (name-addressed hover core)');
  var byIdItem = tyHandler.itemFor_(BYID_CLASS);
  test(byIdItem && byIdItem.range.start.line > 0,
    'itemFor_ carries a real class line for name-addressed typeHierarchy');
} else {
  test(true, 'buildClassHover/itemFor_ name-address test skipped (class not loaded)');
}

// === Classes FOAM did not load: answered from their files ===

section('Classes that are not loaded');

(function() {
  var fs_ = require('fs'), path_ = require('path');
  var roots = globalThis.__foamLSPRoots__, saved = roots.project;
  var dir = fs_.mkdtempSync(path_.join(require('os').tmpdir(), 'lsp-declared-'));
  fs_.mkdirSync(path_.join(dir, 'src'));
  var write = function(name, lines) {
    var file = path_.join(dir, 'src', name);
    fs_.writeFileSync(file, lines.join('\n') + '\n');
    return file;
  };
  write('Shape.js', [
    "foam.INTERFACE({ package: 'test.decl', name: 'Shape' });" ]);
  write('Unpackaged.js', [ "foam.CLASS({ name: 'LspUnpackaged' });" ]);
  write('Twin.js', [ "foam.CLASS({ package: 'test.decl', name: 'Twin' });" ]);
  write('Twin.java', [ 'package test.decl;', 'public class Twin {}' ]);
  write('Base.js', [
    "foam.CLASS({ package: 'test.decl', name: 'Base', methods: [ function fromBase() {} ] });" ]);
  write('Leaf.js', [
    "foam.CLASS({ package: 'test.decl', name: 'Leaf', extends: 'test.decl.Base' });" ]);
  var square = write('Square.js', [
    "foam.CLASS({",
    "  package: 'test.decl', name: 'Square', extends: 'foam.dao.ProxyDAO',",
    "  implements: [ 'test.decl.Shape' ],",
    "  properties: [",
    "    { class: 'Int', name: 'sideLength' }",
    "  ],",
    "  methods: [ function measureArea() {} ]",
    "});" ]);
  write('Refine.js', [
    "foam.CLASS({ package: 'test.decl', name: 'Plain' });",
    "foam.CLASS({ refines: 'test.decl.Plain', implements: [ 'test.decl.Shape' ] });" ]);
  write('Tools.java', [
    'package test.decl;',
    'public class Tools {',
    '  public static class Compass implements test.decl.Shape {}',
    '}' ]);

  // Registered, as a demo with no package: is, and so in no list of dotted ids.
  foam.CLASS({ name: 'LspUnpackaged' });
  var reset = function() {
    index.declFiles_ = index.declIndex_ = index.unlisted_ = index.symbolIndex_ = index.javaOnlyRefIndex_ = null;
  };
  // As some demo files do: a class with no package, under the short name of another.
  write('Demo.js', [ "foam.CLASS({ name: 'Base' });" ]);
  // In no POM, and so not what runs under these ids.
  write('Stray.js', [
    "foam.CLASS({ package: 'foam.dao', name: 'ArraySink', extends: 'test.decl.Base' });",
    "foam.CLASS({ refines: 'foam.dao.ArraySink', implements: [ 'test.decl.Shape' ] });" ]);
  // Listed by a POM: a refinement with no name, and a class a file no POM lists declares too.
  var nameless = write('Nameless.js', [ "foam.CLASS({ refines: 'foam.dao.NullDAO', implements: [ 'test.decl.Shape' ] });" ]);
  write('ATwice.js', [ "foam.CLASS({ package: 'test.decl', name: 'Twice', extends: 'test.decl.Base' });" ]);
  var twice = write('Twice.js', [ "foam.CLASS({ package: 'test.decl', name: 'Twice', extends: 'foam.dao.NullDAO' });" ]);
  roots.project = dir;
  reset();
  try {
    index.classDeclared('test.decl.Unread');
    write('Early.js', [ "foam.CLASS({ package: 'test.decl', name: 'Early' });" ]);
    index.refreshDeclarations();
    test(! index.declFiles_ && index.classDeclared('test.decl.Early'), 'a refresh before the full read finds a new class too');
    fs_.unlinkSync(path_.join(dir, 'src', 'Early.js'));
    [ nameless, twice ].forEach(function(f) {
      index.indexFileClasses_(f, [ 'js', 'test' ], path_.join(dir, 'pom.js'), path_.basename(f, '.js'), fs_);
    });
    test(index.getDirectSubtypes('test.decl.Shape').some(function(s) { return s.id === 'foam.dao.NullDAO'; }),
      'a refinement with no name in a file a POM lists makes its class an implementor');
    test(index.getSuperIds('test.decl.Twice').join() === 'foam.dao.NullDAO', 'the parent of a class two files declare is the listed one\'s (got ' + index.getSuperIds('test.decl.Twice') + ')');
    [ nameless, twice, path_.join(dir, 'src', 'ATwice.js') ].forEach(function(f) { fs_.unlinkSync(f); index.dropRefinementsFrom_(f); delete index.pathIndex_[f]; delete index.pomFiles_[f]; });
    delete index.fileIndex_['test.decl.Twice'];
    reset();
    var SQUARE = 'test.decl.Square';
    var ids = function(list) { return list.map(function(s) { return s.id; }).sort().join(); };
    test(index.getDirectSubtypes('foam.dao.ProxyDAO').some(function(s) { return s.id === SQUARE && s.file === square; }),
      'a loaded class lists a subclass that is not loaded');
    var shapes = ids(index.getDirectSubtypes('test.decl.Shape'));
    test(shapes === 'test.decl.Plain,test.decl.Square,test.decl.Tools.Compass',
      'implementors by implements:, by a refinement and by a java member class (got ' + shapes + ')');
    test(implHandler.locationsForClassId('test.decl.Shape').length === 3, 'implementation has the three');

    var supers = tyHandler.supertypes({ data: { classId: SQUARE } }).map(function(s) { return s.detail; });
    test(supers[0] === 'foam.dao.ProxyDAO' && supers[supers.length - 1] === 'foam.lang.FObject',
      'supertypes go from the written parent up the loaded chain (got ' + supers + ')');

    var byShort = index.resolveSymbol('Square');
    test(!! byShort && byShort.classId === SQUARE && byShort.uri === 'file://' + square && byShort.line === 0,
      'a class that is not loaded resolves by its short name (got ' + JSON.stringify(byShort) + ')');
    var property = index.resolveSymbol(SQUARE + '.sideLength');
    test(!! property && property.kind === 7 && property.line === 4, 'and its property by name (got ' + JSON.stringify(property) + ')');
    var method = index.resolveSymbol('Square.measureArea');
    test(!! method && method.kind === 6 && method.line === 6, 'and its method (got ' + JSON.stringify(method) + ')');
    var inherited = index.resolveSymbol(SQUARE + '.delegate');
    test(!! inherited && /\/ProxyDAO\.js$/.test(inherited.uri), 'and a member it inherits (got ' + JSON.stringify(inherited) + ')');
    var fromBase = index.resolveSymbol('test.decl.Leaf.fromBase');
    test(!! fromBase && /\/Base\.js$/.test(fromBase.uri), 'a member of a parent no pom lists and FOAM did not load (got ' + JSON.stringify(fromBase) + ')');
    test(index.getDirectSubtypes('foam.lang.FObject').some(function(s) { return s.id === 'test.decl.Base'; }),
      'a class that writes no extends: is a subtype of FObject');
    var twin = index.resolveSymbol('Twin');
    test(!! twin && ! twin.all && ! twin.javaOnly && /Twin\.js$/.test(twin.uri), 'the .java file of a model that is not loaded is not a second class (got ' + JSON.stringify(twin) + ')');
    test(index.searchSymbols('LspUnpackaged').length === 1, 'symbol search finds a class with no package');
    var member = index.resolveSymbol('Compass');
    test(!! member && member.javaOnly && member.line === 2, 'a java member class resolves by its short name (got ' + JSON.stringify(member) + ')');

    var hover = h.hoverHandler.buildClassHover(SQUARE);
    test(!! hover && /sideLength/.test(hover.contents.value) && /Not loaded/.test(hover.contents.value), 'it has a hover');
    // Registered and not built, as a class whose parent is missing.
    var existsS = index.classExists, declaredS = index.declaredClass, unbuilt, kin;
    try {
      index.classExists = function(id) { return id === SQUARE || existsS.call(this, id); };
      unbuilt = h.hoverHandler.buildClassHover(SQUARE);
      index.classExists = existsS;
      index.declaredClass = function() { return { row: { k: 'RELATIONSHIP', id: 'test.decl.Kin', ln: 1 } }; };
      kin = h.hoverHandler.buildDeclaredHover('test.decl.Kin');
    } finally { index.classExists = existsS; index.declaredClass = declaredS; }
    test(!! unbuilt && /Not loaded/.test(unbuilt.contents.value), 'the hover of a registered class that FOAM cannot build says it is not loaded');
    test(!! kin && /Not loaded/.test(kin.contents.value), 'and so does that of a relationship that is not loaded');
    var propertyHover = h.hoverHandler.buildDeclaredHover(SQUARE, 'sideLength');
    test(!! propertyHover && /test\.decl\.Square\.sideLength/.test(propertyHover.contents.value) && /Int/.test(propertyHover.contents.value),
      'and so has its property (got ' + JSON.stringify(propertyHover) + ')');

    var found = index.searchSymbols('measureArea').concat(index.searchSymbols('Square'));
    test(found.some(function(s) { return s.name === 'measureArea' && s.classId === SQUARE && s.line === 6; }) &&
      found.some(function(s) { return s.name === 'Square' && s.classId === SQUARE && s.line === 0; }),
      'symbol search finds the class and its method');

    var named = "foam.CLASS({\n  package: 'test.decl',\n  name: 'Base'\n});", at = { line: 2, character: 10 };
    var uri = 'file://' + path_.join(dir, 'src', 'Base.js');
    var item = tyHandler.prepare(named, at, uri);
    test(!! item && item[0].detail === 'test.decl.Base', 'a bare name is the file\'s class, not a demo\'s with no package (got ' + JSON.stringify(item && item[0].detail) + ')');
    var under = implHandler.handle("foam.CLASS({ requires: [ 'test.decl.Base' ], methods: [ function f() {\nthis.Base", { line: 1, character: 7 }, uri).map(function(l) { return l.uri; });
    test(under.length === 1 && /Leaf\.js$/.test(under[0]), 'implementation too (got ' + under + ')');
    test(index.getWorld().classId('Base') === null, 'and a written extends: or class: does not name the demo');

    test(ids(index.getDirectSubtypes('test.decl.Base')) === 'test.decl.Leaf', 'a loaded class is listed by its own file only, not by one no POM lists');
    test(ids(index.getDirectSubtypes('test.decl.Shape')).indexOf('ArraySink') === -1, 'nor does a refinement in such a file make it an implementor');

    // Between two clients of the daemon: a changed, a new and a deleted file, .js and .java.
    write('Leaf.js', [ "foam.CLASS({ package: 'test.decl', name: 'Leaf' });" ]);
    write('Later.js', [ "foam.CLASS({ package: 'test.decl', name: 'Later', extends: 'test.decl.Base' });" ]);
    var tools = path_.join(dir, 'src', 'Tools.java');
    write('Tools.java', [ 'package test.decl;', 'public class Tools {}' ]);
    write('Fresh.java', [ 'package test.decl;', 'public class Fresh implements test.decl.Shape {}' ]);
    fs_.unlinkSync(square);
    test(index.refreshDeclarations() === 3, 'the changed, the new and the deleted .js file are read again');
    test(ids(index.getDirectSubtypes('test.decl.Base')) === 'test.decl.Later', 'what a changed file no longer writes is gone, a new file is found');
    var later = ids(index.getDirectSubtypes('test.decl.Shape'));
    test(later === 'test.decl.Fresh,test.decl.Plain', 'a deleted file and a changed or new .java file too (got ' + later + ')');
    test(index.resolveSymbol(SQUARE) === null && index.searchSymbols('Later').some(function(s) { return s.classId === 'test.decl.Later'; }), 'and symbol search');
    fs_.unlinkSync(tools);
    fs_.unlinkSync(path_.join(dir, 'src', 'Fresh.java'));
    write('Leaf.js', [ "foam.CLASS({ package: 'test.decl', name: 'Leaf', extends: 'test.decl.Base' });" ]);
    index.invalidateAll();
    test(ids(index.getDirectSubtypes('test.decl.Base')) === 'test.decl.Later,test.decl.Leaf' &&
      ids(index.getDirectSubtypes('test.decl.Shape')) === 'test.decl.Plain', 'a full reset drops them too');

    var added = write('Circle.js', [ "foam.CLASS({ package: 'test.decl', name: 'Circle', implements: [ 'test.decl.Shape' ] });" ]);
    index.reindexPath(added, 'class');
    test(ids(index.getDirectSubtypes('test.decl.Shape')).indexOf('test.decl.Circle') !== -1, 'a file saved later is read');
  } finally {
    roots.project = saved;
    reset();
    fs_.rmSync(dir, { recursive: true, force: true });
  }
})();

// A relationship, and an interface's own implements:, are in the files only.
var membership = index.resolveSymbol('foam.core.menu.MenuMenuChildrenRelationship');
test(!! membership && /\/menu\/Menu\.js$/.test(membership.uri), 'a relationship is defined where it is declared (got ' + JSON.stringify(membership && membership.uri) + ')');
test(index.searchSymbols('MenuMenuChildrenRelationship').length > 0, 'and symbol search finds it');
// ProxyX and ClientX are written by the interface itself.
['foam.core.auth.resetPassword.ResetPasswordService', 'foam.core.notification.push.PushRegistry'].forEach(function(id) {
  var found = implHandler.locationsForClassId(id).map(function(l) { return l.uri + ':' + l.range.start.line; });
  var own = 'file://' + index.getDeclaringFile(id) + ':' + index.getClassLine(id);
  test(found.length === 1 && found[0] !== own, 'implementation of ' + id + ' lists each place once and not its own (got ' + found + ')');
});

var capable = index.getDirectSubtypes('foam.core.crunch.lite.CapableCompatibleCapability').map(function(s) { return s.id; });
test(capable.indexOf('foam.core.crunch.MinMaxCapability') !== -1, 'implements: that the live class does not keep is read from the file (got ' + capable + ')');

var innerSrc = "foam.CLASS({\n  package: 'test.th',\n  name: 'InnerRequires',\n  classes: [ { name: 'Inner', requires: [ 'foam.u2.tag.Button as Btn' ],\n" +
  "    methods: [ function f() { this.Btn.create(); } ] } ]\n});";
var onBtn = { line: 4, character: innerSrc.split('\n')[4].indexOf('Btn') + 1 };
[ tyHandler, implHandler ].forEach(function(handler) {
  test(handler.resolveClassId_(innerSrc, onBtn, 'Btn', 'file:///nowhere/InnerRequires.js') === 'foam.u2.tag.Button',
    handler.cls_.name + ': a short name of an inner class\'s own requires:');
});
