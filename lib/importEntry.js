/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// One entry of `imports:` written as a string, `[Type ]key[?][ as name]`, read with the
// pattern of foam.lang.Import's adapter (foam3 lang/ImportsExports.js).
var IMPORT = /(?:(?:([\w.$]+)\s+)(?!as\s))?([\w$]+\??)(?:\s+as\s+([\w$]+))?/;

module.exports = function importEntry(written) {
  var m = IMPORT.exec(written || '');
  if ( ! m ) return null;
  var key = m[2].replace('?', '');
  return { type: m[1] || null, key: key, name: m[3] || key };
};
