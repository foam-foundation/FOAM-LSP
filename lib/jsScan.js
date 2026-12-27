/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Where the comments, the strings and the regex literals of a JS, Java or journal file are,
// as [start, end) pairs, so a class id written in a comment is not counted as a
// reference. Strings, template literals and regex literals are skipped whole, so a
// `//` inside one is not a comment; a `"""` block (a journal or Java text block)
// is one string.
// (FileClassifier.firstSignificantCall_ does the same walk inside the booted LSP, where it also
// needs the foam parser; this one runs with no FOAM loaded.)

var REGEX_AFTER = '(,=:[!&|?{};+-*%<>~^';

function scan(text) {
  var out = { comments: [], strings: [], regexes: [] }, n = text.length, i = 0, prev = '';
  while ( i < n ) {
    var p = pieceAt(text, i, prev);
    if ( p ) {
      out[p.kind].push([ i, p.end ]);
      if ( p.kind !== 'comments' ) prev = 'a';
      i = p.end;
      continue;
    }
    if ( ! isSpace(text[i]) ) prev = text[i];
    i++;
  }
  return out;
}

function isSpace(c) { return c === ' ' || c === '\t' || c === '\n' || c === '\r'; }

// The comment, string or regex literal that starts at `i`, as { kind, end }, or null.
// `prev` is the last character of code before it ('a' after a literal).
function pieceAt(text, i, prev) {
  var c = text[i], n = text.length, e;
  if ( c === '/' ) {
    if ( text[i + 1] === '/' ) { e = text.indexOf('\n', i); return { kind: 'comments', end: e === -1 ? n : e }; }
    if ( text[i + 1] === '*' ) { e = text.indexOf('*/', i + 2); return { kind: 'comments', end: e === -1 ? n : e + 2 }; }
    if ( prev === '' || REGEX_AFTER.indexOf(prev) !== -1 || /\breturn\s*$/.test(text.slice(Math.max(0, i - 8), i)) ) {
      e = regexEnd(text, i);
      if ( e !== -1 ) return { kind: 'regexes', end: e };
    }
    return null;
  }
  if ( c === '`' ) return { kind: 'strings', end: templateEnd(text, i) };
  if ( c !== "'" && c !== '"' ) return null;
  if ( text.startsWith('"""', i) ) { e = text.indexOf('"""', i + 3); return { kind: 'strings', end: e === -1 ? n : e + 3 }; }
  for ( i++ ; i < n && text[i] !== c && text[i] !== '\n' ; i++ ) if ( text[i] === '\\' ) i++;
  return { kind: 'strings', end: Math.min(i + 1, n) };
}

// Where the regex literal opened at `i` ends, or -1 when its line has no end for it.
function regexEnd(text, i) {
  var inClass = false;
  for ( i++ ; i < text.length && text[i] !== '\n' ; i++ ) {
    if ( text[i] === '\\' ) i++;
    else if ( text[i] === '[' ) inClass = true;
    else if ( text[i] === ']' ) inClass = false;
    else if ( text[i] === '/' && ! inClass ) return i + 1;
  }
  return -1;
}

// Where the template literal opened at `i` ends. The code in its `${ }` may hold a quote, a
// comment, a regex or a template of its own.
function templateEnd(text, i) {
  var n = text.length, depth = 0, prev = '';   // depth: how many braces are open, 0 in the template's text
  for ( i++ ; i < n ; i++ ) {
    var c = text[i];
    if ( ! depth ) {
      if ( c === '\\' ) i++;
      else if ( c === '`' ) return i + 1;
      else if ( c === '$' && text[i + 1] === '{' ) { depth = 1; prev = ''; i++; }
      continue;
    }
    var p = pieceAt(text, i, prev);
    if ( p ) {
      if ( p.kind !== 'comments' ) prev = 'a';
      i = p.end - 1;
      continue;
    }
    if ( c === '{' ) depth++;
    else if ( c === '}' ) depth--;
    if ( ! isSpace(c) ) prev = c;
  }
  return n;
}

function commentSpans(text) { return scan(text).comments; }

module.exports = { commentSpans: commentSpans, scan: scan };
