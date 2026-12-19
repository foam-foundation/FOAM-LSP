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

var fs   = require('fs');

var resolveFoam = require('./resolveFoam');
var manifest    = require('./manifest');
var factStore   = require('./factStore');
var commentSpans = require('./jsScan').commentSpans;

var KINDS = { p: 'property', m: 'method', a: 'action', l: 'listener', v: 'value' };

class WorktreeIndex {
    static async open(project) {
    var roots = resolveFoam(project);
    var t0    = Date.now();
    var files = await manifest.manifest(roots);
    var t1    = Date.now();
    var res   = factStore.factsFor(files);
    var idx   = new WorktreeIndex(roots, files, res);
    idx.timing = { manifestMs: t1 - t0, factsMs: Date.now() - t1 };
    return idx;
  }

  constructor(roots, files, res) {
    this.roots  = roots;
    this.files  = files;
    this.facts  = res.byPath;
    this.hits   = res.hits;
    this.misses = res.misses;
    this.absOf  = new Map(files.map(function(f) { return [ f.path, f.abs ]; }));
    this.dirty  = files.filter(function(f) { return f.dirty; }).map(function(f) { return f.path; });   // differ from HEAD
    this.gone   = new Set(files.filter(function(f) { return f.deleted; }).map(function(f) { return f.path; }));
    this.defs   = new Map();   // class id -> model row + path
    this.subs   = new Map();   // class id -> ids that extend or implement it
    this.broken = [];          // files whose models could not all be read: a syntax error, a throw, a timeout
    var self = this;
    this.facts.forEach(function(fx, p) {
      if ( self.gone.has(p) ) return;
      if ( fx.x ) self.broken.push(p);
      ( fx.m || [] ).forEach(function(r) {
        if ( ! r.id || r.refines ) return;
        if ( ! self.defs.has(r.id) ) self.defs.set(r.id, Object.assign({ path: p }, r));
      });
    });
    this.defs.forEach(function(r, id) {
      [ r.ext ].concat(r.impl || []).forEach(function(s) {
        var sup = s && self.resolve(s, id);
        if ( sup ) {
          if ( ! self.subs.has(sup) ) self.subs.set(sup, []);
          self.subs.get(sup).push(id);
        }
      });
    });
  }

  // A class id named as written inside class `from`: a name without a dot is
  // looked up in from's package first.
  resolve(name, from) {
    if ( this.defs.has(name) ) return name;
    var pkg = from && from.lastIndexOf('.') > 0 ? from.slice(0, from.lastIndexOf('.')) : '';
    return pkg && this.defs.has(pkg + '.' + name) ? pkg + '.' + name : null;
  }

  // Class ids matching a full id or a short name.
  find(name) {
    if ( this.defs.has(name) ) return [ name ];
    var out = [];
    this.defs.forEach(function(r, id) { if ( id.slice(id.lastIndexOf('.') + 1) === name ) out.push(id); });
    return out;
  }

  members(id) {
    var r = this.defs.get(id);
    return r ? this.membersOf(r) : [];
  }

  location(id, member) {
    var r = this.defs.get(id);
    var m = member && this.members(id).filter(function(x) { return x.name === member; })[0];
    return { path: r.path, line: m && m.line ? m.line : r.ln };
  }

  // "Class" or "Class.member" (a member of the class or the nearest superclass
  // that declares it).
  definition(symbol) {
    var self = this, out = [];
    var ids = this.find(symbol);
    if ( ids.length ) return ids.map(function(id) { return Object.assign({ symbol: id, kind: self.defs.get(id).k.toLowerCase() }, self.location(id)); });
    var dot = symbol.lastIndexOf('.');
    if ( dot === -1 ) return out;
    var member = symbol.slice(dot + 1);
    this.find(symbol.slice(0, dot)).forEach(function(id) {
      for ( var cur = id, seen = {} ; cur && ! seen[cur] ; cur = self.resolve(self.defs.get(cur).ext || '', cur) ) {
        seen[cur] = true;
        var m = self.members(cur).filter(function(x) { return x.name === member; })[0];
        if ( m ) { out.push(Object.assign({ symbol: cur + '.' + member, kind: m.kind }, self.location(cur, member))); return; }
      }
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

  // Where `id` is written outside comments, in files that mention it; where a model
  // that requires it uses it by its short name (`this.DetailView`, `self.DetailView`,
  // or the alias of `requires: [ 'foam.u2.DetailView as DV' ]`); and where its CSS
  // class (`foam-u2-DetailView`) is written: { path, line, col } (1-based).
  positions(id) {
    var self = this, out = [];
    var short = id.slice(id.lastIndexOf('.') + 1);
    var css   = id.replace(/\./g, '-');
    ( this.tokenIndex().get(id) || [] ).forEach(function(p) {
      var text = fs.readFileSync(self.abs(p), 'utf8');
      var skip = commentSpans(text);
      var needles = [ { s: id, before: /[\w$.]/ }, { s: css, before: /[\w$-]/ } ];
      // A .java file that imports the class, or a model whose javaImports do, writes its short name.
      if ( /\.java$/.test(p) ) needles.push({ s: short, before: /[\w$.]/ });
      ( self.facts.get(p).m || [] ).forEach(function(r) {
        ( r.req || [] ).forEach(function(e) {
          var m = /^(\S+)(?:\s+as\s+(\S+))?$/.exec(e);
          if ( m && m[1] === id ) [ 'this.', 'self.' ].forEach(function(o) { needles.push({ s: o + ( m[2] || short ), before: /[\w$.]/ }); });
        });
        if ( ( r.jimp || [] ).indexOf(id) !== -1 ) needles.push({ s: short, before: /[\w$.]/ });
      });
      needles.filter(function(n, i) { return needles.findIndex(function(o) { return o.s === n.s; }) === i; }).forEach(function(n) {
        var si = 0;
        for ( var at = text.indexOf(n.s) ; at !== -1 ; at = text.indexOf(n.s, at + 1) ) {
          var before = text[at - 1], after = text[at + n.s.length];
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
    // A short name written beside the class in the same package (extends: 'Foo').
    ( this.subs.get(id) || [] ).forEach(function(sub) {
      var r = self.defs.get(sub);
      if ( [ r.ext ].concat(r.impl || []).some(function(s) { return s && s.indexOf('.') === -1 && self.resolve(s, sub) === id; }) ) {
        if ( ! out.some(function(o) { return o.path === r.path && o.line === r.ln; }) ) out.push({ path: r.path, line: r.ln, col: 1 });
      }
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
    return { symbol: id, declared: def ? { path: def.path, line: def.ln } : null, references: out.sort(function(a, b) { return a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line || a.col - b.col; }) };
  }

  abs(p) { return this.absOf.get(p); }

  symbols(query, limit) {
    var q = query.toLowerCase(), out = [], self = this;
    this.defs.forEach(function(r, id) {
      var short = id.slice(id.lastIndexOf('.') + 1).toLowerCase();
      var rank  = short === q ? 0 : short.startsWith(q) ? 1 : id.toLowerCase().indexOf(q) !== -1 ? 2 : -1;
      if ( rank !== -1 ) out.push({ rank: rank, name: id, kind: r.k.toLowerCase(), path: r.path, line: r.ln });
      else self.members(id).forEach(function(m) {
        if ( m.name.toLowerCase().indexOf(q) !== -1 ) out.push({ rank: 3, name: id + '.' + m.name, kind: m.kind, path: r.path, line: m.line || r.ln });
      });
    });
    out.sort(function(a, b) { return a.rank - b.rank || a.name.length - b.name.length || ( a.name < b.name ? -1 : 1 ); });
    return out.slice(0, limit || 50).map(function(o) { delete o.rank; return o; });
  }

  // The superclass a model gets when it names none: FOAM roots each kind in one.
  superOf(id) {
    var r = this.defs.get(id);
    var root = { CLASS: 'foam.lang.FObject', ENUM: 'foam.lang.AbstractEnum', INTERFACE: 'foam.lang.AbstractInterface' }[r.k];
    return this.resolve(r.ext || '', id) || ( root && root !== id && this.defs.has(root) ? root : null );
  }

  hierarchy(symbol) {
    var self = this, id = this.find(symbol)[0];
    if ( ! id ) return null;
    var supers = [];
    for ( var cur = this.superOf(id) ; cur && supers.indexOf(cur) === -1 ; cur = this.superOf(cur) ) supers.push(cur);
    return {
      symbol: id,
      supertypes: supers,
      implements: ( this.defs.get(id).impl || [] ).map(function(i) { return self.resolve(i, id) || i; }),
      subtypes: ( this.subs.get(id) || [] ).slice().sort()
    };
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
        var id = r.refines || r.id;
        var next = models[i + 1];
        var refs = self.tokenIndex().get(id) || [];
        var others = refs.filter(function(p) { return p !== relPath; });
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
    Object.keys(KINDS).forEach(function(k) {
      ( r[k] || [] ).forEach(function(e) {
        out.push({ name: typeof e === 'string' ? e : e[0], kind: KINDS[k], line: Array.isArray(e) ? e[1] || 0 : 0 });
      });
    });
    return out;
  }
}

module.exports = WorktreeIndex;
