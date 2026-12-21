/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Per-file facts (lib/facts.js) keyed by content, in one file shared by every
// worktree and every checkout path: a blob sha names the same bytes wherever they
// sit, so a new worktree reads the facts of the files it has in common with the
// others and parses only the rest. The file name carries a hash of facts.js, so a
// change to the extraction starts a new store. One JSON line per entry, appended;
// a torn last line (two writers, a kill) is skipped on load, and each append starts
// on a new line so the torn one does not take the next entry with it.

var fs     = require('fs');
var os     = require('os');
var path   = require('path');
var crypto = require('crypto');

var facts    = require('./facts');
var manifest = require('./manifest');

function storeFile() {
  var dir = process.env.FOAM_LSP_CACHE_DIR || path.join(os.homedir(), '.cache', 'foam-lsp');
  var h   = crypto.createHash('sha1').update(fs.readFileSync(path.join(__dirname, 'facts.js'))).digest('hex').slice(0, 12);
  return path.join(dir, 'facts-' + h + '.jsonl');
}

// The extraction depends on the kind of file as well as its bytes.
function keyOf(relPath, sha) {
  return sha + ( /(^|\/)pom\.js$/.test(relPath) ? ':pom' : ':' + path.extname(relPath).slice(1) );
}

function load(file) {
  var map = new Map();
  var text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch ( e ) { if ( e.code === 'ENOENT' ) return map; throw e; }
  text.split('\n').forEach(function(line) {
    if ( ! line ) return;
    try { var e = JSON.parse(line); map.set(e.k, e.f); } catch ( err ) { require('../src/logError').logLspError('fact store: skipped a torn line', err); }
  });
  return map;
}

// A deleted file's blob, which a partial clone may not have; left out above MAX_SIZE, as a live file is.
function readable(f) {
  try { f.bytes = manifest.blobOf(f.repo, f.sha); }
  catch ( e ) { require('../src/logError').logLspError('fact store: no blob for deleted ' + f.path, e); return false; }
  return f.bytes.length <= manifest.MAX_SIZE;
}

// The facts of every file of a manifest: from the store, else extracted from the
// file and appended to it under the sha of the bytes read, which differs from the
// manifest's when the file was saved in between. Returns { byPath: Map path -> facts, hits, misses }.
function factsFor(files, opts) {
  opts = opts || {};
  var persist = ! process.env.FOAM_LSP_NO_CACHE;
  var file    = storeFile();
  var known   = persist ? load(file) : new Map();
  var fresh   = [];
  var byPath  = new Map();
  var hits = 0, misses = 0;
  files.forEach(function(f) {
    var key = keyOf(f.path, f.sha);
    if ( f.deleted && ! known.has(key) && ! readable(f) ) return;
    var fx  = known.get(key);
    if ( fx ) hits++;
    else {
      var buf  = f.deleted ? f.bytes : fs.readFileSync(f.abs);
      var read = keyOf(f.path, manifest.blobSha(buf));
      fx = known.get(read);
      if ( fx ) hits++;
      else {
        misses++;
        fx = facts.extract(f.path, buf.toString('utf8'));
        // A timeout depends on the machine's load, not on the bytes: it is not kept.
        if ( fx.x !== 'timeout' ) {
          known.set(read, fx);
          fresh.push(JSON.stringify({ k: read, f: fx }));
        }
      }
    }
    byPath.set(f.path, fx);
  });
  if ( persist && fresh.length ) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, '\n' + fresh.join('\n') + '\n');
  }
  return { byPath: byPath, hits: hits, misses: misses };
}

module.exports = { factsFor: factsFor, storeFile: storeFile, keyOf: keyOf };
