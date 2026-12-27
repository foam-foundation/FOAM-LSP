/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Called by DiagnosticsHandler: Java import validation, and an unqualified getX() or
// setX() in any java* value, reported only when no property, import or import static has
// the name and JavaBinder finds no method.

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
      primaryKey: true, declaringClass: true }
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
      this.validateGetters_(model, classId, diagnostics, fullText, opt_path);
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

    function javaStrings_(model) {
      /** The nodes of the model's Java: its own keys, and those of its members. */
      var decl = require('../../lib/read/declarations'), out = [], self = this;
      var of = function(object) {
        if ( ! object || object.type !== 'ObjectExpression' ) return;
        decl.keys(object).forEach(function(p, key) {
          var v = p.value;
          if ( self.JAVA_KEYS[key] && ( v.type === 'TemplateLiteral' || v.type === 'Literal' && typeof v.value === 'string' ) ) out.push(v);
        });
      };
      var keys = decl.keys(model.node_);
      of(model.node_);
      [ 'properties', 'methods', 'actions', 'listeners' ].forEach(function(list) {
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
