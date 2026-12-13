/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Reads and extracts the facts of a slice of files on a worker thread, so a cold
// cache pays the file reads (slow under an antivirus) and the parse on every core.
// Posts [[path, facts]] back.

var wt    = require('worker_threads');
var fs    = require('fs');
var facts = require('./facts');

wt.parentPort.postMessage(wt.workerData.map(function(f) {
  return [ f.path, facts.extract(f.path, fs.readFileSync(f.abs, 'utf8')) ];
}));
