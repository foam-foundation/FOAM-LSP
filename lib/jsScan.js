/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Where the comments of a JS or Java file are, as [start, end) pairs, so a class id
// written in a comment is not counted as a reference. Strings, template literals
// and regex literals are skipped whole, so a `//` inside one is not a comment.
// (FileClassifier.scanCalls_ does the same walk inside the booted LSP, where it also
// needs the foam parser; this one runs with no FOAM loaded.)

var REGEX_AFTER = '(,=:[!&|?{};+-*%<>~^';

function commentSpans(text) {
  var spans = [], n = text.length, i = 0, prev = '';
  while ( i < n ) {
    var c = text[i], d = text[i + 1], e;
    if ( c === '/' && d === '/' ) { e = text.indexOf('\n', i); if ( e === -1 ) e = n; spans.push([ i, e ]); i = e; continue; }
    if ( c === '/' && d === '*' ) { e = text.indexOf('*/', i + 2); e = e === -1 ? n : e + 2; spans.push([ i, e ]); i = e; continue; }
    if ( c === "'" || c === '"' || c === '`' ) {
      for ( i++ ; i < n && text[i] !== c && ( c === '`' || text[i] !== '\n' ) ; i++ ) if ( text[i] === '\\' ) i++;
      i++; prev = 'a'; continue;
    }
    if ( c === '/' && ( prev === '' || REGEX_AFTER.indexOf(prev) !== -1 || /\breturn\s*$/.test(text.slice(Math.max(0, i - 8), i)) ) ) {
      var inClass = false, j = i + 1;
      for ( ; j < n && text[j] !== '\n' ; j++ ) {
        if ( text[j] === '\\' ) { j++; continue; }
        if ( text[j] === '[' ) inClass = true;
        else if ( text[j] === ']' ) inClass = false;
        else if ( text[j] === '/' && ! inClass ) break;
      }
      if ( text[j] === '/' ) { i = j + 1; prev = 'a'; continue; }
    }
    if ( c !== ' ' && c !== '\t' && c !== '\n' && c !== '\r' ) prev = c;
    i++;
  }
  return spans;
}

module.exports = { commentSpans: commentSpans };
