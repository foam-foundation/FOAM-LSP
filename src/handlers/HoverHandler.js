/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// textDocument/hover for .js and .java. Names come from NameResolver: a name it is unsure
// of says nothing, or says it is a guess.
//
// A property type carries its of: target, except the primitive of: an array class already
// implies. deprecated: adds a "Deprecated." line and a permission flag a "Needs
// permission." line (FoamIndex.deprecationLine, permissionLine).

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'HoverHandler',

  requires: [
    'foam.parse.lsp.AxiomCatalog',
    'foam.parse.lsp.FoamIndex',
    'foam.parse.lsp.FileModelCache',
    'foam.parse.lsp.CursorAnalyzer',
    'foam.parse.lsp.NameResolver'
  ],

  constants: {
    JAVA_X_METHODS_: {
      get:            { sig: 'Object get(String key)',     doc: 'Look up a service or value in the context by key.\n\nCommon keys: `"userDAO"`, `"subject"`, `"auth"`, `"emailMessageDAO"`' },
      put:            { sig: 'X put(String key, Object value)', doc: 'Create a new sub-context with an additional key-value binding.' },
      createSubContext: { sig: 'X createSubContext(Map values)', doc: 'Create a sub-context with multiple key-value bindings.' }
    }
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
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.CSSTokenResolver',
      name: 'cssTokenResolver'
    },
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.AxiomCatalog',
      name: 'axiomCatalog',
      factory: function() { return this.AxiomCatalog.create(); }
    }
  ],

  methods: [
    function handle(text, position, opt_uri) {
      // A .java file is no FOAM class file, and every name in it is Java's.
      var isJava = /\.java$/.test(opt_uri || '');
      if ( ! isJava && this.fileClassifier.classify(opt_uri || '', text) !== 'class' ) return null;

      var word = this.analyzer.getDottedWordAtPosition(text, position);
      if ( ! word ) return null;

      // F1: suppress hover inside comments and documentation values. The
      // documentation KEY sits before its value span, so axiom-key hover is unaffected.
      if ( ! isJava && this.offsetInRanges_(this.analyzer.positionToOffset(text, position),
             require('../../lib/read/outline').quietSpans(text)) ) {
        return null;
      }

      var name = this.resolver.at(text, position, opt_uri);
      if ( isJava || name && name.java ) return name ? this.javaHover_(name, text, position) : null;

      // Inside a string literal, only the WHOLE string may be a reference. A
      // sub-word of a label like 'Reset Password' must not resolve to a type
      // (e.g. foam.lang.Password) — that is data, not a code reference.
      var strContent = this.analyzer.getEnclosingStringContent(text, position);
      if ( strContent !== null && word !== strContent.trim() ) return null;

      // Hovering a class's own `name:` value shows that class (info +
      // relationships) — same result as hovering a reference to it elsewhere.
      // Gated on the `name:` line + a match against the model's own name so a
      // property or variable sharing the name never false-triggers.
      var selfLine = ( text.split('\n')[position.line] || '' );
      if ( /^\s*name\s*:/.test(selfLine) ) {
        var selfModel = this.cache.getModelAt(opt_uri || '', text, position.line);
        var selfSeg = this.analyzer.getSegmentAtPosition(text, position);
        if ( selfModel && selfSeg && selfSeg === selfModel.name ) {
          var selfHover = this.buildClassHover(this.cache.getClassId(selfModel));
          if ( selfHover ) return selfHover;
        }
      }

      // Axiom key hover: cursor on `requires:`, `properties:`, `messages:`,
      // `sections:`, `searchColumns:`, etc. — show the description from
      // AxiomCatalog (single source of truth shared with completion).
      var axiomKeyHover = this.axiomKeyHover_(text, position);
      if ( axiomKeyHover ) return axiomKeyHover;

      // Try CSS block hover — $tokens and ^myClass references
      var cssHover = this.cssBlockHover_(text, position, opt_uri);
      if ( cssHover ) return cssHover;

      // Guard: if cursor is inside any backtick block (css/javaCode/…) and the
      // block-specific hover above returned nothing, DON'T fall through to
      // class-body property lookup — a property name happening to match a CSS
      // selector or Java identifier is a coincidence, not a reference.
      var blockCtx = this.analyzer.getBacktickBlockContext(text, position);
      if ( blockCtx ) return null;

      // What is left is what the binders say the name is.
      if ( ! name ) return null;
      if ( ! name.rules ) return this.nameHover_(name, text, position);

      // Try as class ID (full path like foam.lang.FObject)
      if ( this.index.classExists(word) ) {
        return this.buildClassHover(word);
      }

      // foam.LIB references — foam.Color, foam.Color.adjustAlpha, etc.
      // Runs after class lookup so a class ID that shares a name with a LIB
      // refinement prefers the class.
      var libHover = this.buildLibHover_(word);
      if ( libHover ) return libHover;

      // Try as property type (short name like String, FObjectProperty)
      var propTypes = this.index.getPropertyTypes();
      for ( var i = 0 ; i < propTypes.length ; i++ ) {
        if ( propTypes[i].name === word ) {
          return this.buildClassHover(propTypes[i].id);
        }
      }

      // Try as short name from requires via model
      var segment = this.analyzer.getSegmentAtPosition(text, position);
      var resolved = segment && this.resolveFromModel_(text, position, segment, opt_uri);
      if ( resolved ) return this.buildClassHover(resolved);

      return name.member ? this.nameHover_(name, text, position) : null;
    },

    function resolveFromModel_(text, position, shortName, opt_uri) {
      /** Resolve a short name from model.requires using FileModelCache. */
      var model = this.cache.getModelAt(opt_uri || '', text, position.line);
      if ( ! model ) return null;
      var requiresMap = this.cache.buildRequiresMap(model);
      return requiresMap[shortName] || null;
    },

    function offsetInRanges_(off, ranges) {
      /** True when `off` falls inside any [startPos, endPos) span. */
      for ( var i = 0 ; i < ranges.length ; i++ ) {
        if ( off >= ranges[i].startPos && off < ranges[i].endPos ) return true;
      }
      return false;
    },

    function axiomKeyHover_(text, position) {
      /**
       * Hover on an axiom key like `requires:`, `properties:`, `javaCode:`,
       * etc. Pulls the description from AxiomCatalog. The same key (e.g.,
       * `javaCode`) appears in multiple scopes (top-level, property,
       * method-object) — we use the surrounding container to pick the
       * RIGHT scope so the hover description matches what the key
       * actually does at that position.
       *
       * Detection: cursor must sit on an identifier immediately followed
       * by `:` (allowing whitespace). This guards against matching the
       * same word used as a value or inside a string.
       */
      var segment = this.analyzer.getSegmentAtPosition(text, position);
      if ( ! segment ) return null;

      var lines = text.split('\n');
      var line = lines[position.line] || '';
      var afterCursor = line.substring(position.character);
      if ( ! /^[A-Za-z0-9_$]*\s*:/.test(afterCursor) ) return null;
      // `a ? b.value : c` is no key.
      if ( /\.\s*[\w$]*$/.test(line.substring(0, position.character)) ) return null;

      // Determine scope from surrounding container. Inner-object scopes
      // (methodKey/actionKey/etc.) take precedence so a `javaCode:` key
      // inside a method object reports as method-level, not class-level.
      var scope = this.detectKeyScope_(text, position);
      var hint = scope ? this.axiomCatalog.getHint(scope, segment) : '';
      if ( ! hint ) hint = this.axiomCatalog.findHint(segment);
      if ( ! hint ) return null;

      var md = '**' + segment + '** — ' + hint;
      return { contents: { kind: 'markdown', value: md } };
    },

    function detectKeyScope_(text, position) {
      /**
       * Walk backwards from `position` and find the nearest enclosing
       * `<axiomKey>: [` array opener. Inner-object containers are
       * `<axiom>: [ { ... } ]` shape — so we need to step OUT of the
       * inner `{` first, then OUT of the array's `[`, and finally
       * inspect the key word that precedes the `[`.
       *
       * Returns 'methodKey' / 'actionKey' / 'sectionKey' / 'messageKey'
       * / 'valueKey' / 'listenerKey' for the recognized inner scopes,
       * 'propKey' inside a property object, or 'topKey' as the default.
       * A foam.RELATIONSHIP's `sourceProperty: { ... }` / `targetProperty:
       * { ... }` is a property object too, though no `properties: [` holds
       * it: relationshipPropertyAt says when the innermost `{` opens one.
       *
       * String / comment bodies are skipped so cursors inside javaCode
       * blocks don't false-match brackets in the code.
       */
      var scopeMap = {
        methods:    'methodKey',
        actions:    'actionKey',
        sections:   'sectionKey',
        messages:   'messageKey',
        values:     'valueKey',
        listeners:  'listenerKey',
        properties: 'propKey'
      };
      var offset = this.analyzer.positionToOffset(text, position);
      var rel = require('../../lib/read/outline').relationshipPropertyAt(text, offset);

      // A `//` comment with a quote or a bracket in it must not be read.
      text = this.analyzer.blankCode(text);

      // Walk back skipping strings. Track [ and { depth
      // separately so we can step out of the inner `{` and then look
      // for an enclosing `[`. The first unmatched `[` we cross is the
      // axiom-array opener; check the preceding key word.
      var braceDepth = 0;
      var bracketDepth = 0;
      for ( var i = offset - 1 ; i >= 0 ; i-- ) {
        var ch = text[i];
        // Skip backwards through string literals.
        if ( ch === "'" || ch === '"' || ch === '`' ) {
          var q = ch;
          for ( i-- ; i >= 0 ; i-- ) {
            if ( text[i] === q && text[i - 1] !== '\\' ) { i--; break; }
          }
          continue;
        }
        if ( ch === '}' ) braceDepth++;
        else if ( ch === '{' ) {
          if ( braceDepth > 0 ) { braceDepth--; continue; }
          if ( rel && rel.startPos === i ) return 'propKey';
          // Stepped out of the innermost `{`. Keep walking — we want
          // the enclosing `[` if there is one.
          continue;
        }
        else if ( ch === ']' ) bracketDepth++;
        else if ( ch === '[' ) {
          if ( bracketDepth > 0 ) { bracketDepth--; continue; }
          // Found the array opener. Look back for `<key>:`.
          var j = i - 1;
          while ( j >= 0 && /\s/.test(text[j]) ) j--;
          if ( j >= 0 && text[j] === ':' ) {
            j--;
            while ( j >= 0 && /\s/.test(text[j]) ) j--;
            var nameEnd = j + 1;
            while ( j >= 0 && /[A-Za-z0-9_$]/.test(text[j]) ) j--;
            var name = text.substring(j + 1, nameEnd);
            if ( name && scopeMap.hasOwnProperty(name) ) return scopeMap[name];
          }
          // Array isn't one we know about — treat as top-level for now.
          return 'topKey';
        }
      }
      return 'topKey';
    },

    function javaHover_(name, text, position) {
      var hover = ! name.unknown && this.nameHover_(name, text, position);
      if ( hover ) return hover;
      // x is always the FOAM context, which no file writes these for.
      var lines = text.split('\n'), line = lines[position.line] || '';
      var word = this.analyzer.getSegmentAtPosition(text, position);
      var context = name.id === 'foam.lang.X' ||
        /\bx\s*\.\s*$/.test(line.substring(0, line.lastIndexOf(word, position.character)));
      var x = context && this.JAVA_X_METHODS_.hasOwnProperty(word) && this.JAVA_X_METHODS_[word];
      return x ? { contents: { kind: 'markdown', value: '```java\n' + x.sig + '\n```\n*foam.lang.X*\n\n' + x.doc } } : null;
    },

    function nameHover_(name, text, position) {
      /** The hover of a NameResolver answer: a class, or a member of one. */
      var hover = ! name.id ? null : name.member ? this.memberHover_(name, text, position) : this.buildClassHover(name.id);
      if ( hover && name.guess ) hover.contents.value += '\n\n*Guess: ' + name.guess + '.*';
      return hover;
    },

    function memberHover_(name, text, position) {
      var id = name.id, member = name.member;
      // `x$` is the slot of x, unless a member is named `x$` itself.
      if ( member.length > 1 && member.endsWith('$') && this.index.getWorld().member(id, member).state !== 'yes' &&
           ! this.index.getMethods(id).some(function(m) { return m.name === member; }) ) member = member.slice(0, -1);
      var markdown = function(value) { return { contents: { kind: 'markdown', value: value } }; };
      var line = text.split('\n')[position.line] || '';
      var word = this.analyzer.getSegmentAtPosition(text, position) || member;
      var at = line.lastIndexOf(word, position.character);

      var method = this.index.getMethods(id).find(function(m) { return m.name === member; });

      // Java names a property by its getter and setter.
      var accessor = name.java && ! method && /^(get|set)([A-Z]\w*)$/.exec(word);
      var property = accessor && word === member ? accessor[2].charAt(0).toLowerCase() + accessor[2].slice(1) : member;
      var javaType = accessor && this.index.getPropertyJavaType(id, property);
      if ( javaType ) {
        // A Builder's setter returns the Builder.
        var returns = accessor[1] === 'set' && name.builder && name.builder() ? id + '.Builder' : 'void';
        var sig = accessor[1] === 'get' ? javaType + ' get' + accessor[2] + '()' : returns + ' set' + accessor[2] + '(' + javaType + ' val)';
        var what = ( accessor[1] === 'get' ? 'Getter' : 'Setter' ) + ' for `' + property + '`';
        var before = line.substring(0, at);
        if ( /\.\s*$/.test(before) && ! /\bthis\s*\.\s*$/.test(before) )
          return markdown('```java\n' + sig + '\n```\n*' + id + '*\n\n' + what);
        return markdown(( accessor[1] === 'get' ? '**' + javaType + '** get' + accessor[2] + '()' : '**' + returns + '** set' + accessor[2] + '(' + javaType + ' val)' ) +
          '\n\n' + what + ' on `' + id + '`');
      }

      var values = /^[A-Z][A-Z0-9_]*$/.test(member) ? this.index.getEnumValues(id) : [];
      for ( var i = 0 ; i < values.length ; i++ ) {
        if ( values[i].name !== member ) continue;
        var md = '**' + id + '.' + member + '**\n\nEnum value (ordinal: ' + values[i].ordinal + ')';
        if ( values[i].label ) md += '\n\nLabel: ' + values[i].label;
        return markdown(md);
      }

      var propDoc = this.index.getPropertyDoc(id, member);
      if ( propDoc ) return markdown(propDoc);

      if ( method ) {
        var md = this.buildMethodHover_(method, id);
        var retType = ! name.java && this.index.getMethodReturnType(id, member);
        if ( retType ) md += '\n\n**Returns:** `' + retType + '`';
        return markdown(md);
      }

      if ( name.java ) {
        var jm = this.index.getJavaMethods(id).find(function(m) { return m.name === member; });
        if ( jm ) return markdown('```java\n' + jm.sig + '\n```\n*' + id + '* (Java)\n\n' + (jm.doc || ''));
      }

      var msg = this.index.findMessage(id, member);
      if ( msg ) {
        var mmd = '**' + msg.name + '** — message\n\n```\n' + (msg.message || '') + '\n```\n';
        if ( msg.definerId && msg.definerId !== id ) mmd += '\n*Defined on `' + msg.definerId + '`.*';
        return markdown(mmd);
      }

      if ( member === 'create' ) return this.buildCreateHover_(id);

      // A Java field FOAM knows nothing about: the class of what it holds.
      var type = name.type && ! /^\s*\(/.test(line.substring(at + word.length)) && name.type();
      return type ? this.buildClassHover(type) : null;
    },

    function cssBlockHover_(text, position, opt_uri) {
      /**
       * Hover inside CSS template blocks — uses shared block detection
       * and CSS context analysis.
       */
      if ( ! this.cssTokenResolver ) return null;

      var blockCtx = this.analyzer.getBacktickBlockContext(text, position);
      if ( ! blockCtx || blockCtx.blockKey !== 'css' ) return null;

      var lines = text.split('\n');
      var line = lines[position.line] || '';
      var cssCtx = this.analyzer.getCSSContext(line, position.character);
      if ( ! cssCtx || ! cssCtx.partial ) return null;

      // Get the full word (including text after cursor) for exact matching.
      // Extend left to catch a leading `$`, `^` or `<<`, which aren't in the
      // CSS word-char set but are part of the token/selector semantics.
      var wordStart = cssCtx.replaceRange.start;
      var wordEnd   = cssCtx.replaceRange.end;
      var lead      = line.substring(wordStart - 2, wordStart) === '<<' ? '<<' :
                      wordStart > 0 ? line.charAt(wordStart - 1) : '';
      if ( lead !== '$' && lead !== '^' && lead !== '<<' ) lead = '';
      var fullWord  = lead + line.substring(wordStart, wordEnd);

      // $tokenName — resolve via CSSTokenResolver
      if ( fullWord.charAt(0) === '$' ) {
        var tokenName = fullWord.substring(1);
        var md = this.cssTokenResolver.buildHoverContent(tokenName);
        if ( md ) return { contents: { kind: 'markdown', value: md } };
      }

      // ^name or <<name — FOAM myClass shorthand. This is a CSS selector, NOT
      // a reference to the class property of the same name — always takes
      // precedence over property-doc lookup to prevent false hovers.
      if ( lead === '^' || lead === '<<' ) {
        var suffix = fullWord.substring(lead.length);
        var model = this.cache.getModelAt(opt_uri || '', text, position.line);
        var pkg = model && model.package ? model.package.replace(/\./g, '-') : '';
        var cls = model && model.name || '';
        var expanded = '.' + pkg + ( pkg ? '-' : '' ) + cls + ( suffix ? '-' + suffix : '' );
        var md = '**`' + lead + suffix + '`** — FOAM CSS scope selector\n\n' +
                 'Expands to `' + expanded + '` (scoped to this class\'s DOM).\n\n' +
                 '*Not a reference to the `' + suffix + '` property.*';
        return { contents: { kind: 'markdown', value: md } };
      }

      return null;
    },

    function formatDocumentation_(doc) {
      /**
       * Format FOAM documentation for markdown rendering.
       * - Dedents common leading indentation
       * - Preserves blank lines as paragraph breaks
       * - Indented lines (deeper than baseline) become list items with
       *   trailing markdown hard-breaks (two spaces) so they stay on
       *   their own line in the rendered hover
       */
      if ( ! doc ) return '';
      var lines = doc.split('\n');

      // Trim leading/trailing blank lines
      while ( lines.length && ! lines[0].trim() ) lines.shift();
      while ( lines.length && ! lines[lines.length - 1].trim() ) lines.pop();
      if ( ! lines.length ) return '';

      // Find minimum indent across non-empty lines
      var minIndent = Infinity;
      for ( var i = 0 ; i < lines.length ; i++ ) {
        if ( ! lines[i].trim() ) continue;
        var leading = lines[i].match(/^(\s*)/)[1].length;
        if ( leading < minIndent ) minIndent = leading;
      }
      if ( minIndent === Infinity ) minIndent = 0;

      // Dedent and detect indented/structured lines
      var out = [];
      for ( var i = 0 ; i < lines.length ; i++ ) {
        var line = lines[i].substring(minIndent);
        var trimmed = line.trim();
        if ( ! trimmed ) {
          out.push('');  // paragraph break
          continue;
        }
        // Indented lines (e.g. "  START — ..." or "  - item") get a hard break
        // so they don't collapse with the next prose line
        var hasExtraIndent = /^\s/.test(line);
        out.push(hasExtraIndent ? line + '  ' : line);
      }

      return out.join('\n');
    },

    function buildLibHover_(word) {
      /**
       * Hover for a foam.LIB reference. Matches the longest LIB prefix and
       * surfaces LIB name + member name (methods/constants).
       */
      if ( ! word || word.indexOf('.') === -1 ) return null;
      var parts = word.split('.');
      var libName = null;
      for ( var k = parts.length ; k >= 2 ; k-- ) {
        var candidate = parts.slice(0, k).join('.');
        if ( this.index.getLibEntry(candidate) ) { libName = candidate; break; }
      }
      if ( ! libName ) return null;

      var entry = this.index.getLibEntry(libName);
      var tail = word.substring(libName.length + 1);
      var md = '```foam\nfoam.LIB ' + libName + '\n```\n';
      if ( ! tail ) {
        var methods = entry.methods || [];
        var consts = entry.constants || [];
        if ( methods.length ) md += '\n**Methods:** ' + methods.join(', ') + '\n';
        if ( consts.length )  md += '\n**Constants:** ' + consts.join(', ') + '\n';
        md += '\n*Defined in `' + (entry.path || 'unknown') + '`.*';
        return { contents: { kind: 'markdown', value: md } };
      }
      var member = tail.split('.')[0];
      var isMethod = (entry.methods || []).indexOf(member) !== -1;
      var isConst  = (entry.constants || []).indexOf(member) !== -1;
      if ( ! isMethod && ! isConst ) return null;
      md += '\n**' + (isMethod ? 'method' : 'constant') + '** `' + libName + '.' + member + '`\n';
      md += '\n*Defined in `' + (entry.path || 'unknown') + '`.*';
      return { contents: { kind: 'markdown', value: md } };
    },

    function buildDeclaredHover(classId, memberName) {
      /** The hover of a class FOAM did not load, or of a member of it, from its files; null for none. */
      var found = this.index.declaredClass(classId);
      if ( ! found ) return null;
      var row = found.row, md;
      if ( memberName ) {
        var m = this.index.getWorld().member(classId, memberName);
        if ( m.state !== 'yes' ) return null;
        md = '```foam\n' + m.owner + '.' + m.name + '\n```\n*' + m.kind +
          ( m.propClass || m.typeName || m.of ? ' · ' + ( m.propClass || m.typeName || m.of ) : '' ) + '*\n';
        if ( m.args ) md += '\n(' + m.args.map(function(a) { return ( a.type + ' ' + a.name ).trim(); }).join(', ') + ')\n';
      } else {
        var sig = [];
        if ( row.ext ) sig.push('extends ' + row.ext);
        if ( row.impl ) sig.push('implements ' + row.impl.join(', '));
        md = '```foam\n' + classId + '\n```\n' + ( sig.length ? '*' + sig.join(' · ') + '*\n' : '' );
        [ [ 'p', 'Properties' ], [ 'm', 'Methods' ], [ 'a', 'Actions' ], [ 'v', 'Values' ] ].forEach(function(k) {
          if ( row[k[0]] ) md += '\n**' + k[1] + '**: ' + row[k[0]].map(function(e) { return '`' + e[0] + '`'; }).join(', ') + '\n';
        });
      }
      md += '\n*Not loaded in this server: read from its file.*';
      return { contents: { kind: 'markdown', value: md } };
    },

    function buildClassHover(classId) {
      var cls = this.index.getClass(classId);
      // Some ids, such as a relationship, stand for an object and not a class.
      if ( ! cls ) return this.buildDeclaredHover(classId);
      if ( ! cls.getOwnAxiomsByClass ) return null;
      var m = cls.model_;

      var md = '';

      // 1. Header — class id, one-line signature with extends/implements.
      //    Kept tight; multi-line only when needed, never wraps awkwardly.
      var header = m.id;
      var sigParts = [];
      if ( m.extends && m.extends !== 'FObject' ) sigParts.push('extends ' + m.extends);
      if ( m.implements && m.implements.length > 0 ) {
        var ifaces = m.implements.map(function(i) { return typeof i === 'string' ? i : i.path; });
        sigParts.push('implements ' + ifaces.join(', '));
      }
      md += '```foam\n' + header + '\n```\n';
      if ( sigParts.length > 0 ) {
        md += '*' + sigParts.join(' · ') + '*\n';
      }
      var dep = this.index.getDeprecation(classId);
      if ( dep ) md += '\n' + this.index.deprecationLine(dep) + '\n';

      // 2. Documentation — quoted block.
      if ( m.documentation ) {
        var formatted = this.formatDocumentation_(m.documentation);
        md += '\n> ' + formatted.split('\n').join('\n> ') + '\n';
      }

      // 3. Own properties — table with conditional Description column,
      //    framework-internal `_`-suffixed props hidden.
      var ownProps = this.filterUserFacing_(this.index.getOwnProperties(classId));
      if ( ownProps.length > 0 ) {
        md += '\n**Properties** (' + ownProps.length + ')\n\n';
        var hasDocs = ownProps.some(function(p) { return p.documentation; });
        if ( hasDocs ) {
          md += '| Property | Type | Description |\n|:--|:--|:--|\n';
          for ( var i = 0 ; i < ownProps.length ; i++ ) {
            var p = ownProps[i];
            md += '| `' + p.name + '` | ' + this.propTypeName_(p) + ' | ' +
              this.briefDoc_(p.documentation) + ' |\n';
          }
        } else {
          md += '| Property | Type |\n|:--|:--|\n';
          for ( var i = 0 ; i < ownProps.length ; i++ ) {
            var p = ownProps[i];
            md += '| `' + p.name + '` | ' + this.propTypeName_(p) + ' |\n';
          }
        }
      }

      // 4. Own methods — one line with signatures (up to 8), overflow summarized.
      var ownMethods = this.index.getOwnMethods ? this.index.getOwnMethods(classId) : [];
      if ( ownMethods && ownMethods.length > 0 ) {
        md += '\n**Methods** (' + ownMethods.length + ')\n\n';
        var show = ownMethods.slice(0, 8).map(function(mt) {
          return '`' + mt.name + '()`';
        });
        md += show.join(' · ');
        if ( ownMethods.length > 8 ) md += ' *+' + (ownMethods.length - 8) + ' more*';
        md += '\n';
      }

      // 5. Inherited — single-line summary per ancestor instead of dumping names.
      var inherited = this.index.getInheritedProperties(classId);
      if ( inherited && inherited.length > 0 ) {
        md += '\n**Inherited**\n\n';
        for ( var g = 0 ; g < inherited.length ; g++ ) {
          var group = inherited[g];
          var visibleProps = this.filterUserFacing_(group.properties);
          md += '- `' + group.className + '` — ' + visibleProps.length + ' properties\n';
        }
      }

      // 6. Relationships — to / from this class (foam.dao.Relationship axioms),
      //    grouped by direction. The model name and cardinality go in backticks
      //    so `*:*` renders literally instead of being eaten as markdown italics.
      var rels = this.index.getRelationships ? this.index.getRelationships(classId) : [];
      if ( rels && rels.length > 0 ) {
        var outs = rels.filter(function(x) { return x.dir === 'out'; });
        var ins  = rels.filter(function(x) { return x.dir === 'in'; });
        md += '\n**Relationships**\n\n';
        if ( outs.length > 0 ) {
          md += '*Outgoing*\n';
          for ( var o = 0 ; o < outs.length ; o++ ) {
            var oShort = outs[o].other ? outs[o].other.split('.').pop() : '?';
            md += '- `' + outs[o].name + '` → `' + oShort + '` `' + outs[o].card + '`\n';
          }
        }
        if ( ins.length > 0 ) {
          md += ( outs.length > 0 ? '\n' : '' ) + '*Incoming*\n';
          for ( var n = 0 ; n < ins.length ; n++ ) {
            var iShort = ins[n].other ? ins[n].other.split('.').pop() : '?';
            md += '- `' + ins[n].name + '` ← `' + iShort + '`\n';
          }
        }
      }

      return { contents: { kind: 'markdown', value: md } };
    },

    function filterUserFacing_(props) {
      /** Hide framework-internal props (trailing underscore) from hover. */
      if ( ! props ) return [];
      var out = [];
      for ( var i = 0 ; i < props.length ; i++ ) {
        var n = props[i].name;
        if ( n && n.charAt(n.length - 1) === '_' ) continue;
        out.push(props[i]);
      }
      return out;
    },

    function propTypeName_(p) {
      /**
       * Short, readable property type name, carrying the `of:` target when the
       * property has one: `Enum<ButtonStyle>`, `FObjectProperty<Glyph>`,
       * `Reference<User>`.
       *
       * The bare class name alone is the one thing about such a property
       * nobody needs told — every enum property reads `Enum`, and which enum
       * it is was the actual question. Rendered inside a code span because
       * `<Name>` in a markdown table cell is read as an HTML tag and dropped.
       */
      // `of`-resolution lives on FoamIndex (`ofName_`) — shared with
      // `getPropertyDoc`'s single-property hover path (#5406 follow-up) so
      // there is one implementation, not two that can drift apart.
      var name = p.cls_ && p.cls_.model_ ? p.cls_.model_.name : 'Property';
      var of   = this.index.ofName_(p);
      return '`' + ( of ? name + '<' + of + '>' : name ) + '`';
    },

    function briefDoc_(doc) {
      /** First line of doc, trimmed to 60 chars, markdown-safe. */
      if ( ! doc ) return '';
      var first = doc.split('\n')[0].trim();
      if ( first.length > 60 ) first = first.substring(0, 57) + '…';
      return first.replace(/\|/g, '\\|');
    },

    function buildCreateHover_(resolved) {
      /** Hovering on 'create' shows what is being created. */
      var cls = this.index.getClass(resolved);
      if ( ! cls ) return null;
      var md = '```foam\n' + resolved + '.create()\n```\n';
      var props = this.index.getOwnProperties(resolved);
      if ( props.length > 0 ) {
        md += '| Property | Type |\n';
        md += '|:--|:--|\n';
        for ( var i = 0 ; i < Math.min(props.length, 12) ; i++ ) {
          var p = props[i];
          var typeName = p.cls_ && p.cls_.model_ ? p.cls_.model_.name : 'Property';
          md += '| `' + p.name + '` | ' + typeName + ' |\n';
        }
        if ( props.length > 12 ) md += '| *... +' + (props.length - 12) + ' more* | |\n';
      }
      return { contents: { kind: 'markdown', value: md } };
    },

    function buildMethodHover_(method, classId) {
      /**
       * Build markdown hover for a method with signature, documentation,
       * and (where inferrable) the concrete return type. The return type
       * is computed by FoamIndex.getMethodReturnType which parses the
       * method body for `return this.X.create(...)` etc. and falls back to
       * the declared `type:` axiom — so we don't emit both lines here;
       * that single line is appended by the caller in handle() to avoid
       * duplication for paths that don't want it.
       */
      var sig = this.analyzer.getMethodSignature(method);
      var md = '```javascript\n' + sig + '\n```\n';
      md += '*' + classId + '*\n';
      if ( method.documentation ) md += '\n' + method.documentation + '\n';
      return md;
    }
  ]
});
