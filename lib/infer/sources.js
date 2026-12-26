/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What a run reads: the .js and services.jrl files of the project and of its foam3.

var fs       = require('fs');
var manifest = require('../manifest');
var resolve  = require('../resolveFoam');

function wanted(rel) {
  return /(^|\/)services\.jrl$/.test(rel) || /\.js$/.test(rel) && ! /(^|\/)pom\.js$/.test(rel);
}

// [ { rel, abs, sha } ]
async function list(root) {
  var files = await manifest.manifest(resolve(root));
  return files.filter(function(f) { return ! f.deleted && wanted(f.path); })
    .map(function(f) { return { rel: f.path, abs: f.abs, sha: f.sha, dirty: f.dirty }; });
}

function shas(files) {
  var out = {};
  files.forEach(function(f) { out[f.rel] = f.sha; });
  return out;
}

// The files as project.run() takes them; `read` notes the sha of the bytes it gave.
function sources(files, seen) {
  return files.map(function(f) {
    return { rel: f.rel, read: function() {
      var bytes = fs.readFileSync(f.abs);
      if ( seen ) seen[f.rel] = manifest.blobSha(bytes);
      return bytes.toString('utf8');
    } };
  });
}

module.exports = { list: list, shas: shas, sources: sources, wanted: wanted };
