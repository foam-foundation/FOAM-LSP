/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Hash of the LSP's src/*.js and lib/read/*.js, foam3's src/foam/parse/*.js, which the
// grammars extend, plus the harvest worker (bin/harvest.js, HarvestMaker.js),
// which writes cache rows too: the source part of the disk cache key. The
// whole parse folder, so a class moving between its files still counts.
// opt_lspRoot defaults to this checkout.
module.exports = function sourceHash(foam3, opt_lspRoot) {
  var fs = require('fs'), path = require('path');
  var root = opt_lspRoot || path.join(__dirname, '..');
  var h = require('crypto').createHash('sha1');
  [ path.join(root, 'src'), path.join(root, 'lib', 'read'), path.join(foam3, 'src', 'foam', 'parse') ].forEach(function(dir) {
    fs.readdirSync(dir).filter(function(f) { return /\.js$/.test(f); }).sort().forEach(function(f) {
      h.update(f); h.update(fs.readFileSync(path.join(dir, f)));
    });
  });
  [ 'bin/harvest.js', 'HarvestMaker.js' ].forEach(function(f) {
    h.update(f); h.update(fs.readFileSync(path.join(root, f)));
  });
  return h.digest('hex');
};
