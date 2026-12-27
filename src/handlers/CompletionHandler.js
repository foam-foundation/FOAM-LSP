/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// textDocument/completion: css and Java blocks and pom.js here; a model goes to
// ModelCompletion.
//
// Every list leaves through CompletionItem.toLSPItems, which drops labelDetails unless
// the client declared labelDetailsSupport, and keeps tags only as far as
// tagSupport.valueSet lists them. Column-name items carry no Deprecated tag.

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'CompletionHandler',

  requires: [
    'foam.parse.lsp.FoamIndex',
    'foam.parse.lsp.FileModelCache',
    'foam.parse.lsp.CursorAnalyzer',
    'foam.parse.lsp.AxiomCatalog',
    'foam.parse.lsp.CompletionItem',
    'foam.parse.lsp.ModelCompletion',
    'foam.parse.lsp.NameResolver'
  ],

  constants: {
    CSS_PROPERTIES: [
      'align-content', 'align-items', 'align-self', 'animation', 'animation-delay',
      'animation-direction', 'animation-duration', 'animation-fill-mode', 'animation-name',
      'animation-play-state', 'animation-timing-function', 'appearance',
      'backdrop-filter', 'backface-visibility', 'background', 'background-attachment',
      'background-clip', 'background-color', 'background-image', 'background-origin',
      'background-position', 'background-repeat', 'background-size',
      'border', 'border-bottom', 'border-bottom-color', 'border-bottom-left-radius',
      'border-bottom-right-radius', 'border-bottom-style', 'border-bottom-width',
      'border-collapse', 'border-color', 'border-image', 'border-left', 'border-left-color',
      'border-left-style', 'border-left-width', 'border-radius', 'border-right',
      'border-right-color', 'border-right-style', 'border-right-width', 'border-spacing',
      'border-style', 'border-top', 'border-top-color', 'border-top-left-radius',
      'border-top-right-radius', 'border-top-style', 'border-top-width', 'border-width',
      'bottom', 'box-shadow', 'box-sizing',
      'clear', 'clip', 'clip-path', 'color', 'column-count', 'column-gap', 'column-rule',
      'column-width', 'columns', 'content', 'counter-increment', 'counter-reset', 'cursor',
      'direction', 'display',
      'fill', 'filter', 'flex', 'flex-basis', 'flex-direction', 'flex-flow', 'flex-grow',
      'flex-shrink', 'flex-wrap', 'float', 'font', 'font-family', 'font-feature-settings',
      'font-size', 'font-style', 'font-variant', 'font-weight',
      'gap', 'grid', 'grid-area', 'grid-auto-columns', 'grid-auto-flow', 'grid-auto-rows',
      'grid-column', 'grid-column-end', 'grid-column-gap', 'grid-column-start', 'grid-gap',
      'grid-row', 'grid-row-end', 'grid-row-gap', 'grid-row-start', 'grid-template',
      'grid-template-areas', 'grid-template-columns', 'grid-template-rows',
      'height',
      'justify-content', 'justify-items', 'justify-self',
      'left', 'letter-spacing', 'line-height', 'list-style', 'list-style-type',
      'margin', 'margin-bottom', 'margin-left', 'margin-right', 'margin-top',
      'max-height', 'max-width', 'min-height', 'min-width',
      'object-fit', 'object-position', 'opacity', 'order', 'outline', 'outline-color',
      'outline-offset', 'outline-style', 'outline-width', 'overflow', 'overflow-x',
      'overflow-y', 'overflow-wrap',
      'padding', 'padding-bottom', 'padding-left', 'padding-right', 'padding-top',
      'perspective', 'place-content', 'place-items', 'place-self', 'pointer-events',
      'position',
      'resize', 'right', 'row-gap',
      'scroll-behavior', 'stroke', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-width',
      'table-layout', 'text-align', 'text-decoration', 'text-decoration-color',
      'text-decoration-line', 'text-decoration-style', 'text-indent', 'text-overflow',
      'text-shadow', 'text-transform', 'top', 'transform', 'transform-origin',
      'transition', 'transition-delay', 'transition-duration', 'transition-property',
      'transition-timing-function',
      'user-select',
      'vertical-align', 'visibility',
      'white-space', 'width', 'will-change', 'word-break', 'word-spacing', 'word-wrap',
      'writing-mode',
      'z-index'
    ]
  },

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
    },
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.CSSTokenResolver',
      name: 'cssTokenResolver'
    },
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.NameResolver',
      name: 'resolver',
      factory: function() { return this.NameResolver.create({ index: this.index, cache: this.cache }); }
    },
    {
      name: 'modelCompletion',
      factory: function() { return this.ModelCompletion.create({ index: this.index, analyzer: this.analyzer }); }
    },
    {
      name: 'completionItemSupport',
      documentation: `The client's textDocument.completion.completionItem
        capability, as sent in initialize (server.js wires it). Plain object,
        so no class:. Null means the client declared nothing, and the list
        goes out without labelDetails — see CompletionItem.toLSPItems.`
    }
  ],

  methods: [
    function handle(text, position, opt_uri) {
      var ckind_ = this.fileClassifier.classify(opt_uri || '', text);
      // Completion serves pom.js too — the only caller that ever wanted the
      // POM-including form of the old regex gate.
      if ( ckind_ !== 'class' && ckind_ !== 'pom' ) {
        return { isIncomplete: false, items: [] };
      }
      var uri = opt_uri || '';

      var lines = text.split('\n');
      var line = lines[position.line] || '';
      var prefix = line.substring(0, position.character);

      // CSS block completions
      var cssItems = this.cssBlockCompletion_(text, position, uri);
      if ( cssItems && cssItems.length > 0 ) {
        return { isIncomplete: cssItems.length > 200, items: this.toLSPItems_(cssItems) };
      }

      // Java block completions: suggest getters/setters inside javaCode/javaGetter/etc.
      var javaItems = this.javaBlockCompletion_(text, position, lines, prefix, uri);
      if ( javaItems && javaItems.length > 0 ) {
        return { isIncomplete: false, items: this.toLSPItems_(javaItems) };
      }

      if ( ckind_ === 'class' ) {
        var found = this.modelCompletion.complete(text, position);
        return { isIncomplete: found.isIncomplete, items: this.toLSPItems_(found.items) };
      }

      var items = this.pomCompletion_(text, position);
      return { isIncomplete: items.length > 200, items: this.toLSPItems_(items) };
    },

    function pomCompletion_(text, position) {
      /** Keys where a key of the pom.js goes; names, flags and dependencies where their value does. */
      var offset = this.analyzer.positionToOffset(text, position);
      // Without the comma, a new entry typed above another reads as part of it.
      var whole = ! /[\[,]\s*[\w$]*$/.test(text.slice(0, offset)) ? text :
        text.slice(0, offset) + text.slice(offset).replace(/^(?=(\s|\/\/[^\n]*\n)*[{'"])/, ',');
      var place = require('../../lib/read/place').at(whole, offset);
      // Right after a value, with no comma, anything offered would break the file.
      if ( ! place || ! place.quote && ! this.startsItem_(text, place.from) ) return [];
      var path = place.path, list = path[0];
      var files = list === 'files' || list === 'javaFiles' || list === 'projects';
      var range = { start: this.analyzer.offsetToPosition(text, place.from), end: position };

      if ( place.role === 'key' ) {
        var keys = ! path.length ? this.AxiomCatalog.create().byScope('pomKey') :
          files && path.length === 2 ? [ { name: 'name' }, { name: 'flags' } ] : [];
        var tail = place.quote || /^[\w$]*\s*:/.test(text.slice(offset)) ? '' : ': ';
        return keys.filter(function(k) { return ! place.object.has(k.name); }).map(function(k) {
          return this.pomItem_(k.name + ': ', 14, k.hint, k.name + tail);
        }, this);
      }

      if ( path.length === 2 && files && ! place.quote ) {
        var entry = list === 'files' ? "{ name: '', flags: 'js' }" : "{ name: '' }";
        return [ this.pomItem_(entry, 1, 'new entry', whole === text ? entry : entry + ',') ];
      }
      var items = files && path[2] === 'flags' ? this.pomFlagItems_(place.partial, range) :
        files && path[2] === 'name' ?
          ( list === 'projects' ? this.pomProjectSuggestions_(text, place.partial, range) :
            this.pomFileNameSuggestions_(text, place.partial, range, list === 'javaFiles') ) :
        list === 'javaDependencies' && path[1] === '[]' ? this.pomJavaDependencySuggestions_(place.partial, range) : [];
      if ( ! place.quote ) items.forEach(function(i) { i.textEdit.newText = "'" + i.textEdit.newText + ( whole === text ? "'" : "'," ); });
      return items;
    },

    function startsItem_(text, offset) {
      /** Whether a new key or value can stand at `offset`: after a bracket, a comma or a colon. */
      require('../../lib/jsScan').commentSpans(text).reverse().forEach(function(c) {
        if ( c[1] <= offset && ! text.slice(c[1], offset).trim() ) offset = c[0];
      });
      return /[{\[,:]\s*$/.test(text.slice(0, offset));
    },

    function pomItem_(label, kind, detail, insert) {
      // '!' sorts our items above the editor's own JS suggestions.
      return this.CompletionItem.create({ label: label, kind: kind, detail: detail || '', insertText: insert,
        sortText: '!' + label.toLowerCase(), preselect: kind === 14 });
    },

    function pomFlagItems_(partial, replaceRange) {
      /** Build completion items for POM flag values. */
      var flagValues = [
        'js', 'java', 'web', 'test',
        'js|java', 'js&test|java&test', 'js&test', 'java&test'
      ];
      var lower = partial.toLowerCase();
      var items = [];
      for ( var i = 0 ; i < flagValues.length ; i++ ) {
        if ( lower && flagValues[i].toLowerCase().indexOf(lower) === -1 ) continue;
        items.push({
          label: flagValues[i], kind: 21,
          textEdit: { range: replaceRange, newText: flagValues[i] },
          sortText: '!' + flagValues[i]
        });
      }
      return items;
    },

    function pomFileNameSuggestions_(text, partial, replaceRange, isJava) {
      /**
       * Suggest file names from the POM file's directory.
       * For files: [...] suggests .js files, for javaFiles: [...] suggests .java files.
       */
      var fs_, path_;
      try { fs_ = require('fs'); path_ = require('path'); } catch ( e ) { return []; }

      // Find the POM file's directory from the file index or cwd
      var pomDir = this.findPomDir_(text, path_);
      if ( ! pomDir || ! fs_.existsSync(pomDir) ) return [];

      var ext = isJava ? '.java' : '.js';
      var items = [];
      var lower = partial.toLowerCase();

      // Collect existing file names from POM to exclude
      var existing = Object.create(null);
      var nameRegex = /name\s*:\s*['"]([^'"]+)['"]/g;
      var nm;
      while ( ( nm = nameRegex.exec(text) ) !== null ) existing[nm[1]] = true;

      this.scanDirForFiles_(pomDir, pomDir, ext, items, existing, lower, replaceRange, fs_, path_);
      return items;
    },

    function scanDirForFiles_(baseDir, dir, ext, items, existing, lower, replaceRange, fs_, path_) {
      /** Recursively scan directory for files with the given extension. */
      try {
        var entries = fs_.readdirSync(dir);
        for ( var i = 0 ; i < entries.length ; i++ ) {
          var entry = entries[i];
          var fullPath = path_.join(dir, entry);
          var stat = fs_.statSync(fullPath);

          if ( stat.isDirectory() && entry !== 'node_modules' && entry !== 'build' && entry !== '.git' ) {
            this.scanDirForFiles_(baseDir, fullPath, ext, items, existing, lower, replaceRange, fs_, path_);
          } else if ( entry.endsWith(ext) ) {
            var relative = path_.relative(baseDir, fullPath);
            // Remove extension for the POM name
            var name = relative.replace(/\\/g, '/').replace(new RegExp(ext.replace('.', '\\.') + '$'), '');
            if ( existing[name] ) continue;
            if ( lower && name.toLowerCase().indexOf(lower) === -1 ) continue;
            items.push({
              label: name, kind: 17,
              textEdit: { range: replaceRange, newText: name },
              sortText: '!' + name.toLowerCase()
            });
          }
          if ( items.length > 200 ) return;
        }
      } catch ( e ) {}
    },

    function pomProjectSuggestions_(text, partial, replaceRange) {
      /** Suggest subdirectory pom.js paths for projects: [...]. */
      var fs_, path_;
      try { fs_ = require('fs'); path_ = require('path'); } catch ( e ) { return []; }

      var pomDir = this.findPomDir_(text, path_);
      if ( ! pomDir || ! fs_.existsSync(pomDir) ) return [];

      var items = [];
      var lower = partial.toLowerCase();

      // Scan subdirectories for pom.js files
      try {
        var entries = fs_.readdirSync(pomDir);
        for ( var i = 0 ; i < entries.length ; i++ ) {
          var subDir = path_.join(pomDir, entries[i]);
          if ( ! fs_.statSync(subDir).isDirectory() ) continue;
          var pomPath = path_.join(subDir, 'pom.js');
          if ( fs_.existsSync(pomPath) ) {
            var name = entries[i] + '/pom';
            if ( lower && name.toLowerCase().indexOf(lower) === -1 ) continue;
            items.push({
              label: name, kind: 17,
              textEdit: { range: replaceRange, newText: name },
              sortText: '!' + name.toLowerCase()
            });
          }
        }
      } catch ( e ) {}
      return items;
    },

    function pomJavaDependencySuggestions_(partial, replaceRange) {
      /** Suggest Java dependencies from existing pom.js files in the project. */
      var items = [];
      var lower = partial.toLowerCase();
      var seen = Object.create(null);

      // Scan all loaded POMs for javaDependencies
      var poms = foam.poms || [];
      for ( var p = 0 ; p < poms.length ; p++ ) {
        var deps = poms[p].javaDependencies || [];
        for ( var d = 0 ; d < deps.length ; d++ ) {
          var dep = deps[d];
          if ( seen[dep] || ( lower && dep.toLowerCase().indexOf(lower) === -1 ) ) continue;
          seen[dep] = true;
          items.push({
            label: dep, kind: 17,
            textEdit: { range: replaceRange, newText: dep },
            sortText: '!' + dep.toLowerCase()
          });
        }
      }
      return items;
    },

    function findPomDir_(text, path_) {
      /** Find the directory of the POM file being edited. */
      var fs_ = require('fs');

      // Try to find the POM's location from loaded poms
      var nameMatch = text.match(/name\s*:\s*['"]([^'"]+)['"]/);
      if ( nameMatch ) {
        var pomName = nameMatch[1];
        var poms = foam.poms || [];
        for ( var i = 0 ; i < poms.length ; i++ ) {
          if ( poms[i].name === pomName && poms[i].location ) {
            return poms[i].location;
          }
        }
      }

      // Fallback: use cwd
      return process.cwd();
    },

    function cssBlockCompletion_(text, position, opt_uri) {
      /**
       * CSS completion using shared CursorAnalyzer methods.
       * Handles: property names, property values, $token references.
       * All items include textEdit.range for mid-word replacement.
       */
      var blockCtx = this.analyzer.getBacktickBlockContext(text, position);
      if ( ! blockCtx || blockCtx.blockKey !== 'css' ) return null;

      var lines = text.split('\n');
      var line = lines[position.line] || '';
      var cssCtx = this.analyzer.getCSSContext(line, position.character);
      if ( ! cssCtx ) return null;

      var replaceRange = {
        start: { line: position.line, character: cssCtx.replaceRange.start },
        end:   { line: position.line, character: cssCtx.replaceRange.end }
      };

      if ( cssCtx.type === 'propertyName' ) {
        return this.cssPropNameItems_(cssCtx.partial, replaceRange,
          require('../../lib/read/place').colon(text, this.analyzer.positionToOffset(text, replaceRange.end)));
      }

      if ( cssCtx.type === 'propertyValue' ) {
        return this.cssPropValueItems_(cssCtx.propName, cssCtx.partial, replaceRange);
      }

      return null;
    },

    function cssPropNameItems_(partial, replaceRange, tail) {
      /** Build completion items for CSS property names. */
      var lower = partial.toLowerCase();
      var props = this.CSS_PROPERTIES;
      var items = [];
      for ( var i = 0 ; i < props.length ; i++ ) {
        if ( lower && props[i].indexOf(lower) === -1 ) continue;
        items.push({
          label: props[i],
          kind: 10,
          detail: 'CSS property',
          textEdit: { range: replaceRange, newText: props[i] + tail },
          filterText: props[i],
          sortText: '!' + props[i]
        });
      }
      return items;
    },

    function cssPropValueItems_(propName, partial, replaceRange) {
      /** Build completion items for CSS property values + $tokens. */
      var lower = partial.toLowerCase();
      var isDollar = partial.charAt(0) === '$';
      var items = [];

      // $token suggestions
      if ( isDollar && this.cssTokenResolver ) {
        var tokenPartial = partial.substring(1).toLowerCase();
        var allNames = this.cssTokenResolver.getAllTokenNames();
        for ( var i = 0 ; i < allNames.length ; i++ ) {
          var name = allNames[i];
          if ( tokenPartial && name.toLowerCase().indexOf(tokenPartial) === -1 ) continue;
          var info = this.cssTokenResolver.getTokenInfo(name);
          var resolved = this.cssTokenResolver.getResolvedValue(name);
          var isColor = info && info.type === 'ColorToken';
          items.push({
            label: '$' + name,
            kind: isColor ? 16 : 6,
            detail: resolved || '',
            textEdit: { range: replaceRange, newText: '$' + name },
            filterText: '$' + name,
            sortText: '!' + name.toLowerCase()
          });
        }
        return items;
      }

      // CSS keyword values for the property
      if ( propName ) {
        var values = this.getCSSPropertyValues_(propName.toLowerCase());
        for ( var i = 0 ; i < values.length ; i++ ) {
          if ( lower && values[i].toLowerCase().indexOf(lower) === -1 ) continue;
          items.push({
            label: values[i],
            kind: 12,
            detail: propName,
            textEdit: { range: replaceRange, newText: values[i] },
            filterText: values[i],
            sortText: '!' + values[i]
          });
        }
      }

      // Also offer $token suggestions for color-related properties
      if ( this.cssTokenResolver && propName && /color|background|border|fill|stroke|outline|shadow/.test(propName.toLowerCase()) ) {
        var allNames = this.cssTokenResolver.getAllTokenNames();
        for ( var i = 0 ; i < allNames.length ; i++ ) {
          var info = this.cssTokenResolver.getTokenInfo(allNames[i]);
          if ( ! info || info.type !== 'ColorToken' ) continue;
          if ( lower && allNames[i].toLowerCase().indexOf(lower) === -1 ) continue;
          var resolved = this.cssTokenResolver.getResolvedValue(allNames[i]);
          items.push({
            label: '$' + allNames[i],
            kind: 16,
            detail: resolved || '',
            textEdit: { range: replaceRange, newText: '$' + allNames[i] },
            filterText: '$' + allNames[i],
            sortText: '~' + allNames[i]
          });
        }
      }

      return items;
    },

    function getCSSPropertyValues_(propertyName) {
      /** Returns common CSS values for a given property name. */
      var common = ['inherit', 'initial', 'unset', 'revert'];
      var valueMap = {
        'display':         ['none', 'block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline-grid', 'contents', 'table', 'table-row', 'table-cell'],
        'position':        ['static', 'relative', 'absolute', 'fixed', 'sticky'],
        'flex-direction':  ['row', 'row-reverse', 'column', 'column-reverse'],
        'flex-wrap':       ['nowrap', 'wrap', 'wrap-reverse'],
        'justify-content': ['flex-start', 'flex-end', 'center', 'space-between', 'space-around', 'space-evenly', 'start', 'end', 'stretch'],
        'align-items':     ['flex-start', 'flex-end', 'center', 'baseline', 'stretch', 'start', 'end'],
        'align-content':   ['flex-start', 'flex-end', 'center', 'space-between', 'space-around', 'stretch', 'start', 'end'],
        'align-self':      ['auto', 'flex-start', 'flex-end', 'center', 'baseline', 'stretch'],
        'overflow':        ['visible', 'hidden', 'scroll', 'auto', 'clip'],
        'overflow-x':      ['visible', 'hidden', 'scroll', 'auto', 'clip'],
        'overflow-y':      ['visible', 'hidden', 'scroll', 'auto', 'clip'],
        'visibility':      ['visible', 'hidden', 'collapse'],
        'white-space':     ['normal', 'nowrap', 'pre', 'pre-wrap', 'pre-line', 'break-spaces'],
        'text-align':      ['left', 'right', 'center', 'justify', 'start', 'end'],
        'text-decoration': ['none', 'underline', 'overline', 'line-through'],
        'text-transform':  ['none', 'capitalize', 'uppercase', 'lowercase'],
        'text-overflow':   ['clip', 'ellipsis'],
        'font-weight':     ['normal', 'bold', 'bolder', 'lighter', '100', '200', '300', '400', '500', '600', '700', '800', '900'],
        'font-style':      ['normal', 'italic', 'oblique'],
        'cursor':          ['auto', 'default', 'pointer', 'move', 'text', 'wait', 'help', 'crosshair', 'not-allowed', 'grab', 'grabbing', 'col-resize', 'row-resize', 'n-resize', 's-resize', 'e-resize', 'w-resize', 'zoom-in', 'zoom-out'],
        'resize':          ['none', 'both', 'horizontal', 'vertical', 'block', 'inline'],
        'pointer-events':  ['auto', 'none'],
        'user-select':     ['auto', 'text', 'none', 'contain', 'all'],
        'float':           ['none', 'left', 'right', 'inline-start', 'inline-end'],
        'clear':           ['none', 'left', 'right', 'both', 'inline-start', 'inline-end'],
        'box-sizing':      ['content-box', 'border-box'],
        'border-style':    ['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset'],
        'border-collapse': ['collapse', 'separate'],
        'list-style-type': ['none', 'disc', 'circle', 'square', 'decimal', 'lower-alpha', 'upper-alpha', 'lower-roman', 'upper-roman'],
        'background-size': ['auto', 'cover', 'contain'],
        'background-repeat': ['repeat', 'repeat-x', 'repeat-y', 'no-repeat', 'space', 'round'],
        'background-position': ['top', 'bottom', 'left', 'right', 'center'],
        'background-attachment': ['scroll', 'fixed', 'local'],
        'object-fit':      ['fill', 'contain', 'cover', 'none', 'scale-down'],
        'word-break':      ['normal', 'break-all', 'keep-all', 'break-word'],
        'word-wrap':       ['normal', 'break-word', 'anywhere'],
        'transition':      ['none', 'all'],
        'outline':         ['none'],
        'outline-style':   ['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset'],
        'opacity':         ['0', '0.1', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7', '0.8', '0.9', '1'],
        'z-index':         ['auto', '0', '1', '10', '100', '1000'],
        'flex':            ['none', '0', '1', 'auto'],
        'flex-grow':       ['0', '1'],
        'flex-shrink':     ['0', '1'],
        'flex-basis':      ['auto', '0', 'content'],
        'gap':             [],
        'row-gap':         [],
        'column-gap':      [],
        'order':           ['0', '1', '2', '-1'],
        'grid-template-columns': ['none', 'auto', 'min-content', 'max-content'],
        'grid-template-rows':    ['none', 'auto', 'min-content', 'max-content'],
        'place-items':     ['center', 'start', 'end', 'stretch'],
        'place-content':   ['center', 'start', 'end', 'stretch', 'space-between', 'space-around', 'space-evenly'],
        'animation-fill-mode': ['none', 'forwards', 'backwards', 'both'],
        'animation-direction': ['normal', 'reverse', 'alternate', 'alternate-reverse'],
        'animation-play-state': ['running', 'paused'],
        'content':         ['none', 'normal', '""', "''"],
        'table-layout':    ['auto', 'fixed'],
        'vertical-align':  ['baseline', 'sub', 'super', 'top', 'text-top', 'middle', 'bottom', 'text-bottom'],
        'direction':       ['ltr', 'rtl'],
        'writing-mode':    ['horizontal-tb', 'vertical-rl', 'vertical-lr'],
        'overflow-wrap':   ['normal', 'break-word', 'anywhere']
      };
      var values = valueMap[propertyName] || [];
      // For unknown properties, still return common values so completion is useful
      return values.length > 0 ? values.concat(common) : common;
    },

    function javaBlockCompletion_(text, position, lines, prefix, opt_uri) {
      /** Members of what stands before the dot in Java; with no dot, the class's getters and setters. */
      var written = /(get|set|is)?(\w*)$/.exec(prefix);
      var r = this.resolver.membersAt(text, position, opt_uri);
      if ( ! r || ! r.java || ! r.type ) return null;
      // With no receiver only an empty line, a get, a set or an is asks for members.
      if ( ! r.dot && prefix.trim() && ! written[1] ) return null;
      var verb = r.dot ? '' : written[1] || '', partial = written[0].toLowerCase();
      var found = this.resolver.javaBinder.membersOf(r.type);
      // A Builder takes setters, which the class's own members name, and build().
      var builder = r.type.builder;
      var items = [];
      var add = function(label, detail, insert, sort, kind) {
        if ( partial && label.toLowerCase().indexOf(partial) === -1 ) return;
        items.push({ label: label, kind: kind, detail: detail, documentation: detail, insertText: insert, sortText: sort });
      };
      if ( builder ) add('build()', r.type.id, 'build()', '!build', 2);
      for ( var i = 0 ; i < found.length ; i++ ) {
        var m = found[i];
        if ( builder && ! m.property ) continue;
        if ( m.property ) {
          var cap  = m.name.charAt(0).toUpperCase() + m.name.substring(1);
          var type = this.index.getPropertyJavaType(m.owner, m.name) || 'Object';
          if ( ! builder && verb !== 'set' ) add('get' + cap + '()', type + ' — ' + m.name, 'get' + cap + '()', '!' + m.name, 2);
          if ( verb !== 'get' && verb !== 'is' ) add('set' + cap + '(' + type + ')', 'void — ' + m.name, 'set' + cap + '(', '!' + m.name, 2);
        } else if ( r.dot ) {
          var call = m.kind === 'method';
          add(call ? m.name + '()' : m.name, m.owner, call ? m.name + '(' : m.name, ( call ? '!1_' : '!2_' ) + m.name, call ? 2 : 21);
        }
      }
      return items;
    },

    function toLSPItems_(items) {
      /**
       * Normalize an items array to LSP protocol shape for this client.
       * Lets handlers mix typed and raw items during the migration.
       */
      return this.CompletionItem.toLSPItems(items, this.completionItemSupport);
    }
  ]
});
