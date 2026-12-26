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
function parse(text) {
  try { return { tree: acorn.parse(text, OPTIONS), broken: false }; }
  catch ( e ) {
    if ( e instanceof RangeError ) throw e;
    return { tree: Loose.parse(text, OPTIONS), broken: true };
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

module.exports = { parse: parse, children: children };
