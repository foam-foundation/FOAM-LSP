/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The real path of a file; the path as given when the file is gone or its folder may not be read.
module.exports = function realPath(p) {
  try { return require('fs').realpathSync(p); }
  catch ( e ) {
    if ( ! /^(ENOENT|ENOTDIR|EACCES|EPERM)$/.test(e.code) ) throw e;
    return p;
  }
};
