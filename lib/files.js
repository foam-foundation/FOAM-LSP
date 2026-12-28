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
// Logged once a file, since a search asks for the same one again and again.
function readText(p) {
  try { return fs.readFileSync(p, 'utf8'); }
  catch ( e ) {
    if ( e.code !== 'ENOENT' && ! told.has(p) ) require('../src/logError').logLspError('cannot read ' + p, e);
    told.add(p);
    return null;
  }
}

module.exports = { realPath: realPath, readText: readText };
