/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// A JS file's text as a syntax tree (ESTree). No code of the file runs. Only this file
// knows the parser: acorn and acorn-loose, copied into ./acorn (see its README.md).

var acorn = require('./acorn/acorn');
var loose = require('./acorn/acorn-loose');

var OPTIONS = { ecmaVersion: 'latest', allowReturnOutsideFunction: true, allowHashBang: true };

// { tree, broken }. A file with a syntax error still has a tree, of what can be read
// around the error; `broken` says so. Throws a RangeError for a file nested deeper than
// the stack of this thread.
function parse(text) {
  try { return { tree: acorn.parse(text, OPTIONS), broken: false }; }
  catch ( e ) {
    if ( e instanceof RangeError ) throw e;
    return { tree: loose.parse(text, OPTIONS), broken: true };
  }
}

// The tree of text that parses as it is, or null.
function strict(text) {
  try { return acorn.parse(text, OPTIONS); }
  catch ( e ) {
    if ( e instanceof RangeError ) throw e;
    return null;
  }
}

// What closes the brackets `head` leaves open, or null when its tokens cannot be read.
function closers(head) {
  var t = acorn.tokTypes, stack = [];
  try {
    var tokens = acorn.tokenizer(head, OPTIONS);
    for ( var tok = tokens.getToken() ; tok.type !== t.eof ; tok = tokens.getToken() ) {
      var type = tok.type;
      if ( type === t.braceL || type === t.dollarBraceL ) stack.push('}');
      else if ( type === t.bracketL ) stack.push(']');
      else if ( type === t.parenL ) stack.push(')');
      else if ( type === t.braceR || type === t.bracketR || type === t.parenR ) stack.pop();
    }
  } catch ( e ) {
    return null;
  }
  return stack.reverse().join('');
}

// The nodes directly under `node`, in the order of its fields.
function children(node) {
  var out = [];
  for ( var key in node ) {
    var v = node[key];
    if ( Array.isArray(v) ) {
      for ( var i = 0 ; i < v.length ; i++ ) if ( v[i] && typeof v[i].type === 'string' ) out.push(v[i]);
    }
    else if ( v && typeof v.type === 'string' ) out.push(v);
  }
  return out;
}

// The nodes that hold `offset`, the root first. Where one node ends and the next begins,
// the one that begins counts.
function at(root, offset) {
  var path = [ root ];
  for ( var node = root ; node ; ) {
    var next = null, below = children(node);
    for ( var i = 0 ; i < below.length ; i++ ) {
      var c = below[i];
      if ( c.start <= offset && offset <= c.end && ( ! next || offset < c.end ) ) next = c;
    }
    if ( next ) path.push(next);
    node = next;
  }
  return path;
}

module.exports = { parse: parse, strict: strict, closers: closers, children: children, at: at };
