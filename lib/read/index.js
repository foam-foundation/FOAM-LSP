/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What one file's bytes say, with no FOAM registry and no other file: the class
// ids it mentions and the models it declares. A pure function of the text, so a
// blob sha is its cache key (lib/factStore.js) and every worktree holding those
// bytes shares the answer.
//
//   extract(relPath, text) -> { t: [dotted class-id-shaped tokens, and, not in .java, the names
//     that may be a foam.LIB of a lower-case name (chains())], m: [model rows], x }
//
// The model rows of a .js file are in ./declarations.js; `x` is 'syntax' for one that does
// not parse, whose rows are what could still be read, and 'depth' for one nested too deep to read. A top-level type of a .java file is a
// row too (lib/javaTypes.js), with k 'JAVA CLASS', 'JAVA INTERFACE', ..., the packages it
// imports whole in `wild`, and no members. Such a file also has n: [class names it writes
// short with no import of them].

var javaTypes    = require('../javaTypes');
var tree         = require('./tree');
var declarations = require('./declarations');

var logLspError = require('../../src/logError').logLspError;

var TOKEN = /(?<![\w$.])[a-z][\w$]*(?:\.[a-z][\w$]*)*\.[A-Z][\w$]*/g;
var CHAIN = /(?<![\w$.])(?!(?:this|self)\.)[a-z][\w$]*(?:\.[a-z][\w$]*)+/g;
var ROOT  = /\bpackage:\s*['"]([a-z][\w$]*)/g;

function tokens(text, isJava) {
  var seen = new Set(), m;
  TOKEN.lastIndex = 0;
  while ( (m = TOKEN.exec(text)) ) seen.add(m[0]);
  // foam.util.clone.call(x) names foam.util.clone and foam.util. The whole name (keys(foam.util))
  // counts only from the root of a package: event.target.value is a local's member, and those
  // would double the tokens.
  var roots = new Set([ 'foam' ].concat(Array.from(text.matchAll(ROOT), function(r) { return r[1]; })));
  if ( ! isJava ) chains(text).forEach(function(c) {
    if ( c.next ) return;
    if ( roots.has(c.s.slice(0, c.s.indexOf('.'))) ) seen.add(c.s);
    for ( var t = c.s ; (t = t.slice(0, t.lastIndexOf('.'))).indexOf('.') !== -1 ; ) seen.add(t);
  });
  return Array.from(seen);
}

// The dotted lower-case names in a text that may start with a foam.LIB such as foam.util:
// [ { s, at, next } ]. `next`: the capitalized name behind it, a class of the package
// (foam.util.concurrent.Foo) or a constant of the LIB (foam.json.Strict), which is a token of its
// own. A package is not one: an import of it whole (foam.util.*), or a string with nothing else
// in it (package: 'foam.util').
function chains(text) {
  var out = [], m;
  CHAIN.lastIndex = 0;
  while ( (m = CHAIN.exec(text)) ) {
    var end = m.index + m[0].length, quote = text[m.index - 1];
    if ( text.startsWith('.*', end) ) continue;
    var next = /^\.([A-Z][\w$]*)/.exec(text.slice(end, end + 100));
    if ( /['"`]/.test(quote) && text[end] === quote ) continue;
    out.push({ s: m[0], at: m.index, next: next && next[1] });
  }
  return out;
}

// A java interface may extend several: the first is the row's `ext`, as a model has one, the others go with `impl`.
// `wild` is the file's: the packages it imports whole.
function javaRow(t, wild) {
  var r = { k: 'JAVA ' + t.kind.toUpperCase(), id: t.id, ln: t.line }, impl = t.extends.slice(1).concat(t.implements);
  if ( t.extends.length ) r.ext = t.extends[0];
  if ( impl.length ) r.impl = impl;
  if ( wild.length ) r.wild = wild;
  return r;
}

function extract(relPath, text) {
  var out = { t: tokens(text, /\.java$/.test(relPath)) };
  if ( /\.js$/.test(relPath) && ! /(^|\/)pom\.js$/.test(relPath) && text.indexOf('foam.') !== -1 ) {
    try {
      var read = tree.parse(text);
      out.m = declarations.declarations(read.tree, text, read.broken);
      if ( read.broken ) out.x = 'syntax';
    } catch ( e ) {
      logLspError('read: no models of ' + relPath, e);
      out.m = [];
      out.x = e instanceof RangeError ? 'depth' : 'syntax';
    }
  }
  if ( /\.java$/.test(relPath) ) {
    var java = javaTypes(text);
    if ( java.types.length ) { out.m = java.types.map(function(t) { return javaRow(t, java.wild); }); out.n = java.names; }
  }
  return out;
}

module.exports = { extract: extract, chains: chains, MEMBERS: declarations.MEMBERS, constantize: declarations.constantize };
