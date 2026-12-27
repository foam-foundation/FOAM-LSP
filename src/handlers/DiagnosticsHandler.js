/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// textDocument/publishDiagnostics and the pull request textDocument/diagnostic. Tags,
// related locations and how to add a check: docs/diagnostics.md.

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'DiagnosticsHandler',

  requires: [
    'foam.parse.lsp.FoamIndex',
    'foam.parse.lsp.FileModelCache',
    'foam.parse.lsp.CursorAnalyzer',
    'foam.parse.lsp.Diagnostic',
    'foam.parse.lsp.handlers.JavaBlockValidator',
    'foam.parse.lsp.handlers.TypingChecker'
  ],

  properties: [
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.FoamIndex',
      name: 'index',
      factory: function() { return this.FoamIndex.create(); }
    },
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.FileModelCache',
      name: 'cache',
      factory: function() { return this.FileModelCache.create(); }
    },
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.CursorAnalyzer',
      name: 'analyzer',
      factory: function() { return this.CursorAnalyzer.create(); }
    },
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.handlers.JavaBlockValidator',
      name: 'javaValidator',
      factory: function() { return this.JavaBlockValidator.create({ index: this.index }); }
    },
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.handlers.TypingChecker',
      name: 'typingChecker',
      factory: function() { return this.TypingChecker.create({ index: this.index }); }
    },
    {
      name: 'local_',
      documentation: 'The ids of the classes the file being checked declares.'
    },
    {
      class: 'String',
      name: 'uri_',
      documentation: 'URI of the file currently being diagnosed; read by i18n validators for test/demo-file exemption.'
    },
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.CSSTokenResolver',
      name: 'cssTokenResolver'
    },
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.handlers.I18nHandler',
      name: 'i18nHandler',
      documentation: 'Optional (no factory — null unless wired by server.js). When set, handle() emits an i18n-missing-language HINT for every messageMap gap scanMissingLanguages() finds; null-safe no-op otherwise.'
    },
    {
      name: 'featureConfig',
      documentation: 'Optional feature-toggle config from src/FeatureConfig (server.js wires it). Plain Node object, not an FObject, so no `class:` here. Null means "every check on" — the handler is created bare in tests and by other tooling, and an absent config must never silence a diagnostic.'
    },
    {
      name: 'clientDiagnosticCaps',
      documentation: `The client's textDocument.publishDiagnostics capability
        object, e.g. { relatedInformation: true, tagSupport: { valueSet: [1, 2] } }.
        server.js sets it at initialize. Diagnostic.toLSP reads it to decide
        whether tags and relatedInformation go on the wire. Null (a bare
        handler in a test, or a client that declared nothing) sends neither.`
    },
    {
      name: 'pomValidator',
      documentation: 'Optional (server.js wires it). When set, handle() runs entry-level pom checks (validateEntries) on texts containing foam.POM(, gated by diagnostics.pom; null-safe no-op otherwise.'
    },
    {
      name: 'cssParser_',
      documentation: `The shared foam.u2.parse.CSSParser (a Singleton) the css:
        checks read, or null when the booted registry lacks it. Problem: the
        css: checks used to scan the text with regexes that could not tell a
        comment or a string from CSS, so '/* $old */' reported an unknown token
        and '#fff' inside url(...) a raw colour. Null keeps every css: check
        silent instead of throwing, for tooling that boots a smaller registry.`,
      factory: function() {
        var cls = foam.maybeLookup('foam.u2.parse.CSSParser');
        return cls ? cls.create() : null;
      }
    },
    {
      name: 'fileClassifier',
      documentation: `Routes handle() by file kind. server.js wires its own
        shared instance so dispatch and handler can never disagree; the
        factory keeps handler-direct tests working unwired.`,
      factory: function() { return foam.parse.lsp.FileClassifier.create(); }
    },
    {
      name: 'validTypes_',
      factory: function() {
        var types = Object.create(null);
        var propTypes = this.index.getPropertyTypes();
        for ( var i = 0 ; i < propTypes.length ; i++ ) {
          types[propTypes[i].name.toLowerCase()] = true;
        }
        return types;
      }
    }
  ],

  constants: {
    // Properties whose value the raw-colour check reads (lower case).
    RAW_COLOR_PROPERTIES: {
      'color': true, 'background': true, 'background-color': true,
      'border': true, 'border-color': true, 'outline-color': true,
      'border-top': true, 'border-bottom': true, 'border-left': true, 'border-right': true,
      'border-top-color': true, 'border-bottom-color': true,
      'border-left-color': true, 'border-right-color': true
    },
    // A tag, an attribute or a plain addClass('x'), which names no '<<x' class.
    TAG_NAME: /\b(?:start|tag|E|on|setAttribute|addClass|enableClass)\s*\(\s*(['"`])[\w-]*\1/g,
    // CSS functions that spell a raw colour (lower case).
    RAW_COLOR_FUNCTIONS: { rgb: true, rgba: true, hsl: true, hsla: true },
    LINE_COMMENT_MESSAGE: "'//' is not a CSS comment: the browser drops this statement; use /* */"
  },

  methods: [
    function featureOn_(flag) {
      /** True when `flag` is enabled, or when no featureConfig is wired at all. */
      return ! this.featureConfig || this.featureConfig.enabled(flag);
    },

    function handle(text, opt_uri, opt_caps) {
      // opt_caps: client diagnostic capabilities for THIS answer (the pull
      // lane's own); defaults to clientDiagnosticCaps (the push lane's).
      // One classifier, shared with the server dispatch, decides the lane —
      // never a local sniff (a local regex here and a different one in
      // dispatch is exactly how the pom lane shipped unreachable). The
      // classifier parses, so foam.POM( in a comment or string can't
      // misroute; the first significant foam call wins.
      var kind = this.fileClassifier.classify(opt_uri || '', text);
      if ( kind === 'pom' ) return this.pomDiagnostics_(text, opt_uri);
      if ( kind !== 'class' ) return [];

      var uri = opt_uri || '';
      this.uri_ = uri;
      // Nothing is kept from the last call: a finding depends on other files
      // too, so the same text can answer differently.
      this.clearProperty('validTypes_');
      var read = require('../../lib/read/models').read(text);
      var models = read.models;
      var diagnostics = [];
      this.local_ = this.localIds_(models);

      for ( var i = 0 ; i < models.length ; i++ ) {
        this.validateModel_(models[i], text, diagnostics);
      }

      // Hardcoded display strings in .add() — scanned once over the whole file
      // (not per model) so multi-class files locate each occurrence natively.
      this.validateAddStrings_(read.root, text, diagnostics);

      // Missing-language messageMap gaps — same whole-file scoping as
      // validateAddStrings_. i18nHandler is optional/null-safe (server.js
      // wires it; tests that don't need it just skip this block).
      //
      // No isI18nExemptUri_ check here: I18nHandler.scanMissingLanguages
      // applies the same exemption itself, so every consumer of that scan
      // (this handler, CodeActionHandler, CodeLensHandler) inherits one
      // answer. The local copy below still guards validateAddStrings_, which
      // is a different scan that never goes through I18nHandler.
      if ( this.i18nHandler && this.featureOn_('hints.i18nMissingLanguage') ) {
        var miss = this.i18nHandler.scanMissingLanguages(this.uri_, text);
        for ( var mi = 0 ; mi < miss.length ; mi++ ) {
          diagnostics.push(this.Diagnostic.create({
            range:    miss[mi].range,
            severity: this.Diagnostic.HINT,
            code:     'i18n-missing-language',
            message:  'Message "' + miss[mi].name + '" has no ' + miss[mi].missing.join(', ') +
                      ' translation in its messageMap.'
          }));
        }
      }

      this.checkClassRefs_(models, read.root, text, diagnostics);
      this.validateInstantiations_(read, text, diagnostics);
      return this.toLSPDiagnostics_(diagnostics, opt_caps || this.clientDiagnosticCaps);
    },

    function checkClassRefs_(models, root, text, diagnostics) {
      /** Unknown, double-quoted and deprecated class ids, and unknown property
       *  types, wherever a model writes one. */
      var decl = require('../../lib/read/declarations');
      var seen = new Set(), self = this;
      // The buffer may be ahead of the file the index read.
      var own = decl.scriptIds(root);
      var keysOf = function(node) { return node && node.type === 'ObjectExpression' ? decl.keys(node) : new Map(); };
      var valueOf = function(keys, key) { var p = keys.get(key); return p && p.value; };
      var ref = function(node, opt_isType, opt_isRequire, opt_inScript) {
        var written = node && decl.str(node);
        if ( ! written ) return;
        var name = opt_isRequire ? written.split(/\s+as\s+/)[0] : written;
        if ( ! /^[\w.]+$/.test(name) ) return;
        var start = node.start + 1;
        if ( text.charAt(node.start) === '"' ) {
          self.addDiag_(diagnostics, text, node.start, node.end - node.start, 4,
            "Use single quotes for FOAM class references: '" + text.slice(start, node.end - 1) + "'");
        }
        if ( opt_isType && name.indexOf('.') === -1 ) {
          // FOAM reads a short name in foam.lang too.
          if ( ! self.validTypes_[name.toLowerCase()] && ! self.classKnown_(name) && ! self.classKnown_('foam.lang.' + name) ) {
            self.addDiag_(diagnostics, text, start, name.length, 3, "Unknown property type: '" + name + "'");
          }
        } else if ( self.classKnown_(name) || opt_inScript && ( own.indexOf(name) !== -1 || self.index.scriptDeclared(name) ) ) {
          self.addDeprecatedClassDiag_(diagnostics, text, start, name);
        } else {
          self.addDiag_(diagnostics, text, start, name.length, 2, "Unknown class: '" + name + "'");
        }
      };
      var property = function(node) {
        var k = keysOf(node);
        ref(valueOf(k, 'class'), true);
        ref(valueOf(k, 'of'));
        var view = valueOf(k, 'view');
        ref(view && view.type === 'ObjectExpression' ? valueOf(keysOf(view), 'class') : view);
      };
      var model = function(node) {
        if ( seen.has(node) ) return;
        seen.add(node);
        var k = keysOf(node);
        [ 'extends', 'refines', 'sourceModel', 'targetModel' ].forEach(function(key) { ref(valueOf(k, key)); });
        decl.items(valueOf(k, 'implements')).forEach(function(n) { ref(n); });
        decl.items(valueOf(k, 'requires')).forEach(function(n) { ref(n, false, true); });
        decl.items(valueOf(k, 'properties')).forEach(property);
        property(valueOf(k, 'sourceProperty'));
        property(valueOf(k, 'targetProperty'));
        decl.items(valueOf(k, 'classes')).forEach(function(n) { if ( n.type === 'ObjectExpression' ) model(n); });
      };
      models.forEach(function(m) { if ( m.type_ !== 'LIB' ) model(m.node_); });
      decl.calls(root, false, true).forEach(function(s) {
        decl.items(valueOf(keysOf(s.model), 'requires')).forEach(function(n) { ref(n, false, true, true); });
      });
    },

    function checkColumns_(m, text, diagnostics) {
      /** tableColumns may also name actions, which show as row buttons;
       *  searchColumns names properties only. */
      var keys = require('../../lib/read/declarations').keys(m.node_);
      var classId = this.cache.getClassId(m);
      if ( m.open_ || ! keys.get('tableColumns') && ! keys.get('searchColumns') ) return;
      if ( this.index.membersUnknown(classId, m) ) return;
      var props = this.collectPropNames_(m), actions = this.collectActionNames_(m);
      [ 'tableColumns', 'searchColumns' ].forEach(function(key) {
        var isTable = key === 'tableColumns';
        var list = keys.get(key) && keys.get(key).value;
        require('../../lib/read/declarations').items(list).forEach(function(n) {
          if ( n.type !== 'Literal' || typeof n.value !== 'string' || ! /^[\w.]+$/.test(n.value) ) return;
          var base = n.value.split('.')[0];   // 'owner.name' reads owner
          if ( props[base] || isTable && actions[base] ) return;
          this.addDiag_(diagnostics, text, n.start + 1, n.value.length, 2,
            ( isTable ? "Property or action '" : "Property '" ) + n.value + "' does not exist on " + ( classId || 'this class' ));
        }, this);
      }, this);
    },

    function validateInstantiations_(read, text, diagnostics) {
      /** Deprecated keys, and enum and primitive LITERAL values, of an object that
       *  makes an instance: X.create({}), a class followed by an object in a list or
       *  in arguments, and { class: 'X' } in code. */
      var tree = require('../../lib/read/tree'), found = [];
      var dotted = function(n) {
        var parts = [];
        for ( ; n && n.type === 'MemberExpression' && ! n.computed ; n = n.object ) parts.unshift(n.property.name);
        if ( ! n || n.type !== 'Identifier' && n.type !== 'ThisExpression' ) return null;
        if ( n.type === 'Identifier' && n.name !== 'self' ) parts.unshift(n.name);
        return parts.join('.');
      };
      var taken = new Set();
      var add = function(classText, object) {
        if ( ! classText || ! object || object.type !== 'ObjectExpression' || taken.has(object) ) return;
        taken.add(object);
        found.push({ classText: classText, object: object });
      };
      var pairs = function(list) {
        for ( var i = 1 ; i < list.length ; i++ ) add(list[i - 1] && dotted(list[i - 1]), list[i]);
      };
      var stack = [ { node: read.root, code: false } ];
      while ( stack.length ) {
        var item = stack.pop(), node = item.node, code = item.code;
        if ( node.type === 'CallExpression' ) {
          var c = node.callee;
          if ( c.type === 'MemberExpression' && ! c.computed && c.property.name === 'create' ) add(dotted(c.object), node.arguments[0]);
          pairs(node.arguments);
        } else if ( node.type === 'ArrayExpression' ) {
          pairs(node.elements);
        } else if ( node.type === 'ObjectExpression' && code ) {
          var first = node.properties[0];
          if ( first && first.type === 'Property' && ( first.key.name || first.key.value ) === 'class' &&
               typeof first.value.value === 'string' ) add(first.value.value, node);
        }
        if ( /Function/.test(node.type) ) code = true;
        var below = tree.children(node);
        for ( var i = below.length - 1 ; i >= 0 ; i-- ) stack.push({ node: below[i], code: code });
      }

      for ( var i = 0 ; i < found.length ; i++ ) {
        var object = found[i].object;
        var holder = read.models.filter(function(m) { return m.node_.start <= object.start && object.end <= m.node_.end; })[0];
        var classId = this.cache.buildRequiresMap(holder)[found[i].classText] || found[i].classText;
        if ( ! this.index.classExists(classId) ) continue;
        for ( var e = 0 ; e < object.properties.length ; e++ ) {
          var p = object.properties[e];
          if ( p.type === 'Property' && ! p.computed && p.key.type === 'Identifier' ) {
            this.checkInstanceEntry_(classId, p, text, diagnostics);
          }
        }
      }
    },

    function checkInstanceEntry_(classId, p, text, diagnostics) {
      var key = p.key.name, node = p.value;
      // Deprecation is about the key, whatever the value is.
      this.addDeprecatedPropertyDiag_(diagnostics, text, classId,
        { key: key, keyPos: { startPos: p.key.start, endPos: p.key.end } });
      var minus = node.type === 'UnaryExpression' && node.operator === '-';
      var v = minus ? node.argument.value : node.value;
      if ( node.type !== 'Literal' && ! minus ) return;
      var isStr = typeof v === 'string', isNum = typeof v === 'number', isBool = typeof v === 'boolean';
      if ( ! isStr && ! isNum && ! isBool ) return;
      var info = this.index.getPropertyInfo(classId, key);
      if ( ! info.found ) return;
      var off = node.start, len = node.end - node.start;

      if ( info.isEnum ) {
        // Empty is an unfilled value, mid-edit.
        if ( ! isStr || v === '' ) return;
        var names = info.enumValues.map(function(x) { return x.name; });
        // What the Enum property's adapt takes: a name in any spelling
        // constantize() reaches, a value or an ordinal.
        var enumCls = this.index.getClass(info.enumId);
        if ( names.indexOf(foam.String.constantize(v)) === -1 && names.indexOf(v) === -1 &&
             ! ( enumCls && enumCls.VALUES.some(function(x) { return x.value === v || String(x.ordinal) === v; }) ) ) {
          this.addDiag_(diagnostics, text, off, len, 2,
            "'" + v + "' is not a valid " + info.enumId + " value. Expected: " + names.join(', '),
            undefined,
            { relatedInformation: this.relatedAt_(info.enumId, null, 0, info.enumId + ' values are declared here') });
        }
      } else if ( info.primitiveKind === 'int' || info.primitiveKind === 'float' ) {
        if ( isStr ) this.addDiag_(diagnostics, text, off, len, 2, "'" + key + "' expects a numeric value, got a string literal");
      } else if ( info.primitiveKind === 'boolean' ) {
        if ( isStr || isNum ) this.addDiag_(diagnostics, text, off, len, 2, "'" + key + "' expects a boolean (true/false)");
      }
    },

    function collectPropNames_(model, opt_classId) {
      /** Property-name set for a model: registry props + own raw props. */
      var propNames = Object.create(null);
      var classId = opt_classId || this.cache.getClassId(model);
      this.index.memberSources(classId, model).forEach(function(id) {
        this.index.getProperties(id).forEach(function(p) { propNames[p.name] = true; });
      }, this);
      var ownProps = model.properties || [];
      for ( var i = 0 ; i < ownProps.length ; i++ ) {
        var p = ownProps[i];
        var name = typeof p === 'string' ? p : Array.isArray(p) ? p[0] : p.name;
        if ( name ) propNames[name] = true;
      }
      return propNames;
    },

    function collectActionNames_(model) {
      /** Action-name set for a model: registry actions + own raw actions.
       *  Mirrors collectPropNames_ — parent fallback covers mid-edit models
       *  not yet in the registry. */
      var actionNames = Object.create(null);
      var classId = this.cache.getClassId(model);
      this.index.memberSources(classId, model).forEach(function(id) {
        this.index.getActions(id).forEach(function(a) { actionNames[a.name] = true; });
      }, this);
      var ownActions = model.actions || [];
      for ( var i = 0 ; i < ownActions.length ; i++ ) {
        var a = ownActions[i];
        var name = typeof a === 'function' ? a.name : a && a.name;
        if ( name ) actionNames[name] = true;
      }
      return actionNames;
    },

    function localIds_(models) {
      var out = Object.create(null);
      var add = function(m, id) {
        out[id] = true;
        ( m.classes || [] ).forEach(function(inner) { if ( inner && inner.name ) add(inner, id + '.' + inner.name); });
      };
      models.forEach(function(m) { if ( m.type_ !== 'LIB' && ! m.refines && m.name ) add(m, this.cache.getClassId(m)); }, this);
      return out;
    },

    function pomDiagnostics_(text, uri) {
      /** Entry-level pom.js diagnostics (PomValidator.validateEntries),
       *  behind the diagnostics.pom flag. Offsets from the validator are
       *  mapped to line/char here; file-existence checks only run when the
       *  uri resolves to a disk path. */
      if ( ! this.pomValidator || ! this.featureOn_('diagnostics.pom') ) return [];

      var fsPath = null;
      if ( uri && uri.indexOf('file://') === 0 ) {
        try { fsPath = decodeURIComponent(uri.substring(7)); } catch (e) {}
      }

      var issues = this.pomValidator.validateEntries(text, fsPath);
      var out    = [];
      for ( var i = 0 ; i < issues.length ; i++ ) {
        var is = issues[i];
        out.push({
          range: {
            start: this.analyzer.offsetToPosition(text, is.start),
            end:   this.analyzer.offsetToPosition(text, is.end)
          },
          severity: is.severity,
          code:     is.code,
          source:   'foam-lsp',
          message:  is.message
        });
      }
      return out;
    },

    function toLSPDiagnostics_(diagnostics, caps) {
      /** Flatten Diagnostic instances to LSP protocol shape; pass raws through. */
      if ( ! diagnostics ) return diagnostics;
      var out = new Array(diagnostics.length);
      for ( var i = 0 ; i < diagnostics.length ; i++ ) {
        var d = diagnostics[i];
        out[i] = ( d && typeof d.toLSP === 'function' ) ? d.toLSP(caps) : d;
      }
      return out;
    },

    function validateModel_(m, text, diagnostics) {
      // LIB objects are not classes — skip all class-level validators.
      if ( m && m.type_ === 'LIB' ) return;

      var classId = this.cache.getClassId(m);

      // Validate Java blocks
      if ( this.featureOn_('diagnostics.java') ) {
        this.javaValidator.validateModel(m, classId, diagnostics, text,
          require('../uri').uriToPath(this.uri_) || undefined);
      }

      // One parse of css: feeds the four css checks below.
      var css = this.parseCSS_(m, text);

      // Validate CSS token references
      this.validateCSS_(m, text, css, diagnostics);

      this.checkColumns_(m, text, diagnostics);

      // Validate raw CSS values
      this.validateRawCSSValues_(m, text, css, diagnostics);

      // Warn about ^classname rules in css: that aren't applied from JS
      this.validateUnusedCSSClasses_(m, text, css, diagnostics);

      // Strike through each selector '^', which is deprecated for '<<'
      this.validateDeprecatedCaret_(text, css, diagnostics);

      // Report what the CSS grammar could not parse
      this.validateCSSSyntax_(text, css, diagnostics);

      // Validate expression parameters
      this.validateExpressions_(m, text, diagnostics);

      // Typing style rules. Off by default, also in a bare handler (unlike
      // featureOn_): only a project that asks for them gets them.
      if ( this.featureConfig && this.featureConfig.enabled('diagnostics.typing') ) {
        this.typingChecker.validateModel(m, text, diagnostics);
      }

      // i18n hardcoded .add() strings are scanned once per file in handle()
      // (validateAddStrings_), not here — they need whole-file scoping.
    },

    function validateAddStrings_(root, text, diagnostics) {
      /**
       * WARNING when a hardcoded user-facing string literal is passed to .add()
       * in a view's render code. Unlike declarative property/action labels (which
       * foam/i18n/scripts.jrl auto-extracts by name), in-body .add('...') text is
       * extracted by nothing and ships untranslated.
       *
       * Intentionally NOT matched: .start('tag') (structural, not display text)
       * and .translate('...') (already on the translation-service path).
       */
      if ( ! this.featureOn_('diagnostics.i18n') ) return;  // feature turned off
      if ( this.isI18nExemptUri_(this.uri_) ) return;       // test/demo/mock files exempt

      var tree = require('../../lib/read/tree');
      // A name used as a Set or Map is one: u2 elements have no delete() or has().
      var collections = new Set(), adds = [], stack = [ root ];
      var nameOf = function(n) {
        return n.type === 'Identifier' ? n.name : n.type === 'MemberExpression' && ! n.computed ? n.property.name : null;
      };
      while ( stack.length ) {
        var node = stack.pop(), c = node.callee;
        if ( node.type === 'CallExpression' && c.type === 'MemberExpression' && ! c.computed ) {
          if ( c.property.name === 'add' ) adds.push(node);
          else if ( c.property.name === 'delete' || c.property.name === 'has' ) collections.add(nameOf(c.object));
        }
        var target = node.type === 'VariableDeclarator' ? node.id : node.type === 'AssignmentExpression' ? node.left : null;
        var made = target && ( node.init || node.right );
        if ( made && made.type === 'NewExpression' && /^(Weak)?(Set|Map)$/.test(made.callee.name) ) collections.add(nameOf(target));
        var below = tree.children(node);
        for ( var i = below.length - 1 ; i >= 0 ; i-- ) stack.push(below[i]);
      }

      for ( var i = 0 ; i < adds.length ; i++ ) {
        var receiver = nameOf(adds[i].callee.object);
        if ( receiver && receiver !== 'self' && collections.has(receiver) ) continue;
        this.addArgLiterals_(adds[i].arguments).forEach(function(n) {
          var inner = n.start + 1;                                   // past the opening quote
          var content = text.substring(inner, n.end - 1);
          if ( ! this.isUserFacingText_(content) ) return;
          if ( this.lineHasI18nIgnore_(text, inner) ) return;        // per-line suppression
          this.addDiag_(diagnostics, text, inner, content.length, this.Diagnostic.WARNING,
            'Hardcoded display string "' + content + '" — define it as a messages: entry ' +
              '(in-body .add() text is not auto-extracted for i18n).',
            'i18n-hardcoded-display-string');
        }, this);
      }
    },

    function addArgLiterals_(args) {
      /** The string literals an argument can be: itself, an arm of `?:` or `||`,
       *  a part of a `+`. A literal inside a call or an object is not shown
       *  (.translate('key', 'text'), .create({ label: 'x' })). */
      var out = [], stack = args.slice().reverse();
      while ( stack.length ) {
        var n = stack.pop();
        if ( n.type === 'Literal' && typeof n.value === 'string' || n.type === 'TemplateLiteral' && ! n.expressions.length ) out.push(n);
        else if ( n.type === 'ConditionalExpression' ) stack.push(n.alternate, n.consequent);
        else if ( n.type === 'LogicalExpression' || n.type === 'BinaryExpression' && n.operator === '+' ) stack.push(n.right, n.left);
      }
      return out;
    },

    function isUserFacingText_(s) {
      /**
       * Conservative "looks like a word" test. Flags prose/words; skips all-caps
       * codes, single chars, and pure symbol/digit strings. Shared by the label
       * (HINT) and in-body .add() (WARNING) validators.
       */
      if ( ! s || typeof s !== 'string' ) return false;
      if ( /^#?[0-9a-fA-F]{3,8}$/.test(s) ) return false;  // hex color ('#fff', 'aabbcc')
      if ( /^[\d.]+(px|em|rem|%|vh|vw|vmin|vmax|pt|s|ms|deg|fr|ch|ex)$/i.test(s) ) return false; // CSS unit value
      // programmatic identifier / key with no spaces — e.g. 'superuser.enable',
      // 'foam.core.X' (dotted between word chars). Excludes permission/collection
      // adds. Keeps prose ('Upload Complete') and ellipsis ('Processing...').
      if ( ! /\s/.test(s) && /[A-Za-z0-9_$]\.[A-Za-z0-9_$]/.test(s) ) return false;
      if ( ! /[a-z]/.test(s) ) return false;       // needs a lowercase letter → skips 'ID','API','Y','OK'
      if ( ! /[A-Za-z]{2}/.test(s) ) return false; // needs 2+ consecutive letters → skips symbols/digits
      return true;
    },

    function isI18nExemptUri_(uri) {
      /**
       * True for files where i18n diagnostics are noise: test/demo/mock sources.
       * Framework and product views are NOT exempt.
       */
      if ( ! uri ) return false;
      if ( /(?:^|\/)(?:test|tests|demo|demos|mock|mocks)\//i.test(uri) ) return true;
      if ( /Test\.js$/.test(uri) ) return true;
      if ( /Mock[^\/]*\.js$/.test(uri) ) return true;
      return false;
    },

    function lineHasI18nIgnore_(text, offset) {
      /**
       * True when the source line containing `offset` carries an `i18n-ignore`
       * marker (e.g. a trailing `// i18n-ignore` comment) — per-line opt-out.
       */
      var start = text.lastIndexOf('\n', offset) + 1;
      var end = text.indexOf('\n', offset);
      if ( end === -1 ) end = text.length;
      return text.substring(start, end).indexOf('i18n-ignore') !== -1;
    },

    function parseCSS_(model, text) {
      /**
       * Parse model.css once for the css checks of one validateModel_ pass.
       * Returns { parser, tree, base } (base: offset of the css text in the
       * file, so file offset = base + node.start), or null when there is no
       * css: string or the registry has no CSS grammar.
       */
      var p = require('../../lib/read/declarations').keys(model.node_).get('css');
      var parser = this.cssParser_;
      if ( ! p || ! parser ) return null;
      var node = p.value, cssStr = model.css;
      // A template with ${} is read as written, so that offsets still hold.
      if ( node.type === 'TemplateLiteral' && node.expressions.length ) cssStr = text.slice(node.start + 1, node.end - 1);
      if ( ! cssStr || typeof cssStr !== 'string' ) return null;
      return { parser: parser, tree: parser.parse(cssStr), base: node.start + 1,
        hasExpressions: node.type === 'TemplateLiteral' && node.expressions.length > 0 };
    },

    function validateCSS_(model, text, css, diagnostics) {
      /**
       * Validate $token references inside css: template strings.
       * Reports unknown CSS token names as warnings.
       * Tokens declared in the model's own cssTokens: [...] array or
       * inherited from the extends chain are recognized as valid.
       *
       * tokens() holds only the $names FOAM replaces as tokens: a $name in
       * a comment, a string or an unquoted url() is left out (hazards()
       * covers those). Its name is the full chain, so a ColorToken suffix
       * like $primary400$foreground validates as one name.
       */
      if ( ! this.cssTokenResolver || ! css ) return;

      var localTokens = this.collectLocalCssTokens_(model);
      var tokens      = css.parser.tokens(css.tree);
      for ( var i = 0 ; i < tokens.length ; i++ ) {
        var t = tokens[i];
        // Class-scoped form: $foam.u2.Tabs.tabColor. Problem: the resolver
        // is keyed by bare token name and the old regex stopped at the
        // first '.', so this form reported a false "Unknown CSS token:
        // '$foam'". FOAM resolves it through the named class at runtime,
        // which this check cannot see, so it is skipped: no report beats
        // a wrong one.
        if ( t.cls ) continue;
        if ( localTokens[t.name] ) continue;
        if ( ! this.cssTokenResolver.tokenExists(t.name) ) {
          this.addDiag_(diagnostics, text, css.base + t.start, t.end - t.start, 2,
            "Unknown CSS token: '$" + t.name + "'");
        }
      }
    },

    function cssTokenEntries_(tokens) {
      /**
       * Normalize a raw-file cssTokens declaration to [{name, value}].
       * CSSTokenModelRefinement's adapt accepts three author forms — the
       * LSP reads pre-adapt file models, so it must accept the same three:
       *   1. [ { name, value } ]   (object array; also the registry form)
       *   2. { name: value }       (plain map)
       *   3. [ ['name', value] ]   (pair array)
       */
      if ( ! tokens ) return [];
      var out = [];
      if ( ! Array.isArray(tokens) ) {
        if ( typeof tokens !== 'object' ) return [];
        for ( var key in tokens ) out.push({ name: key, value: tokens[key] });
        return out;
      }
      for ( var i = 0 ; i < tokens.length ; i++ ) {
        var t = tokens[i];
        if ( ! t ) continue;
        if ( Array.isArray(t) )     out.push({ name: t[0], value: t[1] });
        else if ( t.name )          out.push({ name: t.name, value: t.value });
      }
      return out;
    },

    function collectLocalCssTokens_(model) {
      /**
       * Build a set of CSS token names declared on the model itself or
       * inherited from its extends chain. Walks up `extends` via the index;
       * unknown ancestors are silently skipped.
       */
      var set = Object.create(null);
      var self = this;
      var addFrom = function(tokens) {
        var entries = self.cssTokenEntries_(tokens);
        for ( var i = 0 ; i < entries.length ; i++ ) set[entries[i].name] = true;
      };
      addFrom(model.cssTokens);

      var parentId = model.extends;
      var guard = 0;
      while ( parentId && guard++ < 32 ) {
        var parentCls = this.index.getClass(parentId);
        if ( ! parentCls || ! parentCls.model_ ) break;
        addFrom(parentCls.model_.cssTokens);
        parentId = parentCls.model_.extends;
      }
      return set;
    },

    function validateRawCSSValues_(m, text, css, diagnostics) {
      /**
       * Warn when raw color values are used where CSS tokens should be.
       * Checks css: template strings and color properties on enum values.
       * Consistent with CSSAuditTest.js detection patterns.
       *
       * In css:, a raw colour is a hex hash (#fff, #ffffffff) or an
       * rgb/rgba/hsl/hsla function in the value of a colour property. A
       * var() is not searched: its fallback is not used while the custom
       * property is set. Comments, strings and url() text are not value
       * components, so a '#fff' in them is never reported.
       */
      var rawColorValue = /#[0-9a-fA-F]{3,8}\b|rgba?\s*\(|hsla?\s*\(/;
      var localTokenValues = this.collectLocalCssTokenValueMap_(m);

      // Check css: template string
      if ( css ) {
        var self  = this;
        var decls = css.parser.declarations(css.tree);
        for ( var d = 0 ; d < decls.length ; d++ ) {
          if ( decls[d].custom || ! this.RAW_COLOR_PROPERTIES[decls[d].property.toLowerCase()] ) continue;
          css.parser.walk(decls[d].node.value, function(n) {
            var fn = n.kind === 'function' && n.name.toLowerCase();
            if ( fn === 'var' ) return false;
            if ( ( n.kind === 'hash' && n.isHexColor ) || self.RAW_COLOR_FUNCTIONS[fn] ) {
              self.addDiag_(diagnostics, text, css.base + n.start, n.end - n.start, 2,
                self.rawColorMessage_(n.raw, localTokenValues));
              return false;
            }
          });
        }
      }

      // Check enum values with color properties
      var decl = require('../../lib/read/declarations');
      ( m.values || [] ).forEach(function(v) {
        if ( ! v || ! v.node_ ) return;
        var keys = decl.keys(v.node_);
        var p = keys.get('color') || keys.get('background');
        var color = p && decl.str(p.value);
        if ( color && rawColorValue.test(color) ) {
          this.addDiag_(diagnostics, text, p.value.start + 1, color.length, 2,
            this.rawColorMessage_(color, localTokenValues));
        }
      }, this);
    },

    function collectLocalCssTokenValueMap_(model) {
      /**
       * Map of normalized color value → local token name, for reverse lookup.
       * Only string-valued tokens are included — function/$-reference values
       * can't be resolved without the runtime.
       */
      var map = Object.create(null);
      var normalize = function(v) {
        if ( ! v || typeof v !== 'string' ) return null;
        var s = v.trim().toLowerCase();
        var m3 = s.match(/^#([0-9a-f]{3})$/);
        if ( m3 ) {
          var c = m3[1];
          return '#' + c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
        }
        return s;
      };
      var self = this;
      var addFrom = function(tokens) {
        var entries = self.cssTokenEntries_(tokens);
        for ( var i = 0 ; i < entries.length ; i++ ) {
          var n = normalize(entries[i].value);
          if ( n && ! map[n] ) map[n] = entries[i].name;
        }
      };
      addFrom(model.cssTokens);
      var parentId = model.extends;
      var guard = 0;
      while ( parentId && guard++ < 32 ) {
        var cls = this.index.getClass(parentId);
        if ( ! cls || ! cls.model_ ) break;
        addFrom(cls.model_.cssTokens);
        parentId = cls.model_.extends;
      }
      return map;
    },

    function validateDeprecatedCaret_(text, css, diagnostics) {
      /**
       * '^' is the old spelling of the class shorthand; '<<' replaces it.
       * FOAM stops replacing '^' on 2027-06-30, so CSS's own [attr^=x]
       * works in css: blocks. Until then each '^' in a selector gets a hint
       * the editor strikes through. A '^' inside [attr^=x], a string or a
       * comment is left alone: none of them is meant as the shorthand.
       */
      if ( ! css ) return;
      var self = this;
      css.parser.walk(css.tree, function(n) {
        if ( n.kind !== 'caret' || n.raw !== '^' || n.context || n.inAttr ) return;
        self.addDiag_(diagnostics, text, css.base + n.start, 1, self.Diagnostic.HINT,
          "'^' is deprecated: write '<<'. FOAM stops replacing '^' on 2027-06-30.",
          'deprecated-css-caret', { tags: [ self.Diagnostic.DEPRECATED ] });
      });
    },

    function validateUnusedCSSClasses_(model, text, css, diagnostics) {
      /**
       * Flag ^classname rules in css: that no JS code applies via
       * this.myClass('name') / myClass("name") / myClass(`name`).
       *
       * Suppressed entirely when the class, or one it shares the css with
       * (a parent, a subclass, a class that mixes it in), builds a class name
       * at run time (myClass(state), myClass('status-' + x),
       * myClass() + '-' + x); per name when their code holds the name in a
       * string.
       */
      if ( ! css ) return;

      // Collect ^name carets from selectors whose name looks like a class
      // (letter-start). Only selector carets count: a '^' in a comment, a
      // string or the '^=' of [class^=x] names no class of this model.
      // Keep EVERY occurrence per name: an unused class is flagged at each
      // selector it appears in — ^foo, ^foo:hover, ^foo p — not just the
      // first (issue #5092: pseudo-selector occurrences escaped the warning).
      var defs  = Object.create(null);
      var order = [];
      var src   = css.tree.raw;
      css.parser.walk(css.tree, function(n) {
        if ( n.kind !== 'selector' ) return;
        for ( var c = 0 ; c < n.carets.length ; c++ ) {
          var caret = n.carets[c];
          if ( caret.context || caret.inAttr ) continue;
          var e = caret.end;
          if ( ! /[a-zA-Z]/.test(src[e] || '') ) continue;
          while ( e < src.length && /[a-zA-Z0-9_\-]/.test(src[e]) ) e++;
          // <<row-${x} is a name only code can tell.
          if ( src.startsWith('${', e) ) continue;
          var name = src.substring(caret.end, e);
          if ( ! defs[name] ) { defs[name] = []; order.push(name); }
          defs[name].push({ offset: css.base + caret.start, len: e - caret.start, sym: caret.raw });
        }
        return false;
      });
      if ( order.length === 0 ) return;

      var hay = this.codeText_(model) + this.builtCode_(model, text);
      var used   = this.cssNamesIn_(hay);
      var unused = order.filter(function(name) { return ! used(name); });
      if ( unused.length === 0 ) return;

      // myClass() names the class of the object it runs on, so a parent's
      // code applies this css, and a subclass or a class that mixes this one
      // in inherits it. Element has the myClass() all of them share.
      var ids = this.index.getInheritanceChain(model.refines || model.extends);
      if ( ids.indexOf('foam.u2.Element') !== -1 ) ids.length = ids.indexOf('foam.u2.Element');
      // A class whose name is still empty has no id, and nothing below it.
      var down = [ this.cache.getClassId(model) ].filter(Boolean);
      for ( var s = 0 ; s < down.length ; s++ ) {
        // A half-typed class can extend or mix in itself.
        this.index.getSubclasses(down[s], true).forEach(function(id) {
          if ( down.indexOf(id) === -1 ) down.push(id);
        });
      }
      ids = ids.concat(down.slice(1));
      for ( var s = 0 ; s < ids.length ; s++ ) {
        var cls = this.index.getClass(ids[s]);
        if ( cls ) hay += this.codeText_(cls.model_);
      }

      // myClass() takes no name or one whole literal; anything else is built.
      // The spaces are inside the lookaheads, or backtracking skips them.
      if ( /myClass\s*\((?!\s*\))(?!\s*(['"`])(?:(?!\1)[^\\$\n])*\1\s*\))/.test(hay) ||
           // A bare myClass() is the start of a built name, unless it is a whole argument.
           /myClass\s*\(\s*\)/.test(hay.replace(/[(,\[]\s*(?:[\w$]+\.)*myClass\s*\(\s*\)\s*(?=[,)\]])/g, '')) ) return;

      used = this.cssNamesIn_(hay);
      for ( var i = 0 ; i < order.length ; i++ ) {
        var name = order[i];
        if ( unused.indexOf(name) === -1 || used(name) ) continue;
        for ( var j = 0 ; j < defs[name].length ; j++ ) {
          // UNNECESSARY: the rule is dead CSS, so the editor fades it out
          // on top of the warning squiggle.
          this.addDiag_(diagnostics, text, defs[name][j].offset, defs[name][j].len, 2,
            "Unused CSS class '" + defs[name][j].sym + name + "': no matching this.myClass('" + name + "') call",
            undefined, { tags: [ this.Diagnostic.UNNECESSARY ] });
        }
      }
    },

    function builtCode_(model, text) {
      /** The source of every function a member list of the file writes: codeText_
       *  has none of those that code builds (an IIFE, .map, a ? b : c). */
      var decl = require('../../lib/read/declarations'), tree = require('../../lib/read/tree');
      var keys = decl.keys(model.node_), out = '', stack = [];
      [ 'properties', 'methods', 'listeners', 'actions', 'constants', 'values' ].forEach(function(k) {
        if ( keys.get(k) ) stack.push(keys.get(k).value);
      });
      while ( stack.length ) {
        var node = stack.pop();
        if ( /Function/.test(node.type) ) out += '\n' + text.slice(node.start, node.end);
        else stack.push.apply(stack, tree.children(node));
      }
      return out.replace(this.TAG_NAME, '');
    },

    function codeText_(model) {
      /** The source of every function in a model, a property's included, and
       *  the strings it sets as values. A tag, an attribute or a plain
       *  addClass('x') is left out: it names no '<<x' class. */
      var out  = '';
      var seen = new Set();
      var walk = function(v, depth) {
        if ( typeof v === 'function' ) { out += '\n' + v.toString(); return; }
        if ( ! v || typeof v !== 'object' || depth > 5 || seen.has(v) ) return;
        seen.add(v);
        var obj = v.instance_ || v;
        for ( var key in obj ) {
          // Never a getter: a value can be a live object, and one in its
          // context (Window.js, params) throws outside a browser.
          var o = ( Object.getOwnPropertyDescriptor(obj, key) || {} ).value;
          if ( typeof o !== 'string' ) walk(o, depth + 1);
          else if ( key === 'code' ) out += '\n' + o;
          else if ( key === 'value' ) out += "\n'" + o.replace(/[\\'"`\n]/g, ' ') + "'";
        }
      };
      [ 'properties', 'methods', 'listeners', 'actions', 'constants', 'values' ].forEach(function(k) {
        walk(model[k], 0);
      });
      return out.replace(this.TAG_NAME, '');
    },

    function cssNamesIn_(code) {
      /** Whether codeText_()'s answer names a class: a function of the name.
       *  myClass('no-label') names 'no-label' only; in any other string the
       *  name may follow a space, a dot or a dash ('x done', '.x-done'). */
      var named = Object.create(null);
      code = code.replace(/myClass\s*\(\s*(['"`])([\w-]+)\1\s*\)/g, function(_, q, name) { named[name] = true; return ''; });
      var strings = require('../../lib/jsScan').scan(code).strings.
        map(function(s) { return code.substring(s[0], s[1]); }).join('\n');
      var self = this;
      return function(name) {
        return !! named[name] ||
          new RegExp("[\\s.\\-'\"`]" + self.escapeRegex_(name) + "[\\s'\"`]").test(strings);
      };
    },

    function validateCSSSyntax_(text, css, diagnostics) {
      /**
       * Report what the CSS grammar could not parse. Problem: a browser
       * silently drops a statement it cannot parse, so a missing ';' or a
       * '//' line in css: lost a rule with no sign in the editor. Error
       * nodes are ERRORs ('CSS syntax: <message>'); a string, comment,
       * function, paren or bracket left open is a WARNING ('CSS syntax:
       * Unclosed <kind>'). The underline stops at the end of the line the
       * node starts on, so an error that swallowed a block does not paint
       * the rest of the file. Gated by diagnostics.cssSyntax.
       */
      // What a ${} stands for is unknown, so neither is the syntax around it.
      if ( ! css || css.hasExpressions || ! this.featureOn_('diagnostics.cssSyntax') ) return;
      var self = this;
      var add  = function(start, end, severity, message) {
        var off = css.base + start;
        var eol = text.indexOf('\n', off);
        if ( eol === -1 ) eol = text.length;
        self.addDiag_(diagnostics, text, off, Math.max(1, Math.min(end - start, eol - off)),
          severity, 'CSS syntax: ' + message);
      };

      var errors = css.parser.errors(css.tree);
      for ( var i = 0 ; i < errors.length ; i++ ) {
        var e = errors[i];
        if ( e.kind !== 'error' ) {
          add(e.start, e.end, 2, 'Unclosed ' + e.kind);
        } else if ( e.raw.substring(0, 2) === '//' ) {
          add(e.start, e.end, 1, this.LINE_COMMENT_MESSAGE);
        } else {
          add(e.start, e.end, 1, e.message);
        }
      }

      // A '//' line just before a rule is no error to the grammar: it reads
      // as part of that rule's selector ('// note\n^title { }' has the
      // selector '// note ^title'), which a browser rejects with the whole
      // rule. A '//' inside a selector's comment or string is left alone.
      css.parser.walk(css.tree, function(n) {
        if ( n.kind !== 'selector' ) return;
        for ( var at = n.raw.indexOf('//') ; at !== -1 ; at = n.raw.indexOf('//', at + 2) ) {
          var pos = n.start + at;
          if ( n.parts.some(function(p) { return pos >= p.start && pos < p.end; }) ) continue;
          add(pos, n.end, 1, self.LINE_COMMENT_MESSAGE);
          break;
        }
        return false;
      });
    },

    function escapeRegex_(s) {
      return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    },

    function rawColorMessage_(rawVal, opt_localTokenValues) {
      /**
       * Build a raw-color diagnostic message that names the matching CSS
       * token when one exists. Checks local tokens first, then the global
       * resolver. No match → honest "no token matches" message.
       */
      if ( opt_localTokenValues ) {
        var needle = rawVal ? rawVal.trim().toLowerCase() : '';
        var m3 = needle.match(/^#([0-9a-f]{3})$/);
        if ( m3 ) {
          var c = m3[1];
          needle = '#' + c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
        }
        var localName = opt_localTokenValues[needle];
        if ( localName ) {
          return "Prefer CSS token '$" + localName + "' over raw color '" + rawVal + "'";
        }
      }
      if ( this.cssTokenResolver ) {
        var token = this.cssTokenResolver.findTokenForValue(rawVal);
        if ( token ) {
          return "Prefer CSS token '$" + token + "' over raw color '" + rawVal + "'";
        }
      }
      return "Raw color '" + rawVal + "' — no matching CSS token in the registry";
    },

    function validateExpressions_(m, text, diagnostics) {
      /**
       * Validate expression function parameters are real property names.
       * Handles trailing $ (slot access), deep $ chains (block$flowParent$value),
       * inner classes (classes: [...]), and the property objects of a relationship,
       * which are installed on its source and target models.
       */
      var decl = require('../../lib/read/declarations'), tree = require('../../lib/read/tree');
      var classId = this.cache.getClassId(m);
      var keys = decl.keys(m.node_);
      var scopes = [ this.buildPropScope_(classId, m, m.node_) ];
      ( m.classes || [] ).forEach(function(inner, i) {
        if ( inner && inner.node_ ) scopes.push(this.buildPropScope_(( classId || '' ) + '.' + ( inner.name || 'InnerClass' + i ), inner, inner.node_));
      }, this);
      // A host the registry does not know gets no scope of names to check against.
      if ( m.type_ === 'RELATIONSHIP' ) [ 'source', 'target' ].forEach(function(side) {
        var p = keys.get(side + 'Property');
        if ( ! p ) return;
        var host = this.index.getRelationshipProperty(m, side).hostClassId;
        scopes.push(host && this.index.getClass(host) ? this.buildPropScope_(host, {}, p.value) :
          { classId: host, propNames: null, node: p.value });
      }, this);

      var stack = [ m.node_ ];
      while ( stack.length ) {
        var node = stack.pop(), below = tree.children(node);
        for ( var i = below.length - 1 ; i >= 0 ; i-- ) stack.push(below[i]);
        if ( node.type !== 'Property' || ( node.key.name || node.key.value ) !== 'expression' ||
             ! node.value.params || ! node.value.params.length ) continue;
        // The narrowest scope around the expression.
        var scope = scopes[0];
        scopes.forEach(function(s) {
          if ( node.start >= s.node.start && node.end <= s.node.end && s.node.end - s.node.start <= scope.node.end - scope.node.start ) scope = s;
        });
        if ( ! scope.propNames || scope.open || this.index.membersUnknown(scope.classId, scope === scopes[0] ? m : null) ) continue;
        node.value.params.forEach(function(param) {
          if ( param.type === 'Identifier' ) this.checkExpressionParam_(scope, param, text, diagnostics);
        }, this);
      }
    },

    function checkExpressionParam_(scope, param, text, diagnostics) {
      // A trailing $ asks for the slot; the others walk a path.
      var segments = param.name.replace(/\$$/, '').split('$');
      var first = segments[0];
      if ( /^[_$]?$/.test(first) || first === 'x' || first === 'data' || first === 'self' || first === 'this' ) return;
      if ( ! scope.propNames[first] ) {
        this.addDiag_(diagnostics, text, param.start, param.end - param.start, 2,
          "Property '" + first + "' does not exist on " + ( scope.classId || 'this class' ).replace(/^\./, ''));
        return;
      }
      var classId = segments.length > 1 && this.index.resolvePropertyTypeClassId(scope.classId, first);
      for ( var s = 1 ; s < segments.length ; s++ ) {
        if ( ! classId || this.index.membersUnknown(classId) ) return;
        var segment = segments[s];
        if ( ! this.index.getProperties(classId).some(function(p) { return p.name === segment; }) ) {
          var at = text.indexOf(segment, param.start);
          this.addDiag_(diagnostics, text, at === -1 ? param.start : at, segment.length, 2,
            "Property '" + segment + "' does not exist on " + classId);
          return;
        }
        classId = this.index.resolvePropertyTypeClassId(classId, segment);
      }
    },

    function buildPropScope_(classId, modelObj, node) {
      /**
       * { classId, propNames, node, open }: the names that are valid as
       * `expression:` parameters, i.e. anything accessible on `this.`: own and
       * inherited properties, imports and constants.
       */
      var propNames = this.collectPropNames_(Object.assign({}, modelObj, { classId_: classId }), classId);
      ( modelObj.imports || [] ).forEach(function(imp) {
        var entry = typeof imp === 'string' ? require('../../lib/importEntry')(imp) : imp;
        var name  = entry && entry.name && entry.name.replace(/\?$/, '');
        if ( name ) propNames[name] = true;
      });
      var consts = modelObj.constants;
      if ( Array.isArray(consts) ) consts.forEach(function(c) {
        var name = typeof c === 'string' ? c : c && c.name;
        if ( name ) propNames[name] = true;
      });
      else if ( consts ) Object.keys(consts).forEach(function(name) { propNames[name] = true; });
      return { classId: classId, propNames: propNames, node: node, open: modelObj.open_ };
    },

    function classKnown_(classId) {
      /** Whether the file being checked can name the class. One a POM lists runs
       *  with the classes POMs list; any other may run with any declared class,
       *  its own and their inner ones included. */
      if ( this.local_[classId] ) return true;
      if ( this.index.classExists(classId) || this.index.getFilePath(classId) ) return true;
      var path = decodeURIComponent(( this.uri_ || '' ).replace(/^file:\/\//, ''));
      return ! this.index.findOwnerEntry_(path) && this.index.classDeclared(classId);
    },

    function addDiag_(diagnostics, text, offset, length, severity, message, opt_code, opt_extra) {
      /** opt_extra: { tags, relatedInformation } — both optional. */
      var pos = this.analyzer.offsetToPosition(text, offset);
      diagnostics.push(this.Diagnostic.create({
        range: {
          start: pos,
          end: { line: pos.line, character: pos.character + length }
        },
        severity: severity,
        message: message,
        code: opt_code,
        tags: ( opt_extra && opt_extra.tags ) || [],
        relatedInformation: ( opt_extra && opt_extra.relatedInformation ) || []
      }));
    },

    function addDeprecatedClassDiag_(diagnostics, text, offset, classId) {
      /**
       * A class marked `deprecated:` in its source (FoamIndex.getDeprecation)
       * gave no warning to a file that still extends or requires it. Flag the
       * reference as a HINT tagged DEPRECATED (the editor strikes it
       * through), pointing back at the class declaration.
       */
      var dep = this.index.getDeprecation(classId);
      if ( ! dep ) return;
      this.addDiag_(diagnostics, text, offset, classId.length, this.Diagnostic.HINT,
        "'" + classId + "' is deprecated" + ( dep.message ? ': ' + dep.message : '' ),
        'deprecated-class',
        { tags: [ this.Diagnostic.DEPRECATED ],
          relatedInformation: this.relatedAt_(classId, null, 0, classId + ' is declared deprecated here') });
    },

    function addDeprecatedPropertyDiag_(diagnostics, text, classId, entry) {
      /**
       * Same marker on a property — StepWizardConfig.wizardView is declared
       * `{ deprecated: true, ... }` — flagged at the key of a
       * X.create({ wizardView: ... }) or .tag(this.X, { ... }) entry. The
       * property may be inherited; getDeprecation finds the class that
       * declares it.
       */
      var dep = this.index.getDeprecation(classId, entry.key);
      if ( ! dep ) return;
      var off = entry.keyPos.startPos;
      this.addDiag_(diagnostics, text, off, entry.keyPos.endPos - off, this.Diagnostic.HINT,
        "'" + entry.key + "' is deprecated on " + dep.owner + ( dep.message ? ': ' + dep.message : '' ),
        'deprecated-property',
        { tags: [ this.Diagnostic.DEPRECATED ],
          relatedInformation: this.relatedAt_(dep.owner, entry.key, 7 /* SymbolKind.Property */,
            dep.owner + '.' + entry.key + ' is declared deprecated here') });
    },

    function relatedAt_(classId, memberName, kind, message) {
      /** One-element relatedInformation list pointing at a class (or its
       *  member) declaration; empty when the class has no file. */
      var pos = this.index.getSymbolPosition(classId, memberName, kind);
      if ( ! pos || ! pos.uri ) return [];
      var at = { line: pos.line || 0, character: pos.character || 0 };
      return [ { location: { uri: pos.uri, range: { start: at, end: at } }, message: message } ];
    }
  ]
});
