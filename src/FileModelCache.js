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
      var alias = parts.length > 1 ? parts[1].trim() : classId.split('.').pop();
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

    function resolveRequiresMap(uri, text, opt_line) {
      /** { alias: classId } of the model at `opt_line`. */
      return this.buildRequiresMap(this.getModelAt(uri || '', text, opt_line || 0));
    },

    function resolveShortName(uri, text, name, opt_line) {
      /** The full id of a short class name such as `DetailView`, or null. */
      return this.resolveRequiresMap(uri, text, opt_line)[name] || null;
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
