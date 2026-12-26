/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'SemanticTokenHandler',

  documentation: 'Semantic tokens for the names the binders place, u2 calls and css.',

  requires: [
    'foam.parse.lsp.FoamIndex',
    'foam.parse.lsp.FileModelCache',
    'foam.parse.lsp.NameResolver'
  ],

  constants: {
    // server.js advertises both lists as the semanticTokens legend, so a
    // token's type and modifier bits are positions in these arrays.
    TOKEN_TYPES: ['type', 'class', 'variable', 'keyword', 'string', 'comment', 'number', 'operator', 'method'],
    // The u2 modifiers are the intents of FoamClassGrammar.U2_BUILDER_CALLS.
    // `permissioned` marks a `this.<property>` whose property needs a
    // permission to be read, written or listed (FoamIndex.isPermissioned).
    TOKEN_MODIFIERS: ['declaration', 'readonly', 'u2Pair', 'u2Content', 'u2Styling', 'u2Reactive', 'permissioned']
  },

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
      name: 'featureConfig',
      documentation: 'Optional feature-toggle config from src/FeatureConfig ' +
        '(server.js wires it). Plain Node object, not an FObject, so no `class:` ' +
        'here — same convention as DiagnosticsHandler.featureConfig. Null means ' +
        '"every flag on", so a handler created bare in tests still emits u2 tokens.'
    }
  ],

  methods: [
    function featureOn_(flag) {
      /** True when `flag` is enabled, or when no featureConfig is wired at all. */
      return ! this.featureConfig || this.featureConfig.enabled(flag);
    },

    function handle(text, opt_uri) {
      /** Returns encoded semantic tokens array for the file. */
      var self = this;
      return this.resolver.binder.world.request(function() { return self.tokens_(text, opt_uri); });
    },

    function tokens_(text, opt_uri) {
      var models = this.cache.getModels(opt_uri || '', text);
      var tokens = [];

      var lineOffsets = [0];
      for ( var i = 0 ; i < text.length ; i++ ) if ( text[i] === '\n' ) lineOffsets.push(i + 1);
      var add = function(offset, length, type, modifiers) {
        var lo = 0, hi = lineOffsets.length - 1;
        while ( lo < hi ) {
          var mid = ( lo + hi + 1 ) >> 1;
          if ( lineOffsets[mid] <= offset ) lo = mid; else hi = mid - 1;
        }
        tokens.push({ line: lo, char: offset - lineOffsets[lo], length: length, type: type, modifiers: modifiers });
      };
      if ( models.length ) {
        this.collectNameTokens_(text, opt_uri || '', models, add);
        this.collectJavaTokens_(text, opt_uri || '', add);
      }
      for ( var i = 0 ; i < models.length ; i++ ) this.collectCSSTokens_(text, models[i], tokens);
      if ( this.featureOn_('semanticTokens.u2') ) tokens = this.addU2Tokens_(text, tokens);

      // F1: drop non-comment tokens that fall inside comment / documentation
      // spans. Comment-as-comment coloring (token type 5) is preserved. Spans
      // come from the grammar (no regex).
      tokens = this.filterNonCodeTokens_(text, tokens);

      // Sort by position (line, then character)
      tokens.sort(function(a, b) {
        return a.line !== b.line ? a.line - b.line : a.char - b.char;
      });

      // Encode as relative deltas per LSP spec
      return this.encodeTokens_(tokens);
    },

    function collectNameTokens_(text, uri, models, add) {
      /**
       * Tokens for the names the binder can place: class (type 0), property or variable (2),
       * method (8). An import and a variable's use are readonly. A property that needs a
       * permission is marked, so the editor shows `this.created` apart from `this.firstName`.
       */
      var binder     = this.resolver.binder;
      var markLocked = this.featureOn_('semanticTokens.permissions');
      var lockedBit  = 1 << this.TOKEN_MODIFIERS.indexOf('permissioned');
      var requires   = Object.assign.apply(Object, [ Object.create(null) ].concat(models.map(this.cache.buildRequiresMap.bind(this.cache))));
      var rows;
      try { rows = binder.occurrences(text, require('../uri').uriToPath(uri)); }
      catch ( e ) {
        // A file nested too deep for the parser.
        require('../logError').logLspError('cannot bind ' + uri, e);
        return;
      }
      for ( var i = 0 ; i < rows.length ; i++ ) {
        var row = rows[i];
        if ( row.local ) {
          add(row.start, row.end - row.start, 2, row.declaration ? 1 : 2);
          continue;
        }
        var s = row.symbol;
        // Where `this` is not placed, requires: still says what `this.X` is.
        if ( row.why && requires[s.member] && /(this|self)\.$/.test(text.slice(row.start - 5, row.start)) ) {
          add(row.start, row.end - row.start, 0, 0);
          continue;
        }
        if ( ! s.id ) continue;
        if ( ! s.member ) {
          add(row.start, row.end - row.start, 0, 0);
          continue;
        }
        var cls   = this.index.classExists(s.id) && this.index.getClass(s.id);
        var axiom = cls && cls.getAxiomByName(s.member);
        var m     = binder.world.member(s.id, s.member);
        var kind  = m.state === 'yes' ? m.kind :
          axiom && ( foam.lang.Property.isInstance(axiom) ? 'properties' : foam.lang.Method.isInstance(axiom) && 'methods' );
        if ( ! kind ) continue;
        // FOO_BAR is the action object, not a call of it; GROUP_BY is a method of that name.
        var method = /^(methods|listeners)$/.test(kind) || kind === 'actions' && ! /^[A-Z][A-Z0-9_]*$/.test(s.member);
        var locked = markLocked && kind === 'properties' && axiom && this.index.isPermissioned(axiom);
        add(row.start, row.end - row.start,
          method ? 8 : kind === 'requires' || kind === 'classes' ? 0 : 2,
          kind === 'imports' ? 2 : locked ? lockedBit : 0);
      }
    },

    function collectJavaTokens_(text, uri, add) {
      var type = { class: 0, variable: 2, keyword: 3, string: 4, comment: 5, number: 6, method: 8 };
      var spans;
      try { spans = this.resolver.javaBinder.spans(text, require('../uri').uriToPath(uri)); }
      catch ( e ) {
        require('../logError').logLspError('cannot bind the Java of ' + uri, e);
        return;
      }
      spans.forEach(function(s) {
        // Clients without multilineTokenSupport drop a token that crosses a line.
        var from = s.start;
        text.slice(s.start, s.end).split('\n').forEach(function(line) {
          if ( line.length ) add(from, line.length, type[s.kind], 0);
          from += line.length + 1;
        });
      });
    },

    function addU2Tokens_(text, tokens) {
      /**
       * u2 builder calls in u2 view code are hard to skim: `start()` and
       * `end()` read like any other call, so where a child element opens and
       * closes is lost among the `add()`s. Each call the grammar finds
       * (FoamClassGrammar.collectU2Calls) becomes a method token whose
       * modifier names its intent, so `.start(` and `.end(` share u2Pair
       * while `.add(` gets u2Content and `.dynamic(` u2Reactive. A `this.start`
       * that collectNameTokens_ already marked as a plain method gives way
       * to the u2 token, since two tokens on one span are invalid.
       */
      var grammar = this.index.getGrammar && this.index.getGrammar();
      if ( ! grammar ) return tokens;
      var calls = grammar.collectU2Calls(text);
      if ( ! calls.length ) return tokens;
      var taken = {};
      for ( var i = 0 ; i < calls.length ; i++ ) taken[calls[i].line + ':' + calls[i].col] = true;
      var out = tokens.filter(function(t) { return ! taken[t.line + ':' + t.char]; });
      for ( var i = 0 ; i < calls.length ; i++ ) {
        var c = calls[i];
        out.push({ line: c.line, char: c.col, length: c.endPos - c.startPos,
          type: this.TOKEN_TYPES.indexOf('method'),
          modifiers: 1 << this.TOKEN_MODIFIERS.indexOf(c.intent) });
      }
      return out;
    },

    function collectCSSTokens_(text, model, tokens) {
      /**
       * Full CSS syntax highlighting inside css: backtick blocks.
       *
       * Token types: 0=type, 1=class, 2=variable, 3=keyword, 4=string,
       * 5=comment, 6=number, 7=operator, 8=method
       *
       * Highlights:
       * - $tokenName        → variable (2)
       * - <<, <<name, ^, ^name → type (0)
       * - CSS property names → keyword (3)
       * - CSS values         → string (4)
       * - Numbers with units → number (6)
       * - Hex colors         → number (6)
       * - Comments           → comment (5)
       * - !important         → operator (7)
       * - Selectors (.class) → class (1)
       */
      var cssStr = model.css;
      if ( ! cssStr || typeof cssStr !== 'string' ) return;

      var grammar  = this.index.getGrammar && this.index.getGrammar();
      var block    = grammar && grammar.cssBlockFor(text, model);
      if ( ! block ) return;
      var cssIndex = block.startPos;

      // Pre-compute line offsets
      var lineOffsets = [0];
      for ( var i = 0 ; i < text.length ; i++ ) {
        if ( text[i] === '\n' ) lineOffsets.push(i + 1);
      }

      function addToken(offset, length, type) {
        var lo = 0, hi = lineOffsets.length - 1;
        while ( lo < hi ) {
          var mid = (lo + hi + 1) >> 1;
          if ( lineOffsets[mid] <= offset ) lo = mid; else hi = mid - 1;
        }
        tokens.push({ line: lo, char: offset - lineOffsets[lo], length: length, type: type, modifiers: 0 });
      }

      var base = cssIndex;
      var match;

      // Comments: /* ... */
      var commentRegex = /\/\*[\s\S]*?\*\//g;
      while ( ( match = commentRegex.exec(cssStr) ) !== null ) {
        addToken(base + match.index, match[0].length, 5);
      }

      // $tokenName references (FOAM CSS tokens)
      var tokenVarPattern = /\$([a-zA-Z_][\w-]*)/g;
      while ( ( match = tokenVarPattern.exec(cssStr) ) !== null ) {
        addToken(base + match.index, match[0].length, 2);
      }

      // ^, ^name, << and <<name selectors (FOAM myClass shorthand)
      var myClassPattern = /(?:<<|\^)([a-zA-Z][\w-]*)?/g;
      while ( ( match = myClassPattern.exec(cssStr) ) !== null ) {
        addToken(base + match.index, match[0].length, 0);
      }

      // .className selectors
      var classSelectorPattern = /\.([a-zA-Z][\w-]*)/g;
      while ( ( match = classSelectorPattern.exec(cssStr) ) !== null ) {
        // Skip if inside a $token (e.g., don't match the dot in numbers like 0.8rem)
        if ( match.index > 0 && /\d/.test(cssStr[match.index - 1]) ) continue;
        addToken(base + match.index, match[0].length, 1);
      }

      // CSS property declarations: property-name: value;
      // Match "  property-name:" at the start of lines (indented)
      var propRegex = /^[ \t]+([\w-]+)\s*:/gm;
      while ( ( match = propRegex.exec(cssStr) ) !== null ) {
        var propName = match[1];
        var propStart = match.index + match[0].indexOf(propName);
        addToken(base + propStart, propName.length, 3);

        // Find the value between : and ; on this line
        var afterColon = match.index + match[0].length;
        var semiPos = cssStr.indexOf(';', afterColon);
        if ( semiPos === -1 ) continue;
        var valueStr = cssStr.substring(afterColon, semiPos).trim();
        if ( ! valueStr ) continue;

        // Skip values that are purely $tokenName (already highlighted as variable)
        if ( /^\$[\w-]+$/.test(valueStr) ) continue;
        // Skip values that contain $tokenName mixed with other text (e.g., "1px solid $borderLight")
        // — highlight the non-token parts only

        // Numbers with units: 8px, 1rem, 0.8rem, 100%, 1.5em
        var numUnitRegex = /(\d+\.?\d*)(px|em|rem|%|vh|vw|vmin|vmax|pt|ch|s|ms|deg|fr)?/g;
        var numMatch;
        var valueStart = cssStr.indexOf(valueStr, afterColon);
        while ( ( numMatch = numUnitRegex.exec(valueStr) ) !== null ) {
          addToken(base + valueStart + numMatch.index, numMatch[0].length, 6);
        }

        // Hex colors: #FFF, #FFFFFF, #0A4AC6
        var hexRegex = /#[0-9a-fA-F]{3,8}/g;
        var hexMatch;
        while ( ( hexMatch = hexRegex.exec(valueStr) ) !== null ) {
          addToken(base + valueStart + hexMatch.index, hexMatch[0].length, 6);
        }

        // CSS keyword values (common ones)
        var cssValueKeywords = /\b(none|auto|inherit|initial|unset|revert|flex|grid|block|inline|inline-block|inline-flex|contents|table|column|row|wrap|nowrap|center|start|end|stretch|space-between|space-around|space-evenly|baseline|normal|bold|bolder|lighter|italic|underline|solid|dashed|dotted|double|hidden|visible|scroll|relative|absolute|fixed|sticky|static|pointer|not-allowed|default|text|move|grab|grabbing|crosshair|help|wait|collapse|separate|transparent|currentColor|ease|ease-in|ease-out|ease-in-out|linear|forwards|backwards|both|infinite|alternate|running|paused|uppercase|lowercase|capitalize|nowrap|pre|pre-wrap|pre-line|break-word|break-all|keep-all|ellipsis|clip|cover|contain|fill|border-box|content-box|padding-box)\b/g;
        var kwMatch;
        while ( ( kwMatch = cssValueKeywords.exec(valueStr) ) !== null ) {
          // Skip if this is part of a $token
          var absPos = valueStart + kwMatch.index;
          if ( absPos > 0 && cssStr[absPos - 1] === '$' ) continue;
          addToken(base + absPos, kwMatch[0].length, 4);
        }
      }

      // !important
      var importantRegex = /!important/g;
      while ( ( match = importantRegex.exec(cssStr) ) !== null ) {
        addToken(base + match.index, match[0].length, 7);
      }
    },

    function encodeTokens_(tokens) {
      /**
       * Encode tokens as flat array of relative deltas per LSP spec:
       * [deltaLine, deltaStartChar, length, tokenType, tokenModifiers]
       */
      var data = [];
      var prevLine = 0;
      var prevChar = 0;
      for ( var i = 0 ; i < tokens.length ; i++ ) {
        var t = tokens[i];
        var deltaLine = t.line - prevLine;
        var deltaChar = deltaLine === 0 ? t.char - prevChar : t.char;
        data.push(deltaLine, deltaChar, t.length, t.type, t.modifiers);
        prevLine = t.line;
        prevChar = t.char;
      }
      return { data: data };
    },

    function filterNonCodeTokens_(text, tokens) {
      /** Remove non-comment tokens (type !== 5) whose offset lands in a
       *  comment or documentation-value span. Grammar-driven detection. */
      var grammar = this.index.getGrammar && this.index.getGrammar();
      if ( ! grammar || ! grammar.collectRanges ) return tokens;
      var ranges = grammar.collectRanges(text);
      var spans = ranges.comment.concat(ranges.documentation);
      if ( spans.length === 0 ) return tokens;
      var lineOffsets = [0];
      for ( var i = 0 ; i < text.length ; i++ ) if ( text[i] === '\n' ) lineOffsets.push(i + 1);
      var out = [];
      for ( var t = 0 ; t < tokens.length ; t++ ) {
        var tok = tokens[t];
        if ( tok.type === 5 ) { out.push(tok); continue; }   // keep comment tokens
        var off = ( lineOffsets[tok.line] || 0 ) + tok.char;
        var inSpan = false;
        for ( var s = 0 ; s < spans.length ; s++ ) {
          if ( off >= spans[s].startPos && off < spans[s].endPos ) { inSpan = true; break; }
        }
        if ( ! inSpan ) out.push(tok);
      }
      return out;
    }
  ]
});
