/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The .js and .java files of the roots that hold one of some words: what find references
// binds. git reads them, else the folders are walked.

var cp       = require('child_process');
var fs       = require('fs');
var path     = require('path');
var manifest = require('./manifest');

var logLspError = require('../src/logError').logLspError;

var SKIP = { node_modules: true, build: true, target: true };

function grep(dir, words) {
  var args = [ '-C', dir, 'grep', '-l', '-z', '--untracked', '-w', '-F' ];
  words.forEach(function(w) { args.push('-e', w); });
  args.push('--', '*.js', '*.java');
  return new Promise(function(resolve) {
    cp.execFile('git', args, { env: manifest.gitEnv(), maxBuffer: 1 << 28 }, function(e, out) {
      // 1: no file matches.
      if ( e && e.code !== 1 ) {
        if ( e.code !== 128 ) logLspError('references: git grep in ' + dir, e);
        return resolve(walk(dir));
      }
      resolve(out.split('\0').filter(Boolean).map(function(f) { return path.join(dir, f); }));
    });
  });
}

// Every source file: the caller's own look for the words leaves the rest out.
function walk(dir) {
  var out = [], seen = new Set(), stack = [ dir ];
  while ( stack.length ) {
    var d = stack.pop(), real = fs.realpathSync(d);
    if ( seen.has(real) ) continue;
    seen.add(real);
    fs.readdirSync(d, { withFileTypes: true }).forEach(function(e) {
      if ( e.name.charAt(0) === '.' || SKIP[e.name] ) return;
      var p = path.join(d, e.name);
      if ( e.isDirectory() ) stack.push(p);
      else if ( /\.(js|java)$/.test(e.name) ) out.push(p);
    });
  }
  return out;
}

// Resolves to the real paths, each once, sorted.
function find(dirs, words) {
  return Promise.all(dirs.map(function(d) { return grep(d, words); })).then(function(lists) {
    var out = new Set();
    lists.forEach(function(list) {
      list.forEach(function(f) {
        try { out.add(fs.realpathSync(f)); }
        catch ( e ) { if ( e.code !== 'ENOENT' ) throw e; }
      });
    });
    return Array.from(out).sort();
  });
}

module.exports = { find: find };
