/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Where things are written in the models of lib/read/models.js: offsets, [start, end).

var decl = require('./declarations');
var tree = require('./tree');

// The inside of the string written as the model's own `key:`, or null.
function stringSpan(model, key) {
  var p = decl.keys(model.node_).get(key);
  return p && p.value.type === 'Literal' && typeof p.value.value === 'string' ?
    { start: p.value.start + 1, end: p.value.end - 1 } : null;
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
    var span = nameSpan(e.node);
    return { name: e.name, node: e.node, nameStart: span.start, nameEnd: span.end };
  });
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

module.exports = { stringSpan: stringSpan, members: members, each: each, strings: strings };
