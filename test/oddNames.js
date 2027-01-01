/**
 * @license
 * Copyright 2027 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Names that every plain object answers for, as `constructor`. A map keyed by a name from
// source must not take Object's own member for an entry, so each handler is asked about a
// file with such a name and about the same file with a made-up name: the answers must match.
// A file that extends such a name is saved too. A map made with `{}` on the way to one of
// these answers fails here; Object.create(null) or a Map does not.

var h = require('./_harness');
var test = h.test, section = h.section, index = h.index, cache = h.cache;

// [ name, made-up name of its length and shape ]. `toString` and `hasOwnProperty` are
// methods of FObject too, so they have real answers.
var NAMES = [ [ 'constructor', 'zqxkvbnmwrt' ], [ 'valueOf', 'zqxkvbn' ], [ '__proto__', '__zqxkv__' ] ];

var FILES = {
  'use.js': function(n) { return `foam.CLASS({
  package: 'odd.t',
  name: 'A',
  extends: '${n}',
  requires: [ 'foam.u2.${n}', '${n}' ],
  implements: [ '${n}' ],
  mixins: [ 'foam.${n}' ],
  methods: [
    function f() { this.${n}; this.${n}.create({ ${n}: 1 }); foam.${n}; var ${n} = 1; return ${n}.x; }
  ]
});
`; },
  'declare.js': function(n) { return `foam.CLASS({
  package: 'odd.t',
  name: '${n}',
  imports: [ '${n}' ],
  exports: [ '${n} as q' ],
  constants: { ${n}: 2 },
  properties: [
    { class: 'String', name: '${n}' },
    { class: '${n}', name: 'k' },
    { class: 'Int', name: 'p', expression: function(${n}) { return ${n}; } }
  ],
  messages: [ { name: '${n}', message: 'hi' } ],
  actions: [ { name: '${n}', code: function() {} } ]
});
foam.ENUM({ package: 'odd.t', name: 'E', values: [ { name: '${n}', label: 'x' } ] });
`; },
  'java.js': function(n) { return `foam.CLASS({
  package: 'odd.t',
  name: 'D',
  javaImports: [ 'foam.dao.${n}' ],
  methods: [
    { name: 'm', type: '${n}', args: '${n} a, String ${n}', javaCode: \`
      ${n} b = null; a.${n}(); this.${n}(); String c = ${n};
    \` }
  ]
});
`; },
  'users.jrl': function(n) { return `p({"class":"foam.core.auth.User","id":1,"${n}":"x","email":"${n}"})
p({"class":"${n}","id":"${n}"})
`; }
};

function make(name) { return foam.parse.lsp.handlers[name].create({ index: index, cache: cache }); }

// Completion and workspace symbols match a part of the name, so those answers do differ.
var jrl = make('JrlHandler'), at = {}, whole = {};
[ 'HoverHandler', 'DefinitionHandler', 'DocumentHighlightHandler', 'ImplementationHandler', 'SignatureHelpHandler', 'TypeDefinitionHandler' ].forEach(function(name) {
  var handler = make(name);
  at[name] = function(text, p, uri) { return handler.handle(text, p, uri); };
});
[ 'CallHierarchyHandler', 'TypeHierarchyHandler', 'RenameHandler' ].forEach(function(name) {
  var handler = make(name);
  at[name] = function(text, p, uri) { return handler.prepare(text, p, uri); };
});
[ 'DiagnosticsHandler', 'SemanticTokensHandler', 'CodeLensHandler', 'SymbolHandler' ].forEach(function(name) {
  var handler = { DiagnosticsHandler: h.diagHandler, SemanticTokensHandler: h.semanticHandler }[name] || make(name);
  whole[name] = function(text, uri) { return handler.handle(text, uri); };
});

async function answer(f) {
  try { return String(JSON.stringify(await f())); }
  catch ( e ) { return 'threw ' + e.message; }
}

section('Names that Object answers for');

// Saved as it is typed: the class extends the name, then a real class, then is gone.
NAMES.forEach(function([ odd ]) {
  var index = foam.parse.lsp.FoamIndex.create(), file = '/odd/Saved.js', keys = function() { var all = []; for ( var k in {} ) all.push(k); return all.join(); };
  var save = function(text) { index.reregisterModels(cache.parseFileModels(text), file); };
  var write = function(parent) { return `foam.CLASS({ package: 'odd.t', name: 'Saved', extends: '${parent}', properties: [ { class: 'odd.${odd}', name: 'a' }, { class: 'Int', name: 'b' } ] });`; };
  var logged = [], error = console.error, after, fixed;
  console.error = function(text) { if ( /odd\b|refinements from/.test(text) ) logged.push(String(text).split('\n')[0]); else error.apply(console, arguments); };
  try {
    save(write(odd));
    after = keys();
    save(write('foam.lang.FObject').replace(/\{ class: 'odd[^}]*\}, /, ''));
    var cls = index.getClass('odd.t.Saved');
    fixed = !! ( cls && cls.getAxiomByName('b') );
    save('');
  } catch ( e ) { logged.push('threw ' + e.message); }
  finally {
    console.error = error;
    for ( var k in {} ) delete Object.prototype[k];
  }
  test(after === '' && fixed && ! index.latestModel_('odd.t.Saved') && ! logged.length,
    'a saved class that extends ' + odd + ' is registered once it extends a real class (got ' + [ after, fixed, logged.join(' | ') ].join(' / ') + ')');
});

module.exports = { done: (async function() {
  for ( var [ odd, plain ] of NAMES ) {
    var differ = [], asked = 0;
    var compare = async function(what, ask) {
      var a = await answer(function() { return ask(odd); }), b = await answer(function() { return ask(plain); });
      asked++;
      if ( a !== b.split(plain).join(odd) ) differ.push(what + ': ' + a.slice(0, 120) + ' / ' + b.slice(0, 120));
    };
    for ( var file of Object.keys(FILES) ) {
      var write = FILES[file], uri = 'file:///odd/' + file, journal = file.endsWith('.jrl');
      var wholes = journal ? { jrlDiagnostics: jrl.handleDiagnostics.bind(jrl), jrlTokens: jrl.handleSemanticTokens.bind(jrl) } : whole;
      var ats    = journal ? { jrlHover: jrl.handleHover.bind(jrl), jrlDefinition: jrl.handleDefinition.bind(jrl) } : at;
      for ( let name of Object.keys(wholes) ) await compare(name + ' ' + file, function(n) { return wholes[name](write(n), uri); });
      var lines = write(odd).split('\n');
      for ( let line = 0 ; line < lines.length ; line++ ) {
        for ( let c = lines[line].indexOf(odd) ; c !== -1 ; c = lines[line].indexOf(odd, c + 1) ) {
          for ( let name of Object.keys(ats) ) {
            await compare(name + ' ' + file + ':' + ( line + 1 ), function(n) { return ats[name](write(n), { line: line, character: c + 2 }, uri); });
          }
        }
      }
    }
    for ( let name of [ 'getFilePath', 'getClassLine', 'getFileFlags', 'getLibEntry', 'getLibFilePath', 'getRefinements', 'symbolInfo_',
                        'getJrlUsages', 'getJavaOnlySupertypeRefs', 'getDirectSubtypes', 'latestModel_' ] ) {
      await compare(name, function(n) { return index[name](n); });
    }
    test(asked > 150 && ! differ.length, 'a class, member or key named ' + odd + ' is answered as any other name (' + asked + ' questions, ' + differ.length +
      ' differ' + ( differ.length ? ': ' + differ.slice(0, 5).join(' | ') : '' ) + ')');
  }
})() };
