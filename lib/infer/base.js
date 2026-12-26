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

// { rows: rel -> rows of the differing files, files: rel -> sha of them (null: gone),
// stale: the other files whose answers the differences reach }, or null when it cannot
// be told.
function compare(root, base, files) {
  var shas = sources.shas(files), rels = differing(base.rows.files, shas);
  if ( rels.length > MAX_COMPARED ) return null;
  var saved = store.read(base.from, 'facts');
  if ( ! saved || saved.key !== base.rows.key ) return null;
  var changed = require('./changed').load(saved);
  var old = sources.textsRead(base.from, base.rows, saved.texts, rels);
  var byRel = new Map(files.map(function(f) { return [ f.rel, f ]; }));
  var services = rels.some(function(rel) { return /\.jrl$/.test(rel); });
  var items = rels.filter(function(rel) { return ! /\.jrl$/.test(rel); }).map(function(rel) {
    return { rel: rel, old: old[rel], text: byRel.has(rel) ? fs.readFileSync(byRel.get(rel).abs, 'utf8') : '' };
  });
  var change = changed.compare(items);
  var stale = services ? Object.keys(base.rows.rows) : Array.from(changed.staleAfter(change, base.rows.rows));
  var now = {};
  rels.forEach(function(rel) { now[rel] = shas[rel] || null; });
  return { rows: change.rows, files: now, stale: stale.filter(function(rel) { return ! change.rows[rel]; }) };
}

module.exports = { nearest: nearest, compare: compare, differing: differing };
