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

// One small project per rule: [ the rule, the project, the classes at its only `.both` ].
// A project is the body of a method of t.A, or the files, where B and C have `both`.
var BOTH = `foam.CLASS({ package: 't', name: 'B', properties: [ 'both' ] });
foam.CLASS({ package: 't', name: 'C', properties: [ 'both' ] });`;

function rules(list) {
  list.forEach(function(rule) {
    var files = typeof rule[1] === 'string' ? { 'a.js': methods(`function f(q, o, l) { ${rule[1]} }`) } : rule[1];
    var rel = Object.keys(files).find(function(f) { return files[f].indexOf('.both') !== -1; });
    is(run(Object.assign({ 'b.js': BOTH }, files)), rel, '.both', rule[2], rule[0]);
  });
}

rules([
  [ 'what a condition says ends with the if', 'if ( this.B.isInstance(o) ) { q(); } o.both;', '' ],
  [ 'and so for two of them', 'if ( this.B.isInstance(o) ) q(); if ( this.C.isInstance(o) ) q(); o.both;', '' ],
  [ 'and for a property', 'if ( this.B.isInstance(this.x) ) q(); this.x.both;', '' ],
  [ 'and for a loop', 'while ( this.B.isInstance(o) ) q(); o.both;', '' ],
  [ 'and after && and ?:', 'this.B.isInstance(o) && q(); this.C.isInstance(o) ? q() : l(); o.both;', '' ],
  [ 'it holds on where the other branch left', 'if ( ! this.B.isInstance(o) ) return; if ( q ) l(); o.both;', 't.B' ],
  [ 'an assignment outlives what a condition said', 'if ( ! this.B.isInstance(o) ) o = this.B.create(); o.both;', 't.B' ],
  [ 'one that follows the condition too', 'if ( this.B.isInstance(o) ) { o = this.C.create(); } o.both;', 't.C' ],
  [ 'a condition on a variable assigned in the branch', 'if ( q ) { o = this.C.create(); if ( ! this.C.isInstance(o) ) return; } o.both;', 't.C' ],
  [ 'both branches of an if', 'if ( q ) o = this.B.create(); else o = this.C.create(); o.both;', 't.B,t.C' ],
  [ 'a branch that returns does not count after it', 'o = this.B.create(); if ( q ) { o = this.C.create(); return; } o.both;', 't.B' ],
  [ 'a property holds what both branches know', 'this.x = this.C.create(); if ( q ) { this.x = this.B.create(); } this.x.both;', 't.B,t.C' ],
  [ 'a loop may not run', 'var v = this.B.create(); while ( q ) { v = this.C.create(); } v.both;', 't.B,t.C' ],
  [ 'a loop runs again', 'var v = this.B.create(); for ( ; q ; ) { v.both; v = this.C.create(); }', 't.B,t.C' ],
  [ 'break takes along what was assigned', 'var v = null; for ( var i = 0 ; i < q ; i++ ) { if ( q[i] ) { v = this.B.create(); break; } } v.both;', 't.B' ],
  [ 'and what was there before the loop', 'var v = this.B.create(); while ( q ) { if ( q ) { v = this.C.create(); break; } } v.both;', 't.B,t.C' ],
  [ 'continue goes past the switch to its loop', 'var v = this.B.create(); while ( q ) { v = this.B.create(); switch ( q ) { case 1: v = this.C.create(); continue; } v.both; }', 't.B' ],
  [ 'break ends a case', 'switch ( q ) { case 1: o = this.B.create(); break; case 2: o = this.C.create(); o.both; }', 't.C' ],
  [ 'a case without one goes on into the next', 'switch ( q ) { case 1: o = this.B.create(); case 2: o.both; }', 't.B' ],
  [ 'each case may be the one', 'switch ( q ) { case 1: o = this.B.create(); break; default: o = this.C.create(); } o.both;', 't.B,t.C' ],
  [ 'no case may be', 'o = this.B.create(); switch ( q ) { case 1: o = this.C.create(); } o.both;', 't.B,t.C' ],
  [ 'catch comes after a part of the block', 'o = this.B.create(); try { o = this.C.create(); } catch ( e ) { o.both; }', 't.B,t.C' ],
  [ 'a try that went through', 'o = this.B.create(); try { o = this.C.create(); } catch ( e ) { return; } o.both;', 't.C' ],
  [ 'or did not', 'try { q(); } catch ( e ) { o = this.C.create(); } o.both;', 't.C' ],
  [ 'finally runs last', 'try { o = this.B.create(); } finally { o = this.C.create(); } o.both;', 't.C' ],
  [ 'a callback assigns a variable', 'var v = this.B.create(); l.forEach(function(x) { v = t.C.create(); }); v.both;', 't.B,t.C' ],
  [ 'also from a list', 'var v = null; l.forEach(function(x) { [ v ] = [ t.C.create() ]; }); v.both;', 't.C' ],
  [ 'a callback sees what is assigned after it', 'var v = null; var g = function() { v.both; }; v = this.C.create();', 't.C' ],
  [ 'an assignment after && may have run', 'var v = this.B.create(); q && ( v = this.C.create() ); v.both;', 't.B,t.C' ],
  [ 'in the test of an if', 'var v = null; if ( q && ( v = this.C.create() ) ) v.both;', 't.C' ],
  [ 'in ?:', 'q ? ( o = this.B.create() ) : ( o = this.C.create() ); o.both;', 't.B,t.C' ],
  [ '||= keeps or takes', 'var v = this.B.create(); v ||= this.C.create(); v.both;', 't.B,t.C' ],
  [ '+= on a string is a string', "var v = ''; v += this.B.create(); v.both;", '' ],
  [ '-= is a number', 'var v = this.B.create(); v -= this.B.create(); v.both;', '' ],
  [ 'let is of its block', 'let v = this.B.create(); { let v = this.C.create(); } v.both;', 't.B' ],
  [ 'and of its for', 'var v = this.B.create(); for ( let v of [ this.C.create() ] ) q(); for ( let v = this.C.create() ; q ; ) q(); v.both;', 't.B' ],
  [ 'var is not', 'var v = this.B.create(); { var v = this.C.create(); } v.both;', 't.C' ],
  [ 'the rest of a list is a list', 'var [ x, ...rest ] = [ this.B.create() ]; rest[0].both;', 't.B' ],
  [ 'a pattern assigns a property', '[ this.x ] = [ this.B.create() ]; this.x.both;', 't.B' ],
  [ 'a list no variable holds', 'q().push(this.B.create()); this.B.create().both;', 't.B' ],
  [ 'a new value has none of the old members', 'o.x = this.B.create(); o = q; o.x.both;', '' ]
]);

section('infer — which member a class has');

// A class t.D declared as `d`, among `others`, asked in a method of t.A.
function classes(others, d, body) {
  return { 'd.js': others + `foam.CLASS({ package: 't', name: 'D', ${d} });`, 'a.js': methods(`function f() { ${body} }`) };
}
var makes = function(c) { return `methods: [ function make() { return t.${c}.create(); } ]`; };
var P = `foam.CLASS({ package: 't', name: 'P', ${makes('C')} });`;

rules([
  [ 'the superclass before FObject, an interface in between', classes(`foam.CLASS({ refines: 'foam.lang.FObject', ${makes('B')} });
    foam.INTERFACE({ package: 't', name: 'I' });` + P, `extends: 't.P', implements: [ 't.I' ]`, 't.D.create().make().both;'), 't.C' ],
  [ 'the superclass before an interface, whose method has no code', classes(`foam.INTERFACE({ package: 't', name: 'I', methods: [ { name: 'make', type: 't.B' } ] });` + P,
    `extends: 't.P', implements: [ 't.I' ]`, 't.D.create().make().both;'), 't.C' ],
  [ 'the last mixin', classes(`foam.CLASS({ package: 't', name: 'M1', ${makes('B')} }); foam.CLASS({ package: 't', name: 'M2', ${makes('C')} });`,
    `mixins: [ 't.M1', 't.M2' ]`, 't.D.create().make().both;'), 't.C' ],
  [ 'SUPER is the superclass, not the mixin', { 'd.js': `foam.CLASS({ package: 't', name: 'M1', ${makes('B')} });` + P +
    `foam.CLASS({ package: 't', name: 'D', extends: 't.P', mixins: [ 't.M1' ], methods: [ function make() { this.SUPER().both; } ] });` }, 't.C' ],
  [ 'the superclass gets what SUPER is handed', { 'd.js': `foam.CLASS({ package: 't', name: 'P', methods: [ function make(x) { x.both; } ] });
    foam.CLASS({ package: 't', name: 'D', extends: 't.P', methods: [ function make() { this.SUPER(t.B.create()); } ] });` }, 't.B' ],
  [ 'an override keeps the class of the property', classes(`foam.CLASS({ package: 't', name: 'P', properties: [ { class: 'FObjectProperty', of: 't.B', name: 'x' } ] });`,
    `extends: 't.P', properties: [ { name: 'x', hidden: true } ]`, 't.D.create().x.both;'), 't.B' ],
  [ 'or takes another of', classes(`foam.CLASS({ package: 't', name: 'P', properties: [ { class: 'FObjectProperty', of: 't.B', name: 'x' } ] });`,
    `extends: 't.P', properties: [ { name: 'x', of: 't.C' } ]`, 't.D.create().x.both;'), 't.C' ],
  [ 'a class above has its requires', { 'd.js': `foam.CLASS({ package: 't', name: 'P', requires: [ 't.B as Bee' ] });
    foam.CLASS({ package: 't', name: 'D', extends: 't.P', methods: [ function f() { this.Bee.create().both; } ] });` }, 't.B' ],
  [ 'an inner class', classes('', `classes: [ { name: 'In', properties: [ { class: 'FObjectProperty', of: 't.B', name: 'x' } ] } ],
    methods: [ function f() { this.In.create().x.both; } ]`, ''), 't.B' ],
  [ 'the code of an inner class', classes('', `classes: [ { name: 'In', methods: [ function f() { t.B.create().both; } ] } ]`, ''), 't.B' ],
  [ 'the proxy FOAM makes of an interface', classes(`foam.INTERFACE({ package: 't', name: 'I', proxy: true, methods: [ { name: 'make', type: 't.B' } ] });`, '',
    't.ProxyI.create().delegate.make().both;'), 't.B' ],
  [ 'a refines: that is no string is no class', classes(`foam.CLASS({ package: 't', name: 'E', extends: 't.B' });
    foam.CLASS({ refines: X, package: 't', name: 'E', properties: [ 'x' ] });`, '', 't.E.create().both;'), 't.E' ],
  [ 'nor is a package:', { 'a.js': `foam.CLASS({ package: PKG, name: 'E', properties: [ 'both' ] });` + methods('function f() { foam.lookup("E").create().both; }') }, '' ]
]);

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

section('infer — the order of the files');

// Every order of `files` gives `classes` at the end of `snippet` of a.js.
function inAnyOrder(files, snippet, classes, message) {
  var orders = function(list) {
    return list.length < 2 ? [ list ] : list.flatMap(function(x) {
      return orders(list.filter(function(y) { return y !== x; })).map(function(o) { return [ x ].concat(o); });
    });
  };
  var got = new Set(orders(Object.keys(files)).map(function(names) {
    var listed = {};
    names.forEach(function(n) { listed[n] = files[n]; });
    return ( run(listed).at('a.js', snippet) || [] ).slice(1).join();
  }));
  test(got.size === 1 && got.has(classes), message + ': ' + Array.from(got).join(' | '));
}

inAnyOrder({ 'b.js': B, 'a.js': methods(`function f() { this.B.create().next.bName; }`),
  '0.js': `foam.CLASS({ refines: 't.B', properties: [ { class: 'FObjectProperty', of: 't.B', name: 'next' } ] });` },
  'next.bName', 't.B', 'a refinement counts after its class, though its file comes first');
inAnyOrder({ 'b.js': B,
  'a.js': a(`properties: [ 'x' ], methods: [ function f() { this.x = t.L.create().make(); }, function g() { this.x.go; } ]`),
  'l.js': `foam.CLASS({ package: 't', name: 'L', methods: [ function make() { return t.B.create(); } ] });`,
  'm.js': `foam.CLASS({ package: 't', name: 'M', extends: 't.L', methods: [ function make() { return t.C.create(); } ] });
foam.CLASS({ refines: 't.C', methods: [ function go() {} ] });` },
  'x.go', 't.B', 'one set of files has one answer');

section('infer — a changed file');

r = run({ 'b.js': B, 'a.js': methods(`function f() { this.helper(this.B.create()); }, function helper(p) { p.bName; }`) });
is(r, 'a.js', 'p.bName', 't.B', 'with the call, the parameter has a class');
r = run({ 'b.js': B, 'a.js': methods(`function f() { }, function helper(p) { p.bName; }`) });
is(r, 'a.js', 'p.bName', 'guess t.B', 'with the call gone, nothing is sure any more');
