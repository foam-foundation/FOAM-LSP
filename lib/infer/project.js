/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The fixed point over a project: every file is evaluated, then again each file that
// read a fact which changed, until none does. Trees are parsed again each time: kept,
// they are several gigabytes.

var tree      = require('../read/tree');
var classes   = require('./classes');
var services  = require('./services');
var facts     = require('./facts');
var types     = require('./types').types;
var Evaluator = require('./file');

var logLspError = require('../../src/logError').logLspError;

// The most classes one value keeps apart.
var CAP = 8;
// In the first rounds a file's word replaces what it said before. That alone may go round
// for ever, so then it is added.
var REPLACING = 12;
// A run that has not settled by then stops with what it has, and says so.
var MAX_ROUNDS = 40;

function isSource(rel) { return /\.js$/.test(rel) && ! /(^|\/)pom\.js$/.test(rel); }

function parse(rel, text) {
  try { return tree.parse(text).tree; }
  catch ( e ) {
    logLspError('infer: cannot parse ' + rel, e);
    return null;
  }
}

// `sources`: [ { rel, read() -> text } ], the .js files and the services.jrl files.
// `check` is called between files and throws to stop the run.
function run(sources, check) {
  var records = {}, names = {}, files = [];
  // The same files give the same answers, whatever order they are listed in.
  sources = sources.slice().sort(function(a, b) { return a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0; });
  sources.forEach(function(s) {
    if ( /(^|\/)services\.jrl$/.test(s.rel) ) return services(s.read(), names);
    if ( ! isSource(s.rel) ) return;
    var text = s.read();
    if ( text.indexOf('foam.') === -1 ) return;
    check();
    var root = parse(s.rel, text);
    if ( ! root ) return;
    records[s.rel] = classes.records(root);
    files.push(s);
  });

  var table = classes.table([].concat.apply([], Object.values(records)));
  var T = types(table, CAP), store = facts(T);
  var evaluator = new Evaluator({ T: T, classes: table, facts: store, services: names });
  var byRel = new Map(files.map(function(s) { return [ s.rel, s ]; }));
  var rows = {}, unrowed = {}, failed = 0, rounds = 0;
  var todo = files.map(function(s) { return s.rel; });

  for ( ; todo.length && rounds < MAX_ROUNDS ; rounds++ ) {
    store.dirty.clear();
    todo.forEach(function(rel) {
      check();
      store.dirty.delete(rel);
      var root = parse(rel, byRel.get(rel).read());
      if ( ! root ) return;
      try {
        var said = store.evaluate(rel, rounds >= REPLACING, function() { return evaluator.file(rel, root); });
        rows[rel] = said.rows;
        unrowed[rel] = said.unrowed;
      } catch ( e ) { if ( ++failed <= 5 ) logLspError('infer: ' + rel, e); }
    });
    todo = Array.from(store.dirty).filter(function(rel) { return byRel.has(rel); });
  }

  Object.values(unrowed).forEach(function(list) { list.forEach(function(n) { table.missed.add(n); }); });

  return { rows: rows, records: records, services: names, table: table, types: T, facts: store,
    rounds: rounds, unsettled: todo.length, failed: failed };
}

module.exports = { run: run, parse: parse, isSource: isSource, CAP: CAP };
