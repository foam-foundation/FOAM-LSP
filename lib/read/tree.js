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

// acorn counts the lines from the start of the text for each error it raises, and
// acorn-loose raises and drops one for each thing it skips: seconds on a large broken file.
function raise(pos, message) {
  var e = new SyntaxError(message);
  e.pos = pos;
  e.raisedAt = this.pos;
  throw e;
}

var Tokens = acorn.Parser.extend(function(Parser) {
  var Quiet = class extends Parser {};
  Quiet.prototype.raise = Quiet.prototype.raiseRecoverable = raise;
  return Quiet;
});

class Loose extends loose.LooseParser {}
Loose.BaseParser = Tokens;

// { tree, broken }. A file with a syntax error still has a tree, of what can be read
// around the error; `broken` says so. Throws a RangeError for a file nested deeper than
// the stack of this thread.
// The last text is kept: the checks and the binders read one version of a file.
var last = { text: null, out: null };

function parse(text) {
  if ( text !== last.text ) last = { text: text, out: parseNow(text) };
  return last.out;
}

function parseNow(text) {
  try { return { tree: acorn.parse(text, OPTIONS), broken: false }; }
  catch ( e ) {
    if ( e instanceof RangeError ) throw e;
    // acorn-loose takes time quadratic in the length of a template literal left open: close
    // it. The first error may be another one, so ask what one more quote does: when it opens
    // a template of its own at the end, none was open.
    var end  = require('../jsScan').scan(text + '`').strings.pop();
    var open = /^Unterminated template/.test(e.message) || !! end && end[0] < text.length;
    return { tree: Loose.parse(open ? text + '`' : text, OPTIONS), broken: true };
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

module.exports = { parse: parse, children: children, at: at };
