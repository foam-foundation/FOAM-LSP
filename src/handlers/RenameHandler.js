/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'RenameHandler',

  documentation: 'Rename a class identifier across all files that reference it (extends/requires/of/implements). Produces a WorkspaceEdit that the editor applies atomically.',

  requires: [
    'foam.parse.lsp.FoamIndex',
    'foam.parse.lsp.FileModelCache',
    'foam.parse.lsp.CursorAnalyzer'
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
    }
  ],

  methods: [
    function prepare(text, position) {
      /**
       * textDocument/prepareRename — return the range that can be renamed,
       * or null if the cursor isn't on a renameable symbol.
       */
      var word = this.analyzer.getDottedWordAtPosition(text, position);
      if ( ! word || ! this.index.classExists(word) ) return null;

      // Find the word's range on the current line.
      var lines = text.split('\n');
      var line = lines[position.line] || '';
      var start = position.character;
      var end   = position.character;
      var wc = /[a-zA-Z0-9_.$]/;
      while ( start > 0 && wc.test(line[start - 1]) ) start--;
      while ( end < line.length && wc.test(line[end]) ) end++;
      return {
        range: {
          start: { line: position.line, character: start },
          end:   { line: position.line, character: end }
        },
        placeholder: word
      };
    },

    function handle(text, position, newName, opt_uri) {
      /**
       * textDocument/rename — a WorkspaceEdit over every model file: the class
       * id, the class's own `package:` and `name:`, `this.Short` where a model
       * requires it (or inherits that) under its short name, and the short name
       * in the Java code of the models that import it. A new name with no '.'
       * keeps the package. Null when the declaration cannot be edited: the other
       * files would then name a class that does not exist.
       */
      var oldId = this.analyzer.getDottedWordAtPosition(text, position);
      if ( ! oldId || ! this.index.classExists(oldId) ) return null;
      if ( ! newName ) return null;
      var dot      = oldId.lastIndexOf('.');
      var oldShort = oldId.substring(dot + 1);
      if ( newName.indexOf('.') === -1 ) newName = oldId.substring(0, dot + 1) + newName;
      if ( newName === oldId ) return null;
      var newShort = newName.substring(newName.lastIndexOf('.') + 1);

      var changes = {};
      var defPath = this.index.getFilePath(oldId);
      if ( ! defPath || ! this.declarationEdits_(defPath, oldId, newName, changes) ) return null;

      var oldPackage = oldId.substring(0, dot);
      var inJs       = new RegExp('\\b(?:this|self)\\.' + oldShort + '(?![\\w$])');
      var inJava     = new RegExp('(?:^|[^\\w.$\'"])' + oldShort + '(?![\\w$])');
      var files = new Set(this.index.getIndexedFiles()).add(defPath);
      for ( var path of files ) {
        var content;
        try { content = require('fs').readFileSync(path, 'utf8'); } catch ( e ) { continue; }
        if ( content.indexOf(oldId) !== -1 ) this.idEdits_(path, content, oldId, newName, changes);
        // The parse is the slow part, so a file with no such use is not parsed.
        if ( oldShort !== newShort && ( inJs.test(content) || ( inJava.test(content) &&
             ( content.indexOf(oldId) !== -1 || content.indexOf("'" + oldPackage + "'") !== -1 ) ) ) ) {
          this.shortNameEdits_(path, content, oldId, newShort, changes);
        }
      }
      return { changes: changes };
    },

    function addEdit_(filePath, content, start, end, text, changes) {
      var uri = 'file://' + filePath;
      ( changes[uri] || ( changes[uri] = [] ) ).push({
        range: {
          start: this.analyzer.offsetToPosition(content, start),
          end:   this.analyzer.offsetToPosition(content, end)
        },
        newText: text
      });
    },

    function declarationEdits_(filePath, oldId, newName, changes) {
      /** Edits for the `package:` and `name:` of the model declaring `oldId`;
       *  false when that model or its name is not found. */
      var content = require('fs').readFileSync(filePath, 'utf8');
      var model = this.cache.parseFileModels(content).find(m =>
        ! m.refines && this.cache.getClassId(m) === oldId);
      var entry = model && this.index.getGrammar().modelEntryFor(content, model);
      if ( ! entry || entry.nameStart === null || entry.nameStart === undefined ) return false;
      var dot        = newName.lastIndexOf('.');
      var oldPackage = model.package || '';
      if ( oldPackage && oldPackage !== newName.substring(0, dot) ) {
        // Within this model's own span: a file holds several packages' worth.
        var re = /\bpackage\s*:\s*(['"])([\w.]+)\1/g;
        re.lastIndex = entry.startPos;
        var m = re.exec(content);
        if ( ! m || m.index >= entry.endPos || m[2] !== oldPackage ) return false;
        var start = m.index + m[0].length - 1 - m[2].length;
        this.addEdit_(filePath, content, start, start + m[2].length, newName.substring(0, dot), changes);
      }
      if ( newName.substring(dot + 1) !== model.name ) {
        this.addEdit_(filePath, content, entry.nameStart, entry.nameEnd, newName.substring(dot + 1), changes);
      }
      return true;
    },

    function idEdits_(filePath, content, oldId, newName, changes) {
      /** Every `oldId` in the file, `foam.x.Old.create(` included. */
      var re = new RegExp('(^|[^\\w.$])' + oldId.replace(/[.$]/g, '\\$&') + '(?![\\w$])', 'g');
      var m;
      while ( ( m = re.exec(content) ) !== null ) {
        var start = m.index + m[1].length;
        this.addEdit_(filePath, content, start, start + oldId.length, newName, changes);
      }
    },

    function shortNameEdits_(filePath, content, oldId, newShort, changes) {
      /** The short name, model by model: in JS after `this.` or `self.`, in Java on its own. */
      var dot      = oldId.lastIndexOf('.');
      var oldShort = oldId.substring(dot + 1);
      var models   = this.cache.parseFileModels(content);
      var strings  = null;
      var edits    = ( from, code, re ) => {
        for ( var m ; ( m = re.exec(code) ) !== null ; ) {
          var end = from + m.index + m[0].length;
          this.addEdit_(filePath, content, end - oldShort.length, end, newShort, changes);
        }
      };
      for ( var i = 0 ; i < models.length ; i++ ) {
        var model = models[i];
        var next  = models[i + 1];
        var from  = this.analyzer.positionToOffset(content, { line: model.sourceLine_ || 0, character: 0 });
        var to    = next && next.sourceLine_ ?
          this.analyzer.positionToOffset(content, { line: next.sourceLine_, character: 0 }) : content.length;
        if ( this.requiresAs_(model, oldId, oldShort) ) {
          edits(from, content.substring(from, to), new RegExp('\\b(?:this|self)\\.' + oldShort + '(?![\\w$])', 'g'));
        }
        // An import wins over a class of the model's own package.
        var imported = this.index.javaImportPaths({ model_: model }).find(p => p.endsWith('.' + oldShort));
        if ( imported ? imported !== oldId : model.package !== oldId.substring(0, dot) ) continue;
        strings = strings || require('../../lib/jsScan').scan(content).strings;
        strings.forEach(s => {
          if ( s[0] < from || s[0] >= to ) return;
          if ( ! /\bjava\w*\s*:\s*$/.test(content.substring(Math.max(from, s[0] - 60), s[0])) ) return;
          edits(s[0] + 1, this.analyzer.blankCode(content.substring(s[0] + 1, s[1] - 1)),
            new RegExp('(?:^|[^\\w.$])' + oldShort + '(?![\\w$])', 'g'));
        });
      }
    },

    function requiresAs_(model, id, name) {
      /** Whether `this.<name>` is `id` in `model` with no alias written for it. */
      var own = this.cache.buildRequiresMap(model)[name];
      if ( own ) {
        return own === id && ! model.requires.some(r =>
          typeof r === 'string' && new RegExp('\\sas\\s+' + name + '\\s*$').test(r));
      }
      var cls   = this.index.getClass(this.cache.getClassId(model)) || this.index.getClass(model.extends);
      var axiom = cls && cls.getAxiomByName(name);
      return !! axiom && foam.lang.Requires.isInstance(axiom) && axiom.path === id;
    }
  ]
});
