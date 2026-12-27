/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// EXPERIMENT: write FTypechecks' files from the FOAM this server already has
// loaded, so the FTypechecks hook (the plugin's check.js) can skip its own slow
// FOAM load (about 4-5 s on a big app) after each edit.
//
// How the two meet, in <config dir>/.foam-check/:
//   - generator.json (written by check.js): the request. The app's package,
//     the level, and the file listing the journals to check.
//   - After a FOAM source file changes this module writes:
//       app.d.ts     the types (TypesFile.js)
//       report.json  the problems, in the plugin's format and with its rule
//                    names: style (TypingChecker), journal (JrlHandler),
//                    asserts and shapes (TypesFile)
//       lsp.json     which file versions it saw, and the request it answered
//   - check.js uses these when lsp.json saw the edited file's current version
//     and answers its request; otherwise it loads FOAM itself, as before.
//
// Each check exists once, here in the LSP: the plugin's report is built from
// the same checks the editor shows.
//
// Plain Node module (no FOAM boot cost), like FeatureConfig.js.
//
// Off unless the workspace has foam-check.config.json. It writes after an editor save, or
// after fs.watch sees an edit made outside the editor. Files that change together (a
// branch switch) get one write.
//
// Findings are kept per file while its mtime is unchanged; a journal's are dropped when a
// class changes. They live per process, not per server (states), so the next daemon
// client does not check every file again, and its full write is skipped when nothing the
// files depend on changed.
//
// A full write names a changed file in lsp.json only when FOAM built its classes
// (FoamIndex.holdsFile): a file FOAM refused has no findings, and the plugin must not
// read that as clean. The style list holds only classes this process loaded.

var fs   = require('fs');
var path = require('path');
var TypesFile = require('./TypesFile');

var CONFIG = 'foam-check.config.json';

// LSP diagnostic code -> the plugin's rule name (its rules.js).
var RULE = {
  'typing-property-no-class': 'property has no class',
  'typing-untyped-args':      'argument has no type',
  'typing-import-no-type':    'import has no type',
  'typing-dao-import-no-of':  'DAO import does not say what it holds',
  'jrl-row-split':            'row split over lines',
  'jrl-not-a-row':            'line read as a row',
  'jrl-row-unparsed':         'row does not parse',
  'jrl-row-trailing':         'text after the row',
  'jrl-rows-no-id':           'rows with no id',
  'jrl-unknown-class':        'unknown class',
  'jrl-unknown-key':          'unknown key'
};

// What this process knows about each config's files, shared by every server in it.
// A daemon starts one server per client: kept per server, the first write of each
// new client checked every source file again (11 s of a 12 s write on a big app).
//   seen      file -> mtimeMs the last types file included
//   memo      findings per file, see perFile
//   styleAt, journalAt   how much of the index's registryLog_ the memo reflects
//   seeded    a full write was done: seen holds the files loaded at boot
//   full      what the last write was made from and what it left on disk, when it
//             was a full one; null after any other write
var states = {};
function stateOf(cfgFile, cfgText) {
  var k = cfgFile + '\n' + cfgText;
  return states[k] || ( states[k] = { seen: {}, memo: {}, request: null, styleAt: 0, journalAt: 0, seeded: false, full: null } );
}

function create(opts) {
  var root = opts.root;
  var log  = opts.log || function() {};
  var cfgFile = process.env.FTYPECHECKS_CONFIG ||
    ( root && path.join(root, CONFIG) );
  if ( ! cfgFile || ! fs.existsSync(cfgFile) ) return null;

  var cfg, cfgText;
  try { cfgText = fs.readFileSync(cfgFile, 'utf8'); cfg = JSON.parse(cfgText); }
  catch ( e ) { log('[FTypechecks] ' + cfgFile + ': ' + e.message); return null; }

  var base = path.dirname(cfgFile);
  var app  = path.resolve(base, cfg.app || '.');
  // The server's FOAM is the app's FOAM only when it serves that app.
  if ( root && path.resolve(root) !== app ) {
    log('[FTypechecks] config app ' + app + ' is not this workspace ' + root + '; off');
    return null;
  }
  var work = path.join(base, '.foam-check');
  var dirs = ( cfg.sources || [] ).map(function(s) { return path.resolve(app, s); });
  var inSources = function(f) {
    return dirs.some(function(d) { return f.indexOf(d + path.sep) === 0; });
  };

  var state = stateOf(cfgFile, cfgText), seen = state.seen;
  var registryLog = function() { return ( opts.index && opts.index.registryLog_ ) || []; };
  // FOAM loaded every source file at boot, so a file unchanged since this process
  // started is already in the first types file. (One changed after the start may
  // have been loaded before or after the change: left out, the watcher sends it.)
  var bootTime = Date.now() - process.uptime() * 1000;

  function walk(d, ext, out) {
    var es; try { es = fs.readdirSync(d, { withFileTypes: true }); }
    catch ( e ) { log('[FTypechecks] cannot read ' + d + ': ' + e.message); return out; }
    es.forEach(function(x) {
      var f = path.join(d, x.name);
      if ( x.isDirectory() ) walk(f, ext, out);
      else if ( x.name.slice(-ext.length) === ext ) out.push(f);
    });
    return out;
  }
  var sourceFiles = function() {
    return dirs.filter(fs.existsSync).reduce(function(all, d) { return walk(d, '.js', all); }, []);
  };
  // The source files whose current version FOAM holds: at the first full write the
  // ones older than this process, and always the ones the index registered as they are
  // and FOAM did not refuse.
  function loadedNow() {
    var first = ! state.seeded, stats = ( opts.index && opts.index.registeredStats_ ) || {}, out = {};
    sourceFiles().forEach(function(f) {
      try {
        var st = fs.statSync(f), m = st.mtimeMs;
        if ( ( first && m < bootTime ) || ( stats[f] === m + ':' + st.size && opts.index.holdsFile(f) ) ) out[f] = m;
      } catch ( e ) { log('[FTypechecks] cannot read ' + f + ': ' + e.message); }
    });
    return out;
  }

  function stamps(files) {
    return files.map(function(f) {
      try { var st = fs.statSync(f); return f + ' ' + st.mtimeMs + ' ' + st.size; } catch ( e ) { return f + ' none'; }
    }).join('\n');
  }
  // The request, and the one client setting that changes what the report holds.
  function requestKey(g) {
    var c = opts.jrlHandler && opts.jrlHandler.featureConfig;
    return JSON.stringify(g) + ( ! c || c.enabled('diagnostics.journalRows') ? ' rows' : '' );
  }
  // Everything a full write is made from.
  function inputs(g) {
    return [ requestKey(g), registryLog().length, declared().join(), stamps(sourceFiles().concat(g.journals || [], readList(g.journals))) ].join('\n');
  }
  // check.js writes the first two itself when it falls back to its own FOAM load.
  function outputs() {
    return stamps([ 'app.d.ts', 'report.json', 'lsp.json' ].map(function(f) { return path.join(work, f); }));
  }
  function declared() { return opts.index ? opts.index.getIndexedClassIds() : []; }

  // The files whose style findings read these classes' axioms: their own and their
  // refinements'. A save logs the subclasses it rebuilt too (FoamIndex.rebuildDependents_).
  function readersOf(ids) {
    var index = opts.index, files = [];
    ids.forEach(function(id) {
      files.push(index.getFilePath(id));
      ( ( index.refinementIndex_ || {} )[id] || [] ).forEach(function(r) { files.push(r.path); });
    });
    return files;
  }

  function dropMemo(kind) {
    Object.keys(state.memo).forEach(function(k) { if ( k.indexOf(kind + ' ') === 0 ) delete state.memo[k]; });
  }

  function request() {
    var file = path.join(work, 'generator.json');
    if ( ! fs.existsSync(file) ) return null;          // check.js has not run yet
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch ( e ) { log('[FTypechecks] cannot read ' + file + ': ' + e.message); return null; }
  }
  function readList(file) {
    try { return file ? JSON.parse(fs.readFileSync(file, 'utf8')) : []; }
    catch ( e ) { log('[FTypechecks] cannot read ' + file + ': ' + e.message); return []; }
  }

  // Findings per file, kept while the file's mtime is unchanged: a write
  // re-checks only the files that changed. The findings are also read from the
  // live classes, so write() drops a journal's when a class changed, and a full
  // write drops the style findings that read a class registered again.
  var memo = state.memo;
  function perFile(kind, f, find) {
    var m; try { m = fs.statSync(f).mtimeMs; } catch ( e ) { return []; }
    var k = kind + ' ' + f;
    if ( ! memo[k] || memo[k].mtime !== m ) {
      var text = fs.readFileSync(f, 'utf8');
      memo[k] = { mtime: m, found: find(text) };
    }
    return memo[k].found;
  }

  // The typing rules over the package's classes this process loaded, as the
  // plugin reports them (a class FOAM did not load, a test class, it never sees).
  function styleOf(pkg) {
    if ( ! opts.typingChecker ) return [];
    return sourceFiles().reduce(function(all, f) {
      return all.concat(perFile('style', f, function(text) {
        var out = [];
        require('../lib/read/models').read(text).models.forEach(function(m) {
          var id = m.refines || ( m['package'] ? m['package'] + '.' : '' ) + m.name;
          if ( ! id || id.indexOf(pkg) !== 0 || ! foam.maybeLookup(id) ) return;
          opts.typingChecker.check(m, text).forEach(function(x) {
            out.push({ cls: id, member: x.name, rule: RULE[x.code], file: f });
          });
        });
        return out;
      }));
    }, []);
  }

  // The journal diagnostics, as the plugin reports them. The key (no line
  // number) lets the plugin's starting list survive edits above a row.
  function journalOf(files) {
    if ( ! opts.jrlHandler ) return [];
    return files.reduce(function(all, f) {
      return all.concat(perFile('journal', f, function(text) {
        var lines = text.split('\n');
        return opts.jrlHandler.handleDiagnostics(text, 'file://' + f).filter(function(d) {
          return RULE[d.code];
        }).map(function(d) {
          var line = d.range.start.line;
          return { file: f, line: line + 1, rule: RULE[d.code], detail: d.message,
                   key: d.code + '|' + ( lines[line] || '' ).trim().slice(0, 120) };
        });
      }));
    }, []);
  }

  // Write to a temp name, then rename: check.js may be reading the old file.
  function put(file, text) {
    var tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  }

  // Set while the watcher re-registers a batch of files: each one asks for a
  // write, and the batch gets one.
  var held = null;

  // changed: the files to answer for, or null for a full write (a server took the
  // watcher over), which is skipped when the files on disk already say it.
  function write(changed) {
    if ( held && changed ) { held.push.apply(held, changed); return true; }
    var g = request();
    if ( ! g ) return false;
    var t0 = Date.now(), madeFrom = changed ? null : inputs(g);
    if ( madeFrom && state.full && state.full.inputs === madeFrom && state.full.outputs === outputs() ) {
      log('[FTypechecks] types are current');
      return true;
    }
    state.full = null;
    var at = registryLog().length, req = requestKey(g);
    if ( state.request !== req ) { dropMemo('style'); dropMemo('journal'); state.request = req; }
    // A changed class can add or remove a key a journal row sets.
    if ( changed || state.journalAt !== at ) dropMemo('journal');
    state.journalAt = at;
    if ( ! changed ) {
      readersOf(registryLog().slice(state.styleAt)).forEach(function(f) { delete memo['style ' + f]; });
      state.styleAt = at;
    }
    // A file may have been checked before its class was registered (the start's catch-up).
    ( changed || [] ).forEach(function(f) { delete memo['style ' + f]; });
    var loaded = changed ? {} : loadedNow();
    var out = path.join(work, 'app.d.ts.' + process.pid + '.tmp');
    var r;
    try {
      r = TypesFile.generate({ out: out, level: g.level, 'package': g.style, log: log,
        declared: declared() });
      fs.renameSync(out, path.join(work, 'app.d.ts'));
      put(path.join(work, 'report.json'), JSON.stringify({
        'package': g.style,
        asserts:   r.asserts,
        style:     g.style ? styleOf(g.style) : [],
        journal:   journalOf(readList(g.journals)),
        shapes:    r.shapes
      }, null, 1));
    } catch ( e ) {
      log('[FTypechecks] write failed: ' + ( e.stack || e.message ));
      return false;
    }
    Object.assign(seen, loaded);
    if ( ! changed ) state.seeded = true;
    ( changed || [] ).forEach(function(f) {
      try { seen[f] = fs.statSync(f).mtimeMs; }
      catch ( e ) { log('[FTypechecks] cannot read ' + f + ': ' + e.message); }
    });
    put(path.join(work, 'lsp.json'), JSON.stringify({
      // generator echoes the request: these files answer that check.js.
      pid: process.pid, generator: g.generator, level: g.level,
      written: Date.now(), ms: Date.now() - t0, seen: seen
    }, null, 1));
    if ( madeFrom ) state.full = { inputs: madeFrom, outputs: outputs() };
    log('[FTypechecks] wrote types in ' + ( Date.now() - t0 ) + ' ms (' +
      r.classes + ' classes)' + ( changed ? ' after ' + changed.join(', ') : '' ));
    return true;
  }

  // Watch the checked folders: an edit made outside the editor (Claude Code's
  // Edit tool) reaches the server no other way. onChange re-registers the file.
  // One timer for all of them: a branch switch changes many files, and they
  // get one write, not one each. Returns a function that stops the watching.
  function watch(onChange) {
    var pending = {}, timer = null, turn = null, watchers = [];
    function flush() {
      var files = Object.keys(pending).filter(function(f) { return fs.existsSync(f); });
      pending = {};
      held = [];
      try { files.forEach(onChange); }
      finally {
        var changed = held;
        held = null;
        if ( changed.length ) write(changed);
      }
    }
    dirs.forEach(function(d) {
      if ( ! fs.existsSync(d) ) return;
      try {
        watchers.push(fs.watch(d, { recursive: true }, function(ev, name) {
          if ( ! name || ! /\.js$/.test(name) ) return;
          pending[path.join(d, name)] = true;
          clearTimeout(timer);
          clearImmediate(turn);
          // A busy process runs an expired timer before it reads the events already
          // waiting: flush only after one more turn brought none.
          timer = setTimeout(function() { turn = setImmediate(flush); }, 30);
        }));
      } catch ( e ) {
        log('[FTypechecks] cannot watch ' + d + ': ' + e.message);
      }
    });
    return function() {
      watchers.forEach(function(w) { w.close(); });
      clearTimeout(timer);
      clearImmediate(turn);
    };
  }

  return {
    app: app, inSources: inSources, write: write, watch: watch,
    // The file's current version is already in the types file.
    isCurrent: function(f) {
      try { return seen[f] === fs.statSync(f).mtimeMs; } catch ( e ) { return false; }
    }
  };
}

module.exports = { create: create, RULE: RULE };
