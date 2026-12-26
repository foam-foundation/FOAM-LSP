/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The model objects of a JS file, built from its syntax tree for the checks: what
// running the file's foam.CLASS calls would pass them, as far as it is written as
// literals. A function stands for itself (toString and length, it does nothing).
//
//   read(text) -> { root, broken, models }, one parse for one text
//
// Each object, array and function has its tree node in `node_`. A model has `type_`,
// `sourceLine_` (0-based) and `open_`: a list of members holds something that only code
// can tell, so a name missing from it proves nothing.

var tree = require('./tree');
var decl = require('./declarations');

var MEMBER_LISTS = [ 'properties', 'actions', 'imports', 'constants', 'implements', 'mixins' ];

var last = new Map(), KEPT = 4;

function hide(value, name, hidden) {
  Object.defineProperty(value, name, { value: hidden, writable: true, configurable: true });
  return value;
}

// The value of a node, or undefined when only code can tell it. `seen.open` is set when
// an element of an array or a key of an object is left out; such an object has `open_` too.
function value(node, text, seen) {
  switch ( node.type ) {
    case 'Literal': return node.value;
    case 'TemplateLiteral': case 'BinaryExpression': return decl.str(node);
    case 'CallExpression': {
      // foam.Function.memoize1(function(v) {...}) is a function of the same arguments.
      var inner = node.arguments.find(function(a) { return /Function/.test(a.type); });
      return inner && value(inner, text, seen);
    }
    case 'UnaryExpression':
      var v = node.argument.type === 'Literal' ? node.argument.value : undefined;
      return v === undefined ? undefined : node.operator === '-' ? -v : node.operator === '!' ? ! v : undefined;
    case 'ArrayExpression': {
      var list = [], open = { open: false };
      node.elements.forEach(function(el) {
        if ( ! el ) return;
        if ( el.type === 'SpreadElement' ) {
          var spread = el.argument.type === 'ArrayExpression' && value(el.argument, text, seen);
          if ( spread ) list.push.apply(list, spread); else seen.open = true;
          return;
        }
        var v = value(el, text, seen);
        if ( v === undefined ) seen.open = true; else list.push(v);
      });
      return hide(list, 'node_', node);
    }
    case 'ObjectExpression': {
      var out = {};
      node.properties.forEach(function(p) {
        if ( p.type !== 'Property' || p.computed || p.kind !== 'init' ) { seen.open = true; hide(out, 'open_', true); return; }
        out[p.key.type === 'Identifier' ? p.key.name : String(p.key.value)] = value(p.value, text, seen);
      });
      return hide(out, 'node_', node);
    }
    case 'FunctionExpression': case 'ArrowFunctionExpression': {
      var fn = function() {};
      var count = node.params.findIndex(function(p) { return p.type === 'AssignmentPattern' || p.type === 'RestElement'; });
      Object.defineProperties(fn, {
        name:   { value: node.id ? node.id.name : '', configurable: true },
        length: { value: count === -1 ? node.params.length : count, configurable: true },
        toString: { value: function() { return text.slice(node.start, node.end); } }
      });
      return hide(fn, 'node_', node);
    }
  }
}

// Whether an object literal has a key that only code can tell: a spread, or `[x]:`.
function unwritten(node) {
  return node.properties.some(function(p) { return p.type !== 'Property' || p.computed; });
}

// Sets `open_` on a model, and on each inner class of it. Only the lists that name members
// matter: a `value: SOME_CONSTANT` takes nothing away. `javaOpen_` is the same for its Java.
function markOpen(m, node) {
  var keys = decl.keys(node);
  var notText = function(k) { return keys.has(k) && decl.str(keys.get(k).value) === undefined; };
  var listOpen = function(k) {
    var p = keys.get(k);
    if ( ! p ) return false;
    var list = p.value;
    if ( k === 'constants' && list.type === 'ObjectExpression' ) return unwritten(list);
    if ( list.type !== 'ArrayExpression' ) return decl.str(list) === undefined;
    return list.elements.some(function(el) {
      if ( ! el || el.type === 'FunctionExpression' ) return false;
      if ( el.type === 'ArrayExpression' ) return decl.str(el.elements[0]) === undefined;
      if ( el.type !== 'ObjectExpression' ) return decl.str(el) === undefined;
      var own = decl.keys(el), name = own.get('name') || own.get('path');
      return unwritten(el) || !! name && decl.str(name.value) === undefined;
    });
  };
  hide(m, 'open_', unwritten(node) || [ 'name', 'package', 'extends', 'refines' ].some(notText) || MEMBER_LISTS.some(listOpen));
  // Java also calls what these bring in.
  hide(m, 'javaOpen_', m.open_ || notText('javaCode') || [ 'methods', 'listeners', 'javaImports', 'javaExtends' ].some(listOpen));
  ( Array.isArray(m.classes) ? m.classes : [] ).forEach(function(inner) {
    if ( inner && inner.node_ && inner.node_.type === 'ObjectExpression' ) markOpen(inner, inner.node_);
  });
}

function model(call, text, lineOf) {
  var seen = { open: false }, m = value(call.model, text, seen);
  if ( call.type === 'LIB' && ! m.name ) return null;
  m.type_ = call.type;
  if ( call.type === 'RELATIONSHIP' && ! m.name && m.sourceModel ) {
    var s = String(m.sourceModel), short = function(id) { return id.split('.').pop(); };
    m.package = m.package || s.substring(0, s.lastIndexOf('.'));
    m.name = short(s) + short(String(m.targetModel || '')) + 'Relationship';
  }
  markOpen(m, call.model);
  m.sourceLine_ = lineOf(call.at);
  return m;
}

function read(text) {
  var hit = last.get(text);
  if ( hit ) return hit;
  var parsed;
  try { parsed = tree.parse(text); }
  catch ( e ) {
    if ( ! ( e instanceof RangeError ) ) throw e;
    require('../../src/logError').logLspError('read: file nested too deep for the checks', e);
    parsed = tree.parse('');
    text = '';
  }
  var starts = [ 0 ];
  for ( var i = text.indexOf('\n') ; i !== -1 ; i = text.indexOf('\n', i + 1) ) starts.push(i + 1);
  var lineOf = function(offset) {
    var lo = 0, hi = starts.length - 1;
    while ( lo < hi ) {
      var mid = ( lo + hi + 1 ) >> 1;
      if ( starts[mid] <= offset ) lo = mid; else hi = mid - 1;
    }
    return lo;
  };
  var out = { root: parsed.tree, broken: parsed.broken,
    models: decl.calls(parsed.tree).map(function(c) { return model(c, text, lineOf); }).filter(Boolean) };
  last.set(text, out);
  if ( last.size > KEPT ) last.delete(last.keys().next().value);
  return out;
}

module.exports = { read: read };
