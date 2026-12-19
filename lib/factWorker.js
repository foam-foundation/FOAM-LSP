/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Reads and extracts the facts of a slice of files on a worker thread, so a cold
// cache pays the file reads (slow under an antivirus) and the parse on every core.
// Posts factStore.extractOne's [path, sha of the bytes read, facts] rows back.

var wt        = require('worker_threads');
var factStore = require('./factStore');

wt.parentPort.postMessage(wt.workerData.map(factStore.extractOne));
