/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'SignatureHelpHandler',

  documentation: 'Parameter hints for method calls inside FOAM model files. Triggered by `(` or `,`.',

  requires: [
    'foam.parse.lsp.CursorAnalyzer',
    'foam.parse.lsp.NameResolver'
  ],

  properties: [
    { name: 'index' },
    { name: 'cache' },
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
    }
  ],

  methods: [
    function handle(text, position, opt_uri) {
      var offset   = this.analyzer.positionToOffset(text, position);
      var blockCtx = this.analyzer.getBacktickBlockContext(text, position);
      var java     = blockCtx && blockCtx.blockKey !== 'css';
      var start    = java ? blockCtx.blockOffset : 0;
      if ( ! blockCtx ) {
        // Java in a one-line string: javaCode: 'return getDelegate().put_(x, obj);'
        var quoted = /\bjava\w*\s*:\s*(['"])((?:\\.|(?!\1)[^\\\n])*)$/.exec(text.substring(text.lastIndexOf('\n', offset - 1) + 1, offset));
        if ( quoted ) { java = true; start = offset - quoted[2].length; }
      }
      var code     = java ? this.analyzer.blankJava(text.substring(start, offset)) : this.analyzer.blankCode(text.substring(0, offset));

      var call = this.openCall_(code);
      if ( ! call ) return null;
      var methodName = call.name;

      var at = this.analyzer.offsetToPosition(text, start + call.at);
      var name = this.resolver.at(text, at, opt_uri);
      var classId = name && name.member === methodName ? name.id : null;
      var guess = classId ? name.guess : null;
      // A view builder chain (`this.start().addClass(`) stays an Element.
      if ( ! classId && ! java && /(^|\.)(start|startContext|end|tag|add|addClass|enableClass|style|attrs|E)\(/.test(this.analyzer.receiverBefore(code, call.at) || '') ) {
        classId = 'foam.u2.Element';
        guess = 'the chain is taken to build an Element';
      }
      if ( ! classId ) return null;

      var methods = this.index.getMethods(classId);
      var method = null;
      for ( var i = 0 ; i < methods.length ; i++ ) {
        if ( methods[i].name === methodName ) { method = methods[i]; break; }
      }
      if ( ! method ) return null;

      var params = [];
      if ( method.args && method.args.length > 0 ) {
        for ( var i = 0 ; i < method.args.length ; i++ ) {
          var a = method.args[i];
          params.push({
            label:         a.name,
            documentation: a.type ? 'Type: ' + a.type : ''
          });
        }
      } else if ( method.code ) {
        var match = method.code.toString().match(/function\s*\w*\s*\(([^)]*)\)/);
        if ( match && match[1].trim() ) {
          var paramNames = match[1].split(',').map(function(p) { return p.trim(); });
          for ( var i = 0 ; i < paramNames.length ; i++ ) {
            params.push({ label: paramNames[i] });
          }
        }
      }

      if ( params.length === 0 ) return null;

      var sig         = methodName + '(' + params.map(function(p) { return p.label; }).join(', ') + ')';
      return {
        signatures: [{
          label:         sig,
          documentation: ( guess ? 'Guess: ' + guess + '.\n\n' : '' ) + ( method.documentation || '' ),
          parameters:    params
        }],
        activeSignature: 0,
        activeParameter: Math.min(call.commas, params.length - 1)
      };
    },

    function openCall_(code) {
      /**
       * The innermost call still open at the end of blankCode() output, as
       * { name, at, commas }, or null. A callback's body is not an argument.
       */
      var keywords = [ 'if', 'for', 'while', 'switch', 'catch', 'function', 'return' ];
      var depth = 0, commas = 0;
      for ( var i = code.length - 1 ; i >= 0 ; i-- ) {
        var c = code[i];
        if ( c === ')' || c === ']' || c === '}' ) depth++;
        else if ( c === ',' && ! depth ) commas++;
        else if ( c === '(' || c === '[' || c === '{' ) {
          if ( depth ) { depth--; continue; }
          var before = code.substring(Math.max(0, i - 200), i);
          if ( c === '{' && /(\)|=>)\s*$/.test(before) ) return null;
          if ( c === '(' ) {
            var m = before.match(/([A-Za-z_$][\w$]*)\s*$/);
            if ( m && keywords.indexOf(m[1]) === -1 && ! /\bfunction\s+[\w$]+\s*$/.test(before) ) {
              return { name: m[1], at: i - m[0].length, commas: commas };
            }
          }
          commas = 0;
        }
      }
      return null;
    }
  ]
});
