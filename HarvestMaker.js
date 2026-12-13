/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// HarvestMaker - boots foam3's core and the LSP grammar for a harvest worker
// (bin/usage-harvest.js). It loads no project models: the grammar only needs
// the class-id, property-type and slot-name lists the coordinator passes in.

var path_ = require('path');

exports.description = 'loads the LSP grammar for a usage-harvest worker';

exports.init = function() {
  flags.loadFiles = true;
  flags.java      = true;
  flags.js        = true;
  flags.genjava   = true;
};

exports.end = function() {
  foam.require(path_.join(__dirname, 'src/pom'), false, true);
  for ( var i = 0 ; i < 2 ; i++ ) {
    for ( var key in foam.UNUSED ) {
      try { foam.maybeLookup(key); } catch (x) {}
    }
  }
  globalThis.__harvestReady__();
};
