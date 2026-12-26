/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// lib/infer: the classes `obj` can be in each `obj.name` of a project, one case per rule.
// The projects are small and written here; no class of them is loaded.

var h    = require('./_harness');
var fs   = require('fs');
var path = require('path');
var test = h.test, section = h.section;

var project = require('../lib/infer/project');

var BASE = fs.readFileSync(path.join(__dirname, 'fixtures', 'infer', 'base.js'), 'utf8');

// `files`: name -> text. A text may be made of more than one foam call.
function run(files) {
  var sources = Object.keys(files).map(function(rel) { return { rel: rel, read: function() { return files[rel]; } }; });
  sources.push({ rel: 'base.js', read: function() { return BASE; } });
  var result = project.run(sources, function() {});
  // The row at the end of the name that ends `snippet`, of the file `rel`.
  result.at = function(rel, snippet) {
    var at = files[rel].indexOf(snippet);
    if ( at === -1 || files[rel].indexOf(snippet, at + 1) !== -1 ) throw new Error('not once in ' + rel + ': ' + snippet);
    return result.rows[rel][at + snippet.length];
  };
  return result;
}

function is(result, rel, snippet, classes, message) {
  var row = result.at(rel, snippet) || [];
  var got = ( row[0] === 0 ? 'guess ' : '' ) + row.slice(1).join();
  test(got === classes, message + ( got === classes ? '' : ': ' + ( got || 'no answer' ) ));
}

// A class `t.B` with a property and a method, and `t.C` with others, then `body` as
// the methods, properties or whatever else of `t.A`.
var B = `foam.CLASS({ package: 't', name: 'B', properties: [ 'bName', { class: 'FObjectProperty', of: 't.C', name: 'next' } ], methods: [ function go() {} ] });
foam.CLASS({ package: 't', name: 'C', properties: [ 'cName' ] });
foam.CLASS({ package: 't', name: 'BDAOHolder', properties: [ { class: 'foam.dao.DAOProperty', of: 't.B', name: 'things' } ] });`;

function a(body) {
  return `foam.CLASS({ package: 't', name: 'A', requires: [ 't.B', 't.C' ], ${body} });`;
}

function methods(text) { return a('methods: [ ' + text + ' ]'); }

var r;

section('infer — declarations');

r = run({ 'b.js': B, 'a.js': methods(`function f() {
  var b = this.B.create();
  b.bName;
  b.next.cName;
}`) });
is(r, 'a.js', 'b.bName', 't.B', 'X.create() of a required class is an X');
is(r, 'a.js', 'b.next.cName', 't.C', 'a property with an of: holds that class');

r = run({ 'b.js': B, 'a.js': methods(`{ name: 'f', args: 'Context x, t.B arg', code: function(x, arg) { arg.bName; } }`) });
is(r, 'a.js', 'arg.bName', 't.B', 'a parameter typed in args:');

r = run({ 'b.js': B + `
foam.RELATIONSHIP({ sourceModel: 't.B', targetModel: 't.C', forwardName: 'parts', inverseName: 'whole' });`,
  'a.js': methods(`function f(c) {
  this.B.create().parts.find(1).then(p => p.cName);
}`) });
is(r, 'a.js', 'p.cName', 't.C', 'a relationship gives its source a DAO of the target');

r = run({ 'b.js': `foam.CLASS({ package: 't', name: 'M', methods: [ function mixed() {} ] });
foam.CLASS({ package: 't', name: 'B', mixins: [ 't.M' ], properties: [ 'bName' ] });
foam.CLASS({ refines: 't.B', properties: [ 'added' ] });`, 'a.js': methods(`function f() {
  var b = this.B.create();
  b.mixed();
  b.added;
}`) });
is(r, 'a.js', 'b.mixed', 't.B', 'a member of a mixin');
is(r, 'a.js', 'b.added', 't.B', 'a member of a refinement');

r = run({ 'b.js': `foam.ENUM({ package: 't', name: 'B', values: [ 'ON' ] });
foam.FSM({ package: 't', name: 'C', values: [ { name: 'OPEN', transitions: [] } ] });`, 'a.js': methods(`function f() {
  this.B.ON.label;
  this.C.OPEN.transitions;
}`) });
is(r, 'a.js', 'this.B.ON.label', 't.B', 'an enum value is an instance of its enum');
is(r, 'a.js', 'this.C.OPEN.transitions', 't.C', 'an enum declared by a call of its own takes from the enum classes');

r = run({ 'b.js': B, 'a.js': a(`constants: { FIRST: 1 }, properties: [ { class: 'String', name: 'longName' } ],
  methods: [ function f() {
    this.cls_.LONG_NAME.label;
    this.B.EMPTY = this.C.create();
  }, function g() { this.B.EMPTY.cName; } ]`) });
is(r, 'a.js', 'LONG_NAME.label', 'foam.lang.String', 'the constant of a property is its property object');
is(r, 'a.js', 'this.B.EMPTY.cName', 't.C', 'a static assigned after the declaration');

r = run({ 'b.js': `foam.LIB({ name: 't.util', methods: [ function make(x) { return x; } ] });` + B,
  'a.js': methods(`function f() {
  t.util.make(this.B.create()).bName;
  foam.lookup('t.C').create().cName;
}`) });
is(r, 'a.js', 'bName', 't.B', 'a function of a LIB returns what its body does');
is(r, 'a.js', 'cName', 't.C', 'foam.lookup of a written name');

section('infer — values over the project');

r = run({ 'b.js': B, 'a.js': methods(`function f() {
  this.helper(this.B.create());
  this.made().cName;
}, function helper(p) { p.bName; }, function made() { return this.C.create(); }`) });
is(r, 'a.js', 'p.bName', 't.B', 'a parameter is what the call sites hand over');
is(r, 'a.js', 'made().cName', 't.C', 'a method returns what its body does');

r = run({ 'b.js': B, 'a.js': a(`properties: [ { name: 'made', factory: function() { return this.B.create(); } }, 'set' ],
  methods: [ function f() { this.set = this.C.create(); }, function g() { this.made.bName; this.set.cName; } ]`) });
is(r, 'a.js', 'this.made.bName', 't.B', 'a property holds what its factory makes');
is(r, 'a.js', 'this.set.cName', 't.C', 'a property holds what is assigned to it');

r = run({ 'b.js': B, 'a.js': methods(`function f(x) {
  var o = { k: this.B.create(), 'two': this.C.create() };
  o.k.bName;
  var list = [ this.B.create() ];
  list.push(this.B.create());
  list.forEach(function(one) { one.go(); });
  list.map(v => v.next)[0].cName;
  for ( var item of list ) item.next;
}`) });
is(r, 'a.js', 'o.k.bName', 't.B', 'a key of an object literal');
is(r, 'a.js', 'one.go', 't.B', 'a callback of an array method gets its element');
is(r, 'a.js', ')[0].cName', 't.C', 'map() holds what the callback returns');
is(r, 'a.js', 'item.next', 't.B', 'for of takes an element');

r = run({ 'b.js': B, 'a.js': a(`imports: [ 'bDAO', 'holder' ], exports: [ 'mine' ], properties: [ { name: 'mine', factory: function() { return this.C.create(); } } ],
  methods: [ async function f() {
    var found = await this.bDAO.find(1);
    found.bName;
    var sink = await this.bDAO.where(true).select();
    sink.array[0].go();
  } ]`), 'user.js': `foam.CLASS({ package: 't', name: 'U', imports: [ 'mine' ], methods: [ function f() { this.mine.cName; } ] });`,
  'services.jrl': `p({ name: 'bDAO', serviceScript: "return new foam.dao.EasyDAO.Builder(x).setOf(t.B.getOwnClassInfo()).build();" })` });
is(r, 'a.js', 'found.bName', 't.B', 'find() of a service DAO resolves to its of');
is(r, 'a.js', 'sink.array[0].go', 't.B', 'select() holds the DAO records');
is(r, 'user.js', 'this.mine.cName', 't.C', 'an import is what is exported under its name');

r = run({ 'b.js': B, 'a.js': methods(`function f() {
  var x = this.__context__.createSubContext({ put: this.C.create() });
  this.g();
}, function g() { this.__context__.put.cName; }`) });
is(r, 'a.js', 'put.cName', 't.C', 'createSubContext() gives the context a key');

r = run({ 'b.js': B, 'a.js': methods(`function f() {
  this.B.create({ next: this.C.create(), extra: this.C.create() });
}`), 'c.js': `foam.CLASS({ refines: 't.B', methods: [ function h() { this.extra.cName; } ] });` });
is(r, 'c.js', 'this.extra.cName', 't.C', 'the keys of create() are properties of the object');

section('infer — FOAM callbacks and views');

r = run({ 'b.js': B, 'a.js': a(`properties: [ { class: 'FObjectProperty', of: 't.B', name: 'b',
    postSet: function(o, n) { n.go(); },
    tableCellFormatter: function(value, obj) { obj.b; this.add(value.bName); } },
    { name: 'shown', expression: function(b$next) { return b$next.cName; } } ],
  methods: [
    function f() {
      this.slot(function(b) { return b.bName; });
      this.dynamic(function() { this.b.next; });
      this.b$.map(v => v.bName + 1);
    }
  ]`) });
is(r, 'a.js', 'n.go', 't.B', 'postSet gets the values of the property');
is(r, 'a.js', 'obj.b', 't.A', 'tableCellFormatter gets the object');
is(r, 'a.js', 'value.bName', 't.B', 'tableCellFormatter gets the value');
is(r, 'a.js', 'b$next.cName', 't.C', 'a parameter named after properties');
is(r, 'a.js', 'return b.bName', 't.B', 'slot() names its parameters after properties');
is(r, 'a.js', 'this.b.next', 't.B', 'dynamic() calls with the same this');
is(r, 'a.js', 'v.bName', 't.B', 'slot.map() gets the value of the slot');

r = run({ 'b.js': B, 'a.js': `foam.CLASS({ package: 't', name: 'V', extends: 'foam.u2.Element', properties: [ 'data' ],
  methods: [ function render() {
    this.data.bName;
    this.start().addClass('x').add(function() { this.addClass('y'); }).end().data;
    this.select(this.data.things, function(row) { row.go(); });
  } ] });`,
  'c.js': `foam.CLASS({ package: 't', name: 'D', extends: 'foam.u2.Element', requires: [ 't.V', 't.B', 't.BDAOHolder' ],
  properties: [ { class: 'FObjectProperty', of: 't.B', name: 'b', view: { class: 't.V' } } ],
  methods: [ function render() { this.tag(t.V, { things: this.BDAOHolder.create().things }); } ] });` });
is(r, 'a.js', 'this.data.bName', 't.B', 'the view of a property gets its value as data');
is(r, 'a.js', '.end().data', 't.V', 'end() is what stood before start()');
is(r, 'a.js', 'this.addClass', 'foam.u2.FunctionNode', 'add(function) runs as a node of its own');

r = run({ 'b.js': B, 'a.js': a(`properties: [ 'el' ], methods: [ function f(e) {
    this.on('click', function(ev) { ev.target; });
    var self = this;
    [ 1 ].forEach(function() { this.bName; self.el; });
  } ]`) });
is(r, 'a.js', 'this.bName', 'guess t.B', 'this of a plain nested function is unknown: at most a guess');
is(r, 'a.js', 'self.el', 't.A', 'self is the object');

r = run({ 'b.js': B + `
foam.ENUM({ package: 't', name: 'E', values: [ 'ON', 'OFF' ] });
foam.INTERFACE({ package: 't', name: 'I', methods: [ function make() {} ] });
foam.CLASS({ package: 't', name: 'K', implements: [ 't.I' ], requires: [ 't.C' ], methods: [ function make() { return this.C.create(); } ] });
foam.CLASS({ package: 't', name: 'Holds', properties: [ { class: 'FObjectProperty', of: 't.I', name: 'maker' } ] });`,
  'a.js': `foam.CLASS({ package: 't', name: 'A', extends: 'foam.u2.Element', requires: [ 't.B', 't.C', 't.E', 't.Holds' ], methods: [ function f() {
    var on = this.E.ON;
    on.OFF.label;
    this.Holds.create().maker.make().cName;
    var empty = [];
    empty.push(this.B.create());
    empty[0].go;
    var later = null;
    this.g(() => later.cName);
    later = this.C.create();
    this.start(this.B).next;
  } ] });` });
is(r, 'a.js', 'on.OFF.label', 't.E', 'a value of an enum is read on a value too');
is(r, 'a.js', 'make().cName', 't.C', 'a method of an interface returns what those that implement it do');
is(r, 'a.js', 'empty[0].go', 't.B', 'push() adds to what a list holds');
is(r, 'a.js', 'later.cName', 't.C', 'a closure sees what is assigned after it is written');
is(r, 'a.js', 'this.start(this.B).next', 't.B', 'start() gives the element of its spec');

section('infer — flow and conditions');

r = run({ 'b.js': B, 'a.js': methods(`function f(o, p, q) {
  var v = this.B.create();
  v.bName;
  v = this.C.create();
  v.cName;
  if ( this.B.isInstance(o) ) o.go();
  if ( p.cls_ === this.C ) p.cName;
  var w = q ? this.B.create() : null;
  w && w.next;
  var z;
  try { z = this.C.create(); } catch ( e ) {}
  switch ( q ) { case 1: z.cName; }
}`) });
is(r, 'a.js', 'v.bName', 't.B', 'a variable holds what was last assigned');
is(r, 'a.js', 'o.go', 't.B', 'isInstance narrows');
is(r, 'a.js', 'p.cName', 't.C', 'a test of cls_ narrows');
is(r, 'a.js', 'w.next', 't.B', 'a ternary and &&');
is(r, 'a.js', 'z.cName', 't.C', 'try, catch and switch keep the value');

r = run({ 'b.js': B, 'a.js': `foam.CLASS({ package: 't', name: 'A', extends: 't.B', requires: [ 't.C' ], methods: [ function go() { this.SUPER().cName; new Promise(res => res(this.C.create())).then(c => c.cName); } ] });
foam.CLASS({ refines: 't.B', methods: [ function go() { return t.C.create(); } ] });` });
is(r, 'a.js', 'SUPER().cName', 't.C', 'SUPER() returns what the parent method does');
is(r, 'a.js', 'c.cName', 't.C', 'a promise resolves to what its resolve gets');

section('infer — sure and not sure');

r = run({ 'b.js': B, 'a.js': methods(`function f(unknown) { unknown.bName; unknown.go(); }`) });
is(r, 'a.js', 'unknown.bName', 'guess t.B', 'names used together that fit one class are a guess, never sure');

r = run({ 'b.js': `foam.CLASS({ package: 't', name: 'B', properties: [ 'same' ] });
foam.CLASS({ package: 't', name: 'C', properties: [ 'same' ] });`, 'a.js': methods(`function f(q) {
  var v = q ? this.B.create() : this.C.create();
  v.same;
}`) });
is(r, 'a.js', 'v.same', 't.B,t.C', 'two declaring classes are both answered');

var many = [ 1, 2, 3, 4, 5, 6, 7, 8, 9 ];
r = run({ 'b.js': `foam.CLASS({ package: 't', name: 'P', properties: [ 'p' ] });` +
  many.map(function(i) { return `foam.CLASS({ package: 't', name: 'K${i}', extends: 't.P' });`; }).join(''),
  'a.js': `foam.CLASS({ package: 't', name: 'A', methods: [ ${many.map(function(i) { return `function m${i}() { this.f(t.K${i}.create()); }`; }).join(',')}, function f(k) { k.p; } ] });` });
is(r, 'a.js', 'k.p', 'guess t.P', 'more classes than are kept apart become their parent, not sure');

section('infer — a changed file');

r = run({ 'b.js': B, 'a.js': methods(`function f() { this.helper(this.B.create()); }, function helper(p) { p.bName; }`) });
is(r, 'a.js', 'p.bName', 't.B', 'with the call, the parameter has a class');
r = run({ 'b.js': B, 'a.js': methods(`function f() { }, function helper(p) { p.bName; }`) });
is(r, 'a.js', 'p.bName', 'guess t.B', 'with the call gone, nothing is sure any more');

// ---- the run in a child process -------------------------------------------------------

var cp    = require('child_process');
var os    = require('os');
var store = require('../lib/infer/store');
var client = require('../lib/infer/client');

function tmp() { return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'foam-lsp-infer-test-')); }

function write(root, rel, text) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

function git(dir, args) { cp.execFileSync('git', [ '-C', dir ].concat(args), { stdio: 'pipe' }); }

// The line that hands `helper` a B stands in caller.js; its class is seen in helper.js.
var HELPER = `foam.CLASS({ package: 't', name: 'H', methods: [ function helper(p) { p.bName; } ] });`;
function caller(body) { return `foam.CLASS({ package: 't', name: 'A', requires: [ 't.B', 't.H' ], methods: [ function f() { ${body} } ] });`; }
var CALL = 'this.H.create().helper(this.B.create());';

function makeProject() {
  var root = tmp();
  write(root, 'src/foam.js', '');
  write(root, 'src/base.js', BASE);
  write(root, 'src/b.js', B);
  write(root, 'src/helper.js', HELPER);
  write(root, 'src/caller.js', caller(CALL));
  git(root, [ 'init', '-q', '-b', 'main' ]);
  git(root, [ 'add', '-A' ]);
  git(root, [ '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'c' ]);
  return root;
}

// What the client says about `p.bName` of helper.js, or of another text of it.
function ask(c, root, text) {
  text = text || HELPER;
  return c.receiver(path.join(root, 'src/helper.js'), text, text.indexOf('p.bName') + 'p.bName'.length);
}

function said(answer) { return answer ? ( answer.sure ? '' : answer.why + ': ' ) + answer.classes.join() : 'nothing'; }

function is_(answer, expected, message) {
  test(said(answer) === expected, message + ( said(answer) === expected ? '' : ': ' + said(answer) ));
}

async function childCases() {
  // These change the cache variables while their own cases run.
  for ( var other of [ './cli', './textStore' ] ) {
    var loaded = require.cache[require.resolve(other)];
    if ( loaded && loaded.exports.done ) await loaded.exports.done;
  }
  var before = process.env.FOAM_LSP_CACHE_DIR, noCache = process.env.FOAM_LSP_NO_CACHE;
  delete process.env.FOAM_LSP_NO_CACHE;
  var clients = [], logs = [], roots = [];
  var start = function(root, opt) {
    var c = client(Object.assign({ root: root, retryMs: 100, log: function(t) { logs.push(t); } }, opt));
    clients.push(c);
    return c;
  };
  var project_ = function() {
    process.env.FOAM_LSP_CACHE_DIR = tmp();
    var root = makeProject();
    roots.push(root, process.env.FOAM_LSP_CACHE_DIR);
    return root;
  };
  // Node may exit while only an unref'd child is left to wait for.
  var alive = setInterval(function() {}, 1000);

  try {
    section('infer — a run, and what a second start does');
    var root = project_(), c = start(root);
    var started = c.start();
    await started;
    await c.idle();
    is_(ask(c, root), 't.B', 'the run in the child gives the answer');
    test(c.runs() === 1, 'it took one run');

    var second = start(root);
    await second.start();
    await second.idle();
    test(second.runs() === 0, 'a second start with nothing changed starts no run');
    is_(ask(second, root), 't.B', 'and answers from the stored result');

    var stored = fs.statSync(store.fileOf(root, 'rows')).mtimeMs;
    var child = cp.spawnSync(process.execPath, [ require.resolve('../lib/infer/child'), root, '60000' ], { encoding: 'utf8' });
    test(child.status === 0 && fs.statSync(store.fileOf(root, 'rows')).mtimeMs === stored,
      'a child whose result another session has just stored makes none');

    section('infer — edits');
    var typed = '// a comment\n' + HELPER;
    is_(ask(second, root, typed), 't.B', 'an unsaved text keeps the rows of the lines it did not change');
    await second.idle();
    is_(ask(second, root, typed), 't.B', 'and soon has its own from the helper');

    write(root, 'src/caller.js', '// a comment\n' + caller(CALL));
    await second.changed(path.join(root, 'src/caller.js'));
    test(second.runs() === 0, 'a saved comment changes no fact and starts no run');

    write(root, 'src/caller.js', caller(''));
    await second.changed(path.join(root, 'src/caller.js'));
    is_(ask(second, root), 'still computing: t.B', 'a deleted call leaves the other file unsure');
    await second.idle();
    is_(ask(second, root), 'a guess: t.B', 'after the run the class it gave is gone');

    write(root, 'src/caller.js', caller('this.H.create().helper(this.B.create().next);'));
    await second.changed(path.join(root, 'src/caller.js'));
    await second.idle();
    is_(ask(second, root), 'nothing', 'a changed call is followed: a C has no bName');
    write(root, 'src/caller.js', caller(''));
    await second.changed(path.join(root, 'src/caller.js'));
    await second.idle();
    write(root, 'src/more.js', `foam.CLASS({ package: 't', name: 'M', requires: [ 't.B', 't.H' ], methods: [ function f() { ${CALL} } ] });`);
    await second.changed(path.join(root, 'src/more.js'));
    await second.idle();
    is_(ask(second, root), 't.B', 'a new file is read');
    var runs = second.runs();
    write(root, 'src/more.js', `// a comment\n` + fs.readFileSync(path.join(root, 'src/more.js'), 'utf8'));
    await second.changed(path.join(root, 'src/more.js'));
    test(second.runs() === runs, 'a comment in a file git has no text of changes nothing either');
    fs.rmSync(path.join(root, 'src/more.js'));
    await second.changed(path.join(root, 'src/more.js'));
    await second.idle();
    is_(ask(second, root), 'a guess: t.B', 'and a deleted one is forgotten');

    // A child that stores its result and only then exits: the save comes in between.
    var slow = path.join(tmp(), 'child.js');
    roots.push(path.dirname(slow));
    fs.writeFileSync(slow, 'require(' + JSON.stringify(require.resolve('../lib/infer/child')) + '); setTimeout(function() {}, 4000);');
    var third = start(root, { child: slow });
    await third.start();
    await third.idle();
    var written = function() { return fs.statSync(store.fileOf(root, 'rows')).mtimeMs; };
    var was = written();
    write(root, 'src/caller.js', caller(CALL));
    await third.changed(path.join(root, 'src/caller.js'));
    while ( written() === was ) await new Promise(function(done) { setTimeout(done, 100); });
    write(root, 'src/caller.js', caller(''));
    await third.changed(path.join(root, 'src/caller.js'));
    await third.idle();
    is_(ask(third, root), 'a guess: t.B', 'a save during a run is followed by one more');

    section('infer — two sessions at once');
    root = project_();
    var one = start(root), two = start(root);
    await Promise.all([ one.start(), two.start() ]);
    await Promise.all([ one.idle(), two.idle() ]);
    is_(ask(one, root), 't.B', 'the session that ran has the answer');
    is_(ask(two, root), 't.B', 'the one that found the lock taken has it too');

    section('infer — what goes wrong');
    root = project_();
    var script = path.join(root, '..', path.basename(root) + '-child.js');
    roots.push(script);
    var broken = async function(body, opt) {
      fs.writeFileSync(script, body);
      logs.length = 0;
      var c = start(root, Object.assign({ child: script }, opt));
      await c.start();
      await c.idle();
      return c;
    };
    c = await broken('console.error("boom"); process.exit(1);');
    test(/run exited 1\nboom/.test(logs.join()) && ask(c, root) === null, 'a child that dies leaves a log line and no answer');
    c = await broken('process.kill(process.pid, "SIGKILL");');
    test(/run ended by SIGKILL/.test(logs.join()), 'so does one that is killed');
    c = await broken('setTimeout(function() {}, 60000);', { deadlineMs: 100, graceMs: 100 });
    test(/run killed, not done in 100 ms/.test(logs.join()), 'a child that hangs is killed at the deadline');
    c = await broken(`require('fs').writeFileSync(${JSON.stringify(store.fileOf(root, 'rows'))}, '{ half');`);
    test(/left no result/.test(logs.join()) && ask(c, root) === null, 'a result that cannot be read is not used');
    c = start(root);
    await c.start();
    await c.idle();
    is_(ask(c, root), 't.B', 'and the next run replaces it');

    var rows = store.fileOf(root, 'rows'), data = JSON.parse(fs.readFileSync(rows));
    data.version = 'older';
    data.rows = {};
    fs.writeFileSync(rows, JSON.stringify(data));
    c = start(root);
    await c.start();
    await c.idle();
    test(c.runs() === 1, 'a result of other code is not read');
    is_(ask(c, root), 't.B', 'and is made again');

    fs.writeFileSync(store.fileOf(root, 'facts'), '{ half');
    c = start(root);
    await c.start();
    logs.length = 0;
    is_(ask(c, root, '//\n' + HELPER), 'still computing: ', 'broken facts: an edited text is asked for');
    await c.idle();
    is_(ask(c, root, '//\n' + HELPER), 'nothing', 'and is left without an answer');
    test(/cannot evaluate src\/helper.js/.test(logs.join()), 'with a log line');
    write(root, 'src/caller.js', caller(''));
    await c.changed(path.join(root, 'src/caller.js'));
    await c.idle();
    is_(ask(c, root), 'a guess: t.B', 'and a save makes them again');

    section('infer — the helper for an edited file');
    root = project_();
    c = start(root, { idleMs: 500 });
    await c.start();
    await c.idle();
    test(c.helperPid() === null, 'nothing edited, no helper');
    is_(ask(c, root), 't.B', 'the stored rows need none');
    var lines = HELPER.replace('function helper', 'function helper');
    var typed = lines + '\n// typed below';
    is_(ask(c, root, typed), 't.B', 'a line that did not change keeps its row while the helper works');
    var pid = c.helperPid();
    test(pid > 0, 'the edit started one');
    await c.idle();
    var two = `foam.CLASS({ package: 't', name: 'H', methods: [
  function helper(p) {
    p.bName;
  }
] });`;
    write(root, 'src/helper.js', two);
    await c.changed(path.join(root, 'src/helper.js'));
    is_(ask(c, root, two), 't.B', 'a saved file has its rows from the helper');
    is_(ask(c, root, '// above\n' + two), 't.B', 'and a row moves with a line added above it');
    is_(ask(c, root, two.replace('p.bName', 'p.nope; p.bName')), 'still computing: ', 'not one on the changed line');
    await c.idle();
    while ( c.helperPid() === pid ) await new Promise(function(done) { setTimeout(done, 100); });
    test(c.helperPid() === null, 'it leaves when nothing is asked');
    logs.length = 0;
    ask(c, root, two + '\n// more');
    await c.idle();
    is_(ask(c, root, two + '\n// more'), 't.B', 'a later edit starts another');
    test(c.helperPid() > 0 && ! logs.length, 'without a word in the log');

    var helper = path.join(root, '..', path.basename(root) + '-helper.js');
    roots.push(helper);
    var brokenHelper = async function(body, opt) {
      fs.writeFileSync(helper, body);
      logs.length = 0;
      var c = start(root, Object.assign({ helper: helper }, opt));
      await c.start();
      await c.idle();
      ask(c, root, '//\n' + two);
      await c.idle();
      return c;
    };
    c = await brokenHelper('console.error("boom"); process.exit(1);');
    test(/helper exited 1\nboom/.test(logs.join()), 'a helper that dies leaves a log line');
    is_(ask(c, root, '//\n' + two), 'nothing', 'and no answer for the changed text');
    c = await brokenHelper('setTimeout(function() {}, 60000);', { answerMs: 200 });
    test(/no answer for src\/helper.js in 200 ms/.test(logs.join()) && /helper ended by SIGKILL/.test(logs.join()),
      'a helper that hangs is killed');
    c = await brokenHelper('process.exit(1);');
    write(root, 'src/caller.js', caller(''));
    await c.changed(path.join(root, 'src/caller.js'));
    await c.idle();
    is_(ask(c, root, two), 'a guess: t.B', 'a save the helper cannot read is followed by a run');

    section('infer — a child whose server is gone, or whose time is up');
    // The real child and helper with a main thread that never comes back.
    var busy = function(script, module, name) {
      var file = path.join(root, '..', path.basename(root) + '-' + script);
      roots.push(file);
      fs.writeFileSync(file, 'require(' + JSON.stringify(require.resolve('../lib/infer/' + module)) + ').' + name +
        ' = function() { for (;;) {} };require(' + JSON.stringify(require.resolve('../lib/infer/' + script)) + ');');
      return file;
    };
    var busyChild = busy('child', 'project', 'run'), busyHelper = busy('helper', 'changed', 'load');
    var gone_ = async function(pid) {
      var end = Date.now() + 30000;
      while ( Date.now() < end ) {
        try { process.kill(pid, 0); } catch ( e ) { if ( e.code === 'ESRCH' ) return true; throw e; }
        await new Promise(function(done) { setTimeout(done, 100); });
      }
      process.kill(pid, 'SIGKILL');
      return false;
    };
    var orphan = async function(script, end) {
      // A server that starts one busy process of `script`, says its pid, and ends.
      var server = 'var cp = require("child_process");' +
        'var c = cp.spawn(process.execPath, ' + JSON.stringify([ script, root, '600000' ]) + ', { stdio: [ "ignore", "ignore", "ignore", "ipc" ] });' +
        'if ( ' + ( script === busyHelper ) + ' ) c.send({ id: 1, from: ' + JSON.stringify(root) + ', key: "k", rel: "a.js", text: "" });' +
        'c.unref(); c.channel.unref();' +
        'setTimeout(function() { require("fs").writeSync(1, String(c.pid)); ' + end + ' }, 2000);';
      var out = cp.spawnSync(process.execPath, [ '-e', server ], { encoding: 'utf8' });
      return gone_(Number(out.stdout));
    };
    root = project_();
    store.write(root, 'facts', { key: 'k' });
    store.write(root, 'rows', { key: 'k', files: {}, rows: {} });
    fs.rmSync(store.fileOf(root, 'rows'));
    for ( var end of [ 'process.kill(process.pid, "SIGKILL");', 'process.exit(0);' ] ) {
      var how = /SIGKILL/.test(end) ? 'killed' : 'that exits';
      test(await orphan(busyChild, end), 'a busy run ends after a server ' + how);
    }
    store.write(root, 'rows', { key: 'k', files: {}, rows: {} });
    test(await orphan(busyHelper, 'process.kill(process.pid, "SIGKILL");'), 'so does a busy helper');
    store.unlock();
    var late = cp.spawnSync(process.execPath, [ busyChild, root, '1000' ], { timeout: 30000 });
    test(late.signal === 'SIGKILL' && ! late.error, 'a busy run ends at its own deadline');

    section('infer — a start after changes');
    root = project_();
    c = start(root);
    await c.start();
    await c.idle();
    c.stop();
    // A run that never ends leaves only what the comparison says.
    var stuck = path.join(root, '..', path.basename(root) + '-stuck.js');
    roots.push(stuck);
    fs.writeFileSync(stuck, 'var run = require(' + JSON.stringify(require.resolve('../lib/infer/project')) + ');' +
      'run.run = function() { for (;;) {} };' +
      'require(' + JSON.stringify(require.resolve('../lib/infer/child')) + ');');
    var after = async function(root) {
      var c = start(root, { child: stuck });
      c.start();
      var end = Date.now() + 30000;
      // The comparison is in once something is sure again.
      while ( Date.now() < end && ! c.compared() ) {
        await new Promise(function(done) { setTimeout(done, 100); });
      }
      return c;
    };
    // Enough rows that the message about them does not fit a pipe.
    write(root, 'src/unrelated.js', `foam.CLASS({ package: 't', name: 'U', requires: [ 't.B' ], methods: [ function f() { var b = this.B.create();\n` +
      'b.bName;\n'.repeat(20000) + '} ] });');
    c = await after(root);
    is_(ask(c, root), 't.B', 'a change that reaches nothing leaves the rows sure');
    c.stop();
    write(root, 'src/caller.js', caller(''));
    c = await after(root);
    is_(ask(c, root), 'still computing: t.B', 'one that reaches them marks them');
    c.stop();
    write(root, 'src/caller.js', caller(CALL));

    section('infer — a new worktree');
    var tree = tmp();
    roots.push(tree);
    git(root, [ 'worktree', 'add', '-q', path.join(tree, 'w'), '-b', 'other' ]);
    var w = fs.realpathSync(path.join(tree, 'w'));
    write(w, 'src/unrelated.js', `foam.CLASS({ package: 't', name: 'U2' });`);
    c = await after(w);
    is_(ask(c, w), 't.B', 'it answers from the run of the nearest worktree');
    c.stop();

    section('infer — git moves the files under a running server');
    c = start(root, { gitMs: 100 });
    await c.start();
    await c.idle();
    var runs_ = c.runs();
    write(root, 'src/caller.js', caller(''));
    git(root, [ 'add', '-A' ]);
    git(root, [ '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'd' ]);
    var until = Date.now() + 30000;
    while ( Date.now() < until && c.runs() === runs_ ) await new Promise(function(done) { setTimeout(done, 100); });
    await c.idle();
    test(c.runs() > runs_, 'a commit no editor saved starts a run');
    is_(ask(c, root), 'a guess: t.B', 'and its result is read');

    // A lock whose holder is gone.
    var gone = cp.spawnSync(process.execPath, [ '-e', '' ]).pid;
    fs.writeFileSync(store.lockFile(), JSON.stringify({ pid: gone, until: Date.now() + 60000 }));
    test(store.lock(1000), 'the lock of a dead process is taken over');
    test(! store.lock(1000), 'the lock of a live one is not');
    store.unlock();
    fs.writeFileSync(store.lockFile(), JSON.stringify({ pid: process.pid, until: Date.now() - 1 }));
    test(store.lock(1000), 'nor kept past its deadline');
    store.unlock();
  } finally {
    clearInterval(alive);
    clients.forEach(function(c) { c.stop(); });
    roots.forEach(function(r) { fs.rmSync(r, { recursive: true, force: true }); });
    if ( before === undefined ) delete process.env.FOAM_LSP_CACHE_DIR; else process.env.FOAM_LSP_CACHE_DIR = before;
    if ( noCache !== undefined ) process.env.FOAM_LSP_NO_CACHE = noCache;
  }
}

// ---- definition asks it -----------------------------------------------------------------

function definitionCases() {
  section('infer — definition asks for a receiver no class is written for');
  var handler = h.defHandler, binder = handler.binder;
  var text = `foam.CLASS({ package: 't', name: 'Z', methods: [ function f(sink) { sink.array; this.g(function() { this.array; }); } ] });`;
  var row = function(answer, snippet) {
    binder.infer = { receiver: function() { return answer; } };
    return binder.at(text, text.indexOf(snippet) + snippet.length - 1, '/tmp/z.js');
  };
  var sure = function(classes) { return { classes: classes, sure: true, why: null }; };
  var r = row(sure([ 'foam.dao.ArraySink' ]), 'sink.array');
  test(r.sure && r.symbol.id === 'foam.dao.ArraySink' && !! binder.place(r.symbol), 'a sure class opens its member');
  r = row({ classes: [ 'foam.dao.ArraySink' ], sure: false, why: 'a guess' }, 'sink.array');
  test(! r.sure && r.why === 'a guess', 'a guess is never sure');
  r = row({ classes: [], sure: false, why: 'still computing' }, 'sink.array');
  test(! r.sure && r.why === 'still computing', 'a run going on is said');
  r = row(sure([ 'foam.dao.ArraySink', 'foam.lang.FObjectArray' ]), 'sink.array');
  test(r.sure && r.symbol.id === 'foam.dao.ArraySink', 'a class without the member does not count');
  r = row(sure([ 'foam.lang.FObject' ]), 'sink.array');
  test(! r.sure && r.why === 'receiver unknown', 'no class with the member leaves the receiver unknown');
  r = row({ classes: [ 'foam.dao.ArraySink' ], sure: false, why: 'a guess' }, 'this.array');
  test(r.why === 'this unknown', 'a guess leaves an unknown this to the word rules');
  r = row(sure([ 'foam.dao.ArraySink' ]), 'this.array');
  test(r.sure, 'a sure answer does not');
  binder.infer = null;
}

definitionCases();

module.exports = { done: childCases() };
