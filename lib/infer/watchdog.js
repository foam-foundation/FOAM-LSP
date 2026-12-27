/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Ends this child process when its parent is gone or its time is up. From a thread of
// its own: a busy main thread hears neither a timer nor the ipc channel closing.

var Worker = require('worker_threads').Worker;

var LOOK = "var d = require('worker_threads').workerData;" +
  "setInterval(function() {" +
  "  var alive = true;" +
  "  try { process.kill(d.parent, 0); } catch ( e ) { alive = e.code !== 'ESRCH'; }" +
  "  if ( ! alive || d.until && Date.now() > d.until ) process.kill(process.pid, 'SIGKILL');" +
  "}, 500);";

// `ms`: how long the process may live, 0 for as long as its parent. The parent says who it
// is: one that is gone before this runs has left another process as `ppid`.
module.exports = function watchdog(ms) {
  new Worker(LOOK, { eval: true, workerData: { parent: Number(process.env.FOAM_LSP_INFER_PARENT) || process.ppid, until: ms && Date.now() + ms } }).unref();
};
