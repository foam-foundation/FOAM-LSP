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
       * textDocument/rename — return a WorkspaceEdit that replaces every
       * occurrence of the class id across the files that reference it, the
       * class's own `package:` and `name:`, and `this.Short` in the files that
       * require it under its short name. A new name with no '.' keeps the
       * package.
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
      var seenUris = {};

      // Start with the file that defines the class.
      var defPath = this.index.getFilePath(oldId);
      if ( defPath ) {
        this.collectFileEdits_(defPath, oldId, newName, changes, seenUris);
        this.declarationEdits_(defPath, oldId, newName, changes);
      }

      // All referencing classes (same set as ReferencesHandler uses).
      var refIds = {};
      var add = function(arr) { for ( var i = 0 ; i < arr.length ; i++ ) refIds[arr[i]] = true; };
      add(this.index.getSubclasses(oldId));
      add(this.index.getImplementors(oldId));
      add(this.index.getRequirers(oldId));
      add(this.index.getOfUsers(oldId));
      var refinements = this.index.getRefinements(oldId);
      for ( var i = 0 ; i < refinements.length ; i++ ) {
        this.collectFileEdits_(refinements[i].path, oldId, newName, changes, seenUris);
      }

      for ( var refId in refIds ) {
        var p = this.index.getFilePath(refId);
        if ( p ) this.collectFileEdits_(p, oldId, newName, changes, seenUris);
      }

      if ( oldShort !== newShort ) {
        var files = [ oldId ].concat(this.index.getRequirers(oldId));
        var done  = {};
        for ( var i = 0 ; i < files.length ; i++ ) {
          var path = this.index.getFilePath(files[i]);
          if ( path && ! done[path] ) this.shortNameEdits_(path, oldId, oldShort, newShort, changes);
          done[path] = true;
        }
      }

      return { changes: changes };
    },

    function declarationEdits_(filePath, oldId, newName, changes) {
      /** Edits for the `package:` and `name:` of the model declaring `oldId`. */
      var content = require('fs').readFileSync(filePath, 'utf8');
      var model = this.cache.parseFileModels(content).find(m =>
        ! m.refines && this.cache.getClassId(m) === oldId);
      var grammar = this.index.getGrammar();
      var entry = model && grammar.modelEntryFor(content, model);
      if ( ! entry ) return;
      var dot  = newName.lastIndexOf('.');
      var edit = ( start, end, text ) => {
        var uri = 'file://' + filePath;
        ( changes[uri] || ( changes[uri] = [] ) ).push({
          range: {
            start: this.analyzer.offsetToPosition(content, start),
            end:   this.analyzer.offsetToPosition(content, end)
          },
          newText: text
        });
      };
      if ( entry.nameStart !== null && entry.nameStart !== undefined ) {
        edit(entry.nameStart, entry.nameEnd, newName.substring(dot + 1));
      }
      var oldPackage = model.package || '';
      if ( oldPackage && oldPackage !== newName.substring(0, dot) ) {
        // Within this model's own span: a file holds several packages' worth.
        var re = /\bpackage\s*:\s*(['"])([\w.]+)\1/g;
        re.lastIndex = entry.startPos;
        var m = re.exec(content);
        if ( m && m.index < entry.endPos && m[2] === oldPackage ) {
          var start = m.index + m[0].length - 1 - m[2].length;
          edit(start, start + m[2].length, newName.substring(0, dot));
        }
      }
    },

    function shortNameEdits_(filePath, oldId, oldShort, newShort, changes) {
      /** `this.Old` -> `this.New` in a file whose models require `oldId` with no alias. */
      var content = require('fs').readFileSync(filePath, 'utf8');
      var aliased = this.cache.parseFileModels(content).every(m =>
        this.cache.getClassId(m) !== oldId && this.cache.buildRequiresMap(m)[oldShort] !== oldId);
      if ( aliased ) return;
      var re = new RegExp('\\b(?:this|self)\\.' + oldShort + '(?![\\w$])', 'g');
      var uri = 'file://' + filePath;
      var m;
      while ( ( m = re.exec(content) ) !== null ) {
        var start = this.analyzer.offsetToPosition(content, m.index + m[0].length - oldShort.length);
        ( changes[uri] || ( changes[uri] = [] ) ).push({
          range: { start: start, end: { line: start.line, character: start.character + oldShort.length } },
          newText: newShort
        });
      }
    },

    function collectFileEdits_(filePath, oldId, newName, changes, seenUris) {
      /**
       * Read a file and emit TextEdit entries for every whole-word occurrence
       * of `oldId` (e.g. `foo.bar.OldClass`). We intentionally do NOT rewrite
       * the short name alone — too many false positives.
       */
      var uri = 'file://' + filePath;
      if ( seenUris[uri] ) return;
      seenUris[uri] = true;

      var fs_ = require('fs');
      var content;
      try { content = fs_.readFileSync(filePath, 'utf8'); } catch ( e ) { return; }

      var escaped = oldId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      var re = new RegExp('(^|[^a-zA-Z0-9_.$])(' + escaped + ')(?![a-zA-Z0-9_.$])', 'g');
      var edits = [];
      var m;
      while ( ( m = re.exec(content) ) !== null ) {
        var matchStart = m.index + m[1].length;
        var startPos = this.analyzer.offsetToPosition(content, matchStart);
        edits.push({
          range: {
            start: startPos,
            end: { line: startPos.line, character: startPos.character + oldId.length }
          },
          newText: newName
        });
      }
      if ( edits.length > 0 ) changes[uri] = edits;
    }
  ]
});
