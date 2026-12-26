/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// bench/record.js: the rewrite keeps what a program does, the recorded parent lists are
// in lookup order, and a step over its time does not end a phase.

var h = require('./_harness');
var test = h.test, section = h.section;
var record = require('../bench/record');

section('record: a rewritten program does what it did');

[
  'var a = null; return a?.b.c;',
  'var a = null; return a?.foo().bar;',
  'var a = {}; return a.b?.().c;',
  'var a = { b: null }; return a.b?.c.d.e;',
  'var a = null, o = {}; return [ o.x, a?.[0].c ];',
  'var a = { b: { c: 1 } }; return [ a?.b.c, a.b?.c, a?.b?.c ];',
  'var a; return (a?.b).c;',
  'var a = { n: 1, f: function() { return this.n; } }; return [ a.f(), a?.f(), a.f?.(), (a.f)(), (a?.f)() ];',
  'var a = { t: function(s) { return [ this === a, s[0] ]; } }; return a.t`x`;',
  'var o = { x: 1 }; return [ typeof o.x, typeof o.y ];',
  'var o = { a: { b: 1 } }; delete o.a.b; o.a.c = 2; o.a.c++; [ o.a.d ] = [ 3 ]; for ( o.a.e of [ 4 ] ); return o;',
  'return"ab".length;',
  'var n = { C: function() { this.v = 1; } }; return [ new n.C().v, new n.C().v ];',
  'var n = { C: [ function() { this.v = 2; } ] }; return new n.C[0]().v;',
  'var n = { t: function() { return function() { this.v = 3; }; } }; return (new n.t``).v;',
  'class A { get p() { return this.q; } } class B extends A { constructor() { super(); this.q = 5; } r() { return [ super.p, super.constructor.name ]; } } return new B().r();',
  'var a = {}, b = { c: 7 }; return (a, b).c;'
].forEach(function(src) {
  var run = function(text) {
    try { return JSON.stringify([ new Function(text)() ]); }
    catch ( e ) { return 'throws ' + e.constructor.name; }
  };
  var text = record.rewrite('test.js', src);
  var was = run(src), now = text && run(text);
  test(text !== src && now === was, src + ' gives ' + was + ', rewritten: ' + now);
});

section('record: parent lists are in lookup order');

foam.INTERFACE({ package: 'test.record', name: 'Pings', methods: [ { name: 'ping' } ] });
foam.CLASS({ package: 'test.record', name: 'Base' });
foam.CLASS({ package: 'test.record', name: 'Parent', extends: 'test.record.Base', implements: [ 'test.record.Pings' ], methods: [ function ping() {} ] });
foam.CLASS({ package: 'test.record', name: 'Child', extends: 'test.record.Parent' });

var list = record.ancestors([ 'test.record.Child' ])['test.record.Child'];
test(list.join(' ') === 'test.record.Child test.record.Parent test.record.Pings test.record.Base foam.lang.FObject',
  'the parent comes before its interface, FObject last: ' + list.join(' '));

// A mixin gives its own members only, so its parent is not on the list; the last one wins.
foam.CLASS({ package: 'test.record', name: 'Other' });
foam.CLASS({ package: 'test.record', name: 'First', extends: 'test.record.Other' });
foam.CLASS({ package: 'test.record', name: 'Last', extends: 'test.record.Other' });
foam.CLASS({ package: 'test.record', name: 'Mixed', extends: 'test.record.Base', mixins: [ 'test.record.First', 'test.record.Last' ] });
list = record.ancestors([ 'test.record.Mixed' ])['test.record.Mixed'];
test(list.join(' ') === 'test.record.Mixed test.record.Last test.record.First test.record.Base foam.lang.FObject',
  'the last mixin is the nearest, without its parent: ' + list.join(' '));

section('record: a step over its time ends the step only');

var ran = [];
foam.CLASS({ package: 'test.record', name: 'SlowObject' });
foam.CLASS({ package: 'test.record', name: 'NextObject', methods: [ function ping() { ran.push('object'); } ] });
// The registry here has no test classes: this one stands for foam.core.test.Test.
foam.CLASS({ package: 'test.record', name: 'BaseTest', methods: [ function runTest() {} ] });
foam.CLASS({ package: 'test.record', name: 'SlowTest', extends: 'test.record.BaseTest', methods: [ function runTest() {} ] });
foam.CLASS({ package: 'test.record', name: 'NextTest', extends: 'test.record.BaseTest', methods: [ function runTest() { ran.push('test'); } ] });

// What $R throws, from a call a driver makes outside the driven code's own try.
var slow = function() { throw new Error('step over its time'); };
var SlowObject = foam.maybeLookup('test.record.SlowObject');
SlowObject.create();
SlowObject.getOwnAxioms = slow;
Object.defineProperty(foam.maybeLookup('test.record.SlowTest').prototype, 'runTest', { get: slow, configurable: true });

// Stand for foam.u2.Element, a slow view and the view after it.
foam.CLASS({ package: 'test.record', name: 'BaseElement' });
foam.CLASS({ package: 'test.record', name: 'SlowThing', extends: 'test.record.BaseElement' });
foam.CLASS({ package: 'test.record', name: 'NextThing', extends: 'test.record.BaseElement', methods: [ function write() { ran.push('view'); } ] });
foam.maybeLookup('test.record.SlowThing').getAxiomByName = slow;

var late = function() { return false; };
var drive = function(phase, ids, want) {
  return record.drivers[phase](ids, foam.__context__, late).then(function() {
    test(ran.indexOf(want) !== -1, phase + ': the next class still runs');
  }, function(e) {
    test(false, phase + ': the phase stopped with ' + e.message);
  });
};

var lookup = foam.maybeLookup;
module.exports = {
  done: drive('objects', [ 'test.record.SlowObject', 'test.record.NextObject' ], 'object').then(function() {
    foam.maybeLookup = function(id) { return lookup.call(this, id === 'foam.core.test.Test' ? 'test.record.BaseTest' : id); };
    var done = drive('tests', [ 'test.record.SlowTest', 'test.record.NextTest' ], 'test');
    foam.maybeLookup = lookup;
    return done;
  }).then(function() {
    foam.maybeLookup = function(id) { return lookup.call(this, id === 'foam.u2.Element' ? 'test.record.BaseElement' : id); };
    var done = drive('views', [ 'test.record.SlowThing', 'test.record.NextThing' ], 'view');
    foam.maybeLookup = lookup;
    return done;
  })
};
