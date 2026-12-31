/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// textDocument/prepareRename and rename: every .js file the poms name (open buffers in
// place of the disk), the class's package: and name:, this.Short where a model requires
// it unaliased or inherits that, and the short name in the Java code, args and type of
// models that import it.
//
// Null when the declaration cannot be edited, the class has no package, or the new name
// is no class id, is taken, or is another class in a file that uses the old one. A file that
// cannot be read refuses the rename, and the editor says which. Journals and hand-written
// .java files are left as they are.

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

    function handle(text, position, newName, opt_documents) {
      /**
       * textDocument/rename — a WorkspaceEdit over every file the poms name: the
       * class id, the class's own `package:` and `name:`, `this.Short` where a
       * model requires it (or inherits that) under its short name, and the short
       * name in the Java code of the models that import it. A new name with no
       * '.' keeps the package. `opt_documents` ({ uri: { text } }) are the open
       * buffers, read in place of their files. Null when the edits would not
       * leave working code: the declaration cannot be edited, or the new name is
       * no class id, is taken, or already means another class in a file. Throws a
       * refusal that names the file when one cannot be read: it would keep the old name.
       */
      var oldId = this.analyzer.getDottedWordAtPosition(text, position);
      if ( ! oldId || ! this.index.classExists(oldId) ) return null;
      if ( ! /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(newName || '') ) return null;
      var dot        = oldId.lastIndexOf('.');
      var oldShort   = oldId.substring(dot + 1);
      var oldPackage = oldId.substring(0, dot);
      if ( newName.indexOf('.') === -1 ) newName = oldPackage + '.' + newName;
      if ( newName === oldId ) return null;
      var newShort = newName.substring(newName.lastIndexOf('.') + 1);

      var open = {};
      for ( var uri in opt_documents || {} ) open[require('../uri').uriToPath(uri)] = opt_documents[uri].text;
      var read = function(path) {
        if ( open[path] !== undefined ) return open[path];
        try { return require('fs').readFileSync(path, 'utf8'); }
        catch ( e ) {
          // A file that is gone has no use to rename.
          if ( e.code === 'ENOENT' || e.code === 'ENOTDIR' ) return '';
          throw Object.assign(new Error('nothing renamed: ' + path + ' may use ' + oldId + ' and cannot be read (' + e.code + ')'), { refusal: true });
        }
      };

      var defPath = this.index.getFilePath(oldId);
      var newPath = this.index.getFilePath(newName);
      if ( ! defPath || ( newPath && this.declarations_(read(newPath), newName).length ) || this.isJunction_(newName) ) return null;

      var changes = {};
      var named   = new RegExp('\\bname[\'"]?\\s*:\\s*[\'"]' + oldShort + '[\'"]');
      var inJs    = new RegExp('\\b(?:this|self)\\.' + oldShort + '(?![\\w$])');
      var inJava  = new RegExp('(?:^|[^\\w.$]|\\\\[nrt])' + oldShort + '(?![\\w$])');
      var hasNew  = new RegExp('\\b' + newShort.replace(/\$/g, '\\$&') + '(?![\\w$])');
      for ( var path of new Set([ defPath ].concat(this.index.getIndexedFiles())) ) {
        var content = read(path);
        // Two files may declare one id, as foam3 does for foam.u2.Router.
        if ( path === defPath || named.test(content) ) {
          var edited = this.declarationEdits_(path, content, oldId, newName, changes);
          if ( edited === null || ( path === defPath && ! edited ) ) return null;
        }
        if ( content.indexOf(oldId) !== -1 ) this.idEdits_(path, content, oldId, newName, changes);
        // The parse is the slow part, so a file with no such use is not parsed.
        if ( oldShort !== newShort && ( inJs.test(content) || ( inJava.test(content) &&
             ( content.indexOf(oldPackage) !== -1 || /\brefines\b/.test(content) ) ) ||
             ( content.indexOf(oldId) !== -1 && hasNew.test(content) ) ) ) {
          if ( ! this.shortNameEdits_(path, content, oldId, newName, read, changes) ) return null;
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

    function declarations_(content, id) {
      /** The models of a file that declare `id`: no refinement, no foam.LIB. */
      return this.cache.parseFileModels(content).filter(m =>
        ! m.refines && m.type_ !== 'LIB' && this.cache.getClassId(m) === id);
    },

    function isJunction_(id) {
      /** Whether a many-to-many relationship makes the class `id`: no model declares it. */
      return ( foam.__RELATIONSHIPS__ || [] ).some(r =>
        r.cardinality === '*:*' && foam.dao.Relationship.create(r).junctionModel === id);
    },

    function declarationEdits_(filePath, content, oldId, newName, changes) {
      /** Edits for the `package:` and `name:` of each model declaring `oldId`.
       *  Returns how many there are, null when one's are not found. */
      var dot    = newName.lastIndexOf('.');
      var models = this.declarations_(content, oldId), outline = require('../../lib/read/outline');
      for ( var i = 0 ; i < models.length ; i++ ) {
        var name = outline.stringSpan(models[i], 'name'), pkg = outline.stringSpan(models[i], 'package');
        // An id with no package reads like any other word, so its uses cannot be told apart.
        if ( ! name || ! pkg ) return null;
        if ( models[i].package !== newName.substring(0, dot) ) {
          this.addEdit_(filePath, content, pkg.start, pkg.end, newName.substring(0, dot), changes);
        }
        if ( models[i].name !== newName.substring(dot + 1) ) {
          this.addEdit_(filePath, content, name.start, name.end, newName.substring(dot + 1), changes);
        }
      }
      return models.length;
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

    function shortNameEdits_(filePath, content, oldId, newName, read, changes) {
      /** The short name, model by model: in JS after `this.` or `self.`, in Java
       *  on its own. False when the new one is another class in one of them. */
      var dot      = oldId.lastIndexOf('.');
      var oldShort = oldId.substring(dot + 1);
      var oldPkg   = oldId.substring(0, dot);
      var newShort = newName.substring(newName.lastIndexOf('.') + 1);
      var models   = this.cache.parseFileModels(content);
      var nested   = require('../../lib/read/models').read(content).models
        .flatMap(m => this.cache.modelsWithin(m).slice(1));
      var strings  = null;
      // A property class is no Java type: Java's String is not foam.lang.String.
      var cls      = this.index.getClass(oldId);
      var isJava   = ! cls || ! foam.lang.Property.isSubClass(cls);
      var importOf = ( paths, name ) => paths.find(p => p.endsWith('.' + name));
      var edits    = ( from, code, re, text, opt_skip ) => {
        for ( var m ; ( m = re.exec(code) ) !== null ; ) {
          var end = from + m.index + m[0].length;
          if ( opt_skip && opt_skip.some(c => c.node_.start < end && end <= c.node_.end) ) continue;
          this.addEdit_(filePath, content, end - oldShort.length, end, text, changes);
        }
      };
      for ( var i = 0 ; i < models.length ; i++ ) {
        var model = models[i];
        var from  = model.call_.start;
        var to    = models[i + 1] ? models[i + 1].call_.start : content.length;
        var code  = content.substring(from, to);
        var inJs  = new RegExp('\\b(?:this|self)\\.' + oldShort + '(?![\\w$])', 'g');
        // `this` in an inner class that requires either name is its own.
        var inner = nested.filter(c => {
          if ( c.node_.start < from || c.node_.start >= to ) return false;
          var map = this.cache.buildRequiresMap(c);
          return map[oldShort] || map[newShort];
        });
        for ( var c of inner ) {
          var own = this.cache.buildRequiresMap(c);
          if ( ! own[oldShort] || ! this.requiresAs_(c, oldId, oldShort, read) ) continue;
          if ( own[newShort] ) return false;
          inJs.lastIndex = 0;
          edits(c.node_.start, content.substring(c.node_.start, c.node_.end), inJs, newShort,
            inner.filter(d => c.node_.start < d.node_.start && d.node_.end <= c.node_.end));
        }
        inJs.lastIndex = 0;
        var uses  = inJs.test(code);
        var map   = this.cache.buildRequiresMap(model);
        if ( ( uses || map[newShort] ) && this.requiresAs_(model, oldId, oldShort, read) ) {
          if ( map[newShort] ) return false;
          inJs.lastIndex = 0;
          edits(from, code, inJs, newShort, inner);
        }
        if ( ! isJava ) continue;
        // A refinement's Java is generated into the class it refines.
        var paths = this.index.javaImportPaths({ model_: model });
        var pkg   = model.package;
        if ( model.refines ) {
          var refined = this.index.getClass(model.refines);
          var into    = refined ? refined.id : model.refines;
          paths = paths.concat(this.index.javaImportPaths(refined));
          pkg   = into.substring(0, into.lastIndexOf('.'));
        }
        // Java's order: an import of the class, the model's own package, a wildcard.
        var imported = importOf(paths, oldShort);
        if ( imported ? imported !== oldId : pkg !== oldPkg &&
             ( paths.indexOf(oldPkg + '.*') === -1 || this.index.classExists(pkg + '.' + oldShort) ) ) continue;
        if ( imported && importOf(paths, newShort) ) return false;
        // Only an import that names the class follows it into another package.
        var written = imported || newName === oldPkg + '.' + newShort ? newShort : newName;
        strings = strings || require('../../lib/jsScan').scan(content).strings;
        for ( var s of strings ) {
          if ( s[0] < from || s[0] >= to || ! this.isJavaString_(content.substring(from, s[0])) ) continue;
          var java = this.analyzer.blankJava(content.substring(s[0] + 1, s[1] - 1));
          var re   = new RegExp('(?:^|[^\\w.$])' + oldShort + '(?![\\w$])', 'g');
          if ( ! re.test(java) ) continue;
          if ( written === newShort && importOf(paths, newShort) ) return false;
          re.lastIndex = 0;
          edits(s[0] + 1, java, re, written);
        }
      }
      return true;
    },

    function isJavaString_(before) {
      /** Whether the string that `before` leads up to holds Java code or a Java type. */
      before = before.slice(-1000);
      return /(?:\b(?:java\w*|args|type|body|ruleF)\s*:|\bextras\.push\()\s*$/.test(before) ||
        /\b(?:args|javaThrows|javaExtends|javaImplements)\s*:\s*\[\s*(?:'[^']*'\s*,\s*)*$/.test(before);
    },

    function requiresAs_(model, id, name, read) {
      /** Whether `this.<name>` is `id` in `model` and follows its short name:
       *  not where the model, or the one it inherits from, writes the name out. */
      var written = m => ( m.requires || [] ).some(r => typeof r === 'string' ?
        new RegExp('\\sas\\s+' + name + '\\s*$').test(r) : r.name === name);
      var own = this.cache.buildRequiresMap(model)[name];
      if ( own || written(model) ) return own === id && ! written(model);
      var cls   = this.index.getClass(this.cache.getClassId(model)) || this.index.getClass(model.extends);
      var axiom = cls && cls.getAxiomByName(name);
      if ( ! axiom || ! foam.lang.Requires.isInstance(axiom) || axiom.path !== id ) return false;
      var from = axiom.sourceCls_ && axiom.sourceCls_.id;
      var path = from && this.index.getFilePath(from);
      return ! path || ! this.declarations_(read(path), from).some(written);
    }
  ]
});
