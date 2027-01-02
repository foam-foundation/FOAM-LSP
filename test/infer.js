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
foam.CLASS({ package: 't', name: 'C', properties: [ 'cName' ] });`;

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

r = run({ 'b.js': `foam.CLASS({ package: 't', name: 'Up', properties: [ 'up' ] });
foam.CLASS({ package: 't', name: 'L', extends: 't.Up', properties: [ 'own' ] }); foam.CLASS({ package: 't', name: 'M', extends: 't.Up', properties: [ 'own' ] });`,
  'a.js': `foam.CLASS({ package: 't', name: 'A', methods: [ function f(p) { p.up; p.own; }, function g() { this.f(t.L.create()); this.f(t.M.create()); } ] });` });
test(r.at('a.js', 'p.up').join() === '2,t.L,t.M' && r.at('a.js', 'p.own').join() === '1,t.L,t.M', 'a row says whether one class declares the name for all of its classes');

section('infer — FOAM callbacks and views');

r = run({ 'b.js': B, 'a.js': `foam.CLASS({ package: 't', name: 'P', extends: 'foam.lang.Property', properties: [
    { name: 'held', value: function() { this.normalize(); } },
    { name: 'adapt', value: function(o, n, prop) { this.label; prop.held; } },
    { name: 'tableCellFormatter', value: function() { this.start(); } } ],
  methods: [ function normalize() {} ] });
foam.CLASS({ package: 't', name: 'Q', properties: [ { name: 'adapt', value: function(o, n, third) { this.mine; third.mine; } }, 'mine' ] });` });
is(r, 'a.js', 'this.normalize', 't.P', 'a function held as a value is called on what holds it');
test(( r.at('a.js', 'this.label') || [ 0 ] )[0] === 0, 'an adapt that a Property class holds as a value is not called on the property');
is(r, 'a.js', 'prop.held', 't.P', 'and gets the property as its last argument');
is(r, 'a.js', 'this.start', 'foam.u2.Element', 'and a cell formatter so held runs on an element');
is(r, 'a.js', 'this.mine', 't.Q', 'the same name in a class that is no Property is a plain function');
is(r, 'a.js', 'third.mine', 'guess t.Q', 'and its third argument is not the property, only a guess by the name');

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
  } ] });`,
  'c.js': `foam.CLASS({ package: 't', name: 'D', extends: 'foam.u2.Element',
  properties: [ { class: 'FObjectProperty', of: 't.B', name: 'b', view: { class: 't.V' } } ] });` });
is(r, 'a.js', 'this.data.bName', 't.B', 'the view of a property gets its value as data');
is(r, 'a.js', '.end().data', 't.V', 'end() is what stood before start()');
is(r, 'a.js', 'this.addClass', 'foam.u2.FunctionNode', 'add(function) runs as a node of its own');

r = run({ 'b.js': B, 'a.js': a(`properties: [ 'el' ], methods: [ function f(e) {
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
}`) });
is(r, 'a.js', 'v.bName', 't.B', 'a variable holds what was last assigned');
is(r, 'a.js', 'o.go', 't.B', 'isInstance narrows');
is(r, 'a.js', 'p.cName', 't.C', 'a test of cls_ narrows');
is(r, 'a.js', 'w.next', 't.B', 'a ternary and &&');

r = run({ 'b.js': B, 'a.js': `foam.CLASS({ package: 't', name: 'A', extends: 't.B', requires: [ 't.C' ], methods: [ function go() { this.SUPER().cName; new Promise(res => res(this.C.create())).then(c => c.cName); } ] });
foam.CLASS({ refines: 't.B', methods: [ function go() { return t.C.create(); } ] });` });
is(r, 'a.js', 'SUPER().cName', 't.C', 'SUPER() returns what the parent method does');
is(r, 'a.js', 'c.cName', 't.C', 'a promise resolves to what its resolve gets');

// One small project per rule: [ the rule, the project, the classes at its only `.both`,
// another name to ask at ].
// A project is the body of a method of t.A, or the files, where B and C have `both`.
var BOTH = `foam.CLASS({ package: 't', name: 'B', properties: [ 'both' ] });
foam.CLASS({ package: 't', name: 'C', properties: [ 'both' ] });`;

function rules(list) {
  list.forEach(function(rule) {
    var files = typeof rule[1] === 'string' ? { 'a.js': methods(`function f(q, o, l) { ${rule[1]} }`) } : rule[1];
    var rel = Object.keys(files).find(function(f) { return files[f].indexOf('.both') !== -1; });
    is(run(Object.assign({ 'b.js': BOTH }, files)), rel || 'a.js', rule[3] || '.both', rule[2], rule[0]);
  });
}

// Two methods of t.A.
function twoMethods(first, second) { return { 'a.js': methods(`function first(q) { ${first} }, function second(q) { ${second} }`) }; }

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
  [ 'continue goes on to the update', 'var v = null, w = null; for ( ; q ; v = w ) { if ( q ) { w = this.B.create(); continue; } w = null; } v.both;', 't.B' ],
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
  [ 'a condition in a callback, then an assignment', 'var v = this.B.create(); l.forEach(() => { if ( this.B.isInstance(v) ) v = this.C.create(); }); l(() => v.both);', 't.B,t.C' ],
  [ 'a condition holds in a callback', 'l(() => { if ( this.B.isInstance(o) ) l(() => o.both); });', 't.B' ],
  [ 'an assignment after && may have run', 'var v = this.B.create(); q && ( v = this.C.create() ); v.both;', 't.B,t.C' ],
  [ 'in the test of an if', 'var v = null; if ( q && ( v = this.C.create() ) ) v.both;', 't.C' ],
  [ 'in ?:', 'q ? ( o = this.B.create() ) : ( o = this.C.create() ); o.both;', 't.B,t.C' ],
  [ '||= keeps or takes', 'var v = this.B.create(); v ||= this.C.create(); v.both;', 't.B,t.C' ],
  [ '+= on a string is a string', "var v = ''; v += this.B.create(); v.both;", '' ],
  [ '-= is a number', 'var v = this.B.create(); v -= this.B.create(); v.both;', '' ],
  [ 'let is of its block', 'let v = this.B.create(); { let v = this.C.create(); } v.both;', 't.B' ],
  [ 'and of its for', 'var v = this.B.create(); for ( let v of [ this.C.create() ] ) q(); for ( let v = this.C.create() ; q ; ) q(); v.both;', 't.B' ],
  [ 'also in a callback, of a variable around it', 'var v = this.B.create(); l(() => { if ( q ) { let v = this.C.create(); } v.both; });', 't.B' ],
  [ 'var is not', 'var v = this.B.create(); { var v = this.C.create(); } v.both;', 't.C' ],
  [ 'both sides of && hold', 'if ( this.B.isInstance(o) && q ) o.both;', 't.B' ],
  [ 'a condition of ?:', 'q(this.B.isInstance(o) ? o.both : null);', 't.B' ],
  [ 'and before &&', 'q(this.B.isInstance(o) && o.both);', 't.B' ],
  [ 'a property holds what was just assigned', twoMethods('this.x = this.C.create();', 'this.x = this.B.create(); this.x.both;'), 't.B' ],
  [ 'and not what its last value had', 'this.x.y = this.B.create(); this.x = q; this.x.y.both;', '' ],
  [ 'none of || holds after it', 'if ( ! this.B.isInstance(o) || q ) return; o.both;', 't.B' ],
  [ 'the other branch of isInstance', 'var v = q ? this.B.create() : this.C.create(); if ( ! this.B.isInstance(v) ) v.both;', 't.C' ],
  [ 'typeof string', "var v = q ? this.B.create() : ''; if ( typeof v === 'string' ) v.both;", '' ],
  [ 'typeof function', "var v = q ? this.B.create() : function() {}; if ( typeof v === 'function' ) v.both;", '' ],
  [ 'instanceof Array', 'var v = q ? this.B.create() : []; if ( v instanceof Array ) v.both;', '' ],
  [ 'Array.isArray', 'var v = q ? this.B.create() : []; if ( Array.isArray(v) ) v.both;', '' ],
  [ 'foam.String.isInstance', "var v = q ? this.B.create() : ''; if ( foam.String.isInstance(v) ) v.both;", '' ],
  [ 'the rest of a list is a list', 'var [ x, ...rest ] = [ this.B.create() ]; rest[0].both;', 't.B' ],
  [ 'a pattern assigns a property', '[ this.x ] = [ this.B.create() ]; this.x.both;', 't.B' ],
  [ 'a list no variable holds', 'q().push(this.B.create()); this.B.create().both;', 't.B' ],
  [ 'a new value has none of the old members', 'o.x = this.B.create(); o = q; o.x.both;', '' ]
]);

section('infer — random programs, run for real');

var programs = require('./fixtures/infer/programs');

(function() {
  var rnd = programs.random(1), reads = 0, silent = 0, missed = [];
  var declared = programs.CLASSES.map(function(c) {
    return `foam.CLASS({ package: 't', name: '${c}', properties: ${JSON.stringify(programs.NAMES)} });`;
  }).join('\n');
  for ( var i = 0 ; i < +( process.env.PROGRAMS || 150 ) ; i++ ) {
    var body = programs.program(rnd), seen = programs.seen(body, rnd, 60);
    var text = `foam.CLASS({ package: 't', name: 'A', requires: [ 't.B', 't.C', 't.D' ], methods: [ function f(q, one, more, fail) { ${body} } ] });`;
    var rows = run({ 'b.js': declared, 'a.js': text }).rows['a.js'];
    for ( var name in seen ) {
      var row = rows[text.search(new RegExp('\\?\\.' + name + '\\b')) + 2 + name.length] || [];
      reads++;
      if ( ! row[0] ) silent++;
      else if ( Array.from(seen[name]).some(function(c) { return row.indexOf(c) === -1; }) ) {
        missed.push(name + ' saw ' + Array.from(seen[name]) + ', answered ' + row.slice(1) + ' in ' + body);
      }
    }
  }
  test(reads > 0 && ! missed.length, reads + ' reads: every class seen is among the sure ones' + ( missed.length ? ', but ' + missed.length + ': ' + missed[0] : '' ));
  test(silent < reads / 100, 'and nearly every read has a sure answer: ' + silent + ' have none');
})();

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
  [ 'the class before a mixin with a priority over 100', classes(`foam.CLASS({ package: 't', name: 'M1', ${makes('B')} });`,
    `mixins: [ { path: 't.M1', priority: 200 } ], ${makes('C')}`, 't.D.create().make().both;'), 't.C' ],
  [ 'a requires written as an object', { 'd.js': `foam.CLASS({ package: 't', name: 'D', requires: [ { path: 't.B', name: 'Bee' } ],
    methods: [ function f() { this.Bee.create().both; } ] });` }, 't.B' ],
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

section('infer — what a member or a call gives');

// The members of a class t.A that is an element, with some properties; `f` is a body of a
// method, or more members.
function view(f, more) {
  return Object.assign({ 'v.js': `foam.CLASS({ package: 't', name: 'V', extends: 'foam.u2.Element', properties: [ 'both', 'data' ] });
foam.CLASS({ package: 't', name: 'H', properties: [ { class: 'FObjectProperty', of: 't.B', name: 'x' }, 'y' ] });
foam.ENUM({ package: 't', name: 'E', values: [ 'ON' ] });
foam.RELATIONSHIP({ sourceModel: 't.A', targetModel: 't.C', forwardName: 'many', inverseName: 'back', cardinality: '*:*' });`,
  'a.js': `foam.CLASS({ package: 't', name: 'A', extends: 'foam.u2.Element', requires: [ 't.B', 't.C', 't.V', 't.H', 't.E' ], properties: [ 'x', 'both',
  { class: 'FObjectProperty', of: 't.B', name: 'b' }, { class: 'FObjectProperty', of: 't.H', name: 'h' },
  { class: 'foam.dao.DAOProperty', of: 't.B', name: 'bs' }, { class: 'FObjectArray', of: 't.B', name: 'list' },
  { class: 'Reference', of: 't.B', name: 'r' }, { class: 'String', name: 's' }, { class: 'StringArray', name: 'ss' },
  { class: 'Enum', of: 't.E', name: 'e' }, { class: 'foam.mlang.ExprProperty', name: 'expr' } ], actions: [ { name: 'go', code: function() {} } ],
  methods: [ ${f[0] === '{' || /^(async )?function/.test(f) ? f : `function f(q, o, l) { ${f} }`} ] });` }, more);
}

rules([
  [ 'the rest of the arguments', view('function f() { this.g(1, this.B.create()); }, function g(a, ...xs) { xs[0].both; }'), 't.B' ],
  [ 'an async method gives a promise', view('async function g() { return this.B.create(); }, function f() { this.g().then(x => x.both); }'), 't.B' ],
  [ 'a method takes the class of its type:', view("{ name: 'g', type: 't.B', code: function() {} }, function f() { this.g().both; }"), 't.B' ],
  [ 'and gives itself', view('function g() { return this; }, function f() { this.V.create().g(); this.g().both; }'), 't.A' ],
  [ 'a pattern of an object', 'var { x } = { x: this.B.create() }; x.both;', 't.B' ],
  [ 'a list spread into another', 'var v = [ this.B.create() ]; [ ...v ][0].both;', 't.B' ],
  [ 'a method handed on is called with what a function would be', view('function g(x) { x.both; }, function f() { [ this.B.create() ].forEach(this.g); }'), 't.B' ],
  [ 'and gives what it returns', view('function g(x) { return this.B.create(); }, function f() { [ 1 ].map(this.g)[0].both; }'), 't.B' ],
  [ 'a list of a type in args:', { 'a.js': methods("{ name: 'f', args: 'Context x, t.B[] list', code: function(x, list) { list[0].both; } }") }, 't.B' ],
  [ 'the context in args:', { 'a.js': methods("{ name: 'f', args: [ { type: 'Context', name: 'x' } ], code: function(x) { x.lookup('t.B').create().both; } }") }, 't.B' ],
  [ 'a property class by its short name', { 'a.js': a("properties: [ { class: 'DAOProperty', of: 't.B', name: 'bs' } ], methods: [ function f() { this.bs.find(1).then(x => x.both); } ]") }, 't.B' ],
  [ 'the array of a sink made here', view('foam.dao.ArraySink.create({ array: [ this.B.create() ] }).array[0].both;'), 't.B' ],
  [ 'a number of an array', 'var v = [ this.B.create() ]; v[q].both;', 't.B' ],
  [ 'a key of an object that code chose', 'var v = {}; v[q] = this.B.create(); v[l].both;', 't.B' ],
  [ 'obj[name + $] is a slot', view("this[q + '$'].propName;"), 'foam.lang.internal.PropertySlot', '.propName' ],
  [ 'a slot assigned to x$', view('this.x$ = this.b$; this.x.both;'), 't.B' ],
  [ 'a slot handed to create()', view('this.H.create({ y$: this.b$ }).y.both;'), 't.B' ],
  [ 'slot.get()', view('this.b$.get().both;'), 't.B' ],
  [ 'slot.value', view('this.b$.value.both;'), 't.B' ],
  [ 'an import that is assigned', { 'a.js': a("imports: [ 'x' ], methods: [ function g() { this.x = this.B.create(); }, function f() { this.x.both; } ]") }, 't.B' ],
  [ 'slot(name)', view("this.slot('b').get().both;"), 't.B' ],
  [ 'slot(function, slots)', view('this.slot(function(v) { v.both; }, this.b$);'), 't.B' ],
  [ 'slot(function) holds what it returns', view('this.slot(function(q) { return t.B.create(); }).get().both;'), 't.B' ],
  [ 'a String stays one', view('function g() { this.s.both; }, function f() { this.s = this.B.create(); }'), '' ],
  [ 'and a StringArray', view('function g() { this.ss[0].both; }, function f() { this.ss = [ this.B.create() ]; }'), '' ],
  [ 'an Enum property', view('this.e.label;'), 't.E', '.label' ],
  [ 'an ExprProperty holds a property too', view('this.expr.label;'), 'foam.lang.Property', '.label' ],
  [ 'an FObjectArray', view('this.list[0].both;'), 't.B' ],
  [ 'a reference and $find', view('this.r$find.then(x => x.both);'), 't.B' ],
  [ '$proxy', view('this.bs$proxy.find(1).then(x => x.both);'), 't.B' ],
  [ 'a relationship of many to many', view('this.many.dao.find(1).then(x => x.both);'), 't.C' ],
  [ 'and back', view('this.C.create().back.dao.find(1).then(x => x.both);'), 't.A' ],
  [ 'what is not of the class of a property', view('function g() { this.b.both; }, function f() { this.b = this.C.create(); }'), 't.B' ],
  [ 'a property of any FObject says nothing', view('foam.lang.FObject.create().x = this.B.create(); this.x.both;'), '' ],
  [ 'nor does one of an element not known', view('this.start(q).x = this.B.create(); this.x.both;'), '' ],
  [ 'VALUES of an enum', view('this.E.VALUES[0].label;'), 't.E', '.label' ],
  [ 'model_', view('this.B.model_.label;'), 'foam.lang.Model', '.label' ],
  [ 'prototype', view('this.B.prototype.both;'), 't.B' ],
  [ 'the superclass of a class', view('this.Sub.__proto__.create().both;', { 'd.js': `foam.CLASS({ package: 't', name: 'D', extends: 't.B' });
    foam.CLASS({ refines: 't.A', requires: [ 't.D as Sub' ] });` }), 't.B' ],
  [ 'the constant of an action', view('this.GO.isEnabled;'), 'foam.lang.Action', '.isEnabled' ],
  [ 'getAxiomByName()', view("this.cls_.getAxiomByName('x').label;"), 'foam.lang.Property', '.label' ],
  [ 'getAxiomsByClass()', view('this.cls_.getAxiomsByClass(this.B)[0].both;'), 't.B' ],
  [ 'also of a class nothing is known of', 'q.getAxiomsByClass(this.B)[0].both;', 't.B' ],
  [ 'and of a class known as some object', view('this.h.getAxiomsByClass(this.B)[0].both;'), 't.B' ],
  [ 'or as a String', view('this.s.getAxiomsByClass(this.B)[0].both;'), 't.B' ],
  [ 'getAxioms()', view('this.cls_.getAxioms()[0].code;'), 'foam.lang.Method', '.code' ],
  [ 'clone()', 'this.B.create().clone().both;', 't.B' ],
  [ 'copyFrom()', view('var h = this.H.create(); h.copyFrom({ y: this.B.create() }).y.both;'), 't.B' ],
  [ 'a method with the name of a list method', { 'l.js': `foam.CLASS({ package: 't', name: 'L', methods: [ function filter() { return t.C.create(); } ], properties: [ 'both' ] });`,
    'a.js': methods('function f() { t.L.create().filter().both; }') }, 't.C' ],
  [ 'onDetach() gives what it gets', view('this.onDetach(this.B.create()).both;'), 't.B' ],
  [ 'Promise.all', 'Promise.all([ Promise.resolve(this.B.create()) ]).then(r => r[0].both);', 't.B' ],
  [ 'a then after a then', 'Promise.resolve(q).then(() => this.B.create()).catch(q).then(r => r.both);', 't.B' ],
  [ 'Object.values', 'Object.values({ x: this.B.create() })[0].both;', 't.B' ],
  [ 'Object.assign', 'Object.assign({ x: this.B.create() }, q).x.both;', 't.B' ],
  [ 'Array.from', 'Array.from([ this.B.create() ])[0].both;', 't.B' ],
  [ 'call()', '(function() { this.both; }).call(this.B.create());', 't.B' ],
  [ 'its arguments', '(function(x) { x.both; }).call(q, this.B.create());', 't.B' ],
  [ 'and its result', '(function() { return t.B.create(); }).call(q).both;', 't.B' ],
  [ 'bind()', 'l((function() { this.both; }).bind(this.B.create()));', 't.B' ],
  [ 'push()', 'var v = []; v.push(this.B.create()); v[0].both;', 't.B' ],
  [ 'pushed to a property', view('function f() { this.x = []; this.x.push(this.B.create()); }, function g() { this.x[0].both; }'), 't.B' ],
  [ 'pop()', '[ this.B.create() ].pop().both;', 't.B' ],
  [ 'filter() and slice()', '[ this.B.create() ].filter(q).slice(1)[0].both;', 't.B' ],
  [ 'concat()', '[].concat([ this.B.create() ])[0].both;', 't.B' ],
  [ 'the pieces of a string are a list', "'a b'.split(' ').map(x => this.B.create())[0].both;", 't.B' ],
  [ 'find()', '[ this.B.create() ].find(q).both;', 't.B' ],
  [ 'flatMap()', '[ this.B.create() ].flatMap(x => [ this.C.create() ])[0].both;', 't.C' ],
  [ 'sort()', '[ this.B.create() ].sort((x, y) => y.both);', 't.B' ],
  [ 'reduce() hands on what it starts with', 'l.x = [ 1 ].reduce((x, y) => x.both, this.B.create());', 't.B' ],
  [ 'and what it returns', '[ 1 ].reduce((x, y) => { x && x.both; return this.C.create(); }, null);', 't.C' ],
  [ 'and gives that', '[ 1 ].reduce((x, y) => this.C.create(), null).both;', 't.C' ],
  [ 'a property that holds a function', view('function g() { this.x = function(v) { return v; }; }, function f() { this.x(this.B.create()).both; }'), 't.B' ],
  [ 'or a method of another object', view('function g() { this.x = this.take.bind(this); }, function take(v) { v.both; }, function f() { this.x(this.B.create()); }'), 't.B' ],
  [ 'the of of a DAO made here', view('foam.dao.ProxyDAO.create({ of: this.B }).find(1).then(x => x.both);'), 't.B' ],
  [ 'or of its delegate', view('foam.dao.ProxyDAO.create({ delegate: this.bs }).find(1).then(x => x.both);'), 't.B' ],
  [ 'put() resolves to what it gets', view('this.x.put(this.C.create()).then(x => x.both); this.x = this.bs;'), 't.B,t.C' ],
  [ 'listen() hands over the event, then the record', view('this.bs.listen(function(e, x) { x.both; });'), 't.B' ],
  [ 'and gives no promise', view('this.bs.listen(this.V.create()).then(x => x.both);'), '' ],
  [ 'select() into a sink of a class', view('this.bs.select(this.V.create()).then(x => x.both);'), 't.V' ],
  [ 'select() into a function', view('this.bs.select(x => x.both);'), 't.B' ],
  [ 'the client of a service', { 'services.jrl': 'p({ "name": "auth", "client": """{ "class": "t.B" }""" })',
    'a.js': a("imports: [ 'auth' ], methods: [ function f() { this.auth.both; } ]") }, 't.B' ],
  [ 'a service with an of:', { 'services.jrl': 'p({ name: "auth", client: "{ of: \\"t.B\\" }" })',
    'a.js': a("imports: [ 'auth' ], methods: [ function f() { this.auth.find(1).then(x => x.both); } ]") }, 't.B' ]
]);

section('infer — the calls that build a view');

rules([
  [ 'start(property) is not the property', view('this.start(this.X).label;'), '', '.label' ],
  [ 'nor is start(the class of one)', view('this.start(foam.lang.String).label;'), '', '.label' ],
  [ 'start(X, args) fills its properties', view('this.start(this.V, { data: this.B.create() }).data.both;'), 't.B' ],
  [ 'start(X, args, slot) stores the element', view('this.start(this.V, {}, this.x$); this.x.both;'), 't.V' ],
  [ 'the keys of a spec are properties', { 'v.js': `foam.CLASS({ package: 't', name: 'V', extends: 'foam.u2.Element', properties: [ 'data' ], methods: [ function f() { this.data.both; } ] });`,
    'a.js': a("extends: 'foam.u2.Element', methods: [ function f() { this.tag({ class: 't.V', data: this.B.create() }); } ]") }, 't.B' ],
  [ 'dynamic() inside add() runs as a node of its own', view('this.add(this.dynamic(function() { this.addClass; }));'), 'foam.u2.FunctionNode', '.addClass' ],
  [ 'a spec', view("this.start({ class: 't.V' }).both;"), 't.V' ],
  [ 'the element of a spec', view("({ class: 't.V' }).toE().both;"), 't.V' ],
  [ 'createView()', view("foam.u2.ViewSpec.createView({ class: 't.V' }, null).both;"), 't.V' ],
  [ 'end()', view('this.start(this.V).start().start().end().end().both;'), 't.V' ],
  [ 'tag(), on(), addClass(), br() go on with the element', view("this.tag(this.V).on('click', q).addClass('x').br().both;"), 't.A' ],
  [ 'add() goes on with the element', view('this.add(q).both;'), 't.A' ],
  [ 'a view with an add() of its own', view('this.W.create().add(q).both;', { 'w.js': `foam.CLASS({ package: 't', name: 'W', extends: 'foam.u2.Element', methods: [ function add() { return t.B.create(); } ] });
    foam.CLASS({ refines: 't.A', requires: [ 't.W' ] });` }), 't.B' ],
  [ 'add(function) names properties of the element', view('this.add(function(b) { b.both; });'), 't.B' ],
  [ 'or of the data the view exports', { 'a.js': `foam.CLASS({ package: 't', name: 'A', extends: 'foam.u2.Element', exports: [ 'data' ], requires: [ 't.B', 't.C' ],
    properties: [ { class: 'FObjectProperty', of: 't.B', name: 'x' }, { class: 'FObjectProperty', of: 't.D', name: 'data' } ],
    methods: [ function render() { this.start().add(function(x) { x.both; }); } ] });
    foam.CLASS({ package: 't', name: 'D', properties: [ { class: 'FObjectProperty', of: 't.C', name: 'x' } ] });` }, 't.C' ],
  [ 'select(dao, function)', view('this.select(this.bs, function(x) { x.both; });'), 't.B' ],
  [ 'repeat()', view('this.repeat(1, 2, function() { this.both; });'), 't.A' ],
  [ 'forEach()', view('this.forEach([ this.B.create() ], function(x) { x.both; });'), 't.B' ],
  [ 'call(function, args)', view('this.call(function(x) { x.both; }, [ this.B.create() ]);'), 't.B' ],
  [ 'callIf()', view('this.callIf(q, function() { this.both; });'), 't.A' ],
  [ 'callIfElse()', view('this.callIfElse(q, l, function(x) { x.both; }, [ this.B.create() ]);'), 't.B' ],
  [ 'dynamic() names properties', view('this.dynamic(function(b) { b.both; });'), 't.B' ]
]);

section('infer — the functions of a property and an action');

// A property of t.A of class t.B, with `text`.
function hook(text) {
  return { 'a.js': `foam.CLASS({ package: 't', name: 'A', requires: [ 't.B', 't.C' ], properties: [ 'both', { class: 'FObjectProperty', of: 't.B', name: 'b', ${text} } ] });` };
}

rules([
  [ 'factory', hook('factory: function() { this.both; }'), 't.A' ],
  [ 'setter gets the value', hook('setter: function(v) { v.both; }'), 't.B' ],
  [ 'adapt gets both values', hook('adapt: function(o, n) { n.both; }'), 't.B' ],
  [ 'and the property', hook('adapt: function(o, n, p) { p.label; }'), 'foam.lang.FObjectProperty', '.label' ],
  [ 'visibility names properties', hook('visibility: function(b) { b.both; }'), 't.B' ],
  [ 'view gets the context', hook("view: function(_, X) { X.lookup('t.C').create().both; }"), 't.C' ],
  [ 'labelFormatter gets the object', hook('labelFormatter: function(data) { data.both; }'), 't.A' ],
  [ 'and the property', hook('labelFormatter: function(_, p) { p.label; }'), 'foam.lang.FObjectProperty', '.label' ],
  [ 'tableCellFormatter gets the property', hook('tableCellFormatter: function(v, o, p) { p.label; }'), 'foam.lang.FObjectProperty', '.label' ],
  [ 'tableHeaderFormatter gets it first', hook('tableHeaderFormatter: function(p) { p.label; }'), 'foam.lang.FObjectProperty', '.label' ],
  [ 'and an element as this', hook('tableHeaderFormatter: function() { this.addClass; }'), 'foam.u2.Element', '.addClass' ],
  [ 'any other function is a method of the property', hook('compare: function() { this.label; }'), 'foam.lang.FObjectProperty', '.label' ],
  [ 'isEnabled of an action names properties', { 'a.js': a(`properties: [ { class: 'FObjectProperty', of: 't.B', name: 'b' } ],
    actions: [ { name: 'go', isEnabled: function(b) { return b.both; } } ]`) }, 't.B' ],
  [ 'code of an action gets the context', { 'a.js': a("actions: [ { name: 'go', code: function(X) { X.lookup('t.C').create().both; } } ]") }, 't.C' ],
  [ 'and the object', { 'a.js': a("properties: [ 'both' ], actions: [ function go() { this.both; } ]") }, 't.A' ],
  [ 'a method written as a key', { 'a.js': a("properties: [ 'both' ], methods: { f() { this.both; } }") }, 't.A' ]
]);

section('infer — sure and not sure');

rules([
  [ 'five classes with the name say too little', { 'a.js': [ 1, 2, 3, 4, 5 ].map(function(i) {
    return `foam.CLASS({ package: 't', name: 'K${i}', properties: [ 'both' ] });`; }).join('') +
    methods('function f(q) { var v = null; switch ( q ) { ' + [ 1, 2, 3, 4, 5 ].map(function(i) { return `case ${i}: v = t.K${i}.create(); break;`; }).join(' ') + ' } v.both; }') }, '' ],
  [ 'a variable of too many object literals holds any object', 'var v = null; switch ( q ) { ' +
    Array.from({ length: 30 }, function(_, i) { return `case ${i}: v = { x: this.B.create() }; break;`; }).join(' ') + ' } v.x.both;', '' ],
  [ 'and one of too many classes any class', { 'k.js': Array.from({ length: 20 }, function(_, i) { return `foam.CLASS({ package: 't', name: 'K${i}', extends: 't.B' });`; }).join('\n'),
    'a.js': methods('function f(q) { var v = null; switch ( q ) { ' + Array.from({ length: 20 }, function(_, i) { return `case ${i}: v = t.K${i}; break;`; }).join(' ') + ' } v.create().both; }') }, '' ],
  [ 'a guess is the class, not one that extends it', { 'd.js': `foam.CLASS({ package: 't', name: 'P', properties: [ 'rare', 'both' ] });
    foam.CLASS({ package: 't', name: 'S', extends: 't.P', properties: [ 'rare' ] });`, 'a.js': methods('function f(o) { o.rare; o.both; }') }, 'guess t.P' ]
]);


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

rules([
  // Read first, make() of t.L is only what t.M says.
  [ 'what a file said when it knew less is taken back', {
    '0.js': `foam.CLASS({ package: 't', name: 'M', extends: 't.L', methods: [ function make() { return t.C.create(); } ] });`,
    'a.js': a('methods: [ function f() { this.x = t.L.create().make(); }, function g() { this.x.both; } ]'),
    'l.js': `foam.CLASS({ package: 't', name: 'L', methods: [ function make() { return t.B.create(); } ] });` }, 't.B' ]
]);

var T = require('../lib/infer/types').types({ isA: function(x, y) { return x === y || y === 'P' && x[0] === 'p'; },
  common: function(ids) { return ids.every(function(i) { return i[0] === 'p'; }) ? 'P' : 'FObject'; } }, 2);
var some = [ 'p1', 'p2', 'p3', 'q' ].map(function(id) { return T.of('i', id); });
test(T.show(T.union(some)) === 'w:FObject' && T.union(some.slice().reverse()) === T.union(some), 'too many classes become the same one in any order');

section('infer — a changed file');

r = run({ 'b.js': B, 'a.js': methods(`function f() { this.helper(this.B.create()); }, function helper(p) { p.bName; }`) });
is(r, 'a.js', 'p.bName', 't.B', 'with the call, the parameter has a class');
r = run({ 'b.js': B, 'a.js': methods(`function f() { }, function helper(p) { p.bName; }`) });
is(r, 'a.js', 'p.bName', 'guess t.B', 'with the call gone, nothing is sure any more');

section('infer — a class written short');

// '0.js' is read before the classes it refines.
r = run({ '0.js': `foam.CLASS({ refines: 'Property', properties: [ 'added' ],
    classes: [ { name: 'In', properties: [ 'inName' ] } ] });
foam.CLASS({ refines: 'FObject', methods: [ function mine() { this.clone(); } ] });`,
  'a.js': `foam.CLASS({ package: 't', name: 'P', extends: 'Property' });
foam.CLASS({ package: 't', name: 'A', requires: [ 't.P', 'foam.lang.Property.In' ], methods: [ function f() {
  var p = this.P.create();
  p.label;
  p.added;
  this.In.create().inName;
} ] });` });
is(r, 'a.js', 'p.label', 't.P', 'a refinement of Property leaves the property classes foam.lang.Property');
is(r, 'a.js', 'p.added', 't.P', 'and adds to it');
is(r, 'a.js', 'inName', 'foam.lang.Property.In', 'a class written inside one is inside foam.lang.Property');
is(r, '0.js', 'this.clone', 'foam.lang.FObject', 'this in a refinement written short is that class');

r = run({ 'b.js': `foam.CLASS({ name: 'Slot', properties: [ 'own' ] });
foam.CLASS({ refines: 'Slot', properties: [ 'more' ] });`, 'a.js': `foam.CLASS({ package: 't', name: 'A', requires: [ 'Slot' ], methods: [ function f() { this.Slot.create().more; } ] });` });
is(r, 'a.js', 'more', 'Slot', 'a short id that a class is declared by stays that class');

section('infer — every class found is listed');

var FAMILY = `foam.CLASS({ package: 't', name: 'P', properties: [ 'p' ], methods: [ function go() {} ] });
foam.CLASS({ package: 't', name: 'K', extends: 't.P', methods: [ function go() {} ] });
foam.CLASS({ package: 't', name: 'L', extends: 't.P' });
foam.CLASS({ package: 't', name: 'M', extends: 't.P' });`;

r = run({ 'b.js': FAMILY, 'a.js': methods(`function f(q) {
  var v = q ? t.P.create() : t.K.create();
  v.go();
  var w = q ? t.L.create() : t.M.create();
  w.p;
}`) });
is(r, 'a.js', 'v.go', 't.K,t.P', 'a subclass that declares the name is listed beside its parent');
is(r, 'a.js', 'w.p', 't.L,t.M', 'two classes that inherit a name are both listed');

r = run({ 'b.js': FAMILY + [ 1, 2, 3, 4, 5 ].map(function(i) { return `foam.CLASS({ package: 't', name: 'N${i}', extends: 't.P' });`; }).join(''),
  'a.js': methods('function f(q) { var v = null; switch ( q ) { ' + [ 1, 2, 3, 4, 5 ].map(function(i) { return `case ${i}: v = t.N${i}.create(); break;`; }).join(' ') + ' } v.p; }') });
is(r, 'a.js', 'v.p', 't.N1,t.N2,t.N3,t.N4,t.N5', 'the limit counts the classes that declare the name, here one');

section('infer — names of Object.prototype');

r = run({ 'b.js': B, 'a.js': a(`properties: [ { class: 'FObjectProperty', of: 't.B', name: 'b',
    toString: function() { return ''; }, valueOf: function() { return 1; } } ],
  methods: [ function f(o) { this.b.bName; if ( typeof o === 'constructor' ) return; this.b.go(); } ]`) });
is(r, 'a.js', 'this.b.bName', 't.B', 'a property with a toString of its own');
is(r, 'a.js', 'this.b.go', 't.B', 'typeof compared with such a name');

r = run({ 'b.js': B, 'services.jrl': 'p({ name: "constructor", of: "t.B" })',
  'a.js': a("imports: [ 'constructor as held' ], methods: [ function f() { this.held.find(1).then(x => x.bName); } ]") });
is(r, 'a.js', 'x.bName', 't.B', 'a service of such a name');

section('infer — what a refinement and a wide value keep');

r = run({ 'b.js': B + `
foam.CLASS({ refines: 't.B', properties: [ { name: 'next', documentation: 'more' } ] });`, 'a.js': methods(`function f() { this.B.create().next.cName; }`) });
is(r, 'a.js', 'next.cName', 't.C', 'a refinement keeps the parts of a member it does not write');

var sinks = [ 1, 2, 3, 4, 5, 6, 7, 8, 9 ];
r = run({ 'b.js': sinks.map(function(i) { return `foam.CLASS({ package: 't', name: 'S${i}', implements: [ 'foam.dao.DAO' ] });`; }).join(''),
  'a.js': `foam.CLASS({ package: 't', name: 'A', methods: [ ${sinks.map(function(i) { return `function m${i}() { this.f(t.S${i}.create()); }`; }).join(',')}, function f(k) { k.where; } ] });` });
is(r, 'a.js', 'k.where', 'guess foam.dao.DAO', 'too many classes with only an interface in common become it');

var store = require('../lib/infer/facts')(T);
store.unit = 'reads.js';
store.keysOf('lit');
store.unit = 'writes.js';
store.shape('lit', [ 'k' ]);
test(store.dirty.has('reads.js'), 'who read the keys of a literal is evaluated again when they change');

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
  var before = process.env.FOAM_LSP_CACHE_DIR, noCache = process.env.FOAM_LSP_NO_CACHE;
  // Every project here has a foam3 of its own, which an exported FOAM3_ROOT would replace.
  var foamWas = process.env.FOAM3_ROOT;
  delete process.env.FOAM3_ROOT;
  delete process.env.FOAM_LSP_NO_CACHE;
  var clients = [], logs = [], roots = [];
  var start = function(root, opt) {
    var c = client(Object.assign({ root: root, retryMs: 100, quietMs: 100, log: function(t) { logs.push(t); } }, opt));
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
  // The wait for quiet of a client with `quietMs: QUIET` ends with quietOver(), not by the clock: a busy machine may
  // need longer between two saves than any wait that a test can sit out.
  var QUIET = 599999, waits = [], setTimeout_ = global.setTimeout;
  global.setTimeout = function(fn, ms) {
    var timer = setTimeout_.apply(this, arguments);
    if ( ms === QUIET ) waits.push({ fn: fn, timer: timer });
    return timer;
  };
  var waiting = function() { return waits.filter(function(w) { return ! w.timer._destroyed; }); };
  var sleep = function(ms) { return new Promise(function(done) { setTimeout(done, ms); }); };
  var upTo = async function(done) {
    var end = Date.now() + h.WAIT_MS;
    while ( ! done() && Date.now() < end ) await sleep(50);
  };
  var quietOver = function() { waiting().forEach(function(w) { clearTimeout(w.timer); w.fn(); }); };

  try {
    section('infer — a run, and what a second start does');
    var root = project_(), c = start(root);
    var started = c.start();
    await started;
    await c.idle();
    is_(ask(c, root), 't.B', 'the run in the child gives the answer');
    test(c.runs() === 1, 'it took one run');
    test(c.receiver(path.join(root, 'src/helper.js'), HELPER, HELPER.indexOf('p.bName') + 'p.bName'.length).one === true, 'and says that one class declares the name');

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
    write(root, 'tools/setup.js', `foam.CLASS({ package: 't', name: 'S', requires: [ 't.B', 't.H' ], methods: [ function f() { ${CALL} } ] });`);
    await second.changed(path.join(root, 'tools/setup.js'));
    await second.idle();
    test(second.runs() === runs, 'a save outside src/, which no run reads, starts none');

    // An app with its foam3 in a folder of its own.
    var cacheWas = process.env.FOAM_LSP_CACHE_DIR;
    var app = project_(), saved = {};
    write(app, 'foam3/src/foam.js', '');
    var nested = start(app);
    await nested.start();
    await nested.idle();
    for ( var where of [ 'foam3/tools/x.js', 'foam3/src/x.js' ] ) {
      var had = nested.runs();
      write(app, where, `foam.CLASS({ package: 't', name: 'X', methods: [ function f() { this.f(); } ] });`);
      await nested.changed(path.join(app, where));
      await nested.idle();
      saved[where] = nested.runs() - had;
    }
    test(saved['foam3/src/x.js'] === 1 && saved['foam3/tools/x.js'] === 0, 'a save in src/ of its foam3 starts a run, one beside it does not (got ' + JSON.stringify(saved) + ')');
    fs.rmSync(path.join(app, 'foam3'), { recursive: true });
    fs.rmSync(path.join(app, 'src/foam.js'));
    var kept = '';
    try { await nested.changed(path.join(app, 'src/caller.js')); } catch ( e ) { kept = e.message; }
    test(kept === '', 'a save while foam3 is gone does not throw (got ' + kept + ')');
    // It watches the same files: a run of its own would leave the next client none to start.
    nested.stop();
    kept = '';
    logs.length = 0;
    try {
      var early = start(app, { gitMs: 100, roots: { project: app, foam3: path.join(app, 'foam3') } });
      await early.start();
      await early.idle();
      had = early.runs();
      write(app, 'foam3/src/foam.js', '');
      write(app, 'src/caller.js', '// back\n' + caller(''));
      cp.execFileSync('git', [ '-C', app, 'add', '-A' ]);
      for ( var tries = 0 ; tries < 50 && early.runs() === had ; tries++ ) await new Promise(function(done) { setTimeout(done, 100); });
      await early.idle();
      kept = early.runs() > had ? '' : 'no run';
      early.stop();
      fs.rmSync(path.join(app, 'foam3'), { recursive: true });
      early = start(app, { gitMs: 100, roots: { project: app, foam3: path.join(app, 'foam3') } });
      await early.start();
      await early.idle();
      had = early.runs();
      write(app, 'foam3/src/foam.js', '// a repository of its own');
      await new Promise(function(done) { setTimeout(done, 300); });
      await early.idle();
      had = early.runs();
      write(app, 'foam3/src/more.js', '');
      cp.execFileSync('git', [ '-C', path.join(app, 'foam3'), 'init', '-q' ]);
      cp.execFileSync('git', [ '-C', path.join(app, 'foam3'), 'add', '-A' ]);
      for ( tries = 0 ; tries < 50 && early.runs() === had ; tries++ ) await new Promise(function(done) { setTimeout(done, 100); });
      await early.idle();
      if ( early.runs() === had ) kept += 'no run for its own index';
    } catch ( e ) { kept = e.message; }
    test(kept === '', 'a client made while it is gone, told the folders, runs once git brings it back (got ' + kept + ' ' + logs.join().slice(0, 200) + ')');
    process.env.FOAM_LSP_CACHE_DIR = cacheWas;
    fs.rmSync(path.join(root, 'src/more.js'));
    await second.changed(path.join(root, 'src/more.js'));
    await second.idle();
    is_(ask(second, root), 'a guess: t.B', 'and a deleted one is forgotten');
    var brief = start(root), listed = brief.start();
    brief.leave();
    await listed;
    test(brief.stopped() && ! brief.result(), 'a session that leaves while its files are listed holds no rows');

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
    await upTo(function() { return written() !== was; });
    write(root, 'src/caller.js', caller(''));
    await third.changed(path.join(root, 'src/caller.js'));
    await third.idle();
    is_(ask(third, root), 'a guess: t.B', 'a save during a run is followed by one more');
    write(root, 'src/caller.js', caller(CALL));
    third.join();
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    await third.idle();
    // `c` or `second` may run first on these files; `third` then loads that result and starts no run.
    is_(ask(third, root), 't.B', 'a client that lists its files is not idle');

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
    c = await broken('process.exit(1);', { quietMs: QUIET });
    var failedRuns = c.runs();
    for ( var i = 0 ; i < 3 ; i++ ) {
      write(root, 'src/more.js', '// ' + i);
      await c.changed(path.join(root, 'src/more.js'));
    }
    test(c.runs() === failedRuns && waiting().length === 1, 'saves after a failed run start none at once: ' + ( c.runs() - failedRuns ) + ', ' + waiting().length + ' waiting');
    quietOver();
    await c.idle();
    test(c.runs() === failedRuns + 1, 'and one for all of them later');
    fs.rmSync(path.join(root, 'src/more.js'));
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
    c = start(root, { idleMs: 2000 });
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
    await upTo(function() { return c.helperPid() === null; });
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

    // Its first process answers once, then closes its channel and takes a while to end.
    var closing = path.join(root, '..', path.basename(root) + '-closing');
    roots.push(closing);
    c = await brokenHelper(`var fs = require('fs'), closing = ${JSON.stringify(closing)};
      if ( fs.existsSync(closing) ) require(${JSON.stringify(require.resolve('../lib/infer/helper.js'))});
      else process.once('message', function(m) {
        fs.writeFileSync(closing, '');
        process.send({ id: m.id, rows: {} }, function() { process.disconnect(); setTimeout(function() {}, 2000); });
      });`);
    await new Promise(function(done) { setTimeout(done, 300); });
    ask(c, root, '// more\n' + two);
    await c.idle();
    is_(ask(c, root, '// more\n' + two), 'a guess: t.B', 'a question sent to a helper that is closing goes to a new one');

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
    // The child of this server starts with its server gone.
    for ( var last of [ 'process.exit(0);', 'process.kill(process.pid, "SIGKILL");' ] ) {
      var brief = cp.spawnSync(process.execPath, [ '-e', 'var cp = require("child_process"), spawn = cp.spawn;' +
        'cp.spawn = function() { var c = spawn.apply(this, arguments); require("fs").writeSync(1, String(c.pid)); ' + last + ' };' +
        'require(' + JSON.stringify(require.resolve('../lib/infer/client')) + ')(' + JSON.stringify({ root: root, child: busyChild }) + ').start(); setInterval(function() {}, 1000);' ],
        { encoding: 'utf8', timeout: 60000 });
      test(await gone_(Number(brief.stdout)), 'a run ends whose server is gone before it began: ' + last);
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

    section('infer — sessions waiting for the machine lock');
    var scripts = tmp();
    roots.push(scripts);
    var script_ = function(name, body) {
      var file = path.join(scripts, name);
      fs.writeFileSync(file, body);
      return file;
    };
    var req = function(module) { return 'require(' + JSON.stringify(require.resolve('../lib/infer/' + module)) + ')'; };
    // Each child notes whether it was told that the comparison is done.
    var noted = path.join(scripts, 'spawns');
    var counting = script_('counting.js', 'require("fs").appendFileSync(' + JSON.stringify(noted) +
      ', ( process.argv[4] || "compare" ) + "\\n");' + req('child') + ';');
    var spawns = function() { return fs.readFileSync(noted, 'utf8').trim().split('\n').join(); };
    var ran = async function(root) {
      var c = start(root);
      await c.start();
      await c.idle();
      c.stop();
    };

    root = project_();
    await ran(root);
    write(root, 'src/caller.js', caller(''));
    store.lock(60000);
    c = start(root, { child: counting });
    c.start();
    await upTo(function() { return c.compared() && ! c.running(); });
    await sleep(1000);
    test(spawns() === 'compare', 'one child compares, and none is started while the lock is held: ' + spawns());
    is_(ask(c, root), 'still computing: t.B', 'what the comparison said holds meanwhile');
    store.unlock();
    await c.idle();
    test(spawns() === 'compare,compared', 'then one runs, without comparing again: ' + spawns());
    is_(ask(c, root), 'a guess: t.B', 'and its result is read');

    write(root, 'src/caller.js', caller(CALL));
    store.lock(60000, 'compare');
    // Each time this child asks for the lock and does not get it, it notes that.
    var refused = path.join(scripts, 'refused');
    fs.writeFileSync(refused, '');
    c = start(root, { child: script_('asking.js', 'var s = ' + req('store') + ', lock = s.lock; s.lock = function(ms, name) {' +
      ' var got = lock.apply(s, arguments); if ( name === "compare" && ! got ) require("fs").appendFileSync(' + JSON.stringify(refused) + ', "x"); return got; };' + req('child') + ';') });
    c.start();
    var asked = function() { return fs.statSync(refused).size; };
    await upTo(function() { return asked() > 1 || c.compared(); });
    test(asked() > 1 && c.running() && ! c.compared(), 'one process of the machine compares at a time (asked ' + asked() + ' times)');
    store.unlock('compare');
    await upTo(function() { return c.compared(); });
    test(c.compared(), 'the next one after it');
    await c.idle();

    section('infer — which saves ask for a run');
    root = project_();
    c = start(root);
    await c.start();
    await c.idle();
    write(root, 'src/caller.js', caller(CALL) + '\n// below');
    await c.changed(path.join(root, 'src/caller.js'));
    await c.idle();
    test(c.runs() === 1 && c.stale.size === 0, 'none for a save that changes no class and no fact (runs ' + c.runs() + ', stale ' + c.stale.size + ', ' + logs.join().slice(-200) + ')');
    c.stop();
    c = start(root, { quietMs: QUIET });
    await c.start();
    await c.idle();
    var before_ = c.runs();
    write(root, 'src/n.js', "foam.CLASS({ package: 't', name: 'N', properties: [ 'nName' ] });");
    await c.changed(path.join(root, 'src/n.js'));
    var helper_ = c.helperPid();
    test(helper_ > 0, 'the save started a helper');
    if ( helper_ ) process.kill(helper_, 'SIGKILL');
    await upTo(function() { return c.helperPid() === null; });
    var uses = "foam.CLASS({ package: 't', name: 'H', requires: [ 't.N' ], methods: [ function helper() { var q = this.N.create(); q.nName; } ] });";
    write(root, 'src/helper.js', uses);
    await c.changed(path.join(root, 'src/helper.js'));
    var q = c.receiver(path.join(root, 'src/helper.js'), uses, uses.indexOf('q.nName') + 'q.nName'.length);
    test(said(q) === 't.N' && c.runs() === before_, 'a new helper knows the files saved that no run has followed: ' + said(q));
    c.stop();

    root = project_();
    c = start(root, { quietMs: QUIET });
    await c.start();
    await c.idle();
    var at = c.runs();
    write(root, 'src/caller.js', caller(''));
    await c.changed(path.join(root, 'src/caller.js'));
    var first = waiting()[0];
    write(root, 'src/caller.js', caller('this.H.create().helper(this.B.create().next);'));
    await c.changed(path.join(root, 'src/caller.js'));
    test(c.runs() === at && !! first && first.timer._destroyed && waiting().length === 1, 'no run while such saves go on: each starts the wait again');
    quietOver();
    await c.idle();
    test(c.runs() === at + 1, 'one after they stop');

    section('infer — a save that declares what a file did not find');
    var model = function(name, rest) { return "foam.CLASS({ package: 't', name: '" + name + "'" + rest + " });"; };
    var reader = model('R', ", requires: [ 't.N2' ], methods: [ { name: 'f', args: [ { type: 't.T1', name: 'p' } ], code: function(p) { p.val; } }," +
      " function g() { this.N2.create().made; } ]");
    root = project_();
    write(root, 'src/r.js', reader);
    write(root, 'src/t1.js', model('T1', ''));
    c = start(root);
    await c.start();
    await c.idle();
    var read = function(snippet, text) {
      text = text || reader;
      return said(c.receiver(path.join(root, 'src/r.js'), text, text.indexOf(snippet) + snippet.length));
    };
    // Saves and waits; the runs it took.
    var save = async function(rel, text) {
      var was = c.runs();
      if ( text === null ) fs.rmSync(path.join(root, rel)); else write(root, rel, text);
      await c.changed(path.join(root, rel));
      await c.idle();
      return c.runs() - was;
    };
    test(read('p.val') === 'nothing' && read('create().made') === 'nothing', 'nothing declares the two names yet');
    var T1 = model('T1', ", properties: [ 'val' ]");
    var took = await save('src/t1.js', T1);
    test(took === 1 && read('p.val') === 't.T1', 'a new member somebody asked for: ' + read('p.val') + ' after ' + took + ' runs');
    took = await save('src/n2.js', model('N2', ", properties: [ 'made' ]"));
    test(took === 1 && read('create().made') === 't.N2', 'a new class somebody asked for: ' + read('create().made') + ' after ' + took + ' runs');
    test(await save('src/t1.js', '// a comment\n' + T1) === 0, 'a comment asks for no run');
    test(await save('src/r.js', reader.replace('p.val;', 'p.val; p.val;')) === 0, 'nor does a save that changes no class, as of a method body');
    await save('src/r.js', reader);
    await save('src/t1.js', "foam.CLASS({ package: 't', name: 'T1', properties: [ ");
    await save('src/t1.js', T1);
    test(read('p.val') === 't.T1', 'a class saved half typed and repaired answers again: ' + read('p.val'));
    await save('src/n2.js', null);
    await save('src/n2.js', model('N2', ", properties: [ 'made' ]"));
    test(read('create().made') === 't.N2', 'a class deleted and brought back answers again: ' + read('create().made'));
    var renamed = reader.replace('p.val;', 'p.val; p.other;');
    await save('src/r.js', renamed);
    took = await save('src/t1.js', model('T1', ", properties: [ 'other' ]"));
    test(took === 1 && read('p.other', renamed) === 't.T1',
      'a renamed member is found under its new name, also one first asked for after the run: ' + read('p.other', renamed) + ' after ' + took + ' runs, ' + logs.join().slice(-200));

    // What asks for a name leaves it in no row in these: only a full run can answer.
    var B2 = model('B2', ", properties: [ 'go' ]"), VAL = ", properties: [ { class: 'FObjectProperty', of: 't.B1', name: 'val' } ]";
    var takes = function(body) { return model('R', ", methods: [ { name: 'f', args: [ { type: 't.T1', name: 'p' } ], code: function(p) { " + body + " } } ]"); };
    var lateCases = [
      [ 'a member taken out by a pattern', takes('var { val } = p; val.go;'), 'val.go', 'src/t1.js', model('T1', VAL), 't.B1' ],
      [ 'a member read by its string', takes("p['val'].go;"), '].go', 'src/t1.js', model('T1', VAL), 't.B1' ],
      [ 'a parameter named after a member', model('R', ", properties: [ { class: 'FObjectProperty', of: 't.T1', name: 'data' }, { name: 'x', expression: function(data$val) { return data$val.go; } } ]"),
        'data$val.go', 'src/t1.js', model('T1', VAL), 't.B1' ],
      [ 'a class named in full', takes('t.N3.create().inherited;'), '.inherited', 'src/n3.js', model('N3', ", extends: 't.Up'"), 't.N3' ],
      [ 'a class asked for that inherits the name', model('R', ", requires: [ 't.N3' ], methods: [ function f() { this.N3.create().inherited; } ]"),
        '.inherited', 'src/n3.js', model('N3', ", extends: 't.Up'"), 't.N3' ],
      [ 'a class that gets a parent', takes('p.inherited;'), 'p.inherited', 'src/t1.js', model('T1', ", extends: 't.Up'"), 't.T1' ],
      [ 'a property asked for by its constant name', takes('p.VAL;'), 'p.VAL', 'src/t1.js', model('T1', VAL), 't.T1' ],
      [ 'a refinement that only adds a mixin', takes('p.inherited;'), 'p.inherited', 'src/ref.js',
        "foam.CLASS({ package: 't', name: 'T1Refine', refines: 't.T1', mixins: [ 't.Up' ] });", 't.T1' ],
      [ 'a parameter named after a property of the parent', model('R', ", extends: 't.T1', properties: [ { name: 'x', expression: function(val) { return val.go; } } ]"),
        'val.go', 'src/t1.js', model('T1', VAL), 't.B1' ],
      [ 'a refinement that only adds an interface', takes('p.inherited;'), 'p.inherited', 'src/ref.js',
        "foam.CLASS({ package: 't', name: 'T1Refine', refines: 't.T1', implements: [ 't.Up' ] });", 't.T1' ],
      [ 'a property class by its short name', model('R', ", properties: [ { class: 'MyProp', name: 'q', of: 't.B1' } ], methods: [ function f() { this.q.go; } ]"),
        'this.q.go', 'src/prop.js', model('MyProp', ", extends: 'foam.lang.FObjectProperty'"), 't.B1' ]
    ];
    for ( var late of lateCases ) {
      root = project_();
      write(root, 'src/r.js', late[1]);
      write(root, 'src/t1.js', model('T1', ''));
      write(root, 'src/two.js', B2 + B2.replace("'B2'", "'B1'") + model('Up', ", properties: [ 'inherited' ]"));
      c = start(root);
      await c.start();
      await c.idle();
      var first = read(late[2], late[1]);
      await save(late[3], late[4]);
      test(first !== late[5] && read(late[2], late[1]) === late[5], late[0] + ': ' + first + ', then ' + read(late[2], late[1]));
      c.stop();
    }

    section('infer — a session that joins a client while a run goes on');
    root = project_();
    var slowRun = path.join(root, '..', path.basename(root) + '-slow.js'), hasRead = slowRun + '.read', goOn = slowRun + '.go';
    roots.push(slowRun, hasRead, goOn);
    // The run has read its files and waits to be let go on.
    fs.writeFileSync(slowRun, "var fs = require('fs'), p = require(" + JSON.stringify(require.resolve('../lib/infer/project')) + "), run = p.run;" +
      "p.run = function(a, b) { var r = run(a, b); fs.writeFileSync(" + JSON.stringify(hasRead) + ", ''); while ( ! fs.existsSync(" + JSON.stringify(goOn) + ") ) b(); return r; };" +
      "require(" + JSON.stringify(require.resolve('../lib/infer/child')) + ");");
    c = start(root, { child: slowRun });
    await c.start();
    var end = Date.now() + 60000;
    while ( ! fs.existsSync(hasRead) && Date.now() < end ) await new Promise(function(done) { setTimeout(done, 50); });
    write(root, 'src/caller.js', caller(''));
    await c.join();
    fs.writeFileSync(goOn, '');
    await c.idle();
    is_(ask(c, root), 'a guess: t.B', 'a file changed on disk since the run read it is read by one more');
    c.stop();

    // The same while the child still compares with the result that is stored.
    root = project_();
    c = start(root);
    await c.start();
    await c.idle();
    c.stop();
    write(root, 'src/x.js', "foam.CLASS({ package: 't', name: 'X' });");
    var slowLook = path.join(root, '..', path.basename(root) + '-look.js');
    roots.push(slowLook);
    [ hasRead, goOn ].forEach(function(f) { fs.rmSync(f, { force: true }); });
    var hold = function(name, module, before) {
      return "var m" + module + " = require(" + JSON.stringify(require.resolve('../lib/infer/' + module)) + "), " + name + "_ = m" + module + "." + name + ";" +
        "m" + module + "." + name + " = function() { var r = " + name + "_.apply(null, arguments); " + before + " return r; };";
    };
    var atRun = slowLook + '.ran';
    roots.push(atRun);
    fs.writeFileSync(slowLook, "var fs = require('fs'), t = Date.now(), waits = function(f) { while ( ! fs.existsSync(f) && Date.now() - t < 60000 ); };" +
      hold('compare', 'base', "fs.writeFileSync(" + JSON.stringify(hasRead) + ", ''); waits(" + JSON.stringify(goOn) + ");") +
      hold('run', 'project', "fs.writeFileSync(" + JSON.stringify(atRun) + ", ''); waits(" + JSON.stringify(atRun + '.go') + ");") +
      "require(" + JSON.stringify(require.resolve('../lib/infer/child')) + ");");
    roots.push(atRun + '.go');
    c = start(root, { child: slowLook });
    await c.start();
    end = Date.now() + 60000;
    while ( ! fs.existsSync(hasRead) && Date.now() < end ) await new Promise(function(done) { setTimeout(done, 50); });
    write(root, 'src/caller.js', caller(''));
    await c.join();
    fs.writeFileSync(goOn, '');
    while ( ! fs.existsSync(atRun) && Date.now() < end ) await new Promise(function(done) { setTimeout(done, 50); });
    is_(ask(c, root), 'still computing: t.B', 'what the child compared before the file changed makes nothing sure');
    fs.writeFileSync(atRun + '.go', '');
    await c.idle();
    is_(ask(c, root), 'a guess: t.B', 'and the run after it does');
    c.stop();

    root = project_();
    var once = path.join(root, '..', path.basename(root) + '-once.js');
    roots.push(once, once + '.failed');
    fs.writeFileSync(once, "var fs = require('fs'), f = __filename + '.failed'; if ( ! fs.existsSync(f) ) { fs.writeFileSync(f, ''); process.exit(1); }" +
      "require(" + JSON.stringify(require.resolve('../lib/infer/child')) + ");");
    c = start(root, { child: once });
    await c.start();
    await c.idle();
    await c.join();
    await c.idle();
    is_(ask(c, root), 't.B', 'a session that joins after a failed run gets another');
    c.stop();

    section('infer — the last session leaves');
    var waitFor = async function(done) {
      var until = Date.now() + 60000;
      while ( ! done() && Date.now() < until ) await new Promise(function(r) { setTimeout(r, 50); });
    };
    // A client whose run has read its files and waits, with no session left.
    var leftAlone = async function() {
      [ hasRead, goOn ].forEach(function(f) { fs.rmSync(f, { force: true }); });
      root = project_();
      var exits = process.listenerCount('exit');
      c = start(root, { child: slowRun, gitMs: 100 });
      await c.start();
      await waitFor(function() { return fs.existsSync(hasRead); });
      c.leave();
      return exits;
    };
    var exits = await leftAlone();
    test(c.running() && ! c.stopped(), 'a run already started goes on');
    write(root, 'src/caller.js', caller(''));
    git(root, [ 'add', '-A' ]);
    git(root, [ '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'left' ]);
    await new Promise(function(r) { setTimeout(r, 500); });
    fs.writeFileSync(goOn, '');
    await c.idle();
    await new Promise(function(r) { setTimeout(r, 500); });
    test(!! store.read(root, 'rows'), 'and stores its result');
    test(c.stopped() && ! c.running() && c.runs() === 1 && c.helperPid() === null && process.listenerCount('exit') === exits,
      'after which nothing runs or listens, and a commit meanwhile asked for nothing');

    await leftAlone();
    await c.join();
    fs.writeFileSync(goOn, '');
    await c.idle();
    test(c.runs() === 1 && ! c.stopped(), 'a session that joins meanwhile uses that run');
    is_(ask(c, root), 't.B', 'and has its result');
    c.stop();

    c = start(root);
    await c.start();
    await c.idle();
    c.leave();
    test(c.stopped(), 'with no run going on all stops at once');

    var at0 = fs.statSync(store.fileOf(root, 'rows')).mtimeMs;
    store.touch(root);
    test(fs.statSync(store.fileOf(root, 'rows')).mtimeMs === at0, 'a start leaves the time of a new result: to another session a new time is a new result');
    var aged = new Date(Date.now() - 3 * 864e5);
    fs.utimesSync(store.fileOf(root, 'rows'), aged, aged);
    store.touch(root);
    test(Date.now() - fs.statSync(store.fileOf(root, 'rows')).mtimeMs < 60000, 'and renews that of an old one, for a prune');

    section('infer — the priority of a run');
    var seen = path.join(scripts, 'priority');
    var looks = script_('looks.js', 'var p = ' + req('project') + ', run = p.run; p.run = function(a, b) {' +
      'require("fs").writeFileSync(' + JSON.stringify(seen) + ', String(require("os").getPriority())); return run(a, b); };' + req('child') + ';');
    root = project_();
    c = start(root, { child: looks });
    await c.start();
    await c.idle();
    test(fs.readFileSync(seen, 'utf8') === '10', 'the run is at a low priority');
    root = project_();
    logs.length = 0;
    c = start(root, { child: script_('refused.js', 'require("os").setPriority = function() { throw new Error("not allowed"); };' + req('child') + ';') });
    await c.start();
    await c.idle();
    is_(ask(c, root), 't.B', 'a run that may not lower it goes on');
    test(/cannot lower the priority[\s\S]*not allowed/.test(logs.join()), 'and says so');

    section('infer — rows between an edit and a run');
    var twoLines = "foam.CLASS({ package: 't', name: 'H', methods: [\n  function helper(p) {\n    p.bName;\n  }\n] });";
    root = project_();
    await ran(root);
    c = start(root);
    await c.start();
    c.opened(path.join(root, 'src/helper.js'), HELPER);
    is_(ask(c, root, HELPER + '\n// below'), 't.B', 'the text an editor opened is what an edit moves rows from');
    await c.idle();
    write(root, 'src/helper.js', twoLines);
    await c.changed(path.join(root, 'src/helper.js'));
    ask(c, root, '//\n//\n' + twoLines);
    await c.idle();
    is_(ask(c, root, twoLines), 't.B', 'the saved rows are kept beside those of a later unsaved text');

    var marker = path.join(scripts, 'left');
    var leaving = script_('leaving.js', 'var fs = require("fs"); if ( fs.existsSync(' + JSON.stringify(marker) + ') ) ' + req('helper') +
      '; else process.on("message", function() { fs.writeFileSync(' + JSON.stringify(marker) + ', ""); process.exit(0); });');
    c = start(root, { helper: leaving });
    await c.start();
    await c.idle();
    logs.length = 0;
    ask(c, root, '//\n' + twoLines);
    await c.idle();
    test(fs.existsSync(marker) && ! logs.length, 'a helper that left as it was asked is not a failure');
    is_(ask(c, root, '//\n' + twoLines), 't.B', 'and another answers');
    c.stop();

    write(root, 'src/helper.js', '// above\n' + HELPER);
    c = await after(root);
    is_(ask(c, root, '// above\n' + HELPER), 't.B', 'a start after changes takes the new rows of a differing file');
    c.stop();

    section('infer — a service that names another class');
    var service = function(cls) { return 'p({ "name": "bService", "client": """{ "class": "' + cls + '" }""" })\n'; };
    var IMPORTS = "foam.CLASS({ package: 't', name: 'H', imports: [ 'bService' ], methods: [ function helper() { this.bService.bName; } ] });";
    root = project_();
    write(root, 'src/services.jrl', service('t.B'));
    write(root, 'src/helper.js', IMPORTS);
    await ran(root);
    var use = function(c) { return c.receiver(path.join(root, 'src/helper.js'), IMPORTS, IMPORTS.indexOf('.bName') + '.bName'.length); };
    var compare = async function() {
      var c = start(root, { child: stuck });
      c.start();
      await upTo(function() { return c.compared(); });
      return c;
    };
    write(root, 'src/unrelated.js', "foam.CLASS({ package: 't', name: 'U' });");
    c = await compare();
    test(said(use(c)) === 't.B', 'the service gives the class: ' + said(use(c)));
    c.stop();
    write(root, 'src/services.jrl', service('t.C'));
    c = await compare();
    test(said(use(c)) === 'nothing', 'and a file that says its name follows a change of it: ' + said(use(c)));
    c.stop();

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
    global.setTimeout = setTimeout_;
    clients.forEach(function(c) { c.stop(); });
    roots.forEach(function(r) { fs.rmSync(r, { recursive: true, force: true }); });
    if ( before === undefined ) delete process.env.FOAM_LSP_CACHE_DIR; else process.env.FOAM_LSP_CACHE_DIR = before;
    if ( noCache !== undefined ) process.env.FOAM_LSP_NO_CACHE = noCache;
    if ( foamWas !== undefined ) process.env.FOAM3_ROOT = foamWas;
  }
}

// ---- definition asks it -----------------------------------------------------------------

function definitionCases() {
  section('infer — definition asks for a receiver no class is written for');
  var handler = h.defHandler, binder = handler.binder;
  var text = `foam.CLASS({ package: 't', name: 'Z', methods: [ function f(sink) { sink.array; sink.where; sink.select_; sink.getFile; this.g(function() { this.array; }); } ] });`;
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
  r = row(sure([ 'foam.dao.MDAO', 'foam.dao.NullDAO' ]), 'sink.where');
  test(r.sure && !! binder.place(r.symbol), 'classes that inherit the name from one class are one answer');
  r = row(sure([ 'foam.dao.MDAO', 'foam.dao.AbstractDAO' ]), 'sink.select_');
  test(! r.sure && r.why === 'one of several classes' && r.symbol.id === 'foam.dao.AbstractDAO', 'a parent and a subclass that both declare it: the parent, as a guess (got ' + r.symbol.id + ')');
  r = row(sure([ 'no.such.Fetcher', 'foam.apploader.WebModelFileFetcher' ]), 'sink.getFile');
  test(! r.sure && r.why === 'one of several classes' && r.symbol.id === 'foam.apploader.WebModelFileFetcher',
    'a class that is nowhere leaves the known one a guess (got ' + r.sure + ' ' + r.why + ' ' + r.symbol.id + ')');
  r = row(Object.assign(sure([ 'no.such.Fetcher', 'foam.apploader.WebModelFileFetcher' ]), { one: true }), 'sink.getFile');
  test(r.sure && r.symbol.id === 'foam.apploader.WebModelFileFetcher', 'unless one class declares the name for all of them');
  r = row(sure([ 'foam.apploader.NodeModelFileFetcher', 'foam.apploader.WebModelFileFetcher' ]), 'sink.getFile');
  test(! r.sure && r.why === 'one of several classes', 'a class that is not loaded, read from its file, is one of the several');
  r = row(sure([ 'foam.apploader.NodeModelFileFetcher' ]), 'sink.getFile');
  test(r.sure && !! binder.place(r.symbol), 'alone it is the answer');
  r = row(sure([ 'foam.lang.FObject' ]), 'sink.array');
  test(! r.sure && r.why === 'receiver unknown', 'no class with the member leaves the receiver unknown');
  r = row({ classes: [ 'foam.dao.ArraySink' ], sure: false, why: 'a guess' }, 'this.array');
  test(r.why === 'this unknown', 'a guess leaves an unknown this to the word rules');
  r = row(sure([ 'foam.dao.ArraySink' ]), 'this.array');
  test(r.sure, 'a sure answer does not');
  binder.infer = null;
}

definitionCases();

module.exports = { done: h.withCacheDir(childCases) };
