/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// A JS file's text as a syntax tree (ESTree), and what is at an offset of it. No code
// of the file runs. Only this file knows the parser: acorn and acorn-loose, copied
// into ./acorn with their licences (acorn 8.19.2, acorn-loose 8.5.2, MIT; the one
// change is the path in acorn-loose's require of acorn).

var acorn = require('./acorn/acorn');
var loose = require('./acorn/acorn-loose');

var logLspError = require('../../src/logError').logLspError;

var OPTIONS = { ecmaVersion: 'latest', allowReturnOutsideFunction: true, allowHashBang: true };

// { tree, broken }. A file with a syntax error still has a tree, of what can be read
// around the error; `broken` says so.
function parse(text) {
  try { return { tree: acorn.parse(text, OPTIONS), broken: false }; }
  catch ( e ) {
    try { return { tree: loose.parse(text, OPTIONS), broken: true }; }
    catch ( l ) {
      // Nesting deeper than the stack: nothing of the file is read.
      logLspError('read: no tree', l);
      return { tree: { type: 'Program', start: 0, end: text.length, body: [] }, broken: true };
    }
  }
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

// The nodes that hold `offset`, the tree first and the smallest last.
function at(tree, offset) {
  var path = [ tree ];
  for ( var node = tree ; node ; ) {
    node = children(node).find(function(c) { return c.start <= offset && offset < c.end; });
    if ( node ) path.push(node);
  }
  return path;
}

module.exports = { parse: parse, children: children, at: at };
