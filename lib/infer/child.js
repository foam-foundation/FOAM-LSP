/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The whole-project run, in a process of its own: its memory is capped by the node flag
// its parent gives it, and it exits when done.
//
//   node lib/infer/child.js <project root> <deadline ms> [compared]
//
// Before the run, unless `compared`, it tells its parent what of an earlier result still
// holds: { base: the root it is of }, then { reach: base.compare()'s answer }.
// One process of the machine compares at a time, as one runs: each takes hundreds of MB.
// The run is at a low priority, so the editor and the user's work come first.
// Exit 0: the stored result is of the files as they are. 3: another run holds the
// machine's lock. 1: failed; stderr says why.

var fs      = require('fs');
var os      = require('os');
var base_   = require('./base');
var store   = require('./store');
var sources = require('./sources');
var project = require('./project');
var watchdog = require('./watchdog');

var logLspError = require('../../src/logError').logLspError;

var BUSY = 3;

// Resolves once the message has left: the run never yields, and a long message is
// written in parts.
function tell(message) {
  return new Promise(function(done) {
    if ( ! process.connected ) return done();
    process.send(message, function(e) {
      if ( e ) logLspError('infer: the server is gone', e);
      done();
    });
  });
}

async function reach(root, files, ms) {
  // A long wait holds nothing but this process; the watchdog ends it.
  while ( ! store.lock(ms, 'compare') ) await new Promise(function(done) { setTimeout(done, 500); });
  try { await reach_(root, files); }
  finally { store.unlock('compare'); }
}

async function reach_(root, files) {
  var base = await base_.nearest(root, sources.shas(files));
  if ( ! base ) return;
  await tell({ base: base.from });
  try {
    var held = base_.compare(root, base, files);
    if ( held ) await tell({ reach: held });
  } catch ( e ) {
    // The run goes on: it needs none of this.
    logLspError('infer: cannot compare with the result of ' + base.from, e);
  }
}

async function main(root, ms, compared) {
  watchdog(ms);
  var until = Date.now() + ms;
  var files = await sources.list(root);
  var stored = store.read(root, 'rows');
  if ( stored && stored.key === store.keyOf(sources.shas(files)) ) return 0;
  if ( ! compared ) await reach(root, files, ms);
  try { os.setPriority(10); }
  catch ( e ) { logLspError('infer: cannot lower the priority of the run', e); }
  if ( ! store.lock(ms) ) return BUSY;
  try {
    var read = sources.shas(files);
    // git cannot give back the text of a file that differs from HEAD: keep it.
    var texts = {};
    files.forEach(function(f) {
      if ( f.dirty && sources.wanted(f.rel) ) texts[f.rel] = fs.readFileSync(f.abs, 'utf8');
    });
    var result = project.run(sources.sources(files, read), function() {
      if ( Date.now() > until ) throw new Error('not done in ' + ms + ' ms');
    });
    var key = store.keyOf(read);
    store.write(root, 'facts', { key: key, records: result.records, services: result.services,
      types: result.types.save(), facts: result.facts.dump(), missed: Array.from(result.table.missed), texts: texts });
    store.write(root, 'rows', { key: key, files: read, rows: result.rows });
    if ( result.unsettled ) console.error('[LSP] infer: ' + result.unsettled + ' files still changing after ' + result.rounds + ' rounds');
    return 0;
  } finally {
    store.unlock();
  }
}

main(process.argv[2], Number(process.argv[3]), process.argv[4] === 'compared').then(function(code) { process.exitCode = code; }, function(e) {
  console.error('[LSP] infer: run failed: ' + ( e && e.stack || e ));
  process.exitCode = 1;
});
