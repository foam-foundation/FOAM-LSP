/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Find references from what each name means (src/References.js), and the on-disk caches
// and parse workers of the index.

var h = require('./_harness');
var test = h.test, section = h.section;
var index = h.index, cache = h.cache, analyzer = h.analyzer;

index.buildFileIndex();


// Classes of a temp folder, and the references asked about them.
var fsR = require('fs'), pathR = require('path');
var refsDir = fsR.realpathSync(fsR.mkdtempSync(pathR.join(require('os').tmpdir(), 'foam-lsp-refs-')));
var refsFile = function(name, text) {
  var file = pathR.join(refsDir, name);
  fsR.writeFileSync(file, text);
  return file;
};
var model = function(name, body) { return "foam.CLASS({\n  package: 'test.refs',\n  name: '" + name + "',\n" + body + "\n});\n"; };

refsFile('Base.js', model('Base', "  properties: [ 'title', 'firstName' ],\n  methods: [ { name: 'doIt', code: function doIt() {}, javaCode: '/**/' } ]"));
refsFile('Sub.js', model('Sub', "  extends: 'test.refs.Base',\n  properties: [\n    { class: 'String', name: 'other', expression: function(title) { return title; } }\n  ],\n  methods: [\n    function use() { this.title; this.doIt(); }\n  ]"));
refsFile('Over.js', model('Over', "  extends: 'test.refs.Base',\n  methods: [\n    function doIt() { this.title = 'o'; },\n    function again() { this.doIt(); } ]"));
refsFile('Unrelated.js', model('Unrelated', "  properties: [ 'title' ],\n  methods: [ function doIt() { this.title; this.doIt(); } ]"));
refsFile('User.js', model('User', "  requires: [ 'test.refs.Base as Root' ],\n  tableColumns: [ 'title' ],\n  methods: [\n    function make(x) {\n      var r = this.Root.create({ title: 'a' });\n      r.doIt();\n      x.title;\n      foam.core.title.Name;\n    }\n  ]"));
refsFile('Server.js', model('Server', "  javaImports: [ 'test.refs.Base' ],\n  methods: [\n    { name: 'run', args: 'Base b', javaCode: `b.setTitle(b.getTitle()); b.doIt(); String n = b.getFirstName(); Object k = Base.FIRST_NAME;` }\n  ]"));
refsFile('Hand.java', 'package test.refs;\npublic class Hand {\n  void go(Base b) {\n    b.doIt();\n  }\n}\n');

refsFile('Short.js', model('Short', "  extends: 'Base',\n  properties: [\n    { class: 'FObjectProperty',\n      of: 'Base', name: 'held' },\n    { name: 'many',\n      type: 'Base[]' }\n  ],\n  methods: [\n    { name: 'take', args: 'Base b, Int n' }\n  ]"));
refsFile('Number.js', model('Number', "  extends: 'Int',\n  properties: [ { name: 'text',\n    javaType: 'String' } ]"));
refsFile('Elsewhere.js', "foam.CLASS({\n  package: 'test.other',\n  name: 'Elsewhere',\n  properties: [ { class: 'FObjectProperty', of: 'Base', name: 'held' } ]\n});\n");
refsFile('Imports.js', "foam.CLASS({\n  package: 'test.other',\n  name: 'Imports',\n  javaImports: [ 'test.refs.Base' ],\n  properties: [ { name: 'held',\n    javaType: 'Base' } ]\n});\n");
refsFile('Forms.js', model('Forms', "  methods: [\n    { name: 'a', args: [ 'Base c' ] },\n    { name: 'b',\n      args: 'List<Base> d' },\n    { name: 'c', javaType: 'java.util.ArrayList<Base>' },\n    { name: 'd', javaThrows: [ 'Base' ] } ]"));
refsFile('Whole.js', "foam.CLASS({\n  package: 'test.other',\n  name: 'Whole',\n  javaImports: [ 'test.refs.*' ],\n  properties: [ { name: 'held',\n    type: 'Base' } ]\n});\n");
refsFile('Nest.js', model('Nest', "  classes: [ { name: 'Inner', properties: [\n    { class: 'FObjectProperty', of: 'Base', name: 'held' } ] } ]"));
refsFile('LangType.js', "foam.CLASS({\n  package: 'foam.lang',\n  name: 'LangTypeRefs',\n  methods: [ { name: 'a',\n    type: 'String' } ]\n});\n");
refsFile('Exports.js', model('Exports', "  extends: 'test.refs.Base',\n  exports: [ 'doIt as go' ]"));
refsFile('Lone.js', model('Lone', "  properties: [ 'lonely' ],\n  methods: [ function go(x) { x.lonely; } ]"));
refsFile('Gen.js', model('Gen', "  javaImports: [ 'test.refs.Base' ],\n  methods: [\n    function build(cls) {\n      cls.methods.push(foam.java.Method.create({ name: 'x', args: 'Base b',\n        body: `b.doIt();` }));\n      cls.extras.push(foam.java.Code.create({\n        data: `void y(Base z) { z.doIt(); }` }));\n    }\n  ]"));
refsFile('Axiom.js', model('Axiom', "  javaImports: [ 'test.refs.Base' ],\n  axioms: [ { name: 'javaExtras', buildJavaClass: function(cls) {\n    cls.extras.push(foam.java.Code.create({\n      data: `void y(Base z) {\n        z.doIt();\n      }` }));\n  } } ]"));
refsFile('Outer.js', model('Outer', "  classes: [\n    { name: 'Inner', methods: [ function run() { test.refs.Base.create().doIt(); } ] }\n  ]"));

fsR.mkdirSync(pathR.join(refsDir, 'test', 'refs'), { recursive: true });
refsFile('test/refs/Helper.java', 'package test.refs;\npublic class Helper {\n  Opens opens() { return null; }\n}\n');
refsFile('test/refs/Helped.js', model('Helped', "  javaImports: [ 'test.refs.Helper' ],\n  methods: [ { name: 'go', javaCode: `\n    new Helper().opens().stay();\n    new Opens().stay();` } ]"));
refsFile('test/refs/Maker.java', 'package test.refs;\npublic class Maker {\n  void stir() {}\n}\n');
refsFile('test/refs/Made.js', model('Made', "  javaImports: [ 'test.refs.Maker' ],\n  methods: [\n    { name: 'go', javaCode: `new Maker().make().doIt();` },\n    { name: 'mix', javaCode: `new Maker().stir();` }\n  ]"));

fsR.mkdirSync(pathR.join(refsDir, 'shut'));
refsFile('shut/Shut.js', model('Shut', "  properties: [ 'a' ]"));
refsFile('Opens.js', model('Opens', "  requires: [ 'test.refs.Shut' ],\n  methods: [ { name: 'stay', type: 'Void', javaCode: `Shut s = null;` } ]"));

var refsPom = refsFile('pom.js', "foam.POM({\n  name: 'refs',\n  files: [ " +
  [ 'Base', 'Sub', 'Over', 'Unrelated', 'User', 'Server', 'Short', 'Number', 'Elsewhere', 'Imports', 'Exports', 'Lone', 'Gen', 'Axiom', 'Outer', 'Forms', 'Whole', 'Nest', 'LangType', 'test/refs/Made', 'shut/Shut', 'Opens', 'test/refs/Helped' ].map(function(n) { return "{ name: '" + n + "', flags: 'js|java' }"; }).join(', ') + " ],\n  javaFiles: [ { name: 'test/refs/Maker' } ]\n});\n");

var refsOf = function(symbol, context) {
  var handler = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index, cache: cache });
  handler.references.roots = [ refsDir ];
  return handler.referencesFor(symbol, context);
};
// 'File.js:line' of each place.
var placesOf = function(locations) {
  return locations.map(function(l) { return pathR.basename(l.uri) + ':' + ( l.range.start.line + 1 ); }).sort();
};
var lineOf = function(name, needle) {
  return name + ':' + ( fsR.readFileSync(pathR.join(refsDir, name), 'utf8').split('\n').findIndex(function(l) { return l.indexOf(needle) !== -1; }) + 1 );
};

// A promise that never settles would end the run quietly, as a pass.
var within = function(promise) {
  var timer;
  return Promise.race([ promise, new Promise(function(resolve, reject) {
    timer = setTimeout(function() { reject(new Error('the words are not read in 20 s')); }, 20000);
  }) ]).finally(function() { clearTimeout(timer); });
};

module.exports.done = (async function() {
  try {
    // Categories loaded after this one rebuild the index; wait them out, then add the fixture.
    await new Promise(setImmediate);
    // Both put their own console.error in place for a while, and put back what they found.
    var diagnostics = require.cache[require.resolve('./diagnostics')];
    if ( diagnostics ) await diagnostics.exports.done;
    index.reindexPath(refsPom, 'pom');
    var got = await refsOf({ id: 'test.refs.Base', member: 'title' }, { includeDeclaration: false, unsure: true });
    var at = placesOf(got.locations);
    var has = function(p) { return at.indexOf(p) !== -1; };
    test(has(lineOf('Sub.js', 'this.title')), "references: this.title of a subclass (got " + at.join(' ') + ')');
    test(has(lineOf('Sub.js', 'expression: function(title)')), 'references: a parameter of an expression names the property');
    test(has(lineOf('User.js', "create({ title: 'a' })")), 'references: a key of create() on a required alias');
    test(has(lineOf('Server.js', 'b.setTitle')), 'references: getTitle and setTitle in javaCode');
    test(! at.some(function(p) { return p.indexOf('Unrelated.js') === 0; }), "references: another class's title is left out");
    test(! has(lineOf('User.js', 'foam.core.title.Name')), 'references: a package name is no member');
    test(! has(lineOf('User.js', 'x.title')) && got.unsure.some(function(l) {
      return placesOf([ l ])[0] === lineOf('User.js', 'x.title') && l.why === 'receiver unknown';
    }), 'references: a receiver nothing says is listed apart, with why (got ' + JSON.stringify(got.unsure.map(function(l) { return placesOf([ l ])[0] + ' ' + l.why; })) + ')');
    var plain = placesOf(await refsOf({ id: 'test.refs.Base', member: 'title' }));
    test(plain.indexOf(lineOf('User.js', 'x.title')) === -1 && plain.indexOf(lineOf('Base.js', "'title'")) !== -1,
      'references: the plain answer has the declaration and no unsure place');

    var names = placesOf(( await refsOf({ id: 'test.refs.Base', member: 'firstName' }, { includeDeclaration: false }) ));
    test(names.filter(function(p) { return p === lineOf('Server.js', 'b.getFirstName'); }).length === 2,
      'references: the getter and the FIRST_NAME constant of a property (got ' + names.join(' ') + ')');

    var doIt = placesOf(await refsOf({ id: 'test.refs.Base', member: 'doIt' }, { includeDeclaration: false }));
    test(doIt.indexOf(lineOf('Sub.js', 'this.doIt()')) !== -1 && doIt.indexOf(lineOf('User.js', 'r.doIt()')) !== -1 &&
      doIt.indexOf(lineOf('Server.js', 'b.doIt()')) !== -1 && doIt.indexOf(lineOf('Hand.java', 'b.doIt()')) !== -1,
      'references: calls of a method in JavaScript, javaCode and a .java file (got ' + doIt.join(' ') + ')');
    test(! doIt.some(function(p) { return p.indexOf('Unrelated.js') === 0; }), "references: another class's doIt is left out");
    test(doIt.indexOf(lineOf('Over.js', 'this.doIt()')) !== -1, "references: a call on a subclass's override counts for the method");
    var over = placesOf(await refsOf({ id: 'test.refs.Over', member: 'doIt' }, { includeDeclaration: false }));
    test(over.indexOf(lineOf('Sub.js', 'this.doIt()')) === -1, 'references: asked of an override, the calls on another subclass are left out');

    // A class written by its short name, as FOAM reads the key.
    var base = placesOf(await refsOf({ id: 'test.refs.Base' }, { includeDeclaration: false }));
    var lines = function(list, wanted) { return wanted.filter(function(p) { return list.indexOf(p) === -1; }).join(' '); };
    var short = [ "extends: 'Base'", "of: 'Base'", "type: 'Base[]'", "args: 'Base b" ].map(function(n) { return lineOf('Short.js', n); })
      .concat(lineOf('Imports.js', "javaType: 'Base'"));
    test(! lines(base, short), 'references: extends, of, type and args: name a class by its short name (missing ' + lines(base, short) + ')');
    test(! base.some(function(p) { return p.indexOf('Elsewhere.js') === 0; }), 'references: a short name is not a class of another package');
    var ints = placesOf(await refsOf({ id: 'foam.lang.Int' }, { includeDeclaration: false }));
    test(ints.indexOf(lineOf('Number.js', "extends: 'Int'")) !== -1 && ints.indexOf(lineOf('Short.js', 'Int n')) !== -1,
      "references: a foam.lang class by its short name in extends: and args: (got " + ints.filter(function(p) { return /^(Number|Short)/.test(p); }).join(' ') + ')');
    var strings = placesOf(await refsOf({ id: 'foam.lang.String' }, { includeDeclaration: false }));
    test(strings.indexOf(lineOf('Number.js', "javaType: 'String'")) === -1, "references: String of javaType: is Java's");

    var forms = [ "args: [ 'Base c'", "List<Base> d", "ArrayList<Base>", "javaThrows: [ 'Base' ]" ].map(function(n) { return lineOf('Forms.js', n); })
      .concat(lineOf('Whole.js', "type: 'Base'"), lineOf('Nest.js', "of: 'Base'"));
    test(! lines(base, forms), 'references: args: as a list, generics, javaThrows, a whole-package import and an inner class name a class (missing ' + lines(base, forms) + ')');
    test(strings.indexOf('LangType.js:' + lineOf('LangType.js', "type: 'String'").split(':')[1]) === -1, "references: String of type: is Java's in foam.lang too");

    var uses = placesOf(await refsOf({ id: 'test.refs.Base', member: 'doIt' }));
    test(uses.indexOf(lineOf('Exports.js', "'doIt as go'")) !== -1, 'references: a name in exports: is a use');
    test(uses.indexOf(lineOf('Over.js', 'function doIt')) !== -1 && ! uses.some(function(p) { return p.indexOf('Unrelated.js') === 0; }),
      "references: a subclass's override is listed where it is declared");
    test(uses.indexOf(lineOf('Gen.js', 'body:')) !== -1 && uses.indexOf(lineOf('Gen.js', 'data:')) !== -1,
      'references: the body of foam.java.Method and the data of foam.java.Code are Java');

    var lone = placesOf(await refsOf({ id: 'test.refs.Lone', member: 'lonely' }, { includeDeclaration: true }));
    test(lone.indexOf(lineOf('Lone.js', 'x.lonely')) !== -1 && lone.length === 2,
      'references: a declaration alone does not hide the unsure places (got ' + lone.join(' ') + ')');

    // A class whose file may not be read. A user has files open: its use, or the file itself.
    var shutDir = pathR.join(refsDir, 'shut'), shutFile = pathR.join(shutDir, 'Shut.js'), loggedD = console.error;
    var shutUses = async function(what, mode, openFile, before) {
      var asked = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index, cache: cache }), text = fsR.readFileSync(openFile, 'utf8');
      asked.references.roots = [ refsDir ];
      asked.references.openTexts = function() { return new Map([ [ openFile, text ] ]); };
      if ( before ) before(asked.references);
      try {
        fsR.chmodSync(what, 0);
        return await asked.referencesFor({ id: 'test.refs.Shut' }, { includeDeclaration: false }).then(placesOf, function(e) { return [ e.code ]; });
      } finally { fsR.chmodSync(what, mode); }
    };
    console.error = function(text) { if ( String(text).indexOf(shutDir) === -1 ) loggedD.apply(console, arguments); };
    try {
      var opens = pathR.join(refsDir, 'Opens.js');
      var shutGot = [ await shutUses(shutFile, 0o600, opens), await shutUses(shutDir, 0o700, opens), await shutUses(shutDir, 0o700, shutFile),
        await shutUses(shutFile, 0o600, opens, function(refs) { refs.binder.place({ id: 'test.refs.Shut' }); }) ];
    } finally { console.error = loggedD; }
    var shutWant = [ lineOf('Opens.js', 'test.refs.Shut'), lineOf('Opens.js', 'Shut s = null') ].join();
    test(shutGot.every(function(g) { return g.join() === shutWant; }),
      'references: a class whose file or folder may not be read still has its uses, those in Java too (got ' + shutGot.map(String).join(' / ') + ')');

    // Java that names a class whose .java file may not be read.
    var helper = pathR.join(refsDir, 'test/refs/Helper.java'), stays, helped = [];
    console.error = function(text) { if ( ! /Helper\.java|gone\.java/.test(text) ) loggedD.apply(console, arguments); else helped.push(String(text)); };
    try {
      fsR.chmodSync(helper, 0);
      stays = placesOf(await refsOf({ id: 'test.refs.Opens', member: 'stay' }, { includeDeclaration: false }));
      var readIt = require('../lib/files').readText, gone = pathR.join(refsDir, 'gone.java');
      readIt(helper);
      // Read again and shut again, and one that was gone before: one line each.
      fsR.chmodSync(helper, 0o600); readIt(helper); fsR.chmodSync(helper, 0); readIt(helper);
      readIt(gone); fsR.writeFileSync(gone, ''); fsR.chmodSync(gone, 0); readIt(gone);
    } finally { console.error = loggedD; fsR.chmodSync(helper, 0o600); fsR.rmSync(gone, { force: true }); }
    var stayed = 'Helped.js:' + lineOf('test/refs/Helped.js', 'new Opens().stay()').split(':')[1];
    // root reads any file
    if ( process.getuid && process.getuid() !== 0 ) test(stays.join() === stayed && helped.length === 4, 'references: a .java file that may not be read hides only its own names, and is logged once by each reader (got ' + stays.join(' ') + '; ' + helped.length + ' lines)');

    var files = require('../lib/files'), realF = fsR.realpathSync;
    test(files.realPath(pathR.join(opens, 'x')) === pathR.join(opens, 'x'), 'the real path of a file under a plain file is the path as given');
    fsR.realpathSync = function() { throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }); };
    try { var realGot = files.realPath(opens); } catch ( e ) { realGot = e.code; } finally { fsR.realpathSync = realF; }
    test(realGot === 'EIO', 'and a disk error is not hidden (got ' + realGot + ')');

    // A journal in such a folder.
    var usagesJ = index.getJrlUsages;
    index.getJrlUsages = function() { return [ pathR.join(shutDir, 'a.jrl'), opens ].map(function(f) { return { file: f, line: 0, character: 0, length: 1 }; }); };
    fsR.chmodSync(shutDir, 0);
    try { var jrlRows = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index, cache: cache }).journalRows_('test.refs.Shut', new Map()); }
    finally { index.getJrlUsages = usagesJ; fsR.chmodSync(shutDir, 0o700); }
    test(jrlRows.length === 2, 'references: a journal in a folder that may not be read does not hide the next (got ' + jrlRows.length + ')');

    // Open files with three lines the disk does not have.
    var openRefs = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index, cache: cache });
    openRefs.references.roots = [ refsDir ];
    var held = new Map([ 'Base.js', 'Hand.java' ].map(function(n) {
      return [ pathR.join(refsDir, n), '\n\n\n' + fsR.readFileSync(pathR.join(refsDir, n), 'utf8') ];
    }));
    held.set(pathR.join(refsDir, 'open.jrl'), 'p({"class":"foam.lang.Int","name":"a"})\n');
    openRefs.references.openTexts = function() { return held; };
    var moved = placesOf(await openRefs.referencesFor({ id: 'test.refs.Base', member: 'doIt' }));
    var shifted = function(name, needle) { return name + ':' + ( Number(lineOf(name, needle).split(':')[1]) + 3 ); };
    test(moved.indexOf(shifted('Base.js', 'function doIt')) !== -1 && moved.indexOf(lineOf('Base.js', 'function doIt')) === -1,
      "references: a declaration is where the editor's text has it (got " + moved.filter(function(p) { return /^Base/.test(p); }).join(' ') + ')');
    test(moved.indexOf(shifted('Hand.java', 'b.doIt()')) !== -1, "references: an open .java file is read from the editor's text");
    test(placesOf(await openRefs.referencesFor({ id: 'foam.lang.Int' })).indexOf('open.jrl:1') !== -1,
      "references: an open journal is read from the editor's text");

    held.set(pathR.join(refsDir, 'test/refs/Maker.java'), 'package test.refs;\npublic class Maker {\n  Base make() { return null; }\n}\n');
    test(placesOf(await openRefs.referencesFor({ id: 'test.refs.Base', member: 'doIt' })).indexOf('Made.js:' + lineOf('test/refs/Made.js', 'make().doIt()').split(':')[1]) !== -1,
      "references: the members of another class are those of its open .java file");

    var calls = foam.parse.lsp.handlers.CallHierarchyHandler.create({ index: index, cache: cache, references: openRefs.references });
    held = new Map();
    var callers = await calls.incomingCalls({ data: { classId: 'test.refs.Base', memberName: 'doIt' } });
    var from = function(cls) { return callers.filter(function(c) { return c.from.detail === cls; }).map(function(c) { return placesOf([ c.from ])[0]; }).join(); };
    test(from('test.refs.Hand') === lineOf('Hand.java', 'void go'), 'call hierarchy: a .java caller is in its file (got ' + from('test.refs.Hand') + ')');
    test(from('test.refs.Outer.Inner') === lineOf('Outer.js', 'function run'),
      'call hierarchy: a caller in an inner class is where the call is (got ' + from('test.refs.Outer.Inner') + ')');

    test(from('test.refs.Axiom') === lineOf('Axiom.js', 'z.doIt()'),
      'call hierarchy: a caller that is no member of its class is where the call is (got ' + from('test.refs.Axiom') + ')');

    var stirs = await calls.incomingCalls({ data: { classId: 'test.refs.Maker', memberName: 'stir' } });
    test(stirs.length === 1 && stirs[0].from.name === 'mix', 'call hierarchy: the callers of a method only a .java file has (got ' + stirs.map(function(c) { return c.from.name; }).join() + ')');
    var made = fsR.readFileSync(pathR.join(refsDir, 'test/refs/Made.js'), 'utf8').split('\n'), stirLine = made.findIndex(function(l) { return l.indexOf('stir') !== -1; });
    var onStir = await openRefs.handle(made.join('\n'), { line: stirLine, character: made[stirLine].indexOf('stir') + 1 }, 'file://' + pathR.join(refsDir, 'test/refs/Made.js'), {});
    test(placesOf(onStir).indexOf(lineOf('test/refs/Made.js', 'stir').replace('test/refs/', '')) !== -1, 'references: asked at a method only a .java file has (got ' + placesOf(onStir).join(' ') + ')');
    var user = calls.itemFor_('foam.core.auth.User', 'authorizeOnDelete');
    test(/authorizeOnDelete/.test(fsR.readFileSync(user.uri.slice(7), 'utf8').split('\n')[user.selectionRange.start.line]),
      'call hierarchy: a method of a loaded class is at its own line (got ' + ( user.selectionRange.start.line + 1 ) + ')');

    // Outside git, with as many listed files as a project has: git ends before it reads them.
    var noGit = fsR.realpathSync(fsR.mkdtempSync(pathR.join(require('os').tmpdir(), 'foam-lsp-nogit-'))), broken = [];
    var onError = function(e) { broken.push(e.code); };
    process.prependListener('uncaughtException', onError);
    try {
      fsR.writeFileSync(pathR.join(noGit, 'a.js'), 'x.walrus();\n');
      fsR.mkdirSync(pathR.join(noGit, 'locked'), 0);
      fsR.symlinkSync('loop.js', pathR.join(noGit, 'loop.js'));
      var many = foam.parse.lsp.References.create({ index: index });
      many.roots = [ noGit ];
      many.listed_ = function() {
        return Array.from({ length: 4000 }, function(_, i) { return pathR.join(noGit, 'a_file_with_a_long_name_that_a_pom_lists_' + i + '.js'); })
          .concat(pathR.join(noGit, 'locked/in/b.js'));
      };
      var outside = await within(many.find({ id: 'test.refs.Base', member: 'walrus' }));
      await new Promise(function(r) { setTimeout(r, 100); });
      test(! broken.length && outside.unsure.length === 1, 'references: a project outside git with a folder that cannot be read is searched, and nothing breaks (got ' + outside.unsure.length + ' ' + broken.join() + ')');
    } finally {
      process.removeListener('uncaughtException', onError);
      fsR.chmodSync(pathR.join(noGit, 'locked'), 0o700);
      fsR.rmSync(noGit, { recursive: true, force: true });
    }

    // git does not search a submodule from the folder around it, nor a file it ignores.
    var outer = fsR.realpathSync(fsR.mkdtempSync(pathR.join(require('os').tmpdir(), 'foam-lsp-sub-')));
    try {
      var gitIn = function(dir, args) {
        require('child_process').execFileSync('git', [ '-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t' ].concat(args),
          { env: require('../lib/manifest').gitEnv(), stdio: 'ignore' });
      };
      var sub = pathR.join(outer, 'sub');
      fsR.mkdirSync(sub);
      gitIn(outer, [ 'init', '-q' ]);
      // A developer's own git may ignore build/.
      gitIn(outer, [ 'config', 'core.excludesFile', '/dev/null' ]);
      gitIn(sub, [ 'init', '-q' ]);
      fsR.writeFileSync(pathR.join(sub, 'inside.js'), 'a.walrus();\n');
      fsR.writeFileSync(pathR.join(sub, '.gitignore'), 'hidden.js\n');
      fsR.writeFileSync(pathR.join(sub, 'hidden.js'), 'a.walrus();\n');
      gitIn(sub, [ 'add', 'inside.js', '.gitignore' ]);
      gitIn(sub, [ 'commit', '-q', '-m', 'x' ]);
      gitIn(outer, [ 'add', 'sub' ]);
      var words = require('../lib/candidates');
      var inSub = async function() { return ( await words.find([ outer ], [ 'walrus' ]) ).map(function(f) { return pathR.basename(f); }).join(); };
      var asked1 = await inSub();
      await within(words.prepare(outer));
      await within(words.prepare(sub));
      var asked2 = await inSub();
      test(asked1 === 'inside.js' && asked2 === 'inside.js', 'candidates: a submodule is searched (got ' + asked1 + ' / ' + asked2 + ')');
      var listed = [ pathR.join(sub, 'hidden.js'), pathR.join(sub, 'plain.js'), pathR.join(__dirname, 'mcp.js') ];
      fsR.writeFileSync(pathR.join(sub, 'plain.js'), 'a.heron();\n');
      var hidden = async function() { return ( await words.find([ outer ], [ 'walrus' ], listed) ).map(function(f) { return pathR.basename(f); }).join(' '); };
      var hidden1 = await hidden();
      fsR.writeFileSync(pathR.join(sub, '.gitignore'), 'hidden.js\nplain.js\n');
      var hidden2 = await hidden();
      test(hidden1 === 'hidden.js inside.js' && hidden2 === 'hidden.js inside.js plain.js',
        'candidates: the listed files git ignores, as .gitignore is now (got ' + hidden1 + ' / ' + hidden2 + ')');

      // A listing that failed once is asked for again.
      var cpS = require('child_process'), runS = cpS.execFile, loggedS = console.error;
      var copy = pathR.join(outer, 'copy');
      cpS.execFileSync('cp', [ '-R', outer + '/.git', outer + '/sub', fsR.mkdirSync(copy, { recursive: true }) ]);
      cpS.execFile = function(cmd, args, opts, done) {
        return args[1] === copy && args[3] === '-s' ? setImmediate(done, { code: 1 }, '') : runS.apply(cpS, arguments);
      };
      console.error = function(text) { if ( String(text).indexOf(copy) === -1 ) loggedS.apply(console, arguments); };
      var inCopy = async function() { return ( await words.find([ copy ], [ 'walrus' ]) ).map(function(f) { return pathR.basename(f); }).join(); };
      try { await inCopy(); } finally { cpS.execFile = runS; console.error = loggedS; }
      var retried = await inCopy();
      test(retried === 'inside.js', 'candidates: a failed list of submodules is not kept (got ' + retried + ')');

      fsR.mkdirSync(pathR.join(outer, 'build'));
      fsR.writeFileSync(pathR.join(outer, 'build/made.js'), 'a.walrus();\n');
      gitIn(outer, [ 'add', 'build' ]);
      // Where git may not be read the folder is walked. A new time of the index has its submodules listed again.
      var loops = pathR.join(outer, 'loops');
      fsR.mkdirSync(loops);
      fsR.symlinkSync('.git', pathR.join(loops, '.git'));
      fsR.writeFileSync(pathR.join(loops, 'looped.js'), 'a.walrus();\n');
      console.error = function(text) { if ( String(text).indexOf(loops) === -1 ) loggedS.apply(console, arguments); };
      var looped;
      try { looped = ( await words.find([ loops ], [ 'walrus' ]) ).map(function(f) { return pathR.basename(f); }).join(); }
      catch ( e ) { looped = 'threw ' + e.code; }
      finally { console.error = loggedS; }
      test(looped === 'looped.js', 'candidates: a folder whose .git links to itself is searched (got ' + looped + ')');
      for ( var shutGit of [ '.git', '.git/index', 'sub/.git', 'sub/.git/index' ] ) {
        var shutPath = pathR.join(outer, shutGit), modeG = fsR.statSync(shutPath).mode, logged = [], answers = [];
        if ( /index$/.test(shutGit) ) fsR.utimesSync(shutPath, new Date(), new Date());
        fsR.chmodSync(shutPath, 0);
        console.error = function(text) { if ( String(text).indexOf(outer) === -1 ) loggedS.apply(console, arguments); else logged.push(text); };
        try {
          for ( var turn = 0 ; turn < 2 ; turn++ ) answers.push(( await words.find([ outer ], [ 'walrus' ]) ).map(function(f) { return pathR.basename(f); }).join(' '));
        } catch ( e ) { answers.push('threw ' + e.message); }
        finally { console.error = loggedS; fsR.chmodSync(shutPath, modeG); }
        // root reads any folder
        if ( process.getuid && process.getuid() !== 0 ) test(answers.length === 2 && answers.every(function(a) { return a.indexOf('inside.js') !== -1 && ( shutGit === '.git' || a.indexOf('made.js') !== -1 ); }) && logged.length === 1,
          'candidates: a submodule' + ( shutGit === '.git' ? ' is' : ', and a tracked file in build/, are' ) + ' searched with ' + shutGit + ' shut, and the log says so once (got ' + answers.join(' / ') + '; ' + logged.length + ' lines)');
      }

      var listing = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index, cache: cache }).references;
      listing.roots = [ outer ];
      listing.listed_ = function() { return [ pathR.join(sub, 'hidden.js') ]; };
      var walrus = await listing.find({ id: 'test.refs.Base', member: 'walrus' });
      test(walrus.unsure.some(function(r) { return pathR.basename(r.path) === 'hidden.js'; }), 'references: an ignored file a pom lists is read');
      var all = foam.parse.lsp.References.create({ index: index }).listed_().map(function(f) { return pathR.basename(f); });
      test(all.indexOf('Short.js') !== -1 && all.some(function(f) { return /\.java$/.test(f); }), 'references: the files the poms list, .js and .java');
    } finally {
      fsR.rmSync(outer, { recursive: true, force: true });
    }

    // A git folder, asked again once its words are read.
    var repo = fsR.realpathSync(fsR.mkdtempSync(pathR.join(require('os').tmpdir(), 'foam-lsp-words-')));
    try {
      var write = function(name, text) { fsR.writeFileSync(pathR.join(repo, name), text); };
      require('child_process').execFileSync('git', [ 'init', '-q', repo ], { env: require('../lib/manifest').gitEnv() });
      write('.gitignore', 'ignored.js\n');
      write('tracked.js', 'a.zebra(); b$c();\n');
      write('longer.js', 'a.zebras();\n');
      write('ignored.js', 'a.zebra();\n');
      write('edited.js', 'a.lion();\n');
      write('gone.js', 'a.zebra();\n');
      fsR.symlinkSync('tracked.js', pathR.join(repo, 'link.js'));
      require('child_process').execFileSync('git', [ '-C', repo, 'add', 'tracked.js', 'link.js' ], { env: require('../lib/manifest').gitEnv() });
      var candidates = require('../lib/candidates');
      var named = async function(word) {
        return ( await candidates.find([ repo ], [ word ]) ).map(function(f) { return pathR.basename(f); }).join(' ');
      };
      var bySearch = await named('zebra');
      await within(candidates.prepare(repo));
      var byWords = await named('zebra');
      test(bySearch === 'gone.js tracked.js' && byWords === bySearch,
        'candidates: the read words name the files git grep names (got ' + bySearch + ' / ' + byWords + ')');
      write('edited.js', 'a.zebra();\n');
      write('new.js', 'x.zebra$;\n');
      fsR.rmSync(pathR.join(repo, 'gone.js'));
      var after = await named('zebra');
      test(after === 'edited.js new.js tracked.js', 'candidates: a saved, a new and a removed file show (got ' + after + ')');
      test(( await named('b$c') ) === 'tracked.js', 'candidates: a name no single word holds is searched by git');

      // A folder with tracked files that can no longer be read.
      var shut = pathR.join(repo, 'shut'), loggedL = console.error, told = 0, others;
      fsR.mkdirSync(pathR.join(shut, 'deep'), { recursive: true });
      write('shut/in.js', 'a.zebra();\n');
      write('shut/deep/two.js', 'a.zebra();\n');
      require('child_process').execFileSync('git', [ '-C', repo, 'add', 'shut' ], { env: require('../lib/manifest').gitEnv() });
      var readable = await named('zebra');
      console.error = function(text) { if ( String(text).indexOf(shut) === -1 ) loggedL.apply(console, arguments); else told++; };
      try {
        fsR.chmodSync(shut, 0);
        others = await named('zebra').catch(function(e) { return e.code; });
        await words.find([ repo ], [ 'zebra' ], [ 'shut/deep/two.js', 'shut/other/three.js' ].map(function(f) { return pathR.join(repo, f); }));
      } finally { console.error = loggedL; fsR.chmodSync(shut, 0o700); }
      // root reads any folder
      if ( process.getuid && process.getuid() !== 0 ) test(readable === 'edited.js new.js two.js in.js tracked.js' && others === 'edited.js new.js tracked.js' && told === 1,
        'candidates: a tracked folder that can no longer be read is logged once, and the rest searched (got ' + readable + ' / ' + others + ', ' + told + ' lines)');
    } finally {
      fsR.rmSync(repo, { recursive: true, force: true });
    }

    // What every file declares is read in turns, and a file saved meanwhile is read too.
    var fresh = foam.parse.lsp.FoamIndex.create();
    var reading = fresh.readDeclarationsInTurns();
    test(! fresh.declFiles_, 'declarations: nothing is set before every file is read');
    fresh.reindexPath(refsFile('Late.js', model('Late', '')));
    await reading;
    test(Object.keys(fresh.declFiles_ || {}).length > 1000, 'declarations: read in turns, they are there with no other question');
    test(Object.keys(fresh.declarations_().classes).length > 1000 && !! fresh.declaredClass('foam.lang.FObject'),
      'declarations: read in turns they hold the classes of the project');
    test(!! fresh.declaredClass('test.refs.Late'), 'declarations: a file saved while the others are read is not missed');
    refsFile('Script.js', "foam.SCRIPT({ package: 'test.refs', name: 'Script', code: function() {} });\n");
    var withScript = foam.parse.lsp.FoamIndex.create();
    withScript.sourceFiles_ = function() { return { js: [ pathR.join(refsDir, 'Script.js') ], java: new Set() }; };
    await withScript.readDeclarationsInTurns();
    test(withScript.scriptDeclared('test.refs.Script') && ! withScript.scriptDeclared('test.refs.Nowhere'), 'declarations: read in turns they hold the scripts too');
    // Read for one question, then deleted before every file is read.
    var early = foam.parse.lsp.FoamIndex.create(), listed = [ pathR.join(refsDir, 'Script.js') ];
    early.sourceFiles_ = function() { return { js: listed, java: new Set() }; };
    early.classDeclared('test.refs.Nowhere');
    var wasRead = Object.keys(early.scripts_).length;
    listed = [];
    test(wasRead === 1 && ! early.scriptDeclared('test.refs.Script'), 'declarations: a script whose file is gone is not declared (read before: ' + wasRead + ')');

    // A pull or another client's edit, looked for while the files are read.
    for ( var unlisted of [ false, true ] ) {
      var pulled = refsFile('Pulled.js', model('Before', '')), late = foam.parse.lsp.FoamIndex.create();
      if ( unlisted ) late.classDeclared('test.refs.Nowhere');
      late.sourceFiles_ = function() { var files = fresh.sourceFiles_(); return { js: [ pulled ].concat(files.js), java: files.java }; };
      if ( unlisted ) late.refreshDeclarations();
      reading = late.readDeclarationsInTurns();
      refsFile('Pulled.js', model('Afterwards', ''));
      late.refreshDeclarations();
      test(! late.declFiles_, 'declarations: the refresh comes while they are read');
      await reading;
      test(!! late.declaredClass('test.refs.Afterwards') && ! late.declaredClass('test.refs.Before'),
        'declarations: a file that changed while the others are read is read again' + ( unlisted ? ', after classDeclared too' : '' ));
    }

    var again = foam.parse.lsp.FoamIndex.create(), failed = null;
    again.sourceFiles_ = function() { throw new Error('no list'); };
    await again.readDeclarationsInTurns().catch(function(e) { failed = e.message; });
    again.sourceFiles_ = function() { return { js: [ refsFile('Again.js', model('Again', '')) ], java: new Set() }; };
    await again.readDeclarationsInTurns().catch(function() {});
    test(failed === 'no list' && Object.keys(again.declFiles_ || {}).length === 1, 'declarations: a read that failed is tried again by the next question');

    // The text of a class's file is kept, until the file changes.
    var binder = foam.parse.lsp.JavaBinder.create({ index: index });
    var kept = refsFile('Kept.js', model('Kept', ''));
    var before = binder.textOf_(binder.world.file(kept));
    refsFile('Kept.js', model('Kept', "  properties: [ 'later' ]"));
    test(before.indexOf('later') === -1 && binder.textOf_(binder.world.file(kept)).indexOf('later') !== -1,
      "references: a saved file's text is read again");

    // A class only its own file declares is known while that file is read, and no longer.
    refsFile('ALoose.js', "foam.LIB({\n  name: 'test.refs.Loose',\n  methods: [ function getTitle() { return test.refs.Loose.getTitle(); } ]\n});\n");
    refsFile('Caller.js', model('Caller', "  methods: [ function go(o) { o.getTitle(); } ]"));
    var looseRefs = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index, cache: cache }).references;
    looseRefs.roots = [ refsDir ];
    // One turn for every file, so what one file leaves the next one finds.
    Object.defineProperty(looseRefs, 'SLICE_MS', { value: 1e9 });
    looseRefs.binder.infer = { receiver: function() { return { classes: [ 'test.refs.Loose' ], sure: true }; } };
    var callerListed = async function() {
      var found = await looseRefs.find({ id: 'test.refs.Base', member: 'title' });
      return found.unsure.filter(function(r) { return pathR.basename(r.path) === 'Caller.js'; }).length;
    };
    // ALoose.js is read before Caller.js: the second question has its answer for Loose.
    var withLoose = await callerListed();
    fsR.renameSync(pathR.join(refsDir, 'ALoose.js'), pathR.join(refsDir, 'ZLoose.js'));
    var looseLast = await callerListed();
    test(withLoose === 1 && looseLast === 1,
      'references: what one file alone declares is not carried to the next (got ' + withLoose + ' / ' + looseLast + ')');

    // The word search, watched: which git commands it runs, and what it logs. Other groups of
    // this process run at the same time: only what names these two folders counts.
    var cp = require('child_process'), manifest = require('../lib/manifest');
    var run = cp.execFile, logged = console.error, asked = [], said = [], answer = null;
    var watched = fsR.realpathSync(fsR.mkdtempSync(pathR.join(require('os').tmpdir(), 'foam-lsp-turns-')));
    var plainDir = fsR.realpathSync(fsR.mkdtempSync(pathR.join(require('os').tmpdir(), 'foam-lsp-plain-')));
    var ours = function(text) { return String(text).indexOf(watched) !== -1 || String(text).indexOf(plainDir) !== -1; };
    cp.execFile = function(cmd, args, opts, done) {
      if ( ! Array.isArray(args) || ! ours(args[1]) ) return run.apply(cp, arguments);
      asked.push(args[2]);
      return answer && answer(args, done) || run.apply(cp, arguments);
    };
    console.error = function(text) { if ( ours(text) ) said.push(String(text)); else logged.apply(console, arguments); };
    try {
      var at = function(name) { return pathR.join(watched, name); };
      var git = function(args) { require('child_process').execFileSync('git', [ '-C', watched ].concat(args), { env: manifest.gitEnv() }); };
      var words = require('../lib/candidates');
      var find = async function(dir) {
        asked = [];
        return ( await words.find([ dir || watched ], [ 'otter' ]) ).map(function(f) { return pathR.basename(f); }).join(' ');
      };
      git([ 'init', '-q' ]);
      fsR.mkdirSync(at('sub'));
      [ 'sub/in.js', 'dropped.js', 'size.js', 'time.js' ].forEach(function(n) { fsR.writeFileSync(at(n), 'a.heron();\n'); });
      var then = new Date(2020, 0, 1);
      fsR.utimesSync(at('size.js'), then, then);
      fsR.utimesSync(at('time.js'), then, then);
      git([ 'add', '-A' ]);
      await find();
      test(asked.indexOf('grep') !== -1, 'candidates: a first question asks git grep (got ' + asked.join(' ') + ')');
      for ( var n = 0 ; n < 200 && asked.indexOf('grep') !== -1 ; n++ ) {
        await new Promise(function(r) { setTimeout(r, 20); });
        await find();
      }
      test(asked.indexOf('grep') === -1 && asked.indexOf('ls-files') !== -1,
        'candidates: a first question has the words read for the next (got ' + asked.join(' ') + ')');
      fsR.writeFileSync(at('size.js'), 'a.otter();a.otter();\n');
      fsR.utimesSync(at('size.js'), then, then);
      fsR.writeFileSync(at('time.js'), 'a.otter();\n');
      fsR.rmSync(at('dropped.js'));
      fsR.rmSync(at('sub'), { recursive: true });
      fsR.writeFileSync(at('sub'), '');
      said = [];
      var seen = await find();
      test(seen === 'size.js time.js' && asked.indexOf('grep') === -1 && ! said.length,
        'candidates: a new size or time is read, a removed file or folder is not (got ' + seen + ' ' + said.join() + ')');

      var lstat = fsR.lstatSync;
      fsR.lstatSync = function(f) {
        if ( f === at('time.js') ) throw Object.assign(new Error('EIO'), { code: 'EIO' });
        return lstat.apply(this, arguments);
      };
      var unread = '';
      try { await find(); } catch ( e ) { unread = e.code; }
      finally { fsR.lstatSync = lstat; }
      test(unread === 'EIO', 'candidates: only a gone file is passed over (got ' + unread + ')');

      answer = function(args, done) { if ( args[2] === 'ls-files' ) { done({ code: 1 }, ''); return true; } };
      said = [];
      await find();
      test(asked.indexOf('grep') !== -1 && /ls-files/.test(said.join()), 'candidates: a failing listing is logged and git grep asked');
      answer = function(args, done) { if ( args[2] === 'grep' ) { done(null, 'nothing.js\0'); return true; } };
      fsR.rmSync(at('.git'), { recursive: true });
      said = [];
      test(( await find() ) === '' && ! said.length, 'candidates: a named file that is gone is left out, and no repository says nothing');
      answer = function(args, done) { if ( args[2] === 'grep' ) { done(null, 'size.js/in.js\0'); return true; } };
      said = [];
      test(( await find() ) === '' && /cannot read .*in\.js.*ENOTDIR/.test(said.join()), 'candidates: only a gone file is left out quietly (got ' + said.join() + ')');
      answer = null;

      // Words read ahead: the first search opens no file.
      var readFile = fsR.readFileSync, opened = 0;
      fsR.writeFileSync(pathR.join(plainDir, 'y.js'), 'a.otter();\n');
      require('child_process').execFileSync('git', [ 'init', '-q', plainDir + '/y' ], { env: manifest.gitEnv() });
      fsR.writeFileSync(pathR.join(plainDir, 'y', 'z.js'), 'a.otter();\n');
      await within(words.prepare(pathR.join(plainDir, 'y')));
      fsR.readFileSync = function(f) { if ( String(f).indexOf(plainDir) === 0 ) opened++; return readFile.apply(this, arguments); };
      try { var ahead = await find(pathR.join(plainDir, 'y')); }
      finally { fsR.readFileSync = readFile; }
      test(ahead === 'z.js' && opened === 0 && asked.indexOf('grep') === -1,
        'candidates: the words are read once, ahead of the search (got ' + ahead + ', ' + opened + ' read)');
      fsR.rmSync(pathR.join(plainDir, 'y'), { recursive: true });
      fsR.rmSync(pathR.join(plainDir, 'y.js'));

      fsR.writeFileSync(pathR.join(plainDir, 'x.js'), 'a.otter();\n');
      said = [];
      await within(words.prepare(plainDir));
      test(( await find(plainDir) ) === 'x.js' && ! said.length, 'candidates: a folder of no repository is walked, with nothing logged (got ' + said.join() + ')');
    } finally {
      cp.execFile = run;
      console.error = logged;
      fsR.rmSync(watched, { recursive: true, force: true });
      fsR.rmSync(plainDir, { recursive: true, force: true });
    }

    // A clock of 10 ms a look: every second item ends a turn.
    var clock = Date.now, ms = 0, turns = 0, going = true;
    // For inTurns.js alone: the other groups of this process look at the clock meanwhile.
    Date.now = function() { return /inTurns\.js/.test(new Error().stack) ? ms += 10 : clock.call(Date); };
    ( function tick() { setImmediate(function() { if ( going ) { turns++; tick(); } }); } )();
    try { await require('../lib/inTurns')([ 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 ], function() {}); }
    finally { Date.now = clock; going = false; }
    test(turns === 5, 'in turns: the loop is given back each time the slice is over (got ' + turns + ')');

    // What is read for declarations, and what is kept of it.
    var srcRoot = fsR.mkdtempSync(pathR.join(require('os').tmpdir(), 'foam-lsp-src-')), roots = globalThis.__foamLSPRoots__;
    [ 'src/node_modules', 'src/.hidden', 'src/in' ].forEach(function(d) { fsR.mkdirSync(pathR.join(srcRoot, d), { recursive: true }); });
    [ 'src/in/A.js', 'src/in/B.java', 'src/in/c.txt', 'src/node_modules/d.js', 'src/.hidden/e.js' ].forEach(function(f) { fsR.writeFileSync(pathR.join(srcRoot, f), ''); });
    try {
      globalThis.__foamLSPRoots__ = { project: srcRoot };
      var listing = foam.parse.lsp.FoamIndex.create().sourceFiles_();
      var under = function(files) { return Array.from(files).filter(function(f) { return f.indexOf(srcRoot) === 0; }).map(function(f) { return pathR.basename(f); }).join(); };
      test(under(listing.js) === 'A.js' && under(listing.java) === 'B.java' && listing.js.length > 1000,
        'declarations: the sources under src/ and what poms list (got ' + under(listing.js) + ' / ' + under(listing.java) + ', ' + listing.js.length + ')');
    } finally {
      globalThis.__foamLSPRoots__ = roots;
      fsR.rmSync(srcRoot, { recursive: true, force: true });
    }
    test(fresh.declSaved_ === null && fresh.declReading_ === null && fresh.srcJava_.size > 0 && Object.keys(fresh.declFiles_).length > 1000,
      'declarations: read in turns they are kept, and the reading is over');
    var listed = 0, listFiles = fresh.sourceFiles_;
    fresh.sourceFiles_ = function() { listed++; return listFiles.apply(this, arguments); };
    await fresh.readDeclarationsInTurns();
    test(listed === 0, 'declarations: they are read once');
    var into = { 'no/such.js': [] };
    fresh.readDeclarations_('no/such.js', into);
    test(! ( 'no/such.js' in into ), 'declarations: a file that is gone leaves no rows');
    var atOnce = foam.parse.lsp.FoamIndex.create(), slow = atOnce.readDeclarationsInTurns();
    atOnce.declarations_();
    var first = atOnce.declFiles_;
    await slow;
    test(atOnce.declFiles_ === first && atOnce.srcJava_.size > 0 && Object.keys(first).length > 1000,
      'declarations: asked for while they are read, they are read at once and kept');

    var waited = 0, inTurns = index.readDeclarationsInTurns;
    index.readDeclarationsInTurns = function() { waited++; return inTurns.apply(this, arguments); };
    try {
      await foam.parse.lsp.handlers.ReferencesHandler.create({ index: index, cache: cache }).handle('', { line: 0, character: 0 });
      var byHandler = waited;
      await refsOf({ id: 'test.refs.Base', member: 'title' });
      test(byHandler === 1 && waited > byHandler, 'references: a question waits for the declarations before it looks anything up');
    } finally {
      delete index.readDeclarationsInTurns;
    }

    // A class's text is kept, a few hundred of them.
    var entry = binder.world.file(refsFile('Held.js', model('Held', '')));
    var held = binder.textOf_(entry);
    refsFile('Held.js', 'changed');
    test(binder.textOf_(entry) === held, "references: a file's entry keeps its text");
    for ( var k = 0 ; binder.texts_.size < 200 ; k++ ) binder.texts_.set(k, '');
    binder.textOf_(binder.world.file(refsFile('More.js', model('More', ''))));
    test(binder.texts_.size === 200, 'references: the texts kept are bounded (got ' + binder.texts_.size + ')');
    var lineAt = function(text, offset) { var p = binder.place_('f', text, offset, 1); return p.line + ':' + p.character; };
    test(lineAt('a\nbb\ncc', 6) === '2:1' && lineAt('abcdefg', 6) === '0:6', 'references: a place is counted in its own text');

    // The files whose classes are found only while they are the open one.
    var alone = function(m) {
      var world = foam.parse.lsp.World.create({ index: {
        getRefinements: function(id) { return id === 'a.Listed' ? [ { path: 'f' } ] : []; },
        getDeclaringFile: function(id) { return id === 'a.Outer' ? 'f' : null; }
      } });
      world.opened = { path: 'f', models: [ Object.assign({ id: '', refines: '' }, m) ] };
      return world.openedAlone_();
    };
    test(! alone({ id: 'a.Outer' }) && ! alone({ id: 'a.Outer.Inner' }) && ! alone({ refines: 'a.Listed' }) &&
      alone({ id: 'a.Loose' }) && alone({ refines: 'a.Loose' }),
      'references: a listed class, its inner classes and a listed refinement are every file\'s');

    var klass = placesOf(await refsOf({ id: 'test.refs.Base' }, { includeDeclaration: false }));
    test([ lineOf('Sub.js', 'extends:'), lineOf('User.js', 'as Root'), lineOf('User.js', 'this.Root.create'), lineOf('Server.js', 'javaImports') ]
      .every(function(p) { return klass.indexOf(p) !== -1; }),
      'references: a class in extends:, requires:, by its alias and in javaImports (got ' + klass.join(' ') + ')');

  } catch (e) {
    test(false, 'references threw: ' + e.stack);
  } finally {
    fsR.rmSync(refsDir, { recursive: true, force: true });
  }
})();

// === reverse maps: a refines: block's requires: ===
section('getRequirers — a refinement that alone requires a class');
(function() {
  foam.CLASS({ refines: 'foam.core.ticket.Ticket', name: 'RefsTicketRefinement', requires: [ 'foam.u2.Tab' ] });
  index.invalidateAll();
  test(index.getRequirers('foam.u2.Tab').some(function(id) { return /RefsTicketRefinement$/.test(id); }),
    'the refinement is listed as a requirer');
})();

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

// A cache is keyed on the class ids and on the parse sources of foam3 and the LSP.
section('FoamIndex.diskCache_ — the cache key');

var shellCacheDir = process.env.FOAM_LSP_CACHE_DIR, cacheDir = null;
try {
  cacheDir = process.env.FOAM_LSP_CACHE_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'foam-lsp-cache-'));
  index.diskCaches_ = {};
  var cached = index.getFilePath('foam.u2.DetailView');
  var open = function() { return index.diskCache_('jrl-refs', 'usageCacheKey_'); };
  open().put(cached, require('fs').statSync(cached), []);
  index.saveDiskCaches_();

  // A class registered since the save can change what an unchanged file
  // harvests, so a boot with one more class must not use the saved file.
  index.diskCaches_ = {};
  test(open().loaded === true, 'fixture: the saved cache loads before a class is added');
  foam.CLASS({ package: 'lsptest.usagecache', name: 'Added' });
  index.diskCaches_ = {};
  test(open().loaded === false, 'a boot with a newly registered class ignores the saved cache');
  open().put(cached, require('fs').statSync(cached), []);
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
    try { return index.diskCache_('jrl-refs', 'usageCacheKey_'); } finally {
      roots.foam3 = real; index.sourceKey__ = key; globalThis.__foamLSPInitSourceHash__ = init; index.diskCaches_ = {};
    }
  }
  test(cacheWithFoam3(roots.foam3, true).loaded === true, 'fixture: the saved cache loads with the real foam3');
  test(cacheWithFoam3(copyRoot, true).loaded === true, 'fixture: an unchanged copy of foam3/src/foam/parse loads the same cache');
  var initHash = sourceHash(copyRoot);
  fsT.appendFileSync(copyParseJs, '\n// changed\n');
  test(cacheWithFoam3(copyRoot, true).loaded === false, 'a change to a foam3 foam/parse file invalidates the saved cache at the next boot');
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

  // FOAM_LSP_NO_CACHE: no cache object.
  process.env.FOAM_LSP_NO_CACHE = '1';
  var noCache;
  try {
    index.diskCaches_ = {};
    noCache = index.diskCache_('jrl-refs', 'usageCacheKey_');
  } finally {
    delete process.env.FOAM_LSP_NO_CACHE;
  }
  test(noCache === null, 'FOAM_LSP_NO_CACHE turns the disk cache off');
} catch (err) {
  test(false, 'cache key section threw: ' + err.message);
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
  var reads = index.fileModelReads_ || 0;
  var rows2 = index.fileModelSummary_(viewFile2, fs2);
  test(index.fileModelReads_ === reads, 'a second boot answers from the saved cache with no parse');
  test(JSON.stringify(rows2) === JSON.stringify(rows), 'cached rows equal the parsed rows');

  index.diskCaches_['file-models'].files[viewFile2].mtimeMs = 1;
  index.fileModelSummary_(viewFile2, fs2);
  test(index.fileModelReads_ === reads + 1, 'a file whose mtime changed is parsed again');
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

  process.env.FOAM_LSP_CACHE_DIR = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-cache-'));
  index.diskCaches_ = {};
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
    var staleJob = index.startJob_('models', staleFiles, {});
    // A job whose checkout changed while it ran: its rows are dropped.
    var staleDir = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-stale-'));
    fsH.writeFileSync(pathH.join(staleDir, 'out.json'), JSON.stringify({ results: { a: 1 }, skipped: 0, failed: [] }));
    var staleGot = index.waitJob_({ mode: 'models', dir: staleDir, out: pathH.join(staleDir, 'out.json'), startedAt: Date.now(),
      child: { exitCode: 0, signalCode: null, kill: function() {} } });
  } finally {
    cpS.spawn = spawnS;
    delete index.sourceKey_;
    console.error = errS;
    if ( noWorkersS !== undefined ) process.env.FOAM_LSP_NO_WORKERS = noWorkersS;
    if ( staleJob ) fsH.rmSync(staleJob.dir, { recursive: true, force: true });
  }
  test(staleJob === null && spawnsS === 0 && staleTraces.some(function(t) { return /harvest models: the LSP or foam3 parse sources changed since the LSP started; the LSP parses the files itself$/.test(t); }),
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

  // A read of a pipe nobody writes to stalls its worker; the coordinator must still finish.
  var stall = function(file) { require('child_process').execFileSync('mkfifo', [ file ]); };
  var stallDir  = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-stall-'));
  var stallFile = pathH.join(stallDir, 'Stall.js');
  stall(stallFile);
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
  for ( var o = 0, orphans = '?' ; o < 50 && orphans ; o++ ) {
    if ( o ) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    orphans = ( require('child_process').spawnSync('pgrep', [ '-f', earlyDir ], { encoding: 'utf8' }).stdout || '' ).trim();
  }
  fsH.rmSync(earlyDir, { recursive: true, force: true });
  fsH.rmSync(stallDir, { recursive: true, force: true });
  test(early && /ended before every worker finished/.test(early.failed.join()),
    'a coordinator stopped mid-run still writes its result: ' + JSON.stringify(early));
  test(orphans === '', 'no worker outlives a coordinator stopped mid-run: ' + orphans);

  // The LSP that started a job exits mid-run: the job stops and removes its folder (startJob_'s ipc channel).
  var goneDir = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-gone-'));
  var goneStall = pathH.join(goneDir, 'Stall.js');
  stall(goneStall);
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
  // A job past its time is killed and writes what it has done (nothing here): waitJob_ still cleans up. On a busy
  // machine the job may still write, so the folder cannot go yet: then the exit listener stays for it.
  var lateDir = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'foam-lsp-late-'));
  var lateStall = pathH.join(lateDir, 'Stall.js'), lateFiles = [];
  stall(lateStall);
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
  test(! lateThrew && ( lateGot === null || ( lateGot && Object.keys(lateGot).length === 0 ) ) && lateLeft === lateListener && !! lateJob && lateJob.killed === true,
    'a killed late job answers no rows and is cleaned up (threw: ' + lateThrew + ', got: ' + JSON.stringify(lateGot) + ', folder left: ' + lateLeft + ', exit listener left: ' + lateListener + ')');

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
    var cleanKept = process.listeners('exit').indexOf(cleanJob.drop) !== -1;
    index.waitJob_(cleanJob);
    var cleanGone = ! fsH.existsSync(cleanDir) && process.listeners('exit').indexOf(cleanJob.drop) === -1;
  } catch ( e ) {
    cleanThrew = e.message;
  } finally {
    fsH.rmSync = rmH;
    console.error = errC;
  }
  process.removeListener('exit', cleanJob.drop);
  fsH.rmSync(cleanDir, { recursive: true, force: true });
  test(! cleanThrew && cleanGot === null && cleanKept && cleanTraces.some(function(t) { return /harvest cleanup/.test(t); }),
    'a failed cleanup is logged and keeps the exit listener (threw: ' + cleanThrew + ', kept: ' + cleanKept + ')');
  test(cleanGone, 'one that works removes the folder and the exit listener');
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
    var ipcJob = index.startJob_('models', fakeFiles, {});
    var dropOnExit = !! ipcJob && process.listeners('exit').indexOf(ipcJob.drop) !== -1;
    if ( ipcJob ) ipcJob.drop();
    var dropRemoved = !! ipcJob && ! fsH.existsSync(ipcJob.dir);
    console.error = function() {};
    if ( ipcJob ) index.waitJob_(ipcJob);
    var dropAfterWait = !! ipcJob && process.listeners('exit').indexOf(ipcJob.drop) !== -1;
    cpH.spawn = function() { return { pid: undefined, channel: undefined, on: function(ev) { failEvents.push(ev); } }; };
    fsH.mkdtempSync = function(p) { return madeDir = mkdtempH.apply(fsH, arguments); };
    var failedJob = index.startJob_('models', fakeFiles, {});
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
    fsH.mkdirSync(jobDir);
    var noOut = index.waitJob_(fakeJob(1));
  } finally {
    console.error = errH;
  }
  test(shortGot && shortGot.a === 1, 'waitJob_ returns the results part of the file');
  test(traces.some(function(t) { return /harvest models: 2 files skipped; a worker exited with 1 holding 40 files: boom/.test(t); }),
    'skipped files and a dead worker are logged as harvest models: ' + JSON.stringify(traces));
  test(noOut === null, 'a coordinator that exited without a result gives none');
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
  var rowsOf = function(name) { return index.serviceRows_().filter(function(r) { return r.name === name; }).length; };
  index.diskCaches_ = {};
  index.services_ = null;
  test(rowsOf('lsptestSvcOne') === 1, 'a CSpec name in a services.jrl is a row');
  index.saveDiskCaches_();

  // A restart, then the save of an edited services.jrl (what reindexFile calls).
  index.diskCaches_ = {};
  fsS.writeFileSync(sf, 'p({"class":"foam.core.boot.CSpec","name":"lsptestSvcOne"})\np({"class":"foam.core.boot.CSpec","name":"lsptestSvcTwo"})\n');
  index.invalidateJrlUsageIndex(sf);
  test(rowsOf('lsptestSvcTwo') === 1, 'a CSpec added to a services.jrl shows after the save');
  test(rowsOf('lsptestSvcOne') === 1, 'the CSpec already there still shows');
  index.getServiceJournalFiles = origSvc;
  index.services_ = null;
  index.diskCaches_ = {};
  delete process.env.FOAM_LSP_CACHE_DIR;
} catch (err) {
  index.getServiceJournalFiles = origSvc;
  test(false, 'cspecRows_ cache section threw: ' + err.message);
}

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
