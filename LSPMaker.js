/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// LSPMaker - starts FOAM LSP server after all models are loaded.

var path_ = require('path');

exports.description = 'starts FOAM LSP server for IDE integration';

exports.init = function() {
  console.error('[LSP] init');
  flags.loadFiles = true;
  flags.java      = true;
  flags.js        = true;
  // genjava gates the Java refinements that add javaCode / javaPostSet /
  // javaFactory / etc. to Method and Property (foam/src/pom.js:172).
  // Without it those slots are stripped during axiom normalisation and
  // the LSP can't see Java content on model objects. We're not generating
  // .java files here — just loading the refinements.
  flags.genjava   = true;

  // Before pmake loads the sources; FoamIndex.sourceKey_ hashes them again.
  try {
    globalThis.__foamLSPInitSourceHash__ = require('./src/sourceHash')(globalThis.__foamLSPRoots__.foam3);
  } catch ( e ) {
    require('./src/logError').logLspError('cache source hash at init', e);
  }
};

exports.end = function() {
  console.error('[LSP] Loading LSP models...');

  // Load LSP source files
  var lspPom = path_.join(__dirname, 'src/pom');
  foam.require(lspPom, false, true);

  // Promote all UNUSED Models to USED so FoamIndex can see them
  for ( var i = 0 ; i < 2 ; i++ ) {
    for ( var key in foam.UNUSED ) {
      try { foam.maybeLookup(key); } catch (x) {}
    }
  }

  // Build file index for go-to-definition
  var index = foam.parse.lsp.FoamIndex.create();
  var tf = Date.now();
  index.buildFileIndex();
  globalThis.__foamLSPIndex__ = index;
  if ( process.env.FOAM_LSP_TIMING ) {
    console.error('[LSP] [timing] buildFileIndex ' + (Date.now() - tf) + ' ms');
    timeIndexBuilds(index);
  }

  console.error('[LSP] ' + Object.keys(foam.USED).length + ' models loaded. Starting server...');
  if ( process.env.FOAM_LSP_DAEMON ) {
    // The daemon ends itself on a file written during its start (registryStaleReason).
    globalThis.__foamLSPBootFiles__ = null;
    require('./src/daemon').listen(process.env.FOAM_LSP_DAEMON);
    // The MCP server starts the daemon ahead of its first client, which sends 'initialized' only at connect.
    index.prewarmUsageIndexes();
  } else {
    require('./src/server').start();
  }
};

// FOAM_LSP_TIMING=1: log how long each lazy index build takes (bench/cold-start.js reads these).
function timeIndexBuilds(index) {
  [ 'buildSymbolIndex_', 'buildUsageIndex_', 'buildJavaUsageIndex_', 'buildStringUsageIndex_',
    'buildJrlUsageIndex_', 'buildViewSpecUsageIndex_', 'buildMemberUsageIndex_'
  ].forEach(function(name) {
    var orig = index[name];
    index[name] = function() {
      var t = Date.now();
      try { return orig.apply(this, arguments); }
      finally { console.error('[LSP] [timing] ' + name + ' ' + (Date.now() - t) + ' ms'); }
    };
  });
}
