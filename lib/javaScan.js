/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The tokens, types and declarations of Java text: a whole file or a javaCode block.
// No parser: a declaration is a type followed by a name, which holds for half-typed text
// too. An open bracket with no close reaches the end.
//
//   scan(text, classBody, escaped) -> { toks: [ { v, s, e, word } ], match, brace, paren,
//                   types: [ { name, at, open, close, kind, supers: [ [from, to] ], outer } ],
//                   decls: [ { name, at, kind, type: [from, to] | null, init, from, to, cls, args } ] }
//
// `classBody`: the text is the members of a class. `escaped`: it is the source of a JS
// string, and offsets are offsets in that source. A string token's v is '"'. `match` pairs brackets, `brace` and `paren` hold the
// innermost '{' and '(' around each token. A decl's from..to is where its name is in
// scope (tokens); kind is method, field, local, param or const; cls its type.

var TOKEN = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|("""[\s\S]*?(?:"""|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|([A-Za-z_$][\w$]*)|(\d[\w.]*)|(->|::)|\s+|[\s\S]/g;

var PRIMITIVES = /^(int|long|boolean|double|float|char|byte|short|void|var)$/;
var KEYWORDS = new Set(('if else for while do switch case return new throw throws try catch finally final static ' +
  'public private protected abstract synchronized instanceof break continue default this super null true false ' +
  'class extends implements import package interface enum volatile transient native yield assert').split(' '));
var MODIFIERS = /^(final|static|public|private|protected|abstract|synchronized|transient|volatile|native|default)$/;

// A template's source text as the string it stands for, with where each character was.
function cook(raw) {
  var text = '', at = [];
  for ( var i = 0 ; i < raw.length ; i++ ) {
    var c = raw[i], from = i;
    if ( c === '\\' && i + 1 < raw.length ) {
      c = raw[++i];
      if ( c === 'n' ) c = '\n'; else if ( c === 't' ) c = '\t'; else if ( c === 'r' ) c = '\r'; else if ( c === '\n' ) continue;
    }
    text += c;
    at.push(from);
  }
  at.push(raw.length);
  return { text: text, at: at };
}

function lex(text) {
  var toks = [], m;
  TOKEN.lastIndex = 0;
  while ( (m = TOKEN.exec(text)) ) {
    var v = m[0];
    if ( /^(\s|\/\/|\/\*)/.test(v) ) continue;
    toks.push({ v: m[1] ? '"' : v, s: m.index, e: m.index + v.length, word: !! m[2] });
  }
  return toks;
}

// The spans of the comments, as offsets in the source of a JS string.
function comments(source) {
  var cooked = cook(source), out = [], m;
  TOKEN.lastIndex = 0;
  while ( (m = TOKEN.exec(cooked.text)) ) {
    if ( /^\/[\/*]/.test(m[0]) ) out.push([ cooked.at[m.index], cooked.at[m.index + m[0].length - 1] + 1 ]);
  }
  return out;
}

// A word that names nothing: of the language, or a primitive type.
function reserved(v) { return KEYWORDS.has(v) || PRIMITIVES.test(v); }

function scan(source, classBody, escaped) {
  var cooked = escaped && cook(source), toks = lex(cooked ? cooked.text : source), n = toks.length;
  if ( cooked ) toks.forEach(function(t) { t.s = cooked.at[t.s]; t.e = cooked.at[t.e - 1] + 1; });
  var match = new Int32Array(n).fill(-1), brace = new Int32Array(n), paren = new Int32Array(n);
  var stack = [], braces = [], parens = [];
  for ( var i = 0 ; i < n ; i++ ) {
    brace[i] = braces.length ? braces[braces.length - 1] : -1;
    paren[i] = parens.length ? parens[parens.length - 1] : -1;
    var v = toks[i].v;
    if ( v === '{' || v === '(' || v === '[' ) {
      stack.push(i);
      if ( v === '{' ) braces.push(i); else if ( v === '(' ) parens.push(i);
    } else if ( v === '}' || v === ')' || v === ']' ) {
      var open = v === '}' ? '{' : v === ')' ? '(' : '[';
      var at = stack.length - 1;
      while ( at >= 0 && toks[stack[at]].v !== open ) at--;
      if ( at < 0 ) continue;
      // Brackets left open inside this pair end here.
      while ( stack.length > at + 1 ) match[stack.pop()] = i;
      var o = stack.pop();
      match[o] = i; match[i] = o;
      while ( braces.length && braces[braces.length - 1] >= o ) braces.pop();
      while ( parens.length && parens[parens.length - 1] >= o ) parens.pop();
    }
  }
  stack.forEach(function(o) { match[o] = n - 1; });

  var u = { toks: toks, match: match, brace: brace, paren: paren, types: [], decls: [], classBody: classBody };
  types(u);
  declarations(u);
  return u;
}

function word(t) { return t && t.word && ! KEYWORDS.has(t.v); }

// A '.' joined name starting at `i`: the index of its last word.
function chainEnd(toks, i) {
  while ( toks[i + 1] && toks[i + 1].v === '.' && toks[i + 2] && toks[i + 2].word ) i += 2;
  return i;
}

// The index of the '<' that the '>' at `i` closes, or -1.
function angleOpen(toks, i) {
  for ( var depth = 0 ; i >= 0 ; i-- ) {
    var v = toks[i].v;
    if ( v === '>' ) depth++;
    else if ( v === '<' && --depth === 0 ) return i;
    // What cannot stand between type arguments: `a <= 0 || a > b` is no generic type.
    else if ( ! toks[i].word && ! /^[.,?\[\]<]$/.test(v) ) break;
  }
  return -1;
}

// Where the value given at token `i` ends: at a ',' or ';' outside brackets and type arguments.
function valueEnd(toks, match, i) {
  for ( ; i < toks.length ; i++ ) {
    var v = toks[i].v;
    if ( v === '(' || v === '[' || v === '{' ) i = match[i];
    else if ( v === '<' ) {
      for ( var j = i + 1, depth = 1 ; depth && toks[j] && ( toks[j].word || /^[.,?\[\]<>]$/.test(toks[j].v) ) ; j++ ) {
        depth += toks[j].v === '<' ? 1 : toks[j].v === '>' ? -1 : 0;
      }
      if ( ! depth ) i = j - 1;
    }
    else if ( v === ';' || v === ',' || v === ')' || v === '}' ) return i;
  }
  return toks.length - 1;
}

// Where the type that ends at token `i` starts, or -1 when these tokens are no type.
function typeStart(toks, i) {
  // Type[] name and Type... name
  while ( i >= 1 && toks[i].v === ']' && toks[i - 1].v === '[' ) i -= 2;
  if ( i >= 2 && toks[i].v === '.' && toks[i - 1].v === '.' && toks[i - 2].v === '.' ) i -= 3;
  if ( i >= 0 && toks[i].v === '>' ) i = angleOpen(toks, i) - 1;
  if ( i < 0 || ! ( word(toks[i]) || PRIMITIVES.test(toks[i].v) ) ) return -1;
  while ( i >= 2 && toks[i - 1].v === '.' && toks[i - 2].word ) i -= 2;
  var before = toks[i - 1];
  if ( ! before ) return i;
  if ( /^[{};(,>|:)\]]$|^->$/.test(before.v) || before.v === 'instanceof' || MODIFIERS.test(before.v) ) return i;
  // @Annotation Type name
  return toks[i - 2] && toks[i - 2].v === '@' ? i : -1;
}

function types(u) {
  var toks = u.toks;
  var add = function(t) {
    var outer = null;
    u.types.forEach(function(o) { if ( o.open < t.open && t.open < o.close ) outer = o; });
    t.outer = outer;
    u.types.push(t);
  };
  for ( var i = 0 ; i < toks.length ; i++ ) {
    var v = toks[i].v;
    if ( ( v === 'class' || v === 'interface' || v === 'enum' || v === 'record' ) && word(toks[i + 1]) && ( ! i || toks[i - 1].v !== '.' ) ) {
      var supers = [], angle = 0, j = i + 2, listing = false;
      for ( ; j < toks.length && toks[j].v !== '{' ; j++ ) {
        if ( toks[j].v === '<' ) angle++;
        else if ( toks[j].v === '>' ) angle--;
        else if ( toks[j].v === 'extends' || toks[j].v === 'implements' ) listing = true;
        else if ( listing && ! angle && word(toks[j]) ) {
          var end = chainEnd(toks, j);
          supers.push([ j, end ]);
          j = end;
        }
      }
      if ( j < toks.length ) add({ name: toks[i + 1].v, at: i + 1, open: j, close: u.match[j], kind: v, supers: supers });
    } else if ( v === 'new' && word(toks[i + 1]) ) {
      // new Type(...) { ... }
      var last = chainEnd(toks, i + 1), k = last + 1;
      if ( toks[k] && toks[k].v === '<' ) { while ( k < toks.length && toks[k].v !== '(' ) k++; }
      if ( toks[k] && toks[k].v === '(' && toks[u.match[k] + 1] && toks[u.match[k] + 1].v === '{' ) {
        var body = u.match[k] + 1;
        add({ name: '', at: -1, open: body, close: u.match[body], kind: 'class', supers: [ [ i + 1, last ] ] });
      }
    }
  }
  // The walk meets an anonymous class at its `new`, so order by where the body opens.
  u.types.sort(function(a, b) { return a.open - b.open; });
  u.types.forEach(function(t) {
    t.outer = null;
    u.types.forEach(function(o) { if ( o !== t && o.open < t.open && t.open < o.close ) t.outer = o; });
  });
}

function declarations(u) {
  var toks = u.toks, match = u.match;
  var bodies = new Map(u.types.map(function(t) { return [ t.open, t ]; }));
  var ownerOf = function(i) {
    for ( var b = u.brace[i] ; b >= 0 ; b = u.brace[b] ) if ( bodies.has(b) ) return bodies.get(b);
    return null;
  };
  // Where a statement or lambda body that starts at token `i` ends.
  var endFrom = function(i) {
    if ( ! toks[i] ) return toks.length - 1;
    if ( toks[i].v === '{' ) return match[i];
    for ( ; i < toks.length ; i++ ) {
      var v = toks[i].v;
      if ( v === '(' || v === '[' || v === '{' ) i = match[i];
      else if ( v === ';' || v === ',' || v === ')' || v === '}' ) return i;
    }
    return toks.length - 1;
  };
  var add = function(d) { u.decls.push(d); };

  for ( var i = 0 ; i < toks.length ; i++ ) {
    if ( toks[i].v === '->' ) { lambda(u, i, add, endFrom); continue; }
    if ( ! word(toks[i]) || PRIMITIVES.test(toks[i].v) ) continue;
    var next = toks[i + 1] ? toks[i + 1].v : ';';
    var start = typeStart(toks, i - 1);
    if ( start < 0 ) continue;
    // `o instanceof Type name`: the name can be read on after the condition, to the end of the block.
    var before = toks[start - 1] && toks[start - 1].v === 'final' ? start - 2 : start - 1;
    if ( toks[before] && toks[before].v === 'instanceof' ) {
      add({ name: toks[i].v, at: i, kind: 'local', type: [ start, i - 1 ], cls: ownerOf(i), from: i,
        to: u.brace[i] < 0 ? toks.length : match[u.brace[i]] });
      continue;
    }
    if ( ! /^[=;,:)(]$/.test(next) || ( next === '=' && toks[i + 2] && toks[i + 2].v === '=' ) ) continue;
    var type = toks[start].v === 'var' ? null : [ start, i - 1 ];
    var inClass = u.brace[i] >= 0 && bodies.has(u.brace[i]);
    var cls = ownerOf(i), name = toks[i].v;
    // A block given as a class body has no brace around its members.
    var top = u.classBody && u.brace[i] < 0 && u.paren[i] < 0;
    if ( next === '(' ) {
      if ( ! inClass && ! top ) continue;
      var close = match[i + 1], count = close > i + 2 ? 1 : 0;
      for ( var c = i + 2 ; c < close ; c++ ) {
        var p = toks[c].v;
        if ( p === '(' || p === '[' || p === '{' ) c = match[c];
        else if ( p === '<' ) { for ( var a = 1 ; a && c < close ; ) { c++; a += toks[c].v === '<' ? 1 : toks[c].v === '>' ? -1 : 0; } }
        else if ( p === ',' ) count++;
      }
      add({ name: name, at: i, kind: 'method', type: type, cls: cls, from: 0, to: toks.length, args: count });
      continue;
    }
    var P = u.paren[i];
    if ( P >= 0 && P > u.brace[i] ) {
      // A parameter of a method, or of catch, for and try.
      var after = match[P] + 1;
      if ( toks[after] && toks[after].v === 'throws' ) while ( toks[after] && toks[after].v !== '{' && toks[after].v !== ';' ) after++;
      var d = { name: name, at: i, kind: 'param', type: type, cls: cls, from: i, to: endFrom(after) };
      if ( next === ':' ) d.init = [ i + 2, match[P] - 1 ], d.element = true;
      else if ( next === '=' ) d.init = [ i + 2, valueEnd(toks, match, i + 2) - 1 ];
      add(d);
      if ( toks[P - 1] && toks[P - 1].v === 'for' ) others(u, d, add);
      continue;
    }
    if ( next === ':' ) continue;
    var field = inClass || top;
    var one = { name: name, at: i, kind: field ? 'field' : 'local', type: type, cls: cls,
      from: field ? 0 : i, to: u.brace[i] < 0 ? toks.length : match[u.brace[i]],
      init: next === '=' ? [ i + 2, valueEnd(toks, match, i + 2) - 1 ] : null };
    add(one);
    others(u, one, add);
  }

  u.types.forEach(function(t) {
    if ( t.kind !== 'enum' ) return;
    for ( var i = t.open + 1 ; i < t.close && toks[i].v !== ';' ; i++ ) {
      if ( toks[i].v === '(' || toks[i].v === '{' ) { i = match[i]; continue; }
      if ( word(toks[i]) && toks[i - 1].v !== '@' ) add({ name: toks[i].v, at: i, kind: 'const', type: null, cls: t, from: 0, to: toks.length });
    }
  });
}

// `int i = 0, n;`: the names after the first have its type.
function others(u, first, add) {
  var toks = u.toks, at = first.init ? first.init[1] + 1 : first.at + 1;
  while ( toks[at] && toks[at].v === ',' && word(toks[at + 1]) && toks[at + 2] && /^[=;,]$/.test(toks[at + 2].v) ) {
    var name = at + 1, end = toks[at + 2].v === '=' ? valueEnd(toks, u.match, at + 3) : at + 2;
    add({ name: toks[name].v, at: name, kind: first.kind, type: first.type, cls: first.cls,
      from: first.kind === 'field' ? 0 : name, to: first.to,
      init: end > at + 2 ? [ at + 3, end - 1 ] : null });
    at = end;
  }
}

// `x ->` and `(a, b) ->`: a name with no written type still hides a field of its name.
function lambda(u, arrow, add, endFrom) {
  var toks = u.toks, end = endFrom(arrow + 1);
  var local = function(i) { add({ name: toks[i].v, at: i, kind: 'local', type: null, cls: null, from: i, to: end }); };
  // `case A, B ->` is a label of a switch, not a lambda.
  for ( var k = arrow - 1 ; k >= 0 && ( toks[k].word || /^([-.,"]|\d.*)$/.test(toks[k].v) ) ; k-- ) {
    if ( toks[k].v === 'case' ) return;
  }
  if ( word(toks[arrow - 1]) ) {
    if ( typeStart(toks, arrow - 2) < 0 ) local(arrow - 1);
  } else if ( toks[arrow - 1] && toks[arrow - 1].v === ')' && u.match[arrow - 1] >= 0 ) {
    for ( var i = u.match[arrow - 1] + 1 ; i < arrow - 1 ; i++ ) {
      if ( word(toks[i]) && /^[(,]$/.test(toks[i - 1].v) && /^[,)]$/.test(toks[i + 1].v) ) local(i);
    }
  }
}

module.exports = { scan: scan, chainEnd: chainEnd, angleOpen: angleOpen, word: word, comments: comments, reserved: reserved };
