/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The top-level types a .java file declares, and the class names it writes short, read
// from its text alone:
//
//   javaTypes(text) -> { types: [ { id, kind: 'class'|'interface'|'enum'|'record', line (1-based),
//                                   extends: [ names ], implements: [ names ],
//                                   wild: [ packages imported whole, `import a.b.*` ] } ],
//                        names: [ capitalised names in its code that no import and no
//                                 declaration of the file explains ] }
//
// A class that only exists in Java has no FOAM model, so neither the registry nor the
// eval in lib/facts.js knows it. This scan serves both: the worktree CLI and
// FoamIndex.getJavaOnlyClasses. It scans foam3's 430 files in 25 to 60 ms, where
// JavaParser's grammar took 2.6 s for 501 files (and has no `record`).
// A supertype is written in full when an import names it, else as in the file. Such a
// name, and each of `names`, is a class of the file's own package or of one in `wild`
// (or java.lang's): only an index of all classes can tell which (WorktreeIndex.resolve).
// Member classes and methods are not read.

var scan = require('./jsScan').scan;

// A brace, or a declaration's keyword and name. `Foo.class` has no name after it.
var BRACE_OR_TYPE = /[{}]|\b(class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/g;
var SHORT = /(?<![\w$.])[A-Z][\w$]*/g;
var NAMES = '\\s+([\\w.$]+(?:\\s*,\\s*[\\w.$]+)*)';

// The text with its comments and strings as spaces, so every offset still holds.
function codeOnly(text) {
  var found = scan(text), out = '', at = 0;
  found.comments.concat(found.strings).sort(function(a, b) { return a[0] - b[0]; }).forEach(function(span) {
    out += text.slice(at, span[0]) + ' '.repeat(span[1] - span[0]);
    at = span[1];
  });
  return out + text.slice(at);
}

// The names in one clause of a type's header, generics left out:
// `<T extends Comparable<T>> extends Base<T> implements A, b.C` has [ 'Base' ] and [ 'A', 'b.C' ].
function namesIn(header, clause) {
  for ( var was ; was !== header ; ) { was = header; header = header.replace(/<[^<>]*>/g, ' '); }
  var m = new RegExp('\\b' + clause + NAMES).exec(header);
  return m ? m[1].split(/\s*,\s*/) : [];
}

function javaTypes(text) {
  var code = codeOnly(text), types = [], depth = 0, m;
  var pkg  = ( /^\s*package\s+([\w.$]+)\s*;/m.exec(code) || [] )[1];
  var imports = {}, declared = {}, wild = [];
  code.replace(/^\s*import\s+([\w.$]+)\s*;/gm, function(_, name) { imports[name.slice(name.lastIndexOf('.') + 1)] = name; });
  code.replace(/^\s*import\s+([\w.$]+)\.\*\s*;/gm, function(_, name) { wild.push(name); });
  BRACE_OR_TYPE.lastIndex = 0;
  while ( (m = BRACE_OR_TYPE.exec(code)) ) {
    if ( m[0] === '{' ) { depth++; continue; }
    if ( m[0] === '}' ) { depth--; continue; }
    declared[m[2]] = true;
    if ( depth !== 0 ) continue;
    var open   = code.indexOf('{', BRACE_OR_TYPE.lastIndex);
    var header = code.slice(BRACE_OR_TYPE.lastIndex, open === -1 ? code.length : open);
    var full   = function(name) { return imports[name] || name; };
    types.push({
      id:         ( pkg ? pkg + '.' : '' ) + m[2],
      kind:       m[1],
      line:       text.slice(0, m.index).split('\n').length,
      extends:    namesIn(header, 'extends').map(full),
      implements: namesIn(header, 'implements').map(full),
      wild:       wild
    });
  }
  var names = new Set(code.match(SHORT) || []);
  return { types: types, names: Array.from(names).filter(function(n) { return ! imports[n] && ! declared[n]; }) };
}

module.exports = javaTypes;
