/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Where things are written in the models of lib/read/models.js: offsets, [start, end).
//
// Where things are written: a model's members and strings, css: values, comments and
// documentation, relationship properties, the entries of a pom.js (members(),
// quietSpans(), pom()).

var decl   = require('./declarations');
var tree   = require('./tree');
var models = require('./models');
var jsScan = require('../jsScan');

// A node that writes a string: the quoted kind, or a template literal with any ${ }.
function isString(node) {
  return node.type === 'TemplateLiteral' || ( node.type === 'Literal' && typeof node.value === 'string' );
}

// The inside of the string written as the model's own `key:`, or null.
function stringSpan(model, key) {
  var p = decl.keys(model.node_).get(key);
  return p && isString(p.value) ? { start: p.value.start + 1, end: p.value.end - 1 } : null;
}

// Where the name of one element of a member list is written.
function nameSpan(el) {
  var n = el;
  if ( el.type === 'ObjectExpression' ) n = decl.keys(el).get('name').value;
  else if ( el.type === 'ArrayExpression' ) n = el.elements[0];
  else if ( el.type === 'FunctionExpression' ) n = el.id;
  var quoted = n.type === 'Literal' || n.type === 'TemplateLiteral';
  return { start: n.start + ( quoted ? 1 : 0 ), end: n.end - ( quoted ? 1 : 0 ) };
}

// The elements of a member list that are written with a name, in the order of the text:
// [ { name, node, nameStart, nameEnd } ].
function members(model, key) {
  var p = decl.keys(model.node_).get(key);
  if ( ! p ) return [];
  return decl.elements(p.value, key !== 'methods' && key !== 'listeners').filter(function(e) {
    // Broken text may hold a documentation string where a name goes.
    return ! /\s/.test(e.name);
  }).map(function(e) {
    // `type`: the name is inside a signature string.
    var span = e.type !== undefined ? { start: e.at, end: e.at + e.name.length } : nameSpan(e.node);
    return { name: e.name, node: e.node, nameStart: span.start, nameEnd: span.end };
  });
}

// The foam.SCRIPT calls of `text` that state a name, each with the named functions its
// code writes, those inside another function left out:
// [ { name, start, end, nameStart, nameEnd, functions } ].
function scripts(text) {
  return decl.calls(models.read(text).root, false, true).map(function(call) {
    var keys = decl.keys(call.model), code = keys.get('code'), name = keys.get('name');
    var functions = [], stack = code && code.value.body ? [ code.value.body ] : [];
    while ( stack.length ) {
      var n = stack.pop();
      if ( /Function/.test(n.type) ) {
        // A name still to be typed has no text.
        if ( n.id && n.id.end > n.id.start ) functions.push({ name: n.id.name, start: n.start, end: n.end, nameStart: n.id.start, nameEnd: n.id.end });
        continue;
      }
      stack.push.apply(stack, tree.children(n));
    }
    return {
      name: decl.idOf(call.type, keys), start: call.node.start, end: call.node.end,
      nameStart: name && name.value.start + 1, nameEnd: name && name.value.end - 1,
      functions: functions.sort(function(a, b) { return a.start - b.start; })
    };
  }).filter(function(s) { return s.name; });
}

// Calls `visit` for each node under `root`, in no order.
function each(root, visit) {
  var stack = [ root ];
  while ( stack.length ) {
    var node = stack.pop();
    visit(node);
    var below = tree.children(node);
    for ( var i = 0 ; i < below.length ; i++ ) stack.push(below[i]);
  }
}

// The strings written under `root`: [ { value, start, end } ], the span without its quotes.
function strings(root) {
  var out = [];
  each(root, function(node) {
    var value = node.type === 'Literal' || node.type === 'TemplateLiteral' ? decl.str(node) : undefined;
    if ( value !== undefined ) out.push({ value: value, start: node.start + 1, end: node.end - 1 });
  });
  return out;
}

// The strings written as the value of a `key:` anywhere under `root`, those joined with + too.
function valuesOf(root, key) {
  var out = [];
  var add = function(v) {
    if ( isString(v) ) out.push(v);
    else if ( v.type === 'BinaryExpression' && v.operator === '+' ) { add(v.left); add(v.right); }
  };
  each(root, function(node) {
    if ( node.type === 'Property' && ! node.computed && ( node.key.name || node.key.value ) === key ) add(node.value);
  });
  return out.sort(function(a, b) { return a.start - b.start; });
}

// The inside of every css: string.
function cssSpans(root) {
  return valuesOf(root, 'css').map(function(n) { return { start: n.start + 1, end: n.end - 1 }; });
}

// Where text is no code: the comments and the documentation: strings.
function quietSpans(text) {
  return jsScan.commentSpans(text).map(function(c) { return { startPos: c[0], endPos: c[1] }; })
    .concat(valuesOf(models.read(text).root, 'documentation').map(function(n) { return { startPos: n.start, endPos: n.end }; }));
}

// The `sourceProperty: { }` and `targetProperty: { }` objects of the relationships in
// `text`, [ { side, startPos, endPos } ]: each is a property of another class.
function relationshipProperties(text) {
  var out = [];
  models.read(text).models.forEach(function(m) {
    if ( m.type_ !== 'RELATIONSHIP' ) return;
    var keys = decl.keys(m.node_);
    [ 'source', 'target' ].forEach(function(side) {
      var p = keys.get(side + 'Property');
      if ( p && p.value.type === 'ObjectExpression' ) out.push({ side: side, startPos: p.value.start, endPos: p.value.end });
    });
  });
  return out.sort(function(a, b) { return a.startPos - b.startPos; });
}

// The one of relationshipProperties() that holds `offset`, or null.
function relationshipPropertyAt(text, offset) {
  return relationshipProperties(text).find(function(s) { return offset >= s.startPos && offset < s.endPos; }) || null;
}

// The name: and flags: strings of the files, javaFiles and projects entries of a pom:
// { files: [ { name, flags } ], javaFiles: [ ... ], projects: [ ... ] }, each string
// { value, start, end } without its quotes, or undefined.
function pom(text) {
  var out = { files: [], javaFiles: [], projects: [] };
  // A string still being typed has no closing quote and no name to report.
  var written = function(p) {
    return p && isString(p.value) && text[p.value.end - 1] === text[p.value.start] ? { value: text.slice(p.value.start + 1, p.value.end - 1), start: p.value.start + 1, end: p.value.end - 1 } : undefined;
  };
  each(tree.parse(text).tree, function(node) {
    var c = node.type === 'CallExpression' && node.callee, model = c && node.arguments[0];
    if ( ! c || ! c.object || c.object.name !== 'foam' || c.property.name !== 'POM' || ! model || model.type !== 'ObjectExpression' ) return;
    var keys = decl.keys(model);
    Object.keys(out).forEach(function(list) {
      decl.items(keys.has(list) ? keys.get(list).value : null).forEach(function(el) {
        if ( el.type !== 'ObjectExpression' ) return;
        var entry = decl.keys(el);
        out[list].push({ name: written(entry.get('name')), flags: written(entry.get('flags')) });
      });
    });
  });
  return out;
}

module.exports = { pom: pom, stringSpan: stringSpan, members: members, each: each, strings: strings, cssSpans: cssSpans,
  quietSpans: quietSpans, relationshipProperties: relationshipProperties, relationshipPropertyAt: relationshipPropertyAt, scripts: scripts };
