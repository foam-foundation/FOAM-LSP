/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Called by DiagnosticsHandler: Java import validation, and an unqualified getX() or
// setX() in any java* value, reported only when no property, import or import static has
// the name and JavaBinder finds no method. buildErrors() finds Java that javac refuses, for
// the diagnostics and for lint's java-names check.

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'JavaBlockValidator',

  requires: [
    'foam.parse.lsp.FoamIndex',
    'foam.parse.lsp.CursorAnalyzer',
    'foam.parse.lsp.Diagnostic',
    'foam.parse.lsp.JavaBinder'
  ],

  constants: {
    // The model keys whose value is Java with getters of this class in it.
    JAVA_KEYS: { javaCode: true, javaPreSet: true, javaPostSet: true, javaFactory: true, javaGetter: true },
    // getX() of these is no property of the class.
    NO_PROPERTY: { __proto__: null, x: true, class: true, classInfo: true, ownClassInfo: true, instance: true, logger: true,
      primaryKey: true, declaringClass: true },
    // What a class with no parent class inherits: java.lang.Object's methods.
    OBJECT_METHODS: { __proto__: null, clone: true, equals: true, finalize: true, getClass: true, hashCode: true,
      notify: true, notifyAll: true, toString: true, wait: true }
  },

  properties: [
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.FoamIndex',
      name: 'index',
      factory: function() { return this.FoamIndex.create(); }
    },
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.CursorAnalyzer',
      name: 'analyzer',
      factory: function() { return this.CursorAnalyzer.create(); }
    },
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.JavaBinder',
      name: 'binder',
      factory: function() { return this.JavaBinder.create({ index: this.index }); }
    }
  ],

  methods: [
    function validateModel(model, classId, diagnostics, fullText, opt_path) {
      /** Validate the Java of a model of lib/read/models. */
      this.validateImports_(model, diagnostics, fullText);
      this.buildErrors(model, fullText).forEach(function(e) {
        this.add_(diagnostics, fullText, e.start, e.length, this.Diagnostic.ERROR, e.message + '. ' + e.fix);
      }, this);
      this.validateGetters_(model, classId, diagnostics, fullText, opt_path);
    },

    function notForJava_(model) {
      /** Whether the model's flags name a language, and it is not Java: no Java is made of it. */
      // A list, or one text: 'js|web'.
      var flags = [].concat(model.flags || []).join('|').split(/[|&]/);
      return flags.indexOf('java') === -1 && flags.some(function(f) { return f === 'js' || f === 'swift' || f === 'node' || f === 'web'; });
    },

    function buildErrors(model, fullText) {
      /** Java the compiler refuses: [ { start, length, message, fix } ], in the order of the text. */
      if ( this.notForJava_(model) ) return [];
      this.packages_ = null;   // the registry may have grown since the last pass
      return this.missingImports_(model, fullText)
        .concat(this.missingNames_(model, fullText))
        .concat(this.parentlessSupers_(model, fullText))
        .sort(function(a, b) { return a.start - b.start; });
    },

    function missingImports_(model, fullText) {
      /** The javaImports that name a class of this code base that nothing declares. */
      var decl = require('../../lib/read/declarations');
      var bad  = Object.keys(this.index.getJavaImportMappings()), out = [];
      var p    = decl.keys(model.node_).get('javaImports');

      decl.items(p && p.value).forEach(function(node) {
        var imp = decl.str(node);
        // validateImports_ names the right package for these.
        if ( ! imp || bad.some(function(b) { return imp.indexOf(b) === 0; }) ) return;
        var m = /^(static\s+)?([\w$]+(?:\.[\w$]+)+)(\.\*)?$/.exec(imp.trim());
        // `a.b.*` brings in a package; `static a.b.C.m` and `static a.b.C.*` a class.
        if ( ! m || ! m[1] && m[3] ) return;
        var id = m[1] && ! m[3] ? m[2].slice(0, m[2].lastIndexOf('.')) : m[2];
        if ( ! this.missing_(id, fullText) ) return;
        out.push(this.missingRow_(id, node.start + 1, imp.length));
      }, this);
      return out;
    },

    function missingNames_(model, fullText) {
      /** The classes the model's Java names in full, `foam.dao.Count`, that nothing declares. */
      var javaScan = require('../../lib/javaScan'), out = [];
      this.javaStrings_(model, [ 'static', 'values' ], true).forEach(function(node) {
        var base = node.start + 1;
        var toks = javaScan.scan(fullText.slice(base, node.end - 1), false, true).toks;
        for ( var i = 0 ; i < toks.length ; i++ ) {
          if ( ! toks[i].word || i && toks[i - 1].v === '.' ) continue;
          var j = i, id = toks[i].v;
          // Packages are lower case; the first capital is the class.
          while ( /^[a-z][a-z0-9_]*$/.test(toks[j].v) && toks[j + 1] && toks[j + 1].v === '.' && toks[j + 2] && toks[j + 2].word ) {
            j += 2;
            id += '.' + toks[j].v;
          }
          if ( j === i || ! /^[A-Z]/.test(toks[j].v) || ! this.missing_(id, fullText) ) continue;
          out.push(this.missingRow_(id, base + toks[i].s, toks[j].e - toks[i].s));
        }
      }, this);
      return out;
    },

    function unimported(model, fullText, opt_path) {
      /**
       * The short class names in the model's Java that need an import and have none, as
       * buildErrors() gives its rows. For lint only: a half-typed name is one of these.
       */
      // A Java class above may have member classes of any name.
      if ( model.javaOpen_ || this.named_(model.javaExtends) || this.notForJava_(model) ) return [];
      var self = this, out = [], seen = Object.create(null);
      var pkgs = [ this.javaPackage_(model) ].concat(this.importsOf_(model)
        .filter(function(i) { return /^[\w.]+\.\*$/.test(i); }).map(function(i) { return i.slice(0, -2); }));
      var owns = function(pkg) { return self.ownPackage_(pkg + '.X') || self.binder.inJdk(pkg); };
      this.javaStrings_(model, [ 'static', 'values' ], true).forEach(function(node) {
        if ( ! self.namesUnsettled_(model, fullText.slice(node.start + 1, node.end - 1)) ) return;
        self.binder.unimportedTypes(fullText, node.start + 1, opt_path, owns).forEach(function(t) {
          // Once for each model: one import mends them all.
          if ( seen[t.name] ) return;
          seen[t.name] = true;
          // Declared by Java that an axiom of the model writes, which the binder does not read.
          if ( new RegExp('\\b(class|interface|enum|record)\\s+' + t.name + '\\b').test(fullText) || self.madeFromSpec_(opt_path) ) return;
          // SvcSkeleton, ClientSvc and the like: the build makes them beside Svc.
          // foam.lang.Date is a kind of property, with no Java class.
          if ( pkgs.some(function(p) {
            var id = p + '.' + t.name;
            return ! self.binder.isPropertyType(id) && self.javaClassExists_(id, fullText);
          }) ) return;
          // A Java class above a FOAM parent has member classes too.
          var id = model.refines || ( model.package ? model.package + '.' : '' ) + model.name;
          if ( self.index.memberSources(id, model).some(function(c) {
            var cls = self.index.getClass(c);
            return cls && cls.model_ && self.named_(cls.model_.javaExtends);
          }) ) return;
          var same = self.sameName_('.' + t.name);
          out.push({
            start: t.start, length: t.name.length,
            message: "Java does not know '" + t.name + "' here, so the build fails",
            fix: ( same.length ? 'Add to javaImports: ' + same.join(' or ') : 'Import it in javaImports, or fix the name' ) +
              // A class of a newer Java than the list is not known: say so, and what ends the error.
              ( t.jdk.length && ! self.binder.jdkIds(t.name).length ? '. Up to Java ' + self.binder.JDK.java + ', ' + t.jdk.join('.* and ') + '.* has no ' + t.name +
                ': import a class of a newer Java by its full name' : '' )
          });
        });
      });
      return out;
    },

    function madeFromSpec_(opt_path) {
      /** Whether a foam.OpenAPI spec beside the file makes classes of this package, whose names only the build knows. */
      if ( ! opt_path ) return false;
      var fs_ = require('fs'), dir = require('path').dirname(opt_path), readText = require('../../lib/files').readText;
      try {
        return fs_.readdirSync(dir).some(function(f) {
          return f.endsWith('.js') && /^foam\.OpenAPI\(/m.test(readText(dir + '/' + f) || '');
        });
      } catch ( e ) { require('../logError').logLspError('OpenAPI specs in ' + dir, e); return true; }
    },

    function namesUnsettled_(model, java) {
      /**
       * Whether a capitalised name in this Java is none of the model's imports, java.lang's,
       * or a loaded class of its package or foam.lang. Most Java has none, and the binder,
       * which reads every declaration at its first question, is then not asked.
       */
      var index = this.index, binder = this.binder, known = Object.create(null), lang = binder.JAVA_LANG;
      var pkg = this.javaPackage_(model);
      this.importsOf_(model).forEach(function(i) { known[i.slice(i.lastIndexOf('.') + 1)] = true; });
      return require('../../lib/javaScan').scan(java, false, true).toks.some(function(t, i, toks) {
        return t.word && /^[A-Z]\w/.test(t.v) && ! ( i && toks[i - 1].v === '.' ) && ! known[t.v] && ! lang.has(t.v) &&
          ! [ pkg + '.', 'foam.lang.' ].some(function(p) { return index.classExists(p + t.v) && ! binder.isPropertyType(p + t.v); });
      });
    },

    function javaPackage_(model) {
      /** The package the model's Java is in: a refinement's goes into the class it refines. */
      return model.refines ? model.refines.slice(0, Math.max(0, model.refines.lastIndexOf('.'))) : model.package || '';
    },

    function importsOf_(model) {
      /** The model's javaImports as texts: FOAM also takes `{ import: 'a.B' }`. */
      return Array.isArray(model.javaImports) ? model.javaImports.map(function(i) { return typeof i === 'string' ? i : i && i.import; }).filter(function(i) { return typeof i === 'string'; }) : [];
    },

    function missing_(id, fullText) {
      return this.ownPackage_(id) && ! this.javaClassExists_(id, fullText);
    },

    function missingRow_(id, start, length) {
      var same = this.sameName_(id);
      return {
        start: start, length: length,
        message: "Java class '" + id + "' does not exist, so the build fails",
        fix: same.length ? 'Use ' + same.join(' or ') : 'Fix the class id, or remove it'
      };
    },

    function ownPackage_(id) {
      /**
       * Whether a class of this id would be FOAM's or the project's own. A class of a jar
       * is in no index, so nothing can be said about it.
       */
      if ( id.indexOf('foam.') === 0 ) return true;
      if ( ! this.packages_ ) {
        var ids = new Set();
        this.index.getAllClassIds().forEach(function(c) { ids.add(c.slice(0, c.lastIndexOf('.'))); });
        this.packages_ = ids;
      }
      return this.packages_.has(id.slice(0, id.lastIndexOf('.')));
    },

    function javaClassExists_(id, fullText) {
      /**
       * The class, or one that brings it: a.b.Outer.Inner needs Outer only, whose Java may be
       * generated, and the build makes ProxyX, ClientX, XSkeleton and XId from X.
       */
      var ids = [], index = this.index, c = id;
      do {
        var pkg = c.slice(0, c.lastIndexOf('.') + 1), short = c.slice(pkg.length);
        ids.push(c);
        // ClientBuilderSkeleton is made from ClientBuilder: each rule is tried.
        [ /^(?:Proxy|Client)([A-Z].*)$/, /^(.+)(?:Skeleton|Id)$/ ].forEach(function(re) {
          var from = re.exec(short);
          if ( from ) ids.push(pkg + from[1]);
        });
        c = c.slice(0, pkg.length - 1);
      } while ( /\.[A-Z][\w$]*$/.test(c) );
      if ( ids.some(function(i) {
        return index.classDeclared(i) || index.findJavaOnlyTypes(i.slice(i.lastIndexOf('.') + 1)).some(function(t) { return t.id === i; });
      }) ) return true;
      // A class this unsaved text declares.
      return require('../../lib/read/models').read(fullText).models.some(function(m) {
        return ids.indexOf(( m.package ? m.package + '.' : '' ) + m.name) !== -1;
      });
    },

    function sameName_(id) {
      /**
       * Up to three classes that Java can import with the simple name of `id`: java.util's,
       * then FOAM's, then the rest of Java's. javax.security.auth.Subject is seldom meant.
       */
      var tail = id.slice(id.lastIndexOf('.')), binder = this.binder;
      var ids  = this.index.getAllClassIds().filter(function(c) { return c.endsWith(tail) && ! binder.isPropertyType(c) && ! binder.keptFromJava(c); });
      this.index.findJavaOnlyTypes(tail.slice(1)).forEach(function(t) { ids.push(t.id); });
      var java = binder.jdkIds(tail.slice(1)), util = java.filter(function(j) { return j === 'java.util' + tail; });
      return Array.from(new Set(util.concat(ids, java))).slice(0, 3);
    },

    function parentlessSupers_(model, fullText) {
      /**
       * `super.x()` in a class that extends nothing. Its Java class implements the
       * interface foam.lang.FObject, whose default methods need `foam.lang.FObject.super.x()`.
       */
      if ( model.type_ !== 'CLASS' || model.refines || model.javaOpen_ || this.named_(model.javaExtends) ) return [];
      if ( model.extends && ! /^(foam\.lang\.)?FObject$/.test(model.extends) ) return [];

      var javaScan = require('../../lib/javaScan'), out = [];
      // Not the Java of an enum's `values:`, whose parent is the enum.
      this.javaStrings_(model, [ 'static' ]).forEach(function(node) {
        var base = node.start + 1;
        var u = javaScan.scan(fullText.slice(base, node.end - 1), false, true), toks = u.toks;
        // `new X() { ... }` and `class X { ... }` in the text have a parent of their own.
        var inner = function(i) { return u.types.some(function(t) { return t.open < i && i < t.close; }); };
        for ( var i = 0 ; i < toks.length - 3 ; i++ ) {
          if ( toks[i].v !== 'super' || toks[i + 1].v !== '.' || toks[i + 3].v !== '(' ) continue;
          if ( i && toks[i - 1].v === '.' || this.OBJECT_METHODS[toks[i + 2].v] || inner(i) ) continue;
          var call = 'super.' + toks[i + 2].v;
          out.push({
            start: base + toks[i].s, length: toks[i + 2].e - toks[i].s,
            message: "'" + call + "()' does not compile: " + model.name + ' has no parent class',
            fix: "Write 'foam.lang.FObject." + call + "(...)' if FObject has the method, else remove the call"
          });
        }
      }, this);
      return out;
    },

    function validateImports_(model, diagnostics, fullText) {
      /** Check javaImports array for known bad packages. */
      var decl = require('../../lib/read/declarations');
      var mappings = this.index.getJavaImportMappings();
      var p = decl.keys(model.node_).get('javaImports');

      decl.items(p && p.value).forEach(function(node) {
        var imp = decl.str(node);
        if ( ! imp ) return;
        for ( var bad in mappings ) {
          if ( imp === bad || imp.indexOf(bad) === 0 ) {
            this.add_(diagnostics, fullText, node.start + 1, imp.length, this.Diagnostic.ERROR,
              "Wrong Java package: '" + imp + "' → use '" + mappings[bad] + "' instead");
            break;
          }
        }
      }, this);
    },

    function javaStrings_(model, opt_lists, opt_all) {
      /** The nodes of the model's Java: its own keys, and those of its members, with the lists named in `opt_lists` too.
       *  JAVA_KEYS only, unless `opt_all` asks for every key that holds Java: javaSetter, javaCSVParser. */
      var decl = require('../../lib/read/declarations'), out = [], self = this;
      var of = function(object) {
        if ( ! object || object.type !== 'ObjectExpression' ) return;
        decl.keys(object).forEach(function(p, key) {
          var v = p.value;
          if ( ( opt_all ? self.binder.CODE_KEY.test(key) : self.JAVA_KEYS[key] ) && ( v.type === 'TemplateLiteral' || v.type === 'Literal' && typeof v.value === 'string' ) ) out.push(v);
        });
      };
      var keys = decl.keys(model.node_);
      of(model.node_);
      [ 'properties', 'methods', 'actions', 'listeners' ].concat(opt_lists || []).forEach(function(list) {
        var p = keys.get(list);
        if ( p ) decl.items(p.value).forEach(of);
      });
      return out;
    },

    function validateGetters_(model, classId, diagnostics, fullText, opt_path) {
      /** An unqualified getX() or setX() that names no property, and that the
       *  Java binder finds no method for. */
      var strings = this.javaStrings_(model);
      if ( ! strings.length || ! classId || model.javaOpen_ || this.index.membersUnknown(classId, model) ) return;

      // Own properties, and those of every class the model takes members from.
      var propNames = Object.create(null);
      var add = function(p) {
        var name = typeof p === 'string' ? p : p && p.name;
        if ( name ) propNames[name.toLowerCase()] = true;
      };
      ( model.properties || [] ).forEach(add);
      this.index.memberSources(classId, model).forEach(function(id) { this.index.getProperties(id).forEach(add); }, this);
      // An interface's code reads properties that its implementors declare.
      if ( model.type_ === 'INTERFACE' ) this.index.getImplementors(classId).forEach(function(id) {
        this.index.getProperties(id).forEach(add);
      }, this);

      var other = this.otherGetters_(model, classId);
      // Java above the class that no model describes may have any method.
      if ( ! other ) return;

      var javaScan = require('../../lib/javaScan');
      strings.forEach(function(node) {
        var base = node.start + 1;
        var toks = javaScan.scan(fullText.slice(base, node.end - 1), false, true).toks;
        for ( var i = 0 ; i < toks.length - 1 ; i++ ) {
          var t = toks[i], m = t.word && /^(?:get|set)([A-Z]\w*)$/.exec(t.v);
          if ( ! m || toks[i + 1].v !== '(' || i && /^([.)\]]|::)$/.test(toks[i - 1].v) ) continue;
          var name = m[1].charAt(0).toLowerCase() + m[1].slice(1);
          if ( this.NO_PROPERTY[name] || propNames[name.toLowerCase()] || other.names[t.v] || other.names[name.toLowerCase()] ) continue;
          var row = this.binder.at(fullText, base + t.s, opt_path);
          if ( ! row || row.why !== 'no such member' || row.unread ) continue;
          // A static import of a class nothing declares may bring in any name.
          if ( ! other.statics.every(function(id) { return this.binder.knows(id); }, this) ) continue;
          this.add_(diagnostics, fullText, base + t.s, t.v.length, this.Diagnostic.INFORMATION,
            "Property '" + name + "' not found on " + classId);
        }
      }, this);
    },

    function otherGetters_(model, classId) {
      /** The getters that no property makes: { names: those of imports, and the methods
       *  an `import static` brings in, statics: classes imported whole that are not
       *  loaded }. Null when javaExtends brings in a Java class. */
      var out = Object.create(null), statics = [];
      var from = [ model ].concat(this.index.memberSources(classId, model).map(function(id) {
        var cls = this.index.getClass(id);
        return cls && cls.model_;
      }, this).filter(Boolean));
      for ( var i = 0 ; i < from.length ; i++ ) {
        // javaExtends of a class above brings in the methods of a Java class.
        // A list is there, empty, on a loaded interface.
        if ( this.named_(from[i].javaExtends) ) return null;
        ( from[i].imports || [] ).forEach(function(imp) {
          var name = typeof imp === 'string' ? imp : imp && imp.name;
          if ( ! name ) return;
          // 'key', 'key? as name' or 'Type name'
          out[name.replace(/\?/g, '').trim().split(/\s+/).pop().toLowerCase()] = true;
        });
        var javaImports = from[i].javaImports || [];
        for ( var j = 0 ; j < javaImports.length ; j++ ) {
          var m = /^static\s+([\w.]+)\.(\w+|\*)$/.exec(javaImports[j]);
          if ( m && m[2] !== '*' ) out[m[2]] = true;
          else if ( m && this.index.classExists(m[1]) ) this.staticNames_(m[1]).forEach(function(name) { out[name] = true; });
          else if ( m ) statics.push(m[1]);
        }
      }
      return { names: out, statics: statics };
    },

    function staticNames_(classId) {
      /** The `static:` methods and `methods:` of the file that declares a class. */
      var file = this.index.getFilePath(classId), names = [];
      if ( ! file ) return names;
      var text;
      try { text = require('fs').readFileSync(file, 'utf8'); }
      catch ( e ) { require('../logError').logLspError('static imports of ' + classId, e); return names; }
      require('../../lib/read/models').read(text).models.forEach(function(model) {
        [ 'static', 'methods' ].forEach(function(list) {
          ( model[list] || [] ).forEach(function(f) { if ( f && f.name ) names.push(f.name); });
        });
      });
      return names;
    },

    function named_(value) {
      return !! value && value.length > 0;
    },

    function add_(diagnostics, text, offset, length, severity, message) {
      var pos = this.analyzer.offsetToPosition(text, offset);
      diagnostics.push(this.Diagnostic.create({
        range: { start: pos, end: { line: pos.line, character: pos.character + length } },
        severity: severity,
        message: message
      }));
    }
  ]
});
