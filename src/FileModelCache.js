/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

foam.CLASS({
  package: 'foam.parse.lsp',
  name: 'FileModelCache',

  documentation: `The model objects of a .js file and what they require, read from its
    syntax tree (lib/read/models.js): no code of the file runs, and a half-typed file
    still has its models.`,

  requires: [ 'foam.parse.lsp.CursorAnalyzer' ],

  properties: [
    {
      name: 'analyzer_',
      factory: function() { return this.CursorAnalyzer.create(); }
    }
  ],

  methods: [
    function getModels(uri, text) {
      /** The models of a file, in the order of the text; shared, not to be changed. */
      return this.parseFileModels(text);
    },

    function parseFileModels(text) {
      return require('../lib/read/models').read(text).models;
    },

    function getModelAt(uri, text, line) {
      /** The last model that starts at or before the 0-based `line`, else the first. */
      var models = this.getModels(uri, text);
      var best = models[0] || null;
      for ( var i = 1 ; i < models.length ; i++ ) {
        if ( models[i].sourceLine_ <= line ) best = models[i];
      }
      return best;
    },

    function modelsWithin(model) {
      /** The model and the inner classes written in it, each before its own inner classes. */
      var out = [ model ];
      for ( var i = 0 ; i < out.length ; i++ ) {
        var inner = Array.isArray(out[i].classes) ? out[i].classes : [];
        for ( var j = 0 ; j < inner.length ; j++ ) if ( inner[j] && inner[j].node_ ) out.push(inner[j]);
      }
      return out;
    },

    function innermostModel(models, start, end) {
      /** Of these models and their inner classes, the deepest whose object holds start..end. */
      var hit = null, self = this;
      models.forEach(function(m) {
        self.modelsWithin(m).forEach(function(c) { if ( c.node_ && c.node_.start <= start && end <= c.node_.end ) hit = c; });
      });
      return hit;
    },

    function parseRequiresEntry(entry) {
      /**
       * Parse a requires entry into { classId, alias }.
       * Handles both plain strings and 'as' alias syntax:
       *   'foam.u2.DetailView'           → { classId: 'foam.u2.DetailView', alias: 'DetailView' }
       *   'foam.lib.csv.CSVParser as FP' → { classId: 'foam.lib.csv.CSVParser', alias: 'FP' }
       *   { path: 'foam.u2.Element' }    → { classId: 'foam.u2.Element', alias: 'Element' }
       */
      var raw = typeof entry === 'string' ? entry : (entry && entry.path ? entry.path : null);
      if ( ! raw ) return null;
      var parts = raw.split(/\s+as\s+/);
      var classId = parts[0].trim();
      var alias = parts.length > 1 ? parts[1].trim() : typeof entry.name === 'string' && entry.name || classId.split('.').pop();
      return { classId: classId, alias: alias };
    },

    function buildRequiresMap(model) {
      /** Build { alias: fullClassId } from model.requires, handling 'as' aliases. */
      // No prototype: a name from source may be `toString`.
      var map = Object.create(null);
      var requires = model ? model.requires || [] : [];
      for ( var i = 0 ; i < requires.length ; i++ ) {
        var parsed = this.parseRequiresEntry(requires[i]);
        if ( parsed ) map[parsed.alias] = parsed.classId;
      }
      return map;
    },

    function getClassId(model) {
      /**
       * Return the full class ID for a model object.
       * For refinements, uses m.refines (the target being refined).
       * For foam.LIB, the ID is m.name directly (e.g., 'foam.Color').
       * Otherwise joins package + name (or just name if no package).
       * Handlers used to inline this expression 10+ times — use this helper.
       */
      if ( ! model ) return null;
      if ( [ 'name', 'refines' ].some(function(k) { return model[k] && typeof model[k] !== 'string'; }) ) return null;
      if ( model.type_ === 'LIB' ) return model.name;
      if ( model.refines ) return model.refines;
      // A name, package or refines a loop or a variable gives is only known by running the file.
      if ( ! model.name || 'package' in model && model.package === undefined || 'refines' in model ) return null;
      return model.package ? model.package + '.' + model.name : model.name;
    },

    function getClassIdAt(uri, text, line) {
      /** Convenience: getModelAt(..) then getClassId(..) — returns null if no model. */
      return this.getClassId(this.getModelAt(uri || '', text, line));
    },

    function resolveRequiresMap(uri, text, opt_position) {
      /** { alias: classId } of the class at the position: an inner class has a requires: of its own. */
      var position = opt_position || { line: 0, character: 0 };
      var models = this.getModels(uri || '', text), offset = this.analyzer_.positionToOffset(text, position);
      var hit = this.innermostModel(models, offset, offset);
      return this.buildRequiresMap(hit && models.indexOf(hit) === -1 ? hit : this.getModelAt(uri || '', text, position.line));
    },

    function resolveShortName(uri, text, name, opt_position) {
      /** The full id of a short class name such as `DetailView`, or null. */
      return this.resolveRequiresMap(uri, text, opt_position)[name] || null;
    },

    function resolveImports(uri, text, opt_line) {
      /** Imports as a flat name array. */
      var model = this.getModelAt(uri || '', text, opt_line || 0);
      return ( model && model.imports || [] ).map(function(imp) {
        return ( typeof imp === 'string' ? ( require('../lib/importEntry')(imp) || {} ).name || '' : imp.name || '' ).replace(/\?$/, '');
      }).filter(Boolean);
    }
  ]
});
