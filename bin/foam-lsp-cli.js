#!/usr/bin/env node
/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// One-shot structure questions about a worktree, answered without booting FOAM:
// well under a second (a context name reads every file: one to three), from the worktree's git manifest and the per-file facts
// shared by every worktree (lib/WorktreeIndex.js).
//
//   foam-lsp-cli.js [--root <dir>] [--text] [--limit N] [--subtypes] <command> [args]
//
//   def <Class | Class.member>     where it is declared, and for a class also where it is
//                                  refined (`refinedIn`). A refinement with a name of its own is
//                                  found by that name. A top-level class of a hand-written
//                                  .java file is found too (kind `java class`), not its members.
//                                  A function or constant of a foam.LIB is a member (kind
//                                  `method`), and so is what a refinement adds: one answer
//                                  for each file that declares it. The other files with a
//                                  foam.LIB of the name are in `alsoIn`
//   refs <Class>                   every place under src/ its id is written, outside comments, and its short
//                                  name in .java files that import it or see its package;
//                                  --subtypes adds the files that mention a subtype
//   refs <name>                    a name that is no class but a service, a DAO or a context key
//                                  (`userDAO`): its services.jrl row and every file that
//                                  writes it, each entry with `how`. Also reads journals/ and
//                                  the services.jrl files of deployment/ (no other journal there),
//                                  beside src/. `declared` is a deployment's row only when no
//                                  other file has one; the rest are in `alsoDeclared`
//   refs <Class.member>            by name, no types, in the files of the class, its subtypes
//                                  and the files that name one of them. references: sure
//                                  hits, this.m / self.m / this.M inside those classes' models
//                                  (not inner classes or strings), Class.M constants, in java
//                                  of the package without an import too, M alone in java of
//                                  those classes, and
//                                  a.B.m written in full (`named`), as a foam.LIB function is.
//                                  candidates: name matches that may be another class's member,
//                                  .m on any receiver, java getM()/setM()/isM(), m$:, a journal
//                                  key m: outside a string value, and this.m elsewhere. Each
//                                  entry says `how`. Java inside a journal string (a
//                                  serviceScript) is not searched
//   refs prints at most 200 references and 200 candidates (--limit N, 0 for all). When it cuts,
//   `more` has the full counts, and the count for each folder
//   symbols <query>                classes and members whose name contains the query
//   hierarchy <Class>              supertypes, implemented interfaces, direct subtypes, and
//                                  mixins / mixedInto where there are any
//   changes [path...]              per file: the classes and members it defines and
//                                  which other files mention each class (default:
//                                  the files that differ from HEAD: staged, unstaged,
//                                  untracked, and deleted, described from HEAD). Where git
//                                  does not know the folder it needs the paths (exit 3)
//   status [--prune]               files, cache hits, timings; --prune drops the cached facts
//                                  that no live worktree of the project holds any more, and any
//                                  other store (project, repository or version) unused for 7 days
//
// Hover, diagnostics and a member's usages through a receiver whose type only the
// registry knows need the foam-lsp MCP tools (the resident per-worktree daemon). Exit 0
// answered, 1 nothing found, 2 usage or a short name several classes share (refs and
// hierarchy print the candidates, as def does), 3 not answerable here.

// Node 24 before 24.22.0 has a V8 bug that ends the process in a garbage collection, with
// exit code 139 and no answer: about 3 in 10 cold calls on a busy Mac. It is in code that
// only V8's baseline compiler, Sparkplug, runs, so that compiler is off here, for this
// thread and its workers. A call takes as long as before (bench/cold-calls.js). Remove
// this when no one runs those versions: https://github.com/nodejs/node/issues/62393
require('v8').setFlagsFromString('--no-sparkplug');

var fs   = require('fs');
var path = require('path');

var WorktreeIndex = require('../lib/WorktreeIndex');
var factStore     = require('../lib/factStore');

var argv = process.argv.slice(2);
function flag(name, hasValue) {
  var i = argv.indexOf(name);
  if ( i === -1 ) return null;
  var v = hasValue ? argv[i + 1] : true;
  argv.splice(i, hasValue ? 2 : 1);
  return v;
}
var HELP = [
  'Answers where-is and who-uses questions about a FOAM checkout, with no server and no FOAM boot.',
  '',
  'usage: foam-lsp-cli.js [--root <dir>] [--text] [--limit N] [--subtypes] <command> [argument]',
  '',
  '  def <Class|Class.member>    where it is declared (and, for a class, refined)',
  '  refs <Class|Class.member>   where it is used; --subtypes adds files naming a subtype',
  '  refs <userDAO>              the same for a service, a DAO or a context key; also reads journals/ and the',
  '                              services.jrl files of deployment/ (no other journal there)',
  '  symbols <query>             classes and members whose name contains the query (--limit, default 20)',
  '  hierarchy <Class>           supertypes, interfaces, direct subtypes, mixins',
  '  changes [path...]           classes a file defines and who mentions them (default: uncommitted files)',
  '  status [--prune]            files, cache hits, timings; --prune drops unused cache entries',
  '',
  '--root <dir>  the project (default: the current folder)   --text  one line per result',
  'refs prints at most 200 references and 200 candidates, with the counts by folder when there are',
  'more: --limit N, 0 for all.',
  'Output is JSON. Lines and columns are 1-based. Not here: hover, diagnostics (use the MCP tools).',
  'Exit: 0 found, 1 nothing, 2 usage or an ambiguous short name, 3 needs the server, or changes needs',
  'paths (git knows nothing of the folder).',
  '',
  'example: node foam-lsp-cli.js --root ~/myapp --text refs foam.dao.ProxyDAO'
].join('\n');
if ( argv.indexOf('--help') !== -1 || argv.indexOf('-h') !== -1 ) { console.log(HELP); process.exit(0); }
var root  = path.resolve(flag('--root', true) || process.cwd());
var text  = flag('--text');
var subtypes = flag('--subtypes');
var prune = flag('--prune');
var asked = flag('--limit', true);
var limit = Number(asked) || 20;
var REFS  = 200;   // about 8,000 tokens; `refs foam.dao.DAO.put` is 213,000 in full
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

// Cuts the lists of a refs answer to the limit, and says what is left out and where it is.
function cut(out) {
  var max = /^\d+$/.test(asked) ? Number(asked) || Infinity : REFS;
  [ 'references', 'candidates' ].forEach(function(key) {
    var list = out[key];
    if ( ! list || list.length <= max ) return;
    var by = {};
    list.forEach(function(r) { var d = path.dirname(r.path); by[d] = ( by[d] || 0 ) + 1; });
    var dirs = Object.keys(by).sort(function(a, b) { return by[b] - by[a] || ( a < b ? -1 : 1 ); });
    var more = out.more || ( out.more = { say: 'cut: --limit N for more, --limit 0 for all' } );
    more[key] = { all: list.length, shown: max, folders: dirs.length, most: dirs.slice(0, 15).map(function(d) { return d + ' ' + by[d]; }) };
    // The project's own places first: foam3's many would push them out.
    var own = function(r) { return /^(src|journals|deployment)\//.test(r.path); };
    out[key] = list.filter(own).concat(list.filter(function(r) { return ! own(r); })).slice(0, max);
  });
  return out;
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
  var classes = cmd === 'refs' || cmd === 'hierarchy' ? idx.find(arg) : [];
  // An inherited member resolves to the same declaration from each class of that name.
  var defs = cmd === 'refs' && ! classes.length ? Array.from(new Map(idx.definition(arg).map(function(d) { return [ d.symbol, d ]; })).values()) : [];
  // A short name several classes share, for a class or for a member (Short.member).
  if ( classes.length > 1 || defs.length > 1 ) {
    console.log(render(classes.length ? idx.definition(arg) : defs));
    console.error(arg + ' names ' + Math.max(classes.length, defs.length) + ' ' + ( classes.length ? 'classes' : 'members' ) + ': ask again with one of the ids above.');
    process.exit(2);
  }
  if ( cmd === 'def' ) {
    out = idx.definition(arg);
    if ( ! out.length ) out = idx.refinementsNamed(arg);
  }
  else if ( cmd === 'refs' ) {
    out = defs.length ? idx.memberReferences(arg) : idx.references(arg, { subtypes: subtypes });
    if ( ! out.declared && ! out.references.length ) out = idx.contextReferences(arg) || out;
    // Nothing found for a member of a known class this index does not record, or a lowercase name nothing declares.
    var dot = arg.lastIndexOf('.'), owner = dot > 0 ? arg.slice(0, dot) : '';
    if ( ! defs.length && ! classes.length && ! out.references.length && ( ( owner && idx.find(owner).length ) || /\.[a-z]\w*$/.test(arg) ) ) {
      console.error(arg + ' names no member this index records (an inner class, a member of a hand-written java class, a member code adds at run time, or a misspelling): try foam_references.');
      process.exit(3);
    }
    if ( out.declared && ! out.references.length && out.symbol.indexOf('.') === -1 ) {
      console.error(out.symbol + ' has no dot in its name, and this index records only names with a dot: ask for one of its members, or try foam_references.');
      process.exit(3);
    }
  }
  else if ( cmd === 'symbols' ) out = idx.symbols(arg, limit * 5);
  else if ( cmd === 'hierarchy' ) out = idx.hierarchy(arg);
  else if ( cmd === 'changes' ) {
    if ( ! argv.length && ( idx.walked || idx.owner.git === false ) ) {
      console.error('git knows no checkout at ' + idx.roots.project + ', or is not installed, so nothing says what changed: name the paths.');
      process.exit(3);
    }
    if ( ! argv.length && idx.foam3Walked ) console.error('git knows no checkout at ' + idx.roots.foam3 + ': what changed there is not listed.');
    var paths = argv.length ? argv.map(function(p) { return path.isAbsolute(p) ? path.relative(idx.roots.project, p) : p; }) : idx.dirty;
    out = paths.map(function(p) { return idx.describe(p, limit) || { path: p, deleted: idx.gone.has(p), models: [] }; });
  }
  else if ( prune ) out = factStore.prune(idx.store, await WorktreeIndex.liveKeys(idx.owner));
  else out = {
    project: idx.roots.project, files: idx.files.length - idx.gone.size, classes: idx.defs.size,
    uncommitted: idx.dirty.length, unparsed: idx.broken,
    cacheHits: idx.hits, parsed: idx.misses, workers: idx.workers, store: idx.store, storeBytes: fs.existsSync(idx.store) ? fs.statSync(idx.store).size : 0, timing: idx.timing
  };
  var none = out == null || ( Array.isArray(out) && ! out.length ) || ( cmd === 'refs' && ! out.declared && ! out.references.length );
  console.log(render(cmd === 'refs' ? cut(out) : out));
  process.exitCode = none ? 1 : 0;
} )().catch(function(e) { console.error('foam-lsp-cli: ' + e.message); process.exit(2); });
