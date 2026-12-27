/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Members after a dot and .create({}) keys, of the class NameResolver.membersAt names; a
// guessed list says so in each item's documentation.
//
// completion.autoRequires: this.<Capital> also offers registered classes the model does
// not require, with an additionalTextEdits entry that adds the id to requires: (sorted
// place and the array's quote and indent, or a new requires: after package, name,
// extends, refines or implements). With two requires: keys the edit goes into the last,
// the one JS keeps.
//
// Nothing is offered for a class already required, a short name the model already uses,
// or when no safe edit exists (a broken file whose text says requires: where the tree has
// none). Java-only classes are offered only in a Java-only model. The list is
// isIncomplete while the flag is on.

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'MemberCompletionHandler',

  requires: [
    'foam.parse.lsp.FoamIndex',
    'foam.parse.lsp.FileModelCache',
    'foam.parse.lsp.CursorAnalyzer',
    'foam.parse.lsp.CompletionItem',
    'foam.parse.lsp.NameResolver'
  ],

  constants: {
    // Cap on not-yet-required classes offered under `this.<Partial>`. The
    // list is sent with isIncomplete, so the client asks again as the
    // partial grows and the right class surfaces well before the cap bites.
    MAX_AUTO_REQUIRE_ITEMS: 50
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
      of: 'foam.parse.lsp.NameResolver',
      name: 'resolver',
      factory: function() { return this.NameResolver.create({ index: this.index, cache: this.cache }); }
    },
    {
      name: 'featureConfig',
      documentation: 'Optional feature-toggle config from src/FeatureConfig ' +
        '(server.js wires it). Plain Node object, not an FObject, so no `class:` ' +
        'here — same convention as DiagnosticsHandler.featureConfig. Null means ' +
        '"every feature on", so a handler created bare in tests still offers ' +
        'auto-required classes.'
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
      var result = this.collect_(text, position, opt_uri);
      result.items = this.CompletionItem.toLSPItems(result.items, this.completionItemSupport);
      return result;
    },

    function tagDeprecated_(item, classId) {
      /**
       * Mark a property item whose property is declared `deprecated:`
       * (FoamIndex.getDeprecation) with the Deprecated tag, so the editor
       * strikes it through in the list before anyone picks it.
       * CompletionItem.toLSPItems drops the tag for a client that did not
       * declare tagSupport.
       */
      if ( this.index.getDeprecation(classId, item.label) ) {
        item.tags = [ this.CompletionItem.TAG_DEPRECATED ];
      }
      return item;
    },

    function featureOn_(flag) {
      /** True when `flag` is enabled, or when no featureConfig is wired at all. */
      return ! this.featureConfig || this.featureConfig.enabled(flag);
    },

    function collect_(text, position, opt_uri) {
      if ( this.fileClassifier.classify(opt_uri || '', text) !== 'class' ) {
        return { isIncomplete: false, items: [] };
      }

      var lines = text.split('\n');
      var line = lines[position.line] || '';
      var prefix = line.substring(0, position.character);

      // Value-mode (F3): cursor on an enum-typed property value inside
      // X.create({…}) / .tag(this.X, {…}), found in the syntax tree.
      var instItems = this.instantiationValueItems_(text, position, opt_uri);
      if ( instItems ) return instItems;

      // Detect context: foam.X. ▊ or foam.X.Y. ▊ where foam.X is a LIB
      var libMatch = prefix.match(/(foam(?:\.\w+)+)\.\w*$/);
      if ( libMatch ) {
        var libItems = this.getLibMemberItems_(libMatch[1]);
        if ( libItems ) return libItems;
      }

      var r = this.resolver.membersAt(text, position, opt_uri);
      if ( ! r || r.java ) return { isIncomplete: false, items: [] };
      var list = r.key ? this.getClassPropertyItems(r.id) :
        r.own && r.id === r.model ? this.handleThisCompletion(text, position, opt_uri, r.id) :
        r.cls ? this.getRequiredClassItems(r.id) : this.getClassMemberItems(r.id);
      if ( r.key ) {
        var place = require('../../lib/read/place'), offset = this.analyzer.positionToOffset(text, position);
        if ( place.runsInto(text, offset) || place.afterValue(text, offset) ) list.items = [];
        // A key that is retyped has its colon.
        else if ( ! place.colon(text, offset) ) list.items.forEach(function(i) { i.insertText = i.label; });
      }
      if ( r.guess ) list.items.forEach(this.markGuess_.bind(this, r.guess));
      return list;
    },

    function markGuess_(why, item) {
      var doc  = item.documentation;
      var said = doc && doc.value !== undefined ? doc.value : doc || '';
      item.documentation = { kind: 'markdown', value: ( said ? said + '\n\n' : '' ) + '*Guess: ' + why + '*' };
    },

    function handleThisCompletion(text, position, opt_uri, classId) {
      /** Suggest: own properties, methods, actions, required classes, imports. */
      var model = this.cache.getModelAt(opt_uri || '', text, position.line);

      var items = [];

      // Properties (own + inherited) — only if class exists in registry
      var props = classId ? this.index.getProperties(classId) : [];
      for ( var i = 0 ; i < props.length ; i++ ) {
        var p = props[i];
        var typeName = p.cls_ && p.cls_.model_ ? p.cls_.model_.name : 'Property';
        var propDoc = '**' + p.name + '** (`' + typeName + '`)';
        if ( p.documentation ) propDoc += '\n\n' + p.documentation;
        items.push(this.tagDeprecated_({
          label: p.name,
          kind: 10,
          detail: typeName,
          labelDetails: { detail: ': ' + typeName },
          documentation: { kind: 'markdown', value: propDoc },
          sortText: '!' + p.name
        }, classId));
      }

      // Methods — with parameter signatures
      var methods = classId ? this.index.getMethods(classId) : [];
      for ( var i = 0 ; i < methods.length ; i++ ) {
        var m = methods[i];
        var sig = this.analyzer.getMethodSignature(m);
        var doc = '```javascript\n' + sig + '\n```';
        if ( m.documentation ) doc += '\n\n' + m.documentation;
        items.push({
          label: m.name,
          kind: 2,
          detail: sig,
          documentation: { kind: 'markdown', value: doc },
          insertText: m.name + '()',
          sortText: '!1_' + m.name
        });
      }

      // Actions
      var actions = classId ? this.index.getActions(classId) : [];
      for ( var i = 0 ; i < actions.length ; i++ ) {
        items.push({
          label: actions[i].name,
          kind: 2,
          detail: 'Action',
          documentation: actions[i].documentation || '',
          sortText: '1_' + actions[i].name
        });
      }

      Array.prototype.push.apply(items, this.restItems_(classId));

      // Required classes (model-first, text fallback) — this.ShortName is available
      var layout = this.requiresLayout_(text, this.analyzer.positionToOffset(text, position));
      // The cache knows top-level models only; an inner class has lists of its own.
      var innerList = layout && layout.inner && function(key) {
        return require('../../lib/read/declarations').aliases(layout.value(key), key === 'requires');
      };
      var requiresMap = innerList ?
        innerList('requires').reduce(function(map, a) { map[a.name] = a.target; return map; }, Object.create(null)) :
        this.cache.resolveRequiresMap(opt_uri, text, position.line);
      for ( var alias in requiresMap ) {
        var fullId = requiresMap[alias];
        var cls = this.index.getClass(fullId);
        var rdoc = cls && cls.model_ ? ( cls.model_.documentation || '' ) : '';
        items.push({
          label: alias,
          kind: 7,
          detail: fullId,
          labelDetails: { description: this.packageOf_(fullId) },
          documentation: rdoc.substring(0, 100),
          sortText: '!2_' + alias
        });
      }

      // Classes not required yet — `this.DAOCon▊` offers
      // foam.comics.DAOControllerView along with the require it needs.
      var autoRequire = this.featureOn_('completion.autoRequires') &&
        ! ( model && model.type_ === 'LIB' );
      if ( autoRequire ) {
        var line    = text.split('\n')[position.line] || '';
        var partial = /\w*$/.exec(line.substring(0, position.character))[0];
        var extra   = this.autoRequireItems_(text, layout, partial, requiresMap, classId);
        for ( var i = 0 ; i < extra.length ; i++ ) items.push(extra[i]);
      }

      // Imports — model-first (preserves shape), text fallback
      // Imports list (model.imports when available, mid-edit regex fallback otherwise).
      var importNames = innerList ? innerList('imports').map(function(a) { return a.name; }) :
        this.cache.resolveImports(opt_uri, text, position.line);
      for ( var i = 0 ; i < importNames.length ; i++ ) {
        items.push({
          label: importNames[i],
          kind: 10,
          detail: 'import',
          sortText: '!2_' + importNames[i]
        });
      }

      // isIncomplete while auto-require is on: `this.` alone offers no
      // unrequired class (there is no partial to narrow 4000 ids by), so the
      // client must ask again once the user types `D`, `DA`, … — a complete
      // list would be filtered client-side and never grow them.
      return { isIncomplete: autoRequire, items: items };
    },

    function isJavaOnly_(flags) {
      /**
       * True for model flags naming java but neither js nor web:
       * `['java']` or `'java'`. `['js', 'java']` and no flags at all are
       * both false — those classes exist in JS.
       */
      if ( ! flags ) return false;
      var list = Array.isArray(flags) ? flags : String(flags).split(/[|&,\s]+/);
      return list.indexOf('java') !== -1 && list.indexOf('js') === -1 && list.indexOf('web') === -1;
    },

    function packageOf_(classId) {
      /** 'foam.comics.DAOControllerView' → 'foam.comics'; '' for an id with no package. */
      var dot = classId.lastIndexOf('.');
      return dot === -1 ? '' : classId.substring(0, dot);
    },

    function autoRequireItems_(text, layout, partial, requiresMap, ownClassId) {
      /**
       * Classes this model does not require yet, offered under
       * `this.<Partial>`.
       *
       * Problem: `this.DAOCon▊` only ever listed the classes already in
       * `requires:`, so reaching for a new one meant leaving the method,
       * typing 'foam.comics.DAOControllerView' into the array, and coming back.
       * Offering it here and inserting the short name alone would be worse:
       * `this.DAOControllerView` is undefined at runtime until the class is
       * required.
       *
       * Fix: every item carries an additionalTextEdits entry that adds the
       * id to the `requires:` of the model the cursor is in (requiresEdit_),
       * so the pick and the require land together. When no edit can be
       * built — an unterminated array, one holding `{ path: … }` objects —
       * nothing is offered: a short name without its require is a bug.
       *
       * Only a partial starting with a capital is a class name (`this.foo`
       * is a member), and a class whose short name the file already uses —
       * required as itself or as another class — is skipped: requiring a
       * second `DetailView` would silently change what the first one means.
       * The same holds for a name the class already has without requiring
       * it (inheritedNameTaken_).
       *
       * A Java-only class (`flags: ['java']`, e.g. foam.dao.F3FileJournal)
       * has no JS side for `this.X` to reach, so it is offered only when the
       * model being edited is Java-only as well.
       */
      if ( ! partial || ! /^[A-Z]/.test(partial) ) return [];
      if ( ! layout ) return [];
      var decl = require('../../lib/read/declarations'), flags = layout.value('flags');
      var ownJavaOnly = this.isJavaOnly_(flags && ( decl.str(flags) || decl.items(flags).map(decl.str) ));

      var taken = Object.create(null);
      for ( var alias in requiresMap ) {
        taken[alias] = true;
        taken[requiresMap[alias]] = true;
      }

      var inherited = this.inheritedNameTaken_(ownClassId, layout);

      var lower = partial.toLowerCase();
      var ids   = this.index.getAllClassIds();
      var hits  = [];
      for ( var i = 0 ; i < ids.length ; i++ ) {
        var id    = ids[i];
        var short = id.substring(id.lastIndexOf('.') + 1);
        if ( short.toLowerCase().indexOf(lower) !== 0 ) continue;
        if ( taken[short] || taken[id] || id === ownClassId || inherited(short) ) continue;
        if ( ! ownJavaOnly ) {
          var cls = this.index.getClass(id);
          if ( cls && cls.model_ && this.isJavaOnly_(cls.model_.flags) ) continue;
        }
        hits.push({ id: id, short: short });
      }
      if ( ! hits.length ) return [];
      hits.sort(function(a, b) {
        return a.short < b.short ? -1 : a.short > b.short ? 1 :
               a.id    < b.id    ? -1 : a.id    > b.id    ? 1 : 0;
      });

      // A `requires:` the tree did not reach, in a file with an error in it: writing a
      // second key would drop the first, so nothing is offered.
      if ( layout.broken && ! layout.requires && /\brequires\s*:/.test(text.slice(layout.node.start, layout.node.end)) ) return [];

      var items = [];
      for ( var i = 0 ; i < hits.length && items.length < this.MAX_AUTO_REQUIRE_ITEMS ; i++ ) {
        var edit = this.requiresEdit_(text, layout, hits[i].id);
        if ( ! edit ) return [];
        items.push({
          label: hits[i].short,
          kind: 7,
          detail: hits[i].id,
          labelDetails: { description: this.packageOf_(hits[i].id) },
          documentation: 'Adds `' + hits[i].id + '` to `requires:`.',
          sortText: '!3_' + hits[i].short,
          additionalTextEdits: [ edit ]
        });
      }
      return items;
    },

    function inheritedNameTaken_(ownClassId, layout) {
      /**
       * Returns fn(short) → true when `this.<short>` already means something
       * in this class without a `requires:` entry of its own.
       *
       * Problem: a class implementing foam.mlang.Expressions gets `GroupBy`
       * from that interface's requires (it is what GROUP_BY() builds). The
       * offer listed foam.dashboard.model.GroupBy first; picking it added
       * that require, and GROUP_BY() then built a dashboard GroupBy.
       *
       * Fix: ask the classes the name could come from — the class itself
       * when registered, its parent and each implemented interface or mixin (read off
       * the model, since the registry lags an unsaved edit) — for an axiom
       * of that name, and check the model's own inner classes.
       */
      var self   = this;
      var decl   = require('../../lib/read/declarations');
      var owners = [];
      var add    = function(id) {
        var cls = id && self.index.getClass(id);
        if ( cls && cls.getAxiomByName ) owners.push(cls);
      };
      add(ownClassId);
      add(layout.value('extends') && decl.str(layout.value('extends')) || 'foam.lang.AbstractFObject');
      // mixins: copies axioms in the same way implements: does.
      decl.ids(layout.value('implements')).concat(decl.ids(layout.value('mixins'))).forEach(add);
      var inner = Object.create(null);
      decl.elements(layout.value('classes'), false, false).forEach(function(c) { inner[c.name] = true; });
      return function(short) {
        if ( inner[short] ) return true;
        for ( var i = 0 ; i < owners.length ; i++ ) {
          if ( owners[i].getAxiomByName(short) ) return true;
        }
        return false;
      };
    },

    function requiresLayout_(text, offset) {
      /**
       * The object of the model that holds `offset`, from the syntax tree:
       * { node, keys, value(key), requires: its `requires:` Property or undefined,
       * callOffset }, or null when the offset is in no model.
       */
      var tree = require('../../lib/read/tree'), decl = require('../../lib/read/declarations');
      var parsed = tree.parse(text);
      var call = decl.calls(parsed.tree).filter(function(c) {
        return c.model.start <= offset && offset <= c.model.end;
      })[0];
      if ( ! call ) return null;
      // An inner class has a requires: of its own.
      var model = call.model;
      for ( var inner = model ; inner ; ) {
        model = inner;
        var classes = decl.keys(model).get('classes');
        inner = decl.items(classes && classes.value).filter(function(n) {
          return n.type === 'ObjectExpression' && n.start <= offset && offset <= n.end;
        })[0];
      }
      var keys = decl.keys(model);
      return {
        node: model,
        inner: model !== call.model,
        broken: parsed.broken,
        keys: keys,
        value: function(key) { var p = keys.get(key); return p && p.value; },
        requires: keys.get('requires'),
        callOffset: model === call.model ? call.at : model.start
      };
    },

    function eolAt_(text, offset) {
      /**
       * The line ending of the line holding `offset`: '\r\n' or '\n'. Asked
       * per line, not per file — a file with a single CRLF somewhere is not a
       * CRLF file, and a break written next to an LF line must be LF.
       */
      var nl = text.indexOf('\n', offset);
      if ( nl === -1 ) nl = text.lastIndexOf('\n', offset);
      return nl > 0 && text.charAt(nl - 1) === '\r' ? '\r\n' : '\n';
    },

    function requiresEdit_(text, layout, classId) {
      /**
       * The TextEdit that adds `classId` to the model's requires, written the
       * way the file already writes it:
       *   - an array exists: the id goes in with the entries' own quote and
       *     indentation — at its sorted place when the entries are sorted,
       *     last otherwise; one entry per line or all on one line, as found;
       *   - no array: `requires: [ … ]` goes in after the model's last
       *     identity entry (package/name/extends/refines/implements), which
       *     is where FOAM files put it.
       * Line breaks copy the ending of the line written next to, so a CRLF
       * line gets `\r\n` and an LF line `\n`, even in a mixed file.
       * Returns null when the text leaves no safe place to write: an array that
       * is not closed, or one holding anything but strings.
       */
      var self = this;
      var eol;
      function edit(from, to, newText) {
        return {
          range: { start: self.analyzer.offsetToPosition(text, from), end: self.analyzer.offsetToPosition(text, to) },
          newText: newText
        };
      }

      if ( layout.requires ) {
        var array = layout.requires.value;
        if ( array.type !== 'ArrayExpression' || text.charAt(array.end - 1) !== ']' ) return null;
        var strs = [];
        for ( var e = 0 ; e < array.elements.length ; e++ ) {
          var el = array.elements[e];
          if ( ! el || el.type !== 'Literal' || typeof el.value !== 'string' ) return null;
          strs.push({ start: el.start, end: el.end, value: el.value, quote: text.charAt(el.start) });
        }
        var open = array.start, close = array.end - 1;
        eol = this.eolAt_(text, open);

        if ( ! strs.length ) {
          var keyIndent = this.lineIndent_(text, layout.requires.start);
          var q = this.quoteOf_(text, layout);
          return edit(open + 1, close, eol + keyIndent + this.indentUnit_(text, keyIndent, layout.callOffset) +
            q + classId + q + eol + keyIndent);
        }

        var lit    = strs[0].quote + classId + strs[0].quote;
        var sorted = true;
        for ( var i = 1 ; i < strs.length ; i++ ) {
          if ( strs[i - 1].value > strs[i].value ) { sorted = false; break; }
        }
        var at = strs.length;
        if ( sorted ) {
          for ( var i = 0 ; i < strs.length ; i++ ) {
            if ( classId < strs[i].value ) { at = i; break; }
          }
        }
        var multiline = this.analyzer.offsetToPosition(text, strs[0].start).line !==
                        this.analyzer.offsetToPosition(text, open).line;
        if ( at < strs.length ) {
          var before = strs[at];
          return edit(before.start, before.start,
            lit + ( multiline ? ',' + eol + this.lineIndent_(text, before.start) : ', ' ));
        }
        var last = strs[strs.length - 1];
        return edit(last.end, last.end,
          ( multiline ? ',' + eol + this.lineIndent_(text, last.start) : ', ' ) + lit);
      }

      // No requires: yet — insert after the last identity entry. Its end must
      // be followed by `,` or the closing `}`; anything else means the tree of a
      // broken file ended the entry early.
      var anchor = this.heads_(layout).pop();
      if ( ! anchor ) return null;
      eol = this.eolAt_(text, anchor.end);
      var after = anchor.end;
      while ( after < text.length && /\s/.test(text.charAt(after)) ) after++;
      var next = text.charAt(after);
      if ( next !== ',' && next !== '}' ) return null;

      var indent = this.lineIndent_(text, anchor.start);
      var quote  = this.quoteOf_(text, layout);
      var block  = 'requires: [' + eol + indent + this.indentUnit_(text, indent, layout.callOffset) +
        quote + classId + quote + eol + indent + ']';
      return next === ','
        ? edit(after + 1, after + 1, eol + indent + block + ',')
        : edit(anchor.end, anchor.end, ',' + eol + indent + block);
    },

    function heads_(layout) {
      /** The model's identity entries, in source order. */
      return [ 'package', 'name', 'extends', 'refines', 'implements' ]
        .map(function(k) { return layout.keys.get(k); })
        .filter(Boolean)
        .sort(function(a, b) { return a.start - b.start; });
    },

    function quoteOf_(text, layout) {
      /**
       * The quote the model writes its identity values with — `name: "Foo"`
       * gets a `"foam.x.Y"` require, not a lone single-quoted one. Single
       * quote (the FOAM convention) when there is nothing to copy.
       */
      var head = this.heads_(layout)[0];
      if ( ! head ) return "'";
      var src = text.substring(head.start, head.end);
      var sq  = src.indexOf("'");
      var dq  = src.indexOf('"');
      return dq !== -1 && ( sq === -1 || dq < sq ) ? '"' : "'";
    },

    function lineIndent_(text, offset) {
      /** Leading whitespace of the line holding `offset`. */
      var start = text.lastIndexOf('\n', offset - 1) + 1;
      var end   = start;
      while ( end < text.length && ( text.charAt(end) === ' ' || text.charAt(end) === '\t' ) ) end++;
      return text.substring(start, end);
    },

    function indentUnit_(text, keyIndent, callOffset) {
      /**
       * One level of the file's indentation: how far the model's keys sit in
       * from its `foam.X(` line. A model nested in an IIFE with 4-space keys
       * under a 2-space call gives '  ', not '    '. Two spaces when the
       * keys are not indented past the call.
       */
      var callIndent = this.lineIndent_(text, callOffset);
      return keyIndent.length > callIndent.length && keyIndent.indexOf(callIndent) === 0
        ? keyIndent.substring(callIndent.length) : '  ';
    },

    function instantiationValueItems_(text, position, opt_uri) {
      /** Enum and boolean values for a property inside an instantiation, else null. */
      var place = require('../../lib/read/place').at(text, this.analyzer.positionToOffset(text, position));
      if ( ! place || place.role !== 'value' || ! place.call ) return null;
      var written = place.call.indexOf('this.') === 0 ? place.call.slice(5) : place.call;
      var classId = this.cache.resolveShortName(opt_uri, text, written, position.line) || written;
      if ( ! this.index.classExists(classId) ) return null;
      var info = this.index.getPropertyInfo(classId, place.path[place.path.length - 1]);
      var values = info.isEnum ? info.enumValues :
        info.primitiveKind === 'boolean' && ! place.quote ? [ { name: 'true', ordinal: 0 }, { name: 'false', ordinal: 1 } ] : null;
      if ( ! values ) return null;

      var items = [];
      for ( var v = 0 ; v < values.length ; v++ ) {
        var val = values[v];
        var item = {
          label: val.name,
          kind: info.isEnum ? 13 : 12,
          detail: info.isEnum ? info.enumId + '.' + val.name + ( val.label ? ' — ' + val.label : '' ) : '',
          documentation: val.label || '',
          sortText: '!0_' + ( '0000' + val.ordinal ).slice(-4)
        };
        // An enum's name is a string.
        if ( info.isEnum && ! place.quote ) item.insertText = "'" + val.name + "'";
        items.push(item);
      }
      return { isIncomplete: false, items: items };
    },

    function getLibMemberItems_(dottedPrefix) {
      /**
       * Completion items for foam.LIB members. `dottedPrefix` is the segment
       * before the trailing dot — e.g. 'foam.Color' or 'foam.animation.Interp'.
       * Returns null when no matching LIB exists so callers can fall through.
       */
      var entry = this.index.getLibEntry(dottedPrefix);
      if ( ! entry ) return null;
      var items = [];
      var methods = entry.methods || [];
      for ( var i = 0 ; i < methods.length ; i++ ) {
        items.push({
          label: methods[i],
          kind: 2,
          detail: 'method — ' + dottedPrefix,
          sortText: '!' + methods[i]
        });
      }
      var consts = entry.constants || [];
      for ( var j = 0 ; j < consts.length ; j++ ) {
        items.push({
          label: consts[j],
          kind: 21,
          detail: 'constant — ' + dottedPrefix,
          sortText: '!' + consts[j]
        });
      }
      return { isIncomplete: false, items: items };
    },

    function getClassMemberItems(classId) {
      /** Get completion items for properties + methods + actions of a class (for typed variables). */
      var items = [];

      // Properties
      var props = this.index.getProperties(classId);
      for ( var i = 0 ; i < props.length ; i++ ) {
        var p = props[i];
        var typeName = p.cls_ && p.cls_.model_ ? p.cls_.model_.name : 'Property';
        items.push(this.tagDeprecated_({
          label: p.name,
          kind: 10,
          detail: typeName + ' — ' + classId,
          labelDetails: { detail: ': ' + typeName },
          documentation: p.documentation || '',
          sortText: '!' + p.name
        }, classId));
      }

      // Methods
      var methods = this.index.getMethods(classId);
      for ( var i = 0 ; i < methods.length ; i++ ) {
        var m = methods[i];
        var sig = this.analyzer.getMethodSignature(m);
        items.push({
          label: m.name,
          kind: 2,
          detail: sig,
          documentation: m.documentation || '',
          insertText: m.name + '()',
          sortText: '!1_' + m.name
        });
      }

      // Actions
      var actions = this.index.getActions(classId);
      for ( var i = 0 ; i < actions.length ; i++ ) {
        items.push({
          label: actions[i].name,
          kind: 2,
          detail: 'Action — ' + classId,
          documentation: actions[i].documentation || '',
          sortText: '!1_' + actions[i].name
        });
      }

      Array.prototype.push.apply(items, this.restItems_(classId));
      return { isIncomplete: false, items: items };
    },

    function restItems_(classId) {
      /**
       * A loaded class's constants and messages. A class FOAM did not load, as a test's
       * is, gets every member its files write.
       */
      var items = [], seen = new Set();
      var add = function(name, kind, detail) {
        if ( seen.has(name) ) return;
        seen.add(name);
        items.push({ label: name, kind: kind === 2 ? 2 : kind, detail: detail, insertText: kind === 2 ? name + '()' : name, sortText: '!2_' + name });
      };
      var cls = classId && this.index.classExists(classId) && this.index.getClass(classId);
      if ( cls ) {
        cls.getAxiomsByClass(foam.lang.Constant).forEach(function(a) { add(a.name, 21, 'constant'); });
        cls.getAxiomsByClass(foam.i18n.MessageAxiom).forEach(function(a) { add(a.name, 21, 'message'); });
        return items;
      }
      if ( ! classId ) return items;
      this.resolver.binder.world.sources(classId).forEach(function(from) {
        from.rows.forEach(function(r) {
          r.model.members.forEach(function(m) {
            if ( m.kind === 'requires' || m.kind === 'imports' || m.kind === 'classes' || m.kind === 'topics' ) return;
            var call = m.kind === 'methods' || m.kind === 'actions' || m.kind === 'listeners';
            add(m.name, call ? 2 : m.kind === 'properties' ? 10 : 21, from.id);
          });
        });
      });
      return items;
    },

    function getRequiredClassItems(classId) {
      /** Get completion items for a required class: enum values, create(), constants. */
      var items = [];

      // If it's an enum, suggest its ordinal values (primary usage)
      var enumValues = this.index.getEnumValues(classId);
      if ( enumValues && enumValues.length > 0 ) {
        for ( var i = 0 ; i < enumValues.length ; i++ ) {
          var v = enumValues[i];
          items.push({
            label: v.name,
            kind: 13, // EnumMember
            detail: classId + '.' + v.name + ( v.label ? ' — ' + v.label : '' ),
            documentation: v.label || '',
            sortText: '!0_' + ('0000' + v.ordinal).slice(-4)
          });
        }
        return { isIncomplete: false, items: items };
      }

      // create() — primary action on a required class
      var props = this.index.getOwnProperties(classId);
      var propNames = props.slice(0, 5).map(function(p) { return p.name; }).join(', ');
      items.push({
        label: 'create',
        kind: 2,
        detail: classId + '.create({})',
        documentation: { kind: 'markdown', value: '```foam\n' + classId + '.create()\n```\nCreate a new instance.' + ( propNames ? '\n\nProperties: `' + propNames + '`...' : '' ) },
        insertText: 'create({\n  $0\n})',
        insertTextFormat: 2,
        sortText: '!0_create'
      });

      // Static property constants: CLASS_NAME.PROPERTY_NAME
      for ( var i = 0 ; i < props.length ; i++ ) {
        var p = props[i];
        var constName = p.name.replace(/([A-Z])/g, '_$1').toUpperCase();
        var typeName = p.cls_ && p.cls_.model_ ? p.cls_.model_.name : 'Property';
        items.push({
          label: constName,
          kind: 21,
          detail: typeName + ' axiom',
          documentation: p.documentation || '',
          sortText: '!1_' + constName
        });
      }

      // getAxiomByName, isInstance, isSubClass — common static methods
      var staticMethods = ['isInstance', 'isSubClass', 'getAxiomByName', 'getAxiomsByClass'];
      for ( var i = 0 ; i < staticMethods.length ; i++ ) {
        items.push({
          label: staticMethods[i],
          kind: 2,
          detail: 'static method',
          insertText: staticMethods[i] + '($0)',
          insertTextFormat: 2,
          sortText: '!2_' + staticMethods[i]
        });
      }

      return { isIncomplete: false, items: items };
    },

    function getClassPropertyItems(classId) {
      /** Get completion items for all properties of a class (for .create({})). */
      var props = this.index.getProperties(classId);
      var items = [];
      for ( var i = 0 ; i < props.length ; i++ ) {
        var p = props[i];
        var typeName = p.cls_ && p.cls_.model_ ? p.cls_.model_.name : 'Property';
        items.push(this.tagDeprecated_({
          label: p.name,
          kind: 10,
          detail: typeName + ' — ' + classId,
          labelDetails: { detail: ': ' + typeName },
          documentation: p.documentation || '',
          insertText: p.name + ': ',
          sortText: '!' + p.name,
          preselect: i === 0
        }, classId));
      }
      return { isIncomplete: false, items: items };
    }
  ]
});
