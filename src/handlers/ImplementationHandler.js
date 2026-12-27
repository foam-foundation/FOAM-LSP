/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Direct only: not the subclasses of an implementor. Includes hand-written .java classes.
// locationsForClassId answers foam/byName too.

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
      // The registry knows nothing of an interface that only a .java file declares.
      var isInterface = this.index.isInterface(classId) ||
        this.index.findJavaOnlyTypes(classId).some(function(t) { return t.kind === 11; });
      // One answer for each place, none for the class's own: a ProxyX or ClientX is written by its interface.
      var seen = {};
      seen[this.index.getDeclaringFile(classId) + ':' + this.index.getClassLine(classId)] = true;
      return this.index.getDirectSubtypes(classId).filter(function(s) {
        var at = s.file + ':' + s.line;
        // An interface that extends this one is a subtype, not an implementor.
        if ( ! s.file || seen[at] || isInterface && s.via !== 'implements' ) return false;
        return seen[at] = true;
      }).map(function(s) {
        var at = { line: s.line, character: 0 };
        return { uri: 'file://' + s.file, range: { start: at, end: at } };
      });
    },

    function resolveClassId_(text, position, word, opt_uri) {
      // A bare word is a short name: some demo file declares a class of it with no package.
      if ( word.indexOf('.') !== -1 && ( this.index.classExists(word) || this.index.declaredClass(word) ) ) return word;
      if ( this.cache ) {
        var resolved = this.cache.resolveShortName(opt_uri, text, word.split('.').pop(), position.line);
        if ( resolved ) return resolved;
        var selfId = this.cache.getClassIdAt(opt_uri || '', text, position.line);
        if ( selfId && selfId.split('.').pop() === word ) return selfId;
      }
      return this.index.classExists(word) ? word : null;
    }
  ]
});
