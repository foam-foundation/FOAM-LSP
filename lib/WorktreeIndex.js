/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// A worktree's class graph and class-id token index, joined from its manifest
// (lib/manifest.js) and the shared facts (lib/factStore.js). Answers definition,
// references, workspace symbols, type hierarchy and "what does this file define and
// who uses it" without booting FOAM. What it cannot answer (hover, members of a
// type, diagnostics, a property's usages) stays with the LSP.
//
// Which declaration wins and what refs counts: docs/worktree-cli.md.

var fs   = require('fs');
var path = require('path');

var resolveFoam = require('./resolveFoam');
var manifest    = require('./manifest');
var factStore   = require('./factStore');
var reader      = require('./read');
var memberOrder = require('./memberOrder');
var jsScan      = require('./jsScan');
var javaScan    = require('./javaScan');

function isJavaString(text, sp) { return /(?:java\w*|\bruleF)\s*:\s*$/.test(text.slice(Math.max(0, sp[0] - 40), sp[0])); }

// The words of the code in a .java file, or in the java strings of a model, less the names
// that Java declares itself: a local variable may have the name of a constant. Each is
// [ from, to, { inCase, method, ofEnum } ]: in a `case`, `X()` or `::X`, and in a case the
// name of a value of an enum declared in this text.
function javaSpans(text, sc, isFile) {
  var parts = isFile ? [ [ -1, text.length + 1 ] ] : sc.strings.filter(function(sp) { return isJavaString(text, sp); });
  return parts.flatMap(function(sp) {
    var u = javaScan.scan(text.slice(sp[0] + 1, sp[1] - 1), false, ! isFile);
    var inCase = false, out = [];
    u.toks.forEach(function(t, i) {
      if ( t.v === 'case' ) inCase = true;
      else if ( t.v === ':' || t.v === '->' || t.v === 'when' ) inCase = false;
      if ( ! t.word || u.decls.some(function(d) {
        if ( d.name !== t.v || d.kind === 'method' ) return false;
        // The scan has a field in scope in the whole file: another class there does not see it.
        return ( d.kind === 'field' || d.kind === 'const' ) && d.cls ? d.cls.open <= i && i <= d.cls.close : d.from <= i && i <= d.to;
      }) ) return;
      var next = u.toks[i + 1], before = u.toks[i - 1];
      out.push([ sp[0] + 1 + t.s, sp[0] + 1 + t.e, {
        inCase: inCase,
        method: !! ( next && next.v === '(' || before && before.v === '::' ),
        ofEnum: inCase && u.decls.some(function(d) { return d.kind === 'const' && d.name === t.v; })
      } ]);
    });
    return out;
  });
}

// Where a file's text is not its top-level models' own code: inner classes
// (`classes: [ ... ]`) and strings other than java code (documentation, css).
function notModelCode(text, sc) {
  var skip = sc.comments.concat(sc.strings).sort(function(a, b) { return a[0] - b[0]; });
  var out  = sc.strings.filter(function(sp) { return ! isJavaString(text, sp); });
  var re = /\bclasses\s*:\s*\[/g, m;
  while ( (m = re.exec(text)) ) {
    if ( skip.some(function(sp) { return sp[0] <= m.index && m.index < sp[1]; }) ) continue;
    var open = m.index + m[0].length - 1, depth = 0, i = open, j = 0;
    while ( j < skip.length && skip[j][1] <= open ) j++;
    for ( ; i < text.length ; i++ ) {
      if ( j < skip.length && i === skip[j][0] ) { i = skip[j][1] - 1; j++; continue; }
      if ( text[i] === '[' ) depth++;
      else if ( text[i] === ']' && --depth === 0 ) break;
    }
    out.push([ open, i + 1 ]);
    re.lastIndex = i + 1;
  }
  return out;
}

// The static imports of a .java file, as a model's javaImports write them.
function staticImports(text) {
  var toks = javaScan.scan(text).toks, out = [];
  toks.forEach(function(t, i) {
    if ( t.v !== 'import' || ! toks[i + 1] || toks[i + 1].v !== 'static' ) return;
    var name = '';
    for ( var j = i + 2 ; j < toks.length && toks[j].v !== ';' ; j++ ) name += toks[j].v;
    out.push('static ' + name);
  });
  return out;
}

// The classes that static imports may take `name` from: the one that names it, or each one imported whole.
function importedFrom(imports, name) {
  var from = { one: [], all: [] };
  imports.forEach(function(i) {
    var m = /^static\s+([\w.$]+)\.([\w$]+|\*)$/.exec(i.trim());
    if ( m && ( m[2] === '*' || m[2] === name ) ) from[m[2] === '*' ? 'all' : 'one'].push(m[1]);
  });
  return from.one.length ? from.one : from.all;
}

function byPlace(a, b) { return a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line || a.col - b.col; }

// Rows as [ 'path:line' ].
function places(rows) {
  return rows.map(function(r) { return { path: r.path, line: r.ln }; }).sort(byPlace).map(function(o) { return o.path + ':' + o.line; });
}

function isJava(row) { return row.k.indexOf('JAVA ') === 0; }
// Of the rows with one id, the highest declares it: a model, then a class FOAM makes from an
// interface, then a LIB (it adds functions to a name, so foam.lang.FObject has several beside
// its CLASS), then hand-written java.
function rank(row) { return isJava(row) ? 0 : row.k === 'LIB' ? 1 : row.gen ? 2 : 3; }
function push(map, key, value) {
  var l = map.get(key);
  if ( ! l ) map.set(key, [ value ]); else if ( l.indexOf(value) === -1 ) l.push(value);
}
// A name whose last part starts in lower case: a package, a member, or a LIB such as foam.util.
function isLower(id) { return /^[a-z]/.test(id.slice(id.lastIndexOf('.') + 1)); }
function packageOf(id) { return id.slice(0, Math.max(0, id.lastIndexOf('.'))); }

// JDK classes that share their name with a js-only model (foam.lang.String, foam.lang.Map).
var JDK = {
  'java.lang': [ 'Appendable', 'Boolean', 'Byte', 'Class', 'Double', 'Enum', 'Float', 'Integer', 'Long', 'Object', 'Short', 'String' ],
  'java.util': [ 'ArrayList', 'Date', 'List', 'Map', 'Set' ]
};

class WorktreeIndex {
    static async open(project) {
    var roots = resolveFoam(project);
    var t0    = Date.now();
    var got   = await Promise.all([ manifest.manifest(roots, true), manifest.owner(roots.project) ]);
    var files = got[0], store = factStore.storeFile(path.join(got[1].common, got[1].rel));
    var t1    = Date.now();
    var res   = await factStore.factsFor(files, store);
    var idx   = new WorktreeIndex(roots, files, res);
    idx.store = store;
    idx.owner = got[1];
    idx.timing = { manifestMs: t1 - t0, factsMs: Date.now() - t1 };
    return idx;
  }

  // The store keys of every file of every live worktree of the project's repository
  // (one that is gone or has no foam3 checked out holds none).
  // `owner`: manifest.owner()'s answer; each worktree's copy of the project is read.
  static async liveKeys(owner) {
    var keys = new Set();
    var dirs = ( await manifest.worktrees(owner.dir) ).map(function(d) { return path.join(d, owner.rel); });
    await Promise.all(dirs.map(async function(dir) {
      try {
        ( await manifest.manifest(resolveFoam(dir), true) ).forEach(function(f) { keys.add(factStore.keyOf(f.path, f.sha)); });
      } catch ( e ) { require('../src/logError').logLspError('prune: skipped a worktree without a usable checkout ' + dir, e); }
    }));
    return keys;
  }

  constructor(roots, files, res) {
    this.roots  = roots;
    this.files  = files;
    this.facts  = res.byPath;
    this.hits   = res.hits;
    this.misses = res.misses;
    this.workers = res.workers;
    this.absOf  = new Map(files.map(function(f) { return [ f.path, f.abs ]; }));
    // Whether git says nothing of the project's files, and of its foam3's.
    this.walked      = files.some(function(f) { return f.walked && f.path.startsWith('src/'); });
    this.foam3Walked = files.some(function(f) { return f.walked && ! f.path.startsWith('src/'); });
    this.dirty  = files.filter(function(f) { return f.dirty; }).map(function(f) { return f.path; });   // differ from HEAD
    this.gone   = new Set(files.filter(function(f) { return f.deleted; }).map(function(f) { return f.path; }));
    this.defs   = new Map();   // class id -> model row + path
    this.libs   = new Map();   // class id -> each LIB row of that name, + path: several files may add functions to one
    this.subs   = new Map();   // class id -> ids that extend or implement it
    this.mixedInto = new Map();   // class id -> ids that list it in mixins:
    this.inJava = new Set();   // ids a .java file declares, a model's too
    this.refinements = [];     // rows with `refines`, + path
    this.broken = [];          // files with a syntax error, whose models may not all be read
    var self = this, behind = [];   // hand-written java of a class that also has a model
    this.facts.forEach(function(fx, p) {
      if ( self.gone.has(p) ) return;
      if ( fx.x ) self.broken.push(p);
      ( fx.m || [] ).forEach(function(r) {
        r = Object.assign({ path: p }, r);
        if ( r.refines ) { self.refinements.push(r); return; }
        if ( ! r.id ) return;
        if ( isJava(r) ) self.inJava.add(r.id);
        if ( r.k === 'LIB' ) self.libs.set(r.id, ( self.libs.get(r.id) || [] ).concat([ r ]));
        var was = self.defs.get(r.id), wins = ! was || rank(r) > rank(was);
        if ( wins ) self.defs.set(r.id, r);
        var loser = wins ? was : r;
        if ( loser && isJava(loser) ) behind.push(loser);   // it still says what the java class extends
      });
    });
    var link = function(map, names, row, id) {
      ( names || [] ).forEach(function(s) {
        var sup = s && self.resolve(s, row);
        if ( sup ) push(map, sup, id);
      });
    };
    Array.from(this.defs.values()).concat(behind).forEach(function(r) {
      link(self.subs, [ r.ext ].concat(r.impl || []), r, r.id);
      link(self.mixedInto, r.mix, r, r.id);
    });
    // What a refinement implements or mixes in, the refined class does.
    this.refinements.forEach(function(r) {
      var id = self.resolve(r.refines, r);
      if ( ! id ) return;
      link(self.subs, r.impl, r, id);
      link(self.mixedInto, r.mix, r, id);
    });
  }

  // The class a name means as written in the file of `row`: a full id, else, in java, a class
  // of the row's own package or of one it imports whole. FOAM registers a foam.lang class under
  // its short name too (foam/lang/Context.js), so that is what a short name in a model means,
  // also beside a class of that name in its own package.
  resolve(name, row) {
    if ( this.defs.has(name) ) return name;
    var self = this, own = packageOf(row.id);
    return ( isJava(row) ? [ own ].concat(row.wild || []) : [ 'foam.lang', own ])
      .map(function(pkg) { return pkg + '.' + name; })
      .find(function(id) { return self.defs.has(id); }) || null;
  }

  // The class a row is about: the one it refines, else its own.
  classOf(row) { return row.refines ? this.resolve(row.refines, row) || row.refines : row.id; }

  // Class ids matching a full id or a short name.
  find(name) {
    if ( this.defs.has(name) ) return [ name ];
    var out = [];
    this.defs.forEach(function(r, id) { if ( id.slice(id.lastIndexOf('.') + 1) === name ) out.push(id); });
    return out;
  }

  // The refinements of a class.
  refinementsOf(id) {
    if ( ! this.refinedBy ) {
      var map = this.refinedBy = new Map(), self = this;
      this.refinements.forEach(function(r) { var c = self.classOf(r), l = map.get(c); if ( l ) l.push(r); else map.set(c, [ r ]); });
    }
    return this.refinedBy.get(id) || [];
  }

  // The other foam.LIB rows of the name `id`.
  otherLibs(id) {
    var def = this.defs.get(id);
    return ( this.libs.get(id) || [] ).filter(function(r) { return r !== def; });
  }

  // The rows that give `id` its members: the one that declares it, then each other LIB of that name, then its refinements.
  rowsOf(id) {
    return [ this.defs.get(id) ].concat(this.otherLibs(id), this.refinementsOf(id));
  }

  // The members of one row, each with its place: the model's line where its own is not known.
  placed(r) {
    return this.membersOf(r).map(function(m) { return { name: m.name, kind: m.kind, path: r.path, line: m.line || r.ln }; });
  }

  // Each member called `name` in these rows of a class; when there is none, the
  // property, action, value or constant whose constant name it is (User.ID).
  declared(rows, name) {
    var own = rows.map(this.placed, this);
    var pick = function(test) { return own.flatMap(function(ms) { return ms.filter(test); }); };
    var hits = pick(function(m) { return m.name === name; });
    return hits.length ? hits : pick(function(m) {
      return reader.MEMBERS.some(function(k) { return k.alias && k.kind === m.kind; }) && reader.constantize(m.name) === name;
    });
  }

  // The names a class lists under `key`, from its declaration and refinements, as ids.
  listed(id, key) { return this.listedIn(this.rowsOf(id), key); }

  listedIn(rows, key) {
    var self = this, out = [];
    rows.forEach(function(r) {
      ( r[key] || [] ).forEach(function(s) {
        var to = self.resolve(s, r) || s;
        if ( out.indexOf(to) === -1 ) out.push(to);
      });
    });
    return out;
  }

  // Where `id` takes its members from, nearest first (./memberOrder.js).
  sources(id) {
    var self = this;
    return memberOrder.sources(id, function(c) {
      return self.defs.has(c) ? {
        rows: self.rowsOf(c),
        isInterface: self.defs.get(c).k === 'INTERFACE',
        listed: function(rows, key) { return self.listedIn(rows, key); },
        superId: function() { return self.superOf(c); }
      } : null;
    });
  }

  // The class that gives `id` the member `name`, and each place that declares it there.
  lookup(id, name) {
    var self = this;
    return memberOrder.first(id, this.sources(id), function(s) {
      if ( ! self.declared(s.rows, name).length ) return null;
      var hits = self.declared(self.rowsOf(s.id), name);
      return { id: s.id, hits: hits, isMethod: hits[0].kind === 'method' };
    });
  }

  // Where a class is refined: [ 'path:line' ].
  refinedIn(id) {
    return places(this.refinementsOf(id));
  }

  // The refinements that have a name of their own, by that name (short or full).
  refinementsNamed(name) {
    return this.refinements.filter(function(r) { return r.id === name || r.id.endsWith('.' + name); }).map(function(r) {
      return { symbol: r.id, kind: r.k.toLowerCase() + ' (refinement)', path: r.path, line: r.ln, refines: r.refines };
    });
  }

  // "Class" (with the places that refine it, and each other foam.LIB of its name) or "Class.member" (a member of the
  // class, or of the nearest class it takes it from: each place that declares it there, a foam.LIB or a refinement too,
  // the class's own first).
  definition(symbol) {
    var self = this, out = [];
    var ids = this.find(symbol);
    if ( ids.length ) return ids.map(function(id) {
      var refined = self.refinedIn(id), also = places(self.otherLibs(id)), r = self.defs.get(id);
      return Object.assign({ symbol: id, kind: r.k.toLowerCase(), path: r.path, line: r.ln },
        also.length ? { alsoIn: also } : null, refined.length ? { refinedIn: refined } : null);
    });
    var dot = symbol.lastIndexOf('.');
    if ( dot === -1 ) return out;
    var member = symbol.slice(dot + 1);
    this.find(symbol.slice(0, dot)).forEach(function(id) {
      var hit = self.lookup(id, member);
      if ( hit ) hit.hits.forEach(function(m) { out.push({ symbol: hit.id + '.' + m.name, kind: m.kind, path: m.path, line: m.line }); });
    });
    return out;
  }

  // Files mentioning each class-id-shaped token: built on first use.
  tokenIndex() {
    if ( ! this.tokens ) {
      var map = this.tokens = new Map();
      var gone = this.gone;
      this.facts.forEach(function(fx, p) {
        if ( gone.has(p) ) return;
        fx.t.forEach(function(t) { var l = map.get(t); if ( l ) l.push(p); else map.set(t, [ p ]); });
      });
    }
    return this.tokens;
  }

  // Short class name -> { path, row } of each .java file that writes it with no import of
  // it (`row`: the file's first type): built on first use.
  javaNames() {
    if ( ! this.shorts ) {
      var map = this.shorts = new Map(), gone = this.gone;
      this.facts.forEach(function(fx, p) {
        if ( gone.has(p) ) return;
        ( fx.n || [] ).forEach(function(n) { if ( ! map.has(n) ) map.set(n, []); map.get(n).push({ path: p, row: fx.m[0] }); });
      });
    }
    return this.shorts;
  }

  // The models that write class `id` by its short name (extends: 'Property', refines: 'Property').
  modelsNaming(id) {
    var self = this;
    return ( this.subs.get(id) || [] ).map(function(sub) { return self.defs.get(sub); }).concat(this.refinements).filter(function(r) {
      return ! isJava(r) && [ r.ext, r.refines ].concat(r.impl || []).some(function(s) { return s && s.indexOf('.') === -1 && self.resolve(s, r) === id; });
    });
  }

  // A declared name such as foam.util: it is also the start of its package's class ids.
  isLib(id) { return isLower(id) && id.indexOf('.') !== -1 && this.defs.has(id); }

  // `name` behind the LIB `id` (foam.json.Strict): a constant of it, and not a class of its package.
  isConstant(id, name) {
    var self = this;
    return ! this.defs.has(id + '.' + name) && ( ! /[a-z]/.test(name) || this.rowsOf(id).some(function(r) {
      return self.membersOf(r).some(function(m) { return m.name === name; });
    }) );
  }

  // The files that name class `id`: by its full id, or by its short name alone, in a model
  // (modelsNaming) and in java of the same package or java that imports the package whole. A
  // model with no .java file may be js only, and no fact here says so: its name does not count
  // where the JDK or a class that has a .java file explains it. No answer for another
  // lower-case name (a package, a function), or for one with no dot: it is no token.
  filesNaming(id) {
    if ( isLower(id) && ! this.isLib(id) ) return [];
    var self = this, short = id.slice(id.lastIndexOf('.') + 1), pkg = packageOf(id);
    var beside = ( this.javaNames().get(short) || [] ).filter(function(f) {
      var pkgs = [ packageOf(f.row.id), 'java.lang' ].concat(f.row.wild || []);
      if ( pkgs.indexOf(pkg) === -1 ) return false;
      return self.inJava.has(id) || ! pkgs.some(function(k) { return self.inJava.has(k + '.' + short) || ( JDK[k] || [] ).indexOf(short) !== -1; });
    });
    var written = ( this.tokenIndex().get(id) || [] ).slice();
    if ( isLower(id) ) this.tokenIndex().forEach(function(paths, t) {
      if ( t.startsWith(id + '.') && /^[A-Z][\w$]*$/.test(t.slice(id.length + 1)) && self.isConstant(id, t.slice(id.length + 1)) ) written = written.concat(paths);
    });
    return Array.from(new Set(written.concat(beside.concat(this.modelsNaming(id)).map(function(f) { return f.path; }))));
  }

  // Where `id` is written outside comments, in files that mention it; where a model
  // that requires it uses it by its short name (`this.DetailView`, `self.DetailView`,
  // or the alias of `requires: [ 'foam.u2.DetailView as DV' ]`) or a .java file writes
  // its short name; and where its CSS class (`foam-u2-DetailView`) is written:
  // { path, line, col } (1-based).
  positions(id) {
    var self = this, out = [];
    var short = id.slice(id.lastIndexOf('.') + 1);
    var css   = id.replace(/\./g, '-');
    this.filesNaming(id).forEach(function(p) {
      var text = fs.readFileSync(self.abs(p), 'utf8');
      var sc   = jsScan.scan(text), notCode = sc.comments.concat(sc.strings).sort(function(a, b) { return a[0] - b[0]; });
      var needles = [ { s: id, before: /[\w$.]/ }, { s: css, before: /[\w$-]/ } ];
      if ( isLower(id) ) needles = [ { s: id, before: /[\w$.]/, only: new Set(reader.chains(text).filter(function(c) {
        return ! c.next || ( c.s === id && self.isConstant(id, c.next) );
      }).map(function(c) { return c.at; })) } ];
      // A .java file writes its short name, unless it imports another class of that name. A string
      // may hold the word for another reason (a log message), so it does not count.
      var other = /\.java$/.test(p) && new RegExp('^\\s*import\\s+([\\w.$]+\\.' + short.replace(/\$/g, '\\$&') + ')\\s*;', 'm').exec(text);
      if ( /\.java$/.test(p) && ( ! other || other[1] === id ) ) needles.push({ s: short, before: /[\w$.]/, skip: notCode });
      // So does a model whose javaImports name the class.
      ( self.facts.get(p).m || [] ).forEach(function(r) {
        ( r.req || [] ).forEach(function(e) {
          var m = /^(\S+)(?:\s+as\s+(\S+))?$/.exec(e);
          if ( m && m[1] === id ) [ 'this.', 'self.' ].forEach(function(o) { needles.push({ s: o + ( m[2] || short ), before: /[\w$.]/ }); });
        });
        if ( ( r.jimp || [] ).indexOf(id) !== -1 ) needles.push({ s: short, before: /[\w$.]/ });
      });
      needles.filter(function(n, i) { return needles.findIndex(function(o) { return o.s === n.s; }) === i; }).forEach(function(n) {
        var si = 0, skip = n.skip || sc.comments;
        for ( var at = text.indexOf(n.s) ; at !== -1 ; at = text.indexOf(n.s, at + 1) ) {
          var before = text[at - 1], after = text[at + n.s.length];
          if ( n.only && ! n.only.has(at) ) continue;
          if ( ( before && n.before.test(before) ) || ( after && /[\w$]/.test(after) ) ) continue;
          while ( si < skip.length && skip[si][1] <= at ) si++;
          if ( si < skip.length && skip[si][0] <= at ) continue;
          var ls = text.lastIndexOf('\n', at - 1) + 1;
          out.push({ path: p, line: text.slice(0, at).split('\n').length, col: at - ls + 1 });
        }
      });
    });
    return out;
  }

  // Every place a class id is written in code, a string or a requires/extends
  // entry, outside comments. With opts.subtypes, also the files that mention a
  // subtype or implementor of it (the LSP lists these too), marked `via`.
  references(symbol, opts) {
    var self = this;
    var id   = this.find(symbol)[0] || symbol;
    var def  = this.defs.get(id);
    var out  = this.positions(id);
    // A short name in a model (extends: 'Property', refines: 'Property'): the model's line.
    this.modelsNaming(id).forEach(function(r) {
      if ( ! out.some(function(o) { return o.path === r.path && o.line === r.ln; }) ) out.push({ path: r.path, line: r.ln, col: 1 });
    });
    if ( opts && opts.subtypes ) {
      var seen = {}, queue = ( this.subs.get(id) || [] ).slice();
      seen[id] = true;
      while ( queue.length ) {
        var sub = queue.shift();
        if ( seen[sub] ) continue;
        seen[sub] = true;
        self.positions(sub).forEach(function(o) { o.via = sub; out.push(o); });
        queue = queue.concat(self.subs.get(sub) || []);
      }
    }
    return { symbol: id, declared: def ? { path: def.path, line: def.ln } : null, references: out.sort(byPlace) };
  }

  // The member `Class.member` found by name, with no types. `references` holds the
  // sure kinds: inside the models of the class and its subtypes (not their inner classes
  // or strings other than java code) `this.m` / `self.m` and `this.M` / `self.M` (the
  // property or action constant), and in their files and every file
  // that mentions one of them `Class.M` / `SHORT.M`, and `a.B.m` in full (`named`, such as a
  // foam.LIB function), and in java `M` alone where a static import brings it in. `candidates` holds name matches in
  // those files that may be another class's member: `.m` on any other receiver
  // (`call`), Java's `getM(` / `setM(` / `isM(` in .java files and java code
  // (`accessor`), an enum value in a java `case` (`case`), `m$:` (`slot`), a journal key `m:` outside a string value (`key`),
  // and the sure kinds found elsewhere. Each entry has `how`. A refinement of the class
  // or a subtype counts as its model. A file that never names the class or a subtype is
  // not searched, so recall depends on how the member is used (bench/cli.js members).
  memberReferences(symbol) {
    var self = this, dot = symbol.lastIndexOf('.');
    var ids = this.find(symbol.slice(0, dot));
    var d = this.definition(symbol)[0];
    if ( ! ids.length || ! d ) return null;
    var owner = d.symbol.slice(0, d.symbol.lastIndexOf('.')), member = d.symbol.slice(d.symbol.lastIndexOf('.') + 1);
    // The owner and everything that takes members from it, whose files may write the
    // member; the class asked about too, which gets FObject's without saying so.
    // A class that writes a constant again has its own, and so have the classes under it.
    var hides = function(c) {
      return d.kind === 'constant' && c !== owner && self.rowsOf(c).some(function(r) {
        return self.placed(r).some(function(m) { return m.kind === 'constant' && m.name === member; });
      });
    };
    var below = {}, queue = [ owner, ids[0] ];
    while ( queue.length ) {
      var c = queue.shift();
      if ( below[c] || hides(c) ) continue;
      below[c] = true;
      queue = queue.concat(this.subs.get(c) || [], this.mixedInto.get(c) || []);
    }
    var own = {}, near = {}, aliases = Object.create(null);
    Object.keys(below).forEach(function(c) {
      self.rowsOf(c).forEach(function(r) { own[r.path] = near[r.path] = true; });
      [ c, d.symbol ].forEach(function(t) { ( self.tokenIndex().get(t) || [] ).forEach(function(p) { near[p] = true; }); });
    });
    // The token index has no name without a dot (the LIB foam): the files that write one of
    // its functions in full are found by their text.
    if ( isLower(owner) && owner.indexOf('.') === -1 ) this.files.forEach(function(f) {
      if ( ! f.deleted && /\.js$/.test(f.path) && fs.readFileSync(f.abs).includes(d.symbol) ) near[f.path] = true;
    });
    // JavaScript has a constant `limit` as LIMIT, and Java as it is written.
    var JS_CONST = reader.constantize(member), JAVA_CONST = d.kind === 'constant' ? member : JS_CONST;
    var CONST = JS_CONST === JAVA_CONST ? JS_CONST : '(?:' + JS_CONST + '|' + JAVA_CONST + ')';
    // Java writes a class of its own package, or of one it imports whole, by its short name.
    var peers = {};
    Object.keys(below).forEach(function(c) {
      ( peers[packageOf(c)] || ( peers[packageOf(c)] = [] ) ).push(c.slice(c.lastIndexOf('.') + 1));
    });
    this.files.forEach(function(f) {
      var p = f.path;
      if ( f.deleted || near[p] || ! /\.(js|java)$/.test(p) ) return;
      var names = ( ( self.facts.get(p) || {} ).m || [] ).flatMap(function(r) {
        var jimp  = r.jimp || [];
        var whole = jimp.filter(function(i) { return /^[\w.$]+\.\*$/.test(i); }).map(function(i) { return i.slice(0, -2); });
        var pkg = packageOf(self.classOf(r));
        // A class of the file's own package comes before one that is imported whole.
        return ( peers[pkg] || [] ).concat(( r.wild || [] ).concat(whole).flatMap(function(k) { return peers[k] || []; })
          .filter(function(n) { return ! self.defs.has(pkg + '.' + n); }))
          .filter(function(n) { return ! jimp.some(function(i) { return i.endsWith('.' + n) && ! below[i]; }); });
      });
      if ( ! names.length ) return;
      var text = fs.readFileSync(f.abs, 'utf8');
      // An import of the hierarchy's class has its full id, which `near` has: this one is another class's.
      if ( /\.java$/.test(p) ) names = names.filter(function(n) { return ! new RegExp('^\\s*import\\s+[\\w.$]+\\.' + n.replace(/\$/g, '\\$&') + '\\s*;', 'm').test(text); });
      if ( [ JS_CONST, JAVA_CONST ].some(function(k) {
        return text.includes('.' + k) && names.some(function(n) { return text.includes(n + '.' + k); });
      }) ) near[p] = true;
    });
    // The classes whose java writes the constant alone, as a static import brings it in.
    var bare = {}, bareFiles = {}, isBare = [ 'constant', 'value' ].indexOf(d.kind) !== -1 || d.kind === 'property' && ! this.find(JAVA_CONST).length;
    if ( isBare ) Object.keys(near).forEach(function(p) {
      if ( ! /\.(js|java)$/.test(p) ) return;
      var file = /\.java$/.test(p) ? staticImports(fs.readFileSync(self.abs(p), 'utf8')) : null;
      ( ( self.facts.get(p) || {} ).m || [] ).forEach(function(r) {
        var c = self.classOf(r), from = importedFrom(file || self.rowsOf(c).flatMap(function(row) { return row && row.jimp || []; }), JAVA_CONST);
        // A member of the class, one it inherits too, comes before what is imported.
        if ( ! from.some(function(i) { return below[i]; }) || below[c] || self.lookup(c, JAVA_CONST) ) return;
        bare[c] = bareFiles[p] = true;
        self.rowsOf(c).forEach(function(row) { if ( row ) bareFiles[row.path] = true; });
      });
    });
    // The names a `requires: [ 'a.B as C' ]` gives a class of the hierarchy.
    this.facts.forEach(function(fx) {
      ( fx.m || [] ).forEach(function(r) {
        ( r.req || [] ).forEach(function(e) {
          var m = /^(\S+)\s+as\s+(\S+)$/.exec(e);
          if ( m && below[m[1]] ) aliases[m[2]] = true;
        });
      });
    });
    var shorts = new Set(Object.keys(below).map(function(c) { return c.slice(c.lastIndexOf('.') + 1); }).concat(Object.keys(aliases), [ owner ]));
    var cap    = member[0].toUpperCase() + member.slice(1);
    var esc = function(x) { return x.replace(/\./g, '\\.'); };
    var ALONE = '(?<![\\w$.])' + JAVA_CONST + '(?![\\w$])';
    // A case never names the constant of a property.
    var isConst = function(w) { return ! w.method && ! ( w.inCase && ( d.kind === 'property' || w.ofEnum ) ); };
    var rules = [
      { how: 'this',     sure: true, only: own,  ext: /\.js$/,       re: '\\b(?:this|self)\\.' + member + '\\$?(?![\\w$])' },
      { how: 'constant', sure: true, only: own,  ext: /\.js$/,       re: '\\b(?:this|self)\\.' + JS_CONST + '(?![\\w$])' },
      // A case names a value of the enum its switch is on, whatever the file imports.
      { how: 'case',     only: d.kind === 'value' ? near : {}, ext: /\.(js|java)$/, java: function(w) { return w.inCase; }, re: ALONE },
      // Java code of the hierarchy writes the constant of a property, or a constant, alone.
      // `DAO` is the class of that name, not the constant of a property `dao`.
      { how: 'constant', sure: true, only: isBare ? own : {}, ext: /\.(js|java)$/, java: isConst, re: ALONE },
      { how: 'constant', sure: true, only: bareFiles, ext: /\.(js|java)$/, java: isConst, of: bare, re: ALONE },
      // The constant first, then any name before it, kept if it is one of `shorts`: a pattern
      // that lists them all passes 20 kB in a large hierarchy, where V8 stops optimising it.
      // `X.data.Level.ERROR` in a view's function reaches a class that the model requires.
      { how: 'constant', sure: true, only: near, ext: /\.(js|java)$/, names: shorts, re: '\\.' + CONST + '(?![\\w$])(?<=(?:(?<![\\w$.])|(?<=\\b(?:this|self)\\.)|(?<=(?<![\\w$.])[\\w$]+\\.data\\.))(' + esc(owner) + '|[\\w$]+)\\.' + CONST + ')' },
      // a.B.id on a property is the class's own id, not the property: a candidate.
      { how: 'named',    sure: true, only: d.kind === 'property' ? {} : near, ext: /\.(js|java)$/, re: '(?<=(?<![\\w$.])' + esc(owner) + '\\.)' + member + '(?![\\w$])' },
      { how: 'accessor', only: near, ext: /\.(js|java)$/, re: '\\b(?:get|set|is)' + cap + '\\(' },
      { how: 'call',     only: near, ext: /\.(js|java)$/, re: '(?<!\\b(?:this|self))(?<=[\\w$)\\]])\\.' + member + '\\$?(?![\\w$])', at: 1 },
      { how: 'slot',     only: near, ext: /\.js$/,       re: '(?<![\\w$.])' + member + '\\$\\s*:' },
      { how: 'key',      only: near, ext: /\.jrl$/,      re: '(?<=^|[\\s,{(])"?' + member + '"?\\s*:', at: 0 }
    ];
    var out = [], maybe = [];
    Object.keys(Object.assign({}, own, near, bareFiles)).forEach(function(p) {
      var use = rules.filter(function(r) { return r.only[p] && r.ext.test(p); });
      if ( ! use.length ) return;
      var text = fs.readFileSync(self.abs(p), 'utf8');
      var sc = jsScan.scan(text), spans = sc.comments, seen = {}, javaCode = null;
      // A model starts at its row's line and runs to the next one: another class in the same file is not the hierarchy.
      var models = ( ( self.facts.get(p) || {} ).m || [] ).filter(function(m) { return ! m.gen; }).map(function(m) { return [ m.ln, self.classOf(m) ]; }).sort(function(a, b) { return a[0] - b[0]; });
      var notCode = own[p] ? notModelCode(text, sc) : [];
      var classAt = function(line) {
        var c = null;
        models.forEach(function(m) { if ( m[0] <= line ) c = m[1]; });
        return c;
      };
      var inHierarchy = function(line, at) {
        return !! below[classAt(line)] && ! notCode.some(function(sp) { return sp[0] <= at && at < sp[1]; });
      };
      // A journal key is the whole quoted string, or unquoted outside every string.
      if ( /\.jrl$/.test(p) ) sc.strings.forEach(function(sp) { if ( text.slice(sp[0], sp[1]) !== '"' + member + '"' ) spans.push(sp); });
      use.forEach(function(r) {
        var re = new RegExp(r.re, 'gm'), m;
        while ( (m = re.exec(text)) ) {
          if ( r.names && ! r.names.has(m[1]) ) continue;
          var at = r.names ? m.index - m[1].length : m.index + ( r.at || 0 );
          // `a.data.Level` may be the full id of another class.
          var full = r.names && /[\w$]+\.data\.$/.exec(text.slice(Math.max(0, at - 100), at));
          if ( full && self.defs.has(full[0] + m[1]) && ! below[full[0] + m[1]] ) continue;
          if ( spans.some(function(sp) { return sp[0] <= at && at < sp[1]; }) ) continue;
          // A log message may name the constant. Its class in full is code in a string: JShell's imports.
          if ( r.names && m[1].indexOf('.') === -1 && /\.java$/.test(p) && sc.strings.some(function(sp) { return sp[0] <= at && at < sp[1]; }) ) continue;
          if ( r.java && ! ( javaCode || ( javaCode = javaSpans(text, sc, /\.java$/.test(p)) ) ).some(function(sp) { return sp[0] <= at && at < sp[1] && r.java(sp[2]); }) ) continue;
          var ls = text.lastIndexOf('\n', at - 1) + 1, line = text.slice(0, at).split('\n').length;
          if ( r.of && ! r.of[classAt(line)] ) continue;
          // Two rules may match one use from different starts (Mode.HIDDEN, .HIDDEN): both end at its end.
          if ( seen[re.lastIndex] ) continue;
          seen[re.lastIndex] = true;
          ( r.sure && ( r.only !== own || inHierarchy(line, at) ) ? out : maybe ).push({ path: p, line: line, col: at - ls + 1, how: r.how });
        }
      });
    });
    return { symbol: d.symbol, declared: { path: d.path, line: d.line }, references: out.sort(byPlace), candidates: maybe.sort(byPlace) };
  }

  // A name that is no class but that the context, a service or a DAO goes by (userDAO):
  // where a services.jrl declares it, and each file that writes it as a word outside a
  // comment, the journals beside src/ too. `how`: service (its row), import (imports: or
  // exports: of a model), string (x.get("userDAO"), a daoKey, a journal value) or name
  // (this.userDAO). Null when nothing does.
  contextReferences(name) {
    if ( ! /^[A-Za-z_$][\w$]*$/.test(name) ) return null;
    var word = new RegExp('(?<![\\w$])' + name.replace(/\$/g, '\\$') + '(?=\\$?(?![\\w$]))', 'g');
    var out = [], declared = [], ofDeployment = new Set();
    this.files.concat(this.appJournals()).forEach(function(f) {
      if ( f.deleted ) return;
      var text = fs.readFileSync(f.abs, 'utf8');
      if ( ! text.includes(name) ) return;
      var comments = jsScan.scan(text).comments, m;
      word.lastIndex = 0;
      while ( ( m = word.exec(text) ) ) {
        var at = m.index;
        if ( comments.some(function(c) { return c[0] <= at && at < c[1]; }) ) continue;
        var ls = text.lastIndexOf('\n', at - 1) + 1, before = text.slice(ls, at);
        var row = { path: f.path, line: text.slice(0, at).split('\n').length, col: at - ls + 1 };
        if ( /(^|\/)services\.jrl$/.test(f.path) && /["']?\bname["']?\s*:\s*["']$/.test(before) ) {
          row.how = 'service';
          declared.push({ path: row.path, line: row.line });
          if ( f.deployment ) ofDeployment.add(row.path);
        }
        else if ( /\.js$/.test(f.path) && /\b(?:imports|exports)\s*:\s*\[[^\]]*$/.test(text.slice(Math.max(0, at - 2000), at)) ) row.how = 'import';
        else row.how = /["'][^"'\n]*$/.test(before) && /^[^"'\n]*["']/.test(text.slice(at + name.length)) ? 'string' : 'name';
        out.push(row);
      }
    });
    if ( ! declared.length && ! out.some(function(o) { return o.how === 'import'; }) ) return null;
    // A deployment's row overrides the app's own for one client, or is a mock: it declares the name only when no other does.
    declared.sort(function(a, b) { return ofDeployment.has(a.path) - ofDeployment.has(b.path) || byPlace(a, b); });
    return { symbol: name, kind: 'context name', declared: declared[0] || null,
      alsoDeclared: declared.length > 1 ? declared.slice(1) : undefined, references: out.sort(byPlace) };
  }

  // The journals an app and its foam3 keep beside src/, which the manifest does not hold:
  // all of journals/, and the services.jrl of each deployment. No size limit, as no fact of
  // them is stored: a 10 MB journal takes about 40 ms.
  appJournals() {
    var out = [], roots = this.roots;
    var walk = function(root, rel, wanted) {
      var list;
      try { list = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); }
      catch ( e ) {
        if ( e.code !== 'ENOENT' ) console.error('foam-lsp-cli: not searched, cannot read ' + path.join(root, rel) + ': ' + e.message);
        return;
      }
      // A submodule that is not checked out is an empty folder.
      if ( rel === 'deployment' && ! list.length ) console.error('foam-lsp-cli: not searched, ' + path.join(root, rel) + ' is empty (a submodule not checked out?)');
      list.forEach(function(e) {
        var p = rel + '/' + e.name, abs = path.join(root, p);
        if ( e.isDirectory() ) { if ( e.name[0] !== '.' && e.name !== 'node_modules' ) walk(root, p, wanted); return; }
        if ( ! wanted.test(e.name) ) return;
        try {
          if ( ! fs.statSync(abs).isFile() ) return;   // follows a link, as git's list of src/ does
          fs.accessSync(abs, fs.constants.R_OK);
          out.push({ path: path.relative(roots.project, abs), abs: abs, deployment: rel.startsWith('deployment') });
        } catch ( err ) { if ( err.code !== 'ENOENT' && err.code !== 'ELOOP' ) console.error('foam-lsp-cli: not searched, cannot read ' + abs + ': ' + err.message); }
      });
    };
    Array.from(new Set([ roots.project, roots.foam3 ])).forEach(function(root) {
      walk(root, 'journals', /\.jrl$/);
      walk(root, 'deployment', /^services\.jrl$/);
    });
    return out;
  }

  abs(p) { return this.absOf.get(p); }

  symbols(query, limit) {
    var q = query.toLowerCase(), out = [], self = this;
    this.defs.forEach(function(r, id) {
      var short = id.slice(id.lastIndexOf('.') + 1).toLowerCase();
      var rank  = short === q ? 0 : short.startsWith(q) ? 1 : id.toLowerCase().indexOf(q) !== -1 ? 2 : -1;
      if ( rank !== -1 ) out.push({ rank: rank, name: id, kind: r.k.toLowerCase(), path: r.path, line: r.ln });
      else self.rowsOf(id).flatMap(function(row) { return self.placed(row); }).forEach(function(m) {
        if ( m.name.toLowerCase().indexOf(q) !== -1 ) out.push({ rank: 3, name: id + '.' + m.name, kind: m.kind, path: m.path, line: m.line });
      });
    });
    out.sort(function(a, b) { return a.rank - b.rank || a.name.length - b.name.length || ( a.name < b.name ? -1 : 1 ); });
    return out.slice(0, limit || 50).map(function(o) { delete o.rank; return o; });
  }

  // The superclass a model gets when it names none: FOAM roots each kind in one. A java class has no such root.
  superOf(id) {
    var r = this.defs.get(id);
    var root = { CLASS: 'foam.lang.FObject', ENUM: 'foam.lang.AbstractEnum', INTERFACE: 'foam.lang.AbstractInterface' }[r.k];
    return this.resolve(r.ext || '', r) || ( root && root !== id && this.defs.has(root) ? root : null );
  }

  hierarchy(symbol) {
    var self = this, id = this.find(symbol)[0];
    if ( ! id ) return null;
    var supers = [], def = this.defs.get(id);
    for ( var cur = this.superOf(id) ; cur && supers.indexOf(cur) === -1 ; cur = this.superOf(cur) ) supers.push(cur);
    // A java class may end at a parent this index does not know (Thread, a library's): it stays as written.
    var top = supers.length ? this.defs.get(supers[supers.length - 1]) : def;
    if ( isJava(top) && top.ext && ! this.resolve(top.ext, top) ) supers.push(top.ext);
    var out = {
      symbol: id,
      supertypes: supers,
      implements: this.listed(id, 'impl'),
      subtypes: ( this.subs.get(id) || [] ).slice().sort()
    };
    var mixins = this.listed(id, 'mix'), into = this.mixedInto.get(id);
    if ( mixins.length ) out.mixins = mixins;
    if ( into ) out.mixedInto = into.slice().sort();
    return out;
  }

  // What a file defines and which other files mention each class it defines.
  // A refinement lists the class it refines. For a file deleted since HEAD, what
  // it defined there, and which files still mention it.
  describe(relPath, limit) {
    var self = this, fx = this.facts.get(relPath);
    if ( ! fx ) return null;
    var models = ( fx.m || [] );
    return {
      path: relPath,
      dirty: this.dirty.indexOf(relPath) !== -1,
      deleted: this.gone.has(relPath),
      parseError: fx.x || null,
      models: models.map(function(r, i) {
        var id = self.classOf(r);
        var next = models.slice(i + 1).find(function(o) { return ! o.gen; });
        var others = self.filesNaming(id).filter(function(p) { return p !== relPath; });
        return {
          id: id, kind: r.k.toLowerCase() + ( r.refines ? ' (refinement)' : '' ),
          line: r.ln, endLine: next ? next.ln - 1 : null,
          extends: r.ext || null,
          members: self.membersOf(r),
          referencedByCount: others.length,
          referencedBy: others.slice(0, limit || 20)
        };
      })
    };
  }

  membersOf(r) {
    var out = [];
    reader.MEMBERS.forEach(function(k) {
      ( r[k.row] || [] ).forEach(function(e) {
        out.push({ name: e[0], kind: k.kind, line: e[1] || 0 });
      });
    });
    return out;
  }
}

module.exports = WorktreeIndex;
