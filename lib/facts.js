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
// `foam` at top level gets a stand-in that answers every call and property. Each
// file runs in its own vm context with a time limit, so its top-level code reaches
// neither this process nor the next file. The models are copied to JSON inside that
// context, under the same limit: no code of the file runs once its context returns.

var vm = require('vm');

var logLspError = require('../src/logError').logLspError;

var TOKEN = /(?<![\w$.])[a-z][\w$]*(?:\.[a-z][\w$]*)*\.[A-Z][\w$]*/g;
var TIMEOUT_MS = 1000;
var PARAMS = [ 'foam', 'process', 'require', 'module', 'exports', 'setTimeout', 'setInterval', 'setImmediate', 'console' ];
var RUN  = new vm.Script('try { __file(__s.foam, __s.process, undefined, undefined, undefined, __s.noop, __s.noop, __s.noop, __s.console); } catch ( e ) { __s.caught.push(e); }');
var DUMP = new vm.Script('__s.dump()');

function tokens(text) {
  var seen = {}, out = [], m;
  TOKEN.lastIndex = 0;
  while ( (m = TOKEN.exec(text)) ) if ( ! seen[m[0]] ) { seen[m[0]] = true; out.push(m[0]); }
  return out;
}

// The stand-ins a file runs against, and dump(), which copies what the file
// declared into a JSON string. Evaluated from this source text inside the file's
// context, so none of them is a function of this realm (a host function hands out
// the host's `Function`, and with it the real `process`), and every read of the
// file's objects, getters included, runs under the context's time limit.
function standins(platform) {
  var noop   = function() {};
  var found  = [];
  var caught = [];
  // Answers every call and property with itself, so top-level code that reads
  // foam.u2.Foo.create() or foam.__context__ still runs on.
  var stub = new Proxy(function() {}, {
    get: function(t, k) {
      if ( k === Symbol.toPrimitive ) return function() { return ''; };
      if ( k === 'then' ) return undefined;
      return stub;
    },
    apply: function() { return stub; },
    construct: function() { return stub; }
  });
  var capture = function(type) {
    return function(m) {
      if ( ! m || typeof m !== 'object' ) return;
      var hit = /foam-model\.js:(\d+):/.exec(new Error().stack.split('\n').slice(2).join('\n'));
      found.push({ type: type, m: m, line: hit ? Number(hit[1]) : 0 });
    };
  };
  var foam = new Proxy({}, {
    get: function(t, k) {
      if ( k === 'POM' || k === 'SCRIPT' ) return noop;
      if ( typeof k === 'string' && /^[A-Z][A-Z0-9_]*$/.test(k) ) return capture(k);
      return stub;
    }
  });
  function str(x) { return typeof x === 'string' ? x : ''; }
  function list(l, pick) {
    var out = [];
    if ( Array.isArray(l) ) for ( var i = 0 ; i < l.length ; i++ ) { var v = pick(l[i]); if ( typeof v === 'string' ) out.push(v); }
    return out;
  }
  function nameOf(e) { return typeof e === 'string' ? e : e && e.name; }
  // A requires entry as written ('foam.u2.DetailView as DV'), or the class id of one written another way.
  function idOf(e) { var raw = typeof e === 'string' ? e : e && e.path; return typeof raw === 'string' ? raw.trim() : null; }
  // A method as [ name, its source text ] so the CLI can find its line.
  function methods(l) {
    var out = [];
    if ( Array.isArray(l) ) for ( var i = 0 ; i < l.length ; i++ ) {
      var e = l[i], name = typeof e === 'function' ? e.name : e && e.name, fn = typeof e === 'function' ? e : e && e.code;
      if ( typeof name === 'string' ) out.push([ name, typeof fn === 'function' ? Function.prototype.toString.call(fn) : null ]);
    }
    return out;
  }
  function plain(f) {
    var m = f.m, lib = f.type === 'LIB';
    return {
      type: f.type, line: f.line, package: str(m.package), name: str(m.name), refines: str(m.refines), extends: str(m.extends),
      implements: list(m.implements, idOf), javaImports: list(m.javaImports, idOf), requires: list(m.requires, idOf),
      properties: Array.isArray(m.properties) ? list(m.properties, nameOf) : null,
      methods: lib ? Object.keys(m.methods || {}).concat(Object.keys(m.constants || {})).map(function(n) { return [ n, null ]; }) : methods(m.methods),
      actions: list(m.actions, nameOf), listeners: list(m.listeners, nameOf), values: list(m.values, nameOf)
    };
  }
  function dump() {
    var out = { models: [], error: null };
    if ( caught.length ) {
      var e = caught[0];
      try { out.error = { name: String(e && e.name), message: String(e && e.message !== undefined ? e.message : e) }; }
      catch ( x ) { out.error = { name: 'Error', message: 'an error that cannot be read' }; }
    }
    for ( var i = 0 ; i < found.length ; i++ ) { try { out.models.push(plain(found[i])); } catch ( x ) {} }
    return JSON.stringify(out);
  }
  return {
    found: found, caught: caught, dump: dump, noop: noop, foam: foam,
    console: { log: noop, warn: noop, error: noop, info: noop, debug: noop },
    process: { argv: [], env: {}, platform: platform, exit: noop, on: noop, once: noop, cwd: function() { return ''; }, nextTick: noop, stdout: { write: noop }, stderr: { write: noop } }
  };
}
var STANDINS = new vm.Script('(' + standins.toString() + ')(' + JSON.stringify(process.platform) + ')');

function str(x) { return typeof x === 'string' ? x : ''; }
function strings(l) { return Array.isArray(l) ? l.filter(function(n) { return typeof n === 'string'; }) : []; }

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

// A row from a model dump() copied out: plain JSON, no object of the file's, but
// the file can replace JSON.stringify in its context, so no field is trusted to be a string.
function row(d, text, lineStarts) {
  var type = str(d.type), line = typeof d.line === 'number' ? d.line : 0;
  var id = type === 'LIB' || ! str(d.package) ? str(d.name) : str(d.package) + '.' + str(d.name);
  var from = lineStarts[line - 1] || 0;
  var r = { k: type, id: id, ln: line };
  if ( d.refines ) r.refines = str(d.refines);
  if ( d.extends ) r.ext = str(d.extends);
  [ [ 'impl', 'implements' ], [ 'jimp', 'javaImports' ], [ 'req', 'requires' ] ].forEach(function(kv) {
    var l = strings(d[kv[1]]);
    if ( l.length ) r[kv[0]] = l;
  });
  if ( Array.isArray(d.properties) ) {
    var pos = from;
    r.p = strings(d.properties).map(function(name) {
      var at = propertyAt(text, pos, name);
      if ( at !== -1 ) pos = at;
      return [ name, at === -1 ? 0 : lineOf(lineStarts, at) ];
    });
  }
  // A method's line is where its source text sits, searched forward from the
  // previous method (they are listed in file order). LIB members have no line.
  var mpos = from, ml = ( Array.isArray(d.methods) ? d.methods : [] ).filter(function(e) { return Array.isArray(e) && typeof e[0] === 'string'; }).map(function(e) {
    var at = typeof e[1] === 'string' ? text.indexOf(e[1], mpos) : -1;
    if ( at !== -1 ) mpos = at;
    return [ e[0], at === -1 ? 0 : lineOf(lineStarts, at) ];
  });
  if ( ml.length || type === 'LIB' ) r.m = ml;
  var a = strings(d.actions); if ( a.length ) r.a = a;
  var l = strings(d.listeners); if ( l.length ) r.l = l;
  var v = strings(d.values); if ( v.length ) r.v = v;
  return r;
}

// The models a file declares, and why it stopped early if it did: 'syntax', 'timeout'
// or 'threw: <message>' (the models before the stop are kept).
function models(text) {
  // A sandbox with no prototype: the context's global falls back on it, and an
  // object of this realm would lead the file back to the host's Object and Function.
  var ctx = vm.createContext(Object.create(null), { microtaskMode: 'afterEvaluate' });
  ctx.__s = STANDINS.runInContext(ctx);
  var failed = null, error = null;
  try {
    ctx.__file = vm.compileFunction(text, PARAMS, { filename: 'foam-model.js', parsingContext: ctx });
  } catch ( e ) {
    return { rows: [], failed: 'syntax' };   // thrown by the compiler, before any code of the file runs
  }
  // RUN catches the file's own throws inside the context, so what leaves it is the
  // time limit's termination; it is an object of the context, so it is not read here.
  try { RUN.runInContext(ctx, { timeout: TIMEOUT_MS }); }
  catch ( e ) {
    failed = 'timeout';
    error  = 'ran past ' + TIMEOUT_MS + ' ms';
  }
  var d = null;
  try {
    var json = DUMP.runInContext(ctx, { timeout: TIMEOUT_MS });
    if ( typeof json === 'string' ) d = JSON.parse(json);
  } catch ( e ) {}   // a dump that runs past the limit or is not JSON: no models, flagged below
  if ( ! d || ! Array.isArray(d.models) ) return { rows: [], failed: failed || 'threw: its models could not be read', error: error || 'its models could not be read' };
  if ( ! failed && d.error ) {
    // A SyntaxError the code throws (JSON.parse) has always counted as one.
    failed = d.error.name === 'SyntaxError' ? 'syntax' : 'threw: ' + str(d.error.message);
    error  = failed === 'syntax' ? null : str(d.error.message);
  }
  var starts = [ 0 ];
  for ( var i = text.indexOf('\n') ; i !== -1 ; i = text.indexOf('\n', i + 1) ) starts.push(i + 1);
  var rows = [];
  d.models.forEach(function(x) {
    try { if ( x && typeof x === 'object' ) rows.push(row(x, text, starts)); }
    catch ( e ) { failed = failed || 'threw: a model could not be read'; error = error || e.message; }
  });
  return { rows: rows, failed: failed, error: error };
}

function extract(relPath, text) {
  var out = { t: tokens(text) };
  if ( /\.js$/.test(relPath) && ! /(^|\/)pom\.js$/.test(relPath) && text.indexOf('foam.') !== -1 ) {
    var r = models(text);
    out.m = r.rows;
    if ( r.failed ) out.x = r.failed;
    if ( r.error ) logLspError('facts: ' + relPath + ' stopped early, models after the stop are missing', r.error);
  }
  return out;
}

module.exports = { extract: extract };
