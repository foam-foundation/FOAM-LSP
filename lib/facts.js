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
//     that may be a foam.LIB of a lower-case name (chains())], m: [model rows] }
//
// A model row: { k: 'CLASS'|'ENUM'|..., id, ln (1-based), ext, impl, jimp, req,
// refines, p: [[name, line]], m: [[name, line]], a, l, v }; `m` of a LIB has its
// functions and its constants. A top-level type of a .java
// file is a row too (lib/javaTypes.js), with k 'JAVA CLASS', 'JAVA INTERFACE', ..., the
// packages it imports whole in `wild`, and no members. Such a file also has n: [class names
// it writes short with no import of them].
// The eval is FileModelCache's eval-intercept (a `foam` that records foam.CLASS(...)
// instead of registering it), minus the real foam: whatever else a file reads from
// `foam` at top level, or from the root of its own package (`com`, which FOAM makes a
// global), gets a stand-in that answers every call and property. Each
// file runs in its own vm context with a time limit, so its top-level code reaches
// neither this process nor the next file. The models are copied to JSON inside that
// context, under a second limit: no code of the file runs on the host. A file can
// still exhaust memory: the limit is on time only.

var vm = require('vm');

var logLspError = require('../src/logError').logLspError;
var javaTypes   = require('./javaTypes');
var jsScan      = require('./jsScan');

var TOKEN = /(?<![\w$.])[a-z][\w$]*(?:\.[a-z][\w$]*)*\.[A-Z][\w$]*/g;
var CHAIN = /(?<![\w$.])(?!(?:this|self)\.)[a-z][\w$]*(?:\.[a-z][\w$]*)+/g;
var ROOT  = /\bpackage:\s*['"]([a-z][\w$]*)/g;
var TIMEOUT_MS = 1000;
var READ_MS    = 100;   // one model's copy takes microseconds; a getter that spins loses its own model only
var PARAMS = [ 'foam', 'process', 'require', 'module', 'exports', 'setTimeout', 'setInterval', 'setImmediate', 'console' ];
var RUN  = new vm.Script('try { __file(__s.foam, __s.process, undefined, undefined, undefined, __s.noop, __s.noop, __s.noop, __s.console); } catch ( e ) { __s.caught.push(e); }');
var ALL   = new vm.Script('__s.all()');
var COUNT = new vm.Script('__s.count()');
var MODEL = new vm.Script('__s.model(__i)');
var ERROR = new vm.Script('__s.error()');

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

// The stand-ins a file runs against, and all(), model(i) and error(), which copy what
// the file declared and what it threw into JSON strings. Evaluated from this source text inside the file's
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
  // A property's name, behind the form it is written in where that is not an object: `[`
  // for [ 'name', value ], `'` for a plain string.
  function propertyName(e) {
    if ( Array.isArray(e) ) return typeof e[0] === 'string' ? '[' + e[0] : null;
    return typeof e === 'string' ? "'" + e : e && e.name;
  }
  // A requires entry as written ('foam.u2.DetailView as DV'), or the class id of one written another way.
  function idOf(e) { var raw = typeof e === 'string' ? e : e && e.path; return typeof raw === 'string' ? raw.trim() : null; }
  function sourceOf(fn) { return typeof fn === 'function' ? Function.prototype.toString.call(fn) : null; }
  // A method as [ name, its source text, whether a `name:` key writes the name ] so the CLI can find its line.
  function methods(l) {
    var out = [];
    if ( Array.isArray(l) ) for ( var i = 0 ; i < l.length ; i++ ) {
      var e = l[i], name = e && e.name;
      if ( typeof name === 'string' ) out.push(typeof e === 'function' ? [ name, sourceOf(e), false ] : [ name, sourceOf(e.code), true ]);
    }
    return out;
  }
  // The functions or the constants of a LIB: a list, written as a model's methods are, or a map of name to value.
  function libMembers(l) {
    return Array.isArray(l) ? methods(l) : Object.keys(l || {}).map(function(n) { return [ n, sourceOf(l[n]), false ]; });
  }
  function plain(f) {
    var m = f.m, lib = f.type === 'LIB';
    return {
      type: f.type, line: f.line, package: str(m.package), name: str(m.name), refines: str(m.refines), extends: str(m.extends),
      implements: list(m.implements, idOf), javaImports: list(m.javaImports, idOf), requires: list(m.requires, idOf),
      properties: Array.isArray(m.properties) ? list(m.properties, propertyName) : null,
      methods: lib ? libMembers(m.methods).concat(libMembers(m.constants)) : methods(m.methods),
      actions: list(m.actions, nameOf), listeners: list(m.listeners, nameOf), values: list(m.values, nameOf)
    };
  }
  function thrown() {
    if ( ! caught.length ) return null;
    var e = caught[0];
    return { name: String(e && e.name), message: String(e && e.message !== undefined ? e.message : e) };
  }
  function error() { return JSON.stringify(thrown()); }
  function all() {
    var models = [];
    for ( var i = 0 ; i < found.length ; i++ ) { try { models.push(plain(found[i])); } catch ( x ) { models.push(null); } }
    return JSON.stringify({ models: models, error: thrown() });
  }
  return {
    caught: caught, noop: noop, foam: foam, stub: stub, error: error, all: all,
    count: function() { return found.length; },
    model: function(i) { return JSON.stringify(plain(found[i])); },
    console: { log: noop, warn: noop, error: noop, info: noop, debug: noop },
    process: { argv: [], env: {}, platform: platform, exit: noop, on: noop, once: noop, cwd: function() { return ''; }, nextTick: noop, stdout: { write: noop }, stderr: { write: noop } }
  };
}
var STANDINS = new vm.Script('(' + standins.toString() + ')(' + JSON.stringify(process.platform) + ')');

function str(x) { return typeof x === 'string' ? x : ''; }
function strings(l) { return Array.isArray(l) ? l.filter(function(n) { return typeof n === 'string'; }) : []; }

// A property is no function, so no source marks its place: find the text of its entry,
// forward from the previous property. `form`: propertyName()'s mark, '' for a `name: 'x'` key.
// Answers where the name is written. For a form, `text` has its comments blanked.
function propertyAt(text, from, name, form) {
  var before = form === '[' ? '\\[\\s*' : form === "'" ? '(?<![:=(]\\s*)' : '\\bname[\'"]?\\s*:\\s*';
  var after  = form ? '(?=\\s*[,\\]])' : '';
  var re = new RegExp(before + '([\'"])' + name.replace(/[^\w]/g, '\\$&') + '\\1' + after, 'g');
  re.lastIndex = from;
  var m = re.exec(text);
  if ( ! m ) return -1;
  return form ? m.index + m[0].indexOf(m[1]) : m.index;
}

// A pair or a string in a commented-out line is no entry.
function uncommented(text) {
  var out = '', last = 0;
  jsScan.commentSpans(text).forEach(function(s) {
    out += text.slice(last, s[0]) + text.slice(s[0], s[1]).replace(/[^\n]/g, ' ');
    last = s[1];
  });
  return out + text.slice(last);
}

// Where a model's own `properties:` list opens. Inner classes written before it have theirs.
function propertiesAt(text, from) {
  var list = /\bproperties\s*:/g, inner = /\bclasses\s*:\s*\[/g;
  list.lastIndex = inner.lastIndex = from;
  var p = list.exec(text), c = inner.exec(text);
  if ( p && c && c.index < p.index ) {
    var part = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|[\[\]]/g, depth = 1, m;
    part.lastIndex = inner.lastIndex;
    while ( depth && (m = part.exec(text)) ) depth += m[0] === '[' ? 1 : m[0] === ']' ? -1 : 0;
    list.lastIndex = part.lastIndex;
    p = list.exec(text);
  }
  return p ? p.index + p[0].length : from;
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
    // From the list on: the same text may stand before it (implements:, requires:).
    var pos = propertiesAt(text, from), code;
    r.p = strings(d.properties).map(function(entry) {
      var form = entry[0] === '[' || entry[0] === "'" ? entry[0] : '', name = entry.slice(form.length);
      var at = propertyAt(form ? code || ( code = uncommented(text) ) : text, pos, name, form);
      // Past a pair: its value may be the text of a later entry ([ 'name', 'window' ], 'window').
      if ( at !== -1 ) pos = form === '[' ? Math.max(at, code.indexOf(']', at)) : at;
      return [ name, at === -1 ? 0 : lineOf(lineStarts, at) ];
    });
  }
  // A method's line is where its source text sits, searched forward from the
  // previous method (they are listed in file order). One with no source in the text (only
  // `javaCode`, or `code: foam.Function.memoize1(...)`) and a LIB's constant are at their `name:` key.
  var mpos = from, ml = ( Array.isArray(d.methods) ? d.methods : [] ).filter(function(e) { return Array.isArray(e) && typeof e[0] === 'string'; }).map(function(e) {
    var at = typeof e[1] === 'string' ? text.indexOf(e[1], mpos) : -1;
    var end = at === -1 ? 0 : at + e[1].length;
    if ( at === -1 && e[2] ) { at = propertyAt(text, type === 'LIB' ? from : mpos, e[0], ''); end = at + 1; }
    if ( end > mpos ) mpos = end;   // past it: the next method may have the same source, or its name in this one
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
  for ( var m of text.matchAll(ROOT) ) ctx[m[1]] = ctx.__s.stub;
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
  // One read of everything first. If it runs out or comes back malformed, each model
  // and the error are read on their own, each in at most READ_MS, all within one
  // more TIMEOUT_MS. A read that fails, runs out or is not JSON gives undefined.
  var deadline = Date.now() + TIMEOUT_MS;
  var read = function(script, ms) {
    var left = Math.min(ms || READ_MS, deadline - Date.now());
    if ( left < 1 ) return undefined;
    try {
      var v = script.runInContext(ctx, { timeout: left });
      return typeof v === 'string' ? JSON.parse(v) : typeof v === 'number' ? v : undefined;
    } catch ( e ) { return undefined; }
  };
  var lost = function(why) { failed = failed || 'threw: ' + why; error = error || why; };
  var starts = [ 0 ];
  for ( var i = text.indexOf('\n') ; i !== -1 ; i = text.indexOf('\n', i + 1) ) starts.push(i + 1);
  var rows = [], whole = read(ALL, TIMEOUT_MS), thrown;
  var add = function(x) {
    try { if ( x && typeof x === 'object' ) rows.push(row(x, text, starts)); else lost('a model could not be read'); }
    catch ( e ) { lost('a model could not be read'); }
  };
  if ( whole && Array.isArray(whole.models) && typeof whole.error === 'object' ) {
    whole.models.forEach(add);
    thrown = whole.error;
  } else {
    deadline = Date.now() + TIMEOUT_MS;
    var n = read(COUNT);
    if ( typeof n !== 'number' ) lost('its models could not be read');
    for ( var k = 0 ; k < n ; k++ ) { ctx.__i = k; add(read(MODEL)); }
    thrown = read(ERROR);
  }
  if ( thrown === undefined ) lost('what it threw could not be read');
  else if ( thrown && ( ! failed || /^threw: (a model|its models)/.test(failed) ) ) {
    // A SyntaxError the code throws (JSON.parse) has always counted as one.
    failed = thrown.name === 'SyntaxError' ? 'syntax' : 'threw: ' + str(thrown.message);
    error  = failed === 'syntax' ? null : str(thrown.message);
  }
  return { rows: rows, failed: failed, error: error };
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
    var r = models(text);
    out.m = r.rows;
    if ( r.failed ) out.x = r.failed;
    if ( r.error ) logLspError('facts: ' + relPath + ' stopped early, models after the stop are missing', r.error);
  }
  if ( /\.java$/.test(relPath) ) {
    var java = javaTypes(text);
    if ( java.types.length ) { out.m = java.types.map(function(t) { return javaRow(t, java.wild); }); out.n = java.names; }
  }
  return out;
}

module.exports = { extract: extract, chains: chains };
