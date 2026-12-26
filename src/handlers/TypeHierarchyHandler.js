/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'TypeHierarchyHandler',

  documentation: 'Type hierarchy for FOAM classes — handles textDocument/prepareTypeHierarchy + typeHierarchy/{supertypes,subtypes}. Maps to FoamIndex.getInheritanceChain and getDirectSubtypes.',

  requires: [
    'foam.parse.lsp.CursorAnalyzer'
  ],

  constants: {
    SYMBOL_KIND_CLASS:     5,
    SYMBOL_KIND_INTERFACE: 11
  },

  properties: [
    { name: 'index' },
    { name: 'cache' },
    {
      name: 'analyzer',
      factory: function() { return this.CursorAnalyzer.create(); }
    }
  ],

  methods: [
    function prepare(text, position, opt_uri) {
      /**
       * Resolve the cursor word to a class id and return a single
       * TypeHierarchyItem, or null when the cursor isn't on a known class.
       */
      var word = this.analyzer.getDottedWordAtPosition(text, position);
      if ( ! word ) return null;

      var classId = this.resolveClassId_(text, position, word, opt_uri);
      if ( ! classId ) return null;

      return [ this.itemFor_(classId) ].filter(Boolean);
    },

    function supertypes(item) {
      if ( ! item || ! item.data || ! item.data.classId ) return [];
      var self = this, id = item.data.classId;
      var out  = [], seen = {}, queue = [ id ];
      seen[id] = true;
      function add(classId) {
        if ( seen[classId] ) return false;
        seen[classId] = true;
        var it = self.itemFor_(classId);
        if ( it ) out.push(it);
        return true;
      }
      // A class only a .java file declares has no chain: walk its java parents until a model.
      while ( queue.length ) {
        var next  = queue.shift();
        var chain = this.index.getInheritanceChain(next);
        // First entry of getInheritanceChain is the class itself; add() skips it.
        if ( chain.length ) chain.forEach(add);
        else queue = queue.concat(this.index.getJavaOnlySuperclasses(next).filter(add));
      }
      return out;
    },

    function subtypes(item) {
      if ( ! item || ! item.data || ! item.data.classId ) return [];
      // Interfaces also surface their implementors as "subtypes" for the UI tree.
      var self = this;
      return this.index.getDirectSubtypes(item.data.classId)
        .filter(function(s) { return s.file; })
        .map(function(s) { return self.itemAt_(s.id, s.file, s.line, s.kind); });
    },

    function itemFor_(classId) {
      var filePath = this.index.getDeclaringFile(classId);
      if ( ! filePath ) {
        var java = this.index.findJavaOnlyTypes(classId)[0];
        return java ? this.itemAt_(classId, java.file, java.line, java.kind) : null;
      }
      return this.itemAt_(classId, filePath, this.index.getClassLine(classId),
        this.index.isInterface(classId) ? this.SYMBOL_KIND_INTERFACE : this.SYMBOL_KIND_CLASS);
    },

    function itemAt_(classId, filePath, line, kind) {
      var range = { start: { line: line, character: 0 }, end: { line: line, character: 0 } };
      return {
        name:           classId.split('.').pop(),
        kind:           kind,
        uri:            'file://' + filePath,
        range:          range,
        selectionRange: range,
        detail:         classId,
        data:           { classId: classId }
      };
    },

    function resolveClassId_(text, position, word, opt_uri) {
      // Already a full classId
      if ( this.index.classExists(word) ) return word;
      // Short-name resolution via the cached model
      if ( this.cache ) {
        var resolved = this.cache.resolveShortName(opt_uri, text, word.split('.').pop(), position.line);
        if ( resolved ) return resolved;
        // Current file's own class
        var selfId = this.cache.getClassIdAt(opt_uri || '', text, position.line);
        if ( selfId && ( selfId === word || selfId.split('.').pop() === word ) ) return selfId;
      }
      return null;
    }
  ]
});
