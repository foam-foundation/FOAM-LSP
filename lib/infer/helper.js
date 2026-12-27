/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Evaluates one file at a time against the stored facts, for a server, which must not
// hold them: they are hundreds of megabytes. Started on the first edit, it exits after
// a while with no question, or with its server.
//
//   node lib/infer/helper.js <project root> <idle ms>
//
// In:  { id, from: the root whose result is meant, key: its key, rel, text, compare,
//        also: the files saved since the run that no run followed }
// Out: { id, rows } and, with `compare` (the file was saved), { stale, answers }; or
//      { id, error }.

var fs      = require('fs');
var path    = require('path');
var store   = require('./store');
var sources = require('./sources');
require('./watchdog')(0);

var logLspError = require('../../src/logError').logLspError;

var root = process.argv[2], idle = Number(process.argv[3]);
var held = null;   // { from, key, changed, stored, texts }
var timer;

function load(from, key) {
  if ( held && held.from === from && held.key === key ) return held;
  var saved = store.read(from, 'facts'), stored = store.read(from, 'rows');
  if ( ! saved || ! stored || saved.key !== key || stored.key !== key ) throw new Error('the facts of this result are gone');
  held = { from: from, key: key, changed: require('./changed').load(saved), stored: stored, texts: saved.texts };
  return held;
}

// Takes in what `rels` say now, so that an answer about another file knows it.
function bring(h, rels) {
  if ( ! rels.length ) return;
  var old = sources.textsRead(h.from, h.stored, h.texts, rels);
  h.changed.compare(rels.map(function(rel) {
    var file = path.join(root, rel);
    return { rel: rel, old: old[rel], text: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '' };
  }));
}

function answer(m) {
  var h = load(m.from, m.key);
  bring(h, m.also.filter(function(rel) { return rel !== m.rel && ! h.changed.compared(rel); }));
  if ( ! m.compare ) return { id: m.id, rows: h.changed.rows(m.rel, m.text) };
  var old = h.changed.compared(m.rel) ? undefined : sources.textsRead(m.from, h.stored, h.texts, [ m.rel ])[m.rel];
  var change = h.changed.compare([ { rel: m.rel, text: m.text, old: old } ]);
  var differs = !! ( change.changed.length || change.classes.length );
  var stale = differs ? Array.from(h.changed.staleAfter(change, h.stored.rows)).filter(function(r) { return r !== m.rel; }) : [];
  return { id: m.id, rows: change.rows[m.rel], stale: stale, answers: change.classes.length > 0 };
}

function send(message) {
  process.send(message, function(e) { if ( e ) logLspError('infer: the server is gone', e); });
}

function rest() {
  clearTimeout(timer);
  timer = setTimeout(function() { process.exit(0); }, idle);
}

process.on('message', function(m) {
  var reply;
  try { reply = answer(m); }
  catch ( e ) { reply = { id: m.id, error: String(e && e.stack || e) }; }
  send(reply);
  rest();
});
process.on('disconnect', function() { process.exit(0); });
rest();
