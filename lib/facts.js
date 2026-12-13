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
//   extract(relPath, text) -> { t: [dotted class-id-shaped tokens], m: [model rows] }
//
// A model row: { k: 'CLASS'|'ENUM'|..., id, ln (1-based), ext, impl, jimp, req,
// refines, p: [[name, line]], m: [[name, line]], a, l, v }.
// The eval is FileModelCache's eval-intercept (a `foam` that records foam.CLASS(...)
// instead of registering it), minus the real foam: whatever else a file reads from
// `foam` at top level gets a stand-in that answers every call and property.

var vm = require('vm');

var TOKEN = /(?<![\w$.])[a-z][\w$]*(?:\.[a-z][\w$]*)*\.[A-Z][\w$]*/g;
var noop  = function() {};

function tokens(text) {
  var seen = {}, out = [], m;
  TOKEN.lastIndex = 0;
  while ( (m = TOKEN.exec(text)) ) if ( ! seen[m[0]] ) { seen[m[0]] = true; out.push(m[0]); }
  return out;
}

// Answers every call and property with itself, so top-level code that reads
// foam.u2.Foo.create() or foam.__context__ still runs on.
function absorbing() {
  var p = new Proxy(function() {}, {
    get: function(t, k) {
      if ( k === Symbol.toPrimitive ) return function() { return ''; };
      if ( k === 'then' ) return undefined;
      return p;
    },
    apply: function() { return p; },
    construct: function() { return p; }
  });
  return p;
}

function names(list, pick) {
  if ( ! Array.isArray(list) ) return [];
  return list.map(pick || function(e) { return typeof e === 'string' ? e : e && e.name; }).filter(function(n) { return typeof n === 'string'; });
}

// A requires entry as written ('foam.u2.DetailView as DV'), or the class id of one
// written another way.
function requireId(e) {
  var raw = typeof e === 'string' ? e : e && e.path;
  return typeof raw === 'string' ? raw.trim() : null;
}

function str(x) { return typeof x === 'string' ? x : ''; }

// A function-valued member's line: where its source text sits in the file,
// searched forward from the previous member (they are listed in file order).
function memberLines(text, lineStarts, from, list) {
  var pos = from, out = [];
  ( Array.isArray(list) ? list : [] ).forEach(function(e) {
    var name = typeof e === 'function' ? e.name : e && e.name;
    var fn   = typeof e === 'function' ? e : e && e.code;
    if ( typeof name !== 'string' ) return;
    var at = typeof fn === 'function' ? text.indexOf(fn.toString(), pos) : -1;
    if ( at !== -1 ) pos = at;
    out.push([ name, at === -1 ? 0 : lineOf(lineStarts, at) ]);
  });
  return out;
}

// A property is an object literal, so no function source marks its place: find its
// `name: 'x'` key, forward from the previous property.
function propertyAt(text, from, name) {
  var a = text.indexOf("name: '" + name + "'", from), b = text.indexOf('name: "' + name + '"', from);
  return a === -1 ? b : b === -1 ? a : Math.min(a, b);
}

function lineOf(starts, offset) {
  var lo = 0, hi = starts.length - 1;
  while ( lo < hi ) {
    var mid = ( lo + hi + 1 ) >> 1;
    if ( starts[mid] <= offset ) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
}

function row(type, m, line, text, lineStarts) {
  var id = type === 'LIB' || ! m.package ? str(m.name) : m.package + '.' + m.name;
  var from = lineStarts[line - 1] || 0;
  var r = { k: type, id: id, ln: line };
  if ( m.refines ) r.refines = str(m.refines);
  if ( m.extends ) r.ext = str(m.extends);
  [ [ 'impl', 'implements' ], [ 'jimp', 'javaImports' ] ].forEach(function(kv) {
    var l = names(m[kv[1]], requireId);
    if ( l.length ) r[kv[0]] = l;
  });
  var req = names(m.requires, requireId);
  if ( req.length ) r.req = req;
  if ( Array.isArray(m.properties) ) {
    var pos = from;
    r.p = m.properties.map(function(e) {
      var name = typeof e === 'string' ? e : e && e.name;
      if ( typeof name !== 'string' ) return null;
      var at = propertyAt(text, pos, name);
      if ( at !== -1 ) pos = at;
      return [ name, at === -1 ? 0 : lineOf(lineStarts, at) ];
    }).filter(Boolean);
  }
  if ( type === 'LIB' ) {
    r.m = Object.keys(m.methods || {}).concat(Object.keys(m.constants || {})).map(function(n) { return [ n, 0 ]; });
  } else {
    var ml = memberLines(text, lineStarts, from, m.methods);
    if ( ml.length ) r.m = ml;
  }
  var a = names(m.actions); if ( a.length ) r.a = a;
  var l = names(m.listeners); if ( l.length ) r.l = l;
  var v = names(m.values); if ( v.length ) r.v = v;
  return r;
}

function models(text) {
  var found = [];
  var capture = function(type) {
    return function(m) {
      if ( ! m || typeof m !== 'object' ) return;
      var hit = /foam-model\.js:(\d+):/.exec(new Error().stack.split('\n').slice(2).join('\n'));
      found.push({ type: type, m: m, line: hit ? Number(hit[1]) : 0 });
    };
  };
  var stub = absorbing();
  var foam = new Proxy({}, {
    get: function(t, k) {
      if ( k === 'POM' || k === 'SCRIPT' ) return noop;
      if ( typeof k === 'string' && /^[A-Z][A-Z0-9_]*$/.test(k) ) return capture(k);
      return stub;
    }
  });
  var quiet = { log: noop, warn: noop, error: noop, info: noop, debug: noop };
  var failed = null;
  try {
    var fn = vm.compileFunction(text, [ 'foam', 'process', 'require', 'module', 'exports', 'setTimeout', 'setInterval', 'setImmediate', 'console' ], { filename: 'foam-model.js' });
    var proc = { argv: [], env: {}, platform: process.platform, exit: noop, on: noop, once: noop, cwd: function() { return ''; }, nextTick: noop, stdout: { write: noop }, stderr: { write: noop } };
    fn(foam, proc, undefined, undefined, undefined, noop, noop, noop, quiet);
  } catch ( e ) {
    if ( e instanceof SyntaxError ) failed = 'syntax';
  }
  var starts = [ 0 ];
  for ( var i = text.indexOf('\n') ; i !== -1 ; i = text.indexOf('\n', i + 1) ) starts.push(i + 1);
  return { rows: found.map(function(f) { return row(f.type, f.m, f.line, text, starts); }), failed: failed };
}

function extract(relPath, text) {
  var out = { t: tokens(text) };
  if ( /\.js$/.test(relPath) && ! /(^|\/)pom\.js$/.test(relPath) && text.indexOf('foam.') !== -1 ) {
    var r = models(text);
    out.m = r.rows;
    if ( r.failed ) out.x = r.failed;
  }
  return out;
}

module.exports = { extract: extract };
