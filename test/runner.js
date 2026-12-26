/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What test/run.js itself promises: a watchdog that only a hang sets off.

var h  = require('./_harness');
var test = h.test, section = h.section;

section('runner - the watchdog');
module.exports = { done: new Promise(function(resolve) {
  var fired = false;
  var timer = h.watchdog(1000, function() { fired = true; });
  setTimeout(function() {
    test(true, 'a finished test, 700 ms into a 1000 ms limit');
    setTimeout(function() {
      test(! fired, '... restarts it: it has not fired 1400 ms in');
      setTimeout(function() {
        test(fired, '... and it fires when no test finishes for the limit');
        clearTimeout(timer);
        resolve();
      }, 1500);
    }, 700);
  }, 700);
}) };
