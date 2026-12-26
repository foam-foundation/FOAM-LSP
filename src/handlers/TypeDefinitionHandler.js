/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The class is the one NameResolver names; for a variable, its class.

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'TypeDefinitionHandler',

  documentation: 'textDocument/typeDefinition — distinct from definition. For a property usage `this.foo`, jump to the property\'s declared class (e.g. foam.lang.Long); for a class reference, jump to the class itself.',

  requires: [
    'foam.parse.lsp.CursorAnalyzer',
    'foam.parse.lsp.NameResolver'
  ],

  properties: [
    { name: 'index' },
    { name: 'cache' },
    {
      name: 'analyzer',
      factory: function() { return this.CursorAnalyzer.create(); }
    },
    {
      name: 'resolver',
      factory: function() { return this.NameResolver.create({ index: this.index, cache: this.cache }); }
    }
  ],

  methods: [
    function handle(text, position, opt_uri) {
      var name = this.resolver.at(text, position, opt_uri);
      if ( ! name ) return null;

      if ( name.rules ) {
        // A class id, or the short name of one: the same as Definition.
        var segment = this.analyzer.getSegmentAtPosition(text, position);
        if ( ! segment ) return null;
        var direct = this.index.classExists(segment) ? segment :
          this.cache && this.cache.resolveShortName(opt_uri, text, segment, position.line);
        var directLoc = direct && this.index.classExists(direct) && this.location_(direct);
        if ( directLoc ) return directLoc;
      }

      if ( ! name.id ) return null;
      if ( ! name.member ) return this.location_(name.id);

      // A property goes to its Property subclass (e.g. `foam.lang.Long`), a Java
      // field to the class it is declared as.
      var cls  = this.index.getClass(name.id);
      var prop = cls && cls.getAxiomByName(name.member);
      var type = prop && foam.lang.Property.isInstance(prop) ? prop.cls_.id : name.type && name.type();
      return type ? this.location_(type) : null;
    },

    function location_(classId) {
      /** Location of a class's declaration — file path from the file index,
       *  line from `getClassLine` (0 when unknown, same fallback the
       *  'implementation' case in server.js uses). */
      var filePath = this.index.getFilePath(classId);
      if ( ! filePath ) return null;
      var line = this.index.getClassLine(classId);
      return {
        uri: 'file://' + filePath,
        range: { start: { line: line, character: 0 }, end: { line: line, character: 0 } }
      };
    }
  ]
});
