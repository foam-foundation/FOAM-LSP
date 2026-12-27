/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

foam.CLASS({
  package: 'foam.parse.lsp',
  name: 'FoamIndex',

  documentation: 'Query layer over the FOAM runtime class registry for LSP handlers.',

  constants: {
    // A java type's keyword -> its LSP SymbolKind; any other is a class (5).
    JAVA_SYMBOL_KINDS: { 'interface': 11, 'enum': 10 },
    // lib member list -> LSP SymbolKind, for a class FOAM did not build.
    MEMBER_SYMBOL_KINDS: { properties: 7, methods: 6, actions: 24, listeners: 24, values: 22, constants: 14 },

    // What the usage index harvests from each file's grammar parse.
    USAGE_GRAMMAR_KINDS: ['memberRef', 'instCreateReceiver', 'instTagClass', 'instClassRef'],
    JAVA_EMBED_KEYS_: {
      javaCode: true, javaFactory: true, javaGetter: true, javaSetter: true,
      javaPreSet: true, javaPostSet: true, javaAdapt: true, javaCompare: true,
      javaComparePropertyToObject: true, javaComparePropertyToValue: true,
      javaCloneProperty: true, javaDiffProperty: true,
      javaFormatJSON: true, javaJSONParser: true, javaCSVParser: true,
      javaQueryParser: true, javaToCSV: true, javaToCSVLabel: true,
      javaFromCSVLabelMapping: true, javaAssertValue: true,
      javaValidateObj: true, javaCondition: true, javaValue: true,
      javaImports: true, code: true, serviceScript: true
    }
  },

  properties: [
    {
      name: 'cache_',
      factory: function() { return {}; }
    },
    {
      name: 'registeredModels_',
      documentation: 'Class or refinement ID → the model FOAM was given last, by a save or by the boot when it was not built yet (noteUnbuilt_). A failed build takes a model out of foam.UNUSED for good, so this is what is left of it.',
      factory: function() { return Object.create(null); }
    },
    {
      name: 'declStamps_',
      documentation: 'Path → mtime:size of each file readDeclarations_ read, for refreshDeclarations.',
      factory: function() { return Object.create(null); }
    },
    {
      name: 'fileIndex_',
      documentation: 'Class ID to file path mapping built from foam.poms.'
    },
    {
      name: 'javaMethodCache_',
      documentation: '.java path → { mtimeMs, size, methods }: what JavaParser reads from it, behind scanJavaFile_. A file is parsed again only when its mtime or size changes.',
      factory: function() { return {}; }
    },
    {
      name: 'packageRoots_',
      documentation: 'The first name of every class and LIB id, as a Set; lazy, dropped with symbolIndex_.'
    },
    {
      name: 'symbolIndex_',
      documentation: 'Flat workspace symbol array — lazy, built on first searchSymbols call. Entries: { name, kind, classId, filePath, containerName }.'
    },
    {
      name: 'grammar_',
      documentation: 'Cached FoamClassGrammar instance. Building one walks every class id and builds N parser alternatives — share it across handlers.'
    },
    {
      name: 'filePosCache_',
      documentation: 'filePath → grammar.collectAxiomPositions(content) map. Lazy, per-file; lets getSymbolPosition resolve a member line with one parse per file. Dropped on reindex via invalidateSymbolIndex_.'
    },
    {
      name: 'javaTypesCache_',
      documentation: 'Hand-written .java path → { mtimeMs, size, parsed }: what lib/javaTypes.js reads from it, behind getJavaOnlyClasses and getJavaOnlySupertypeRefs. Kept across invalidateSymbolIndex_; a file is read again only when its mtime or size changes.',
      factory: function() { return {}; }
    },
    {
      name: 'refinementIndex_',
      documentation: 'Refined class ID → array of { path, line, endLine } — every file that refines that class, with the refining model\'s own line range. Built alongside fileIndex_. A refined class keeps its own file as its definition site, so without this a member DECLARED in a refinement resolves back to the refined class\'s declaration line instead of to the line that declares it.'
    },
    {
      name: 'refinedBy_',
      documentation: 'File path → the class ids its refinements target: the reverse of refinementIndex_, so re-indexing one file drops exactly its own rows.'
    },
    {
      name: 'pomFiles_',
      documentation: 'File path → the flags and pom it was indexed under, for every .js file the poms name that is on disk, one that does not parse included. See getIndexedFiles.'
    },
    {
      name: 'rawModelFiles_',
      documentation: 'Raw file models read for their deprecated: marker, keyed by file path: { mtimeMs, models }. See rawModelOf_.',
      factory: function() { return {}; }
    },
    {
      name: 'rawModelParser_',
      documentation: 'FileModelCache used only for parseFileModels / getClassId in rawModelOf_.',
      factory: function() { return foam.parse.lsp.FileModelCache.create(); }
    }
  ],

  methods: [
    function getAllClassIds() {
      /**
       * Returns all known class IDs.
       * Uses __cache__ (not USED/UNUSED) because bootstrap classes
       * (FObject, Boolean, String, Property, etc.) are registered
       * in the context cache but never tracked in USED/UNUSED.
       */
      var cache = foam.__context__.__cache__;
      var ids = [];
      for ( var key in cache ) {
        // Skip short names (e.g., 'FObject' vs 'foam.lang.FObject')
        // by only including dotted names
        if ( key.indexOf('.') !== -1 ) ids.push(key);
      }
      return ids;
    },

    function getClass(id) {
      /** Resolves a class by ID, returns null if not found. FOAM throws on the
       *  first lookup of a class it cannot build (its parent is not loaded)
       *  and answers null from then on: null both times here. */
      try {
        return this.classExists(id) ? foam.maybeLookup(id) : null;
      } catch ( e ) {
        require('./logError').logLspError('getClass ' + id, e);
        return null;
      }
    },

    function getGrammar() {
      /** Returns a cached FoamClassGrammar bound to this index. Handlers
       *  that parse source text should reuse this rather than build their
       *  own — construction walks every class id and builds N parser alts. */
      if ( ! this.grammar_ ) {
        this.grammar_ = foam.parse.lsp.FoamClassGrammar.create({ index: this });
      }
      return this.grammar_;
    },

    function classExists(id) {
      /** Returns true if the class ID is registered. */
      // The registry is a plain object, so it answers for 'toString' too.
      return ! ( id in Object.prototype ) && foam.isRegistered(id);
    },

    function classDeclared(id) {
      /**
       * Whether the class exists anywhere the server can run it, loaded here
       * or not: registered, in the POM file index (test and other flagged
       * classes), declared by a .js file under a src/ folder that no walked
       * POM lists (another deployment's), or a hand-written .java file under
       * one (a pom's javaFiles). A journal row may name any of these; the registry alone
       * knows only what this process loaded, which called 219 of foam3's
       * journal classes unknown.
       */
      if ( this.classExists(id) || this.getFilePath(id) != null ) return true;
      // Once a save puts a file in the index, the index answers for it.
      var listed = this.pathIndex_ || {}, fs_ = require('fs');
      var found = this.unlistedClasses_()[id] || [];
      if ( found.some(function(d) { return ! listed[d.file] && fs_.existsSync(d.file); }) ) return true;
      var memo = this.cache_.javaOnly || ( this.cache_.javaOnly = Object.create(null) );
      if ( ! ( id in memo ) ) {
        var roots = globalThis.__foamLSPRoots__ || {};
        var rel   = id.split('.').join(require('path').sep) + '.java';
        memo[id] = [ roots.foam3, roots.project ].filter(Boolean).some(function(r) {
          return require('fs').existsSync(require('path').join(r, 'src', rel));
        });
      }
      return memo[id];
    },

    function declarations_() {
      /**
       * What the .js files declare, loaded or not, those under src/ and those
       * a pom lists: { classes: id -> [ { file, row } ] (lib/read/declarations'
       * rows), children: parent id -> { child id: 'extends'|'implements' } }.
       * Read on the first question the registry cannot answer (about 2 s of CPU for
       * 6000 files, 10 s or more where opening a file is slow); reindexPath reads a saved file again, refreshDeclarations
       * the files that changed with no save.
       */
      if ( this.declIndex_ ) return this.declIndex_;
      if ( ! this.declFiles_ ) {
        var files = this.sourceFiles_();
        this.srcJava_   = files.java;
        this.declFiles_ = Object.create(null);
        this.scripts_   = Object.create(null);
        files.js.forEach(function(f) { this.readDeclarations_(f); }, this);
      }

      var classes = Object.create(null), children = Object.create(null), refinements = [];
      for ( var file in this.declFiles_ ) {
        this.declFiles_[file].forEach(function(row) {
          if ( row.refines ) refinements.push({ file: file, row: row });
          else if ( row.id && row.k !== 'LIB' ) ( classes[row.id] || ( classes[row.id] = [] ) ).push({ file: file, row: row });
        });
      }
      this.declIndex_ = { classes: classes, children: children };

      var self = this;
      var link = function(parent, child, via) {
        parent = self.declaredId_(parent);
        var list = children[parent] || ( children[parent] = Object.create(null) );
        if ( ! list[child] ) list[child] = via;
      };
      for ( var id in classes ) {
        // A class the index has a file for is that file's: another one that declares the id does not run.
        var at = this.getFilePath(id);
        var own = classes[id].filter(function(d) { return d.file === at; });
        ( own.length ? own : classes[id] ).forEach(function(d) {
          // A loaded class's unwritten parent is the registry's to say.
          var up = d.row.ext || ( ! self.classExists(id) && self.defaultParent_(id, d.row.k) );
          if ( up ) link(up, id, 'extends');
          ( d.row.impl || [] ).forEach(function(i) { link(i, id, 'implements'); });
        });
      }
      refinements.forEach(function(r) {
        var row = r.row, target = self.declaredId_(row.refines);
        // A file no POM lists refines nothing that runs.
        if ( self.classExists(target) ? self.pomFiles_[r.file] : classes[target] ) {
          ( row.impl || [] ).forEach(function(i) { link(i, target, 'implements'); });
        }
      });
      return this.declIndex_;
    },

    function sourceFiles_() {
      /** { js, java } that declarations_ reads: what is under src/, and what a pom lists. */
      var fs_ = require('fs'), path_ = require('path'), roots = globalThis.__foamLSPRoots__ || {};
      if ( ! this.fileIndex_ ) this.buildFileIndex();
      var js = new Set(), java = new Set();
      var walk = function(dir) {
        var entries;
        try { entries = fs_.readdirSync(dir, { withFileTypes: true }); } catch ( e ) { return; }
        entries.forEach(function(e) {
          var file = path_.join(dir, e.name);
          if ( e.isDirectory() ) {
            if ( e.name !== 'node_modules' && e.name.charAt(0) !== '.' ) walk(file);
          } else if ( e.name.endsWith('.js') ) js.add(file);
          else if ( e.name.endsWith('.java') ) java.add(file);
        });
      };
      [ roots.project, roots.foam3 ].filter(Boolean).
        forEach(function(r) { walk(path_.join(r, 'src')); });
      Object.keys(this.pathIndex_ || {}).forEach(function(file) { js.add(file); });
      return { js: Array.from(js), java: java };
    },

    function unlistedClasses_() {
      /**
       * Class id -> [ { file } ] of the .js files no pom lists, all that classDeclared needs:
       * the file index answers for the listed ones, and reading those too takes seconds.
       */
      if ( this.declFiles_ ) return this.declarations_().classes;
      if ( ! this.unlisted_ ) {
        var files = this.sourceFiles_().js, listed = this.pathIndex_ || {}, into = Object.create(null);
        files.forEach(function(f) { if ( ! listed[f] ) this.readDeclarations_(f, into); }, this);
        this.unlisted_ = { files: into, classes: null };
      }
      var read = this.unlisted_;
      if ( ! read.classes ) {
        read.classes = Object.create(null);
        for ( var file in read.files ) {
          read.files[file].forEach(function(row) {
            if ( row.refines || ! row.id || row.k === 'LIB' ) return;
            ( read.classes[row.id] || ( read.classes[row.id] = [] ) ).push({ file: file });
          });
        }
      }
      return read.classes;
    },

    function readDeclarations_(file, into) {
      var out = into || this.declFiles_;
      var fs_ = require('fs'), tree = require('../lib/read/tree'), decl = require('../lib/read/declarations');
      try {
        // Before the read: a write between the two is then read again.
        this.declStamps_[file] = this.fileStamp_(file);
        var text = fs_.readFileSync(file, 'utf8');
        // Any X: an app declares classes with calls of its own (foam.FSM).
        var root = /foam\.[A-Z]/.test(text) ? tree.parse(text).tree : null;
        out[file] = root ? decl.declarations(root, text) : [];
        if ( out === this.declFiles_ ) this.scripts_[file] = root && text.indexOf('foam.SCRIPT') !== -1 ? decl.scriptIds(root) : [];
      } catch ( e ) {
        delete out[file];
        if ( out === this.declFiles_ ) delete this.scripts_[file];
        if ( e.code !== 'ENOENT' ) require('./logError').logLspError('declarations of ' + file, e);
      }
    },

    function scriptDeclared(id) {
      /** Whether a foam.SCRIPT has or registers this id, which `requires:` may name. */
      this.declarations_();
      return Object.values(this.scripts_).some(function(ids) { return ids.indexOf(id) !== -1; });
    },

    function fileStamp_(file) {
      var st = require('fs').statSync(file);
      return st.mtimeMs + ':' + st.size;
    },

    function refreshDeclarations() {
      /**
       * Brings what declarations_ and classDeclared read up to the files on disk,
       * for what changes them with no save: an edit between two clients of the
       * daemon, a pull. Stats every file and reads only the changed
       * and new ones. Returns how many changed.
       */
      delete this.cache_.javaOnly;   // a .java file may be new or gone
      var store = this.declFiles_ || ( this.unlisted_ && this.unlisted_.files );
      if ( ! store ) return 0;
      var files = this.sourceFiles_(), listed = this.pathIndex_ || {}, changed = 0;
      var js = this.declFiles_ ? files.js : files.js.filter(function(f) { return ! listed[f]; });
      if ( this.declFiles_ ) this.srcJava_ = files.java;
      var live = new Set(js);
      js.forEach(function(f) {
        try { if ( this.fileStamp_(f) === this.declStamps_[f] && f in store ) return; }
        catch ( e ) { if ( e.code === 'ENOENT' ) { live.delete(f); return; } }
        this.readDeclarations_(f, store);
        changed++;
      }, this);
      for ( var file in store ) {
        if ( live.has(file) ) continue;
        delete store[file];
        delete this.declStamps_[file];
        if ( store === this.declFiles_ ) delete this.scripts_[file];
        changed++;
      }
      if ( changed ) {
        this.declIndex_ = this.symbolIndex_ = this.javaOnlyRefIndex_ = null;
        if ( this.unlisted_ ) this.unlisted_.classes = null;
      }
      return changed;
    },

    function declaredId_(name) {
      /** The full id a written class name means: a short one is foam.lang's, when it has one. */
      if ( name.indexOf('.') !== -1 ) return name;
      if ( this.classExists(name) ) return this.fullIdOf(name);
      return this.declarations_().classes['foam.lang.' + name] ? 'foam.lang.' + name : name;
    },

    function declaredClass(id) {
      /** The declaration of a class in a .js file, the one the index has a file for or else the first, { file, row }, or null. */
      var found = this.declarations_().classes[id], at = found && this.getFilePath(id);
      return found ? found.find(function(d) { return d.file === at; }) || found[0] : null;
    },

    function defaultParent_(id, kind) {
      /** What a class that writes no extends: extends; unknown for a macro of an app's own. */
      if ( id === 'foam.lang.FObject' ) return null;
      return kind === 'ENUM' ? 'foam.lang.AbstractEnum' : kind === 'INTERFACE' ? 'foam.lang.AbstractInterface' :
        kind === 'CLASS' ? 'foam.lang.FObject' : null;
    },

    function getSuperIds(classId) {
      /** The ids a class extends directly: the built class's, else what its files write. */
      var cls = this.getClass(classId);
      if ( cls && cls.model_ ) {
        return cls.model_.extends && cls.id !== 'foam.lang.FObject' ? [ this.fullIdOf(cls.model_.extends) ] : [];
      }
      var found = this.declaredClass(classId);
      if ( ! found ) return this.getJavaOnlySuperclasses(classId);
      var up = found.row.ext || this.defaultParent_(classId, found.row.k);
      return up ? [ this.declaredId_(up) ] : [];
    },

    function membersUnknown(classId, opt_model) {
      /** True when the class, or one it takes members from, is declared in a
       *  file but not loaded here, or cannot be built because a class above it
       *  is not: what it has cannot be known, so nothing is reported missing
       *  from it. With the class's own model at hand, only what that takes
       *  members from counts (memberSources). */
      var self = this;
      return ( opt_model ? this.memberSources(classId, opt_model) : [ classId ] ).some(function(id) {
        return self.classExists(id) ? ! self.getClass(id) : self.classDeclared(id);
      });
    },

    function memberSources(classId, model) {
      /** Ids of the classes whose members a file's model has besides its own:
       *  the class itself when it is loaded, and what the model names. */
      return ( this.classExists(classId) ? [ classId ] : [] ).concat(
        model.extends || [], model.refines || [], model.implements || [], model.mixins || []).
        map(function(id) { return typeof id === 'string' ? id : id && id.path; }).filter(Boolean);
    },

    function getPropertyTypes() {
      /** Finds all classes that extend foam.lang.Property. */
      if ( this.cache_.propertyTypes ) return this.cache_.propertyTypes;

      var PropertyClass = foam.lang.Property;
      var types = [];

      var ids = this.getAllClassIds();
      for ( var i = 0 ; i < ids.length ; i++ ) {
        try {
          var cls = foam.maybeLookup(ids[i]);
          if ( cls && PropertyClass.isSubClass(cls) ) {
            types.push({
              name: cls.model_.name,
              id:   cls.model_.id,
              doc:  cls.model_.documentation || ''
            });
          }
        } catch (x) {}
      }

      this.cache_.propertyTypes = types;
      return types;
    },

    function isInterface(classId) {
      /**
       * Returns true if `classId` was declared via foam.INTERFACE — i.e.,
       * its class extends foam.lang.AbstractInterface. The interface
       * subtype check is canonical: `foam.INTERFACE` sets
       * `extends: 'foam.lang.AbstractInterface'` on every interface.
       */
      var iface = foam.maybeLookup('foam.lang.AbstractInterface');
      if ( ! iface ) return false;
      var cls = this.getClass(classId);
      if ( ! cls ) {
        var found = this.declaredClass(classId);
        return !! found && found.row.k === 'INTERFACE';
      }
      try { return iface.isSubClass(cls); } catch ( e ) { return false; }
    },

    function getInterfaceIds() {
      /**
       * Returns all class IDs declared via foam.INTERFACE — i.e., classes
       * whose own class extends foam.lang.AbstractInterface. Used by the
       * completion handler so `implements: [...]` suggests interfaces
       * specifically rather than every class id.
       */
      if ( this.cache_.interfaceIds ) return this.cache_.interfaceIds;

      var iface = foam.maybeLookup('foam.lang.AbstractInterface');
      if ( ! iface ) {
        this.cache_.interfaceIds = [];
        return this.cache_.interfaceIds;
      }

      var result = [];
      var ids = this.getAllClassIds();
      for ( var i = 0 ; i < ids.length ; i++ ) {
        try {
          var cls = foam.maybeLookup(ids[i]);
          if ( cls && cls !== iface && iface.isSubClass(cls) ) result.push(ids[i]);
        } catch ( e ) {}
      }

      this.cache_.interfaceIds = result;
      return result;
    },

    function getClassTypedPropertyNames() {
      /**
       * Names of axiom slots whose string value is a class id. Used by
       * FoamClassGrammar's classTypedSlotEntry rule.
       *
       * Returns the canonical eight slots that the FOAM JSON serializer
       * (foam/lang/JSON.js) treats as class-id-typed:
       *
       *   extends, implements, of, class, view, refines, sourceModel,
       *   targetModel
       *
       * An earlier version walked the registry to also include any axiom
       * whose property class was Class/Reference/FObjectProperty/
       * FObjectArray. That over-broad set caused false positives on
       * extremely common slot names (`label`, `name`, etc.) that happen
       * to be class-typed in some obscure model — e.g., `label:
       * 'Transaction Details'` was misparsed as a class ref. Stick to
       * the canonical list so the grammar doesn't fight content that
       * isn't a class id.
       *
       * If a custom axiom slot needs to be navigable as a class id,
       * define an explicit grammar entry for it (see refinesEntry /
       * sourceModelEntry / targetModelEntry as templates).
       */
      if ( this.cache_.classTypedNames ) return this.cache_.classTypedNames;
      var names = [
        'extends', 'implements', 'of', 'class', 'view',
        'sourceModel', 'targetModel', 'refines'
      ];
      this.cache_.classTypedNames = names;
      return names;
    },

    function getAxioms(classId) {
      /** Returns all axioms for a class including inherited. */
      var cls = this.getClass(classId);
      if ( ! cls ) return [];
      return cls.getAxioms();
    },

    function getProperties(classId) {
      /** Returns property axioms for a class. */
      var cls = this.getClass(classId);
      // A relationship's id is registered and is no class.
      if ( ! cls || ! cls.getAxiomsByClass ) return [];
      return cls.getAxiomsByClass(foam.lang.Property);
    },

    function getMethods(classId) {
      /** Returns method axioms for a class. */
      var cls = this.getClass(classId);
      // A relationship's id is registered and is no class.
      if ( ! cls || ! cls.getAxiomsByClass ) return [];
      return cls.getAxiomsByClass(foam.lang.Method);
    },

    function getJavaMethods(classId) {
      /**
       * Returns Java-only methods for a class (not in FOAM axioms).
       * Scanned from .java files alongside the .js model files.
       * Includes methods from the full inheritance chain.
       * Returns array of { name, sig, doc }.
       */
      var result = [];
      var seen = Object.create(null);
      var chain = this.getInheritanceChain(classId);

      // Collect FOAM method names to exclude (we only want Java-only methods)
      var foamMethodNames = Object.create(null);
      var foamMethods = this.getMethods(classId);
      for ( var i = 0 ; i < foamMethods.length ; i++ ) foamMethodNames[foamMethods[i].name] = true;

      for ( var c = 0 ; c < chain.length ; c++ ) {
        var cid = chain[c];
        var scanned = this.scanJavaFile_(cid);
        for ( var j = 0 ; j < scanned.length ; j++ ) {
          if ( ! seen[scanned[j].name] && ! foamMethodNames[scanned[j].name] ) {
            seen[scanned[j].name] = true;
            result.push(scanned[j]);
          }
        }
      }

      return result;
    },

    function scanJavaFile_(classId) {
      /**
       * Scan the .java file for a FOAM class and extract method signatures.
       * Uses JavaParser (FOAM grammar-based) for structured parsing.
       * Returns array of { name, sig, doc, line, returnType, params, modifiers }.
       */
      var entry = this.fileIndex_ && this.fileIndex_[classId];
      if ( ! entry ) return [];

      var jsPath = typeof entry === 'string' ? entry : entry.path;
      if ( ! jsPath ) return [];

      var javaPath = jsPath.replace(/\.js$/, '.java');
      var fs_ = require('fs');

      try {
        var st = fs_.statSync(javaPath, { throwIfNoEntry: false });
        if ( ! st ) return [];
        var cached = this.javaMethodCache_[javaPath];
        if ( ! cached || cached.mtimeMs !== st.mtimeMs || cached.size !== st.size ) {
          var parsed = foam.parse.lsp.JavaParser.create().parseFile(fs_.readFileSync(javaPath, 'utf8'));
          cached = this.javaMethodCache_[javaPath] = { mtimeMs: st.mtimeMs, size: st.size, methods: parsed.methods };
        }
        var simpleName = classId.split('.').pop();
        return cached.methods.filter(function(m) {
          // Skip MethodInfo boilerplate
          if ( m.name === 'getName' || m.name === 'call' ) return false;
          // Skip constructors (return type matches class name)
          return ! ( m.name === simpleName && m.returnType === simpleName );
        });
      } catch (e) {
        require('./logError').logLspError('scanJavaFile_ ' + javaPath, e);
        return [];
      }
    },

    function getActions(classId) {
      /** Returns action axioms for a class. */
      var cls = this.getClass(classId);
      // A relationship's id is registered and is no class.
      if ( ! cls || ! cls.getAxiomsByClass ) return [];
      return cls.getAxiomsByClass(foam.lang.Action);
    },

    function getSourceLocation(classId) {
      /** Returns { path, line } for a class definition. */
      var cls = this.getClass(classId);
      if ( ! cls ) return null;
      var m = cls.model_;
      // m.source is set by foam_node.js during loading (document.currentScript.src in browser)
      // In Node.js builds, source is tracked on the model object
      var source = m.source || (foam.USED[classId] && foam.USED[classId].source) ||
                   (foam.UNUSED[classId] && foam.UNUSED[classId].source);
      return source ? { path: source, line: 1 } : null;
    },

    function getDeclaringFile(classId) {
      /** The file that declares a class, or null. A class that `proxy: true` makes is
       *  not in the file index, but its source is known. */
      var filePath = this.getFilePath(classId);
      if ( filePath ) return filePath;
      // A relationship, a ProxyX or ClientX, and a class of a file no pom lists.
      var found = this.declaredClass(classId);
      if ( found ) return found.file;
      var source = this.getSourceLocation(classId);
      // A relationship's class names foam.dao.Relationship's file, not the one that declares it.
      return source && source.path !== this.getFilePath('foam.dao.Relationship') ? source.path : null;
    },

    function getInheritanceChain(classId) {
      /** Returns [classId, parentId, ..., 'foam.lang.FObject']. */
      var chain = [];
      var seen = {};
      var cls = this.getClass(classId);
      while ( cls && ! seen[cls.id] ) {
        seen[cls.id] = true;
        chain.push(cls.id);
        if ( ! cls.model_.extends || cls.id === 'foam.lang.FObject' ) break;
        cls = this.getClass(cls.model_.extends);
      }
      return chain;
    },

    function fullIdOf(name) {
      /** The full id of a class, also for the short name FOAM registers a foam.lang class under. */
      if ( name.indexOf('.') !== -1 ) return name;
      var cls = this.getClass(name);   // null for a class that does not build
      return cls && cls.id || name;
    },

    function registeredNamesOf(classId) {
      /**
       * The names FOAM knows a class by: its full id, and for a foam.lang class
       * its short name ('Int'), which `extends:`, `of:` and `class:` may use.
       */
      var short = classId.split('.').pop();
      return short !== classId && this.classExists(short) && this.fullIdOf(short) === classId ? [ classId, short ] : [ classId ];
    },

    function list_(value) {
      /** A model's list; a saved file can hold anything there. */
      return Array.isArray(value) ? value.filter(Boolean) : [];
    },

    function reverseMaps_() {
      /**
       * { sub, mix, req, of, impl }: target class id → ids of the classes that extend,
       * mix in, require, type a property with or implement it, in getAllClassIds order.
       * One pass over the registry, kept until invalidate() or invalidateAll().
       */
      if ( this.cache_.reverseMaps ) return this.cache_.reverseMaps;

      var self = this;
      var maps = {
        sub:  Object.create(null),
        mix:  Object.create(null),
        req:  Object.create(null),
        of:   Object.create(null),
        impl: Object.create(null)
      };
      // One class's entries arrive together, so checking the last one is enough.
      var add = function(map, target, id) {
        if ( ! target || typeof target !== 'string' ) return;
        target = self.fullIdOf(target);   // the foam.lang files write `extends: 'Property'`
        var list = map[target] || ( map[target] = [] );
        if ( list[list.length - 1] !== id ) list.push(id);
      };
      var addRequires = function(model, id) {
        self.list_(model.requires).forEach(function(r) {
          add(maps.req, typeof r === 'string' ? r.split(/\s+as\s+/)[0].trim() : (r.path || ''), id);
        });
      };

      var lookup = function(id) {
        // FOAM has printed why a class does not build.
        try { return foam.maybeLookup(id); } catch (e) { return null; }
      };
      this.noteUnbuilt_();
      // Building a class registers its inner classes, so build them all before listing.
      this.getAllClassIds().forEach(lookup);

      var ids = this.getAllClassIds();
      for ( var i = 0 ; i < ids.length ; i++ ) {
        var id = ids[i];
        var cls = lookup(id);
        var declared = this.latestModel_(id);
        // FOAM did not build this one, so nothing else notices its file is gone.
        if ( declared && declared !== foam.USED[id] && declared.source &&
             ! require('fs').existsSync(declared.source) ) declared = null;
        if ( declared ) {
          add(maps.sub, declared.extends, id);
          self.list_(declared.mixins).forEach(function(x) { add(maps.mix, x.path || x, id); });
        }
        if ( ! cls || ! cls.model_ ) continue;
        try {
          addRequires(cls.model_, id);
          self.list_(cls.model_.implements).forEach(function(x) {
            add(maps.impl, typeof x === 'string' ? x : (x.path || ''), id);
          });
          self.list_(cls.model_.properties).forEach(function(p) {
            if ( ! p || typeof p !== 'object' ) return;
            // `of` may be the declared string OR an adapted class object
            // whose id carries the dotted name.
            add(maps.of, typeof p.of === 'string' ? p.of : ( p.of && p.of.id ), id);
          });
        } catch (e) {
          require('./logError').logLspError('reverseMaps_ ' + id, e);
        }
      }

      // A `refines:` model never reaches `getAllClassIds` above: `foam.CLASS`
      // returns right after calling `registerFactory` for a normal class, but
      // for a refinement it calls `CLASS(m)` and returns BEFORE that call
      // (`EndBoot.js`), so the refinement's id never lands in
      // `foam.__context__.__cache__`, which `getAllClassIds` walks. Its own
      // `requires:` is real — the refined class's `model_` is untouched — so
      // walk `foam.USED`, which carries every refinement model by its own id.
      for ( var refId in foam.USED ) {
        var refModel = foam.USED[refId];
        // Nameless refinements can only occur pre-boot, before EndBoot.js's
        // override (which throws on a missing name) starts populating
        // `foam.USED` — so this is defensive, not reachable today.
        if ( ! refModel || ! refModel.refines || ! refModel.name ) continue;
        addRequires(refModel, refId);
      }

      return this.cache_.reverseMaps = maps;
    },

    function getSubclasses(classId, opt_mixins) {
      /** Returns all direct subclasses of a class, with opt_mixins also the
       *  classes that mix it in. */
      classId  = this.fullIdOf(classId);
      var maps = this.reverseMaps_(), subs = ( maps.sub[classId] || [] ).slice();
      if ( opt_mixins ) ( maps.mix[classId] || [] ).forEach(function(id) {
        if ( subs.indexOf(id) === -1 ) subs.push(id);
      });
      return subs;
    },

    function getAffectedFiles(classIds) {
      /**
       * Given a set of class IDs that have been re-registered (e.g. after
       * a save), return the set of source file paths whose diagnostics
       * could be affected:
       *   • the files that defined these classes
       *   • files containing direct subclasses (transitive)
       *   • files containing requirers of the classes (transitive on subclasses too)
       *   • files containing of-users of the classes
       *   • files containing implementers (when an interface is in the set)
       *
       * Used to narrow the post-save re-analyze to actual dependents
       * instead of scanning every FOAM file in the workspace.
       */
      var self = this;
      if ( ! this.fileIndex_ ) this.buildFileIndex();

      var affectedClassIds = {};
      var queue = [];
      (classIds || []).forEach(function(id) {
        if ( id && ! affectedClassIds[id] ) {
          affectedClassIds[id] = true;
          queue.push(id);
        }
      });

      // Transitive subclasses (class change propagates down the tree).
      while ( queue.length ) {
        var cur = queue.shift();
        var subs = self.getSubclasses(cur);
        for ( var i = 0 ; i < subs.length ; i++ ) {
          if ( ! affectedClassIds[subs[i]] ) {
            affectedClassIds[subs[i]] = true;
            queue.push(subs[i]);
          }
        }
      }

      // Direct requirers, of-users, implementers of any class in the set.
      var seeds = Object.keys(affectedClassIds);
      var extras = {};
      seeds.forEach(function(id) {
        self.getRequirers(id).forEach(function(r) { extras[r] = true; });
        self.getOfUsers(id).forEach(function(u)   { extras[u] = true; });
        self.getImplementors(id).forEach(function(m) { extras[m] = true; });
      });
      Object.keys(extras).forEach(function(id) { affectedClassIds[id] = true; });

      // Map class ids to their file paths. De-duplicate.
      var paths = {};
      Object.keys(affectedClassIds).forEach(function(id) {
        var fp = self.getFilePath(id);
        if ( fp ) paths[fp] = true;
      });
      return Object.keys(paths);
    },

    function getImplementors(interfaceId) {
      /** Returns class IDs of all classes that implement the given interface. */
      return ( this.reverseMaps_().impl[this.fullIdOf(interfaceId)] || [] ).slice();
    },

    function getRequirers(classId) {
      /**
       * Return class IDs of all classes, refinements included, whose
       * `requires: [...]` array contains the given class.
       */
      return ( this.reverseMaps_().req[this.fullIdOf(classId)] || [] ).slice();
    },

    function getOfUsers(classId) {
      /**
       * Return class IDs of classes that have at least one property with
       * `of: classId`.
       */
      return ( this.reverseMaps_().of[this.fullIdOf(classId)] || [] ).slice();
    },

    function getImports(classId) {
      /** Returns import axioms for a class. */
      var cls = this.getClass(classId);
      if ( ! cls ) return [];
      return cls.getAxiomsByClass(foam.lang.Import);
    },

    function getRequires(classId) {
      /** Returns requires axioms for a class. */
      var cls = this.getClass(classId);
      if ( ! cls ) return [];
      return cls.getAxiomsByClass(foam.lang.Requires);
    },

    function getMethodReturnType(classId, methodName) {
      /**
       * Resolve the return type of a method to a FOAM class id. Strategy,
       * in order of precedence:
       *   1. The method axiom's explicit `type:` field, resolved to a class id
       *      (short name via the class's requires, else suffix search).
       *   2. The method body's `code` (as a function/string). Parse for
       *      common `return …` patterns and resolve the target class id.
       * Returns null when nothing conclusive.
       */
      var method = this.findMethod_(classId, methodName);
      if ( ! method ) return null;

      // 1. Parse the code body for a concrete `return this.X.create(…)`. A
      //    parsed concrete class is more useful to the IDE than a declared
      //    interface type (e.g. DESC's `type: Comparator` vs code-returned
      //    concrete `Desc` — the concrete is what you can `.` into).
      var src = typeof method.code === 'function' ? method.code.toString()
              : typeof method.code === 'string'   ? method.code
              : null;
      if ( src ) {
        var parsed = this.parseReturnType_(classId, src);
        if ( parsed ) return parsed;
      }

      // 2. Fall back to the declared type: axiom.
      if ( method.type ) {
        return this.resolveShortClassName_(classId, method.type);
      }

      return null;
    },

    function findMethod_(classId, methodName) {
      var cls = this.getClass(classId);
      if ( ! cls ) return null;
      var methods = cls.getAxiomsByClass(foam.lang.Method);
      for ( var i = 0 ; i < methods.length ; i++ ) {
        if ( methods[i].name === methodName ) return methods[i];
      }
      return null;
    },

    function resolveShortClassName_(classId, name) {
      /**
       * Resolve `name` to a full class id. Order:
       *   - if fully qualified and known, return as-is
       *   - look up in the class's own requires list (handles 'as' aliases)
       *   - final fallback: suffix search through the full registry
       */
      if ( ! name || name === 'Void' || name === 'void' ) return null;
      if ( this.classExists(name) ) return name;

      var cls = this.getClass(classId);
      if ( cls ) {
        var reqs = cls.getAxiomsByClass(foam.lang.Requires);
        for ( var i = 0 ; i < reqs.length ; i++ ) {
          var alias = reqs[i].name;
          var path  = reqs[i].path;
          if ( alias === name || path.endsWith('.' + name) || path === name ) {
            return path;
          }
        }
      }

      var ids = this.getAllClassIds();
      var suffix = '.' + name;
      for ( var i = 0 ; i < ids.length ; i++ ) {
        if ( ids[i].endsWith(suffix) ) return ids[i];
      }
      return null;
    },

    function parseReturnType_(classId, src) {
      /**
       * Parse a JS function body source string for common return-type
       * patterns. First hit wins. Patterns in decreasing specificity:
       *
       *   return foam.pkg.Class.create(…)   → foam.pkg.Class
       *   return this.ShortName.create(…)   → short via class.requires
       *   return this._binary_("Name", …)   → Name short via class.requires
       *   return this._unary_("Name", …)    → same
       *   return this._nary_("Name", …)     → same
       *   return new foam.pkg.Class(…)      → foam.pkg.Class
       *   return new ShortName(…)           → short via class.requires
       */
      var patterns = [
        [ /return\s+(foam(?:\.\w+)+)\s*\.\s*create\s*\(/,   1, true  ],
        [ /return\s+this\s*\.\s*(\w+)\s*\.\s*create\s*\(/,  1, false ],
        [ /return\s+this\s*\.\s*_(?:binary|unary|nary)_\s*\(\s*['"](\w+)['"]/, 1, false ],
        [ /return\s+new\s+(foam(?:\.\w+)+)\s*\(/,           1, true  ],
        [ /return\s+new\s+(\w+)\s*\(/,                       1, false ]
      ];
      for ( var i = 0 ; i < patterns.length ; i++ ) {
        var m = src.match(patterns[i][0]);
        if ( ! m ) continue;
        var name = m[patterns[i][1]];
        var isFull = patterns[i][2];
        if ( isFull ) return this.classExists(name) ? name : null;
        return this.resolveShortClassName_(classId, name);
      }
      return null;
    },

    function getMessages(classId) {
      /**
       * Return the model's messages axiom entries as
       * [{ name, message }, …]. Includes inherited messages from
       * extends/implements chains so `this.LABEL_X` usages in a subclass
       * still resolve when the definition lives on a parent/mixin.
       */
      var out = [];
      var seen = Object.create(null);
      var id = classId;
      var guard = 0;
      while ( id && guard++ < 50 ) {
        var cls = this.getClass(id);
        if ( ! cls ) break;
        var msgs = cls.model_ && cls.model_.messages;
        if ( msgs ) {
          for ( var i = 0 ; i < msgs.length ; i++ ) {
            var m = msgs[i];
            if ( ! m || ! m.name || seen[m.name] ) continue;
            seen[m.name] = true;
            out.push({ name: m.name, message: m.message, definerId: id });
          }
        }
        // Walk implements first, then extends.
        var impls = cls.model_ && cls.model_.implements;
        if ( impls ) {
          for ( var j = 0 ; j < impls.length ; j++ ) {
            var ifc = impls[j];
            var ip = typeof ifc === 'string' ? ifc : (ifc && ifc.path);
            var icls = ip && this.getClass(ip);
            var imsgs = icls && icls.model_ && icls.model_.messages;
            if ( imsgs ) {
              for ( var k = 0 ; k < imsgs.length ; k++ ) {
                var im = imsgs[k];
                if ( ! im || ! im.name || seen[im.name] ) continue;
                seen[im.name] = true;
                out.push({ name: im.name, message: im.message, definerId: ip });
              }
            }
          }
        }
        id = cls.model_ && cls.model_.extends;
      }
      return out;
    },

    function findMessage(classId, name) {
      /** Find a single message by name walking the inheritance chain. */
      var all = this.getMessages(classId);
      for ( var i = 0 ; i < all.length ; i++ ) {
        if ( all[i].name === name ) return all[i];
      }
      return null;
    },

    function getEnumValues(classId) {
      /** Returns enum values for an enum class. */
      var cls = this.getClass(classId);
      // A class that is no enum may have a constant of this name.
      if ( ! cls || ! Array.isArray(cls.VALUES) ) return [];
      return cls.VALUES.map(function(v) {
        return { name: v.name, label: v.label, ordinal: v.ordinal };
      });
    },

    function getRelationships(classId) {
      /** Relationships (foam.dao.Relationship) this class participates in.
       *  A Relationship installs itself as an axiom on BOTH its source and
       *  target classes (Relationship.js:235,280), so the class's axioms hold
       *  every one. Returns [{ dir: 'out'|'in', name, other, card }]. */
      var cls = this.getClass(classId);
      if ( ! cls || ! foam.dao.Relationship ) return [];
      var rels = cls.getAxioms().filter(function(r) { return r.cls_ && r.cls_.id === 'foam.dao.Relationship'; });
      var out = [];
      for ( var i = 0 ; i < rels.length ; i++ ) {
        var r = rels[i];
        var card = r.cardinality || '1:*';
        if ( r.sourceModel === classId ) {
          out.push({ dir: 'out', name: r.forwardName, other: r.targetModel, card: card });
        }
        if ( r.targetModel === classId && ! r.oneWay ) {
          out.push({ dir: 'in', name: r.inverseName, other: r.sourceModel, card: card });
        }
      }
      return out;
    },

    function getRelationshipProperty(rel, side) {
      /** What a foam.RELATIONSHIP's `sourceProperty` / `targetProperty`
       *  object (side 'source' / 'target') becomes, for `rel`, the raw model
       *  FileModelCache captured: { hostClassId, propertyClassId }, or null
       *  when `rel` is not a relationship. The host is the class the property
       *  is installed on, so code inside the object runs on it. The property
       *  class decides which axiom keys the object accepts:
       *    target, 1:*  foam.lang.Reference (Relationship.js:285-290)
       *    source, 1:*  foam.dao.OneToManyRelationshipProperty (:240-247, :757-760)
       *    either, *:*  foam.dao.ManyToManyRelationshipProperty (:252-261, :295-304, :971-974)
       *  Each is created first and the object copied over it, and copyFrom
       *  drops keys the class lacks (foam/lang/FObject.js:986-1006), so a
       *  `class:` written in the object changes nothing. Cardinality
       *  defaults to '1:*' (Relationship.js:62-68). */
      if ( ! rel || rel.type_ !== 'RELATIONSHIP' ) return null;
      var manyToMany = rel.cardinality === '*:*';
      if ( side === 'source' ) {
        return { hostClassId: rel.sourceModel || null, propertyClassId: manyToMany ?
          'foam.dao.ManyToManyRelationshipProperty' : 'foam.dao.OneToManyRelationshipProperty' };
      }
      return { hostClassId: rel.targetModel || null, propertyClassId: manyToMany ?
        'foam.dao.ManyToManyRelationshipProperty' : 'foam.lang.Reference' };
    },

    function getPropertyInfo(classId, propName) {
      /** General property resolver for value validation/completion. Returns
       *  { found, propClassName, isEnum, enumId, enumValues, primitiveKind }.
       *  primitiveKind ∈ {'int','float','boolean', null}. Enum detection is
       *  independent of the property's class name: a property whose `of`
       *  resolves to a class with VALUES is treated as an enum. */
      var info = { found: false, propClassName: null, isEnum: false,
                   enumId: null, enumValues: [], primitiveKind: null };
      var cls = this.getClass(classId);
      if ( ! cls || ! cls.getAxiomByName ) return info;
      var prop = cls.getAxiomByName(propName);
      if ( ! prop || ! foam.lang.Property.isInstance(prop) ) return info;
      info.found = true;
      info.propClassName = ( prop.cls_ && prop.cls_.model_ ) ? prop.cls_.model_.name : null;

      var ofId = prop.of && ( prop.of.id || prop.of );
      if ( ofId ) {
        var vals = this.getEnumValues(ofId);
        if ( vals && vals.length > 0 ) {
          info.isEnum = true;
          info.enumId = ofId;
          info.enumValues = vals;
        }
      }
      if ( ! info.isEnum ) {
        switch ( info.propClassName ) {
          case 'Int': case 'Long':   info.primitiveKind = 'int';     break;
          case 'Float': case 'Double': info.primitiveKind = 'float'; break;
          case 'Boolean':            info.primitiveKind = 'boolean'; break;
        }
      }
      return info;
    },

    function getClassDoc(classId) {
      /** Build markdown hover content for a class. */
      var cls = this.getClass(classId);
      if ( ! cls ) return null;
      var m = cls.model_;

      var md = '**' + m.id + '**\n\n';
      if ( m.extends && m.extends !== 'FObject' ) md += 'extends `' + m.extends + '`\n\n';
      if ( m.documentation ) md += m.documentation + '\n\n';

      var props = this.getProperties(classId);
      if ( props.length ) {
        md += '**Properties:** ' + props.map(function(p) {
          return '`' + p.name + '`';
        }).join(', ') + '\n';
      }

      return md;
    },

    function getPropertyDoc(classId, propName) {
      /** Build markdown hover content for a property. Returns null if the
       *  named axiom isn't a real Property (so methods/actions fall through
       *  to their dedicated hover formatters instead of being mis-labeled). */
      var cls = this.getClass(classId);
      if ( ! cls ) return null;
      var prop = cls.getAxiomByName(propName);
      if ( ! prop || ! foam.lang.Property.isInstance(prop) ) return null;

      var typeName = prop.cls_ && prop.cls_.model_ ? prop.cls_.model_.name : 'Property';
      var of       = this.ofName_(prop);
      var typeStr  = of ? typeName + '<' + of + '>' : typeName;

      // Wrapped in a code span: `<ButtonStyle>` inside a bare `(...)` reads
      // as an HTML tag and markdown renderers drop it — same reason the
      // class-table path (`HoverHandler.propTypeName_`) wraps its type name.
      var md = '**' + propName + '** (`' + typeStr + '`)\n\n';
      var dep = this.getDeprecation(classId, propName);
      if ( dep ) md += this.deprecationLine(dep) + '\n\n';
      var perms = this.getPermissions(classId, propName);
      if ( perms ) md += this.permissionLine(perms) + '\n\n';
      if ( prop.documentation ) md += prop.documentation + '\n\n';
      if ( prop.value !== undefined && prop.value !== '' ) md += 'Default: `' + prop.value + '`\n';
      return md;
    },

    function ofName_(p) {
      /**
       * Short name of a property's `of:` target, or '' when there is nothing
       * worth printing. Single implementation shared by `getPropertyDoc` (the
       * by-name single-property hover) and `HoverHandler.propTypeName_` (the
       * class-level property table, #5406) — the two used to disagree because
       * only the table path resolved `of:`.
       *
       * `of` arrives either as a resolved class (an object with an id) or as
       * the raw string from the model. The raw strings are of two kinds: a
       * class id, and a primitive — `StringArray` carries `of: 'String'` and
       * `IntegerArray` carries `of: 'Int'`, which say nothing the type name
       * has not already said. A dot is what separates the two (185 of the
       * repo's `of:` strings are the primitive kind, and all of them are
       * undotted).
       */
      var of = p.of;
      if ( ! of ) return '';
      if ( typeof of !== 'string' ) return of.id ? of.id.split('.').pop() : '';
      if ( of.indexOf('.') === -1 ) return '';
      return of.split('.').pop();
    },

    function getDeprecation(classId, opt_propName) {
      /**
       * FOAM has no runtime deprecation flag. Authors mark a class or a
       * property with a plain `deprecated:` key — foam.u2.DetailView carries
       * `deprecated: 'Use SectionedDetailView or VerticalDetailView.'`,
       * StepWizardConfig.wizardView carries `deprecated: true` — and the
       * Model and Property classes do not declare that key, so the registry
       * drops it. This reads it back from the declaring source file.
       *
       * Returns { owner, message } or null. `owner` is the class that
       * declares the marker: classId itself, or for a property the nearest
       * class up the extends chain that declares it. `message` is the
       * marker's text, '' for `deprecated: true`. Diagnostics, completion
       * tags and hover all ask here, so they cannot disagree.
       */
      var owner = opt_propName ? this.propertyOwner_(classId, opt_propName) : classId;
      if ( ! owner ) return null;
      var raw = this.rawModelOf_(owner);
      if ( ! raw ) return null;
      var holder = opt_propName ? this.rawProperty_(raw, opt_propName) : raw;
      var dep = holder && holder.deprecated;
      if ( ! dep ) return null;
      return { owner: owner, message: typeof dep === 'string' ? dep : '' };
    },

    function deprecationLine(dep) {
      /** The hover line for a getDeprecation() answer: '**Deprecated.** Use X.' */
      return '**Deprecated.**' + ( dep.message ? ' ' + dep.message : '' );
    },

    function getPermissions(classId, propName) {
      /**
       * Which permissions a user needs to read, write or list one property,
       * or null when it needs none. A property opts in with flags on its
       * declaration — readPermissionRequired, writePermissionRequired,
       * updatePermissionRequired (foam3 src/foam/lang/Property.js) and
       * columnPermissionRequired (refined onto Property by
       * src/foam/u2/table/UnstyledTableView.js) — and a subclass that
       * re-declares the property keeps the parent's flags, so the source in
       * front of the reader often does not show them.
       *
       * The permission names are a class's short name and the property
       * name, both lowercased. Which class depends on the check: the
       * object's own class for find, select and the detail view
       * (PermissionedPropertyDAO, Element2's controller-mode slot), the
       * declaring class for a predicate (AbstractPropertyInfo.authorize),
       * and the table's `of` for columns and filters (TableComponentView,
       * FilterView). User.created needs 'user.ro.created' or
       * 'user.rw.created' to be read, 'user.rw.created' to be written, and
       * 'user.column.created' to show as a column; a subclass Admin of User
       * needs 'admin.ro.created' to be read on an Admin row.
       *
       * An interface is never an object's class, so a name built from it
       * matches no check: CreatedByAware.createdBy would print
       * 'createdbyaware.column.createdby', and granting it changes nothing.
       * On an interface the class part is the placeholder '<class>', which
       * stands for the implementing class: '<class>.column.createdby' is
       * 'notification.column.createdby' on a Notification. An abstract
       * class keeps its own name, since a predicate or a table of that
       * class does check it.
       *
       * Returns [{ access, flag, permissions, from }] in read, write/update,
       * column order. `access` is 'read' | 'write' | 'update' | 'column';
       * `flag` is the declaration key that asks for it; `permissions` lists the names, any one of which grants it; `from` is
       * the class whose declaration sets the flag (null when no class or
       * directly implemented interface declares it: a refinement, a
       * relationship, or a flag that arrives another way).
       */
      var cls = this.getClass(classId);
      // 32 registry ids are foam.dao.Relationship objects, not classes:
      // foam.core.auth.GroupUserUsersRelationship has no axioms to ask.
      if ( ! cls || ! cls.getAxiomByName ) return null;
      var prop = cls.getAxiomByName(propName);
      if ( ! prop || ! foam.lang.Property.isInstance(prop) ) return null;

      var stem = this.permissionStem_(classId, cls);
      var name = propName.toLowerCase();
      var rw   = stem + 'rw.' + name;
      var self = this;
      var out  = [];
      function add(access, flag, permissions) {
        out.push({ access: access, flag: flag, permissions: permissions,
          from: self.flagSource_(classId, propName, flag) });
      }

      if ( prop.readPermissionRequired ) add('read', 'readPermissionRequired', [ stem + 'ro.' + name, rw ]);
      // Property.js asserts the two are never both set; write covers update.
      if ( prop.writePermissionRequired ) add('write', 'writePermissionRequired', [ rw ]);
      else if ( prop.updatePermissionRequired ) add('update', 'updatePermissionRequired', [ rw ]);
      if ( prop.columnPermissionRequired ) add('column', 'columnPermissionRequired', [ stem + 'column.' + name ]);
      return out.length ? out : null;
    },

    function isPermissioned(prop) {
      /** True when a Property axiom sets any flag getPermissions reads.
       *  For callers that only need yes or no, per property, cheaply. */
      return !! ( prop.readPermissionRequired || prop.writePermissionRequired ||
        prop.updatePermissionRequired || prop.columnPermissionRequired );
    },

    function permissionLine(perms) {
      /** The hover line for a getPermissions() answer:
       *  '**Needs permission.** read: `user.ro.created` or `user.rw.created`' */
      return '**Needs permission.** ' + perms.map(function(p) {
        return p.access + ': ' + p.permissions.map(function(n) { return '`' + n + '`'; }).join(' or ') +
          ( p.from ? ' (set on `' + p.from + '`)' : '' );
      }).join('; ');
    },

    function getPermissionSurface(classId) {
      /**
       * Every permission check the class's own model drives, for the MCP
       * foam_permissions tool: the properties getPermissions answers for,
       * the sections marked permissionRequired (shown only with
       * '<class>.section.<section>', foam3 src/foam/layout/SectionAxiom.js),
       * and the actions that list permissions of their own
       * (availablePermissions, enabledPermissions,
       * confirmationRequiredPermissions, src/foam/lang/Action.js). Null when
       * the class is not registered.
       */
      var cls = this.getClass(classId);
      if ( ! cls || ! cls.getAxiomsByClass ) return null;
      var self = this;
      var stem = this.permissionStem_(classId, cls);

      var properties = [];
      cls.getAxiomsByClass(foam.lang.Property).forEach(function(p) {
        var perms = self.getPermissions(classId, p.name);
        if ( perms ) properties.push({ name: p.name, access: perms });
      });

      var sections = [];
      if ( foam.layout && foam.layout.SectionAxiom ) {
        cls.getAxiomsByClass(foam.layout.SectionAxiom).forEach(function(s) {
          if ( s.permissionRequired ) sections.push({ name: s.name, permission: stem + 'section.' + s.name.toLowerCase() });
        });
      }

      var actions = [];
      cls.getAxiomsByClass(foam.lang.Action).forEach(function(a) {
        var lists = {};
        [ 'availablePermissions', 'enabledPermissions', 'confirmationRequiredPermissions' ].forEach(function(k) {
          if ( a[k] && a[k].length ) lists[k] = a[k].slice();
        });
        if ( Object.keys(lists).length ) actions.push(Object.assign({ name: a.name }, lists));
      });

      return { classId: classId, properties: properties, sections: sections, actions: actions };
    },

    function permissionStem_(classId, cls) {
      /** The class part of a permission name, with its dot: 'user.' for
       *  User, '<class>.' for an interface (see getPermissions). */
      return ( this.isInterface(classId) ? '<class>' : cls.name.toLowerCase() ) + '.';
    },

    function flagSource_(classId, propName, flag) {
      /**
       * The nearest class up classId's extends chain whose own declaration
       * of propName sets `flag`, or null. An interface the class implements
       * counts at its level: foam.core.auth.CreatedByAware declares
       * createdBy with columnPermissionRequired, and every implementor gets
       * that property from it.
       */
      var id = classId, guard = 0;
      while ( id && guard++ < 32 ) {
        var cls = this.getClass(id);
        if ( ! cls || ! cls.model_ ) return null;
        if ( this.declaresFlag_(cls, propName, flag) ) return id;
        var impls = cls.model_.implements || [];
        for ( var i = 0 ; i < impls.length ; i++ ) {
          var implId = typeof impls[i] === 'string' ? impls[i] : impls[i] && impls[i].path;
          var icls   = implId && this.getClass(implId);
          if ( icls && this.declaresFlag_(icls, propName, flag) ) return implId;
        }
        id = cls.model_.extends;
      }
      return null;
    },

    function declaresFlag_(cls, propName, flag) {
      /** True when cls's own model declares propName with `flag` set. */
      var props = ( cls.model_ && cls.model_.properties ) || [];
      for ( var i = 0 ; i < props.length ; i++ ) {
        var p = props[i];
        if ( p && typeof p === 'object' && p.name === propName ) return !! p[flag];
      }
      return false;
    },

    function propertyOwner_(classId, propName) {
      /**
       * The nearest class up classId's extends chain whose model declares
       * propName, or null. Refinements are not consulted.
       *
       * Asked of the registry, not of the raw files: rawModelOf_ reports a
       * file without the word 'deprecated' as having no models, so walking
       * raw files would skip a subclass that re-declares an ancestor's
       * deprecated property and flag the ancestor's marker instead. The
       * registry knows every class's own properties; only the owner's raw
       * file is then read, for the marker the registry drops.
       */
      var id = classId, guard = 0;
      while ( id && guard++ < 32 ) {
        var cls = this.getClass(id);
        if ( ! cls || ! cls.model_ ) return null;
        var props = cls.model_.properties || [];
        for ( var i = 0 ; i < props.length ; i++ ) {
          var p = props[i];
          if ( ( typeof p === 'string' ? p : p && p.name ) === propName ) return id;
        }
        id = cls.model_.extends;
      }
      return null;
    },

    function rawProperty_(raw, propName) {
      var props = raw.properties || [];
      for ( var i = 0 ; i < props.length ; i++ ) {
        var p = props[i];
        if ( p && typeof p === 'object' && p.name === propName ) return p;
      }
      return null;
    },

    function rawModelOf_(classId) {
      /**
       * The raw (pre-registry) model object for classId, parsed from its
       * source file, or null. Cached per file on mtime.
       *
       * Most files never mention the marker, and parsing a file evaluates
       * it, so a file whose text lacks the word 'deprecated' is cached as
       * having no models without being parsed — a class with dozens of
       * requires otherwise evaluated every one of their files.
       */
      var filePath = this.getFilePath(classId);
      if ( ! filePath ) return null;
      var fs = require('fs');
      var entry = this.rawModelFiles_[filePath];
      try {
        var mtime = fs.statSync(filePath).mtimeMs;
        if ( ! entry || entry.mtimeMs !== mtime ) {
          var src = fs.readFileSync(filePath, 'utf8');
          entry = { mtimeMs: mtime,
            models: src.indexOf('deprecated') === -1 ? [] : this.rawModelParser_.parseFileModels(src) };
          this.rawModelFiles_[filePath] = entry;
        }
      } catch ( e ) {
        require('./logError').logLspError('rawModelOf_ for ' + classId, e);
        return null;
      }
      // A refinement of the class can share its file and answers to the same
      // id; only the declaration carries the class's own marker.
      for ( var i = 0 ; i < entry.models.length ; i++ ) {
        var m = entry.models[i];
        if ( ! m.refines && this.rawModelParser_.getClassId(m) === classId ) return m;
      }
      return null;
    },

    function invalidate(classId) {
      /** Clear cache for a class and dependents. */
      delete this.cache_[classId];
      delete this.cache_.propertyTypes;
      delete this.cache_.interfaceIds;
      delete this.cache_.javaOnly;
      delete this.cache_.completionUsage;

      // A save can add or drop a class under any target of the reverse maps.
      delete this.cache_.reverseMaps;
      this.invalidateSymbolIndex_();
    },

    function invalidateAll() {
      /** Clear all caches. */
      this.cache_ = {};
      this.refreshDeclarations();
    },

    function invalidateJrlUsageIndex(savedPath) {
      /** A journal save changes journal references but re-registers no
          classes, so reindexFile calls this instead of the full
          invalidateSymbolIndex_ drop — the class-keyed indexes stay warm.
          A services.jrl additionally feeds the string-usage index (its
          CSpec entries are read through JrlLoader in
          buildStringUsageIndex_), so that index drops with it. */
      this.jrlUsageIndex_ = null;
      if ( savedPath && /(^|[\/\\])services\.jrl$/.test(savedPath) ) {
        this.stringUsageIndex_ = null;
        this.symbolIndex_      = null;   // service names are symbols
      }
    },

    function buildFileIndex() {
      /**
       * Build class ID → { path, flags } mapping by walking ALL POMs
       * recursively, including flag-filtered projects (test, swift, node).
       *
       * This gives the LSP complete knowledge of every class in the
       * codebase. The flags metadata lets the analyzer decide which
       * files to actually scan based on the user's active flags.
       *
       * fileIndex_ = {
       *   'foam.core.test.Test': { path: '/.../Test.js', flags: ['js', 'test'] },
       *   'foam.u2.Element':     { path: '/.../Element2.js', flags: ['web'] }
       * }
       */
      // The disk caches' source hash, taken at boot (sourceKey_).
      this.sourceKey_();
      this.fileIndex_ = {};
      this.libIndex_ = {};
      this.refinementIndex_ = {};
      this.refinedBy_ = {};
      this.pomProjectFlags_ = {};
      this.pathIndex_ = {};
      this.pomFiles_ = {};
      var path_ = require('path');
      var fs_ = require('fs');

      var poms = foam.poms || [];
      var walk = function() {
        // Walk loaded POMs first (these are already in foam.poms)
        for ( var p = 0 ; p < poms.length ; p++ ) {
          this.indexPomFiles_(poms[p], path_, fs_);
        }

        // Now walk flag-filtered sub-projects that were skipped during boot.
        // Re-read each POM's projects array and follow test/node/swift POMs.
        var visited = {};
        for ( var p = 0 ; p < poms.length ; p++ ) {
          this.walkSkippedProjects_(poms[p], path_, fs_, visited);
        }
      }.bind(this);

      // A cold file-model cache means evaling ~4000 files one by one. A first
      // walk that only lists the files lets workers eval them in parallel.
      var disk = this.diskCache_('file-models');
      if ( disk && disk.dirty && ! process.env.FOAM_LSP_NO_WORKERS ) {
        this.collectedFiles_ = [];
        walk();
        var listed = this.collectedFiles_;
        this.collectedFiles_ = null;
        var job = this.startJob_('models', disk.missing(listed), {});
        var got = job && this.waitJob_(job);
        if ( got ) {
          disk.merge(got);
          this.fileModelEvals_ = ( this.fileModelEvals_ || 0 ) + Object.keys(got).length;
        }
        this.fileIndex_ = {}; this.libIndex_ = {}; this.refinementIndex_ = {};
        this.refinedBy_ = {}; this.pomProjectFlags_ = {}; this.pathIndex_ = {};
      }
      walk();
      this.saveDiskCaches_();
    },

    function indexPomFiles_(pom, path_, fs_) {
      /** Index all files from a POM, storing flag metadata + pom location per class. */
      var location = pom.location || '';
      var pomFile  = pom.path ? path_.resolve(pom.path) : path_.resolve(location, 'pom.js');
      var files = pom.files || [];

      for ( var f = 0 ; f < files.length ; f++ ) {
        var file = files[f];
        // A stray comma in a pom's files list leaves a hole: foam3's
        // src/pom.js has one between PhysicalCircle and lib/net. The build
        // skips it, so the index must too, or boot dies before the server
        // starts and the editor sees the process exit.
        if ( ! file || ! file.name ) continue;
        var filePath = path_.resolve(location, file.name + '.js');
        var fileFlags = this.pomFileFlags_(file, pomFile);

        this.indexFileClasses_(filePath, fileFlags, pomFile, file.name, fs_);
      }
    },

    function splitFlags_(raw) {
      /** 'js&test|java&test' → ['js', 'test', 'java', 'test']; '' → [].
       *  A loaded pom hands its entry flags over as an array already, and
       *  stringifying that joins on a comma — one flag named 'js,java'
       *  rather than two — so the array form is rejoined, not stringified. */
      if ( ! raw ) return [];
      if ( Array.isArray(raw) ) raw = raw.join('|');
      return String(raw).split('|').map(function(s) {
        return s.split('&');
      }).reduce(function(a, b) { return a.concat(b); }, []);
    },

    function checkRawFlags_(raw) {
      /** foam.checkFlags for flags as a pom declares them. */
      return ! raw || foam.checkFlags(foam.adaptFlags(raw));
    },

    function indexEntry_(filePath, line, flags, pomFile, pomEntryName) {
      /** One file-index row, and the path→row entry that answers
       *  findOwnerEntry_ — written together so a row can never exist
       *  under one and not the other. Classes sharing a file share a
       *  path, and every caller of findOwnerEntry_ reads only the
       *  file-level fields, so the first row wins. */
      var entry = {
        path:         filePath,
        line:         line,
        flags:        flags,
        pomFile:      pomFile,
        pomEntryName: pomEntryName
      };
      if ( ! this.pathIndex_ ) this.pathIndex_ = {};
      this.pathIndex_[filePath] = this.pathIndex_[filePath] || entry;
      return entry;
    },

    function pomFileFlags_(file, pomFile) {
      /** A file entry's own flags plus the flags its pom carries as a
       *  sub-project of its parent. `['js']` for an entry that declares
       *  none, the build's default. */
      var flags   = file.flags ? this.splitFlags_(file.flags) : ['js'];
      var project = this.pomProjectFlags_ && this.pomProjectFlags_[pomFile];
      var all = project && project.length ? flags.concat(project) : flags;
      // Whether the boot takes the file: the split list no longer says that 'js&test' needs both.
      all.loads = this.checkRawFlags_(file.flags) && ( ! project || project.loads !== false );
      return all;
    },

    function indexFileClasses_(filePath, fileFlags, pomFile, pomEntryName, fs_) {
      /**
       * Read a file and index every foam.CLASS/ENUM/INTERFACE/RELATIONSHIP/LIB
       * found, using eval-intercept via FileModelCache. Eval is the runtime's
       * own understanding of these calls and is strictly more correct than
       * regex: it captures RELATIONSHIPs (synthesized names), skips false
       * positives like `{name: 'properties'}` in inner objects, and surfaces
       * the refinement's own identity plus its target.
       *
       * Cost: roughly +200ms over regex at boot for 4000+ files — negligible
       * compared to the overall LSP boot time.
       */
      try {
        if ( ! fs_.existsSync(filePath) ) return;
        if ( this.collectedFiles_ ) { this.collectedFiles_.push(filePath); return; }
        if ( ! this.pomFiles_ ) this.pomFiles_ = {};
        this.pomFiles_[filePath] = { flags: fileFlags, pomFile: pomFile, pomEntryName: pomEntryName };
        if ( ! this.libIndex_ ) this.libIndex_ = {};
        var models = this.fileModelSummary_(filePath, fs_);
        if ( ! this.refinementIndex_ ) this.refinementIndex_ = {};
        // The first row THIS pass writes owns the path. Without the drop the
        // boot row answers findOwnerEntry_ forever, so a pom save that
        // changes an entry's flags is undone by the next save of the file.
        //
        // The same goes for the file's refinement rows: they were pushed, never
        // replaced, so each save of a refining file added its rows again and
        // `getRefinements` counted one refinement three times after two saves.
        // Unconditional, not gated on pathIndex_: a file whose only models are
        // nameless refinements never gets a pathIndex_ row, and gating on it
        // let that file's count go 1 -> 2 -> 4.
        this.dropRefinementsFrom_(filePath);
        if ( this.pathIndex_ ) delete this.pathIndex_[filePath];
        if ( this.relationshipFiles_ ) delete this.relationshipFiles_[filePath];
        for ( var i = 0 ; i < models.length ; i++ ) {
          var m = models[i];

          if ( m.type_ === 'RELATIONSHIP' ) {
            var ends = this.relationshipFiles_ || ( this.relationshipFiles_ = {} );
            ( ends[filePath] || ( ends[filePath] = [] ) ).push(m.package + '.' + m.name);
          }

          if ( m.type_ === 'LIB' ) {
            if ( ! m.name ) continue;
            this.libIndex_[m.name] = {
              path:      filePath,
              line:      m.sourceLine_ || 0,
              methods:   m.methods,
              constants: m.constants
            };
            continue;
          }

          // A refinement's own `name:` is optional — `foam.CLASS({ refines:
          // 'x.Y', properties: [...] })` is legal, and the name guard used to
          // run before this, so a nameless one was dropped along with every
          // member it declares. Rare (two files across foam3 and the app repo)
          // but the guard was in the wrong place, not doing a job.
          if ( m.refines ) {
            // `refines: 'FObject'` must not file the short name as a class of its own.
            // Asked without a lookup, which would build the class here.
            var refines = this.classExists('foam.lang.' + m.refines) ? 'foam.lang.' + m.refines : m.refines;
            var next    = models[i + 1];
            var endLine = next && typeof next.sourceLine_ === 'number'
              ? next.sourceLine_ : Infinity;
            var refs = this.refinementIndex_[refines];
            if ( ! refs ) refs = this.refinementIndex_[refines] = [];
            if ( ! this.refinedBy_ ) this.refinedBy_ = {};
            ( this.refinedBy_[filePath] || ( this.refinedBy_[filePath] = [] ) ).push(refines);
            refs.push({ path: filePath, line: m.sourceLine_ || 0, endLine: endLine });

            // The refined class keeps its own file as its definition site;
            // this only fills in when nothing else claims the id.
            if ( ! this.fileIndex_[refines] ) {
              this.fileIndex_[refines] = this.indexEntry_(
                filePath, m.sourceLine_ || 0, fileFlags, pomFile, pomEntryName);
            }
          }

          if ( ! m.name ) continue;

          // Index the model's own identity (package + name).
          var ownId = m.package ? m.package + '.' + m.name : m.name;
          if ( ownId ) this.fileIndex_[ownId] = this.indexEntry_(
            filePath, m.sourceLine_ || 0, fileFlags, pomFile, pomEntryName);
          if ( ownId && ! m.refines ) {
            var declared = this.declaredIn_ || ( this.declaredIn_ = {} );
            ( declared[ownId] || ( declared[ownId] = {} ) )[filePath] = true;
          }
        }
      } catch ( e ) {
        require('./logError').logLspError('indexFileClasses ' + filePath, e);
      }
    },

    function fileModelSummary_(filePath, fs_) {
      /**
       * The fields buildFileIndex reads from a file's models, one row per model:
       * { type_, name, package, refines, sourceLine_, methods, constants } (the last two
       * for a LIB). Taken from the on-disk cache when it holds the file as it is now,
       * else from an eval of the file (FileModelCache.parseFileModels), which then
       * refreshes the cache. fileChanges_ counts the files read for the first time or
       * with another mtime or size than the last time, cached or not.
       */
      var disk   = this.diskCache_('file-models');
      var st     = fs_.statSync(filePath);
      var stamps = this.fileStamps_ || ( this.fileStamps_ = {} ), stamp = st.mtimeMs + ':' + st.size;
      if ( stamps[filePath] !== stamp ) {
        stamps[filePath]  = stamp;
        this.fileChanges_ = ( this.fileChanges_ || 0 ) + 1;
      }
      var hit  = disk && disk.get(filePath, st);
      if ( hit ) return hit;
      this.fileModelEvals_ = ( this.fileModelEvals_ || 0 ) + 1;
      var text = disk ? disk.read(filePath) : fs_.readFileSync(filePath, 'utf8');
      var rows = this.modelRows_(text), whole = this.isWhole_(text, rows);
      if ( ! whole ) rows = this.withUnreached_(text, rows);
      if ( disk ) disk.put(filePath, st, rows, whole);
      return rows;
    },

    function withUnreached_(text, rows) {
      /**
       * These rows and one for each refinement and relationship after the line the eval
       * stopped at, from the file's tree: a boot file (foam3 src/foam/lang/EndBoot.js)
       * throws before it refines Property.
       */
      var parsed = require('../lib/read/tree').parse(text), lines = new Set(rows.map(function(r) { return r.sourceLine_ || 0; }));
      // Appended, not sorted: the first row is the class a POM entry opens, and an eval may give a later one no line.
      return rows.concat(require('../lib/read/declarations').declarations(parsed.tree, text, parsed.broken).filter(function(d) {
        return ( d.refines || d.k === 'RELATIONSHIP' ) && ! lines.has(d.ln - 1);
      }).map(function(d) {
        var dot = d.id.lastIndexOf('.');
        return d.refines ? { type_: d.k, refines: d.refines, sourceLine_: d.ln - 1 } :
          { type_: d.k, package: d.id.slice(0, Math.max(0, dot)), name: d.id.slice(dot + 1), sourceLine_: d.ln - 1 };
      }));
    },

    function isWhole_(text, rows) {
      /**
       * Whether modelRows_ got a row for every model of the text. An eval that stops
       * early may do so for want of a class or function that another process has loaded.
       */
      return rows.length === foam.parse.lsp.FileClassifier.create().significantCalls(text).filter(function(c) {
        return c.name !== 'POM' && c.name !== 'SCRIPT';
      }).length;
    },

    function modelRows_(text) {
      /** The fileModelSummary_ rows for a file's text: an eval of it, one row per model. */
      var models = foam.parse.lsp.FileModelCache.create().parseFileModels(text);
      var rows = [];
      for ( var i = 0 ; i < models.length ; i++ ) {
        var m = models[i];
        var row = { type_: m.type_, name: m.name, package: m.package, refines: m.refines, sourceLine_: m.sourceLine_ };
        if ( m.type_ === 'LIB' ) {
          row.methods   = this.extractLIBMethodNames_(m.methods);
          row.constants = this.extractLIBConstantNames_(m.constants);
        }
        rows.push(row);
      }
      return rows;
    },

    function diskCache_(name, opt_keyMethod) {
      /**
       * An on-disk cache of one result per file, so a restart redoes only the
       * files that changed: <name>-<project hash>.json under FOAM_LSP_CACHE_DIR
       * (default ~/.cache/foam-lsp). Wholly invalid when the sources hashed at boot
       * (sourceKey_), or the strings the opt_keyMethod method returns, change.
       * get(file, st) answers the value put for the file while its mtime and
       * size match st; missing(files) lists the files get misses; merge(rows)
       * adds rows a harvest worker wrote; saveDiskCaches_ writes the changed
       * ones. Null when FOAM_LSP_NO_CACHE is set or the cache can't be set up.
       *
       * file-models rows depend on the file's text alone when the eval reached every
       * model (isWhole_), so in a git checkout (__foamLSPRepo__, bin/lsp-start.js) they
       * are keyed by blob sha in models-<repo>-<key>.json, one for all worktrees; the
       * key of an eval that stopped early ends in the project. The other caches depend
       * on the registry or are keyed by path, and stay per project.
       */
      var caches = this.diskCaches_ || ( this.diskCaches_ = {} );
      if ( caches[name] !== undefined ) return caches[name];
      caches[name] = null;
      if ( process.env.FOAM_LSP_NO_CACHE ) return null;
      try {
        var fs_ = require('fs'), crypto = require('crypto'), os = require('os'), path_ = require('path');
        var source = this.sourceKey_();
        if ( ! source ) return null;
        var h = crypto.createHash('sha1');
        h.update(source);
        ( opt_keyMethod ? this[opt_keyMethod]() : [] ).forEach(function(s) { h.update(s); });
        var key   = h.digest('hex');
        var roots = globalThis.__foamLSPRoots__ || {};
        var dir   = process.env.FOAM_LSP_CACHE_DIR || path_.join(os.homedir(), '.cache', 'foam-lsp');
        var sha12 = function(s) { return crypto.createHash('sha1').update(s).digest('hex').slice(0, 12); };
        var repo  = name === 'file-models' && globalThis.__foamLSPRepo__;
        // The key is in a shared file's name, so worktrees on different sources do not overwrite each other.
        var file  = path_.join(dir, repo ?
          'models-' + sha12(repo.id) + '-' + key.slice(0, 12) + '.json' :
          name + '-' + sha12(String(roots.project)) + '.json');
        var own   = ':' + sha12(String(roots.project));
        // What get() or read() read of the file asked for last: put() goes by these bytes, not by a second read.
        var last, shas = {};
        var blob = function(f) {
          var buf = fs_.readFileSync(f);
          return last = { buf: buf, sha: require('../lib/manifest').blobSha(buf) };
        };
        var cache = {
          files: {}, dirty: true, loaded: false,
          get: function(f, st) {
            if ( repo ) {
              last = null;
              // A daemon asks for every file at each connect: one untouched since is not read again.
              // During the boot the text store knows the sha without a read.
              var stamp = st.mtimeMs + ':' + st.ctimeMs + ':' + st.size, seen = shas[f];
              if ( ! seen || seen.stamp !== stamp ) seen = shas[f] = { stamp: stamp, sha: repo.sha && repo.sha(f) || blob(f).sha };
              return this.files[seen.sha] || this.files[seen.sha + own];
            }
            var hit = this.files[f];
            return hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size ? hit.value : undefined;
          },
          read: function(f) {
            return repo ? ( last || blob(f) ).buf.toString('utf8') : fs_.readFileSync(f, 'utf8');
          },
          put: function(f, st, value, opt_whole) {
            if ( repo ) this.files[last.sha + ( opt_whole ? '' : own )] = value;
            else this.files[f] = { mtimeMs: st.mtimeMs, size: st.size, value: value };
            this.dirty = true;
          },
          missing: function(files) {
            var self = this;
            return files.filter(function(f) {
              try { return self.get(f, fs_.statSync(f)) === undefined; } catch ( e ) { return false; }
            });
          },
          merge: function(rows) {
            for ( var f in rows ) {
              if ( repo ) this.files[rows[f].sha] = rows[f].value; else this.files[f] = rows[f];
              this.dirty = true;
            }
          },
          save: function() {
            if ( ! this.dirty ) return;
            try {
              fs_.mkdirSync(dir, { recursive: true });
              var tmp = file + '.' + process.pid + '.tmp';
              // Another worktree may have added to a shared file since it was read.
              if ( repo ) this.files = Object.assign({}, saved_(), this.files);
              fs_.writeFileSync(tmp, JSON.stringify({ key: key, files: this.files }), { mode: 0o600 });
              fs_.renameSync(tmp, file);
              this.dirty = false;
            } catch ( e ) {
              require('./logError').logLspError(name + ' cache write', e);
            }
          }
        };
        // The entries on disk under this key, or {}: a file cut off or gone is read as empty.
        var saved_ = function() {
          try {
            var saved = JSON.parse(fs_.readFileSync(file, 'utf8'));
            if ( saved.key === key ) return saved.files;
          } catch ( e ) {
            if ( e.code !== 'ENOENT' ) require('./logError').logLspError(name + ' cache read', e);
          }
          return null;
        };
        var found = saved_();
        if ( found ) { cache.files = found; cache.dirty = false; cache.loaded = true; }
        // The mtime says a shared file is in use, for a prune.
        if ( found && repo ) try { var now = new Date(); fs_.utimesSync(file, now, now); }
        catch ( e ) { require('./logError').logLspError(name + ' cache touch', e); }
        caches[name] = cache;
      } catch ( e ) {
        require('./logError').logLspError(name + ' cache setup', e);
      }
      return caches[name];
    },

    function saveDiskCaches_() {
      /** Write every on-disk cache a put changed. */
      for ( var name in this.diskCaches_ ) {
        if ( this.diskCaches_[name] ) this.diskCaches_[name].save();
      }
    },

    function getPomLocationForClass(classId) {
      /**
       * Return { pomFile, line, character } for the POM entry that registers
       * a class — `{ name: 'Foo', flags: ... }` inside the nearest pom.js.
       * Used by DefinitionHandler so go-to-definition on a class's own name
       * jumps to its POM entry instead of staying on the declaration site.
       */
      if ( ! this.fileIndex_ ) this.buildFileIndex();
      var entry = this.fileIndex_[classId];
      if ( ! entry || ! entry.pomFile || ! entry.pomEntryName ) return null;
      var loc = this.findPomEntryLocation_(entry.pomFile, entry.pomEntryName);
      if ( ! loc ) return null;
      return { pomFile: entry.pomFile, line: loc.line, character: loc.character };
    },

    function getClassForPomEntry(pomFile, entryName) {
      /**
       * Reverse: given a pom.js file path and a file-entry name (`name: 'Foo'`),
       * return the registered class id. Used by DefinitionHandler so
       * go-to-definition on a POM entry jumps to the class file.
       */
      if ( ! this.fileIndex_ ) this.buildFileIndex();
      var path_ = require('path');
      var pomDir = path_.dirname(pomFile);
      var expectedPath = path_.resolve(pomDir, entryName + '.js');
      for ( var id in this.fileIndex_ ) {
        var entry = this.fileIndex_[id];
        var p = typeof entry === 'string' ? entry : entry.path;
        if ( p === expectedPath ) return id;
      }
      return null;
    },

    function findPomEntryLocation_(pomFile, entryName) {
      // Find the line + column of the `name: 'entryName'` slot inside the
      // pom.js. Cached per pom file. The lookup goes through FoamClassGrammar
      // — same parser the LSP uses everywhere else — so we never re-invent
      // POM tokenisation with regex.
      if ( ! this.pomEntryLineCache_ ) this.pomEntryLineCache_ = {};
      var cache = this.pomEntryLineCache_[pomFile];
      if ( ! cache ) {
        try {
          var text = require('fs').readFileSync(pomFile, 'utf8');
          cache = this.collectPomNameAxiomPositions_(text);
        } catch (e) {
          cache = {};
        }
        this.pomEntryLineCache_[pomFile] = cache;
      }
      return cache[entryName] || null;
    },

    function collectPomNameAxiomPositions_(pomText) {
      // Walk the pom.js as a stream of axiom positions emitted by
      // FoamClassGrammar (the parser the rest of the LSP uses for hover /
      // completion / diagnostics). The grammar's pomFileName rule wraps
      // both quote styles in quotedAny() and emits a position-tagged msg
      // so collectAxiomPositions returns the file-entry name spans.
      var byName = Object.create(null);
      try {
        var grammar = this.getGrammar();
        var map     = grammar.collectAxiomPositions(pomText);
        var posMap  = map.pomFileName || {};
        for ( var name in posMap ) {
          var p = posMap[name];
          if ( byName[name] !== undefined ) continue;
          byName[name] = { line: p.line, character: p.col };
        }
      } catch (e) {
        // Grammar failed (mid-edit pom). Leave cache empty rather than
        // fall back — navigation just doesn't fire until the POM parses.
      }
      return byName;
    },

    function extractLIBMethodNames_(methodsArr) {
      /** Names from foam.LIB methods — supports bare functions and {name, code} objects. */
      if ( ! methodsArr || ! Array.isArray(methodsArr) ) return [];
      var names = [];
      for ( var i = 0 ; i < methodsArr.length ; i++ ) {
        var m = methodsArr[i];
        var name = '';
        if ( typeof m === 'function' ) {
          name = m.name || '';
        } else if ( m && typeof m === 'object' ) {
          name = m.name || (m.code && typeof m.code === 'function' ? m.code.name : '') || '';
        }
        if ( name ) names.push(name);
      }
      return names;
    },

    function extractLIBConstantNames_(constants) {
      /** Names from foam.LIB constants — array of {name, ...} or plain object map. */
      if ( ! constants ) return [];
      if ( Array.isArray(constants) ) {
        var names = [];
        for ( var i = 0 ; i < constants.length ; i++ ) {
          var c = constants[i];
          if ( c && c.name ) names.push(c.name);
        }
        return names;
      }
      if ( typeof constants === 'object' ) return Object.keys(constants);
      return [];
    },

    function walkSkippedProjects_(pom, path_, fs_, visited) {
      /**
       * Re-read a POM file from disk to find projects that were skipped
       * during boot (e.g., test/pom with flags: 'test'). Walk them
       * recursively to index their files too.
       *
       * Uses a minimal foam.POM interceptor via eval to capture the
       * projects/files arrays as real JS objects — this handles nested
       * metadata, computed flags, and template literals correctly.
       */
      var pomPath = pom.path;
      if ( ! pomPath || visited[pomPath] ) return;
      visited[pomPath] = true;

      try {
        var content = fs_.readFileSync(pomPath, 'utf8');
        var location = pom.location || path_.dirname(pomPath);
        var projects = this.parsePomProjects_(content);
        if ( ! projects ) return;

        for ( var p = 0 ; p < projects.length ; p++ ) {
          var proj = projects[p];
          var projName  = typeof proj === 'string' ? proj : (proj && proj.name) || '';
          var projFlags = (proj && typeof proj === 'object' && proj.flags) || '';
          if ( ! projName ) continue;

          var projPomPath = path_.resolve(location, projName + '.js');
          // Only the PARENT pom knows a sub-project's flags, and reindexPath
          // is handed the sub-pom alone — remember them here, keyed by the
          // sub-pom's path, so a save of it rebuilds the same flag set.
          if ( ! this.pomProjectFlags_ ) this.pomProjectFlags_ = {};
          var split = this.pomProjectFlags_[projPomPath] = this.splitFlags_(projFlags);
          split.loads = this.checkRawFlags_(projFlags);
          var alreadyLoaded = foam.poms.some(function(p) { return p.path === projPomPath; });
          if ( alreadyLoaded ) continue;
          if ( ! fs_.existsSync(projPomPath) ) continue;

          try {
            var projContent = fs_.readFileSync(projPomPath, 'utf8');
            var projLocation = path_.dirname(projPomPath);
            var projFiles = this.parsePomFiles_(projContent);

            if ( projFiles ) {
              for ( var f = 0 ; f < projFiles.length ; f++ ) {
                var file = projFiles[f];
                if ( ! file || ! file.name ) continue;
                var fileFlags = this.pomFileFlags_(file, projPomPath);

                var filePath = path_.resolve(projLocation, file.name + '.js');
                this.indexFileClasses_(filePath, fileFlags, projPomPath, file.name, fs_);
              }
            }

            var subPom = { path: projPomPath, location: projLocation };
            this.walkSkippedProjects_(subPom, path_, fs_, visited);
          } catch (e) {
            require('./logError').logLspError('POM sub-project walk ' + (projPomPath || ''), e);
          }
        }
      } catch (e) {
        require('./logError').logLspError('POM walk', e);
      }
    },

    function parsePomProjects_(content) {
      /**
       * Eval the POM text with a minimal foam.POM interceptor to capture the
       * projects array as a real JS object. Eval is complete and safe over
       * arbitrary POM contents — no regex needed for well-formed POMs.
       */
      var captured = null;
      try {
        var ctx = { foam: { POM: function(m) { captured = m.projects || null; } } };
        with ( ctx ) { eval(content); }
      } catch ( e ) {
        require('./logError').logLspError('POM eval (projects)', e);
      }
      return captured;
    },

    function parsePomFiles_(content) {
      /**
       * Eval the POM text with a minimal foam.POM interceptor to capture the
       * files array as real JS objects.
       */
      var captured = null;
      try {
        var ctx = { foam: { POM: function(m) { captured = m.files || null; } } };
        with ( ctx ) { eval(content); }
      } catch ( e ) {
        require('./logError').logLspError('POM eval (files)', e);
      }
      return captured;
    },

    function getIndexedClassIds() {
      /** Every class id the POM file index holds: loaded here or not (test and other flagged classes). */
      if ( ! this.fileIndex_ ) this.buildFileIndex();
      return Object.keys(this.fileIndex_);
    },

    function getFilePath(classId) {
      if ( ! this.fileIndex_ ) this.buildFileIndex();
      var entry = this.fileIndex_[classId];
      return entry ? entry.path : null;
    },

    function getClassLine(classId) {
      /** 0-based line of a class's foam.CLASS/ENUM/INTERFACE call, captured
       *  from FileModelCache sourceLine_ at index-build time. 0 if unknown. */
      if ( ! this.fileIndex_ ) this.buildFileIndex();
      var entry = this.fileIndex_[classId];
      if ( entry ) return entry.line || 0;
      var found = this.declaredClass(classId);
      return found ? found.row.ln - 1 : 0;
    },

    function getFilePosMap_(filePath) {
      /**
       * filePath → grammar.collectAxiomPositions(content), cached per file.
       * One grammar parse yields accurate positions for every axiom (property,
       * method, value, classRef, ...). Reused by getSymbolPosition so resolving
       * many members of one class costs a single parse.
       *
       * Cache entries carry the file's mtime: an entry is reused only while the
       * file is unchanged on disk. invalidateSymbolIndex_ drops the cache on
       * save/reindex, but the mtime guard also catches external edits (git
       * checkout, other tools) that never trigger a reindex — important when an
       * agent traces a repo changing underneath it.
       */
      if ( ! filePath ) return null;
      if ( ! this.filePosCache_ ) this.filePosCache_ = {};

      var fs_ = require('fs');
      var mtime;
      try { mtime = fs_.statSync(filePath).mtimeMs; }
      catch ( e ) { return null; }

      var entry = this.filePosCache_[filePath];
      if ( entry && entry.mtimeMs === mtime ) return entry.posMap;

      var map = null;
      var failed = false;
      try {
        var content = fs_.readFileSync(filePath, 'utf8');
        if ( content.length <= 2 * 1024 * 1024 ) {
          map = this.getGrammar().collectAxiomPositions(content);
        }
      } catch ( e ) {
        failed = true;
        require('./logError').logLspError('grammar position parse ' + filePath, e);
      }
      // A failed parse is transient state, not a fact about the file: caching
      // null against mtime would pin every member of this file to line 0
      // until the next edit. Oversized files DO cache null — that skip is
      // deliberate and permanent for the mtime.
      if ( ! failed ) this.filePosCache_[filePath] = { mtimeMs: mtime, posMap: map };
      return map;
    },

    function usageNames_(filePath, kinds) {
      /**
       * { kind: [names] } for the usage-index kinds of one file: from the
       * on-disk cache when the file is unchanged, else from a grammar parse
       * (getFilePosMap_), which then refreshes the cache. Null when the file
       * can't be read or parsed.
       */
      var disk = this.diskCache_('usage-names', 'usageCacheKey_');
      var st;
      try { st = require('fs').statSync(filePath); } catch ( e ) { return null; }
      var hit = disk && disk.get(filePath, st);
      if ( hit ) return hit;
      var posMap = this.getFilePosMap_(filePath);
      if ( ! posMap ) return null;
      var names = {};
      for ( var k = 0 ; k < kinds.length ; k++ ) names[kinds[k]] = Object.keys(posMap[kinds[k]] || {});
      if ( disk ) disk.put(filePath, st, names);
      return names;
    },

    function usageFileClasses_() {
      /** { fileToClasses: { path: [classId] }, fileless: [classId] } over every registered class. */
      var fileToClasses = {};
      var fileless      = [];
      var ids           = this.getAllClassIds();
      for ( var i = 0 ; i < ids.length ; i++ ) {
        var p = this.getFilePath(ids[i]);
        if ( p ) ( fileToClasses[p] || (fileToClasses[p] = []) ).push(ids[i]);
        else fileless.push(ids[i]);
      }
      return { fileToClasses: fileToClasses, fileless: fileless };
    },

    function startHarvest_() {
      /**
       * Starts, without waiting, a parallel parse of the files the on-disk usage
       * cache lacks, when enough are missing to be worth it (a cold start: ~3000
       * files, ~20 s parsed one by one). waitHarvest_ merges the result.
       * Returns true when a harvest is running. Nothing starts when the cache is
       * warm or off, FOAM_LSP_NO_WORKERS is set, or an earlier harvest returned
       * nothing or was killed at its deadline (its wait would block the LSP a
       * second time). In a daemon that holds for every later session too.
       */
      if ( this.harvest_ ) return true;
      if ( this.harvestFailed_ ) return false;
      var disk = this.diskCache_('usage-names', 'usageCacheKey_');
      if ( ! disk ) return false;
      var missing = disk.missing(Object.keys(this.usageFileClasses_().fileToClasses));
      this.harvest_ = this.startJob_('usage', missing, {
        kinds: this.USAGE_GRAMMAR_KINDS, classIds: this.getAllClassIds(),
        propTypes: this.getPropertyTypes(), slotNames: this.getClassTypedPropertyNames()
      });
      return !! this.harvest_;
    },

    function harvestDone_() {
      /** Whether the running harvest has written its result file, or stopped without one. */
      return !! this.harvest_ && ( require('fs').existsSync(this.harvest_.out) || this.jobEnded_(this.harvest_) );
    },

    function jobEnded_(job) {
      /** Whether a startJob_ job's process has exited or run past two minutes. */
      return job.child.exitCode !== null || job.child.signalCode !== null || Date.now() - job.startedAt >= 120000;
    },

    function waitHarvest_() {
      /** Merges a running harvest's result into the on-disk usage cache, waiting for it. */
      var job = this.harvest_;
      if ( ! job ) return;
      this.harvest_ = null;
      var got = this.waitJob_(job);
      // A job that was killed or came back empty is not started again: its wait would block the LSP once more.
      if ( job.killed || ! got || ! Object.keys(got).length ) this.harvestFailed_ = true;
      else this.diskCache_('usage-names', 'usageCacheKey_').loaded = true;
      if ( got ) this.diskCache_('usage-names', 'usageCacheKey_').merge(got);
    },

    function sourceChanged_() {
      /** Why this checkout no longer matches the code the LSP booted on (a branch switch), or null when it does. */
      try {
        return require('./sourceHash')(globalThis.__foamLSPRoots__.foam3) === this.sourceKey_() ? null :
          'the LSP or foam3 parse sources changed since the LSP started';
      } catch ( e ) {
        return e.message;
      }
    },

    function startJob_(mode, files, extra) {
      /**
       * Starts bin/harvest.js on `files` and returns { dir, out, child, startedAt },
       * or null when there are too few files to be worth it (under 200), workers are
       * off (FOAM_LSP_NO_WORKERS), the checkout changed since the LSP booted
       * (sourceChanged_) or the start fails. The script forks workers that
       * each boot foam3's core and the LSP grammar (no project models), and parse
       * their share in the manner `mode` names: 'usage' (the usage index's name
       * lists) or 'models' (fileModelSummary_ rows).
       */
      if ( process.env.FOAM_LSP_NO_WORKERS || files.length < 200 ) return null;
      // After a branch switch the worker would load other code than this LSP runs, and its rows would be cached under this LSP's key.
      var changed = this.sourceChanged_();
      if ( changed ) {
        require('./logError').logLspError('harvest ' + mode, changed + '; the LSP parses the files itself');
        return null;
      }
      var fs_ = require('fs'), os = require('os'), path_ = require('path');
      var dir = fs_.mkdtempSync(path_.join(os.tmpdir(), 'foam-lsp-harvest-'));
      try {
        var params = path_.join(dir, 'params.json');
        var out    = path_.join(dir, 'out.json');
        fs_.writeFileSync(params, JSON.stringify(Object.assign({
          mode: mode, roots: globalThis.__foamLSPRoots__, files: files, out: out,
          workers: Math.min(8, Math.max(2, os.cpus().length - 2))
        }, extra)));
        var child = require('child_process').spawn(process.execPath,
          [ path_.join(__dirname, '..', 'bin', 'harvest.js'), params ], { stdio: [ 'ignore', 'ignore', 'ignore', 'ipc' ] });
        child.on('error', function(e) { require('./logError').logLspError('harvest ' + mode, e); });
        // A failed spawn has no pid (and no channel); its 'error' event comes too late for a caller that waits at once.
        if ( ! child.pid ) throw new Error('could not start ' + process.execPath);
        // The ipc channel closing tells a running job that the LSP exited; a job that already wrote its result is gone, so process.exit drops the folder.
        var drop = function() { fs_.rmSync(dir, { recursive: true, force: true }); };
        process.once('exit', drop);
        return { mode: mode, dir: dir, out: out, child: child, startedAt: Date.now(), drop: drop };
      } catch ( e ) {
        fs_.rmSync(dir, { recursive: true, force: true });
        require('./logError').logLspError('harvest start', e);
        return null;
      }
    },

    function waitJob_(job) {
      /**
       * The result object of a startJob_ job, or null. Waits for the result file
       * with the event loop blocked, as the sequential parse it replaces would
       * have blocked it. Past two minutes the job is killed (job.killed) and
       * answers the rows it finished; the caller parses what is left itself.
       * Null when there is no result, or when the checkout changed since the LSP
       * booted (sourceChanged_), whose rows would come from other code.
       */
      var fs_ = require('fs');
      var logLspError = require('./logError').logLspError;
      var nap = new Int32Array(new SharedArrayBuffer(4));
      try {
        while ( ! fs_.existsSync(job.out) && ! this.jobEnded_(job) ) Atomics.wait(nap, 0, 0, 50);
        if ( ! fs_.existsSync(job.out) && job.child.exitCode === null && job.child.signalCode === null ) {
          job.child.kill();
          job.killed = true;
          // The job writes its result on SIGTERM (the rows done so far); removing the folder meanwhile would fail.
          var killedAt = Date.now();
          while ( ! fs_.existsSync(job.out) && Date.now() - killedAt < 1000 ) Atomics.wait(nap, 0, 0, 20);
        }
        if ( ! fs_.existsSync(job.out) ) {
          logLspError('harvest ' + job.mode, 'no result after ' + ( Date.now() - job.startedAt ) + ' ms; the LSP parses every file itself');
          return null;
        }
        if ( process.env.FOAM_LSP_TIMING ) {
          if ( fs_.existsSync(job.out + '.log' ) ) console.error('[LSP] [timing] harvest ' + fs_.readFileSync(job.out + '.log', 'utf8').replace(/\n/g, ' ; '));
        }
        var got = JSON.parse(fs_.readFileSync(job.out, 'utf8'));
        if ( got.skipped || got.failed.length ) {
          logLspError('harvest ' + job.mode, got.skipped + ' files skipped; ' + ( got.failed.join('; ') || 'no worker failed' ) + '; the LSP parses those files itself');
        }
        // The sources can change while the workers boot, after startJob_ checked them.
        var changed = this.sourceChanged_();
        if ( changed ) {
          logLspError('harvest ' + job.mode, changed + '; its rows are dropped and the LSP parses the files itself');
          return null;
        }
        return got.results;
      } catch ( e ) {
        logLspError('harvest read', e);
        return null;
      } finally {
        try {
          fs_.rmSync(job.dir, { recursive: true, force: true });
          if ( job.drop ) process.removeListener('exit', job.drop);
        } catch ( e ) {
          logLspError('harvest cleanup', e);
        }
      }
    },

    function usageCacheKey_() {
      /**
       * The extra key of the usage caches: what a file harvests can depend on
       * the registry's class ids (scanJrlClassRefs keeps only registered ones),
       * so a new class can change the harvest of an UNCHANGED file.
       */
      return [
        this.getAllClassIds().slice().sort().join('\n'),
        this.getClassTypedPropertyNames().slice().sort().join('\n')
      ];
    },

    function sourceKey_() {
      /**
       * The source part of the disk cache key (src/sourceHash.js), taken once
       * by buildFileIndex at boot. Null, with a log line, when it differs from
       * the hash LSPMaker.init took before pmake loaded the sources: a file
       * changed during boot, so the loaded code may not match it, and the
       * cache stays off for the session.
       */
      if ( this.sourceKey__ !== undefined ) return this.sourceKey__;
      this.sourceKey__ = null;
      try {
        var key = require('./sourceHash')(globalThis.__foamLSPRoots__.foam3);
        if ( key !== globalThis.__foamLSPInitSourceHash__ ) throw new Error('LSP or foam3 parse sources changed while the LSP started');
        this.sourceKey__ = key;
      } catch ( e ) {
        require('./logError').logLspError('cache source key', e);
      }
      return this.sourceKey__;
    },

    function getSymbolPosition(classId, memberName, kind) {
      /**
       * { uri, line, character } for a class or one of its members. Member
       * lines come from the grammar position map (single parse per file);
       * the class line comes from getClassLine. Always returns a valid object
       * so handlers never special-case null — falls back to the class line.
       */
      var filePath = this.getFilePath(classId);
      var declared = this.getDeclaringFile(classId);
      var uri      = declared ? 'file://' + declared : '';
      var line     = this.getClassLine(classId);
      var character = 0;

      if ( memberName && filePath ) {
        var rec = this.sightingFor_(
          this.memberBucket_(this.getFilePosMap_(filePath), memberName, kind), filePath, classId);
        if ( rec ) {
          line = rec.line; character = rec.col || 0;
        } else {
          // Not in the class's own file. A member is just as often declared in
          // a refinement of the class, living in another file entirely —
          // User.twoFactorEnabled is declared in UserRefinements.js, not in
          // User.js. Falling back to the class line sent every one of those to
          // the top of the wrong file.
          var refPos = this.refinementMemberPosition_(classId, memberName, kind);
          if ( refPos ) return refPos;

          if ( kind === 6 ) {
            // Method absent from the .js model — resolve to its Java impl.
            var jp = this.getJavaMemberPosition_(classId, memberName);
            if ( jp ) return jp;
          }

          var cls     = this.getClass(classId);
          var definer = cls && ( kind === 6 || kind === 7 ) &&
            this.findDefiner(cls, memberName, kind === 6 ? 'methods' : 'properties');
          if ( definer && definer !== classId && this.getFilePath(definer) ) return this.getSymbolPosition(definer, memberName, kind);
        }
      }
      return { uri: uri, line: line, character: character };
    },

    function findDefiner(cls, name, list) {
      /**
       * Id of the class that declares `name` in its `list` ('methods' or
       * 'properties'), or null. A member taken from a mixin or an interface is
       * an own axiom of the class that takes it in, so `sourceCls_` and the own
       * axioms name the wrong class: the models are asked first.
       */
      var self = this;
      var type = list === 'methods' ? foam.lang.Method : foam.lang.Property;
      var declares = function(c) {
        return ( c.model_[list] || [] ).some(function(m) {
          return ( typeof m === 'string' ? m : m.name ) === name;
        });
      };
      var seen = {};
      var fromTraits = function(c) {
        var traits = [].concat(c.model_.mixins || [], c.model_.implements || []);
        for ( var i = 0 ; i < traits.length ; i++ ) {
          var t = self.getClass(traits[i].path || traits[i]);
          if ( ! t || seen[t.id] ) continue;
          seen[t.id] = true;
          var id = declares(t) ? t.id : fromTraits(t);
          if ( id ) return id;
        }
        return null;
      };
      var visited = {};
      while ( cls && ! visited[cls.id] ) {
        visited[cls.id] = true;
        var own = cls.getOwnAxiomsByClass(type);
        if ( own.some(function(a) { return a.name === name; }) ) {
          return declares(cls) ? cls.id : ( fromTraits(cls) || cls.id );
        }
        cls = cls.model_.extends ? this.getClass(cls.model_.extends) : null;
      }
      return null;
    },

    function sightingFor_(rec, filePath, classId) {
      /**
       * A position record holds a file's first member of a name and `also` the
       * later ones: the one inside `classId`'s own model, else the first.
       */
      if ( ! rec || ! rec.also ) return rec;
      var models;
      try {
        models = this.fileModelSummary_(filePath, require('fs'));
      } catch ( e ) {
        require('./logError').logLspError('sightingFor_ ' + filePath, e);
        return rec;
      }
      for ( var i = 0 ; i < models.length ; i++ ) {
        var m = models[i];
        if ( m.refines || ( m.package ? m.package + '.' : '' ) + m.name !== classId ) continue;
        var end = i + 1 < models.length ? models[i + 1].sourceLine_ : Infinity;
        return [ rec ].concat(rec.also).find(function(r) {
          return r.line >= m.sourceLine_ && r.line < end;
        }) || rec;
      }
      return rec;
    },

    function memberBucket_(posMap, memberName, kind) {
      /**
       * The position-map record for a member, or null. Bucket by LSP symbol
       * kind: 7=Property, 6=Method, 22=EnumMember, 24=Action/Listener — 24 is
       * not msg-tagged by the grammar, so it reads the method bucket.
       */
      if ( ! posMap ) return null;
      var bucket =
        kind === 7  ? posMap.property :
        kind === 22 ? posMap.value    :
        posMap.method;
      var rec = bucket && bucket[memberName];
      if ( ! rec && kind === 24 && posMap.method ) rec = posMap.method[memberName];
      return rec || null;
    },

    function dropRefinementsFrom_(filePath) {
      /** Remove every refinementIndex_ row that `filePath` contributed, ahead
       *  of that file being indexed again. refinedBy_ (path -> refined ids)
       *  names the rows to touch, so the call costs nothing for the ~4000
       *  files at boot that refine nothing. */
      var targets = this.refinedBy_ && this.refinedBy_[filePath];
      if ( ! targets ) return;
      delete this.refinedBy_[filePath];
      var idx = this.refinementIndex_ || {};
      for ( var i = 0 ; i < targets.length ; i++ ) {
        var rows = idx[targets[i]];
        if ( ! rows ) continue;
        rows = rows.filter(function(r) { return r.path !== filePath; });
        if ( rows.length ) idx[targets[i]] = rows; else delete idx[targets[i]];
      }
    },

    function getIndexedFiles() {
      /** Every .js file the poms name, loaded in this process or not, those with
       *  no model (a script, a foam.LIB) included. */
      if ( ! this.fileIndex_ ) this.buildFileIndex();
      return Object.keys(this.pomFiles_ || {});
    },

    function getRefinements(classId) {
      /**
       * Every refinement of `classId` the file index knows of, as
       * [ { path, line, endLine } ] — one row per refining model, so a file
       * that refines the class twice gives two. A copy; callers may filter it.
       * Built by the POM walk (refinementIndex_), so a refinement in a file no
       * POM names is not here.
       */
      if ( ! this.fileIndex_ ) this.buildFileIndex();
      var refs = this.refinementIndex_ && this.refinementIndex_[classId];
      return refs ? refs.slice() : [];
    },

    function relationshipFiles(id) {
      /** The files that may declare the relationship: its id adds the forward name to the name an eval gives it. */
      var files = this.relationshipFiles_ || {};
      return Object.keys(files).filter(function(f) {
        return files[f].some(function(own) { return own === id || id.indexOf(own.replace(/Relationship$/, '')) === 0; });
      });
    },

    function refinementMemberPosition_(classId, memberName, kind) {
      /**
       * { uri, line, character } of a member declared in a REFINEMENT of
       * `classId`, or null. Refinements are indexed by target at file-index
       * build time; each carries the line range of its own model.
       *
       * The range matters. A position map covers a whole file, and a
       * refinement usually shares its file with the class that motivated it —
       * ActionView.js holds both `ActionEnumRefinement` (refining
       * foam.lang.Action) and `ActionView` itself, and both declare
       * `buttonStyle`. Without the range check the first name-match in the
       * file wins, which is how you get an answer that is in the right file
       * and on the wrong line.
       */
      if ( ! this.fileIndex_ ) this.buildFileIndex();
      var refs = this.refinementIndex_ && this.refinementIndex_[classId];
      if ( ! refs || ! refs.length ) return null;

      for ( var i = 0 ; i < refs.length ; i++ ) {
        var r   = refs[i];
        var rec = this.memberBucket_(this.getFilePosMap_(r.path), memberName, kind);
        if ( ! rec ) continue;
        // A name declared once per refinement in the same file yields one
        // record plus its `also` siblings; only one of them is in this
        // refinement's range.
        var sightings = rec.also ? [ rec ].concat(rec.also) : [ rec ];
        for ( var s = 0 ; s < sightings.length ; s++ ) {
          var sr = sightings[s];
          if ( sr.line < r.line || sr.line >= r.endLine ) continue;
          return { uri: 'file://' + r.path, line: sr.line, character: sr.col || 0 };
        }
      }
      return null;
    },

    function getJavaMemberPosition_(classId, memberName) {
      /**
       * { uri, line, character } of a method implemented in a sibling .java
       * (no JS axiom), or null. Walks the inheritance chain so an inherited
       * Java method resolves to the declaring class's .java. Grammar-based
       * via JavaParser (scanJavaFile_); lines are 0-based.
       */
      var chain = this.getInheritanceChain(classId);
      for ( var c = 0 ; c < chain.length ; c++ ) {
        var entry  = this.fileIndex_ && this.fileIndex_[chain[c]];
        var jsPath = entry && ( typeof entry === 'string' ? entry : entry.path );
        if ( ! jsPath || ! jsPath.endsWith('.js') ) continue;
        var methods = this.scanJavaFile_(chain[c]);
        for ( var i = 0 ; i < methods.length ; i++ ) {
          if ( methods[i].name === memberName ) {
            return {
              uri:       'file://' + jsPath.slice(0, -3) + '.java',
              line:      methods[i].line || 0,
              character: 0
            };
          }
        }
      }
      return null;
    },

    function resolveSymbol(name) {
      /**
       * Name-addressed lookup for coding agents. Accepts:
       *   - a full class id            ("foam.u2.DetailView")
       *   - a short class name         ("DetailView")
       *   - Class.member               ("DetailView.data", "DAO.find")
       *   - FullId.member              ("foam.u2.DetailView.data")
       *   - a class only a hand-written .java file declares, by id or short name,
       *     or a member class by id (not its methods): the answer is the first such
       *     class, and its javaOnly lists all of them, since two packages may each
       *     have one of that name. The registry can say nothing more about it
       *   - a class this process did not load (a test build's), from its files
       *   - a refinement, by the full id of its own name: refines has the class it
       *     refines, which is the one the registry knows
       * Returns { classId, memberName?, uri, line, character, kind, all?, javaOnly?, refines? } or null.
       * `all` is there when several classes have the short name (and the member): one
       * such answer for each place, this one first, those only a .java file declares last.
       */
      if ( ! name ) return null;

      var self = this;
      var java = function(types) {
        return types.map(function(c) {
          return { classId: c.id, uri: 'file://' + c.file, line: c.line, character: 0, kind: c.kind };
        });
      };

      var ids = this.classIdsNamed_(name), memberName = null;
      var dot = name.lastIndexOf('.');
      if ( ! ids.length && dot > 0 ) {
        ids        = this.classIdsNamed_(name.substring(0, dot));
        memberName = name.substring(dot + 1);
      }

      var found = ids.map(function(id) { return self.symbolInfo_(id, memberName); }).filter(Boolean);
      var loaded  = found.filter(function(f) { return self.classExists(f.classId); });
      var written = found.filter(function(f) { return ! self.classExists(f.classId); });
      // Also for a `Model.Name` that is no member: a member class of the model's java has such an id.
      var javaOnly = loaded.length && dot !== -1 ? [] : java(this.findJavaOnlyTypes(name));

      // One answer for each place: ids may name a class twice, and two classes may inherit one member.
      var seen = {};
      var all  = loaded.concat(javaOnly, written).filter(function(f) {
        var at = f.uri + ':' + f.line;
        return seen[at] ? false : ( seen[at] = true );
      });
      var more = all.length > 1 ? { all: all } : {};
      if ( javaOnly.length && ! loaded.length ) return Object.assign({ javaOnly: javaOnly }, more, javaOnly[0]);
      if ( all.length ) return Object.assign(more, all[0]);
      // A refinement's own name: the class it refines is the one with members.
      var file = this.getFilePath(name);
      if ( ! file ) return null;
      var model = foam.USED[name] || foam.UNUSED[name];
      return { classId: name, uri: 'file://' + file, line: this.getClassLine(name), character: 0, kind: 5, refines: model && model.refines || this.refinedByName_(file, name) };
    },

    function refinedByName_(file, name) {
      /** What the refinement of this name in the file refines. */
      this.declarations_();
      var row = ( this.declFiles_[file] || [] ).find(function(r) { return r.refines && r.id === name; });
      return row && row.refines;
    },

    function getWorld() {
      return this.world_ || ( this.world_ = foam.parse.lsp.World.create({ index: this }) );
    },

    function symbolInfo_(classId, memberName) {
      /** resolveSymbol's answer for one class, or null when it has no such member. */
      var kind;
      // A class FOAM did not build: its members and their places are in its files.
      if ( memberName && ! this.getClass(classId) && this.declaredClass(classId) ) {
        var m = this.getWorld().member(classId, memberName);
        return m.state === 'yes' && this.MEMBER_SYMBOL_KINDS[m.kind] ? {
          classId: classId, memberName: memberName, uri: 'file://' + m.file.path,
          line: m.line, character: m.column, kind: this.MEMBER_SYMBOL_KINDS[m.kind]
        } : null;
      }
      if ( memberName ) {
        kind = this.memberKind_(classId, memberName);
        if ( ! kind ) return null;
      } else {
        kind = this.isInterface(classId) ? 11 :
          ( this.getClass(classId) && this.getClass(classId).VALUES ) ? 10 : 5;
      }

      var pos = this.getSymbolPosition(classId, memberName, kind);
      return {
        classId:    classId,
        memberName: memberName || undefined,
        uri:        pos.uri,
        line:       pos.line,
        character:  pos.character,
        kind:       kind
      };
    },

    function classIdsNamed_(name) {
      /**
       * The full ids of the classes a name may mean: one for a full id, every
       * class of that name for a short one. FOAM registers each foam.lang class
       * under its short name too ('FObject'), and the file index has no place
       * for that name, or the one of a refinement that writes it. So the id is
       * read from the class, and what FOAM means by the name comes first.
       */
      var ids = [];
      if ( this.classExists(name) ) ids.push(this.fullIdOf(name));
      if ( name.indexOf('.') !== -1 ) return ids.length || ! this.declaredClass(name) ? ids : [ name ];

      // The symbol index holds the members too, so ask for a class, interface or enum.
      this.buildSymbolIndex_().forEach(function(s) {
        if ( s.name === name && s.filePath && ( s.kind === 5 || s.kind === 11 || s.kind === 10 ) ) ids.push(s.classId);
      });
      return ids;
    },

    function memberKind_(classId, memberName) {
      /** LSP SymbolKind for a class member, or null if the class has no such
       *  property/method/action/listener/enum-value. */
      var cls = this.getClass(classId);
      if ( ! cls ) return null;
      try {
        var props = cls.getAxiomsByClass(foam.lang.Property);
        for ( var i = 0 ; i < props.length ; i++ ) if ( props[i].name === memberName ) return 7;
        var methods = cls.getAxiomsByClass(foam.lang.Method);
        for ( var i = 0 ; i < methods.length ; i++ ) if ( methods[i].name === memberName ) return 6;
        if ( foam.lang.Action ) {
          var actions = cls.getAxiomsByClass(foam.lang.Action);
          for ( var i = 0 ; i < actions.length ; i++ ) if ( actions[i].name === memberName ) return 24;
        }
        if ( foam.lang.Listener ) {
          var listeners = cls.getAxiomsByClass(foam.lang.Listener);
          for ( var i = 0 ; i < listeners.length ; i++ ) if ( listeners[i].name === memberName ) return 24;
        }
        if ( cls.VALUES ) {
          for ( var i = 0 ; i < cls.VALUES.length ; i++ ) if ( cls.VALUES[i].name === memberName ) return 22;
        }
      } catch ( e ) {}
      // Java-only methods: implemented in the sibling .java, no JS axiom.
      var jms = this.getJavaMethods(classId);
      for ( var k = 0 ; k < jms.length ; k++ ) if ( jms[k].name === memberName ) return 6;
      return null;
    },

    function getFileFlags(classId) {
      /** Returns the flags array for a class, or null if unknown. */
      if ( ! this.fileIndex_ ) this.buildFileIndex();
      var entry = this.fileIndex_[classId];
      return entry ? entry.flags : null;
    },

    function matchesActiveFlags(classId) {
      /** Check if a class's flags match the currently active FOAM flags. */
      var fileFlags = this.getFileFlags(classId);
      if ( ! fileFlags ) return false;
      // A file matches if any of its OR-clause flags are all satisfied
      return foam.checkFlags(foam.adaptFlags(fileFlags.join('|')));
    },

    function getAllPropertiesForFile(classId, fileText) {
      /**
       * Get ALL properties available on a class including:
       * 1. Own + inherited properties from the class hierarchy
       * 2. Properties from implements: interfaces (e.g., CreatedByAware)
       * 3. Properties from the refines: target class
       *
       * fileText: the raw file text — used via eval-intercept to read the
       * model's own implements and refines arrays directly. Falls back to
       * runtime-only when fileText isn't provided.
       */
      var propNames = Object.create(null);

      var props = this.getProperties(classId);
      for ( var i = 0 ; i < props.length ; i++ ) {
        propNames[props[i].name.toLowerCase()] = props[i];
      }

      if ( ! fileText ) return propNames;

      var models = [];
      try {
        models = foam.parse.lsp.FileModelCache.create().parseFileModels(fileText);
      } catch ( e ) { return propNames; }

      for ( var mi = 0 ; mi < models.length ; mi++ ) {
        var m = models[mi];
        var ownId = m.package ? m.package + '.' + m.name : m.name;
        if ( ownId !== classId && m.refines !== classId ) continue;

        var impls = m.implements || [];
        for ( var ii = 0 ; ii < impls.length ; ii++ ) {
          var ifaceId = typeof impls[ii] === 'string' ? impls[ii] : (impls[ii] && impls[ii].path);
          if ( ! ifaceId ) continue;
          var ifaceProps = this.getProperties(ifaceId);
          for ( var ip = 0 ; ip < ifaceProps.length ; ip++ ) {
            propNames[ifaceProps[ip].name.toLowerCase()] = ifaceProps[ip];
          }
        }
        if ( m.refines ) {
          var refProps = this.getProperties(m.refines);
          for ( var rp = 0 ; rp < refProps.length ; rp++ ) {
            propNames[refProps[rp].name.toLowerCase()] = refProps[rp];
          }
        }
      }

      return propNames;
    },

    function getOwnProperties(classId) {
      var cls = this.getClass(classId);
      if ( ! cls ) return [];
      return cls.getOwnAxiomsByClass(foam.lang.Property);
    },

    function getInheritedProperties(classId) {
      var cls = this.getClass(classId);
      if ( ! cls ) return [];
      var own = Object.create(null);
      var ownProps = cls.getOwnAxiomsByClass(foam.lang.Property);
      for ( var i = 0 ; i < ownProps.length ; i++ ) own[ownProps[i].name] = true;
      var allProps = cls.getAxiomsByClass(foam.lang.Property);
      var groups = {};
      for ( var i = 0 ; i < allProps.length ; i++ ) {
        var p = allProps[i];
        if ( own[p.name] ) continue;
        var source = this.findPropertySource_(cls, p.name);
        if ( ! groups[source] ) groups[source] = [];
        groups[source].push(p);
      }
      var result = [];
      for ( var className in groups ) {
        result.push({ className: className, properties: groups[className] });
      }
      return result;
    },

    function findPropertySource_(cls, propName) {
      var parent = cls.model_.extends ? this.getClass(cls.model_.extends) : null;
      while ( parent ) {
        var ownProps = parent.getOwnAxiomsByClass(foam.lang.Property);
        for ( var i = 0 ; i < ownProps.length ; i++ ) {
          if ( ownProps[i].name === propName ) return parent.id;
        }
        parent = parent.model_.extends ? this.getClass(parent.model_.extends) : null;
      }
      return 'foam.lang.FObject';
    },

    function getJavaImportMappings() {
      return {
        'foam.core.FObject':       'foam.lang.FObject',
        'foam.core.PropertyInfo':  'foam.lang.PropertyInfo',
        'foam.core.X':             'foam.lang.X',
        'foam.core.Serializable':  'foam.lang.Serializable',
        'foam.nanos.logger.Logger':       'foam.core.logger.Logger',
        'foam.nanos.auth.LifecycleState': 'foam.core.auth.LifecycleState',
        'foam.nanos.approval.ValidationException': 'foam.lang.ValidationException'
      };
    },

    function getPropertyJavaType(classId, propName) {
      var cls = this.getClass(classId);
      if ( ! cls ) return null;
      var prop = cls.getAxiomByName(propName);
      if ( ! prop ) return null;
      var typeMap = {
        'String': 'String', 'Int': 'int', 'Long': 'long', 'Float': 'float',
        'Double': 'double', 'Boolean': 'boolean', 'Date': 'java.util.Date',
        'DateTime': 'java.util.Date', 'DateTimeUTC': 'java.util.Date',
        'Enum': 'Enum', 'Object': 'Object', 'Array': 'Object[]',
        'FObjectProperty': prop.of || 'FObject', 'Reference': 'Object'
      };
      var propType = prop.cls_ && prop.cls_.model_ ? prop.cls_.model_.name : 'Property';
      return typeMap[propType] || 'Object';
    },

    function getLibFilePath(libName) {
      /** File path for a foam.LIB by name, or null if unknown. */
      if ( ! this.libIndex_ ) this.buildFileIndex();
      var entry = this.libIndex_[libName];
      return entry ? entry.path : null;
    },

    function getLibEntry(libName) {
      /** Full LIB entry { path, line, methods, constants } or null. */
      if ( ! this.libIndex_ ) this.buildFileIndex();
      return this.libIndex_[libName] || null;
    },

    function getLibMemberNames(libName) {
      /** Combined list of method + constant names for a LIB. */
      var entry = this.getLibEntry(libName);
      if ( ! entry ) return [];
      return (entry.methods || []).concat(entry.constants || []);
    },

    function getAllLibNames() {
      /** All indexed foam.LIB names, sorted. */
      if ( ! this.libIndex_ ) this.buildFileIndex();
      return Object.keys(this.libIndex_).sort();
    },

    function findLibByPrefix(prefix) {
      /** LIB names starting with `prefix` (e.g., 'foam.'). */
      var all = this.getAllLibNames();
      var out = [];
      for ( var i = 0 ; i < all.length ; i++ ) {
        if ( all[i].indexOf(prefix) === 0 ) out.push(all[i]);
      }
      return out;
    },

    function resolvePropertyTypeClassId(classId, propName) {
      /**
       * Resolve a property's type to a FOAM class ID for chain walking.
       * Returns the class ID if the property is an FObjectProperty with of:,
       * a Reference with of:, or an Enum with of:. Returns null otherwise.
       */
      var cls = this.getClass(classId);
      if ( ! cls ) return null;
      var prop = cls.getAxiomByName(propName);
      if ( ! prop ) return null;

      if ( prop.of ) {
        var ofId = typeof prop.of === 'string' ? prop.of :
                   (prop.of.id || prop.of.name || null);
        if ( ofId && this.classExists(ofId) ) return ofId;
      }

      return null;
    },

    // ----- Workspace symbol index -----------------------------------------
    //
    // Flat array of every class / property / method / action / listener /
    // enum-value in the workspace, lazy-built and cached. Lets
    // WorkspaceSymbolHandler answer "find by name" across all kinds, not
    // just class ids. Uses cls.getOwnAxiomsByClass — no rescan, no regex.

    function buildSymbolIndex_() {
      if ( this.symbolIndex_ ) return this.symbolIndex_;
      var out  = [];
      var ids  = this.getAllClassIds();
      var self = this;

      function push(name, kind, classId) {
        if ( ! name ) return;
        out.push({
          name:          name,
          kind:          kind,
          classId:       classId,
          containerName: classId,
          filePath:      self.getFilePath(classId)
        });
      }

      for ( var i = 0 ; i < ids.length ; i++ ) {
        var id  = ids[i];
        var cls = this.getClass(id);

        // Class itself (kind: 5=Class, 11=Interface, 10=Enum)
        var kind = 5;
        try {
          if ( this.isInterface(id) )                                kind = 11;
          else if ( cls && cls.VALUES && cls.VALUES.length >= 0 )    kind = 10;
        } catch (e) {}
        push(id.split('.').pop(), kind, id);
        // A relationship, a ProxyX or ClientX: only the declaration knows the place.
        var at = ! self.getFilePath(id) && this.declaredClass(id);
        if ( at ) Object.assign(out[out.length - 1], { filePath: at.file, line: at.row.ln - 1 });

        if ( ! cls ) continue;

        try {
          var props = cls.getOwnAxiomsByClass(foam.lang.Property);
          for ( var j = 0 ; j < props.length ; j++ ) push(props[j].name, 7, id);

          var methods = cls.getOwnAxiomsByClass(foam.lang.Method);
          for ( var j = 0 ; j < methods.length ; j++ ) push(methods[j].name, 6, id);

          if ( foam.lang.Action ) {
            var actions = cls.getOwnAxiomsByClass(foam.lang.Action);
            for ( var j = 0 ; j < actions.length ; j++ ) push(actions[j].name, 24, id);
          }
          if ( foam.lang.Listener ) {
            var listeners = cls.getOwnAxiomsByClass(foam.lang.Listener);
            for ( var j = 0 ; j < listeners.length ; j++ ) push(listeners[j].name, 24, id);
          }
          if ( cls.VALUES && cls.VALUES.length > 0 ) {
            for ( var j = 0 ; j < cls.VALUES.length ; j++ ) push(cls.VALUES[j].name, 22, id);
          }
        } catch (e) {
          // tolerate the occasional badly-shaped class without aborting the
          // whole index build
        }
      }

      this.pushDeclaredSymbols_(out);
      this.pushServiceSymbols_(out);

      this.symbolIndex_ = out;
      return out;
    },

    function pushDeclaredSymbols_(out) {
      /** The classes and members FOAM did not load, from their declarations. */
      var classes = this.declarations_().classes;
      var kinds = { p: 7, m: 6, a: 24, l: 24, v: 22 };
      Object.keys(classes).forEach(function(id) {
        // getAllClassIds has no id without a package.
        if ( id.indexOf('.') !== -1 && this.classExists(id) ) return;
        var d = classes[id][0], row = d.row;
        var push = function(name, kind, line) {
          out.push({ name: name, kind: kind, classId: id, containerName: id, filePath: d.file, line: line - 1 });
        };
        push(id.slice(id.lastIndexOf('.') + 1), row.k === 'INTERFACE' ? 11 : row.k === 'ENUM' ? 10 : 5, row.ln);
        Object.keys(kinds).forEach(function(k) {
          ( row[k] || [] ).forEach(function(e) { push(e[0], kinds[k], e[1]); });
        });
      }, this);
    },

    function pushServiceSymbols_(out) {
      /**
       * Registered services (`services.jrl` CSpec rows) as workspace symbols.
       *
       * A service name is not an axiom of any class, so nothing above finds
       * it: searching `localUserDAO` returned no symbol at all while
       * `services.jrl` registered it on line 409. They are the names an
       * `imports:` entry is written against, which makes them exactly the
       * kind of thing a symbol search is for.
       *
       * Kind 13 (Variable) — a service is a name in the context, not a type.
       * The entry carries its own file and line because there is no class to
       * resolve a position from.
       */
      var byName;
      try {
        if ( ! this.stringUsageIndex_ ) this.buildStringUsageIndex_();
        byName = this.stringUsageIndex_ && this.stringUsageIndex_.byName;
      } catch ( e ) { return; }
      if ( ! byName ) return;

      for ( var name in byName ) {
        var recs = byName[name];
        for ( var i = 0 ; i < recs.length ; i++ ) {
          var r = recs[i];
          if ( r.kind !== 'cspec' || ! r.file ) continue;
          out.push({
            name:          name,
            kind:          13,
            classId:       '',
            containerName: 'services.jrl',
            filePath:      r.file,
            line:          r.line || 0
          });
        }
      }
    },

    function searchSymbols(query, opts) {
      /**
       * Substring + ranking search over the workspace symbol index.
       *
       * @param query — case-insensitive substring. Empty string returns the
       *   first `limit` entries (caller asked for "all").
       * @param opts.limit         — default 500 (was 100 in the inline impl).
       * @param opts.kind          — optional LSP SymbolKind filter (5/6/7/...).
       * @param opts.packagePrefix — optional class-id prefix filter
       *   (e.g. "foam.u2." narrows to UI classes).
       *
       * Returns array of { name, kind, classId, filePath, containerName, score }.
       */
      opts = opts || {};
      var limit         = opts.limit || 500;
      var kindFilter    = opts.kind;
      var packagePrefix = opts.packagePrefix;
      var q             = (query || '').toLowerCase();

      // The java classes are asked for on each search, so an edit of a .java file shows with no reindex.
      var symbols = this.buildSymbolIndex_().concat(this.getJavaOnlyClasses().map(function(c) {
        return { name: c.name, kind: c.kind, classId: c.id, containerName: c.id, filePath: c.file, line: c.line };
      }));
      var scored  = [];

      for ( var i = 0 ; i < symbols.length ; i++ ) {
        var s = symbols[i];
        if ( ! s.filePath )                                      continue;
        if ( kindFilter    && s.kind !== kindFilter )            continue;
        // A service symbol has no class id, so a package filter cannot match
        // it — it is filtered out rather than crashing on an empty string.
        if ( packagePrefix && ( ! s.classId || s.classId.indexOf(packagePrefix) !== 0 ) ) continue;

        if ( ! q ) {
          scored.push({ s: s, score: 1 });
          continue;
        }

        var name = s.name.toLowerCase();
        var score = 0;

        if ( name === q )                       score = 1000;
        else if ( name.indexOf(q) === 0 )       score = 700 - (name.length - q.length);
        else if ( this.camelHumpMatch_(s.name, query) ) score = 500;
        else if ( name.indexOf(q) !== -1 )      score = 300 - name.indexOf(q);

        if ( score > 0 ) scored.push({ s: s, score: score });
      }

      scored.sort(function(a, b) {
        if ( b.score !== a.score ) return b.score - a.score;
        return a.s.name.length - b.s.name.length;
      });

      return scored.slice(0, limit).map(function(e) {
        return {
          name:          e.s.name,
          kind:          e.s.kind,
          classId:       e.s.classId,
          containerName: e.s.containerName,
          filePath:      e.s.filePath,
          // Carried through only when the entry brought one — a services.jrl
          // row has no class to resolve a position from later.
          line:          e.s.line,
          score:         e.score
        };
      });
    },

    function camelHumpMatch_(name, query) {
      // Each query character must match an uppercase letter (or first char) of
      // name in order. e.g. "FUC" matches "FileUploadConfig".
      if ( ! query ) return false;
      var humps = name.replace(/([a-z0-9])([A-Z])/g, '$1$2').split('')
        .map(function(h) { return h.charAt(0).toUpperCase(); }).join('');
      // Compare ignoring case: collapse query to upper to match generated humps
      var Q = query.toUpperCase();
      var j = 0;
      for ( var i = 0 ; i < humps.length && j < Q.length ; i++ ) {
        if ( humps[i] === Q[j] ) j++;
      }
      return j === Q.length;
    },

    function reregisterModels(models, filePath) {
      /** reregisterFiles for one file. */
      return this.reregisterFiles([ { models: models, filePath: filePath } ]);
    },

    function reregisterFiles(saves) {
      /**
       * Make the registry answer for the current text of these files ({ models,
       * filePath }): put their models in registeredModels_, then register them and
       * what was built from any of them again, once (rebuildDependents_). Each model
       * is tried alone, so one bad block does not skip the rest. Returns the ids
       * whose answer changed in these files: the ones registered and the ones dropped.
       */
      var asked = this.registeredModels_, keeps = this.lspRuns_(), files = this.fileIndex_ || {}, self = this;
      var touched = {}, gone = {}, ids = [], refined = [];
      var idOf = function(m) { return ( m.package ? m.package + '.' : '' ) + m.name; };
      this.noteUnbuilt_();
      // What the files declared before, kept current from one file to the next.
      var before = this.latestModels_();
      // By source file, so that each file looks at its own and not at all of them.
      var declared = {};
      var declare = function(id) {
        var source = before[id].source;
        if ( source ) ( declared[source] || ( declared[source] = [] ) ).push(id);
      };
      Object.keys(before).forEach(declare);
      // Two files can declare one id (foam.u2.Router): the one the boot took keeps winning while its
      // file has it, and the other is remembered for when it no longer does.
      var shadows = this.shadows_ || ( this.shadows_ = {} );
      var booted = this.bootSources_;
      if ( ! booted ) {
        booted = this.bootSources_ = {};
        for ( var b in before ) booted[b] = before[b].source;
      }
      var note = function(save) {
        var models = save.models, filePath = save.filePath, own = {};
        var saved = models.filter(function(m) { return m.name && ! /^(LIB|RELATIONSHIP)$/.test(m.type_); });
        saved.forEach(function(m) {
          m.id     = idOf(m);
          m.source = filePath;
          // A block can refine the class it is named after, which keeps the slot.
          if ( ! own[m.id] || ! m.refines ) own[m.id] = m;
          touched[m.refines || m.id] = true;
        });
        saved = saved.filter(function(m) {
          var old = before[m.id];
          if ( m.refines || ! old || old.refines || ! old.source || old.source === filePath || old.source !== booted[m.id] ||
               ! self.modelIn_(old.source, m.id) ) return true;
          shadows[m.id] = filePath;
          // The index took the saved file's line: read the kept file's again.
          self.reindexPath(old.source, 'class');
          delete own[m.id];
          delete touched[m.id];
          return false;
        });
        // A file that only partly parsed (mid-edit) says nothing about what it lacks,
        // and a class its code generated (a foam.SCRIPT) has its source but is not in
        // its text: a model read from text has a type_.
        ( declared[filePath] || [] ).slice().forEach(function(id) {
          var old = before[id], now = own[id];
          if ( ! old || old.source !== filePath || keeps(old.refines || id) || ( ! now && models.partial ) ) return;
          // The index keeps one path of an id that two files declare: declaredIn_ has both.
          var declares = ( files[id] && files[id].path === filePath ) || ( ( self.declaredIn_ || {} )[id] || {} )[filePath];
          if ( ! now && ! old.type_ && ! declares ) return;
          // The junction of a relationship in this file: its row is that of the block refining it.
          if ( ! now && ! old.type_ && saved.some(function(m) { return m.refines === id; }) ) return;
          if ( ! old.refines ) {
            var other = ! now && self.otherModel_(id, filePath);
            if ( other ) {
              asked[id] = other;
              self.reindexPath(other.source, 'class');
              touched[id] = true;
            }
            else if ( ! now || now.refines ) {
              gone[id] = touched[id] = true;
              delete before[id];
              self.forgetModel_(id, filePath);
            }
            return;
          }
          touched[old.refines] = true;
          // A target FOAM has not built applies this old model once it is, and FOAM has no way
          // to call that off: the new text goes into the same object, or nothing does.
          if ( ! foam.isDefined(old.refines) ) {
            Object.keys(old).forEach(function(k) { if ( ! /^(id|name|package|refines|order)$/.test(k) ) delete old[k]; });
            if ( now && now.refines === old.refines ) own[id] = Object.assign(old, now);
          }
          if ( ! now ) { delete before[id]; self.forgetModel_(id, filePath); }
        });
        Object.keys(own).forEach(function(id) {
          // An edit keeps its place among the refinements of its class; a new one goes last.
          own[id].order = ( before[id] || { order: Infinity } ).order;
          asked[id] = before[id] = own[id];
          declare(id);
          // Moved here from a file noted before this one.
          if ( ! own[id].refines ) delete gone[id];
        });
        models.forEach(function(m) {
          if ( ! m.name ) return;
          ids.push(idOf(m));
          self.invalidate(idOf(m));
        });
        saved.forEach(function(m) {
          if ( m.refines ) refined.push(m.refines);
          if ( ! keeps(m.refines || m.id) ) return;
          self.registerAgain_(m);
          self.build_(m.id);
        });
      };
      saves.forEach(function(save) {
        try { note(save); }
        catch ( e ) { require('./logError').logLspError('re-register ' + save.filePath, e); }
      });
      // What FOAM refused may have been missing what a save adds (the enum of a property, say).
      this.refused_().forEach(function(id) { touched[id] = true; });
      var rebuilt = this.rebuildDependents_(touched, gone);
      // For a reader that keeps what it derived from the live classes (FTypechecks).
      // A refinement changes the class it refines, so that one is logged too.
      this.registryLog_ = ( this.registryLog_ || [] ).concat(ids, refined, rebuilt);
      return ids.concat(Object.keys(gone));
    },

    function otherModel_(id, filePath) {
      /**
       * The class as another file declares it: one saved in this session (shadows_),
       * or one the index read with flags the boot loads.
       */
      var shadow = ( this.shadows_ || {} )[id], self = this;
      var paths = Object.keys(( this.declaredIn_ || {} )[id] || {}).filter(function(p) {
        var row = self.pathIndex_ && self.pathIndex_[p];
        return row && foam.checkFlags(foam.adaptFlags(row.flags.join('|')));
      });
      if ( shadow ) paths.unshift(shadow);
      for ( var i = 0 ; i < paths.length ; i++ ) {
        var model = paths[i] !== filePath && this.modelIn_(paths[i], id);
        if ( model ) return model;
      }
    },

    function latestModel_(id) {
      /**
       * The model of an id as its file has it now, also when FOAM refused it (then
       * it is in neither of FOAM's tables). Undefined for an id FOAM was never given.
       */
      return this.registeredModels_[id] || foam.UNUSED[id] || foam.USED[id];
    },

    function latestModels_() {
      /** Id → latestModel_, for every id. */
      return Object.assign({}, foam.USED, foam.UNUSED, this.registeredModels_);
    },

    function forgetModel_(id, filePath) {
      /** Drops the model of a class or refinement its file no longer has. */
      [ foam.USED, foam.UNUSED, this.registeredModels_ ].forEach(function(table) { delete table[id]; });
      var row = ( this.fileIndex_ || {} )[id];
      if ( row && row.path === filePath ) delete this.fileIndex_[id];
    },

    function build_(id) {
      /** The class, built now; null when FOAM refuses it. */
      try { return foam.maybeLookup(id); }
      catch ( e ) { require('./logError').logLspError('build ' + id, e); return null; }
    },

    function ownAxioms_(id) {
      /** The axioms that a built class adds to its parent's. */
      var cls = foam.__context__.__cache__[id];
      if ( ! cls || foam.Function.isInstance(cls) ) return [];   // not built: nothing installed yet
      // Not getOwnAxioms, which lists the inherited ones too: 0.1 ms a class, on 1,300 of them.
      return Object.keys(cls.axiomMap_).map(function(name) { return cls.axiomMap_[name]; });
    },

    function unrelay_(cls) {
      /**
       * A built class subscribes to its parent's installAxiom (Boot.js buildClass), so
       * the parent holds every copy ever built. FOAM keeps no handle to that
       * subscription: the listener that publishes on this class is the one.
       * Its inner classes and enums subscribed to their own parents the same way.
       */
      if ( ! cls || foam.Function.isInstance(cls) ) return;
      var self = this;
      Object.keys(cls.axiomMap_ || {}).forEach(function(name) {
        var a = cls.axiomMap_[name], id = a.cls_ && a.cls_.id;
        if ( id === 'foam.lang.InnerClass' || id === 'foam.lang.InnerEnum' ) self.unrelay_(cls[a.name]);
      });
      if ( ! Object.prototype.hasOwnProperty.call(cls, 'pubsub_') ) return;
      var parent = Object.getPrototypeOf(cls), list = parent.pubsub_ && parent.pubsub_.private_.listeners;
      var head = list && list.children && list.children.installAxiom, hit = false;
      if ( ! head ) return;
      var probe = cls.pubsub_.sub('lspProbe', function() { hit = true; });
      for ( var n = head.next ; n ; n = n.next ) {
        n.l(n.sub, 'lspProbe');
        if ( hit ) { n.sub.detach(); break; }
      }
      probe.detach();
    },

    function dropClass_(id) {
      /** Takes a class out of FOAM's registry, with the inner classes it registered; true if it had any. */
      var cache = foam.__context__.__cache__;
      var inner = this.ownAxioms_(id).filter(function(a) { return a.cls_ && a.cls_.id === 'foam.lang.InnerClass'; });
      this.unrelay_(cache[id]);
      inner.forEach(function(a) { delete cache[id + '.' + a.name]; });
      delete cache[id];
      return inner.length > 0;
    },

    function relationshipsOn_(id) {
      /** The relationship ends FOAM installed on a built class. */
      var out = [];
      this.ownAxioms_(id).forEach(function(r) {
        if ( r.sourceModel === id ) out.push({ id: id, relationship: r, done: 'sourceInitialized', init: 'initSource' });
        if ( r.targetModel === id ) out.push({ id: id, relationship: r, done: 'targetInitialized', init: 'initTarget' });
      });
      return out;
    },

    function registerAgain_(m) {
      /**
       * foam.CLASS / ENUM / INTERFACE for a model whose id may be registered already.
       * True if that took out inner classes, which are back once the class is built.
       */
      var had = false;
      // In neither of FOAM's tables after a build: FOAM refused it (refused_). Two files can
      // hold one refinement id (a move, saved one file at a time): the saved one stays the latest.
      if ( ! this.registeredModels_[m.id] ) this.registeredModels_[m.id] = m;
      delete foam.USED[m.id];
      // FOAM asserts on a second registration of an id.
      if ( ! m.refines ) had = this.dropClass_(m.id);
      try {
        // A custom type (foam.FSM) must go through its own function, which builds the class.
        ( foam[m.type_] || foam.CLASS )(m);
      } catch ( e ) {
        console.error('[LSP] re-register failed for ' + m.id + ': ' + e.message);
      }
      return had;
    },

    function freshEnums_(ids) {
      /**
       * Points every held value of these enums at the class registered now: FOAM refuses a value of
       * the class it replaced. Models it has not built hold such values, and so do the axioms of
       * built classes, which a subclass clones.
       */
      var cache = foam.__context__.__cache__, latest = this.latestModels_(), now = {}, self = this;
      var replaced = {};
      ids.forEach(function(id) { replaced[id] = true; });
      // An enum's own values may hold values of another, so its model is walked before it is built.
      var current = function(id) {
        if ( ! ( id in now ) ) {
          now[id] = null;
          walk(latest[id] || {}, 0);
          now[id] = self.build_(id);
        }
        return now[id];
      };
      var walk = function(o, depth) {
        for ( var k in o ) {
          var v = o[k];
          if ( ! v || typeof v !== 'object' || depth > 8 ) continue;
          if ( ! v.cls_ ) { walk(v, depth + 1); continue; }
          var cls = replaced[v.cls_.id] && current(v.cls_.id);
          if ( cls && cls !== v.cls_ && cls[v.name] ) o[k] = cls[v.name];
        }
      };
      ids.forEach(current);
      for ( var m in latest ) walk(latest[m], 0);
      for ( var c in cache ) {
        var map = ! foam.Function.isInstance(cache[c]) && cache[c].axiomMap_;
        for ( var name in map ) if ( Object.prototype.hasOwnProperty.call(map, name) && map[name].instance_ ) walk(map[name].instance_, 0);
      }
    },

    function lspRuns_() {
      /**
       * A predicate for the classes a rebuild must leave alone, since the LSP
       * itself runs on this registry: foam.lang, the LSP's own classes and every
       * class they extend or implement.
       */
      var kept = {}, self = this;
      var keep = function(id) {
        if ( ! id || kept[id] ) return;
        kept[id] = true;
        var m = foam.USED[id] || foam.UNUSED[id];
        if ( ! m ) return;
        keep(m.extends);
        // rebuildDependents_ logs a list that is none.
        self.list_(m.implements).forEach(function(i) { keep(i.path || i); });
      };
      Object.keys(foam.USED).forEach(function(id) {
        if ( id.indexOf('foam.parse.lsp.') === 0 ) keep(id);
      });
      return function(id) { return !! kept[id] || String(id).indexOf('foam.lang.') === 0; };
    },

    function rebuildDependents_(touched, gone) {
      /**
       * A built class is a copy: its subclasses and implementors hold what it had
       * when they were built, so does a class with a property of its type, and
       * building it again drops what `refines` blocks and relationships added.
       * So for every class in `touched` (by id) and everything that extends,
       * implements or types a property with one, transitively: register its
       * latest model again (FOAM builds it on the next lookup, parents first), then
       * its refinements and relationships. A class in `gone` is dropped. Returns the
       * ids rebuilt.
       * Classes lspRuns_ names are never rebuilt: a change to one reaches its
       * subclasses in a new process.
       */
      var keeps = this.lspRuns_(), self = this;
      var set = {}, queue = Object.keys(touched).filter(function(id) { return ! keeps(id); });
      var children = {};
      var add = function(parent, child) { if ( parent ) ( children[parent] || ( children[parent] = {} ) )[child] = true; };
      var addUses = function(m, child, outer) {
        add(m.extends, child);
        ( m.implements || [] ).forEach(function(i) { add(i.path || i, child); });
        ( m.mixins || [] ).forEach(function(x) { add(x, child); });
        // foam.lang is never rebuilt, and most properties are typed from it.
        var props = Array.isArray(m.properties) ? m.properties : [];
        for ( var k = 0 ; k < props.length ; k++ ) {
          var type = props[k] && props[k].class;
          if ( type && type.indexOf('.') > 0 && type.indexOf('foam.lang.') !== 0 ) add(type, child);
        }
        // An inner class is built with its outer class.
        if ( Array.isArray(m.classes) ) m.classes.forEach(function(c) {
          var inner = c.model || c, path = outer + '.' + inner.name;
          add(child, path);   // a class can extend Outer.Inner
          addUses(inner, child, path);
        });
      };
      var latest = this.latestModels_();
      // A saved file can hold a list that is none: that must not stop the other files.
      var logged = this.loggedBad_ || ( this.loggedBad_ = new WeakSet() );
      for ( var id in latest ) {
        var model = latest[id];
        try { addUses(model, model.refines || id, model.refines || id); }
        catch ( e ) {
          if ( ! logged.has(model) ) require('./logError').logLspError('uses of ' + id + ' in ' + model.source, e);
          logged.add(model);
        }
      }
      for ( var q = 0 ; q < queue.length ; q++ ) {
        var id = queue[q];
        if ( set[id] || keeps(id) ) continue;
        set[id] = true;
        for ( var child in children[id] ) queue.push(child);
      }

      var rebuilt = Object.keys(set), related = [], outers = [];
      var refinements = this.refinementsOf_(set, latest);
      // Only a built enum has values held elsewhere.
      var enums = rebuilt.filter(function(id) {
        var cls = foam.__context__.__cache__[id];
        return cls && ! foam.Function.isInstance(cls) && cls.VALUES;
      });
      // Registering a class drops its relationships, so they are noted first.
      rebuilt.forEach(function(id) { related.push.apply(related, self.relationshipsOn_(id)); });
      rebuilt.forEach(function(id) {
        if ( gone[id] ) self.dropClass_(id);
        else if ( latest[id] && ! latest[id].refines && self.registerAgain_(latest[id]) ) outers.push(id);
        self.invalidate(id);
      });
      // Registered before its target is built, a refinement waits for the
      // build and is applied by it.
      refinements.forEach(function(m) {
        var order = m.order;
        self.registerAgain_(m);
        // Its place among all refinements: a later save can point one of another class here.
        if ( order !== Infinity ) m.order = order;
      });
      if ( enums.length ) this.freshEnums_(enums);
      refinements.forEach(function(m) { self.build_(m.refines); });
      // An inner class is registered only once its outer class is built.
      outers.forEach(function(id) { self.build_(id); });
      var ended = {}, waiting = [];
      related.concat(this.waitingEnds_ || []).forEach(function(end) {
        var key = end.id + ' ' + end.init + ' ' + end.relationship.id;
        if ( ended[key] ) return;
        ended[key] = true;
        // A class that does not build (a save with a typo) gets them once it does.
        if ( ! self.build_(end.id) ) { waiting.push(end); return; }
        end.relationship[end.done] = false;
        // It throws while the other class has no id, say; the next save tries again.
        try { end.relationship[end.init](); }
        catch ( e ) { require('./logError').logLspError('relationship ' + end.relationship.id, e); waiting.push(end); }
      });
      this.waitingEnds_ = waiting;
      return rebuilt;
    },

    function refused_() {
      /** The ids of the classes FOAM refused to build, and of those it refused a refinement of. */
      var asked = this.registeredModels_;
      return Object.keys(asked).
        filter(function(id) { return ! foam.USED[id] && ! foam.UNUSED[id]; }).
        map(function(id) { return asked[id].refines || id; });
    },

    function noteUnbuilt_() {
      /**
       * Adds to registeredModels_ what the boot registered and FOAM has not built: a
       * build it refuses takes the model out of foam.UNUSED for good. The model of a
       * class it refused before this is read from its file, and so is that of a class
       * whose slot in foam.USED a block refining it took.
       */
      var cache = foam.__context__.__cache__, asked = this.registeredModels_;
      for ( var u in foam.UNUSED ) if ( ! asked[u] ) asked[u] = foam.UNUSED[u];
      for ( var id in cache ) {
        var used = foam.USED[id];
        if ( ( used && used.refines !== id ) || foam.UNUSED[id] || asked[id] || ! foam.Function.isInstance(cache[id]) ) continue;
        if ( ! this.fileIndex_ ) this.buildFileIndex();
        var entry = this.fileIndex_[id];
        var m = entry && this.modelIn_(entry.path, id);
        if ( m ) asked[id] = m;
      }
    },

    function modelIn_(filePath, id) {
      /** The class (not a refinement) this file declares under id, read from its text. */
      var found;
      try {
        foam.parse.lsp.FileModelCache.create().parseFileModels(require('fs').readFileSync(filePath, 'utf8')).forEach(function(m) {
          if ( m.refines || ( m.package ? m.package + '.' : '' ) + m.name !== id ) return;
          m.id     = id;
          m.source = filePath;
          found    = m;
        });
      } catch ( e ) { if ( e.code !== 'ENOENT' ) require('./logError').logLspError('model of ' + id, e); }
      return found;
    },

    function refinementsOf_(set, latest) {
      /**
       * The refinement models of the classes in `set`, in the order they were
       * first registered: from `latest`, and read from the file for one
       * refinementIndex_ names that no table holds (two refinements of one id
       * share a slot). A refinement the boot did not load (a test file's) stays out.
       */
      var found = Object.keys(latest).map(function(id) { return latest[id]; }).
        filter(function(m) { return m.refines && set[m.refines]; });
      var fs_ = require('fs'), unread = {};
      for ( var target in set ) {
        ( ( this.refinementIndex_ || {} )[target] || [] ).forEach(function(r) {
          if ( ! found.some(function(m) { return m.refines === target && m.source === r.path; }) ) {
            ( unread[r.path] || ( unread[r.path] = {} ) )[target] = true;
          }
        });
      }
      for ( var p in unread ) {
        try {
          foam.parse.lsp.FileModelCache.create().parseFileModels(fs_.readFileSync(p, 'utf8')).forEach(function(m) {
            if ( ! m.refines || ! unread[p][m.refines] || ! m.name ) return;
            var id = ( m.package ? m.package + '.' : '' ) + m.name;
            if ( ! latest[id] ) return;
            m.id = id;
            m.order = latest[id].order;
            m.source = p;
            found.push(m);
          });
        } catch ( e ) { require('./logError').logLspError('refinements from ' + p, e); }
      }
      return found.sort(function(a, b) { return ( a.order || 0 ) - ( b.order || 0 ); });
    },

    function holdsFile(filePath) {
      /**
       * Whether FOAM built the classes of this file as they were last registered.
       * registeredStats_ says only that registering was tried: FOAM can refuse a class
       * (an unknown property class), and does so when the class is first looked up.
       * foam.USED has the model of each class and refinement FOAM built. A lookup of its
       * id cannot tell for a refinement: that never resolves, and a refused one leaves
       * the class it refines in place.
       */
      var ids = ( this.registeredIds_ || {} )[filePath] || [], asked = this.registeredModels_;
      return ids.length > 0 && ids.every(function(id) {
        var m = asked[id];
        try { foam.maybeLookup(m && m.refines || id); }
        catch ( e ) { return false; }   // FOAM logged why
        return m ? foam.USED[id] === m : !! foam.USED[id];
      });
    },

    function snapshotRegistered(bootStartMs) {
      /**
       * Remember what the registry was built from: each indexed file's mtime, size and
       * class ids, each pom's mtime and size, and each journal's. The LSP's own files are
       * left out: its classes are the running code, and an update to them reaches a new
       * daemon (lib/lspVersion.js). A file written since bootStartMs may have changed after
       * the boot read it, so it is stamped 'boot', which no file on disk matches.
       */
      var fs_ = require('fs'), path_ = require('path');
      var own = path_.dirname(__dirname) + path_.sep;
      var bootSecond = Math.floor(bootStartMs / 1000) * 1000;
      var stamp = function(p) {
        try {
          var st = fs_.statSync(p), m = st.mtimeMs;
          // A whole-second mtime may come from a file system that drops the fraction.
          var since = m % 1000 === 0 ? bootSecond : bootStartMs;
          // A file dated in the future (clock skew) would end every daemon at its first connect;
          // the 1 ms is the fraction an APFS mtime keeps and Date.now() drops.
          if ( m >= since && m <= Date.now() + 1 ) return 'boot';
          return st.mtimeMs + ':' + st.size;
        }
        catch ( e ) { if ( e.code !== 'ENOENT' ) require('./logError').logLspError('snapshot ' + p, e); return null; }
      };
      var snap = this.registeredStats_ = {}, ids = this.registeredIds_ = {};
      for ( var p in this.pathIndex_ || {} ) {
        if ( p.indexOf(own) === 0 ) continue;
        var s = stamp(p);
        if ( s ) { snap[p] = s; ids[p] = []; }
      }
      for ( var id in this.fileIndex_ || {} ) {
        if ( ids[this.fileIndex_[id].path] ) ids[this.fileIndex_[id].path].push(id);
      }
      var poms = this.registeredPoms_ = {};
      ( foam.poms || [] ).map(function(pom) { return pom.path; }).
        concat(Object.keys(this.pomProjectFlags_ || {})).
        forEach(function(p) { if ( p && p.indexOf(own) !== 0 ) poms[p] = stamp(p); });
      var jrl = this.registeredJournals_ = {};
      this.findWorkspaceJrlFiles_().forEach(function(p) { jrl[p] = stamp(p); });
    },

    function registryStaleReason() {
      /**
       * Why the registry can no longer follow the files on disk by registering changed
       * files again, or null when it can: a pom changed (its file list was read at boot),
       * an indexed file is gone, a changed file no longer defines a class it did (the
       * old class would stay registered), or the parse sources the disk caches are keyed
       * on changed. Call after buildFileIndex.
       */
      var fs_ = require('fs'), snap = this.registeredStats_;
      if ( ! snap ) return null;
      var sources = this.sourceKey_() && this.sourceChanged_();
      if ( sources ) return sources;
      var stamp = function(p) {
        try { var st = fs_.statSync(p); return st.mtimeMs + ':' + st.size; } catch ( e ) { return null; }
      };
      for ( var pom in this.registeredPoms_ ) {
        if ( stamp(pom) !== this.registeredPoms_[pom] ) return 'pom changed: ' + pom;
      }
      // A class this boot flagged out (a test, swift or node file) is not registered.
      var self = this;
      var registered = function(id) { return self.latestModel_(id); };
      for ( var p in snap ) {
        var s = stamp(p);
        if ( s === snap[p] ) continue;
        // Its class ids came from the index, which may have read the file after the registry did.
        if ( snap[p] === 'boot' ) return 'written while the registry booted: ' + p;
        var ids = this.registeredIds_[p].filter(registered);
        if ( ! s ) { if ( ids.length ) return 'file gone: ' + p; continue; }
        for ( var i = 0 ; i < ids.length ; i++ ) {
          var e = this.fileIndex_[ids[i]];
          if ( ! e || e.path !== p ) return ids[i] + ' no longer defined in ' + p;
        }
      }
      return null;
    },

    function refreshJournals() {
      /**
       * Drop the journal indexes when a journal changed, appeared or went away since
       * snapshotRegistered or the last call. Returns how many changed.
       */
      var fs_ = require('fs'), was = this.registeredJournals_;
      if ( ! was ) return 0;
      var now = {}, n = 0;
      this.findWorkspaceJrlFiles_().forEach(function(p) {
        try { var st = fs_.statSync(p); now[p] = st.mtimeMs + ':' + st.size; } catch ( e ) { now[p] = null; }
      });
      for ( var p in now ) if ( now[p] !== was[p] ) { this.invalidateJrlUsageIndex(p); n++; }
      for ( var q in was ) if ( ! ( q in now ) ) { this.invalidateJrlUsageIndex(q); n++; }
      this.registeredJournals_ = now;
      return n;
    },

    function reregisterChanged() {
      /**
       * Bring the registry up to the files on disk since snapshotRegistered or the last
       * call: a file whose mtime or size changed and whose classes are registered gets
       * registered again, so a long-lived process answers as a fresh one would after an
       * edit. A file that no class of is registered (flagged out of this boot) stays out,
       * as it would in a fresh process. Returns how many files it registered.
       */
      var fs_ = require('fs'), snap = this.registeredStats_;
      if ( ! snap ) return 0;
      var saves = [], self = this;
      for ( var p in snap ) {
        var st;
        try { st = fs_.statSync(p); } catch ( e ) { continue; }
        var stamp = st.mtimeMs + ':' + st.size;
        if ( snap[p] === stamp ) continue;
        snap[p] = stamp;
        this.registeredIds_[p] = Object.keys(this.fileIndex_).filter(function(id) { return self.fileIndex_[id].path === p; });
        try {
          var save = this.diskSave_(p, this.registeredIds_[p]);
          if ( save ) saves.push(save);
        } catch ( e ) { require('./logError').logLspError('re-register ' + p, e); }
      }
      // One rebuild for all of them: a pass per file costs seconds after a checkout.
      if ( saves.length ) this.reregisterFiles(this.leaveRunning_(saves));
      return saves.length;
    },

    function diskSave_(p, ids, added) {
      /**
       * What reregisterFiles takes for a file as it is on disk now; null when no class
       * of an edited file is registered (flagged out of this boot), as it stays in a
       * fresh process. A file that is gone declares nothing.
       */
      var fs_ = require('fs'), self = this, text = '';
      try { text = fs_.readFileSync(p, 'utf8'); }
      catch ( e ) {
        if ( e.code !== 'ENOENT' ) throw e;
        return { models: [], filePath: p };
      }
      var models = foam.parse.lsp.FileModelCache.create().parseFileModels(text);
      // A renamed class is known by its old id only.
      var loaded = added || ids.some(function(id) { return self.latestModel_(id); }) || models.some(function(m) {
        var id = m.name && ( m.package ? m.package + '.' : '' ) + m.name;
        return id && self.latestModel_(id);
      });
      return loaded ? { models: models, filePath: p } : null;
    },

    function leaveRunning_(saves) {
      /**
       * Takes out of these saves the registered classes the LSP runs on (lspRuns_):
       * registering many of them again breaks them, so they wait for a new process.
       */
      var keeps = this.lspRuns_(), self = this;
      saves.forEach(function(save) {
        var partial = save.models.partial;
        save.models = save.models.filter(function(m) {
          var id = ( m.package ? m.package + '.' : '' ) + m.name;
          return m.refines || ! keeps(id) || ! self.classExists(id);
        });
        save.models.partial = partial;
      });
      return saves;
    },

    function catchUp(changes) {
      /**
       * Register the files that changed between the boot's read of them and now
       * (lib/manifest.js changes), as a save would. The LSP's own files are left
       * out, as in snapshotRegistered. Returns the .js files registered.
       */
      var path_ = require('path'), self = this, saves = [];
      var own = path_.dirname(__dirname) + path_.sep;
      // What the boot took from each file: it may have read it before an edit that
      // buildFileIndex did not, which then has no row for a class since removed.
      var booted = {}, latest = this.latestModels_();
      for ( var id in latest ) {
        var source = latest[id].source;
        if ( source ) ( booted[source] || ( booted[source] = [] ) ).push(id);
      }
      // Poms first: a file added with its pom entry is owned by that pom.
      var isPom = function(c) { return path_.basename(c.abs) === 'pom.js'; };
      changes.filter(isPom).concat(changes.filter(function(c) { return ! isPom(c); })).forEach(function(c) {
        var p = c.abs;
        if ( p.indexOf(own) === 0 ) return;
        try {
          // A journal needs only the indexes dropped below.
          if ( ! /\.js$/.test(p) ) return;
          if ( isPom(c) ) {
            self.invalidatePomCache(p);
            if ( ! c.deleted ) self.reindexPath(p, 'pom');
            return;
          }
          var had = booted[p] || [];
          var ids = Object.keys(self.fileIndex_).filter(function(id) { return self.fileIndex_[id].path === p; }).concat(had);
          // A script or a relationship makes classes that are not in its text.
          if ( c.deleted || ! /foam\.(SCRIPT|RELATIONSHIP)\b/.test(require('fs').readFileSync(p, 'utf8')) ) {
            var declared = self.declaredIn_ || ( self.declaredIn_ = {} );
            had.forEach(function(id) { ( declared[id] || ( declared[id] = {} ) )[p] = true; });
          }
          var listed = ( self.pomFiles_ || {} )[p];
          if ( ! c.deleted ) self.reindexPath(p, 'class');
          var row = ( self.pomFiles_ || {} )[p], loads = ! row || row.flags.loads !== false;
          // A test file added during the start stays out, as in a fresh process. One a
          // pom lists may have had no class at the boot only because it did not parse.
          if ( c.added && ! loads ) return;
          var save = self.diskSave_(p, ids, c.added || ( listed && loads ));
          if ( save ) saves.push(save);
        } catch ( e ) { require('./logError').logLspError('catch up ' + p, e); }
      });
      if ( saves.length ) this.reregisterFiles(this.leaveRunning_(saves));
      if ( changes.length ) this.invalidateSymbolIndex_();
      return saves.map(function(s) { return s.filePath; });
    },

    function isPackageRoot(name) {
      /** Whether some class or foam.LIB id starts with \`name.\`. */
      if ( ! this.packageRoots_ ) {
        this.packageRoots_ = new Set(this.getAllClassIds().concat(this.getAllLibNames())
          .map(function(id) { return id.split('.')[0]; }));
      }
      return this.packageRoots_.has(name);
    },

    function invalidateSymbolIndex_() {
      // Called by reindexFile when a class is re-registered. Lazy-rebuild on
      // next searchSymbols call. Cheap to drop, expensive to incrementally
      // patch — for a small win in correctness we trade a small cost in
      // workspace-symbol latency right after a save.
      this.symbolIndex_        = null;
      this.declIndex_          = null;
      this.packageRoots_       = null;
      this.usageIndex_         = null;
      this.javaUsageIndex_     = null;
      this.stringUsageIndex_   = null;
      this.memberUsageIndex_   = null;
      this.viewSpecUsageIndex_ = null;
      this.jrlUsageIndex_      = null;
      this.javaOnlyRefIndex_   = null;
      // filePosCache_ is deliberately NOT dropped here: collectAxiomPositions
      // output is a pure function of file text, and each entry carries the
      // file's mtime, so the guard in getFilePosMap_ re-parses only files that
      // actually changed. Dropping it would force a full-workspace reparse on
      // the next usage/symbol query after every save.
      // FoamClassGrammar bakes class ids into its parser at build time —
      // adding or removing a class invalidates the alt() list, so drop the
      // cached instance too.
      this.grammar_          = null;
    },

    function reindexPath(filePath, kind) {
      /**
       * Refresh the class→file map for one file saved after boot.
       * buildFileIndex walks the POMs once, so a class file or a pom
       * entry added later is unknown to getFilePath, getClassForPomEntry
       * and every name-addressed lookup until the server restarts.
       *
       * `kind` is the classifier's answer ('pom' or 'class'), passed in
       * rather than re-derived: four poms in this repo are not named
       * pom.js, and the classifier reads the foam.POM call.
       *
       * A saved pom re-indexes the files it names whose flags or owning pom
       * changed — a class added to a file the pom already names arrives on
       * that file's own save, so re-reading all of them costs a second on a
       * 1500-entry pom and finds nothing. A saved class file is indexed
       * under the pom that already owns it, or, before its pom entry
       * exists, under the nearest pom.js up the tree with the js flag.
       */
      if ( ! filePath ) return;
      var path_ = require('path');
      var fs_   = require('fs');
      if ( ! this.fileIndex_ ) this.buildFileIndex();

      if ( kind === 'pom' ) {
        var content = fs_.readFileSync(filePath, 'utf8');
        var files   = this.parsePomFiles_(content) || [];
        var dir     = path_.dirname(filePath);
        for ( var f = 0 ; f < files.length ; f++ ) {
          var file = files[f];
          if ( ! file || ! file.name ) continue;
          var fileFlags = this.pomFileFlags_(file, filePath);
          var target    = path_.resolve(dir, file.name + '.js');
          var indexed   = this.findOwnerEntry_(target);
          if ( indexed && indexed.pomFile === filePath &&
               indexed.flags.join('|') === fileFlags.join('|') ) continue;
          this.indexFileClasses_(target, fileFlags, filePath, file.name, fs_);
        }
        return;
      }

      if ( this.declFiles_ ) {
        this.readDeclarations_(filePath);
        this.declIndex_ = this.symbolIndex_ = null;
      } else if ( this.unlisted_ ) {
        this.readDeclarations_(filePath, this.unlisted_.files);
        this.unlisted_.classes = null;
      }

      // A file that did not parse has no row: its pom entry still says its flags.
      var owner = this.findOwnerEntry_(filePath) || ( this.pomFiles_ || {} )[filePath];
      if ( ! owner ) {
        var pomFile = this.findNearestPom_(path_.dirname(filePath), path_, fs_);
        if ( ! pomFile ) return;
        var relative = path_.relative(path_.dirname(pomFile), filePath);
        owner = {
          flags:        ['js'],
          pomFile:      pomFile,
          pomEntryName: relative.replace(/\.js$/, '')
        };
      }
      this.indexFileClasses_(
        filePath, owner.flags, owner.pomFile, owner.pomEntryName, fs_);
      // A file emptied for now keeps its flags and pom for when its class returns.
      if ( ! this.pathIndex_[filePath] && owner.path ) this.pathIndex_[filePath] = owner;
    },

    function hasClassesFrom(filePath) {
      /** Whether the index holds a class or refinement of this file. */
      var files = this.fileIndex_ || {};
      return Object.keys(files).some(function(id) { return files[id].path === filePath; });
    },

    function findOwnerEntry_(filePath) {
      /** The indexed row for a path, so a re-save keeps the flags and pom
       *  the boot walk recorded. Null for a file indexed nowhere yet. */
      return ( this.pathIndex_ && this.pathIndex_[filePath] ) || null;
    },

    function findNearestPom_(dir, path_, fs_) {
      /** Walk up from dir to the filesystem root for the closest pom.js. */
      for ( ; ; ) {
        var candidate = path_.join(dir, 'pom.js');
        if ( fs_.existsSync(candidate) ) return candidate;
        var parent = path_.dirname(dir);
        if ( parent === dir ) return null;
        dir = parent;
      }
    },

    function invalidatePomCache(pomFile) {
      /** Drop a single pom.js's cached entry positions. Called by the server
       *  when a pom.js is saved — the cache is keyed by pom path, so a
       *  surgical delete keeps other poms hot. Passing no argument clears
       *  every pom (full reset). */
      if ( ! this.pomEntryLineCache_ ) return;
      if ( pomFile ) delete this.pomEntryLineCache_[pomFile];
      else this.pomEntryLineCache_ = null;
    },

    // ----- JS usage index -------------------------------------------------
    //
    // For every model in the registry, walk axioms that hold JavaScript
    // function bodies (methods, actions, listeners, property functions,
    // templates, init/initE) and extract `this.<ShortName>.` references.
    // Resolve each short name through the source class's requires axiom
    // (no regex over the file text — we use the captured model). The
    // result is a `targetClassId → [{ sourceClassId, kind, axiomName }]`
    // map answering "where in JS code is this class used?".
    //
    // Coarse line precision for now (file-level via getFilePath). The
    // call-hierarchy handler refines to per-method offsets where it needs
    // them.

    function prewarmUsageIndexes() {
      /**
       * Builds the four usage indexes one after another in the idle time after
       * a client connects (server.js, on 'initialized', which lint-cli never
       * sends) and after a resident daemon boots (LSPMaker.end, before any client),
       * so the first references query finds them built. Each step yields
       * to the event loop first, so a request that arrives mid-warm-up waits for
       * one build, not all four. A warm on-disk cache makes every build about a
       * second. A cold one starts the parallel harvest (startHarvest_) in the
       * background and begins the builds once it has written its result.
       * FOAM_LSP_NO_PREWARM turns it off.
       */
      if ( process.env.FOAM_LSP_NO_PREWARM ) return;
      var disk = this.diskCache_('usage-names', 'usageCacheKey_');
      if ( ! disk ) return;
      var self = this;
      if ( ! disk.loaded && this.startHarvest_() ) {
        var poll = function() {
          if ( ! self.harvest_ ) return;
          if ( self.harvestDone_() ) { self.waitHarvest_(); self.saveDiskCaches_(); self.buildUsageIndexesInIdle_(); }
          else setTimeout(poll, 200);
        };
        setTimeout(poll, 200);
        return;
      }
      if ( ! disk.loaded || ! Object.keys(disk.files).length ) return;
      this.buildUsageIndexesInIdle_();
    },

    function buildUsageIndexesInIdle_() {
      var self  = this;
      var steps = [ 'getJsUsages', 'getJavaUsages', 'getStringUsages', 'getJrlUsages' ];
      var next  = function() {
        var step = steps.shift();
        if ( ! step ) return;
        try { self[step]('foam.dao.DAO'); } catch (e) { require('./logError').logLspError('prewarm ' + step, e); }
        setImmediate(next);
      };
      setImmediate(next);
    },

    function getJsUsages(classId) {
      /** Return [{ sourceClassId, axiomName, kind }] referencing classId in JS. */
      if ( ! this.usageIndex_ ) this.buildUsageIndex_();
      return this.usageIndex_.byTarget[classId] || [];
    },

    function buildUsageIndex_() {
      var byTarget = {};
      var ids      = this.getAllClassIds();
      var self     = this;

      function record(target, source, axiomName, kind) {
        if ( ! target ) return;
        var arr = byTarget[target] || (byTarget[target] = []);
        // Dedup by source+axiom+kind so listing's twice doesn't double-count.
        for ( var k = 0 ; k < arr.length ; k++ ) {
          if ( arr[k].sourceClassId === source && arr[k].axiomName === axiomName && arr[k].kind === kind ) return;
        }
        arr.push({ sourceClassId: source, axiomName: axiomName, kind: kind });
      }

      function requiresShortMap(classIds) {
        // Merged short→full requires map across every class defined in one
        // file — `this.Short` anywhere in the file resolves through any of
        // its classes' requires.
        var map = Object.create(null);
        for ( var c = 0 ; c < classIds.length ; c++ ) {
          var cls = self.getClass(classIds[c]);
          if ( ! cls || ! cls.model_ ) continue;
          var reqs = cls.model_.requires || [];
          for ( var r = 0 ; r < reqs.length ; r++ ) {
            var req = reqs[r];
            if ( typeof req === 'string' ) {
              var parts = req.split(/\s+as\s+/);
              var path  = parts[0].trim();
              var alias = (parts[1] || path.split('.').pop()).trim();
              map[alias] = path;
            } else if ( req && req.path ) {
              map[req.name || req.path.split('.').pop()] = req.path;
            }
          }
        }
        return map;
      }

      function resolveAndRecord(name, shortMap, sourceId) {
        // `name` is a grammar-emitted reference: `this.Short`, `self.Short`,
        // a bare Short, or a dotted class id. Dotted ids record directly;
        // short names resolve through the file's requires map.
        var stripped = name.replace(/^(?:this|self)\./, '');
        if ( stripped.indexOf('.') !== -1 ) {
          if ( self.classExists(stripped) ) record(stripped, sourceId, null, 'usage-js');
          return;
        }
        var fullId = shortMap[stripped];
        if ( fullId && self.classExists(fullId) ) record(fullId, sourceId, null, 'usage-js');
      }

      // Primary: grammar harvest per source file. collectAxiomPositions
      // emits every code-side class reference in one parse — `this.Short`
      // member access (memberRef), `X.create(...)` receivers
      // (instCreateReceiver), `.tag(this.X, {...})` args (instTagClass),
      // and `{ class: 'dotted.Id' }` spec objects inside method bodies
      // (instClassRef). The last one is invisible to any registry scan:
      // classes that only reference a view via a string spec declare no
      // requires for it.
      var GRAMMAR_KINDS = this.USAGE_GRAMMAR_KINDS;
      var split         = this.usageFileClasses_();
      var fileToClasses = split.fileToClasses;
      var fileless      = split.fileless;

      this.waitHarvest_();
      this.startHarvest_();
      this.waitHarvest_();

      for ( var filePath in fileToClasses ) {
        var classIds = fileToClasses[filePath];
        // mtime-cached parse, shared with getSymbolPosition and reused across
        // rebuilds. collectAxiomPositions output depends only on file text (the
        // harvested kinds match broadly and are narrowed later by resolution),
        // so the cache survives invalidateSymbolIndex_ — without it, the first
        // usage query after any save reparses the whole workspace (~3000 files).
        var names = this.usageNames_(filePath, GRAMMAR_KINDS);
        if ( ! names ) continue;
        var shortMap = requiresShortMap(classIds);
        var sourceId = classIds[0];
        for ( var k = 0 ; k < GRAMMAR_KINDS.length ; k++ ) {
          var list = names[GRAMMAR_KINDS[k]];
          for ( var n = 0 ; n < list.length ; n++ ) resolveAndRecord(list[n], shortMap, sourceId);
        }
      }

      // Fallback: classes with no backing file (registered at runtime, e.g.
      // test synthetics) can't be grammar-parsed — scan their function
      // axioms' source from the registry for `this.Short` usages instead.
      var THIS_SHORT = /\bthis\.([A-Z][\w$]*)\b/g;
      for ( var i = 0 ; i < fileless.length ; i++ ) {
        var sourceId2 = fileless[i];
        var cls       = this.getClass(sourceId2);
        if ( ! cls || ! cls.model_ ) continue;
        var shortMap2 = requiresShortMap([sourceId2]);
        if ( Object.keys(shortMap2).length === 0 ) continue;
        (function(sId, sMap) {
          self.scanFunctions_(cls, function(src, axiomName) {
            THIS_SHORT.lastIndex = 0;
            var m;
            while ( ( m = THIS_SHORT.exec(src) ) !== null ) {
              var fullId = sMap[m[1]];
              if ( ! fullId ) continue;
              if ( ! self.classExists(fullId) ) continue;
              record(fullId, sId, axiomName, 'usage-js');
            }
          });
        })(sourceId2, shortMap2);
      }

      this.usageIndex_ = { byTarget: byTarget };
      this.saveDiskCaches_();
    },

    // ----- View-spec usage index --------------------------------------------
    //
    // For every model in the registry, walk own property axioms and scan the
    // values stored on them (instance_, post-adapt) for spec-object class
    // references: `view: { class: 'X' }`, `searchView`, `rowView`,
    // `defaultNewItem`, nested specs (`views: [{ class: 'X' }]`), and any
    // other slot holding a `{ class: '<dotted.id>' }` object. ViewSpec.adapt
    // converts the string form to the object form at set time, so the object
    // shape is the only one stored. Answers "which classes reference X only
    // inside a view spec?" — those declare no requires/of for X, so no other
    // index produces the edge and find-references never scans their files.

    function getViewSpecUsers(classId) {
      /** Return [{ sourceClassId, axiomName }] referencing classId inside axiom spec values. */
      if ( ! this.viewSpecUsageIndex_ ) this.buildViewSpecUsageIndex_();
      return this.viewSpecUsageIndex_.byTarget[classId] || [];
    },

    function buildViewSpecUsageIndex_() {
      var byTarget = {};
      var self     = this;
      var ids      = this.getAllClassIds();

      function record(target, source, axiomName) {
        var arr = byTarget[target] || (byTarget[target] = []);
        for ( var k = 0 ; k < arr.length ; k++ ) {
          if ( arr[k].sourceClassId === source && arr[k].axiomName === axiomName ) return;
        }
        arr.push({ sourceClassId: source, axiomName: axiomName });
      }

      // Only dotted ids count — bare short names ('String', 'Long') are
      // property types, already navigable through the propEntry/class path.
      // Recursion is restricted to PLAIN objects/arrays: spec literals stay
      // plain after ViewSpec.adapt, while FObject instances and other exotic
      // values carry getters whose evaluation can throw (e.g. DOM access in
      // a node process) or fire factories.
      function isPlain(v) {
        var proto = Object.getPrototypeOf(v);
        return proto === Object.prototype || proto === null;
      }

      function scanValue(v, source, axiomName, depth) {
        if ( depth > 4 || ! v ) return;
        if ( Array.isArray(v) ) {
          for ( var i = 0 ; i < v.length ; i++ ) scanValue(v[i], source, axiomName, depth + 1);
          return;
        }
        if ( typeof v !== 'object' || ! isPlain(v) ) return;
        if ( typeof v.class === 'string' && v.class.indexOf('.') !== -1 &&
             self.classExists(v.class) ) {
          record(v.class, source, axiomName);
        }
        for ( var key in v ) {
          var inner = v[key];
          if ( inner && typeof inner === 'object' ) scanValue(inner, source, axiomName, depth + 1);
        }
      }

      var PropertyClass = foam.maybeLookup('foam.lang.Property');
      if ( PropertyClass ) {
        for ( var i = 0 ; i < ids.length ; i++ ) {
          var sourceId = ids[i];
          var props;
          try {
            var cls = this.getClass(sourceId);
            props = cls && cls.getOwnAxiomsByClass(PropertyClass);
          } catch ( e ) {}
          if ( ! props ) continue;
          // Per-property catch: one axiom whose stored value misbehaves must
          // not hide the spec edges of its siblings.
          for ( var j = 0 ; j < props.length ; j++ ) {
            try {
              var p     = props[j];
              var store = p.instance_;
              if ( ! store ) continue;
              for ( var f in store ) {
                var val = store[f];
                if ( val && typeof val === 'object' ) scanValue(val, sourceId, p.name, 0);
              }
            } catch ( e ) {}
          }
        }
      }

      this.viewSpecUsageIndex_ = { byTarget: byTarget };
    },

    // ----- Member-reference index -----------------------------------------
    //
    // Per-class, per-member view of `this.X` reads inside the class's own
    // function bodies. Answers "where in this class is property
    // `clearingIdentifier` read?" without scanning unrelated files.
    //
    // The index reuses scanFunctions_'s per-axiom walk so we don't pay a
    // second registry traversal — it just records a different shape of
    // edges. Member names are resolved against the class's own + inherited
    // properties and methods (FOAM's getAxiomsByClass — no regex).

    function getMemberUsages(classId, memberName) {
      if ( ! this.memberUsageIndex_ ) this.buildMemberUsageIndex_();
      var byMember = this.memberUsageIndex_.byClass[classId];
      if ( ! byMember ) return [];
      return byMember[memberName] || [];
    },

    function buildMemberUsageIndex_() {
      var byClass = {};
      var self    = this;
      var THIS_X  = /\bthis\.(\w+)\b/g;

      var ids = this.getAllClassIds();
      for ( var i = 0 ; i < ids.length ; i++ ) {
        var classId = ids[i];
        var cls     = this.getClass(classId);
        if ( ! cls ) continue;

        // Names that count as "members" — own + inherited, props + methods.
        var memberNames = Object.create(null);
        try {
          var props = cls.getAxiomsByClass(foam.lang.Property);
          for ( var p = 0 ; p < props.length ; p++ ) {
            if ( typeof props[p].name === 'string' ) memberNames[props[p].name] = 'property';
          }
        } catch (e) {}
        try {
          var methods = cls.getAxiomsByClass(foam.lang.Method);
          for ( var m = 0 ; m < methods.length ; m++ ) {
            if ( typeof methods[m].name === 'string' ) memberNames[methods[m].name] = 'method';
          }
        } catch (e) {}
        if ( Object.keys(memberNames).length === 0 ) continue;

        // Use Object.create(null) so member names like `constructor` or
        // `__proto__` can't collide with Object.prototype slots.
        var byMember = byClass[classId] || (byClass[classId] = Object.create(null));

        self.scanFunctions_(cls, function(src, axiomName) {
          THIS_X.lastIndex = 0;
          var seenInBlock = Object.create(null);
          var match;
          while ( ( match = THIS_X.exec(src) ) !== null ) {
            var name = match[1];
            if ( ! memberNames[name] ) continue;
            var key = axiomName + '|' + name;
            if ( seenInBlock[key] ) continue;
            seenInBlock[key] = true;
            if ( ! Array.isArray(byMember[name]) ) byMember[name] = [];
            byMember[name].push({
              axiomName:  axiomName,
              memberKind: memberNames[name],
              kind:       'usage-member'
            });
          }
        });
      }

      this.memberUsageIndex_ = { byClass: byClass };
    },

    // ----- String reference index -----------------------------------------
    //
    // FOAM lets one class declare names via `exports:` and others receive
    // them via `imports:`. The names are plain strings, but they form a
    // real reference graph callers need to follow:
    //
    //   exports: ['currentUser', 'pushMenu']    // ApplicationController
    //   imports: ['pushMenu']                    // MyView ← uses currentUser
    //
    // Same shape applies to DAO names registered as CSpecs in services.jrl
    // files — `imports: ['userDAO']` is satisfied by a CSpec entry whose
    // `id` is `userDAO` somewhere in the workspace.
    //
    // The string-reference index walks every class's exports/imports axioms
    // and every services.jrl file (via JrlLoader, the FOAM-native journal
    // reader), then answers `getStringUsages(name)` — every class that
    // imports the name + every services.jrl entry that registers it.

    function scanJrlClassRefs(text) {
      /**
       * Registry-verified class references in .jrl text, offset-based.
       * Single shared implementation behind JrlHandler's semantic tokens and
       * the jrl usage index (#5264). Kinds: 'classValue' ("class":"…" values,
       * top level), 'javaEmbed' (dotted ids inside serviceScript/javaCode/…
       * blocks, longest registered prefix), 'jsonEmbed' ("class":"…" inside
       * embedded client JSON, literal or escaped).
       */
      var out = [];

      // 1. "class":"…" / class:'…' values, line-by-line; // lines skipped.
      var lineStart = 0;
      var lines = text.split('\n');
      for ( var lineNum = 0 ; lineNum < lines.length ; lineNum++ ) {
        var line = lines[lineNum];
        if ( line.trim() && ! /^\s*\/\//.test(line) ) {
          var classRegex = /(?:"class"|(?<=[{,])\s*class)\s*:\s*(?:"([^"]+)"|'([^']+)')/g;
          var cm;
          while ( ( cm = classRegex.exec(line) ) !== null ) {
            var classVal = cm[1] || cm[2];
            if ( classVal && this.classExists(classVal) ) {
              var valIdx = line.indexOf(classVal, cm.index);
              if ( valIdx !== -1 ) {
                out.push({ classId: classVal, offset: lineStart + valIdx, length: classVal.length, kind: 'classValue' });
              }
            }
          }
        }
        lineStart += line.length + 1;
      }

      // 2. Embedded value blocks (serviceScript/javaCode/… and client JSON).
      var blocks = this.findEmbeddedBlocks_(text);
      for ( var i = 0 ; i < blocks.length ; i++ ) {
        var b = blocks[i];
        var content = text.substring(b.contentStart, b.contentEnd);
        if ( this.JAVA_EMBED_KEYS_[b.key] ) {
          var dottedRe = /\b([a-z][\w$]*(?:\.[a-zA-Z_][\w$]*)+)\b/g;
          var dm;
          while ( ( dm = dottedRe.exec(content) ) !== null ) {
            var hit = this.resolveRegisteredPrefix_(dm[1]);
            if ( ! hit ) continue;
            out.push({ classId: dm[1].substring(0, hit.length), offset: b.contentStart + dm.index, length: hit.length, kind: 'javaEmbed' });
          }
        } else if ( b.key === 'client' ) {
          var litRe = /"class"\s*:\s*"([^"\n]+)"/g;
          var lm;
          while ( ( lm = litRe.exec(content) ) !== null ) {
            var cid = lm[1];
            if ( ! this.classExists(cid) ) continue;
            var vIdx = content.indexOf(cid, lm.index);
            if ( vIdx !== -1 ) out.push({ classId: cid, offset: b.contentStart + vIdx, length: cid.length, kind: 'jsonEmbed' });
          }
          var escRe = /\\"class\\"\s*:\s*\\"([^"\\\n]+)\\"/g;
          var em;
          while ( ( em = escRe.exec(content) ) !== null ) {
            var ecid = em[1];
            if ( ! this.classExists(ecid) ) continue;
            var eIdx = content.indexOf(ecid, em.index);
            if ( eIdx !== -1 ) out.push({ classId: ecid, offset: b.contentStart + eIdx, length: ecid.length, kind: 'jsonEmbed' });
          }
        }
      }
      return out;
    },

    function findEmbeddedBlocks_(text) {
      /**
       * Scan the full text for every triple-quote and backtick embedded
       * value. Returns array of { key, contentStart, contentEnd, delim }
       * where delim is '"""' or '`'. Skips `//` line comments.
       *
       * Approach: find `"key":` then the opening delimiter right after.
       * Matches BOTH quoted-key (`"javaCode"`) and unquoted-key (`javaCode`).
       */
      var out = [];
      var keyDelimRe = /(?:"([a-zA-Z_][\w$]*)"|([a-zA-Z_][\w$]*))\s*:\s*("""|`)/g;
      var m;
      while ( ( m = keyDelimRe.exec(text) ) !== null ) {
        var key = m[1] || m[2];
        if ( ! key ) continue;
        var delim = m[3];
        var openStart = m.index + m[0].length - delim.length;
        var contentStart = openStart + delim.length;
        var contentEnd = text.indexOf(delim, contentStart);
        if ( contentEnd === -1 ) break;
        out.push({ key: key, contentStart: contentStart, contentEnd: contentEnd, delim: delim });
        keyDelimRe.lastIndex = contentEnd + delim.length;
      }

      // Escaped-in-double-quote form: `"client": "…"` where inner quotes
      // are `\"`. Only honor `client` (FObject JSON); serviceScript also
      // uses this form but we leave Java highlighting to grammar injection
      // there since escaping makes it hard to detect reliably.
      var escRe = /"(client)"\s*:\s*"(?!"")((?:\\.|[^"\\\n])*)"/g;
      var em;
      while ( ( em = escRe.exec(text) ) !== null ) {
        var vStart = em.index + em[0].length - em[2].length - 1;
        out.push({
          key: em[1],
          contentStart: vStart + 1,
          contentEnd: vStart + 1 + em[2].length,
          delim: '"',
          escaped: true
        });
      }
      return out;
    },

    function resolveRegisteredPrefix_(dottedId) {
      /**
       * Given `foo.X.Builder`, return the longest prefix that exists in the
       * FOAM registry. Returns { length } (char length of the matched
       * prefix) or null.
       */
      if ( ! dottedId ) return null;
      var cand = dottedId;
      while ( cand ) {
        if ( this.classExists(cand) ) return { length: cand.length };
        var dot = cand.lastIndexOf('.');
        if ( dot === -1 ) return null;
        cand = cand.substring(0, dot);
      }
      return null;
    },

    function getJrlUsages(classId) {
      /** Journal references (#5264): [{ file, line, character, length, kind: 'usage-jrl' }].
          Full-id matching only — short names inside serviceScript bodies via
          embedded imports are out of scope (grep covers those). */
      if ( ! this.jrlUsageIndex_ ) this.buildJrlUsageIndex_();
      return this.jrlUsageIndex_.byTarget[classId] || [];
    },

    function buildJrlUsageIndex_(opt_files) {
      var fs_      = require('fs');
      var byTarget = {};
      var files    = opt_files || this.findWorkspaceJrlFiles_();

      var disk = this.diskCache_('jrl-refs', 'usageCacheKey_');
      // scanJrlClassRefs keeps only registered ids, so the cached refs miss a
      // class registered since the last build. FOAM never unregisters a class,
      // so a changed count means a new one.
      var idCount = this.getAllClassIds().length;
      if ( disk && this.jrlIdCount_ !== undefined && this.jrlIdCount_ !== idCount ) disk.files = {};
      this.jrlIdCount_ = idCount;
      for ( var f = 0 ; f < files.length ; f++ ) {
        var st, refs;
        try { st = fs_.statSync(files[f]); } catch (e) { continue; }
        if ( st.size > 2 * 1024 * 1024 ) {
          console.error('[foam-lsp] jrl usage index: skipping >2MB journal ' + files[f]);
          continue;
        }
        refs = disk && disk.get(files[f], st);
        if ( ! refs ) {
          refs = this.jrlFileUsages_(files[f]);
          if ( ! refs ) continue;
          if ( disk ) disk.put(files[f], st, refs);
        }
        for ( var r = 0 ; r < refs.length ; r++ ) {
          var ref = refs[r];
          ( byTarget[ref.classId] || (byTarget[ref.classId] = []) ).push({
            file:      files[f],
            line:      ref.line,
            character: ref.character,
            length:    ref.length,
            kind:      'usage-jrl'
          });
        }
      }
      this.saveDiskCaches_();
      this.jrlUsageIndex_ = { byTarget: byTarget };
    },

    function jrlFileUsages_(file) {
      /** [{ classId, line, character, length }] for the class references in one
          journal, or null when it can't be read. */
      var text;
      try { text = require('fs').readFileSync(file, 'utf8'); } catch (e) { return null; }
      var refs = this.scanJrlClassRefs(text);
      var out  = [];
      if ( ! refs.length ) return out;
      var lineOffs = [ 0 ];
      for ( var c = 0 ; c < text.length ; c++ ) {
        if ( text.charCodeAt(c) === 10 ) lineOffs.push(c + 1);
      }
      for ( var r = 0 ; r < refs.length ; r++ ) {
        var ref = refs[r];
        var lo = 0, hi = lineOffs.length - 1;
        while ( lo < hi ) {
          var mid = (lo + hi + 1) >> 1;
          if ( lineOffs[mid] <= ref.offset ) lo = mid; else hi = mid - 1;
        }
        out.push({ classId: ref.classId, line: lo, character: ref.offset - lineOffs[lo], length: ref.length });
      }
      return out;
    },

    function findWorkspaceJrlFiles_(opt_root) {
      /**
       * Every *.jrl under the workspace root (opt_root, default the project
       * root); node_modules, build and
       * dot-directories skipped.
       *
       * Deliberately NOT getJournalDirs(). That one answers "which
       * directories hold a pom or an indexed source"; this one answers "where
       * is every journal in the workspace". Measured here: the directory
       * answer reaches 110 journals, this walk 367, a strict superset.
       *
       * The 257 it adds are journals in directories carrying no pom and no
       * indexed source. An earlier version of this comment called them
       * "almost all of deployment/" — measured, deployment/ is 39 of the 257
       * and src/ is 196, so the rule is the pom-and-source one above, not a
       * directory name.
       *
       * Cost: 5ms for the directory scan against 91ms cold / 81ms warm here.
       * getServiceJournalFiles() below serves the services.jrl slice of this
       * walk to JournalEntryIndex and to buildStringUsageIndex_; the general
       * entry lookup still uses the narrow directory answer on purpose (see
       * that method).
       */
      var fs_   = require('fs');
      var path_ = require('path');
      var SKIP  = { node_modules: true, build: true };
      var out   = [];
      // Dedupe by resolved path rather than skipping symlinks outright:
      // foam3's root `foam3 -> .` cycle resolves to an already-visited
      // directory and stops, while journals reachable only through a
      // symlinked tree are still indexed (once). Only directories and
      // journals are resolved — realpath on every plain file nearly
      // doubles the cold walk and bloats seenReal for no dedupe value.
      var seenReal = {};
      function walk(dir) {
        var names;
        try { names = fs_.readdirSync(dir); } catch (e) { return; }
        for ( var i = 0 ; i < names.length ; i++ ) {
          var name = names[i];
          if ( SKIP[name] || name.charAt(0) === '.' ) continue;
          var p = path_.join(dir, name);
          var st;
          try { st = fs_.statSync(p); } catch (e) { continue; }   // broken symlink
          if ( st.isDirectory() ) {
            var real;
            try { real = fs_.realpathSync(p); } catch (e) { continue; }
            if ( seenReal[real] ) continue;
            seenReal[real] = true;
            walk(p);
          } else if ( name.length > 4 && name.lastIndexOf('.jrl') === name.length - 4 ) {
            // Push the resolved path so a journal reachable both directly
            // and through a symlink reports one canonical row, independent
            // of readdir order.
            var jrlReal;
            try { jrlReal = fs_.realpathSync(p); } catch (e) { continue; }
            if ( seenReal[jrlReal] ) continue;
            seenReal[jrlReal] = true;
            out.push(jrlReal);
          }
        }
      }
      var root = opt_root || globalThis.__foamLSPRoots__.project;
      try { seenReal[fs_.realpathSync(root)] = true; } catch (e) {}
      walk(root);
      return out;
    },

    function getStringUsages(name) {
      if ( ! this.stringUsageIndex_ ) this.buildStringUsageIndex_();
      return this.stringUsageIndex_.byName[name] || [];
    },

    function buildStringUsageIndex_() {
      var byName = {};
      var self   = this;

      function record(name, entry) {
        if ( typeof name !== 'string' || ! name ) return;
        // Strip the `?` optional-marker that FOAM allows on import names.
        name = name.replace(/\?$/, '');
        var arr = byName[name] || (byName[name] = []);
        // Dedupe key: class + axiom + kind, plus file for the class-less
        // cspec records — a service registered in two journals is two
        // registrations (each a symbol), not one seen twice. Without `file`
        // every cspec row after the first for a name was dropped.
        for ( var k = 0 ; k < arr.length ; k++ ) {
          if ( arr[k].sourceClassId === entry.sourceClassId &&
               arr[k].axiomName     === entry.axiomName &&
               arr[k].kind          === entry.kind &&
               arr[k].file          === entry.file ) return;
        }
        arr.push(entry);
      }

      // 1. Imports / exports on every class — read via FOAM axiom APIs.
      var ids = this.getAllClassIds();
      for ( var i = 0 ; i < ids.length ; i++ ) {
        var classId = ids[i];
        var cls     = this.getClass(classId);
        if ( ! cls ) continue;

        try {
          var imports = cls.getOwnAxiomsByClass(foam.lang.Import);
          for ( var j = 0 ; j < imports.length ; j++ ) {
            var imp = imports[j];
            if ( typeof imp.key !== 'string' && typeof imp.name !== 'string' ) continue;
            // Import key falls back to name (FOAM's standard pattern).
            var key = imp.key || imp.name;
            record(key, {
              sourceClassId: classId,
              axiomName:     'imports.' + imp.name,
              kind:          'usage-string'
            });
          }
        } catch (e) {}

        try {
          var exports = cls.getOwnAxiomsByClass(foam.lang.Export);
          for ( var j = 0 ; j < exports.length ; j++ ) {
            var exp = exports[j];
            if ( typeof exp.exportName !== 'string' && typeof exp.name !== 'string' ) continue;
            var name = exp.exportName || exp.name;
            record(name, {
              sourceClassId: classId,
              axiomName:     'exports.' + exp.name,
              kind:          'export'
            });
          }
        } catch (e) {}
      }

      // 2. CSpec entries in every services.jrl walked via JrlLoader (the
      // FOAM-native reader). Each registered service gets a 'cspec' entry
      // keyed by its id — matched against import keys above.
      try {
        var jrlLoader = foam.parse.lsp.JrlLoader.create();
        var fs_       = require('fs');
        // The same list the service lookup resolves against, so the symbol
        // a palette search returns and the row F12 lands on cannot disagree.
        // An earlier version built this list from getJournalDirs() and did
        // disagree: F12 on a daoKey registered only in a per-target journal
        // found the row while Go to Symbol returned nothing.
        var services = this.getServiceJournalFiles();
        for ( var s = 0 ; s < services.length ; s++ ) {
          try {
            var rows = this.cspecRows_(jrlLoader, services[s]);
            for ( var e = 0 ; e < rows.length ; e++ ) {
              record(rows[e].id, {
                sourceClassId: null,
                axiomName:     'services.jrl',
                kind:          'cspec',
                file:          services[s],
                line:          rows[e].line
              });
            }
          } catch (e) {
            require('./logError').logLspError('services.jrl cspec scan ' + services[s], e);
          }
        }
      } catch (e) {
        require('./logError').logLspError('cspec scan', e);
      }

      this.stringUsageIndex_ = { byName: byName };
      this.saveDiskCaches_();
    },

    function cspecRows_(jrlLoader, file) {
      /** [{ id, line }] for the CSpec rows of one services.jrl, from the on-disk
          cache when the file's mtime and size match, else from a JrlLoader read.
          With lines, because a CSpec row is worth pointing AT: it is the one
          place the service is registered. */
      var fs_  = require('fs');
      var disk = this.diskCache_('cspec-rows');
      var st   = fs_.statSync(file);
      var hit  = disk && disk.get(file, st);
      if ( hit ) return hit;
      var entries = jrlLoader.loadStringWithLines(fs_.readFileSync(file, 'utf8'));
      var rows = [];
      for ( var e = 0 ; e < entries.length ; e++ ) {
        var ent = entries[e].obj;
        if ( ! ent ) continue;
        // A CSpec's identity is its `name`, not `id` — that is what an
        // import key is matched against. Requiring `id` skipped every
        // row in every services.jrl in the repo.
        var entId = typeof ent.id === 'string' ? ent.id
                  : ( typeof ent.name === 'string' ? ent.name : null );
        if ( entId ) rows.push({ id: entId, line: entries[e].line });
      }
      if ( disk ) disk.put(file, st, rows);
      return rows;
    },

    function getServiceJournalFiles() {
      /**
       * Every services.jrl in the workspace — the WIDE answer. Both readers
       * of "where is a service registered" take it: JournalEntryIndex to
       * resolve a service name, and buildStringUsageIndex_ for the CSpec
       * records that pushServiceSymbols_ publishes as workspace symbols.
       * Measured 2026-09-16 (`git ls-files '*services.jrl'`, CSpec `name`
       * values per file): this repo 346 service names, 9 in more than one
       * journal, widest 4; an app workspace with 11 deployment targets 786
       * names, 32 in more than one journal, widest 21. A palette shows one
       * row per registration for those names and is otherwise unchanged.
       *
       * Why this and not getJournalDirs(): a FOAM app keeps per-target
       * deployment journals (deployment/<target>/services.jrl) in directories
       * that hold no class file and register no pom, so the directory answer
       * never reaches them. This repo has 11 such targets, 9 carrying a
       * services.jrl. Measured here: the directory answer sees 22 of the 78
       * services.jrl in the tree and resolves 36 of the 80 daoKey values
       * written across src/ and deployment/; this walk sees all 78 and
       * resolves 77.
       *
       * Only the SERVICES lookup is widened. The general entry lookup
       * (getEntryLocations — a Reference property naming a journal row) stays
       * on findJournalFiles_'s directory answer, because seed journals are
       * copied per deployment target: widening it makes one id resolve to the
       * same row in every target, which is a longer answer, not a better one.
       *
       * Unioned with the directory answer, because the walk is rooted at
       * the project root and a pom location may sit outside it — walk-only lost
       * a services.jrl registered that way (the jrl-save wire test keeps its
       * journal in os.tmpdir() and went dark on the first version of this).
       *
       * Not cached here — JournalEntryIndex caches the result and drops it in
       * invalidate(), so a .jrl save re-runs the walk exactly once.
       */
      var fs_   = require('fs');
      var path_ = require('path');
      var seen  = {};
      var out   = [];
      function add(p) {
        var real;
        try { real = fs_.realpathSync(p); } catch (e) { return; }
        if ( seen[real] ) return;
        seen[real] = true;
        out.push(real);
      }
      var all = this.findWorkspaceJrlFiles_();
      for ( var i = 0 ; i < all.length ; i++ ) {
        if ( path_.basename(all[i]) === 'services.jrl' ) add(all[i]);
      }
      var dirs = this.getJournalDirs();
      for ( var d = 0 ; d < dirs.length ; d++ ) {
        var svc = path_.join(dirs[d], 'services.jrl');
        if ( fs_.existsSync(svc) ) add(svc);
      }
      return out;
    },

    function getJournalDirs() {
      /**
       * Every directory a pom or an indexed source lives in — the NARROW
       * journal answer. JournalEntryIndex.findJournalFiles_ asks it for the
       * general entry lookup (getEntryLocations), which stays narrow on
       * purpose: seed journals are copied per deployment target, and the
       * wide walk would resolve one id to the same row in every target.
       *
       * Not the services answer. services.jrl discovery — the lookup AND the
       * symbol/usage index — is getServiceJournalFiles() above.
       *
       * Not cached: foam.poms is mutable at runtime.
       */
      var seen = {};
      var dirs = [];
      var poms = ( typeof foam !== 'undefined' && foam.poms ) || [];
      for ( var p = 0 ; p < poms.length ; p++ ) {
        var loc = poms[p] && poms[p].location;
        if ( ! loc || seen[loc] ) continue;
        seen[loc] = true;
        dirs.push(loc);
      }
      var indexed = this.getIndexedDirs();
      for ( var i = 0 ; i < indexed.length ; i++ ) {
        if ( seen[indexed[i]] ) continue;
        seen[indexed[i]] = true;
        dirs.push(indexed[i]);
      }
      return dirs;
    },

    function getIndexedDirs() {
      /**
       * Unique directories containing indexed source files. One half of
       * getJournalDirs() (the other being the pom locations), which is what
       * JournalEntryIndex.findJournalFiles_ reads.
       */
      var path_ = require('path');
      var fileIndex = this.fileIndex_ || {};
      var seen = {};
      var dirs = [];
      for ( var id in fileIndex ) {
        var entry = fileIndex[id];
        var p = typeof entry === 'string' ? entry : entry.path;
        if ( ! p ) continue;
        var dir = path_.dirname(p);
        if ( seen[dir] ) continue;
        seen[dir] = true;
        dirs.push(dir);
      }
      return dirs;
    },

    // ----- Java usage index -----------------------------------------------
    //
    // FOAM captures every javaCode / javaPostSet / javaFactory / etc. block
    // as a string on the model object. We don't need to invoke the Java
    // parser — a single regex over capitalised identifiers, resolved
    // through the class's javaImports, gives a per-target-class index of
    // every Java-side reference. Same fact pattern as the JS usage scan,
    // different axiom slots.

    function javaImportPaths(cls) {
      /**
       * The class's javaImports as plain path strings, whichever form the
       * model holds: raw strings (FileModelCache / pre-refinement) or
       * foam.java.JavaImport objects ({ import: 'full.path', name: generated
       * 'javaimport_'+import label }) — what a real boot's java refinements
       * produce. Single normalization point: do NOT unwrap javaImports
       * shapes anywhere else.
       */
      var ji  = cls && cls.model_ && cls.model_.javaImports || [];
      var out = [];
      for ( var i = 0 ; i < ji.length ; i++ ) {
        var e = ji[i];
        if ( typeof e === 'string' )                  out.push(e);
        else if ( e && typeof e.import === 'string' ) out.push(e.import);
      }
      return out;
    },

    function getJavaOnlySupertypeRefs(classId) {
      /**
       * `extends` / `implements` clauses naming classId in hand-written .java
       * files (a pom's `javaFiles:`, no .js sibling). Those classes are not in
       * the registry, so getSubclasses / getImplementors never list them.
       * Returns [{ file, line, character, length, sourceClassId, sourceLine,
       * sourceKind (SymbolKind), kind }].
       */
      this.refreshJavaFiles_();
      if ( ! this.javaOnlyRefIndex_ ) this.javaOnlyRefIndex_ = this.resolveJavaOnlyRefs_();
      return this.javaOnlyRefIndex_[classId] || [];
    },

    function getDirectSubtypes(classId) {
      /**
       * The direct subclasses of a class, and the implementors of an interface:
       * models first, then the classes only a hand-written .java file declares.
       * Returns [{ id, file (null when not known), line, kind (SymbolKind),
       * via: 'extends' | 'implements' }], each class once.
       */
      var self = this, out = [], listed = {};
      var implementors = this.isInterface(classId) ? this.getImplementors(classId) : [];

      function addModel(id, via) {
        if ( listed[id] ) return;
        listed[id] = true;
        out.push({ id: id, file: self.getDeclaringFile(id), line: self.getClassLine(id), kind: self.isInterface(id) ? 11 : 5, via: via });
      }

      this.getSubclasses(classId).forEach(function(id) { addModel(id, implementors.indexOf(id) === -1 ? 'extends' : 'implements'); });
      implementors.forEach(function(id) { addModel(id, 'implements'); });
      // What the registry does not hold: a class not loaded, an interface's implements:.
      var written = this.declarations_().children[this.fullIdOf(classId)] || {};
      Object.keys(written).forEach(function(id) { addModel(id, written[id]); });
      this.getJavaOnlySupertypeRefs(classId).forEach(function(r) {
        var id = r.sourceClassId, via = r.kind === 'javaExtends' ? 'extends' : 'implements';
        if ( self.getFilePath(id) || self.declaredClass(id) ) { addModel(id, via); return; }
        if ( listed[id] ) return;
        listed[id] = true;
        out.push({ id: id, file: r.file, line: r.sourceLine, kind: r.sourceKind, via: via });
      });
      return out;
    },

    function getJavaOnlySuperclasses(classId) {
      /** What a class or interface only a .java file declares extends: an interface may name several. */
      this.getJavaOnlySupertypeRefs(classId);   // brings javaOnlyRefIndex_ up to date
      var refs = this.javaOnlyRefIndex_;
      return Object.keys(refs).filter(function(target) {
        return refs[target].some(function(r) { return r.sourceClassId === classId && r.kind === 'javaExtends'; });
      });
    },

    function refreshJavaFiles_() {
      /**
       * Brings javaTypesCache_ up to date with the hand-written .java files of
       * the poms and of src/ (a test pom's javaFiles are not in foam.poms). Each
       * call stats them all (about 5 ms for 600) and reads only those whose mtime
       * or size changed, so a .java edit shows on the next call. A change drops javaOnlyRefIndex_ here, not in
       * its reader: getJavaOnlyClasses may be the call that finds the change.
       * (A class save drops it too, since the names resolve against the registry.)
       */
      var fs_   = require('fs'), path_ = require('path');
      var javaTypes = require('../lib/javaTypes');
      var cache = this.javaTypesCache_;
      var live  = {};
      this.declarations_();   // lists src/'s .java files
      var files = new Set(this.srcJava_);
      ( foam.poms || [] ).forEach(function(pom) {
        ( pom.javaFiles || [] ).forEach(function(entry) {
          if ( entry && entry.name ) files.add(path_.resolve(pom.location || '', entry.name + '.java'));
        });
      });

      files.forEach(function(file) {
        live[file] = true;
        var old = cache[file], st = null, parsed = null;
        try {
          st = fs_.statSync(file);
          if ( old && old.mtimeMs === st.mtimeMs && old.size === st.size ) return;
          parsed = javaTypes(fs_.readFileSync(file, 'utf8'));
        } catch ( err ) {
          // Logged once, then again only after the file changes.
          if ( ! st && old && old.mtimeMs === -1 ) return;
          require('./logError').logLspError('javaFiles entry ' + file, err);
        }
        cache[file] = { mtimeMs: st ? st.mtimeMs : -1, size: st ? st.size : -1, parsed: parsed };
        this.javaOnlyRefIndex_ = null;
      }, this);
      for ( var f in cache ) {
        if ( ! live[f] ) { delete cache[f]; this.javaOnlyRefIndex_ = null; }
      }
    },

    function getJavaOnlyClasses() {
      /**
       * The classes of the hand-written .java files, member classes included,
       * that no model declares: [{ id, name, file, line (0-based), kind (SymbolKind) }].
       * They are not in the registry, so a lookup by name asks here last.
       */
      var cache = this.javaTypesCache_;
      var out   = [];
      this.refreshJavaFiles_();
      for ( var file in cache ) {
        var parsed = cache[file].parsed;
        var types  = parsed ? parsed.types.concat(parsed.members) : [];
        for ( var i = 0 ; i < types.length ; i++ ) {
          var id = types[i].id;
          if ( this.classExists(id) || this.getFilePath(id) || this.declaredClass(id) ) continue;
          out.push({ id: id, name: id.split('.').pop(), file: file, line: types[i].line - 1, kind: this.JAVA_SYMBOL_KINDS[types[i].kind] || 5 });
        }
      }
      return out;
    },

    function findJavaOnlyTypes(name) {
      /** What getJavaOnlyClasses has under this id or short name. */
      return this.getJavaOnlyClasses().filter(function(c) { return c.id === name || c.name === name; });
    },

    function resolveJavaOnlyRefs_() {
      /**
       * Class id → the spans that name it as a supertype, from javaTypesCache_.
       * A name is a member of a class around the type that writes it, else what an
       * import names, else a class of the file's package, else of one it imports
       * whole; a name that is none of these (java.lang's) is left out.
       * `Outer.Member` is resolved by `Outer`.
       */
      var byTarget = {};
      var self     = this;
      var scanned  = {};   // a file's second type has no file of its name for classDeclared to find

      function known(id) { return scanned[id] || self.classDeclared(id); }

      // `s` is one of parsed.supers.
      function resolve(s, parsed) {
        // A member of a class around the type hides an import of its name, so `written` goes first.
        for ( var outer = s.of.split('.').slice(0, -1) ; outer.length ; outer.pop() ) {
          var scope = outer.join('.');
          if ( scanned[scope] && scanned[scope + '.' + s.written.split('.')[0]] ) return scope + '.' + s.written;
        }
        var head = s.name.split('.')[0], rest = s.name.slice(head.length);
        var found = [ parsed.package ].concat(parsed.wild).filter(Boolean)
          .map(function(scope) { return scope + '.' + head; })
          .find(known);
        // A dotted name whose first word is no class here is a full one.
        return found ? found + rest : rest ? s.name : undefined;
      }

      Object.values(this.javaTypesCache_).forEach(function(c) {
        if ( c.parsed ) c.parsed.types.concat(c.parsed.members).forEach(function(t) { scanned[t.id] = true; });
      });
      Object.keys(this.javaTypesCache_).forEach(function(file) {
        var parsed = self.javaTypesCache_[file].parsed;
        ( parsed ? parsed.supers : [] ).forEach(function(s) {
          var target = resolve(s, parsed);
          if ( ! target ) return;
          ( byTarget[target] || ( byTarget[target] = [] ) ).push({
            file: file, line: s.line - 1, character: s.col - 1, length: s.written.length,
            sourceClassId: s.of, sourceLine: s.ofLine - 1, sourceKind: self.JAVA_SYMBOL_KINDS[s.ofKind] || 5,
            kind: s.clause === 'extends' ? 'javaExtends' : 'javaImplements'
          });
        });
      });
      return byTarget;
    },

    function getJavaUsages(classId) {
      if ( ! this.javaUsageIndex_ ) this.buildJavaUsageIndex_();
      return this.javaUsageIndex_.byTarget[classId] || [];
    },

    function buildJavaUsageIndex_() {
      var byTarget = {};
      var ids      = this.getAllClassIds();
      var self     = this;

      function record(target, source, axiomName) {
        if ( ! target ) return;
        var arr = byTarget[target] || (byTarget[target] = []);
        for ( var k = 0 ; k < arr.length ; k++ ) {
          if ( arr[k].sourceClassId === source && arr[k].axiomName === axiomName ) return;
        }
        arr.push({ sourceClassId: source, axiomName: axiomName, kind: 'usage-java' });
      }

      var CAP_IDENT = /\b([A-Z][\w]*(?:\.[A-Z][\w]*)*)\b/g;

      for ( var i = 0 ; i < ids.length ; i++ ) {
        var sourceId = ids[i];
        var cls      = this.getClass(sourceId);
        if ( ! cls ) continue;

        var javaImports = this.javaImportPaths(cls);
        if ( javaImports.length === 0 && ! (cls.model_ && cls.model_.package) ) continue;

        var importLookup = Object.create(null);
        for ( var x = 0 ; x < javaImports.length ; x++ ) {
          var imp = javaImports[x];
          if ( imp.indexOf('*') !== -1 ) continue;
          var parts = imp.split('.');
          importLookup[parts[parts.length - 1]] = imp;
        }

        self.scanJavaBlocks_(cls, function(src, axiomName) {
          CAP_IDENT.lastIndex = 0;
          var m;
          var seenThisBlock = Object.create(null);
          while ( ( m = CAP_IDENT.exec(src) ) !== null ) {
            var token = m[1];
            if ( seenThisBlock[token] ) continue;
            seenThisBlock[token] = true;

            var fullId = null;
            if ( importLookup[token] && self.classExists(importLookup[token]) ) {
              fullId = importLookup[token];
            } else if ( token.indexOf('.') !== -1 && self.classExists(token) ) {
              fullId = token;
            } else if ( cls.model_ && cls.model_.package ) {
              var candidate = cls.model_.package + '.' + token;
              if ( self.classExists(candidate) ) fullId = candidate;
            }
            if ( ! fullId || fullId === sourceId ) continue;
            record(fullId, sourceId, axiomName);
          }
        });
      }

      this.javaUsageIndex_ = { byTarget: byTarget };
    },

    function scanJavaBlocks_(cls, visit) {
      // Visit `visit(javaString, axiomName)` for every Java-bearing slot on
      // a FOAM class. Walks via FOAM's axiom APIs (getOwnAxiomsByClass)
      // first — that's the canonical way to read Method / Property axioms.
      // When the runtime boots without Java refinements (some test contexts),
      // the axioms drop `javaCode`/`javaPostSet`/etc.; fall back to the raw
      // input on cls.model_ so the scanner still works.
      function emit(name, val) {
        if ( typeof val === 'string' && val.length > 0 ) visit(val, name);
      }

      var model = cls && cls.model_ || {};

      // Top-level javaCode on the class.
      emit('javaCode', model.javaCode);

      // Methods — prefer Method axioms, fall back to model.methods raw input.
      var methodAxioms = [];
      try { methodAxioms = cls.getOwnAxiomsByClass(foam.lang.Method); } catch (e) {}
      var rawMethods = model.methods || [];
      var seenMethodNames = Object.create(null);
      for ( var i = 0 ; i < methodAxioms.length ; i++ ) {
        var ax = methodAxioms[i];
        var name = ax.name;
        seenMethodNames[name] = true;
        if ( typeof ax.javaCode === 'string' && ax.javaCode.length > 0 ) {
          emit('methods.' + name + '.javaCode', ax.javaCode);
        } else {
          // Axiom missing javaCode (no Java refinements loaded) — pull from raw input
          for ( var j = 0 ; j < rawMethods.length ; j++ ) {
            var rm = rawMethods[j];
            if ( rm && typeof rm === 'object' && rm.name === name && typeof rm.javaCode === 'string' ) {
              emit('methods.' + name + '.javaCode', rm.javaCode);
              break;
            }
          }
        }
      }
      // Pick up any raw-method entries whose Method axiom didn't materialise
      // (anonymous functions don't always become axioms). Defensive on the
      // name type — refinement metadata occasionally produces Symbol-typed
      // names on raw entries.
      for ( var j = 0 ; j < rawMethods.length ; j++ ) {
        var rm = rawMethods[j];
        if ( ! rm || typeof rm !== 'object' || typeof rm.name !== 'string' ) continue;
        if ( seenMethodNames[rm.name] ) continue;
        if ( typeof rm.javaCode === 'string' ) {
          emit('methods.' + rm.name + '.javaCode', rm.javaCode);
        }
      }

      // Properties — same pattern. Kept in sync with the known-keys list in
      // CursorAnalyzer.getBacktickBlockContext, MINUS the slots that FOAM's
      // Property refinement implements via `expression:` (javaValue and
      // javaValidateObj). Reading those triggers asJavaValue, which throws
      // when the underlying value can't be lowered to Java — fine for code
      // generation, fatal for a passive scan over every Property in the
      // registry.
      var javaPropSlots = [
        'javaCode',      'javaPreSet',  'javaPostSet',   'javaFactory',
        'javaGetter',    'javaSetter',  'javaAdapt',     'javaCompare',
        'javaAssertValue', 'javaInit',  'javaToCSV',     'javaToCSVLabel',
        'javaQueryParser', 'javaJSONParser', 'javaCSVParser',
        'javaCloneProperty', 'javaDiffProperty', 'javaFormatJSON',
        'javaCondition',
        'javaComparePropertyToObject', 'javaComparePropertyToValue',
        'javaFromCSVLabelMapping'
      ];
      var propAxioms = [];
      try { propAxioms = cls.getOwnAxiomsByClass(foam.lang.Property); } catch (e) {}
      var seenPropNames = Object.create(null);
      for ( var p = 0 ; p < propAxioms.length ; p++ ) {
        var pax = propAxioms[p];
        if ( typeof pax.name !== 'string' ) continue;
        seenPropNames[pax.name] = true;
        for ( var s = 0 ; s < javaPropSlots.length ; s++ ) {
          var slot = javaPropSlots[s];
          // Defensive try/catch: even non-expression slots can fault when
          // the underlying axiom is partially built.
          try {
            var v = pax[slot];
            if ( typeof v === 'string' && v.length > 0 ) {
              emit('properties.' + pax.name + '.' + slot, v);
            }
          } catch (e) {}
        }
      }
    },

    function scanFunctions_(cls, visit) {
      // Visit `visit(sourceString, axiomName)` for every JS function on the
      // class. Reads axioms via FOAM's getOwnAxiomsByClass — Method, Action,
      // Listener axioms expose `.code` as the live function. Property axioms
      // expose `factory` / `expression` / `preSet` / etc. Falls back to
      // model.<slot>[] raw input when an axiom has no `.code` (rare —
      // anonymous-function entries that don't materialise as axioms).
      function srcOf(v) {
        if ( ! v )                                       return '';
        if ( typeof v === 'function' )                   return v.toString();
        if ( typeof v === 'string' )                     return v;
        if ( typeof v === 'object' && typeof v.code === 'function' ) return v.code.toString();
        return '';
      }

      var axiomGroups = [
        { axiomClass: foam.lang.Method,   modelKey: 'methods',   label: 'methods'   },
        { axiomClass: foam.lang.Listener, modelKey: 'listeners', label: 'listeners' }
      ];
      if ( foam.lang.Action ) {
        axiomGroups.push({ axiomClass: foam.lang.Action, modelKey: 'actions', label: 'actions' });
      }

      var model = cls && cls.model_ || {};

      // Methods, listeners, actions — FOAM axiom path first.
      for ( var g = 0 ; g < axiomGroups.length ; g++ ) {
        var grp = axiomGroups[g];
        var seen = Object.create(null);
        var axioms = [];
        try { axioms = cls.getOwnAxiomsByClass(grp.axiomClass); } catch (e) {}
        for ( var i = 0 ; i < axioms.length ; i++ ) {
          var ax  = axioms[i];
          var src = srcOf(ax.code);
          if ( src ) visit(src, grp.label + '.' + ax.name);
          seen[ax.name] = true;
        }
        // Fallback for raw entries not materialised as axioms (rare).
        var rawArr = model[grp.modelKey];
        if ( ! Array.isArray(rawArr) ) continue;
        for ( var i = 0 ; i < rawArr.length ; i++ ) {
          var item = rawArr[i];
          var name = (item && item.name) || null;
          // Defensive: with Java refinements loaded, some raw entries carry
          // Symbol-typed `name` slots that confuse string concat.
          if ( typeof name !== 'string' ) continue;
          if ( ! name || seen[name] ) continue;
          var src = typeof item === 'function' ? item.toString() : srcOf(item.code);
          if ( src ) visit(src, grp.label + '.' + name);
        }
      }

      // Templates — keep raw-array walk; no dedicated axiom class.
      var templates = model.templates || [];
      for ( var i = 0 ; i < templates.length ; i++ ) {
        var t = templates[i];
        if ( ! t || typeof t !== 'object' ) continue;
        var name = t.name || '(anonymous)';
        var src  = srcOf(t.code);
        if ( src ) visit(src, 'templates.' + name);
      }

      // Lifecycle hooks live on the model itself.
      var lifecycle = ['init', 'initE', 'installInClass', 'installInProto'];
      for ( var s = 0 ; s < lifecycle.length ; s++ ) {
        var src = srcOf(model[lifecycle[s]]);
        if ( src ) visit(src, lifecycle[s]);
      }

      // Property functions — Property axiom path first.
      var propFnSlots = ['factory', 'expression', 'preSet', 'postSet', 'value',
                         'view', 'tableCellFormatter', 'labelFormatter',
                         'assertValue', 'adapt'];
      var propAxioms  = [];
      try { propAxioms = cls.getOwnAxiomsByClass(foam.lang.Property); } catch (e) {}
      var seenProp = Object.create(null);
      for ( var p = 0 ; p < propAxioms.length ; p++ ) {
        var pax = propAxioms[p];
        seenProp[pax.name] = true;
        for ( var s = 0 ; s < propFnSlots.length ; s++ ) {
          var src = srcOf(pax[propFnSlots[s]]);
          if ( src ) visit(src, 'properties.' + pax.name + '.' + propFnSlots[s]);
        }
      }
      var rawProps = model.properties || [];
      for ( var p = 0 ; p < rawProps.length ; p++ ) {
        var rp = rawProps[p];
        if ( ! rp || typeof rp !== 'object' || ! rp.name ) continue;
        if ( seenProp[rp.name] ) continue;
        for ( var s = 0 ; s < propFnSlots.length ; s++ ) {
          var src = srcOf(rp[propFnSlots[s]]);
          if ( src ) visit(src, 'properties.' + rp.name + '.' + propFnSlots[s]);
        }
      }
    }
  ]
});
