/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The service names a context holds, from the text of the services.jrl files:
// name -> { of: the class of its records, client: the class a client gets }.

var NAME   = /["']?name["']?\s*:\s*["']([\w.]+)["']/;
var OF     = /["']?of["']?\s*:\s*\\?["']([\w.]+)\\?["']/;
var SET_OF = /setOf\(\s*([\w.]+)\.getOwnClassInfo/;
var CLIENT = /["']class\\?["']\s*:\s*\\?["']([\w.]+)/;

module.exports = function services(text, out) {
  text.split(/^p\(\{/m).slice(1).forEach(function(row) {
    var name = NAME.exec(row);
    if ( ! name || Object.prototype.hasOwnProperty.call(out, name[1]) ) return;
    var of = OF.exec(row) || SET_OF.exec(row);
    var client = CLIENT.exec(( /"client"\s*:([\s\S]*)/.exec(row) || [] )[1] || '');
    out[name[1]] = { of: of ? of[1] : null, client: client && client[1] || null };
  });
  return out;
};
