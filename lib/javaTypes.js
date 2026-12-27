/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The types a .java file declares, the supertypes they name, and the class names the file
// writes short, read from its text alone:
//
//   javaTypes(text) -> { package,
//                        wild:   [ packages imported whole, `import a.b.*` ],
//                        types:  [ { id, kind: 'class'|'interface'|'enum'|'record', line,
//                                    extends: [ names ], implements: [ names ] } ],
//                        members: [ { id, kind, line } ], the types declared inside one
//                        supers: [ { of: the id of the type that names it, a member class
//                                    too ('a.b.Outer.Inner'), ofLine, ofKind: its line and kind,
//                                    clause: 'extends'|'implements',
//                                    name, written: the name as in the file, line, col } ],
//                        names:  [ capitalised names in its code that no import and no
//                                  declaration of the file explains ] }
//
// `types` has the top-level types only, `members` the rest. A line and a col are 1-based.
// A class that only exists in Java has no FOAM model, so neither the registry nor the
// tree lib/read makes of a .js file has it. This scan serves both: the worktree CLI, and FoamIndex's
// getJavaOnlyClasses and getJavaOnlySupertypeRefs. It scans foam3's 430 files in 25 to
// 60 ms, where JavaParser's grammar took 2.6 s for 501 files (and has no `record`).
// A supertype's name is in full when an import names it (or its outer class), else as
// in the file. Such a
// name, and each of `names`, is a class of the file's own package or of one in `wild`
// (or java.lang's): only an index of all classes can tell which (WorktreeIndex.resolve,
// FoamIndex.resolveJavaOnlyRefs_). Methods are not read.
//
// The CLI shows these with kind JAVA CLASS and so on; a class that also has a model keeps
// the model's place, though what its java extends still counts as a subtype link.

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

// The names in one clause of a type's header and their offsets in it, generics left out:
// `<T extends Comparable<T>> extends Base<T> implements A, b.C` has Base, and A and b.C.
function namesIn(header, clause) {
  for ( var was ; was !== header ; ) {
    was = header;
    header = header.replace(/<[^<>]*>/g, function(generics) { return ' '.repeat(generics.length); });
  }
  var m = new RegExp('\\b' + clause + NAMES).exec(header);
  if ( ! m ) return [];
  var start = m.index + m[0].length - m[1].length;
  return Array.from(m[1].matchAll(/[\w.$]+/g), function(n) { return { written: n[0], at: start + n.index }; });
}

function javaTypes(text) {
  var code = codeOnly(text), types = [], members = [], supers = [], m;
  var open = [], next = '';   // for each open brace, the name of the type whose body it is, or ''
  var pkg  = ( /^\s*package\s+([\w.$]+)\s*;/m.exec(code) || [] )[1];
  var imports = Object.create(null), declared = Object.create(null), wild = [];
  code.replace(/^\s*import\s+([\w.$]+)\s*;/gm, function(_, name) { imports[name.slice(name.lastIndexOf('.') + 1)] = name; });
  code.replace(/^\s*import\s+([\w.$]+)\.\*\s*;/gm, function(_, name) { wild.push(name); });
  function lineAt(offset) { return text.slice(0, offset).split('\n').length; }

  // Adds one clause of a type's header, which starts at `from`, to `supers`; answers its names.
  function addSupers(id, type, clause, header, from) {
    return namesIn(header, clause).map(function(n) {
      var at = from + n.at, outer = n.written.split('.')[0];
      var name = imports[outer] ? imports[outer] + n.written.slice(outer.length) : n.written;
      supers.push({ of: id, ofLine: type.line, ofKind: type.kind, clause: clause, name: name, written: n.written, line: lineAt(at), col: at - text.lastIndexOf('\n', at - 1) });
      return name;
    });
  }

  BRACE_OR_TYPE.lastIndex = 0;
  while ( (m = BRACE_OR_TYPE.exec(code)) ) {
    if ( m[0] === '{' ) { open.push(next); next = ''; continue; }
    if ( m[0] === '}' ) { open.pop(); continue; }
    next = m[2];
    declared[next] = true;
    var from   = BRACE_OR_TYPE.lastIndex, body = code.indexOf('{', from);
    var header = code.slice(from, body === -1 ? code.length : body);
    var id     = [ pkg ].concat(open, next).filter(Boolean).join('.');
    var type   = { id: id, kind: m[1], line: lineAt(m.index) };
    type.extends    = addSupers(id, type, 'extends', header, from);
    type.implements = addSupers(id, type, 'implements', header, from);
    ( open.length ? members : types ).push(type);
  }
  var names = new Set(code.match(SHORT) || []);
  return {
    package: pkg, wild: wild, types: types, members: members, supers: supers,
    names: Array.from(names).filter(function(n) { return ! imports[n] && ! declared[n]; })
  };
}

module.exports = javaTypes;
