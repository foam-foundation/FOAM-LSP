/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

foam.CLASS({
  package: 'foam.parse.lsp',
  name: 'NameResolver',

  documentation: `Which class, or which member of which class, hover, type definition and
    signature help are about: what the Binder and the JavaBinder say, as definition
    reads them, and what to do where they are not sure.`,

  requires: [
    'foam.parse.lsp.Binder',
    'foam.parse.lsp.JavaBinder',
    'foam.parse.lsp.CursorAnalyzer'
  ],

  properties: [
    { name: 'index' },
    { name: 'cache' },
    {
      name: 'binder',
      factory: function() { return this.Binder.create({ index: this.index }); }
    },
    {
      name: 'javaBinder',
      factory: function() { return this.JavaBinder.create({ index: this.index, world: this.binder.world }); }
    },
    {
      name: 'analyzer',
      factory: function() { return this.CursorAnalyzer.create(); }
    }
  ],

  methods: [
    function at(text, position, opt_uri) {
      /**
       * null where nothing is known; { rules: true } where the name is no member, so
       * the caller's rules for class names may read it; else { id } a class,
       * { id, member } its member, or { id, local: true } the class of a variable.
       * `java` is set in Java, and `guess` says why an answer may be wrong.
       */
      var uri    = opt_uri || '';
      var path   = require('./uri').uriToPath(uri);
      var offset = this.analyzer.positionToOffset(text, position);
      var row;
      try {
        row = this.javaBinder.at(text, offset, path);
        if ( row ) return this.java_(row);
        if ( /\.java$/.test(uri) ) return null;
        row = this.binder.at(text, offset, path);
        return row ? this.js_(row, text, position, uri) : this.unbound_(this.binder.nameAt(text, offset, path), text, position, uri);
      } catch ( e ) {
        // A file nested too deep for the parser.
        require('./logError').logLspError('cannot bind ' + uri, e);
        return null;
      }
    },

    function java_(row) {
      var s = row.symbol;
      var type = function() {
        var t = row.type && row.type();
        return t && ! t.arr && t.id || null;
      };
      if ( ! s ) return { java: true, unknown: true };
      if ( s.local ) return { java: true, local: true, id: type() };
      // The class is known, and the loaded class may have what no file writes.
      var loaded = row.why === 'no written place' || row.why === 'no such member' && s.id;
      // A class the registry has but no file the binder reads.
      if ( row.why === 'class not found' && ! s.member && this.index.classExists(s.id) ) return { java: true, id: s.id };
      if ( ! row.sure && ! loaded ) return { java: true, unknown: true };
      var builder = function() { var t = row.type && row.type(); return !! ( t && t.builder ); };
      return { java: true, id: s.id, member: s.member, type: type, builder: builder };
    },

    function js_(row, text, position, uri) {
      var s = row.symbol;
      if ( row.sure ) return { id: s.id, member: s.member };
      // No file writes it, and the loaded class may still have it.
      if ( ( row.why === 'no such member' || row.why === 'class not loaded' ) && s.member && this.binder.hasMember(s.id, s.member) )
        return { id: s.id, member: s.member };
      var model = this.cache.getModelAt(uri, text, position.line);
      var required = model && ( row.why === 'this unknown' || row.why === 'class name' ) && this.cache.buildRequiresMap(model)[s.member];
      if ( required ) return { id: required, guess: 'the receiver is not known; this is what requires: names' };
      // As definition: only here is the current class right more often than wrong.
      if ( row.why === 'this unknown' ) return this.current_(text, position, uri, '`this` is not fixed here');
      // A view builder chain (`this.start().addClass(`) stays an Element.
      var chain = row.why === 'receiver unknown' &&
        this.analyzer.receiverBefore(this.analyzer.blankCode(text.substring(0, row.start)), row.start);
      return /(^|\.)(start|startContext|end|tag|add|addClass|enableClass|style|attrs|E)\(/.test(chain || '') ?
        { id: 'foam.u2.Element', member: s.member, guess: 'the chain is taken to build an Element' } : null;
    },

    function unbound_(name, text, position, uri) {
      if ( name.kind === 'local' ) return { local: true, id: name.id };
      if ( name.kind === 'key' ) return null;
      if ( name.kind === 'other' ) return { rules: true };
      var answer = this.current_(text, position, uri) || {};
      if ( name.kind === 'filled' && ! ( answer.id && this.binder.hasMember(answer.id, answer.member.split('$')[0]) ) ) return { local: true, id: null };
      answer.rules = true;
      return answer;
    },

    function current_(text, position, uri, opt_guess) {
      /**
       * The word at the position as a member of the class of the model it stands in.
       * Inside a foam.RELATIONSHIP's `targetProperty: { ... }` that is the target
       * model, the class the property is installed on.
       */
      var model = this.cache.getModelAt(uri, text, position.line);
      var member = this.analyzer.getSegmentAtPosition(text, position);
      if ( ! model || ! member ) return null;
      var grammar = this.index.getGrammar && this.index.getGrammar();
      var rel = grammar && grammar.relationshipPropertyAt(text, this.analyzer.positionToOffset(text, position));
      var spec = rel && this.index.getRelationshipProperty(model, rel.side);
      var id = spec && spec.hostClassId || this.cache.getClassId(model);
      return id ? { id: id, member: member, guess: opt_guess } : null;
    }
  ]
});
