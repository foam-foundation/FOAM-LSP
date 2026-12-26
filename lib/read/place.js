/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Where in a model the cursor stands, from the syntax tree. A stand-in name takes the place
// of the word at the cursor, so that half-typed text reads as a whole.
//
//   at(text, offset) -> null in a comment, or outside both a foam.X({ ... }) model and an
//   object that makes an instance, else
//   { role: 'key' | 'value', path, quote, from, partial, code, model, object, call }
//
// `path` is the keys and list steps ('[]') from the model's object down to the cursor,
// without the key being typed: ['properties', '[]', 'view'] is a key place inside the view
// object of a property. `quote` opens the string the cursor is in, or is ''. `from` is where
// the word or the string's text starts and `partial` is what stands between it and the
// cursor. `code` says a function is passed on the way down. `model` is { type, keys } of the
// foam.X call, `object` the keys (name -> Property) of the object the cursor is in.
// `call` is the class as written when that object is what one is made from: the argument of
// `X.create(`, or the object after a class in a call or a list (`.tag(this.X, {`).

var tree = require('./tree');
var decl = require('./declarations');

var NAME = '__c';

// The quote of the string `line` leaves open, '' for none, null in a // comment.
function openQuote(line) {
  var quote = '';
  for ( var i = 0 ; i < line.length ; i++ ) {
    var c = line.charAt(i);
    if ( quote ) {
      if ( c === '\\' ) i++;
      else if ( c === quote ) quote = '';
    }
    else if ( c === "'" || c === '"' || c === '`' ) quote = c;
    else if ( c === '/' && line.charAt(i + 1) === '/' ) return null;
  }
  return quote;
}

function at(text, offset) {
  var lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  var quote = openQuote(text.slice(lineStart, offset));
  if ( quote === null || quote === '`' ) return null;
  var start = offset, end = offset;
  while ( /[\w$]/.test(text.charAt(start - 1)) ) start--;
  while ( /[\w$]/.test(text.charAt(end)) ) end++;
  var after = text.slice(end);
  var nl = after.indexOf('\n');
  var close = quote && ( nl === -1 ? after : after.slice(0, nl) ).indexOf(quote) === -1 ? quote : '';
  var from = quote ? lineStart + text.slice(lineStart, offset).lastIndexOf(quote) + 1 : start;
  var head = text.slice(0, start), probe = head + NAME + close + after;
  var root = tree.strict(probe) || closed(head, NAME + close) || tree.parse(probe).tree;
  var found = walk(root, start);
  if ( ! found ) return null;
  found.quote = quote;
  found.from = from;
  found.partial = text.slice(from, offset);
  return found;
}

// The text before the cursor with its brackets closed, and the comma a new entry has not
// got yet. Null when that does not parse either.
function closed(head, word) {
  var shut = tree.closers(head + word);
  if ( shut === null ) return null;
  return tree.strict(head + word + shut) ||
    ( /[\w$'"`\]})]\s*\n\s*$/.test(head) ? tree.strict(head.replace(/(\s*)$/, ',$1') + ' ' + word + shut) : null );
}

// The place of the stand-in, which starts at or one past `start`.
function walk(root, start) {
  var path = tree.at(root, start + 1);
  var target = path[path.length - 1];
  // The added comma moves the stand-in.
  if ( ! isStandin(target) ) {
    path = tree.at(root, start + 3);
    target = path[path.length - 1];
    if ( ! isStandin(target) ) return null;
  }
  var model = null, steps = [], object = null, call = null, role = 'value', code = false;
  for ( var i = 0 ; i < path.length - 1 ; i++ ) {
    var node = path[i], child = path[i + 1];
    var c = node.type === 'CallExpression' && node.callee;
    if ( c && c.type === 'MemberExpression' && c.object.name === 'foam' && /^[A-Z][A-Z0-9_]*$/.test(c.property.name) &&
         node.arguments[0] === child && child.type === 'ObjectExpression' ) {
      model = { type: c.property.name, keys: decl.keys(child) };
      steps = [];
      code = false;
    }
    else if ( node.type === 'ObjectExpression' ) {
      object = decl.keys(node);
      call = madeFrom(path[i - 1], node);
    }
    else if ( node.type === 'ArrayExpression' ) steps.push('[]');
    else if ( node.type === 'Property' ) {
      if ( child === node.key && ( child === target || node.shorthand ) ) role = 'key';
      else if ( node.shorthand ) role = 'key';
      else steps.push(node.key.type === 'Identifier' ? node.key.name : String(node.key.value));
      if ( role === 'key' ) break;
    }
    else if ( /Function/.test(node.type) ) code = true;
  }
  return ( model || call ) && { role: role, path: steps, code: code, model: model, object: object || new Map(), call: call };
}

// The class `object`, a child of `parent`, is made from, as written.
function madeFrom(parent, object) {
  var list = parent && ( parent.arguments || parent.elements );
  if ( ! list ) return null;
  var i = list.indexOf(object), c = parent.callee;
  if ( i === 0 && c && c.type === 'MemberExpression' && c.property.name === 'create' ) return dotted(c.object);
  return i > 0 ? dotted(list[i - 1]) : null;
}

function dotted(node) {
  if ( ! node ) return null;
  if ( node.type === 'Identifier' ) return node.name;
  if ( node.type === 'ThisExpression' ) return 'this';
  if ( node.type !== 'MemberExpression' || node.computed ) return null;
  var of = dotted(node.object);
  return of && of + '.' + node.property.name;
}

function isStandin(node) {
  return node.type === 'Identifier' ? node.name.indexOf(NAME) !== -1 :
    node.type === 'Literal' && typeof node.value === 'string' && node.value.indexOf(NAME) !== -1;
}

module.exports = { at: at };
