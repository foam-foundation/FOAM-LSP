/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// A hash of every .js the LSP runs (src/, lib/, bin/ and the two makers), so an
// update reaches a new resident daemon and new disk caches.

var fs   = require('fs');
var path = require('path');
var crypto = require('crypto');

var ROOT = path.join(__dirname, '..');

function lspVersion() {
  var files = [ 'LSPMaker.js', 'HarvestMaker.js' ];
  var walk = function(rel) {
    fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true }).forEach(function(e) {
      var r = path.join(rel, e.name);
      if ( e.isDirectory() ) walk(r);
      else if ( /\.js$/.test(e.name) ) files.push(r);
    });
  };
  [ 'src', 'lib', 'bin' ].forEach(walk);
  var h = crypto.createHash('sha1');
  files.sort().forEach(function(f) { h.update(f); h.update(fs.readFileSync(path.join(ROOT, f))); });
  return h.digest('hex');
}

module.exports = lspVersion;
