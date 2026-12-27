/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The models a .js file declares, read from its tree: each foam.CLASS, ENUM, LIB, ...
// call whose argument is written as an object. A name has to be written too: a string,
// or strings joined with `+`. What code makes (a spread or a variable in a list, a call
// that builds a member, a name from a loop) is not read. A call inside a function is not
// a declaration of the file, unless that function is called where it is written. A method
// written as a signature string ('Type name(args)') is placed at its name in the string.
//
// A model row: { k: 'CLASS'|'ENUM'|..., id, ln (1-based), ext, impl, mix, early (of mix), jimp,
// req, refines, gen, and per member kind (MEMBERS) a [[name, line]] list }; `m` of a LIB has its
// functions and its constants. `gen` marks a class FOAM makes from an interface (ProxyX,
// ClientX): it has that interface's line.

var tree = require('./tree');
var importEntry = require('../importEntry');

// The members a model declares: the row's key, the model's, the kind the CLI prints,
// whether its constant name (foam.String.constantize) finds it too, and whether FOAM
// renames the member to that name.
var MEMBERS = [
  { row: 'p', model: 'properties', kind: 'property', alias: true },
  { row: 'm', model: 'methods',    kind: 'method' },
  { row: 'a', model: 'actions',    kind: 'action',   alias: true },
  { row: 'l', model: 'listeners',  kind: 'listener' },
  { row: 'v', model: 'values',     kind: 'value',    alias: true },
  { row: 'c', model: 'constants',  kind: 'constant', alias: true },
  { row: 'g', model: 'messages',   kind: 'message',  named: true }
];

// The name FOAM gives a class constant: fooBar is FOO_BAR.
function constantize(name) {
  return name.replace(/-/g, '_').replace(/([a-z])([^0-9a-z_])/g, '$1_$2').replace(/\s/g, '').toUpperCase();
}

// The string a node is written as, or undefined.
function str(node) {
  if ( ! node ) return undefined;
  if ( node.type === 'Literal' ) return typeof node.value === 'string' ? node.value : undefined;
  if ( node.type === 'TemplateLiteral' ) return node.expressions.length ? undefined : node.quasis[0].value.cooked;
  if ( node.type === 'BinaryExpression' && node.operator === '+' ) {
    var left = str(node.left), right = str(node.right);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  return undefined;
}

// The keys of an object literal: name -> Property. The last of a doubled key counts, as in JS.
function keys(object) {
  var out = new Map();
  object.properties.forEach(function(p) {
    if ( p.type !== 'Property' || p.computed || p.kind !== 'init' ) return;
    out.set(p.key.type === 'Identifier' ? p.key.name : String(p.key.value), p);
  });
  return out;
}

// The nodes a list holds. ...[ 'a', 'b' ] writes its elements; a spread of anything else is
// made by code.
function items(node) {
  if ( ! node || node.type !== 'ArrayExpression' ) return [];
  return node.elements.flatMap(function(el) {
    return ! el ? [] : el.type === 'SpreadElement' ? items(el.argument) : [ el ];
  });
}

// The members of one list, or of a map of name to value where FOAM takes one (`map`):
// [ { name, at: the offset of its name, node } ]. A list's element is a string, a [ name, value ]
// pair, an object with a `name:` or a named function; `strings: false` for methods, where a
// string is a signature, 'Type name(args)', as an object's `signature:` is.
function elements(node, strings, map) {
  if ( map && node && node.type === 'ObjectExpression' ) {
    return Array.from(keys(node), function(e) { return { name: e[0], at: e[1].start, node: e[1].value }; });
  }
  var out = [];
  items(node).forEach(function(el) {
    if ( el.type === 'CallExpression' && el.callee.type === 'FunctionExpression' ) el = returned(el.callee) || el;
    var name, signed, at = el.start;
    if ( el.type === 'ObjectExpression' ) {
      var key = keys(el).get('name');
      if ( key ) { name = str(key.value); at = key.start; }
      else if ( ! strings && keys(el).get('signature') ) signed = signature(keys(el).get('signature').value);
    }
    else if ( el.type === 'ArrayExpression' ) {
      if ( el.elements[0] ) { name = str(el.elements[0]); at = el.elements[0].start; }
    }
    else if ( el.type === 'FunctionExpression' ) name = el.id ? el.id.name : undefined;
    else if ( strings ) name = str(el);
    else signed = signature(el);
    if ( signed ) out.push(Object.assign(signed, { node: el }));
    else if ( name ) out.push({ name: name, at: at, node: el });
  });
  return out;
}

// The method a string declares, 'Type name(args) throws X { Java }', as foam.lang.AbstractMethod's
// signature: reads it: { name, at: the offset of its name, type }, or null.
function signature(node) {
  var raw = node.type === 'Literal' ? node.raw : node.type === 'TemplateLiteral' ? '`' + node.quasis[0].value.raw : '';
  var m = /^(.\s*)(\S+\s+)([\w$]+)\s*\(([^)]*)/.exec(raw);
  return m && { name: m[3], at: node.start + m[1].length + m[2].length, type: m[2].trim(), args: m[4] };
}

// The named function a function written and called in a list returns, as foam.String.intern's
// private state is made.
function returned(fn) {
  var last = fn.body.body[fn.body.body.length - 1];
  var value = last && last.type === 'ReturnStatement' && last.argument;
  return value && value.type === 'FunctionExpression' && value.id ? value : null;
}

// The class ids of an implements:, mixins:, requires: or javaImports: list.
function ids(node) {
  return items(node).map(function(el) {
    var path = el.type === 'ObjectExpression' ? keys(el).get('path') : null;
    var id   = str(path ? path.value : el);
    return id === undefined ? '' : id.trim();
  }).filter(Boolean);
}

// An imports: or a requires: list: [ { name: as the class calls it, target, at, type: the one it writes } ].
function aliases(node, isRequires) {
  return items(node).map(function(el) {
    var written = str(el) || '', parts = written.trim().split(/\s+as\s+/), type;
    // { path: 'a.B', name: 'C' } or, of imports:, { key: 'a', name: 'b' }
    if ( el.type === 'ObjectExpression' ) {
      var of = function(k) { var v = keys(el).get(k); return v && str(v.value); };
      parts = [ isRequires ? of('path') : of('key') || of('name'), of('name') ];
      type  = of('javaType') || of('type');
    } else if ( ! isRequires ) {
      var imp = importEntry(written);
      parts = imp ? [ imp.key, imp.name ] : [];
      type  = imp && imp.type;
    }
    return parts[0] && { name: parts[1] || ( isRequires ? parts[0].split('.').pop() : parts[0] ), target: parts[0], at: el.start, type: type || undefined };
  }).filter(Boolean);
}

// The ids of a mixins: list that FOAM installs before the class's own members, which win:
// { path: 'a.B', priority: 200 } (foam3 src/foam/lang/FObject.js, installAxioms; a member has 100).
function earlyMixins(node) {
  return ids({ type: 'ArrayExpression', elements: items(node).filter(function(el) {
    var p = el.type === 'ObjectExpression' && keys(el).get('priority');
    return p && p.value.value > 100;
  }) });
}

// Each foam.X({ ... }) call that runs when the file does: [ { type, model, at, node } ].
// `loops` reads the functions given to a forEach or a map too: their calls are written
// models, though how many run is not known.
// foam.SCRIPT declares no class: `scripts` asks for those alone.
function calls(root, loops, scripts) {
  var out = [], stack = [ root ];
  while ( stack.length ) {
    var node = stack.pop(), below = tree.children(node);
    if ( node.type === 'CallExpression' ) {
      var c = node.callee, arg = node.arguments[0];
      if ( c.type === 'MemberExpression' && ! c.computed && c.object.name === 'foam' && arg && arg.type === 'ObjectExpression' &&
           /^[A-Z][A-Z0-9_]*$/.test(c.property.name) && c.property.name !== 'POM' && ( c.property.name === 'SCRIPT' ) === !! scripts ) {
        out.push({ type: c.property.name, model: arg, at: c.property.start, node: node });
        continue;
      }
      // (function() { ... })() and (function() { ... }).call(x) run their body.
      var fn = c.type === 'MemberExpression' && ( c.property.name === 'call' || c.property.name === 'apply' ) ? c.object : c;
      if ( isFunction(fn) ) below = [ fn.body ].concat(node.arguments);
      else if ( loops && c.property && ( c.property.name === 'forEach' || c.property.name === 'map' ) ) {
        below = below.map(function(n) { return isFunction(n) && node.arguments.indexOf(n) !== -1 ? n.body : n; });
      }
    }
    else if ( isFunction(node) ) continue;
    for ( var i = below.length - 1 ; i >= 0 ; i-- ) stack.push(below[i]);
  }
  return out;
}

function isFunction(node) {
  return node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression' || node.type === 'FunctionDeclaration';
}

// The ids the foam.SCRIPT calls of a tree give a `requires:` to name: each script's own,
// and those its code registers a class under, `foam.register(cls, 'a.b.C')`.
function scriptIds(root) {
  return calls(root, false, true).flatMap(function(call) {
    var out = [ idOf(call.type, keys(call.model)) ], stack = [ call.model ];
    while ( stack.length ) {
      var node = stack.pop(), c = node.type === 'CallExpression' && node.callee;
      if ( c && c.type === 'MemberExpression' && c.object.name === 'foam' && c.property.name === 'register' ) out.push(str(node.arguments[1]));
      stack.push.apply(stack, tree.children(node));
    }
    return out.filter(Boolean);
  });
}

// The id a model states by its keys, or ''.
function idOf(type, model) {
  var get  = function(key) { var p = model.get(key); return p && p.value; };
  var text = function(key) { return str(get(key)) || ''; };
  // A package: or refines: that is not written as a string leaves the class without an id, not with a wrong one.
  if ( type !== 'LIB' && [ 'package', 'refines' ].some(function(k) { return get(k) && str(get(k)) === undefined; }) ) return '';
  var name = text('name'), pkg = text('package');
  // Without a name only a refinement keeps the id, for its package: it is no class.
  if ( ! name && ! text('refines') ) return type === 'RELATIONSHIP' ? relationshipId(pkg, text('sourceModel'), text('targetModel'), text('forwardName')) : '';
  return type === 'LIB' || ! pkg ? name : pkg + '.' + name;
}

function row(call, lineOf, broken) {
  var type = call.type, lib = type === 'LIB', model = keys(call.model);
  var get  = function(key) { var p = model.get(key); return p && p.value; };
  var text = function(key) { return str(get(key)) || ''; };
  var refines = text('refines');
  var r = { k: type, id: idOf(type, model), ln: lineOf(call.at) };
  if ( refines ) r.refines = refines;
  if ( text('extends') ) r.ext = text('extends');
  [ [ 'impl', 'implements' ], [ 'mix', 'mixins' ], [ 'jimp', 'javaImports' ], [ 'req', 'requires' ] ].forEach(function(kv) {
    var l = ids(get(kv[1]));
    if ( l.length ) r[kv[0]] = l;
  });
  var early = earlyMixins(get('mixins'));
  if ( early.length ) r.early = early;
  var members = function(key) {
    return elements(get(key), key !== 'methods' && ! lib, key === 'constants' || lib).filter(function(e) {
      // A tree of broken text may hold a documentation string where a name goes.
      return ! broken || ! /\s/.test(e.name);
    }).map(function(e) { return [ e.name, lineOf(e.at) ]; });
  };
  MEMBERS.forEach(function(k) {
    if ( k.row === 'm' || ( lib && k.model === 'constants' ) ) return;
    var out = members(k.model);
    if ( k.named ) out.forEach(function(e) { e[0] = constantize(e[0]); });
    if ( out.length ) r[k.row] = out;
  });
  var methods = lib ? members('methods').concat(members('constants')) : members('methods');
  if ( methods.length || lib ) r.m = methods;
  return r;
}

// The id foam.dao.Relationship gives a relationship that states none: the source's
// package, and a name from both models and the forward name.
function relationshipId(pkg, source, target, forward) {
  var short = function(id) { return id.slice(id.lastIndexOf('.') + 1); };
  if ( ! source || ! target ) return '';
  pkg = pkg || source.slice(0, Math.max(0, source.lastIndexOf('.')));
  return ( pkg ? pkg + '.' : '' ) + short(source) + short(target) + forward.charAt(0).toUpperCase() + forward.slice(1) + 'Relationship';
}

// The classes foam.INTERFACE makes beside an interface (foam3 src/foam/lang/Interface.js).
function generated(call, r) {
  if ( r.k !== 'INTERFACE' || r.refines ) return [];
  var model = keys(call.model);
  return [ [ 'proxy', 'Proxy' ], [ 'client', 'Client' ] ].filter(function(p) {
    var v = model.get(p[0]);
    return v && v.value.type === 'Literal' && v.value.value;
  }).map(function(p) {
    var dot = r.id.lastIndexOf('.') + 1;
    return { k: 'CLASS', id: r.id.slice(0, dot) + p[1] + r.id.slice(dot), ln: r.ln, gen: 1, impl: [ r.id ], p: [ [ 'delegate', r.ln ] ] };
  });
}

// The 0-based line of an offset in `text`.
function lines(text) {
  var starts = [ 0 ];
  for ( var i = text.indexOf('\n') ; i !== -1 ; i = text.indexOf('\n', i + 1) ) starts.push(i + 1);
  return function(offset) {
    var lo = 0, hi = starts.length - 1;
    while ( lo < hi ) {
      var mid = ( lo + hi + 1 ) >> 1;
      if ( starts[mid] <= offset ) lo = mid; else hi = mid - 1;
    }
    return lo;
  };
}

// The model rows of a file's tree, in the order of the text. `broken`: the text has a syntax error.
function declarations(root, text, broken) {
  var at = lines(text), lineOf = function(offset) { return at(offset) + 1; };
  return calls(root).flatMap(function(call) {
    var r = row(call, lineOf, broken);
    return [ r ].concat(generated(call, r));
  });
}

module.exports = { declarations: declarations, lines: lines, MEMBERS: MEMBERS, constantize: constantize,
  calls: calls, scriptIds: scriptIds, relationshipId: relationshipId, str: str, keys: keys, items: items, earlyMixins: earlyMixins, elements: elements,
  ids: ids, aliases: aliases, idOf: idOf, generated: generated, signature: signature };
