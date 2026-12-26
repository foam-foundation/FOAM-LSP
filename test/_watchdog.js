/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Ends a run that hangs. A file of its own, so that test/run.js can start it before the
// harness, which boots FOAM.

var timers = [];

// Calls fire when no test finishes for ms: only a hang, not a slow run.
function start(ms, fire) {
  timers.push(setTimeout(fire, ms).unref());
}

function testFinished() {
  timers.forEach(function(t) { t.refresh(); });
}

module.exports = { start: start, testFinished: testFinished };
