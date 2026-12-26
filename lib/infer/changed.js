/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// One changed file against the facts of the last run: its rows at once, and which other
// files asked for something it no longer says the same way.

var tree      = require('../read/tree');
var constantize = require('../read/declarations').constantize;
var classes   = require('./classes');
var facts     = require('./facts');
var types     = require('./types').types;
var Evaluator = require('./file');
var CAP       = require('./project').CAP;

// A file's own facts may feed each other; more passes than this changes nothing seen.
var PASSES = 5;

// `saved` is what the run stored as `facts`.
function load(saved) {
  var records = saved.records, services = saved.services, table, store;
  // What was asked for and not found: by the run, and by the files compared since.
  var missed = new Set(saved.missed);

  function build() { table = classes.table([].concat.apply([], Object.values(records)), missed); }
  build();
  var T = types({ isA: function(a, b) { return table.isA(a, b); }, common: function(ids) { return table.common(ids); } }, CAP, saved.types);
  store = facts(T, saved.facts);
  // What the text the run read says, per file evaluated again. The run's own facts can
  // hold more than one evaluation gives: compared with those, a new comment would differ.
  var ran = new Map();
  var latest = new Map();   // rel -> the records it was last compared with

  // { rows, unrowed, said, records } of `text` evaluated as the file `rel`.
  function evaluate(rel, text) {
    var root = tree.parse(text).tree;
    var evaluator = new Evaluator({ T: T, classes: table, facts: store, services: services });
    var said, got, last = '';
    store.drop(rel);
    for ( var i = 0 ; i < PASSES ; i++ ) {
      got = evaluator.file(rel, root);
      said = store.saidBy(rel);
      var now = JSON.stringify(Array.from(said));
      if ( now === last ) break;
      last = now;
    }
    return { rows: got.rows, unrowed: got.unrowed, said: said, records: classes.records(root) };
  }

  // Takes each file's declarations from its text, building the table once.
  function declare(items, part) {
    var differs = false;
    items.forEach(function(it) {
      var next = classes.records(tree.parse(it[part]).tree);
      if ( JSON.stringify(next) === JSON.stringify(records[it.rel] || []) ) return;
      records[it.rel] = next;
      differs = true;
    });
    if ( differs ) build();
  }

  // id -> what its records declare.
  function declarations(list) {
    var out = new Map();
    list.forEach(function(r) {
      var c = out.get(r.id);
      if ( ! c ) out.set(r.id, c = { members: new Set(), up: '' });
      Object.keys(r.members).forEach(function(n) { c.members.add(n); });
      if ( r.ext || r.mix || r.impl ) c.up += JSON.stringify([ r.ext, r.mix, r.impl ]);
    });
    return out;
  }

  // Whether `now` declares what somebody asked for and did not find, which no row names:
  // a class, a member, or other classes to take members from.
  function answers(was, now) {
    var old = declarations(was);
    return Array.from(declarations(now)).some(function(e) {
      var id = e[0], next = e[1], prev = old.get(id);
      if ( ! prev && ( missed.has(id) || missed.has(id.replace(/^foam\.lang\./, '')) ) ) return true;
      if ( prev && prev.up !== next.up ) return true;
      return Array.from(next.members).some(function(n) {
        return ! ( prev && prev.members.has(n) ) && ( missed.has(n) || missed.has(constantize(n)) );
      });
    });
  }

  // Compares each { rel, text, old } with what the run read of it: { rows: rel -> rows,
  // changed: keys said otherwise than before, classes: ids declared otherwise, answers:
  // whether a run could now answer what had none }. `old` is not needed for a file
  // compared before. `renamed` are the service names now.
  function compare(items, renamed) {
    var first = items.filter(function(it) { return ! ran.has(it.rel); });
    declare(first, 'old');
    first.forEach(function(it) { ran.set(it.rel, evaluate(it.rel, it.old)); });
    declare(items, 'text');
    if ( renamed ) services = renamed;
    var told = function(list) { return new Map(list.map(function(m) { return [ JSON.stringify(m), m.id ]; })); };
    var out = { rows: {}, changed: [], classes: [], answers: false };
    var unrowed = [];
    items.forEach(function(it) {
      var before = ran.get(it.rel), after = evaluate(it.rel, it.text);
      var a = told(before.records), b = told(after.records);
      a.forEach(function(id, m) { if ( ! b.has(m) ) out.classes.push(id); });
      b.forEach(function(id, m) { if ( ! a.has(m) ) out.classes.push(id); });
      before.said.forEach(function(t, key) { if ( after.said.get(key) !== t ) out.changed.push(key); });
      after.said.forEach(function(t, key) { if ( ! before.said.has(key) ) out.changed.push(key); });
      out.rows[it.rel] = after.rows;
      out.answers = answers(latest.get(it.rel) || before.records, after.records) || out.answers;
      latest.set(it.rel, after.records);
      unrowed.push(after.unrowed);
    });
    // Only now: a file does not ask itself.
    unrowed.forEach(function(list) { list.forEach(function(n) { missed.add(n); }); });
    return out;
  }

  function rows(rel, text) {
    declare([ { rel: rel, text: text } ], 'text');
    return evaluate(rel, text).rows;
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

  function compared(rel) { return ran.has(rel); }

  return { compare: compare, compared: compared, rows: rows, staleAfter: staleAfter };
}

module.exports = { load: load };
