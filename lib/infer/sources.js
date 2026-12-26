/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What a run reads: the .js and services.jrl files of the project and of its foam3.

var cp       = require('child_process');
var fs       = require('fs');
var path     = require('path');
var manifest = require('../manifest');
var resolve  = require('../resolveFoam');

function wanted(rel) {
  return /(^|\/)services\.jrl$/.test(rel) || /\.js$/.test(rel) && ! /(^|\/)pom\.js$/.test(rel);
}

// [ { rel, abs, sha } ]
async function list(root) {
  var files = await manifest.manifest(resolve(root));
  return files.filter(function(f) { return ! f.deleted && wanted(f.path); })
    .map(function(f) { return { rel: f.path, abs: f.abs, sha: f.sha, dirty: f.dirty }; })
    // The answers depend on the order the files are read in.
    .sort(function(a, b) { return a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0; });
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

// The texts of blobs git holds, as { rel: text }, one `git cat-file --batch` per
// repository. `wants`: [ { rel, sha } ]. A blob git does not have is left out.
function blobs(root, wants) {
  var roots = resolve(root), out = {};
  var inner = path.relative(roots.project, roots.foam3);
  var groups = new Map();
  wants.forEach(function(w) {
    var dir = inner && w.rel.indexOf(inner + '/') === 0 ? roots.foam3 : roots.project;
    if ( ! groups.has(dir) ) groups.set(dir, []);
    groups.get(dir).push(w);
  });
  groups.forEach(function(list, dir) {
    var data = cp.execFileSync('git', [ '-C', dir, 'cat-file', '--batch' ], { env: manifest.gitEnv(), maxBuffer: 1024 * 1024 * 1024,
      input: list.map(function(w) { return w.sha; }).join('\n') + '\n' });
    var at = 0;
    list.forEach(function(w) {
      var eol = data.indexOf(10, at), head = data.toString('latin1', at, eol).split(' ');
      at = eol + 1;
      if ( head[1] !== 'blob' ) return;
      out[w.rel] = data.toString('utf8', at, at + Number(head[2]));
      at += Number(head[2]) + 1;
    });
  });
  return out;
}

// The text the run behind `stored` ({ files }) read of each of `rels`: '' for a file it
// did not read; `kept` holds those git cannot give back.
function textsRead(root, stored, kept, rels) {
  var own = Object.prototype.hasOwnProperty, out = {}, wants = [];
  rels.forEach(function(rel) {
    if ( own.call(kept, rel) ) out[rel] = kept[rel];
    else if ( stored.files[rel] ) wants.push({ rel: rel, sha: stored.files[rel] });
    else out[rel] = '';
  });
  var got = blobs(root, wants);
  wants.forEach(function(w) {
    if ( ! own.call(got, w.rel) ) throw new Error('git no longer has what was read of ' + w.rel);
    out[w.rel] = got[w.rel];
  });
  return out;
}

module.exports = { list: list, shas: shas, sources: sources, wanted: wanted, textsRead: textsRead };
