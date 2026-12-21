#!/usr/bin/env node
/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// One-shot structure questions about a worktree, answered without booting FOAM:
// well under a second, from the worktree's git manifest and the per-file facts
// shared by every worktree (lib/WorktreeIndex.js).
//
//   foam-lsp-cli.js [--root <dir>] [--text] [--limit N] [--subtypes] <command> [args]
//
//   def <Class | Class.member>     where it is declared
//   refs <Class>                   every place its id is written, outside comments;
//                                  --subtypes adds the files that mention a subtype
//   symbols <query>                classes and members whose name contains the query
//   hierarchy <Class>              supertypes, implemented interfaces, direct subtypes
//   changes [path...]              per file: the classes and members it defines and
//                                  which other files mention each class (default:
//                                  the files that differ from HEAD: staged, unstaged,
//                                  untracked, and deleted, described from HEAD)
//   status                         files, cache hits, timings
//
// Hover, a property's usages and diagnostics need the registry: use the foam-lsp
// MCP tools (the resident per-worktree daemon). Exit 0 answered, 1 nothing found,
// 2 usage or a short name several classes share (refs and hierarchy print the
// candidates, as def does), 3 not answerable here.

var path = require('path');

var WorktreeIndex = require('../lib/WorktreeIndex');

var argv = process.argv.slice(2);
function flag(name, hasValue) {
  var i = argv.indexOf(name);
  if ( i === -1 ) return null;
  var v = hasValue ? argv[i + 1] : true;
  argv.splice(i, hasValue ? 2 : 1);
  return v;
}
var root  = path.resolve(flag('--root', true) || process.cwd());
var text  = flag('--text');
var subtypes = flag('--subtypes');
var limit = Number(flag('--limit', true)) || 20;
var cmd   = argv.shift();
var arg   = argv[0];

function usage(msg) {
  console.error(( msg ? msg + '\n' : '' ) + 'usage: foam-lsp-cli.js [--root <dir>] [--text] [--limit N] def|refs|symbols|hierarchy|changes|status [args]');
  process.exit(2);
}

function render(result) {
  if ( ! text ) return JSON.stringify(result, null, 1);
  return ( Array.isArray(result) ? result : [ result ] ).map(function(r) {
    return typeof r === 'string' ? r : JSON.stringify(r);
  }).join('\n');
}

( async function() {
  if ( [ 'def', 'refs', 'symbols', 'hierarchy', 'changes', 'status' ].indexOf(cmd) === -1 ) {
    if ( [ 'hover', 'diagnostics', 'members', 'implementation' ].indexOf(cmd) !== -1 ) {
      console.error(cmd + ' needs the live registry: use the foam-lsp MCP tools (foam_' + cmd + ').');
      process.exit(3);
    }
    usage(cmd ? 'unknown command ' + cmd : '');
  }
  if ( cmd !== 'status' && cmd !== 'changes' && ! arg ) usage(cmd + ' needs an argument');

  var idx = await WorktreeIndex.open(root);
  var out;
  if ( ( cmd === 'refs' || cmd === 'hierarchy' ) && idx.find(arg).length > 1 ) {
    console.log(render(idx.definition(arg)));
    console.error(arg + ' names ' + idx.find(arg).length + ' classes: ask again with one of the ids above.');
    process.exit(2);
  }
  if ( cmd === 'def' ) out = idx.definition(arg);
  else if ( cmd === 'refs' ) {
    out = idx.references(arg, { subtypes: subtypes });
    if ( /\.[a-z]\w*$/.test(arg) && ! idx.defs.has(arg) && ! out.references.length ) {
      console.error(arg + ' looks like a member: usages of a member need the registry (foam_references).');
      process.exit(3);
    }
  }
  else if ( cmd === 'symbols' ) out = idx.symbols(arg, limit * 5);
  else if ( cmd === 'hierarchy' ) out = idx.hierarchy(arg);
  else if ( cmd === 'changes' ) {
    var paths = argv.length ? argv.map(function(p) { return path.isAbsolute(p) ? path.relative(idx.roots.project, p) : p; }) : idx.dirty;
    out = paths.map(function(p) { return idx.describe(p, limit) || { path: p, deleted: idx.gone.has(p), models: [] }; });
  }
  else out = {
    project: idx.roots.project, files: idx.files.length - idx.gone.size, classes: idx.defs.size,
    uncommitted: idx.dirty.length, unparsed: idx.broken,
    cacheHits: idx.hits, parsed: idx.misses, timing: idx.timing
  };
  console.log(render(out));
  var none = out == null || ( Array.isArray(out) && ! out.length ) || ( cmd === 'refs' && ! out.declared && ! out.references.length );
  process.exitCode = none ? 1 : 0;
} )().catch(function(e) { console.error('foam-lsp-cli: ' + e.message); process.exit(2); });
