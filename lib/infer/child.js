/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The whole-project run, in a process of its own: its memory is capped by the node flag
// its parent gives it, and it exits when done.
//
//   node lib/infer/child.js <project root> <deadline ms>
//
// Exit 0: the stored result is of the files as they are. 3: another run holds the
// machine's lock. 1: failed; stderr says why.

var fs      = require('fs');
var store   = require('./store');
var sources = require('./sources');
var project = require('./project');

var BUSY = 3;

async function main(root, ms) {
  var until = Date.now() + ms;
  var files = await sources.list(root);
  var stored = store.read(root, 'rows');
  if ( stored && stored.key === store.keyOf(sources.shas(files)) ) return 0;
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
      types: result.types.save(), facts: result.facts.dump(), texts: texts });
    store.write(root, 'rows', { key: key, files: read, rows: result.rows });
    if ( result.unsettled ) console.error('[LSP] infer: ' + result.unsettled + ' files still changing after ' + result.rounds + ' rounds');
    return 0;
  } finally {
    store.unlock();
  }
}

main(process.argv[2], Number(process.argv[3])).then(function(code) { process.exitCode = code; }, function(e) {
  console.error('[LSP] infer: run failed: ' + ( e && e.stack || e ));
  process.exitCode = 1;
});
