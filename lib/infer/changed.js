/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// One changed file against the facts of the last run: its rows at once, and which other
// files asked for something it no longer says the same way.

var tree      = require('../read/tree');
var classes   = require('./classes');
var facts     = require('./facts');
var types     = require('./types').types;
var Evaluator = require('./file');
var CAP       = require('./project').CAP;

// A file's own facts may feed each other; more passes than this changes nothing seen.
var PASSES = 5;

// `saved` is what the run stored as `facts`.
function load(saved) {
  var records = saved.records, table, evaluator, store;

  function build() { table = classes.table([].concat.apply([], Object.values(records))); }
  build();
  var T = types({ isA: function(a, b) { return table.isA(a, b); }, common: function(ids) { return table.common(ids); } }, CAP, saved.types);
  store = facts(T, saved.facts);
  // What the text the run read says, per file evaluated again. The run's own facts hold
  // what every round said, more than one evaluation gives: compared with those, a new
  // comment would differ.
  var ran = new Map();

  // { rows, said, records } of `text` evaluated as the file `rel`.
  function evaluate(rel, text) {
    var root = tree.parse(text).tree;
    var next = classes.records(root);
    if ( JSON.stringify(next) !== JSON.stringify(records[rel] || []) ) {
      records[rel] = next;
      build();
    }
    var evaluator = new Evaluator({ T: T, classes: table, facts: store, services: saved.services });
    var said, rows, last = '';
    store.drop(rel);
    for ( var i = 0 ; i < PASSES ; i++ ) {
      rows = evaluator.file(rel, root).rows;
      said = store.saidBy(rel);
      var now = JSON.stringify(Array.from(said));
      if ( now === last ) break;
      last = now;
    }
    return { rows: rows, said: said, records: next };
  }

  // Compares `text` of the file `rel` with `old`, what the run read of it: { rows,
  // changed: keys the file says otherwise than before, classes: ids it declares otherwise }.
  function file(rel, text, old) {
    if ( old !== undefined && ! ran.has(rel) ) ran.set(rel, evaluate(rel, old));
    var before = ran.get(rel), after = evaluate(rel, text);
    var told = function(list) { return new Map(list.map(function(m) { return [ JSON.stringify(m), m.id ]; })); };
    var a = told(before.records), b = told(after.records), declared = [], changed = [];
    a.forEach(function(id, m) { if ( ! b.has(m) ) declared.push(id); });
    b.forEach(function(id, m) { if ( ! a.has(m) ) declared.push(id); });
    before.said.forEach(function(t, key) { if ( after.said.get(key) !== t ) changed.push(key); });
    after.said.forEach(function(t, key) { if ( ! before.said.has(key) ) changed.push(key); });
    return { rows: after.rows, changed: changed, classes: declared };
  }

  // The files whose answers may no longer hold.
  function staleAfter(change, rows) {
    var stale = store.readersOf(change.changed);
    if ( change.classes.length ) for ( var rel in rows ) {
      var uses = Object.values(rows[rel]).some(function(row) {
        return row.slice(1).some(function(id) { return change.classes.some(function(c) { return table.isA(id, c); }); });
      });
      if ( uses ) stale.add(rel);
    }
    return stale;
  }

  function rows(rel, text) { return evaluate(rel, text).rows; }

  // Whether file() still needs `old`.
  function compared(rel) { return ran.has(rel); }

  return { file: file, rows: rows, compared: compared, staleAfter: staleAfter };
}

module.exports = { load: load };
