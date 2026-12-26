/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The result an earlier run left that is closest to the files as they are now, and what
// of it the differences reach. Runs in the child processes: it reads the facts.

var fs       = require('fs');
var path     = require('path');
var manifest = require('../manifest');
var store    = require('./store');
var sources  = require('./sources');
var services = require('./services');

var logLspError = require('../../src/logError').logLspError;

// More files than this differing are not compared: a run is about as fast.
var MAX_COMPARED = 2000;

function differing(a, b) {
  var out = Object.keys(a).filter(function(rel) { return a[rel] !== b[rel]; });
  return out.concat(Object.keys(b).filter(function(rel) { return a[rel] === undefined; }));
}

// The same project in the repository's other checkouts.
async function siblings(root) {
  try {
    var own = await manifest.owner(root);
    var here = fs.realpathSync(root);
    return ( await manifest.worktrees(own.dir) ).map(function(dir) { return path.join(dir, own.rel); })
      .filter(function(dir) { return fs.existsSync(dir) && fs.realpathSync(dir) !== here; });
  } catch ( e ) {
    logLspError('infer: no other worktrees of ' + root, e);
    return [];
  }
}

// { from: the root whose result it is, rows: its stored rows }: this worktree's own,
// else that of the worktree with the fewest differing files. Null with none.
async function nearest(root, shas) {
  var own = store.read(root, 'rows');
  if ( own ) return { from: root, rows: own };
  var others = ( await siblings(root) ).filter(function(dir) { return store.age(dir); })
    .sort(function(a, b) { return store.age(b) - store.age(a); });
  var best = null;
  for ( var i = 0 ; i < others.length ; i++ ) {
    var rows = store.read(others[i], 'rows');
    var n = rows && differing(rows.files, shas).length;
    if ( rows && ( ! best || n < best.n ) ) best = { from: others[i], rows: rows, n: n };
  }
  return best;
}

function isSource(rel) { return ! /\.jrl$/.test(rel); }

function escape(name) { return name.replace(/\./g, '\\.'); }

// What the services.jrl files among `files` say, as a run reads them.
function serviceNames(files) {
  var out = {};
  files.forEach(function(f) { services(fs.readFileSync(f.abs, 'utf8'), out); });
  return out;
}

function said(names) {
  var out = {};
  Object.keys(names).forEach(function(n) { out[n] = JSON.stringify(names[n]); });
  return out;
}

// { rows: rel -> rows of the differing files, files: rel -> sha of them (null: gone),
// stale: the other files whose answers the differences reach }, or null when it cannot
// be told.
function compare(root, base, files) {
  var shas = sources.shas(files), rels = differing(base.rows.files, shas);
  if ( rels.length > MAX_COMPARED ) {
    console.error('infer: ' + rels.length + ' files differ from the result of ' + base.from + ', too many to compare');
    return null;
  }
  var saved = store.read(base.from, 'facts');
  if ( ! saved || saved.key !== base.rows.key ) {
    console.error('infer: no facts beside the result of ' + base.from);
    return null;
  }
  var changed = require('./changed').load(saved);
  var old = sources.textsRead(base.from, base.rows, saved.texts, rels);
  var byRel = new Map(files.map(function(f) { return [ f.rel, f ]; }));
  var read = function(rel) { return byRel.has(rel) ? fs.readFileSync(byRel.get(rel).abs, 'utf8') : ''; };
  var items = rels.filter(isSource).map(function(rel) { return { rel: rel, old: old[rel], text: read(rel) }; });
  var names = rels.every(isSource) ? null : serviceNames(files.filter(function(f) { return ! isSource(f.rel); }));
  // A file that says a name now meaning something else is compared like a changed one.
  if ( names ) {
    var renamed = differing(said(saved.services), said(names));
    var mention = renamed.length && new RegExp('\\b(' + renamed.map(escape).join('|') + ')\\b');
    var listed = new Set(rels);
    if ( mention ) files.forEach(function(f) {
      if ( ! isSource(f.rel) || listed.has(f.rel) ) return;
      var text = read(f.rel);
      if ( mention.test(text) ) items.push({ rel: f.rel, old: text, text: text });
    });
  }
  var change = changed.compare(items, names);
  var stale = Array.from(changed.staleAfter(change, base.rows.rows));
  var now = {};
  rels.concat(Object.keys(change.rows)).forEach(function(rel) { now[rel] = shas[rel] || null; });
  return { rows: change.rows, files: now, stale: stale.filter(function(rel) { return ! change.rows[rel]; }) };
}

module.exports = { nearest: nearest, compare: compare, differing: differing };
