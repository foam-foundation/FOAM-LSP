/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// References and call hierarchy answer from it. It works in slices so that other requests
// run between them. A file over 2 MB and a .min.js or .bundle.js file are not searched.
// bench/references.js judges it against the places hover and definition truth recorded.

foam.CLASS({
  package: 'foam.parse.lsp',
  name: 'References',

  documentation: `Where a class, or a member of a class, is used: the files that hold its name
    (lib/candidates) are bound by the Binder and the JavaBinder, and a name counts when it
    means that symbol. A name whose receiver nothing says is kept apart as unsure.`,

  requires: [
    'foam.parse.lsp.Binder',
    'foam.parse.lsp.JavaBinder'
  ],

  constants: {
    // Longer than this is data, not code.
    MAX_SIZE: 2 * 1024 * 1024,
    BUNDLE: /\.(min|bundle)\.js$/,
    // What one turn of the loop may take before other requests are served.
    SLICE_MS: 15,
    READS: 16,
    UNSURE: [ 'receiver unknown', 'this unknown', 'still computing', 'a guess', 'one of several classes', 'class name', 'class not loaded' ]
  },

  properties: [
    { name: 'index' },
    {
      name: 'binder',
      factory: function() { return this.Binder.create({ index: this.index }); }
    },
    {
      name: 'javaBinder',
      factory: function() { return this.JavaBinder.create({ index: this.index, world: this.binder.world }); }
    },
    {
      name: 'roots',
      documentation: 'The folders searched.',
      factory: function() {
        var r = globalThis.__foamLSPRoots__;
        return r.project === r.foam3 ? [ r.project ] : [ r.project, r.foam3 ];
      }
    },
    {
      name: 'texts_',
      documentation: `path → { stamp, text } of the sources read: opening thousands of files takes
        seconds where each open is scanned.`,
      factory: function() { return new Map(); }
    },
    {
      name: 'openTexts',
      documentation: 'path → text of the files an editor holds, set by the server.',
      factory: function() { return function() { return new Map(); }; }
    }
  ],

  methods: [
    async function find(symbol) {
      /**
       * Resolves to { rows, unsure }: rows { path, line, character, length, call, inside,
       * declaration, why }, `why` set on the unsure ones only.
       */
      // A lookup needs what every file declares.
      await this.index.readDeclarationsInTurns();
      var self = this, open = this.openTexts();
      var target = this.withOpen_(open, function() { return self.target_(symbol); });
      var out = { rows: [], unsure: [] };
      var files = await require('../lib/candidates').find(this.roots, target.words, this.listed_());
      open.forEach(function(text, p) { if ( /\.(js|java)$/.test(p) && files.indexOf(p) === -1 ) files.push(p); });
      var wanted = new Set(target.words);
      var texts = await this.readAll_(files, open);
      await this.sliced_(files, function(path) {
        var text = texts.get(path);
        if ( text === undefined || ! target.words.some(function(w) { return text.indexOf(w) !== -1; }) ) return;
        self.rowsOf_(text, path, wanted).forEach(function(row) {
          var verdict = self.judge_(target, row);
          if ( verdict ) ( verdict === true ? out.rows : out.unsure ).push(self.place_(text, path, row, verdict));
        });
        if ( target.member !== undefined && /\.js$/.test(path) ) self.overrides_(target, text, path).forEach(function(d) { out.rows.push(d); });
      }, open);
      this.withOpen_(open, function() { return self.declarations_(target); }).forEach(function(d) { out.rows.push(d); });
      this.unique_(out);
      return out;
    },

    function withOpen_(open, fn) {
      /** `fn` with the classes read from the editor's text where a file is open. */
      var world = this.binder.world, before = world.openFiles;
      world.openFiles = open;
      try { return fn(); } finally { world.openFiles = before; }
    },

    function listed_() {
      /** The source files the poms list. */
      var out = Object.keys(this.index.pathIndex_ || {});
      this.javaBinder.readPoms_().byName.forEach(function(paths) { out.push.apply(out, paths); });
      return out;
    },

    function overrides_(target, text, path) {
      /** Where a class of this file writes the target's member anew over its owner's. */
      var last = this.binder.last_, self = this, out = [];
      if ( ! last || last.text !== text || last.path !== path ) return out;
      last.models.forEach(function(m) {
        var d = m.members.get(target.member), id = m.refines || m.id;
        if ( ! d || [ 'properties', 'methods', 'actions', 'listeners' ].indexOf(d.kind) === -1 || id === target.owner ) return;
        if ( self.means_(id, target.owner) ) out.push({ path: path, line: d.line, character: d.column, length: d.name.length, override: true });
      });
      return out;
    },

    function rowsOf_(text, path, wanted) {
      /** The rows of one file, of the names in `wanted` (all when null). */
      var self = this, rows = [], java = /\.java$/.test(path);
      try {
        if ( ! java ) {
          rows = this.binder.names(text, path, wanted);
          // Parsed once for both.
          this.javaBinder.last_ = this.binder.last_;
        }
        this.javaBinder.names(text, path, wanted).forEach(function(r) {
          r.java = true;
          rows.push(r);
        });
      } catch ( e ) {
        require('./logError').logLspError('references: cannot bind ' + path, e);
      }
      return rows;
    },

    function judge_(target, row) {
      /** true where the row means the target, a reason where it may, else false. */
      var s = row.symbol;
      if ( ! s || s.local ) return false;
      var doubt = row.sure || row.why === 'no written place' ? null : this.UNSURE.indexOf(row.why) !== -1 ? row.why : false;
      if ( target.member === undefined ) {
        if ( s.member !== undefined ) return false;
        // Java that names a class whose file may not be read: the class is known, with no place to open.
        if ( s.id === target.id ) return doubt === null || row.why === 'class not found' || doubt;
        return row.why === 'unknown name' && s.id === target.short ? 'class not found' : false;
      }
      if ( s.member === undefined ) return false;
      var name = s.member.replace(/\$$/, '');
      // A receiver nothing says: any class's member of the name may be meant.
      if ( ! s.id ) return target.wanted.has(name) && doubt || false;
      var key = this.key_(s.id, name);
      if ( key ) {
        if ( key.name !== target.member || ! this.means_(key.owner, target.owner) ) return doubt === 'one of several classes' ? doubt : false;
        return doubt === null || doubt;
      }
      // A hand-written Java class has no members the World reads: the binder's word is all there is.
      if ( doubt === null && s.id === target.owner && name === target.member ) return true;
      return doubt === 'class not loaded' && target.wanted.has(name) && doubt;
    },

    function means_(owner, target) {
      /** Whether the member of `owner` is that of `target`, or what `owner` puts in its place. */
      return owner === target || this.binder.world.sources(owner).some(function(s) { return s.id === target; });
    },

    function key_(id, name) {
      /** { owner, name, property } of the member `name` of a class: the class that writes it. */
      var world = this.binder.world, m = world.member(id, name);
      if ( m.state === 'yes' ) return { owner: m.owner, name: m.name, property: m.kind === 'properties' };
      // What only the loaded class has, as a member proxy: made.
      var cls = this.index.classExists(id) && this.index.getClass(id);
      var axiom = cls && cls.getAxiomByName(name);
      return axiom && axiom.sourceCls_ ? { owner: axiom.sourceCls_.id, name: axiom.name } : null;
    },

    function target_(symbol) {
      /** The symbol as { id, member, owner, short, words, wanted }. */
      var id = this.index.classExists(symbol.id) ? this.index.fullIdOf(symbol.id) : symbol.id;
      var short = id.slice(id.lastIndexOf('.') + 1);
      if ( ! symbol.member ) return { id: id, short: short, words: [ short ], wanted: new Set([ short ]) };
      this.binder.world.opened = null;
      var key = this.key_(id, symbol.member) || { owner: this.javaOwner_(id, symbol.member), name: symbol.member };
      var name = key.name, words = [ name ];
      var cap = name.charAt(0).toUpperCase() + name.slice(1);
      // What Java and mlang write for a property.
      var constant = require('../lib/read/declarations').constantize(name);
      if ( constant !== name ) words.push(constant);
      [ 'get', 'set', 'is', 'has', 'clear' ].forEach(function(p) { words.push(p + cap); });
      words.push(name + '_');
      return { id: id, member: name, owner: key.owner, short: short, words: words, wanted: new Set(words) };
    },

    function javaOwner_(id, name) {
      /** The class whose .java file has a method that no model declares; the class itself when none does. */
      var index = this.index;
      return index.getInheritanceChain(id).find(function(c) {
        return index.scanJavaFile_(c).some(function(m) { return m.name === name; });
      }) || id;
    },

    function declarations_(target) {
      /** The rows where the target is written. A .java file's own are among its bound rows. */
      var world = this.binder.world;
      world.opened = null;
      // As the candidates are named, so a place of a linked folder is listed once.
      var real = require('../lib/files').realPath;
      if ( target.member === undefined ) {
        var at = this.binder.place({ id: target.id });
        return at ? [ Object.assign({ declaration: true }, at, this.nameOf_(at, target.short), { path: real(at.path) }) ] : [];
      }
      return world.declared_(world.modelsOf(target.owner), target.member).map(function(d) {
        return { path: real(d.file.path), line: d.line, character: d.column, length: d.name.length, declaration: true };
      });
    },

    function nameOf_(at, short) {
      /** Where the model that starts at `at` writes its name. */
      var text = this.binder.world.openText_(at.path), hit = this.texts_.get(at.path);
      if ( text === undefined ) text = hit ? hit.text : require('../lib/files').readText(at.path);
      if ( text === null ) return {};
      var lines = text.split('\n');
      for ( var i = at.line ; i < lines.length ; i++ ) {
        var found = lines[i].match(new RegExp('\\bname\\s*:\\s*[\'"](' + short + ')[\'"]'));
        if ( found ) return { line: i, character: found.index + found[0].length - short.length - 1, length: short.length };
      }
      return {};
    },

    function place_(text, path, row, verdict) {
      if ( ! this.lines_ || this.lines_.text !== text ) {
        var starts = [ 0 ];
        for ( var i = text.indexOf('\n') ; i !== -1 ; i = text.indexOf('\n', i + 1) ) starts.push(i + 1);
        this.lines_ = { text: text, starts: starts };
      }
      var starts = this.lines_.starts, lo = 0, hi = starts.length - 1;
      while ( lo < hi ) {
        var mid = ( lo + hi + 1 ) >> 1;
        if ( starts[mid] <= row.start ) lo = mid; else hi = mid - 1;
      }
      var from = row.start, to = row.end;
      // A string's row covers its quotes.
      if ( /['"`]/.test(text.charAt(from)) ) { from++; to--; }
      var out = { path: path, line: lo, character: from - starts[lo], length: to - from, call: !! row.call, declaration: !! row.declaration };
      if ( verdict !== true ) out.why = verdict;
      if ( row.call ) out.inside = this.insideOf_(text, path, row);
      return out;
    },

    function insideOf_(text, path, row) {
      /** { id, member } of the method whose body holds a call, else null. */
      if ( ! row.java ) return this.binder.inside_(row.at);
      var ctx = row.ctx;
      if ( /\.java$/.test(path) ) {
        var method = null;
        ctx.u.decls.forEach(function(d) { if ( d.kind === 'method' && d.at < row.token ) method = d; });
        if ( ! method ) return null;
        var before = text.slice(0, ctx.base + ctx.u.toks[method.at].s).split('\n');
        return { id: ctx.ids.get(method.cls) || ctx.self, member: method.name,
          line: before.length - 1, character: before[before.length - 1].length };
      }
      var tree = require('../lib/read/tree');
      return this.binder.inside_(tree.at(this.binder.nodesAt_(text, 0, path) && this.binder.last_.root, ctx.base));
    },

    function unique_(out) {
      /** A name that two rules read is one place, and a sure place is not also unsure. */
      var seen = new Set();
      var keep = function(r) {
        var key = r.path + ':' + r.line + ':' + r.character;
        return ! seen.has(key) && !! seen.add(key);
      };
      out.rows = out.rows.filter(keep);
      out.unsure = out.unsure.filter(keep);
    },

    async function readAll_(files, open) {
      /** path → text of the files to bind: an editor's own first; big and bundled ones left out. */
      var fs_ = require('fs'), out = new Map(), self = this, next = 0;
      var one = async function(path) {
        var text = open.get(path);
        if ( text !== undefined ) return out.set(path, text);
        if ( self.BUNDLE.test(path) ) return;
        try {
          var st = fs_.statSync(path), stamp = st.mtimeMs + ':' + st.size, hit = self.texts_.get(path);
          if ( st.size > self.MAX_SIZE ) return;
          if ( ! hit || hit.stamp !== stamp ) self.texts_.set(path, hit = { stamp: stamp, text: await fs_.promises.readFile(path, 'utf8') });
          out.set(path, hit.text);
        } catch ( e ) {
          if ( e.code !== 'ENOENT' ) require('./logError').logLspError('references: ' + path, e);
        }
      };
      var worker = async function() { while ( next < files.length ) await one(files[next++]); };
      await Promise.all(Array.from({ length: this.READS }, worker));
      return out;
    },

    async function sliced_(files, one, open) {
      /** `one` of each file, in turns that let other requests through. */
      var world = this.binder.world, start = Date.now();
      world.memo = new Map();
      world.openFiles = open;
      try {
        for ( var i = 0 ; i < files.length ; i++ ) {
          one(files[i]);
          if ( Date.now() - start < this.SLICE_MS ) continue;
          world.memo = world.openFiles = null;
          await new Promise(setImmediate);
          world.memo = new Map();
          world.openFiles = open;
          start = Date.now();
        }
      } finally {
        world.memo = world.openFiles = null;
      }
    }
  ]
});
