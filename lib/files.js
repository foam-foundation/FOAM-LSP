/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

var fs = require('fs');
var told = new Set();

// The real path of a file; the path as given when the file is gone or its folder may not be read.
function realPath(p) {
  try { return fs.realpathSync(p); }
  catch ( e ) {
    if ( ! /^(ENOENT|ENOTDIR|EACCES|EPERM)$/.test(e.code) ) throw e;
    return p;
  }
}

// The text of a source file, or null when it cannot be read: one file does not end a search.
// Logged once until it can be read again, since a search asks for the same one again and again.
function readText(p) {
  try {
    var text = fs.readFileSync(p, 'utf8');
    told.delete(p);
    return text;
  } catch ( e ) {
    if ( e.code !== 'ENOENT' && ! told.has(p) ) {
      told.add(p);
      require('../src/logError').logLspError('cannot read ' + p, e);
    }
    return null;
  }
}

module.exports = { realPath: realPath, readText: readText };
