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
// (FileClassifier.scanCalls_ does the same walk inside the booted LSP, where it also
// needs the foam parser; this one runs with no FOAM loaded.)

var REGEX_AFTER = '(,=:[!&|?{};+-*%<>~^';

function scan(text) {
  var spans = [], strings = [], regexes = [], n = text.length, i = 0, prev = '';
  while ( i < n ) {
    var c = text[i], d = text[i + 1], e;
    if ( c === '/' && d === '/' ) { e = text.indexOf('\n', i); if ( e === -1 ) e = n; spans.push([ i, e ]); i = e; continue; }
    if ( c === '/' && d === '*' ) { e = text.indexOf('*/', i + 2); e = e === -1 ? n : e + 2; spans.push([ i, e ]); i = e; continue; }
    if ( c === '"' && text.startsWith('"""', i) ) {
      e = text.indexOf('"""', i + 3); e = e === -1 ? n : e + 3; strings.push([ i, e ]); i = e; prev = 'a'; continue;
    }
    if ( c === '`' ) { e = templateEnd(text, i); strings.push([ i, e ]); i = e; prev = 'a'; continue; }
    if ( c === "'" || c === '"' ) {
      var s0 = i;
      for ( i++ ; i < n && text[i] !== c && text[i] !== '\n' ; i++ ) if ( text[i] === '\\' ) i++;
      i++; strings.push([ s0, Math.min(i, n) ]); prev = 'a'; continue;
    }
    if ( c === '/' && ( prev === '' || REGEX_AFTER.indexOf(prev) !== -1 || /\breturn\s*$/.test(text.slice(Math.max(0, i - 8), i)) ) ) {
      var inClass = false, j = i + 1;
      for ( ; j < n && text[j] !== '\n' ; j++ ) {
        if ( text[j] === '\\' ) { j++; continue; }
        if ( text[j] === '[' ) inClass = true;
        else if ( text[j] === ']' ) inClass = false;
        else if ( text[j] === '/' && ! inClass ) break;
      }
      if ( text[j] === '/' ) { regexes.push([ i, j + 1 ]); i = j + 1; prev = 'a'; continue; }
    }
    if ( c !== ' ' && c !== '\t' && c !== '\n' && c !== '\r' ) prev = c;
    i++;
  }
  return { comments: spans, strings: strings, regexes: regexes };
}

// Where the template literal opened at `i` ends. Code in its `${ }` may hold a quote or a
// template of its own.
function templateEnd(text, i) {
  var open = [ '`' ], n = text.length;   // '`': in a template's text, '{': in code
  for ( i++ ; i < n && open.length ; i++ ) {
    var c = text[i], top = open[open.length - 1];
    if ( c === '\\' ) i++;
    else if ( top === '`' ) {
      if ( c === '`' ) open.pop();
      else if ( c === '$' && text[i + 1] === '{' ) { open.push('{'); i++; }
    }
    else if ( c === '`' || c === '{' ) open.push(c);
    else if ( c === '}' ) open.pop();
    else if ( c === "'" || c === '"' ) {
      for ( i++ ; i < n && text[i] !== c && text[i] !== '\n' ; i++ ) if ( text[i] === '\\' ) i++;
    }
  }
  return Math.min(i, n);
}

function commentSpans(text) { return scan(text).comments; }

module.exports = { commentSpans: commentSpans, scan: scan };
