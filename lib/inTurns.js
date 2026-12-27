/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What one turn of the loop may take before other requests are served.
var SLICE_MS = 15;

// `one` of each, in turns that let other requests through.
module.exports = async function(list, one) {
  var start = Date.now();
  for ( var i = 0 ; i < list.length ; i++ ) {
    one(list[i]);
    if ( Date.now() - start < SLICE_MS ) continue;
    await new Promise(setImmediate);
    start = Date.now();
  }
};
