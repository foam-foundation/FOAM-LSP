/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Where in a model the cursor stands, from the syntax tree. A stand-in name takes the place
// of the word at the cursor, so that half-typed text reads as a whole.
//
//   at(text, offset) -> null in a comment, right after a string or in a dotted name with no
//   quote, or outside both a foam.X({ ... }) model and an
//   object that makes an instance, else
//   { role: 'key' | 'value', path, quote, from, partial, code, model, object, kind, call }
//
// `path` is the keys and list steps ('[]') from the model's object (an inner class is its
// own model, with the outer model's keys as `outer`) down to the cursor,
// without the key being typed: ['properties', '[]', 'view'] is a key place inside the view
// object of a property. `quote` opens the string the cursor is in, or is ''. `from` is where
// the word or the string's text starts and `partial` is what stands between it and the
// cursor. `code` says a function is passed on the way down. `model` is { type, keys } of the
// foam.X call, `object` the keys (name -> Property) of the object the cursor is in, and
// `kind` what that object declares: 'model', 'properties', 'methods', 'actions', 'listeners',
// 'sections', 'messages', 'values', 'args', or null for any other.
// `call` is the class as written when that object is what one is made from: the argument of
// `X.create(`, or the object after a class in a call or a list (`.tag(this.X, {`).

var tree = require('./tree');
var decl = require('./declarations');

var NAME = '__c';

// The model's lists whose elements declare one axiom each.
var LISTS = [ 'properties', 'methods', 'actions', 'listeners', 'sections', 'messages', 'values' ];

// What to write after a key picked at `offset`: nothing when its ':' or '(' is there.
function colon(text, offset) {
  return /^[\w$]*(\s|\/\*[^]*?\*\/|\/\/.*\n)*[:(]/.test(text.slice(offset, offset + 200)) ? '' : ': ';
}

// Whether a value ends right before the word at `offset`, on its line: a key written there
// would have no comma in front.
function afterValue(text, offset) {
  var start = offset;
  while ( /[\w$]/.test(text.charAt(start - 1)) ) start--;
  var line = text.slice(text.lastIndexOf('\n', start - 1) + 1, start).replace(/\/\*.*?\*\//g, '');
  return /[^\s{,/][ \t]*$/.test(line);
}

// Whether anything written at `offset`, outside a string, would run into the string or the
// dotted name it follows.
function runsInto(text, offset) {
  var start = offset, end = offset;
  while ( /[\w$]/.test(text.charAt(start - 1)) ) start--;
  while ( /[\w$]/.test(text.charAt(end)) ) end++;
  return /['"`][ \t]*$/.test(text.slice(text.lastIndexOf('\n', start - 1) + 1, start)) ||
    /['"`]/.test(text.charAt(end)) || text.charAt(start - 1) === '.';
}

// The quote of the string `line` leaves open, or ''.
function openQuote(line) {
  var quote = '';
  for ( var i = 0 ; i < line.length ; i++ ) {
    var c = line.charAt(i);
    if ( quote ) {
      if ( c === '\\' ) i++;
      else if ( c === quote ) quote = '';
    }
    else if ( c === "'" || c === '"' || c === '`' ) quote = c;
  }
  return quote;
}

function at(text, offset) {
  var lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  var quote = openQuote(text.slice(lineStart, offset));
  if ( quote === '`' ) return null;
  var start = offset, end = offset;
  while ( /[\w$]/.test(text.charAt(start - 1)) ) start--;
  while ( /[\w$]/.test(text.charAt(end)) ) end++;
  if ( ! quote && runsInto(text, offset) ) return null;
  var after = text.slice(end);
  var nl = after.indexOf('\n');
  var close = quote && ( nl === -1 ? after : after.slice(0, nl) ).indexOf(quote) === -1 ? quote : '';
  var from = quote ? lineStart + text.slice(lineStart, offset).lastIndexOf(quote) + 1 : start;
  var root = tree.parse(text.slice(0, start) + NAME + close + after).tree;
  var found = walk(root, start);
  if ( ! found || ! quote && found.role === 'key' && afterValue(text, offset) ) return null;
  found.quote = quote;
  found.from = from;
  found.partial = text.slice(from, offset);
  return found;
}

// The place of the stand-in, which starts at `start`.
function walk(root, start) {
  var path = tree.at(root, start + 1);
  var target = path[path.length - 1];
  // The added comma moves the stand-in.
  if ( ! isStandin(target) ) return null;
  var model = null, steps = [], object = null, kind = null, call = null, role = 'value', code = false;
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
      if ( model && ! code && steps.join() === 'classes,[]' ) {
        model = { type: 'CLASS', keys: object, outer: model.outer || model.keys };
        steps = [];
      }
      kind = model && ! code ? kindOf(steps) : null;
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
  return ( model || call ) && { role: role, path: steps, code: code, model: model, object: object || new Map(), kind: kind, call: call };
}

// What the object at `steps` from a model's object declares.
function kindOf(steps) {
  var n = steps.length;
  if ( ! n ) return 'model';
  if ( n === 1 && ( steps[0] === 'sourceProperty' || steps[0] === 'targetProperty' ) ) return 'properties';
  if ( steps[n - 1] !== '[]' ) return null;
  if ( steps[n - 2] === 'args' ) return 'args';
  return n === 2 && LISTS.indexOf(steps[0]) !== -1 ? steps[0] : null;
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

module.exports = { at: at, colon: colon, runsInto: runsInto, afterValue: afterValue };
