/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'ImplementationHandler',

  documentation: 'textDocument/implementation — given a FOAM interface id at the cursor, return locations of every class that implements it. For non-interface classes, falls back to direct subclasses (same shape as references for users that bound implementation to "show me concrete things").',

  requires: [
    'foam.parse.lsp.CursorAnalyzer'
  ],

  properties: [
    { name: 'index' },
    { name: 'cache' },
    {
      name: 'analyzer',
      factory: function() { return this.CursorAnalyzer.create(); }
    }
  ],

  methods: [
    function handle(text, position, opt_uri) {
      var word = this.analyzer.getDottedWordAtPosition(text, position);
      if ( ! word ) return [];

      var classId = this.resolveClassId_(text, position, word, opt_uri);
      return classId ? this.locationsForClassId(classId) : [];
    },

    function locationsForClassId(classId) {
      /**
       * The implementors of an interface, or the direct subclasses of a class:
       * models first, then the classes only a hand-written .java file declares.
       */
      var self        = this;
      var isInterface = this.index.isInterface(classId);
      var targets     = isInterface ? this.index.getImplementors(classId) : this.index.getSubclasses(classId);
      var listed      = {};
      var locations   = [];

      function add(id, file, line) {
        if ( listed[id] || ! file ) return;
        listed[id] = true;
        locations.push({
          uri: 'file://' + file,
          range: { start: { line: line, character: 0 }, end: { line: line, character: 0 } }
        });
      }

      targets.forEach(function(id) { add(id, self.index.getFilePath(id), self.index.getClassLine(id)); });
      this.index.getJavaOnlySupertypeRefs(classId).forEach(function(r) {
        // A java interface that extends this one is a subtype, not an implementor.
        if ( isInterface && r.kind !== 'javaImplements' ) return;
        var id = r.sourceClassId, model = self.index.getFilePath(id);
        add(id, model || r.file, model ? self.index.getClassLine(id) : r.sourceLine);
      });
      return locations;
    },

    function resolveClassId_(text, position, word, opt_uri) {
      if ( this.index.classExists(word) ) return word;
      if ( this.cache ) {
        var resolved = this.cache.resolveShortName(opt_uri, text, word.split('.').pop(), position.line);
        if ( resolved ) return resolved;
      }
      return null;
    }
  ]
});
