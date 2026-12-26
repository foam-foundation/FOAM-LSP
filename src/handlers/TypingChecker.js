/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Diagnostics typing-property-no-class, typing-untyped-args, typing-import-no-type and
// typing-dao-import-no-of. check(m, text) returns each finding with its fixes, so the
// warning and the quick fix are one answer.
//
// A property with a literal value: gets one preferred fix (Float, String, Boolean,
// Array). A whole number gets Int, Long and Float and none preferred, because Int
// truncates. No fix when the value does not say.
//
// The gate is explicit, not featureOn_: a handler with no config gives no typing
// warnings.

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'TypingChecker',

  documentation: `Typing style rules: a model says the type of each property,
    method argument and import, so tools (a type checker, completion, hover)
    know it. Off unless the project asks (diagnostics.typing; a
    foam-check.config.json turns it on, see FeatureConfig projectDefaults).

    Reads the model as written (lib/read/models): only what this file
    declares is checked. The live class then has the last word where FOAM
    fills a type in: a property with no class that overrides a parent's gets
    the parent's class, and a method override inherits its parent's args.
    Each finding carries its quick fix, so DiagnosticsHandler (the warning)
    and CodeActionHandler (the fix) share one answer.`,

  requires: [
    'foam.parse.lsp.CursorAnalyzer',
    'foam.parse.lsp.Diagnostic'
  ],

  constants: {
    // What each rule says, by diagnostic code.
    RULES: {
      'typing-property-no-class': {
        message: 'Property "%s" has no class, so its type is unknown.',
        fix: "Add a class, for example class: 'String'."
      },
      'typing-untyped-args': {
        message: 'Method "%s" has arguments with no type.',
        fix: "Use the object form: { name, args: 'Type name', code: function(name) {...} }."
      },
      'typing-import-no-type': {
        message: 'Import "%s" has no type.',
        fix: "Use the object form: { name: 'x', key: 'x', type: 'Type' }."
      },
      'typing-dao-import-no-of': {
        message: 'DAO import "%s" does not say what it holds.',
        fix: "Add of: '<class id>' to the import."
      }
    },
    // A whole number does not say which class: FOAM gives a property with no
    // class a plain Property (foam3 EndBoot.js:44-48), and Int truncates in JS
    // and is an int in Java. So the three are offered, none preferred.
    NUMBER_CLASSES: [ 'Int', 'Long', 'Float' ],
    NUMBER_FIX: "Pick the class by what the number means: class: 'Int' for a whole number that fits in 32 bits, class: 'Long' for ids, timestamps and big counts, class: 'Float' for decimals."
  },

  properties: [
    { name: 'index' },
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.CursorAnalyzer',
      name: 'analyzer',
      factory: function() { return this.CursorAnalyzer.create(); }
    }
  ],

  methods: [
    function check(m, text) {
      /**
       * The findings for model m in text: [{ code, name, start, end, fixes }],
       * start/end the offsets of the member's name, fixes a list (empty when
       * there is none) of { title, offset, insert }.
       */
      if ( ! m || m.type_ === 'LIB' ) return [];
      var decl  = require('../../lib/read/declarations');
      var keys  = decl.keys(m.node_);
      var live  = this.liveAxiom_(m);
      var out = [];
      // name -> { node: the member, nameStart, nameEnd: its name without the quotes }
      var spans = function(list) {
        var p = keys.get(list), out = new Map();
        ( p ? decl.elements(p.value, true, false) : [] ).forEach(function(e) {
          var named = e.node.type === 'ObjectExpression' ? decl.keys(e.node).get('name').value :
            e.node.type === 'FunctionExpression' ? e.node.id : e.node.type === 'ArrayExpression' ? e.node.elements[0] : e.node;
          var quoted = named.type === 'Identifier' ? 0 : 1;
          out.set(e.name, { node: e.node, nameStart: named.start + quoted, nameEnd: named.end - quoted });
        });
        return out;
      };
      var properties = spans('properties'), methods = spans('methods');
      var add = function(code, name, span, opt_fixes) {
        out.push({ code: code, name: name, start: span[0], end: span[1], fixes: opt_fixes || [] });
      };
      var named = keys.get('name') || keys.get('refines');
      var fallback = named ? [ named.value.start + 1, named.value.end - 1 ] : [ m.node_.start, m.node_.start ];

      ( m.properties || [] ).forEach(function(p) {
        var name = typeof p === 'string' ? p : Array.isArray(p) ? p[0] : p && p.name;
        if ( ! name || ( p && typeof p === 'object' && ! Array.isArray(p) && p['class'] ) ) return;
        var ax = live(name);
        if ( ax && ax.cls_ && ax.cls_.id !== 'foam.lang.Property' ) return;   // a class FOAM gave it
        var e = properties.get(name);
        add('typing-property-no-class', name, e ? [ e.nameStart, e.nameEnd ] : fallback,
          e && typeof p === 'object' && ! Array.isArray(p) ? this.classFixes_(p, e.node.start) : null);
      }, this);

      ( m.methods || [] ).forEach(function(f) {
        var name = typeof f === 'function' ? f.name : f && f.name;
        var code = typeof f === 'function' ? f : f && f.code;
        if ( ! name ) return;
        var ax = live(name);
        // `code: foam.mmethod({...})` is a function only FOAM can tell.
        if ( typeof code !== 'function' && f && 'code' in f ) code = ax && ax.code;
        if ( typeof code !== 'function' || ! code.length ) return;
        if ( typeof f === 'object' && this.argsTyped_(f.args, code.length) ) return;
        if ( ax && this.argsTyped_(ax.args, code.length) ) return;            // args it inherits
        var e = methods.get(name);
        add('typing-untyped-args', name, e ? [ e.nameStart, e.nameEnd ] : fallback);
      }, this);

      var imports = decl.items(keys.get('imports') && keys.get('imports').value);
      ( m.imports || [] ).forEach(function(im) {
        // 'key? as name': the class's member is the name; the text to find is the key.
        var parts = typeof im === 'string' ? im.split(/\s+as\s+/) : null;
        var key   = parts ? parts[0].replace(/\?$/, '') : im && ( im.key || im.name );
        var name  = parts ? ( parts[1] || key ) : im && im.name;
        if ( ! name ) return;
        var span = this.importSpan_(imports, key) || this.importSpan_(imports, name) || fallback;
        if ( typeof im === 'string' || ( typeof im.type !== 'string' && typeof im.of !== 'string' ) ) {
          add('typing-import-no-type', name, span);
        } else if ( im.type === 'foam.dao.DAO' && typeof im.of !== 'string' ) {
          add('typing-dao-import-no-of', name, span);
        }
      }, this);

      return out;
    },

    function validateModel(m, text, diagnostics) {
      /** Push the findings for m as WARNING diagnostics (DiagnosticsHandler.validateModel_). */
      var self = this;
      this.check(m, text).forEach(function(f) {
        var r = self.RULES[f.code];
        diagnostics.push(self.Diagnostic.create({
          range: {
            start: self.analyzer.offsetToPosition(text, f.start),
            end:   self.analyzer.offsetToPosition(text, f.end)
          },
          severity: self.Diagnostic.WARNING,
          message:  r.message.replace('%s', f.name) + ' ' + r.fix,
          code:     f.code,
          fix:      f.fixes
        }));
      });
    },

    function liveAxiom_(m) {
      /**
       * name -> the live axiom of that name, or null. From the class itself;
       * when this process did not load it (a test class), from what it
       * extends and implements, which hold what an override inherits.
       */
      var self = this;
      var own  = m.refines || ( m['package'] ? m['package'] + '.' : '' ) + m.name;
      var ids  = this.index && this.index.getClass(own) ? [ own ] :
        [ m['extends'] || 'foam.lang.FObject' ].concat(m['implements'] || []);
      var classes = ids.map(function(id) {
        return typeof id === 'string' && self.index ? self.index.getClass(id) : null;
      }).filter(Boolean);
      return function(name) {
        for ( var i = 0 ; i < classes.length ; i++ ) {
          try {
            var ax = classes[i].getAxiomByName(name);
            if ( ax ) return ax;
          } catch (e) {
            require('../logError').logLspError('typing check: axiom ' + name + ' of ' + classes[i].id, e);
          }
        }
        return null;
      };
    },

    function argsTyped_(args, count) {
      /** Whether args (an array of Arg specs, or 'Type a, Type b') types at least count arguments. */
      // 'Map<String, Object> m, Int i': split on the commas outside <...>.
      if ( typeof args === 'string' ) args = args.split(/,(?![^<>]*>)/);
      if ( ! Array.isArray(args) || args.length < count ) return false;
      return args.every(function(a) {
        if ( typeof a === 'string' ) return /^\s*\S.*\s[A-Za-z_$][\w$]*\s*$/.test(a);    // 'Type name', the type may hold spaces
        return !! ( a && a.type );
      });
    },

    function classFixes_(p, open) {
      /**
       * The classes a property's value allows, each as an insert after its
       * '{' at offset `open`: one when the value says (a string, a boolean, a decimal, an
       * array), NUMBER_CLASSES for a whole number, none when the value does
       * not say (no value, null, an object, a factory).
       */
      if ( ! ( 'value' in p ) ) return [];
      var v = p.value;
      var cls = typeof v === 'string'  ? [ 'String' ] :
                typeof v === 'boolean' ? [ 'Boolean' ] :
                typeof v === 'number'  ? ( Number.isInteger(v) ? this.NUMBER_CLASSES : [ 'Float' ] ) :
                Array.isArray(v)       ? [ 'Array' ] : [];
      return cls.map(function(c) {
        return { title: "Add class: '" + c + "'" + ( cls.length > 1 ? '' : ' (from its value)' ), offset: open + 1, insert: " class: '" + c + "'," };
      });
    },

    function importSpan_(nodes, name) {
      /** Offsets of the import's name in its string or object among the imports: nodes, or null. */
      var decl = require('../../lib/read/declarations');
      for ( var i = 0 ; i < nodes.length ; i++ ) {
        var node = nodes[i];
        if ( node.type === 'ObjectExpression' ) {
          var p = decl.keys(node).get('key') || decl.keys(node).get('name');
          node = p && p.value;
        }
        var written = node && decl.str(node);
        if ( written === name || written && written.indexOf(name) === 0 && /^[\s?]/.test(written.slice(name.length)) ) {
          return [ node.start + 1, node.start + 1 + name.length ];
        }
      }
      return null;
    }
  ]
});
