/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Evaluates one file against what the project has said so far, and answers, for each
// `obj.name` of it, which classes `obj` can be.

var crypto = require('crypto');
var tree   = require('../read/tree');

// The most classes that declare a name for an answer to be worth giving.
var MAX_OWNERS = 4;
// A name on more classes than this says too little about which one a variable holds.
var MAX_GUESS = 60;

var NATIVE = new Set([ Object, Array, String, Function, Promise, Map, Set, Date, RegExp, Error, Number ].flatMap(function(c) {
  return Object.getOwnPropertyNames(c.prototype).concat(Object.getOwnPropertyNames(c));
}).concat(( 'value type text style id data children parent target width height x y title files message status code href hash key ' +
  'checked disabled focus blur click remove select add set get has close open error result label options index left top right bottom size' ).split(' ')));

// Names every function and object literal by the members around it, so that an edit
// elsewhere in the file leaves the name as it was.
function names(rel, root, reads) {
  // Short: these names are most of what is stored.
  var out = new Map(), counts = new Map(), file = crypto.createHash('sha1').update(rel).digest('base64').slice(0, 8);
  var walk = function(node, around) {
    var label = null;
    if ( node.type === 'MemberExpression' && ! node.computed && node.property.type === 'Identifier' ) reads.push(node.property);
    if ( node.type === 'Property' && node.key.type === 'Identifier' ) label = node.key.name;
    else if ( node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' ) label = node.id && node.id.name;
    else if ( node.type === 'ObjectExpression' ) {
      var n = node.properties.find(function(p) { return p.type === 'Property' && p.key.name === 'name'; });
      if ( n && typeof n.value.value === 'string' ) label = n.value.value;
    }
    if ( /Function|^ObjectExpression|^NewExpression/.test(node.type) ) {
      var i = counts.get(around) || 0;
      counts.set(around, i + 1);
      out.set(node, file + around + ':' + i);
    }
    var inner = label ? around + '/' + label : around;
    tree.children(node).forEach(function(c) { walk(c, inner); });
  };
  walk(root, '');
  return out;
}

// `world` is { T, classes, facts, services }.
function Evaluator(world) {
  this.T = world.T;
  this.classes = world.classes;
  this.facts = world.facts;
  this.services = world.services;
  this.unit = null;
}

Object.assign(Evaluator.prototype, require('./members'), require('./calls'), require('./expressions'),
  require('./statements'), require('./models'));

Evaluator.prototype.nameOf = function(node) { return this.unit.names.get(node); };

// The variables that a function assigns again: { all, inner }, those that a function
// inside it assigns.
Evaluator.prototype.reassigned = function(fn) {
  var found = this.unit.reassigned.get(fn), self = this;
  if ( found ) return found;
  found = { all: new Set(), inner: new Set() };
  var walk = function(n, inner) {
    if ( n.type === 'AssignmentExpression' || /^For(Of|In)Statement$/.test(n.type) ) self.namesOf(n.left).forEach(function(name) {
      found.all.add(name);
      if ( inner ) found.inner.add(name);
    });
    tree.children(n).forEach(function(c) { walk(c, inner || /Function/.test(n.type) && n !== fn); });
  };
  walk(fn, false);
  this.unit.reassigned.set(fn, found);
  return found;
};

// The classes of the object before the name that ends at `end`.
Evaluator.prototype.answer = function(end, found) {
  if ( ! found.length ) return;
  var list = this.unit.found.get(end);
  if ( ! list ) this.unit.found.set(end, list = []);
  list.push.apply(list, found);
};

// An object nothing is known about: keeps the names used on it.
Evaluator.prototype.unknown = function(n, env) {
  var p = this.pathOf(n.object);
  if ( ! p ) return;
  var root = p.split('.')[0], e = env;
  while ( root !== 'this' && e && ! e.v.has(root) ) e = e.up;
  if ( ! e ) return;
  var key = ( root === 'this' ? env.selfName : e.id ) + '|' + p;
  var use = this.unit.uses.get(key);
  if ( ! use ) this.unit.uses.set(key, use = []);
  use.push([ n.property.end, n.property.name.replace(/(.)\$$/, '$1') ]);
};

// The one class that has every name used on a variable: a guess, never sure.
Evaluator.prototype.guesses = function(rows) {
  var classes = this.classes;
  this.unit.uses.forEach(function(use) {
    var names = Array.from(new Set(use.map(function(u) { return u[1]; })));
    if ( names.some(function(n) { return ! classes.ownersOf(n).length && ! NATIVE.has(n); }) ) return;
    var rare = names.filter(function(n) { return ! NATIVE.has(n); }).sort(function(a, b) {
      return classes.ownersOf(a).length - classes.ownersOf(b).length;
    });
    if ( ! rare.length || classes.ownersOf(rare[0]).length > MAX_GUESS ) return;
    var fit = classes.ownersOf(rare[0]).filter(function(c) {
      return names.every(function(n) { return classes.find(c, n) || NATIVE.has(n); });
    });
    fit = fit.filter(function(c) { return ! fit.some(function(d) { return d !== c && classes.isA(c, d); }); });
    if ( fit.length === 1 ) use.forEach(function(u) {
      if ( ! rows[u[0]] && classes.find(fit[0], u[1]) ) rows[u[0]] = [ 0, fit[0] ];
    });
  });
};

// rows: { end of a name: [ 1 when sure, class id, ... ] }
// Every class found is listed, a subclass beside its parent too: either declaration may be
// the one that runs. Sure says no class that was followed is missing, not that there is no
// other: what nothing is known of, as the result of `o.whatever()`, adds nothing to a row.
Evaluator.prototype.rows = function() {
  var rows = {};
  this.unit.found.forEach(function(list, end) {
    var owners = new Set(), ids = new Set(), wide = false;
    list.forEach(function(a) {
      owners.add(a.owner);
      ids.add(a.id);
      wide = wide || a.wide;
    });
    if ( owners.size > MAX_OWNERS ) return;
    rows[end] = [ wide ? 0 : 1 ].concat(Array.from(ids).sort());
  });
  this.guesses(rows);
  return rows;
};

// { rows, unrowed } of the file at `rel` whose tree is `root`; `unrowed` are the names it
// reads that no row answers. What it tells the project goes into world.facts, under `rel`.
Evaluator.prototype.file = function(rel, root) {
  this.facts.unit = rel;
  var reads = [];
  this.unit = { rel: rel, names: names(rel, root, reads), functions: new Map(), seen: new Map(), found: new Map(),
    uses: new Map(), reassigned: new Map() };
  var env = this.scope({ id: rel, re: this.reassigned(root) });
  this.run(root, env);
  var rows = this.rows();
  this.unit = null;
  var unrowed = reads.filter(function(p) { return ! rows[p.end]; }).map(function(p) { return p.name.replace(/(.)\$.*$/, '$1'); });
  return { rows: rows, unrowed: unrowed };
};

module.exports = Evaluator;
