/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// A row that is not sure is left out unless nothing is sure; the MCP tool and foam/byName
// list those apart with the reason.

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'ReferencesHandler',

  documentation: `Find all references to a class or a member: what the name at the cursor means
    (NameResolver), then where else it is used (References). A class is also looked up in
    the journals.`,

  requires: [
    'foam.parse.lsp.FoamIndex',
    'foam.parse.lsp.FileModelCache',
    'foam.parse.lsp.CursorAnalyzer',
    'foam.parse.lsp.NameResolver',
    'foam.parse.lsp.References'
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
      name: 'resolver',
      factory: function() { return this.NameResolver.create({ index: this.index, cache: this.cache }); }
    },
    {
      name: 'references',
      factory: function() { return this.References.create({ index: this.index, binder: this.resolver.binder, javaBinder: this.resolver.javaBinder }); }
    }
  ],

  methods: [
    async function handle(text, position, opt_uri, opt_context) {
      /** Resolves to the Locations of the name at the cursor, as answer_ gives them. */
      // Naming the symbol may need what every file declares.
      await this.index.readDeclarationsInTurns();
      var self = this;
      var symbol = this.references.withOpen_(this.references.openTexts(), function() { return self.symbolAt_(text, position, opt_uri); });
      if ( ! symbol ) return this.answer_({ rows: [], unsure: [] }, opt_context);
      return this.referencesFor(symbol, opt_context);
    },

    async function referencesFor(symbol, opt_context) {
      var found = await this.references.find(symbol);
      if ( ! symbol.member ) found.rows = found.rows.concat(this.journalRows_(symbol.id, this.references.openTexts()));
      return this.answer_(found, opt_context);
    },

    function isMember(classId, name) {
      var refs = this.references;
      return refs.withOpen_(refs.openTexts(), function() { return !! refs.key_(classId, name); });
    },

    function answer_(found, opt_context) {
      /**
       * The Locations of the sure rows, or of the unsure ones where nothing is sure. A context
       * with `unsure` gives { locations, unsure: [ Location with `why` ] } instead.
       */
      var context = opt_context || {};
      var location = function(r) {
        var line = r.line;
        var out = { uri: 'file://' + r.path, range: {
          start: { line: line, character: r.character },
          end:   { line: line, character: r.character + r.length } } };
        if ( r.why ) out.why = r.why;
        return out;
      };
      var rows = context.includeDeclaration === false ? found.rows.filter(function(r) { return ! r.declaration; }) : found.rows;
      if ( context.unsure ) return { locations: rows.map(location), unsure: found.unsure.map(location) };
      // A declaration is no use: with no sure use, the unsure ones are all there is to show.
      return ( found.rows.some(function(r) { return ! r.declaration && ! r.override; }) ? rows : rows.concat(found.unsure) ).map(location);
    },

    function journalRows_(classId, open) {
      var names = this.index.registeredNamesOf(classId), out = [], index = this.index;
      var add = function(path, u) { out.push({ path: path, line: u.line, character: u.character, length: u.length }); };
      try {
        for ( var n = 0 ; n < names.length ; n++ ) index.getJrlUsages(names[n]).forEach(function(u) {
          var path = u.file;
          try { path = require('fs').realpathSync(path); }
          catch ( e ) { if ( e.code !== 'ENOENT' ) throw e; }
          // An open journal is read from the editor's text below.
          if ( ! open.has(path) ) add(path, u);
        });
        open.forEach(function(text, path) {
          if ( /\.jrl$/.test(path) ) index.jrlUsagesOf_(text).forEach(function(u) { if ( names.indexOf(u.classId) !== -1 ) add(path, u); });
        });
      } catch (e) {
        require('../logError').logLspError('getJrlUsages for ' + classId, e);
      }
      return out;
    },

    function symbolAt_(text, position, opt_uri) {
      /** The { id, member } the cursor is on, or null. */
      var at = this.resolver.at(text, position, opt_uri);
      if ( at && at.id && at.member && ( at.sure || this.isMember(at.id, at.member) ) ) return { id: at.id, member: at.member };
      if ( at && at.id && ! at.member && ! at.local && ! at.rules ) return { id: at.id };
      var word = this.analyzer.getDottedWordAtPosition(text, position);
      var classId = word && this.resolveClassAtCursor_(text, position, word, opt_uri);
      return classId ? { id: classId } : null;
    },

    function resolveClassAtCursor_(text, position, word, opt_uri) {
      /**
       * A class named where no rule of the binders reads: the model's own `name:`, a short
       * name of requires:, or a property type.
       */
      if ( word.indexOf('.') !== -1 && this.index.classExists(word) ) return word;
      var bare = word.replace(/^(?:this|self)\./, '');

      var model = this.cache.getModelAt(opt_uri || '', text, position.line);
      if ( model ) {
        var selfId = this.cache.getClassId(model);
        if ( selfId && ( model.name === word || selfId === word || model.name === bare ) ) return selfId;
        var map = this.cache.resolveRequiresMap(opt_uri, text, position);
        if ( map[word] && this.index.classExists(map[word]) ) return map[word];
        if ( map[bare] && this.index.classExists(map[bare]) ) return map[bare];
      }

      var propTypes = this.index.getPropertyTypes();
      for ( var i = 0 ; i < propTypes.length ; i++ ) {
        if ( propTypes[i].name === word ) return propTypes[i].id;
      }
      if ( this.index.classExists(word) ) return word;
      return null;
    }
  ]
});
