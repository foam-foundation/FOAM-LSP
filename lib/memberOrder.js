/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The order in which a class takes its members, for both readers of a class graph
// (lib/WorktreeIndex.js, src/World.js).

// Where `id` takes its members from, the one that wins first, as { id, rows, isInterface }:
// its rows from the last to the first, each after its own mixins, since FOAM installs a row's
// mixins after its members (foam3 src/foam/lang/Mixin.js, priority 19) and a refinement after
// the class; then its interfaces (of these and of the mixins the last listed wins), then its
// superclass.
//
// classAt(c) is null for a class nothing is known of, else { rows: in the order FOAM installs
// them, isInterface, listed(rows, 'mix'|'impl') -> ids, superId() -> id or null }.
function sources(id, classAt) {
  var out = [], seen = new Set();
  var add = function(c, whole) {
    if ( seen.has(c) ) return;
    var k = classAt(c);
    if ( ! k ) return;
    seen.add(c);
    var last = function(rows, key) { k.listed(rows, key).reverse().forEach(function(o) { add(o, false); }); };
    if ( k.isInterface ) { out.push({ id: c, rows: k.rows, isInterface: true }); last(k.rows, 'mix'); }
    else k.rows.slice().reverse().forEach(function(r) { last([ r ], 'mix'); out.push({ id: c, rows: [ r ] }); });
    last(k.rows, 'impl');
    var up = whole && k.superId();
    if ( up ) add(up, true);
  };
  add(id, true);
  return out;
}

// The member of `id` among its sources(): the first that find(source) has, as
// { isMethod, ... }, or null. An interface's method has no code, so a superclass's own stays;
// FObject's does not (foam3 src/foam/lang/Interface.js, InterfaceMethod).
function first(id, from, find) {
  var declared = null;
  for ( var i = 0 ; i < from.length ; i++ ) {
    var hit = find(from[i]);
    if ( ! hit ) continue;
    if ( from[i].id !== id && from[i].isInterface && hit.isMethod ) { declared = declared || hit; continue; }
    if ( declared && from[i].id === 'foam.lang.FObject' ) break;
    return hit;
  }
  return declared;
}

module.exports = { sources: sources, first: first };
