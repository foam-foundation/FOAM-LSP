/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Which class or member hover, type definition, parameter help and member completion are
// about: the rows of the two binders, and what to answer where they are unsure.
// bench/hover.js and bench/completion.js judge it.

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

    function membersAt(text, position, opt_uri) {
      /**
       * Whose members can be written at the position: { id, cls, key, own, model, guess }
       * in JavaScript, { java, dot, type, model } in Java, else null.
       */
      var uri    = opt_uri || '';
      var path   = require('./uri').uriToPath(uri);
      var offset = this.analyzer.positionToOffset(text, position);
      var start  = offset, end = offset;
      while ( /[\w$]/.test(text.charAt(start - 1)) ) start--;
      while ( /[\w$]/.test(text.charAt(end)) ) end++;
      // A name stands in for the one being typed, so that the text before it reads as a whole.
      var probe = text.slice(0, start) + '__c' + text.slice(end);
      try {
        var java = this.javaBinder.receiverAt(this.closed_(probe, start), start + 1, path);
        if ( java ) return { java: true, dot: java.dot, type: java.type };
        if ( /\.java$/.test(uri) ) return null;
        var found = this.binder.receiverAt(probe, start + 1, path);
        return found && this.receiver_(found, text, start, position, uri);
      } catch ( e ) {
        require('./logError').logLspError('cannot bind ' + uri, e);
        return null;
      }
    },

    function closed_(text, at) {
      /**
       * A javaCode template cut short is closed, or the parser ends the objects around it
       * where its lines are indented less than they are.
       */
      var open = text.indexOf('`', at) === -1 && /\bjava[A-Z]\w*\s*:\s*`(?:\\[\s\S]|[^`\\])*$/.test(text.slice(0, at));
      return open ? text + '`' : text;
    },

    function receiver_(found, text, start, position, uri) {
      var t = found.type;
      if ( t ) return { id: t.inst || t.cls, cls: ! t.inst, key: found.key, own: found.own, model: found.model };
      var required = found.short && this.cache.resolveRequiresMap(uri, text, position)[found.short];
      if ( required ) return { id: required, cls: true, key: found.key, model: found.model, guess: 'this is what requires: names' };
      if ( found.key ) return null;
      // As definition: only here is the current class right more often than wrong.
      if ( found.own ) return found.model ? { id: found.model, own: true, model: found.model, guess: '`this` is not fixed here' } : null;
      return this.element_(text, start) ? { id: 'foam.u2.Element', model: found.model, guess: 'the chain is taken to build an Element' } : null;
    },

    function element_(text, start) {
      /** A view builder chain (`this.start().addClass(`) stays an Element. */
      var chain = this.analyzer.receiverBefore(this.analyzer.blankCode(text.substring(0, start)), start);
      return /(^|\.)(start|startContext|end|tag|add|addClass|enableClass|style|attrs|E)\(/.test(chain || '');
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
      return { java: true, id: s.id, member: s.member, sure: !! row.sure, type: type, builder: builder };
    },

    function js_(row, text, position, uri) {
      var s = row.symbol;
      if ( row.sure ) return { id: s.id, member: s.member };
      // No file writes it, and the loaded class may still have it.
      if ( ( row.why === 'no such member' || row.why === 'class not loaded' ) && s.member && this.binder.hasMember(s.id, s.member) )
        return { id: s.id, member: s.member };
      var model = this.cache.getModelAt(uri, text, position.line);
      var required = model && ( row.why === 'this unknown' || row.why === 'class name' ) && this.cache.resolveRequiresMap(uri, text, position)[s.member];
      if ( required ) return { id: required, guess: 'the receiver is not known; this is what requires: names' };
      // As definition: only here is the current class right more often than wrong.
      if ( row.why === 'this unknown' ) return this.current_(text, position, uri, '`this` is not fixed here');
      return row.why === 'receiver unknown' && this.element_(text, row.start) ?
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
      var rel = require('../lib/read/outline').relationshipPropertyAt(text, this.analyzer.positionToOffset(text, position));
      var spec = rel && this.index.getRelationshipProperty(model, rel.side);
      var id = spec && spec.hostClassId || this.cache.getClassId(model);
      return id ? { id: id, member: member, guess: opt_guess } : null;
    }
  ]
});
