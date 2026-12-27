/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// textDocument/documentSymbol from the syntax tree. range is the whole definition,
// selectionRange the name inside it (outline.members). A foam.SCRIPT lists the named
// functions of its code (outline.scripts).

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'SymbolHandler',

  requires: [
    'foam.parse.lsp.FileModelCache',
    'foam.parse.lsp.CursorAnalyzer'
  ],

  properties: [
    {
      name: 'fileClassifier',
      documentation: `The one answer to "is this a FOAM class file". server.js
        wires its own shared instance so guard and handler cannot disagree and
        the per-uri memo stays warm; the factory keeps handler-direct tests
        working unwired.`,
      factory: function() { return foam.parse.lsp.FileClassifier.create(); }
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
    }
  ],

  methods: [
    function handle(text, opt_uri) {
      /**
       * DocumentSymbol[] — each model with its properties and methods, and each
       * foam.SCRIPT with the functions its code writes, in the order of the text.
       * `range` is the whole definition and `selectionRange` the name inside it, as
       * the LSP spec requires.
       */
      if ( this.fileClassifier.classify(opt_uri || '', text) !== 'class' ) return [];

      var outline = require('../../lib/read/outline');
      var pos     = this.analyzer.offsetMapper(text);
      var range   = function(start, end) { return { start: pos(start), end: pos(end) }; };
      var cache   = this.cache;

      var symbols = cache.getModels(opt_uri || '', text).map(function(m) {
        var call = m.call_;
        var name = outline.stringSpan(m, 'name');
        var children = function(key, kind) {
          return outline.members(m, key).map(function(e) {
            return { name: e.name, kind: kind, range: range(e.node.start, e.node.end),
              selectionRange: range(e.nameStart, e.nameEnd) };
          });
        };
        return {
          name: cache.getClassId(m) || m.name || 'Unknown',
          kind: m.type_ === 'ENUM' ? 10 : m.type_ === 'INTERFACE' ? 11 : 5,
          range: range(call.start, call.end),
          // A refinement's name is optional; without one `foam.CLASS` names the model.
          selectionRange: name ? range(name.start, name.end) : range(call.start, call.callee.end),
          children: children('properties', 7).concat(children('methods', 6))
        };
      });
      outline.scripts(text).forEach(function(s) {
        symbols.push({ name: s.name, kind: 2, range: range(s.start, s.end), selectionRange: range(s.nameStart, s.nameEnd),
          children: s.functions.map(function(f) {
            return { name: f.name, kind: 12, range: range(f.start, f.end), selectionRange: range(f.nameStart, f.nameEnd) };
          }) });
      });
      return symbols.sort(function(a, b) {
        return a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character;
      });
    }
  ]
});
