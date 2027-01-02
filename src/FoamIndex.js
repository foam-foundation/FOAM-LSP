/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// How it finds classes, refinements, services and journals: docs/index.md.

foam.CLASS({
  package: 'foam.parse.lsp',
  name: 'FoamIndex',

  documentation: 'Query layer over the FOAM runtime class registry for LSP handlers.',

  constants: {
    // A java type's keyword -> its LSP SymbolKind; any other is a class (5).
    JAVA_SYMBOL_KINDS: { 'interface': 11, 'enum': 10 },
    // lib member list -> LSP SymbolKind, for a class FOAM did not build.
    MEMBER_SYMBOL_KINDS: { properties: 7, methods: 6, actions: 24, listeners: 24, values: 22, constants: 14 },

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
      name: 'waitingRunning_',
      documentation: 'Class ID → { model, named } of a class the LSP runs on that did not build, as it names a class that is not there yet or has a bug (replaceRunning_).',
      factory: function() { return Object.create(null); }
    },
    {
      name: 'scripts_',
      documentation: 'The ids that the foam.SCRIPT calls of each file read for declarations_ have or register.',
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
      documentation: 'File path → the flags and pom it was indexed under, for every .js file the poms name that is on disk, one that does not parse or may not be read included, and each sub-pom that may not be read. See getIndexedFiles.'
    },
    {
      name: 'rawModelFiles_',
      documentation: 'Raw file models read for their deprecated: marker, keyed by file path: { mtimeMs, models }. See rawModelOf_.',
      factory: function() { return {}; }
    },
    {
      name: 'rawModelParser_',
      documentation: 'Reads the models of a file from its tree, for rawModelOf_.',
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
        var cls = this.classExists(id) ? foam.maybeLookup(id) : null;
        // A relationship's id is registered and is no class.
        return cls && cls.getAxiomByName ? cls : null;
      } catch ( e ) {
        require('./logError').logLspError('getClass ' + id, e);
        return null;
      }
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

    function readDeclarationsInTurns() {
      /**
       * What declarations_ reads, in turns that let other requests run: a question that
       * needs it all does not hold the server while the files are read.
       */
      var self = this;
      if ( this.declFiles_ ) return Promise.resolve();
      return this.declReading_ || ( this.declReading_ = ( async function() {
        var files = self.sourceFiles_(), into = Object.create(null);
        // The files saved meanwhile are read again.
        var saved = self.declSaved_ = new Set();
        await require('../lib/inTurns')(files.js, function(f) { if ( ! self.declFiles_ ) self.readDeclarations_(f, into); });
        // declarations_ may have been asked for in between, and has read them all.
        if ( ! self.declFiles_ ) {
          self.srcJava_   = files.java;
          self.declFiles_ = into;
          saved.forEach(function(f) { self.readDeclarations_(f); });
          if ( self.declMoved_ ) self.refreshDeclarations();
        }
      } )().finally(function() { self.declSaved_ = self.declReading_ = null; self.declMoved_ = false; }));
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
        this.scripts_[file] = root && text.indexOf('foam.SCRIPT') !== -1 ? decl.scriptIds(root) : [];
      } catch ( e ) {
        delete out[file];
        delete this.scripts_[file];
        if ( e.code !== 'ENOENT' ) require('./logError').logLspError('declarations of ' + file, e);
      }
    },

    function scriptDeclared(id) {
      /** Whether a foam.SCRIPT has or registers this id, which `requires:` may name. */
      this.declarations_();
      // Of the files declarations_ holds: a reading before it may have read one that is gone.
      return Object.keys(this.declFiles_).some(function(f) { return ( this.scripts_[f] || [] ).indexOf(id) !== -1; }, this);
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
      // What readDeclarationsInTurns has read so far may be older than the disk.
      if ( this.declReading_ ) this.declMoved_ = true;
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
        // Its stamp is new now, and would hide the old text from the refresh after the reading.
        if ( this.declSaved_ ) this.declSaved_.add(f);
        changed++;
      }, this);
      for ( var file in store ) {
        if ( live.has(file) ) continue;
        delete store[file];
        delete this.declStamps_[file];
        delete this.scripts_[file];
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
       * Names of axiom slots whose string value is a class id.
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
       * 'Transaction Details'` was read as a class ref. Stick to
       * the canonical list so text that is no class id is not read as one.
       * Add a custom slot that holds a class id to this list.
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
      if ( ! cls ) return [];
      return cls.getAxiomsByClass(foam.lang.Property);
    },

    function getMethods(classId) {
      /** Returns method axioms for a class. */
      var cls = this.getClass(classId);
      if ( ! cls ) return [];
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
      if ( ! cls ) return [];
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
      // A relationship's short name gives no class, and its id still says where it is.
      return cls ? cls.id : this.classExists('foam.lang.' + name) ? 'foam.lang.' + name : name;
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
        // A class the LSP runs on keeps the model of a refinement that its file no longer has.
        if ( ! refModel || ! refModel.refines || ! refModel.name || refModel.removed_ ) continue;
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
       *  object (side 'source' / 'target') becomes, for `rel`, a relationship's
       *  model: { hostClassId, propertyClassId }, or null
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
      if ( ! cls ) return info;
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

    function getConstantDoc(classId, name) {
      /** The hover of a constant: its type, value and documentation, or null when the class has none of the name. */
      var cls = this.getClass(classId), axiom = cls && cls.getAxiomByName(name);
      if ( ! axiom || ! foam.lang.Constant.isInstance(axiom) ) return null;
      var value = axiom.value, simple = [ 'number', 'string', 'boolean' ].indexOf(typeof value) !== -1;
      var md = '**' + name + '** (constant' + ( axiom.type ? ' `' + axiom.type + '`' : '' ) + ')\n\n';
      if ( axiom.documentation ) md += axiom.documentation + '\n\n';
      if ( simple ) {
        var shown = typeof value === 'string' ? JSON.stringify(value.length > 200 ? value.slice(0, 200) + '...' : value) : String(value);
        // A code span that holds a backtick needs two around it.
        md += 'Value: ' + ( shown.indexOf('`') === -1 ? '`' + shown + '`' : '`` ' + shown + ' ``' ) + '\n';
      }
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
      if ( ! cls ) return null;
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
      if ( ! cls ) return null;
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
       * Most files never mention the marker, so a file whose text lacks the word
       * 'deprecated' is cached as having no models without being parsed.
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
          The rows of a services.jrl (serviceRows_) drop with it. */
      this.jrlUsageIndex_ = null;
      if ( savedPath && /(^|[\/\\])services\.jrl$/.test(savedPath) ) {
        this.services_    = null;
        this.symbolIndex_ = null;   // service names are symbols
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
      // By names from source, which may be `constructor` or `toString`.
      this.fileIndex_ = Object.create(null);
      this.libIndex_ = Object.create(null);
      this.refinementIndex_ = Object.create(null);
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

      // A cold file-model cache means parsing ~4000 files one by one. A first
      // walk that only lists the files lets workers parse them in parallel.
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
          this.fileModelReads_ = ( this.fileModelReads_ || 0 ) + Object.keys(got).length;
        }
        this.fileIndex_ = Object.create(null); this.libIndex_ = Object.create(null); this.refinementIndex_ = Object.create(null);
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
       * found, from its syntax tree: the refinement's own identity and its target.
       */
      try {
        // One in a folder that may not be read is there: rename has to know of it.
        try { fs_.statSync(filePath); } catch ( e ) { if ( e.code === 'ENOENT' || e.code === 'ENOTDIR' ) return; }
        if ( this.collectedFiles_ ) { this.collectedFiles_.push(filePath); return; }
        if ( ! this.pomFiles_ ) this.pomFiles_ = {};
        this.pomFiles_[filePath] = { flags: fileFlags, pomFile: pomFile, pomEntryName: pomEntryName };
        if ( ! this.libIndex_ ) this.libIndex_ = Object.create(null);
        var models = this.fileModelSummary_(filePath, fs_);
        if ( ! this.refinementIndex_ ) this.refinementIndex_ = Object.create(null);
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
            // A file adds to one LIB in several calls, some of which only run on another platform.
            var before = models.slice(0, i).filter(function(b) { return b.type_ === 'LIB' && b.name === m.name; });
            var all    = function(key) { return Array.from(new Set(before.concat([ m ]).flatMap(function(b) { return b[key] || []; }))); };
            this.libIndex_[m.name] = {
              path:      filePath,
              line:      ( before[0] || m ).sourceLine_ || 0,
              methods:   all('methods'),
              constants: all('constants')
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
            var refines = this.langId_(m.refines);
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
            var declared = this.declaredIn_ || ( this.declaredIn_ = Object.create(null) );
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
       * else from the file's syntax tree, which then refreshes the cache. fileChanges_
       * counts the files read for the first time or with another mtime or size than the
       * last time, cached or not.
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
      this.fileModelReads_ = ( this.fileModelReads_ || 0 ) + 1;
      var rows = this.modelRows_(disk ? disk.read(filePath) : fs_.readFileSync(filePath, 'utf8'));
      if ( disk ) disk.put(filePath, st, rows);
      return rows;
    },

    function modelRows_(text) {
      /** The fileModelSummary_ rows for a file's text, one row per model. */
      if ( text.indexOf('foam.') === -1 ) return [];
      var decl = require('../lib/read/declarations'), root;
      try { root = require('../lib/read/tree').parse(text).tree; }
      catch ( e ) {
        if ( ! ( e instanceof RangeError ) ) throw e;
        require('./logError').logLspError('models: file nested too deep', e);
        return [];
      }
      var lineOf = decl.lines(text);
      return decl.calls(root, true).map(function(c) {
        var keys = decl.keys(c.model);
        var str  = function(k) { return keys.has(k) ? decl.str(keys.get(k).value) : undefined; };
        var names = function(k, strings) {
          return keys.has(k) ? decl.elements(keys.get(k).value, strings, true).map(function(e) { return e.name; }) : [];
        };
        var row = { type_: c.type, name: str('name'), package: str('package'), refines: str('refines'), sourceLine_: lineOf(c.at) };
        if ( c.type === 'RELATIONSHIP' && ! row.name && str('sourceModel') ) {
          var id = decl.idOf(c.type, keys);
          row.name    = id.slice(id.lastIndexOf('.') + 1);
          row.package = row.package || id.slice(0, Math.max(0, id.lastIndexOf('.')));
        }
        // A package or a refines that is no string leaves the class without an id, not with a wrong one.
        if ( [ 'package', 'refines' ].some(function(k) { return keys.has(k) && str(k) === undefined; }) ) row.name = undefined;
        if ( c.type === 'LIB' ) {
          row.methods   = names('methods', false);
          row.constants = names('constants', true);
        }
        return row;
      });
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
       * file-models rows depend on the file's text alone, so in a git checkout
       * (__foamLSPRepo__, bin/lsp-start.js) they are keyed by blob sha in
       * models-<repo>-<key>.json, one for all worktrees. The other caches depend on
       * the registry or are keyed by path, and stay per project.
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
              return this.files[seen.sha];
            }
            var hit = this.files[f];
            return hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size ? hit.value : undefined;
          },
          read: function(f) {
            return repo ? ( last || blob(f) ).buf.toString('utf8') : fs_.readFileSync(f, 'utf8');
          },
          put: function(f, st, value) {
            if ( repo ) this.files[last.sha] = value;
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
      // The line and column of the `name: 'entryName'` slot of a files: entry of
      // the pom.js. Cached per pom file.
      if ( ! this.pomEntryLineCache_ ) this.pomEntryLineCache_ = {};
      var cache = this.pomEntryLineCache_[pomFile];
      if ( ! cache ) {
        cache = this.pomEntryLineCache_[pomFile] = {};
        try {
          var text = require('fs').readFileSync(pomFile, 'utf8');
          var lineOf = require('../lib/read/declarations').lines(text);
          require('../lib/read/outline').pom(text).files.forEach(function(e) {
            if ( ! e.name || cache[e.name.value] ) return;
            var line = lineOf(e.name.start);
            cache[e.name.value] = { line: line, character: e.name.start - text.lastIndexOf('\n', e.name.start) - 1 };
          });
        } catch ( e ) { require('./logError').logLspError('pom entry positions ' + pomFile, e); }
      }
      return cache[entryName] || null;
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
            if ( e.code === 'ENOENT' || e.code === 'ENOTDIR' ) continue;
            // What it lists is unknown, so the pom itself stands for its files: rename has to know of it.
            if ( e.code && ! this.collectedFiles_ ) ( this.pomFiles_ || ( this.pomFiles_ = {} ) )[projPomPath] = { flags: split, pomFile: pomPath, pomEntryName: projName, shutPom: true };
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
      /** 0-based line of a class's foam.CLASS/ENUM/INTERFACE call, from the
       *  file index. 0 if unknown. */
      if ( ! this.fileIndex_ ) this.buildFileIndex();
      var entry = this.fileIndex_[classId];
      if ( entry ) return entry.line || 0;
      var found = this.declaredClass(classId);
      return found ? found.row.ln - 1 : 0;
    },

    function jobEnded_(job) {
      /** Whether a startJob_ job's process has exited or run past two minutes. */
      return job.child.exitCode !== null || job.child.signalCode !== null || Date.now() - job.startedAt >= 120000;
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
       * each boot foam3's core and the LSP classes (no project models), and parse
       * their share in the manner `mode` names: 'models' (fileModelSummary_ rows).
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
      return [ this.getAllClassIds().slice().sort().join('\n') ];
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
       * lines come from the file's syntax tree (memberSightings_); the class
       * line comes from getClassLine. Always returns a valid object
       * so handlers never special-case null — falls back to the class line.
       */
      var filePath = this.getFilePath(classId);
      var declared = this.getDeclaringFile(classId);
      var uri      = declared ? 'file://' + declared : '';
      var line     = this.getClassLine(classId);
      var character = 0;

      if ( memberName && filePath ) {
        var rec = this.memberPosition(filePath, classId, memberName, kind);
        // Another class of the file may write the same name. Only one above this class counts, and last.
        if ( rec && rec.id !== classId && ! this.isSelfOrAbove_(classId, rec.id || rec.refines) ) rec = null;
        if ( ! rec || rec.id !== classId ) {
          // Not in the class's own file. A member is just as often declared in
          // a refinement of the class, living in another file entirely —
          // User.twoFactorEnabled is declared in UserRefinements.js, not in
          // User.js. Falling back to the class line sent every one of those to
          // the top of the wrong file.
          var refPos = this.refinementMemberPosition_(classId, memberName, kind);
          if ( refPos ) return refPos;

          var relPos = kind === 7 && this.relationshipPosition_(classId, memberName);
          if ( relPos ) return relPos;

          var cls     = this.getClass(classId);
          var definer = cls && ( kind === 6 || kind === 7 ) &&
            this.findDefiner(cls, memberName, kind === 6 ? 'methods' : 'properties');
          // `rec` is the first of the file with the name, which another class can declare.
          var here = kind === 6 && definer && this.memberSightings_(filePath, memberName, kind)
            .some(function(r) { return ( r.id || r.refines ) === definer; });
          if ( kind === 6 && ! here ) {
            // Method absent from the .js model — resolve to its Java impl.
            var jp = this.getJavaMemberPosition_(classId, memberName, definer);
            if ( jp ) return jp;
          }

          if ( definer && definer !== classId && this.getFilePath(definer) ) return this.getSymbolPosition(definer, memberName, kind);
        }
        if ( rec ) { line = rec.line; character = rec.col || 0; }
      }
      return { uri: uri, line: line, character: character };
    },

    function isSelfOrAbove_(classId, other, opt_seen) {
      /** Whether `other` is classId, a class above it, or a trait one of those takes in, itself or through another. */
      var self = this, full = other && this.fullIdOf(other), seen = opt_seen || new Set();
      if ( classId === full ) return true;
      if ( seen.has(classId) ) return false;
      seen.add(classId);
      return this.getInheritanceChain(classId).some(function(id) {
        var model = self.getClass(id).model_;
        return id === full || [].concat(model.mixins || [], model.implements || []).some(function(t) {
          return self.isSelfOrAbove_(self.fullIdOf(t.path || t), full, seen);
        });
      });
    },

    function relationshipPosition_(classId, memberName) {
      /** { uri, line, character } of the foam.RELATIONSHIP that gives the class this property, or null. */
      var chain = this.getInheritanceChain(classId);
      var rel = chain.length && this.getClass(classId).getAxiomsByClass(foam.dao.Relationship).find(function(r) {
        return r.forwardName === memberName && chain.indexOf(r.sourceModel) !== -1 ||
          r.inverseName === memberName && chain.indexOf(r.targetModel) !== -1;
      });
      var found = rel && this.declaredClass(rel.id);
      return found ? { uri: 'file://' + found.file, line: found.row.ln - 1, character: 0 } : null;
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

    function memberPosition(filePath, classId, memberName, kind) {
      /**
       * { line, col } where the file writes the member: in `classId`'s own model,
       * else the first that does, else null. A file of several may repeat a name.
       */
      var seen = this.memberSightings_(filePath, memberName, kind);
      return seen.find(function(r) { return r.id === classId; }) || seen[0] || null;
    },

    function memberSightings_(filePath, memberName, kind) {
      /**
       * Where a file writes the member, one row per model that does: { id, refines,
       * line, col }. Kinds are LSP's (7=Property, 6=Method, 22=EnumMember,
       * 24=Action or Listener) and 'messages'. Cached on the file's mtime, so an edit made outside
       * the editor is seen.
       */
      var fs_ = require('fs'), mtime;
      try { mtime = fs_.statSync(filePath).mtimeMs; }
      catch ( e ) { return []; }
      if ( ! this.memberCache_ ) this.memberCache_ = {};
      var entry = this.memberCache_[filePath];
      if ( ! entry || entry.mtimeMs !== mtime ) {
        try {
          var text = fs_.readFileSync(filePath, 'utf8');
          var outline = require('../lib/read/outline'), lineOf = require('../lib/read/declarations').lines(text);
          var cache = foam.parse.lsp.FileModelCache.create();
          entry = this.memberCache_[filePath] = { mtimeMs: mtime, models: cache.parseFileModels(text).map(function(m) {
            var members = {};
            [ 'properties', 'methods', 'values', 'actions', 'listeners', 'messages' ].forEach(function(key) {
              members[key] = outline.members(m, key).map(function(e) {
                return { name: e.name, line: lineOf(e.nameStart), col: e.nameStart - text.lastIndexOf('\n', e.nameStart) - 1 };
              });
            });
            return { id: m.refines ? null : cache.getClassId(m), refines: m.refines, line: m.sourceLine_, members: members };
          }) };
        } catch ( e ) {
          require('./logError').logLspError('member positions ' + filePath, e);
          return [];
        }
      }
      var keys = kind === 'messages' ? [ 'messages' ] : kind === 7 ? [ 'properties' ] : kind === 22 ? [ 'values' ] :
        kind === 24 ? [ 'actions', 'listeners', 'methods' ] : [ 'methods', 'listeners' ];
      var out = [];
      entry.models.forEach(function(m) {
        for ( var i = 0 ; i < keys.length ; i++ ) {
          var hit = m.members[keys[i]].find(function(e) { return e.name === memberName; });
          if ( hit ) {
            out.push({ id: m.id, refines: m.refines, modelLine: m.line, line: hit.line, col: hit.col });
            return;
          }
        }
      });
      return out;
    },

    function dropRefinementsFrom_(filePath) {
      /** Remove every refinementIndex_ row that `filePath` contributed, ahead
       *  of that file being indexed again. refinedBy_ (path -> refined ids)
       *  names the rows to touch, so the call costs nothing for the ~4000
       *  files at boot that refine nothing. */
      var targets = this.refinedBy_ && this.refinedBy_[filePath];
      if ( ! targets ) return;
      delete this.refinedBy_[filePath];
      var idx = this.refinementIndex_ || Object.create(null);
      for ( var i = 0 ; i < targets.length ; i++ ) {
        var rows = idx[targets[i]];
        if ( ! rows ) continue;
        rows = rows.filter(function(r) { return r.path !== filePath; });
        if ( rows.length ) idx[targets[i]] = rows; else delete idx[targets[i]];
      }
    },

    function getIndexedFiles() {
      /** Every .js file the poms name, loaded in this process or not, those with
       *  no model (a script, a foam.LIB) and those that may not be read included. */
      var fs_ = require('fs'), rows = this.pomFiles_ || {};
      // A sub-pom that can be read now lists files the index has not seen.
      var opened = Object.keys(rows).some(function(p) {
        if ( ! rows[p].shutPom ) return false;
        try { fs_.accessSync(p, fs_.constants.R_OK); return true; } catch ( e ) { return e.code === 'ENOENT' || e.code === 'ENOTDIR'; }
      });
      if ( ! this.fileIndex_ || opened ) this.buildFileIndex();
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
      /** The files that may declare the relationship of this id: what is read from a file can lack the forward name. */
      var files = this.relationshipFiles_ || {};
      return Object.keys(files).filter(function(f) {
        return files[f].some(function(own) { return own === id || id.indexOf(own.replace(/Relationship$/, '')) === 0; });
      });
    },

    function refinementMemberPosition_(classId, memberName, kind) {
      /**
       * { uri, line, character } of a member declared in a REFINEMENT of
       * `classId`, or null. Refinements are indexed by target at file-index
       * build time; each carries the line of its own model, which tells it from
       * the class that shares its file (ActionView.js declares `buttonStyle` both
       * in ActionView and in its refinement of foam.lang.Action).
       */
      if ( ! this.fileIndex_ ) this.buildFileIndex();
      var refs = this.refinementIndex_ && this.refinementIndex_[classId];
      if ( ! refs || ! refs.length ) return null;

      for ( var i = 0 ; i < refs.length ; i++ ) {
        var r   = refs[i];
        var rec = this.memberSightings_(r.path, memberName, kind).find(function(s) { return s.modelLine === r.line; });
        if ( rec ) return { uri: 'file://' + r.path, line: rec.line, character: rec.col };
      }
      return null;
    },

    function getJavaMemberPosition_(classId, memberName, opt_definer) {
      /**
       * { uri, line, character } of a method implemented in a sibling .java
       * (no JS axiom), or null. Walks the inheritance chain so an inherited
       * Java method resolves to the declaring class's .java. Grammar-based
       * via JavaParser (scanJavaFile_); lines are 0-based.
       */
      var chain = this.getInheritanceChain(classId);
      for ( var c = 0 ; c < chain.length ; c++ ) {
        // From the class whose model writes it on, Java holds what that class overrides.
        if ( c && chain[c] === opt_definer ) break;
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
      if ( memberName && ! this.getClass(classId) && this.declaredClass(classId) ) return this.writtenMember_(classId, memberName);
      if ( memberName ) {
        kind = this.memberKind_(classId, memberName);
        // A constant: the loaded class does not say which interface it comes from, the files do.
        if ( ! kind ) return this.writtenMember_(classId, memberName, 'constants');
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

    function writtenMember_(classId, memberName, opt_kind) {
      /** symbolInfo_'s answer for a member (of one kind) as the files write it, or null. */
      var m = this.getWorld().member(classId, memberName);
      return m.state === 'yes' && this.MEMBER_SYMBOL_KINDS[m.kind] && ( ! opt_kind || m.kind === opt_kind ) ? {
        classId: classId, memberName: m.name, uri: 'file://' + m.file.path,
        line: m.line, character: m.column, kind: this.MEMBER_SYMBOL_KINDS[m.kind]
      } : null;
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
       * fileText: the raw file text, whose syntax tree gives the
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
      // None has it when the parent lost the property since this class was built. FObject extends itself.
      var parents = cls.model_.extends ? this.getInheritanceChain(cls.model_.extends) : [], self = this;
      return parents.find(function(id) {
        return self.getClass(id).getOwnAxiomsByClass(foam.lang.Property).some(function(p) { return p.name === propName; });
      }) || 'foam.lang.FObject';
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
      try {
        this.serviceRows_().forEach(function(r) {
          out.push({ name: r.name, kind: 13, classId: '', containerName: 'services.jrl', filePath: r.file, line: r.line || 0 });
        });
      } catch ( e ) {
        require('./logError').logLspError('service symbols', e);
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

    function runModels_(text) {
      /**
       * The objects a file passes to its foam.X calls, for reregisterFiles: registering
       * a class needs its real functions, which only running the file gives. Each call is
       * run alone when the file has a syntax error. What a script reaches for outside FOAM
       * gets a stand-in that does nothing, so a `process.exit` in a test runner does not
       * stop the server.
       */
      var models = [];
      var capture = function(type) {
        return function(m) {
          if ( ! m || type === 'SCRIPT' || type === 'POM' || ( type === 'LIB' && ! m.name ) ) return;
          m.type_ = type;
          if ( type === 'RELATIONSHIP' && ! m.name && m.sourceModel ) {
            var s = m.sourceModel, t = m.targetModel || '';
            m.package = m.package || s.substring(0, s.lastIndexOf('.'));
            m.name = s.split('.').pop() + t.split('.').pop() + 'Relationship';
          }
          if ( type === 'RELATIONSHIP' ) m.class = m.class || 'foam.dao.Relationship';
          models.push(m);
        };
      };
      var foamProxy = new Proxy(Object.create(foam), {
        get: function(target, prop) {
          if ( typeof prop === 'string' && /^[A-Z][A-Z0-9_]*$/.test(prop) ) return capture(prop);
          // Model.js reads foam.boot.buildClass, and FOAM deletes foam.boot once it has booted.
          if ( prop === 'boot' && ! target.boot ) return { buildClass: { name: 'buildClass' } };
          return target[prop];
        }
      });
      var context = {
        foam: foamProxy,
        process: {
          argv: [], env: {}, platform: process.platform, version: process.version, versions: process.versions,
          exit: function() {}, on: function() {}, once: function() {}, cwd: function() { return process.cwd(); },
          nextTick: function() {}, stdout: { write: function() {} }, stderr: { write: function() {} }
        },
        require: undefined, module: undefined, exports: undefined,
        setTimeout: function() {}, setInterval: function() {}, setImmediate: function() {}
      };
      var run = function(code) { with ( context ) { eval(code); } };
      try { run(text); }
      catch ( e ) {
        // A reader must not take a class missing from them as removed.
        models.partial = true;
        // A syntax error stops all of it; a later error leaves what ran before.
        if ( e instanceof SyntaxError && ! models.length ) {
          var tree = require('../lib/read/tree').parse(text).tree;
          require('../lib/read/declarations').calls(tree).forEach(function(c) {
            try { run(text.slice(c.node.start, c.node.end)); }
            catch ( e2 ) { require('./logError').logLspError('reindex: a block of a broken file', e2); }
          });
        }
      }
      // The functions run later and look names up here: emptied, they find the real foam,
      // require and timers.
      Object.keys(context).forEach(function(k) { delete context[k]; });
      return models;
    },

    function langId_(name) {
      /** The full id of a foam.lang class written by its short name (`refines: 'FObject'`), any other name as it is. */
      return name && name.indexOf('.') === -1 && this.classExists('foam.lang.' + name) ? 'foam.lang.' + name : name;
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
      var asked = this.registeredModels_, keeps = this.lspRuns_(), files = this.fileIndex_ || Object.create(null), self = this;
      var touched = Object.create(null), gone = Object.create(null), ids = [], refined = [];
      var idOf = function(m) { return ( m.package ? m.package + '.' : '' ) + m.name; };
      this.noteUnbuilt_();
      // What the files declared before, kept current from one file to the next.
      var before = this.latestModels_();
      // By source file, so that each file looks at its own and not at all of them.
      var declared = {};
      var declare = function(id) {
        var source = before[id].source;
        if ( before[id].refines ) before[id].refines = self.langId_(before[id].refines);
        if ( source ) ( declared[source] || ( declared[source] = [] ) ).push(id);
      };
      Object.keys(before).forEach(declare);
      // Two files can declare one id (foam.u2.Router): the one the boot took keeps winning while its
      // file has it, and the other is remembered for when it no longer does.
      var shadows = this.shadows_ || ( this.shadows_ = Object.create(null) );
      var booted = this.bootSources_;
      if ( ! booted ) {
        booted = this.bootSources_ = Object.create(null);
        for ( var b in before ) booted[b] = before[b].source;
      }
      var failed = Object.create(null), news = false, all = [];
      Object.keys(asked).forEach(function(id) { if ( ! foam.USED[id] && ! foam.UNUSED[id] ) failed[id] = true; });
      var note = function(save) {
        var models = save.models, filePath = save.filePath, own = Object.create(null);
        // The text these waited with is an older one now.
        Object.keys(self.waitingRunning_).forEach(function(id) { if ( self.waitingRunning_[id].model.source === filePath ) delete self.waitingRunning_[id]; });
        var saved = models.filter(function(m) {
          if ( ! m.name || /^(LIB|RELATIONSHIP)$/.test(m.type_) ) return false;
          if ( m.refines || ! self.isBootClass_(idOf(m)) ) return true;
          if ( m.package ) console.error('[LSP] ' + idOf(m) + ': FOAM is built from this class, so an edit shows after a restart');
          return false;
        });
        saved.forEach(function(m) {
          m.id     = idOf(m);
          m.source = filePath;
          if ( m.refines ) m.refines = self.langId_(m.refines);
          // A block can refine the class it is named after, which keeps the slot. Of two refinements FOAM keeps the last.
          if ( ! own[m.id] || ! m.refines || own[m.id].refines ) own[m.id] = m;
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
          if ( ! old || old.source !== filePath || ( ! now && models.partial ) ) return;
          // The index keeps one path of an id that two files declare: declaredIn_ has both.
          var declares = ( files[id] && files[id].path === filePath ) || ( ( self.declaredIn_ || Object.create(null) )[id] || {} )[filePath];
          if ( ! now && ! old.type_ && ! declares ) return;
          // The junction of a relationship in this file: its row is that of the block refining it.
          if ( ! now && ! old.type_ && saved.some(function(m) { return m.refines === id; }) ) return;
          if ( keeps(old.refines || id) ) {
            // The running class keeps what a removed refinement gave it, until a save of the class.
            // Its model stays: the id may be one that another file declares too.
            if ( old.refines && ! now ) { old.removed_ = true; self.invalidate(id); }
            return;
          }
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
          // A change to a class the LSP runs on reaches no other in rebuildDependents_, so that one counts too.
          if ( ! before[id] || failed[id] || keeps(own[id].refines || id) ) news = true;
          // Moved here while its older text waits.
          if ( ! own[id].refines ) delete self.waitingRunning_[id];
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
          all.push({ model: m, named: saved.filter(function(r) { return r.refines === m.id && r.id === m.id; }) });
        });
      };
      saves.forEach(function(save) {
        try { note(save); }
        catch ( e ) { require('./logError').logLspError('re-register ' + save.filePath, e); }
      });
      // What a class is built from first, or it would miss the edit.
      var ordered = [], seen = new Set(), byId = Object.create(null), place = function(s) {
        if ( seen.has(s) ) return;
        seen.add(s);
        self.namesIn_(s.model).concat(s.model.refines || []).forEach(function(id) { ( byId[id] || [] ).forEach(place); });
        ordered.push(s);
      };
      // By the class they change: a mixin is copied into a class when that is built, so with its refinements.
      [ false, true ].forEach(function(refines) {
        all.forEach(function(s) {
          var id = s.model.refines || s.model.id;
          if ( !! s.model.refines === refines ) ( byId[id] || ( byId[id] = [] ) ).push(s);
        });
      });
      all.forEach(place);
      var whole = Object.create(null), built = Object.create(null), cache = foam.__context__.__cache__;
      ordered = ordered.filter(function(s) { return keeps(s.model.refines || s.model.id); });
      ordered.forEach(function(s) {
        // A class replaced above has all its refinements, one of these files too.
        if ( whole[s.model.refines] ) return;
        var isNew = ! s.model.refines && ! cache[s.model.id];
        try {
          var replaced = whole[s.model.id] = self.replaceRunning_(s.model, s.named);
          if ( replaced || isNew ) built[s.model.id] = true;
        } catch ( e ) { require('./logError').logLspError('register ' + s.model.id + ' again', e); }
      });
      // What FOAM refused may have been missing what a save adds (the enum of a property, say).
      // Only a save that adds or mends a class can change that: each try is slow, and logs why it fails.
      if ( news ) this.refused_().forEach(function(id) { touched[id] = true; });
      var rebuilt = this.rebuildDependents_(touched, gone), waiting = this.waitingRunning_;
      // Some classes the LSP runs on are built from others (foam.lang.CurrencyCode from
      // foam.mlang.Expressions), which are registered only now: those go again.
      var again = new Set(rebuilt);
      ordered.forEach(function(s) {
        if ( ! built[s.model.id] || s.model.refines || ! self.namesIn_(s.model).some(function(id) { return again.has(id); }) ) return;
        again.add(s.model.id);
        waiting[s.model.id] = { model: s.model, named: s.named };
      });
      if ( news || Object.keys(waiting).some(function(id) {
        return self.namesIn_(waiting[id].model).some(function(name) { return rebuilt.indexOf(name) !== -1; });
      }) ) rebuilt = rebuilt.concat(this.retryRunning_());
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
      var shadow = ( this.shadows_ || Object.create(null) )[id], self = this;
      var paths = Object.keys(( this.declaredIn_ || Object.create(null) )[id] || {}).filter(function(p) {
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
      var table = [ this.registeredModels_, foam.UNUSED, foam.USED ].find(function(t) { return Object.hasOwn(t, id) && t[id]; });
      return table && table[id];
    },

    function latestModels_() {
      /** Id → latestModel_, for every id. */
      return Object.assign(Object.create(null), foam.USED, foam.UNUSED, this.registeredModels_);
    },

    function forgetModel_(id, filePath) {
      /** Drops the model of a class or refinement its file no longer has. */
      [ foam.USED, foam.UNUSED, this.registeredModels_ ].forEach(function(table) { delete table[id]; });
      var row = ( this.fileIndex_ || Object.create(null) )[id];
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
      if ( ! cls || ! cls.axiomMap_ ) return [];   // not built (a function), or no class: nothing installed yet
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

    function registerAgain_(m, opt_out) {
      /**
       * foam.CLASS / ENUM / INTERFACE for a model whose id may be registered already, unless
       * opt_out says the caller took the old class out.
       * True if that took out inner classes, which are back once the class is built.
       */
      var had = false;
      // In neither of FOAM's tables after a build: FOAM refused it (refused_). Two files can
      // hold one refinement id (a move, saved one file at a time): the saved one stays the latest.
      if ( ! this.registeredModels_[m.id] ) this.registeredModels_[m.id] = m;
      delete foam.USED[m.id];
      // FOAM asserts on a second registration of an id.
      if ( ! m.refines && ! opt_out ) had = this.dropClass_(m.id);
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
      var cache = foam.__context__.__cache__, latest = this.latestModels_(), now = Object.create(null), self = this;
      var replaced = Object.create(null);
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
      var kept = Object.create(null), self = this;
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

    function takeOver_(cls, old) {
      /**
       * Makes the instances of a replaced class those of the new one, and those of the classes that one
       * replaced: each class holds axioms made by the type they had then. FOAM merges a property with its
       * parent's only when their cls_ is one class. It asks isInstance by cls_ too, and keeps the answer for
       * a class by its id, which is the same for both, so the classes built on the old one count too.
       */
      var older = ( old.private_.lspReplaced || [] ).concat(new WeakRef(old.prototype)).filter(function(r) {
        var proto = r.deref();
        if ( proto ) proto.cls_ = cls;
        return proto;
      });
      cls.private_.lspReplaced = older;
      ( cls.private_.isSubClassCache || ( cls.private_.isSubClassCache = {} ) )[cls.id] = true;
    },

    function replaceRunning_(m, named) {
      /**
       * registerAgain_ for a class the LSP runs on, with its refinements, or for a refinement of one. When the new one
       * does not build (a typo, or foam.lang.Import and FObjectArray, which FOAM needs to build them), the old one
       * stays: without it nothing else builds. True for a class that was replaced.
       * named: the refinements in the file of m that have its name. FOAM's tables hold one
       * model of an id, the class, so they are not found there.
       */
      var cache = foam.__context__.__cache__, old = m.refines ? null : cache[m.id];
      if ( ! old ) {
        this.refineInPlace_(m);
        this.build_(m.id);
        return false;
      }
      var pkg = foam.package.ensurePackage(globalThis, m.package), held = {}, used = foam.USED[m.id], unused = foam.UNUSED[m.id];
      var slot = Object.getOwnPropertyDescriptor(pkg, m.name), ends = this.relationshipsOn_(m.id);
      // foam.lang classes are registered by their short name too.
      [ m.id ].concat(m.package === 'foam.lang' ? m.name : [], this.ownAxioms_(m.id).map(function(a) { return m.id + '.' + a.name; })).
        forEach(function(k) { if ( k in cache ) held[k] = cache[k]; delete cache[k]; });
      this.registerAgain_(m, true);
      // FOAM keeps no hold on a class that fails half way, and its parent still would.
      var halves = [], FObject = foam.lang.FObject, create = FObject.createSubClass_;
      FObject.createSubClass_ = function() {
        var c = create.apply(this, arguments);
        halves.push(c);
        return c;
      };
      try { var cls = this.build_(m.id); }
      finally { FObject.createSubClass_ = create; }
      if ( cls ) {
        this.unrelay_(old);
        this.takeOver_(cls, old);
        var only = Object.create(null);
        only[m.id] = true;
        var others = this.refinementsOf_(only, this.latestModels_()).filter(function(r) { return r.id !== m.id || r.source !== m.source; });
        named.concat(others).forEach(this.refineAgain_.bind(this));
        this.noteUsed_(others);
        this.relateAgain_(ends);
        // Built on the old parent, while the one saved waits.
        if ( this.waitsForParent_(m) ) this.waitingRunning_[m.id] = { model: m, named: named };
        return true;
      }
      halves.forEach(function(c) { if ( c.id === m.id ) this.unrelay_(c); }, this);
      Object.assign(cache, held);
      Object.defineProperty(pkg, m.name, slot);
      delete foam.USED[m.id];
      delete foam.UNUSED[m.id];
      if ( used ) foam.USED[m.id] = used;
      else if ( unused ) foam.UNUSED[m.id] = unused;
      // One that is there can have a bug. Not for foam.lang: Import and FObjectArray would be tried again for ever.
      if ( this.namesIn_(m).some(function(id) { return id.indexOf('foam.lang.') !== 0; }) || this.unknownNames_(m).length ) {
        this.waitingRunning_[m.id] = { model: m, named: named };
      }
      return false;
    },

    function waitsForParent_(m) {
      /** Whether a class that m extends, implements or mixes in is in waitingRunning_. */
      return [ m.extends ].concat(this.list_(m.implements), this.list_(m.mixins)).some(function(p) {
        p = p && p.path || p;
        return typeof p === 'string' && !! this.waitingRunning_[this.langId_(p)];
      }, this);
    },

    function namesIn_(m) {
      /** The ids of the classes a model is built from. */
      var self = this, path = function(x) { return x && x.path || x; };
      return [ m.extends ].concat(this.list_(m.implements).map(path), this.list_(m.mixins).map(path),
        this.typesIn_(m)).
        filter(function(name) { return name && typeof name === 'string'; }).
        map(function(name) { return self.langId_(name); });
    },

    function typesIn_(m) {
      /** The classes that the entries of a model's lists name: properties, axioms, actions and the others. */
      var out = [];
      for ( var key in m ) {
        var list = m[key];
        if ( ! Array.isArray(list) ) continue;
        for ( var i = 0 ; i < list.length ; i++ ) {
          var type = list[i] && list[i].class;
          if ( typeof type === 'string' ) out.push(type);
        }
      }
      return out;
    },

    function unknownNames_(m) {
      /** Those of namesIn_ that are not there, or do not build. */
      return this.namesIn_(m).filter(function(id) { return ! ( this.classExists(id) && this.build_(id) ); }, this);
    },

    function retryRunning_() {
      /** Replaces the running classes that were saved before a class they name was, parents first; returns their ids. */
      var waiting = this.waitingRunning_, self = this, replaced = [], count;
      do {
        count = replaced.length;
        Object.keys(waiting).forEach(function(id) {
          var w = waiting[id];
          if ( self.waitsForParent_(w.model) || self.unknownNames_(w.model).length ) return;
          delete waiting[id];
          try { if ( self.replaceRunning_(w.model, w.named) ) replaced.push(id); }
          catch ( e ) { require('./logError').logLspError('register ' + id + ' again', e); }
        });
      } while ( replaced.length > count );
      return replaced;
    },

    function refineAgain_(m) {
      /** registerAgain_ that keeps the place of m among all refinements: a later save can point one of another class here. */
      var order = m.order;
      this.registerAgain_(m);
      if ( order !== Infinity ) m.order = order;
    },

    function refineInPlace_(m) {
      /**
       * refineAgain_ on a class that may have what the earlier text of m gave it. FOAM fixes a constant on a built
       * class, and some versions a message: put there again it throws, and the rest of the refinement is lost. So
       * the class keeps that one's old value until a restart. One that something else gives it is a clash, and throws.
       */
      var define = Object.defineProperty, others, old = new Set(), self = this;
      var same = function(a, b) { return foam.Function.isInstance(a) ? String(a) === String(b) : foam.util.equals(a, b); };
      Object.defineProperty = function(o, name, desc) {
        try { return define(o, name, desc); }
        catch ( e ) {
          var was = Object.getOwnPropertyDescriptor(o, name);
          if ( ! was || was.configurable || ( others || ( others = self.namesBeside_(m) ) )[name] ) throw e;
          if ( 'value' in desc && ! same(desc.value, was.value) ) old.add(name);
          return o;
        }
      };
      try { this.refineAgain_(m); }
      finally { Object.defineProperty = define; }
      if ( old.size ) console.error('[LSP] ' + m.id + ': FOAM fixes ' + Array.from(old).join(', ') + ' on ' + m.refines + ', so an edit shows after a restart');
    },

    function namesBeside_(m) {
      /** What the class that refinement m refines has of fixed names without m: from its model, its mixins and interfaces, and their refinements. */
      var names = Object.create(null), seen = Object.create(null), ids = [ m.refines ], latest = this.latestModels_(), self = this;
      var read = function(model) {
        for ( var k in model ) if ( Array.isArray(model[k]) ) model[k].forEach(function(a) {
          var name = a && a.name || a;
          if ( typeof name !== 'string' ) return;
          names[name] = true;
          if ( /^(constants|messages|properties)$/.test(k) ) names[foam.String.constantize(name)] = true;
        });
        if ( foam.Object.isInstance(model.constants) ) Object.keys(model.constants).forEach(function(n) { names[foam.String.constantize(n)] = true; });
        self.list_(model.mixins).concat(self.list_(model.implements)).forEach(function(i) {
          i = i && i.path || i;
          if ( typeof i === 'string' ) ids.push(self.langId_(i));
        });
      };
      for ( var i = 0 ; i < ids.length ; i++ ) {
        if ( seen[ids[i]] ) continue;
        seen[ids[i]] = true;
        var set = Object.create(null);
        set[ids[i]] = true;
        if ( latest[ids[i]] && ! latest[ids[i]].refines ) read(latest[ids[i]]);
        this.refinementsOf_(set, latest).forEach(function(r) { if ( r.id !== m.id || r.source !== m.source ) read(r); });
      }
      return names;
    },

    function noteUsed_(refinements) {
      /**
       * Of two refinements of one id in a file FOAM keeps the last it applied, which holdsFile asks for: the
       * first of them when they waited for their class. The model of a class with that id stays.
       */
      var asked = this.registeredModels_;
      refinements.forEach(function(m) {
        var was = asked[m.id];
        if ( was && was.refines && was.source === m.source && foam.USED[m.id] === m ) asked[m.id] = m;
      });
    },

    function isBootClass_(id) {
      /**
       * True for the classes FOAM is built from (foam.lang.FObject, Property, Model, Method ...).
       * foam.boot makes them before foam.CLASS works, so FOAM holds no model of them, and
       * registering one again breaks every class made after it. An edit shows in a new process.
       * All are in foam.lang. A class elsewhere also has no model once a save renamed it, while a
       * parent context still finds it: that one is registered again.
       * True too for a class with no package yet that has the short name of a foam.lang class:
       * `class: 'String'` would find it in place of the property type.
       */
      var cls = foam.__context__.__cache__[id];
      return ( id.indexOf('.') === -1 || id.indexOf('foam.lang.') === 0 ) && !! cls && ! this.latestModel_(id);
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
      var set = Object.create(null), queue = Object.keys(touched).filter(function(id) { return ! keeps(id); });
      var children = Object.create(null);
      // With a plain object, a parent named __proto__ would be Object.prototype, and written to.
      var add = function(parent, child) { if ( parent ) ( children[parent] || ( children[parent] = Object.create(null) ) )[child] = true; };
      var addUses = function(m, child, outer) {
        add(m.extends, child);
        ( m.implements || [] ).forEach(function(i) { add(i.path || i, child); });
        ( m.mixins || [] ).forEach(function(x) { add(x, child); });
        // foam.lang is never rebuilt, and most properties are typed from it.
        self.typesIn_(m).forEach(function(type) {
          if ( type.indexOf('.') > 0 && type.indexOf('foam.lang.') !== 0 ) add(type, child);
        });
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
      var q = 0, spread = function() {
        for ( ; q < queue.length ; q++ ) {
          var id = queue[q];
          if ( set[id] || keeps(id) ) continue;
          set[id] = true;
          for ( var child in children[id] ) queue.push(child);
        }
      };
      spread();
      // FOAM makes some axioms itself (`css:` gives a foam.u2.CSS), so a class it refused can be missing one that it does not name.
      var refused = queue.length ? this.refused_() : [], axiomTypes = queue.length ? this.axiomTypes_() : [];
      if ( refused.length && axiomTypes.some(function(id) { return set[id]; }) ) {
        queue.push.apply(queue, refused);
        spread();
      }

      var rebuilt = Object.keys(set), related = [], outers = [];
      var refinements = this.refinementsOf_(set, latest);
      // The last class of each that was built: of one that did not build since (a save with a typo), the cache has none.
      var unbuilt = this.unbuilt_ || ( this.unbuilt_ = Object.create(null) ), last = Object.create(null);
      rebuilt.forEach(function(id) {
        var cls = foam.__context__.__cache__[id];
        last[id] = cls && cls.axiomMap_ ? cls : unbuilt[id] && unbuilt[id].cls.deref();
      });
      // Only a built enum has values held elsewhere.
      var enums = rebuilt.filter(function(id) { return last[id] && last[id].VALUES; });
      // Other classes hold instances of the types of axioms, so those are built again at once.
      var types  = axiomTypes.filter(function(id) { return set[id] && ! gone[id]; });
      // Registering a class drops its relationships, so they are noted first.
      rebuilt.forEach(function(id) { related.push.apply(related, self.relationshipsOn_(id)); });
      rebuilt.forEach(function(id) {
        // One class that cannot be dropped must not stop the others.
        try {
          if ( gone[id] ) self.dropClass_(id);
          else if ( latest[id] && ! latest[id].refines && ( self.registerAgain_(latest[id]) || unbuilt[id] && unbuilt[id].inner ) ) outers.push(id);
        } catch ( e ) { require('./logError').logLspError('register ' + id + ' again', e); }
        self.invalidate(id);
      });
      // Registered before its target is built, a refinement waits for the
      // build and is applied by it.
      refinements.forEach(function(m) { self.refineAgain_(m); });
      if ( enums.length ) this.freshEnums_(enums);
      refinements.forEach(function(m) { self.build_(m.refines); });
      this.noteUsed_(refinements);
      // An inner class is registered only once its outer class is built.
      outers.forEach(function(id) { self.build_(id); });
      types.forEach(function(id) { self.build_(id); });
      rebuilt.forEach(function(id) {
        var cls = foam.__context__.__cache__[id], old = last[id];
        if ( cls && cls.axiomMap_ ) {
          if ( old && cls !== old && ! old.VALUES ) self.takeOver_(cls, old);
          delete unbuilt[id];
        }
        else if ( old ) unbuilt[id] = { cls: new WeakRef(old), inner: outers.indexOf(id) !== -1 };
      });
      this.relateAgain_(related);
      return rebuilt;
    },

    function axiomTypes_() {
      /** The ids of the classes whose instances are axioms of built classes, about 120 of them: 3 ms with every class built. */
      var cache = foam.__context__.__cache__, out = new Set();
      for ( var id in cache ) {
        var map = ! foam.Function.isInstance(cache[id]) && cache[id].axiomMap_;
        // Its own axioms: the map inherits the parent's.
        if ( map ) Object.keys(map).forEach(function(name) { if ( map[name].cls_ ) out.add(map[name].cls_.id); });
      }
      return Array.from(out);
    },

    function relateAgain_(related) {
      /** Puts the relationship ends relationshipsOn_ found back on their classes, and those that waited for one. */
      var ended = {}, waiting = [], self = this;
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
        this.runModels_(require('fs').readFileSync(filePath, 'utf8')).forEach(function(m) {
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
       * share a slot, in two files or in one). A refinement the boot did not load (a test file's) stays out.
       */
      var found = Object.keys(latest).map(function(id) { return latest[id]; }).
        filter(function(m) { return m.refines && set[m.refines] && ! m.removed_; });
      var fs_ = require('fs'), unread = {}, self = this;
      for ( var target in set ) {
        var rows = ( this.refinementIndex_ || Object.create(null) )[target] || [];
        rows.forEach(function(r) {
          var held = function(m) { return m.refines === target && m.source === r.path; };
          if ( found.filter(held).length >= rows.filter(function(o) { return o.path === r.path; }).length ) return;
          ( unread[r.path] || ( unread[r.path] = Object.create(null) ) )[target] = true;
        });
      }
      for ( var p in unread ) {
        var inFile = [];
        try {
          this.runModels_(fs_.readFileSync(p, 'utf8')).forEach(function(m) {
            if ( ! m.refines || ! m.name ) return;
            m.refines = self.langId_(m.refines);
            if ( ! unread[p][m.refines] ) return;
            var id = ( m.package ? m.package + '.' : '' ) + m.name;
            if ( ! latest[id] ) return;
            m.id = id;
            m.order = latest[id].order;
            m.source = p;
            inFile.push(m);
          });
        } catch ( e ) { require('./logError').logLspError('refinements from ' + p, e); }
        // All of a target's are taken from the file, the one a table holds too, unless it is half typed there.
        Object.keys(unread[p]).forEach(function(target) {
          var read = inFile.filter(function(m) { return m.refines === target; });
          var held = found.filter(function(m) { return m.refines === target && m.source === p; });
          if ( read.length < held.length || ! read.length ) return;
          found = found.filter(function(m) { return held.indexOf(m) === -1; }).concat(read);
        });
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
      for ( var id in this.fileIndex_ || Object.create(null) ) {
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
      if ( saves.length ) this.reregisterFiles(saves);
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
      var models = this.runModels_(text);
      // A renamed class is known by its old id only.
      var loaded = added || ids.some(function(id) { return self.latestModel_(id); }) || models.some(function(m) {
        var id = m.name && ( m.package ? m.package + '.' : '' ) + m.name;
        return id && self.latestModel_(id);
      });
      return loaded ? { models: models, filePath: p } : null;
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
            var declared = self.declaredIn_ || ( self.declaredIn_ = Object.create(null) );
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
      if ( saves.length ) this.reregisterFiles(saves);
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
      this.services_           = null;
      this.jrlUsageIndex_      = null;
      this.javaOnlyRefIndex_   = null;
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

      if ( this.declSaved_ ) this.declSaved_.add(filePath);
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
      var files = this.fileIndex_ || Object.create(null);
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
      var byTarget = Object.create(null);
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
      return this.jrlUsagesOf_(text);
    },

    function jrlUsagesOf_(text) {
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
       * walk to JournalEntryIndex and to serviceRows_; the general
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

    function serviceRows_() {
      /** [{ name, file, line }] for the CSpec rows of every services.jrl, each name once per file. */
      if ( this.services_ ) return this.services_;
      var out = [];
      try {
        var jrlLoader = foam.parse.lsp.JrlLoader.create();
        // The same list the service lookup resolves against, so a symbol search and
        // go to definition cannot disagree.
        var services = this.getServiceJournalFiles();
        for ( var s = 0 ; s < services.length ; s++ ) {
          try {
            var seen = new Set();
            this.cspecRows_(jrlLoader, services[s]).forEach(function(row) {
              if ( ! seen.has(row.id) && seen.add(row.id) ) out.push({ name: row.id, file: services[s], line: row.line });
            });
          } catch (e) {
            require('./logError').logLspError('services.jrl cspec scan ' + services[s], e);
          }
        }
      } catch (e) {
        require('./logError').logLspError('cspec scan', e);
      }
      this.saveDiskCaches_();
      return this.services_ = out;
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
       * resolve a service name, and serviceRows_ for the CSpec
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
      var fileIndex = this.fileIndex_ || Object.create(null);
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
      var byTarget = Object.create(null);
      var self     = this;
      var scanned  = Object.create(null);   // a file's second type has no file of its name for classDeclared to find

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

  ]
});
