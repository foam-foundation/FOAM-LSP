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
// A model row: { k: 'CLASS'|'ENUM'|..., id, ln (1-based), ext, impl, mix, jimp, req,
// refines, gen, and per member kind (MEMBERS) a [[name, line]] list }; `m` of a LIB has its
// functions and its constants. `gen` marks a class FOAM makes from an interface (ProxyX,
// ClientX): it has that interface's line. A top-level type of a .java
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
// The members a model declares: the row's key, the model's, the kind the CLI prints,
// whether its constant name (foam.String.constantize) finds it too, and whether FOAM
// renames the member to that name. Methods are read apart, by their source.
var MEMBERS = [
  { row: 'p', model: 'properties', kind: 'property', alias: true },
  { row: 'm', model: 'methods',    kind: 'method' },
  { row: 'a', model: 'actions',    kind: 'action',   alias: true },
  { row: 'l', model: 'listeners',  kind: 'listener' },
  { row: 'v', model: 'values',     kind: 'value',    alias: true },
  { row: 'c', model: 'constants',  kind: 'constant', alias: true },
  { row: 'g', model: 'messages',   kind: 'message',  named: true }
];

// The name FOAM gives a class constant: fooBar is FOO_BAR.
function constantize(name) {
  return name.replace(/-/g, '_').replace(/([a-z])([^0-9a-z_])/g, '$1_$2').replace(/\s/g, '').toUpperCase();
}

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
function standins(platform, keys) {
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
  function sourceOf(fn) { return typeof fn === 'function' ? Function.prototype.toString.call(fn) : null; }
  // A method as [ name, its source text, its list, its place in it ] so the CLI can find its line.
  function methods(l, key) {
    var out = [];
    if ( Array.isArray(l) ) for ( var i = 0 ; i < l.length ; i++ ) {
      var e = l[i], name = e && e.name;
      if ( typeof name === 'string' ) out.push([ name, sourceOf(typeof e === 'function' ? e : e.code), key, i ]);
    }
    return out;
  }
  // The functions or the constants of a LIB: a list, written as a model's methods are, or a map of name to value.
  function libMembers(l, key) {
    return Array.isArray(l) ? methods(l, key) : Object.keys(l || {}).map(function(n, i) { return [ n, sourceOf(l[n]), key, i ]; });
  }
  // The names of one member list, entry for entry (null where an entry has none), so
  // the n-th name is the n-th element in the text. Constants may be a map.
  function names(l) {
    var out = [];
    if ( Array.isArray(l) ) for ( var i = 0 ; i < l.length ; i++ ) {
      var e = l[i], n = Array.isArray(e) ? e[0] : nameOf(e);
      out.push(typeof n === 'string' ? n : null);
    }
    else if ( l && typeof l === 'object' ) out = Object.keys(l);
    return out;
  }
  function plain(f) {
    var m = f.m, lib = f.type === 'LIB';
    var members = {};
    for ( var i = 0 ; i < keys.length ; i++ ) if ( ! ( lib && keys[i] === 'constants' ) ) members[keys[i]] = names(m[keys[i]]);
    var out = {
      type: f.type, line: f.line, package: str(m.package), name: str(m.name), refines: str(m.refines), extends: str(m.extends),
      implements: list(m.implements, idOf), mixins: list(m.mixins, idOf), javaImports: list(m.javaImports, idOf), requires: list(m.requires, idOf),
      members: members,
      methods: lib ? libMembers(m.methods, 'methods').concat(libMembers(m.constants, 'constants')) : methods(m.methods, 'methods'),
      proxy: !! m.proxy, client: !! m.client
    };
    if ( f.type === 'RELATIONSHIP' ) {
      out.sourceModel = str(m.sourceModel); out.targetModel = str(m.targetModel); out.forwardName = str(m.forwardName);
    }
    return out;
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
var STANDINS = new vm.Script('(' + standins.toString() + ')(' + JSON.stringify(process.platform) + ',' +
  JSON.stringify(MEMBERS.filter(function(k) { return k.row !== 'm'; }).map(function(k) { return k.model; })) + ')');

function str(x) { return typeof x === 'string' ? x : ''; }
function strings(l) { return Array.isArray(l) ? l.filter(function(n) { return typeof n === 'string'; }) : []; }

function lineOf(starts, offset) {
  var lo = 0, hi = starts.length - 1;
  while ( lo < hi ) {
    var mid = ( lo + hi + 1 ) >> 1;
    if ( starts[mid] <= offset ) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
}

var REGEX = /\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n\[])+\//y;

// Every bracket of a file, by the offset that opens it: { at: where each element starts,
// end: where it closes }. One pass, over everything but comments and what strings and
// regex literals hold. `skip`: the comment and string spans, in order.
function brackets(text, skip) {
  var found = new Map(), open = [], top = null, next = 0;
  for ( var i = 0 ; i < text.length ; i++ ) {
    if ( next < skip.length && i >= skip[next][0] ) {
      var end = skip[next++][1];
      if ( i >= end ) { i--; continue; }   // a span inside a regex literal
      var c1 = text[i + 1];
      if ( top && top.want && ! ( text[i] === '/' && ( c1 === '/' || c1 === '*' ) ) ) { top.at.push(i); top.want = false; }
      i = end - 1;
      continue;
    }
    var c = text[i];
    if ( c === ' ' || c === '\n' || c === '\t' || c === '\r' ) continue;
    if ( c === ']' || c === '}' || c === ')' ) {
      if ( top ) top.end = i;
      open.pop();
      top = open[open.length - 1];
      continue;
    }
    if ( c === ',' ) { if ( top ) top.want = true; continue; }
    if ( top && top.want ) { top.at.push(i); top.want = false; }
    if ( c === '[' || c === '{' || c === '(' ) {
      found.set(i, top = { at: [], end: text.length, want: true });
      open.push(top);
    }
    // A regex literal in a value may hold a bracket or a quote.
    else if ( c === '/' && /[(,=:[!&|?{]\s*$/.test(text.slice(Math.max(0, i - 20), i)) ) {
      REGEX.lastIndex = i;
      if ( REGEX.test(text) ) i = REGEX.lastIndex - 1;
    }
  }
  return found;
}

// The text with its comments blanked.
function uncommented(text, comments) {
  var out = '', last = 0;
  comments.forEach(function(s) {
    out += text.slice(last, s[0]) + text.slice(s[0], s[1]).replace(/[^\n]/g, ' ');
    last = s[1];
  });
  return out + text.slice(last);
}

// Finds member lines in one file. model(line) reads the model object opened on or after
// that line and answers at(modelKey, index, name, source): the 1-based line, or 0. `source`:
// a method's own text, which finds one that code puts in the list.
function lineFinder(text, starts) {
  var all, code, used = 0;
  var CALL = /\bfoam\s*\.\s*[A-Z][A-Z0-9_]*\s*\(\s*\{/g, KEY = /['"]?([\w$]+)['"]?\s*:\s*/y;
  // The name an element is written with: a string, or the word of a function or a map's key.
  var WRITTEN = /(?:function\s+)?(?:'([^'\\\n]*)'|"([^"\\\n]*)"|([\w$]+))/y;
  var match = function(re, at) { re.lastIndex = at; return re.exec(code); };
  // The next foam.X({ call from `at` on, not one in a string.
  var call = function(at) {
    var m = match(CALL, at);
    while ( m && ! all.has(CALL.lastIndex - 1) ) m = CALL.exec(code);
    return m;
  };
  // The name and the place of each element of a list, and the place by name; `at`:
  // where each element starts, then where the list ends. An
  // object is where its `name:` is (the last one, as JS keeps it), and a [ name, value ] pair
  // where its name is, not where the bracket opens.
  var elements = function(list) {
    var named = new Map(), els = list.at.map(function(at) {
      var inner = all.has(at) ? all.get(at).at : [], place = at, from = at;
      if ( text[at] === '[' && inner.length ) place = from = inner[0];
      if ( text[at] === '{' ) inner.forEach(function(k) { var m = match(KEY, k); if ( m && m[1] === 'name' ) { place = k; from = k + m[0].length; } });
      var w = match(WRITTEN, from), name = w && ( w[1] || w[2] || w[3] );
      if ( name ) named.set(name, place);
      return { name: name, place: place };
    });
    return { at: list.at.concat(list.end), els: els, named: named };
  };
  return function(line) {
    if ( ! all ) {
      var sc = jsScan.scan(text);
      all  = brackets(text, sc.comments.concat(sc.strings).sort(function(a, b) { return a[0] - b[0]; }));
      code = uncommented(text, sc.comments);
    }
    var keys = {}, from = starts[line - 1] || 0, lists = {};
    var m = call(Math.max(from, used));
    if ( ! m || lineOf(starts, m.index) !== line ) m = call(from);
    if ( m && lineOf(starts, m.index) === line ) {
      used = m.index + m[0].length;
      all.get(used - 1).at.forEach(function(at) {
        var k = match(KEY, at);
        if ( k ) keys[k[1]] = at + k[0].length;
      });
    }
    return function(modelKey, index, name, source) {
      var open = keys[modelKey], list = lists[modelKey];
      if ( ! list && ( text[open] === '[' || text[open] === '{' ) ) list = lists[modelKey] = elements(all.get(open));
      // The element must name the member: a list built by code does not match the text.
      var el = list && list.els[index];
      if ( el && el.name === name ) return lineOf(starts, el.place);
      if ( list && list.named.has(name) ) return lineOf(starts, list.named.get(name));
      var made = source ? text.indexOf(source, from) : -1;
      if ( made !== -1 ) return lineOf(starts, made);
      // A call that makes several: ...[ 'x', 'y' ].map(...) is where the first one is.
      var word = '(?<![\\w$])' + name.replace(/[^\w]/g, '\\$&') + '(?![\\w$])';
      if ( el && new RegExp(word).test(code.slice(list.at[index], list.at[index + 1])) ) return lineOf(starts, list.at[index]);
      var named = new RegExp('\\bname:\\s*[\'"]' + name.replace(/\$/g, '\\$&') + '[\'"]|\\bfunction\\s+' + name.replace(/\$/g, '\\$&') + '\\s*\\(', 'g');
      named.lastIndex = from;
      var hit = named.exec(text);
      return hit ? lineOf(starts, hit.index) : 0;
    };
  };
}

// A row from a model dump() copied out: plain JSON, no object of the file's, but
// the file can replace JSON.stringify in its context, so no field is trusted to be a string.
function row(d, find) {
  var type = str(d.type), line = typeof d.line === 'number' ? d.line : 0;
  var id = type === 'LIB' || ! str(d.package) ? str(d.name) : str(d.package) + '.' + str(d.name);
  // Without a name only a refinement keeps the id, for its package: it is no class.
  if ( type !== 'LIB' && ! str(d.name) && ! d.refines ) id = type === 'RELATIONSHIP' ? relationshipId(d) : '';
  var r = { k: type, id: id, ln: line };
  if ( d.refines ) r.refines = str(d.refines);
  if ( d.extends ) r.ext = str(d.extends);
  [ [ 'impl', 'implements' ], [ 'mix', 'mixins' ], [ 'jimp', 'javaImports' ], [ 'req', 'requires' ] ].forEach(function(kv) {
    var l = strings(d[kv[1]]);
    if ( l.length ) r[kv[0]] = l;
  });
  var members = d.members || {}, lineAt = find(line);
  MEMBERS.forEach(function(k) {
    var out = [];
    ( Array.isArray(members[k.model]) ? members[k.model] : [] ).forEach(function(n, i) {
      if ( typeof n === 'string' ) out.push([ k.named ? constantize(n) : n, lineAt(k.model, i, n) ]);
    });
    if ( out.length ) r[k.row] = out;
  });
  var ml = ( Array.isArray(d.methods) ? d.methods : [] ).filter(function(e) { return Array.isArray(e) && typeof e[0] === 'string'; }).map(function(e) {
    return [ e[0], lineAt(str(e[2]), e[3], e[0], str(e[1])) ];
  });
  if ( ml.length || type === 'LIB' ) r.m = ml;
  return r;
}

// The id foam.dao.Relationship gives a relationship that states none: the source's
// package, and a name from both models and the forward name.
function relationshipId(d) {
  var source = str(d.sourceModel), target = str(d.targetModel), forward = str(d.forwardName);
  var short = function(id) { return id.slice(id.lastIndexOf('.') + 1); };
  if ( ! source || ! target ) return '';
  var pkg = str(d.package) || source.slice(0, Math.max(0, source.lastIndexOf('.')));
  return ( pkg ? pkg + '.' : '' ) + short(source) + short(target) + forward.charAt(0).toUpperCase() + forward.slice(1) + 'Relationship';
}

// The classes foam.INTERFACE makes beside an interface (foam3 src/foam/lang/Interface.js).
function generated(d, r) {
  if ( r.k !== 'INTERFACE' || r.refines ) return [];
  return [ [ d.proxy, 'Proxy' ], [ d.client, 'Client' ] ].filter(function(p) { return p[0]; }).map(function(p) {
    var dot = r.id.lastIndexOf('.') + 1;
    return { k: 'CLASS', id: r.id.slice(0, dot) + p[1] + r.id.slice(dot), ln: r.ln, gen: 1, impl: [ r.id ], p: [ [ 'delegate', r.ln ] ] };
  });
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
  var rows = [], whole = read(ALL, TIMEOUT_MS), thrown, find = lineFinder(text, starts);
  var add = function(x) {
    try {
      if ( x && typeof x === 'object' ) { var r = row(x, find); rows.push.apply(rows, [ r ].concat(generated(x, r))); }
      else lost('a model could not be read');
    }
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

module.exports = { extract: extract, chains: chains, MEMBERS: MEMBERS, constantize: constantize };
