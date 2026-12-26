/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// FTypechecks.js (experiment): after a change it writes app.d.ts, report.json
// and lsp.json for the FTypechecks plugin, from this process's FOAM and the
// LSP's own checks (TypesFile, TypingChecker, JrlHandler).

var h = require('./_harness');
var test = h.test, section = h.section;
var fs = h.fs, path = h.path, os = require('os');
var FTypechecks = require('../src/FTypechecks');

section('FTypechecks');

var dir  = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-ftc-')));
var src  = path.join(dir, 'src', 'ftc', 'test');
var work = path.join(dir, '.foam-check');
fs.mkdirSync(src, { recursive: true });
fs.mkdirSync(work);

var model = [
  "foam.CLASS({",
  "  package: 'ftc.test',",
  "  name: 'Thing',",
  "  imports: [ 'plainImport' ],",
  "  properties: [ { name: 'count', value: 3 }, { class: 'String', name: 'label' } ],",
  "  methods: [ function go(a) { return a; } ]",
  "});"
].join('\n');
fs.writeFileSync(path.join(src, 'Thing.js'), model);
var savedSource = foam.sourceFile;
foam.sourceFile = path.join(src, 'Thing.js');  // loaded from its file, as at boot
eval(model);
foam.sourceFile = savedSource;
fs.writeFileSync(path.join(dir, 'things.jrl'),
  'p({"class":"ftc.test.Thing","id":1,"label":"a"}, "count":2)\np({"class":"ftc.test.Thing","nope":1})\n');
fs.writeFileSync(path.join(work, 'journals-all.json'), JSON.stringify([ path.join(dir, 'things.jrl') ]));
fs.writeFileSync(path.join(dir, 'foam-check.config.json'), JSON.stringify({ app: '.', 'package': 'ftc.test', sources: [ 'src/ftc/test' ] }));
fs.writeFileSync(path.join(work, 'generator.json'), JSON.stringify({
  generator: '/plugin/scripts/gen-types.js', app: dir, style: 'ftc.test', level: 'strict', journals: path.join(work, 'journals-all.json')
}));

var diag = foam.parse.lsp.handlers.DiagnosticsHandler.create({ index: h.index, cache: h.cache });
// A class the file index holds that this process did not load (a test class).
var indexStub = { getIndexedClassIds: function() { return [ 'ftc.test.unloaded.NotLoaded', 'ftc.test.Thing', 'bad..id' ]; } };
var jrl  = foam.parse.lsp.handlers.JrlHandler.create({ index: h.index });
var logs = [];
var ftc  = FTypechecks.create({ root: dir, log: function(m) { logs.push(m); }, cache: h.cache, typingChecker: diag.typingChecker, jrlHandler: jrl, index: indexStub });

test(ftc != null, 'ftypechecks: on in a workspace with foam-check.config.json');
test(FTypechecks.create({ root: os.tmpdir() }) === null, 'ftypechecks: off without one');
test(ftc && ftc.write([ path.join(src, 'Thing.js') ]) === true, 'ftypechecks: write succeeds' + ( logs.length ? ' (' + logs.join(' | ').slice(0, 300) + ')' : '' ));

var read = function(f) { try { return JSON.parse(fs.readFileSync(path.join(work, f), 'utf8')); } catch (e) { return null; } };
var dts = fs.existsSync(path.join(work, 'app.d.ts')) ? fs.readFileSync(path.join(work, 'app.d.ts'), 'utf8') : '';
test(/Thing/.test(dts) && /label/.test(dts), 'ftypechecks: app.d.ts declares the class and its properties');
test(/namespace unloaded \{\s*const NotLoaded: any;/.test(dts), 'ftypechecks: a class the index holds but FOAM did not load is named, as any');
test(! /namespace\s+\{/.test(dts), 'ftypechecks: an id with an empty part is left out');

var rep = read('report.json') || {};
var style = function(member, rule) { return ( rep.style || [] ).some(function(s) { return s.cls === 'ftc.test.Thing' && s.member === member && s.rule === rule; }); };
test(style('count', 'property has no class'), "ftypechecks: report.style uses the plugin's rule names (property)");
test(style('go', 'argument has no type'), "ftypechecks: report.style has the untyped method");
test(style('plainImport', 'import has no type'), 'ftypechecks: report.style has the untyped import');
test(! style('label', 'property has no class'), 'ftypechecks: a typed property is not reported');

var jr = function(rule) { return ( rep.journal || [] ).filter(function(j) { return j.rule === rule; }); };
test(jr('text after the row').length === 1 && jr('text after the row')[0].line === 1, 'ftypechecks: report.journal has the row with text after it, at its line');
test(jr('unknown key').length === 1 && jr('unknown key')[0].line === 2, 'ftypechecks: report.journal has the unknown key');
test(jr('unknown key')[0] && ! /\d/.test(jr('unknown key')[0].key.split('|')[0]), 'ftypechecks: a journal key carries no line number');
test(rep.shapes && rep.shapes['ftc.test.Thing'], 'ftypechecks: report.shapes has the class');

var lsp = read('lsp.json') || {};
test(lsp.generator === '/plugin/scripts/gen-types.js', 'ftypechecks: lsp.json echoes the request it answered');
test(lsp.seen && lsp.seen[path.join(src, 'Thing.js')] === fs.statSync(path.join(src, 'Thing.js')).mtimeMs, 'ftypechecks: lsp.json saw the changed file');
test(ftc && ftc.isCurrent(path.join(src, 'Thing.js')), 'ftypechecks: isCurrent after the write');

// PR #38 review: a journal's findings are read from the live classes, so a
// class that gains or loses a property changes them while the journal's own
// file stays as it was.
var redefine = function(text) {
  fs.writeFileSync(path.join(src, 'Thing.js'), text);
  var saved = foam.sourceFile;
  foam.sourceFile = path.join(src, 'Thing.js');
  try { eval(text); } finally { foam.sourceFile = saved; }
  if ( typeof h.index.invalidate === 'function' ) h.index.invalidate('ftc.test.Thing');
  ftc.write([ path.join(src, 'Thing.js') ]);
  rep = read('report.json') || {};
};
redefine(model.replace("{ class: 'String', name: 'label' }", "{ class: 'String', name: 'label' }, { class: 'Int', name: 'nope' }"));
test(jr('unknown key').length === 0, 'ftypechecks: a property the class gained is no longer an unknown key in report.journal (got ' + jr('unknown key').length + ')');
test(jr('text after the row').length === 1, 'ftypechecks: the journal\'s other findings stay after a class change');
redefine(model);
test(jr('unknown key').length === 1, 'ftypechecks: a property the class lost is an unknown key again (got ' + jr('unknown key').length + ')');

// A daemon starts one server per client. The next one to own the watcher asks for
// a full write: it reuses what this process knows, and skips a write that would
// say what the files on disk already say.
(function() {
  var thing = path.join(src, 'Thing.js'), child = path.join(src, 'More.js'), jrlFile = path.join(dir, 'things.jrl');
  var stub = {
    registryLog_: [], registeredStats_: {}, refinementIndex_: { 'ftc.test.Thing': [ { path: child } ] },
    getIndexedClassIds: function() { return [ 'ftc.test.Thing' ]; },
    getFilePath: function() { return thing; },
    holdsFile: function() { return true; }
  };
  var checked = [];
  var checker = { check: function(m, text) { checked.push(m.refines ? 'More' : m.name); return diag.typingChecker.check(m, text); } };
  var client = function() {
    checked = []; logs = [];
    return FTypechecks.create({ root: dir, log: function(m) { logs.push(m); }, cache: h.cache, typingChecker: checker, jrlHandler: jrl, index: stub });
  };
  var full = function() { var c = client(), ok = c.write(null); return ok && logs.some(function(m) { return /types are current/.test(m); }) ? 'skipped' : ok && logs.some(function(m) { return /wrote types/.test(m); }) ? 'wrote' : 'failed: ' + logs.join(' | '); };
  var later = function(f) { var t = new Date(Date.now() + 5000 + Math.floor(Math.random() * 1000)); fs.utimesSync(f, t, t); };
  fs.writeFileSync(child, "foam.CLASS({ package: 'ftc.test', name: 'More', refines: 'ftc.test.Thing', properties: [ { name: 'count' } ] });");

  var old = path.join(src, 'Old.js');
  fs.writeFileSync(old, '// old\n');
  fs.utimesSync(old, 1e9, 1e9);
  test(client().isCurrent(thing), 'ftypechecks: a new client knows the files the last one answered for');
  test(full() === 'wrote' && checked.join() === 'More', 'ftypechecks: the first full write after an edit checks only the files no client checked (got ' + checked.join() + ')');
  test(read('lsp.json').seen[old] === fs.statSync(old).mtimeMs, 'ftypechecks: a file older than this process is answered for after the first full write, also when an edit was written before it');
  test(full() === 'skipped' && ! checked.length, 'ftypechecks: the next full write is skipped when nothing changed (' + logs.join(' | ') + ')');

  fs.writeFileSync(path.join(work, 'report.json'), '{}');
  test(full() === 'wrote' && ( read('report.json') || {} ).shapes, 'ftypechecks: a report the plugin wrote over is written again');
  test(full() === 'skipped', 'ftypechecks: and then skipped again');
  fs.appendFileSync(jrlFile, 'p({"class":"ftc.test.Thing","nope2":1})\n');
  test(full() === 'wrote' && /nope2/.test(JSON.stringify(read('report.json').journal)), 'ftypechecks: a changed journal is written');

  later(thing);
  test(full() === 'wrote' && ! client().isCurrent(thing), 'ftypechecks: a changed file FOAM did not take again is not answered for');
  var st = fs.statSync(thing);
  stub.registeredStats_[thing] = st.mtimeMs + ':' + st.size;
  stub.registryLog_ = [ 'ftc.test.Thing' ];
  test(full() === 'wrote' && client().isCurrent(thing), 'ftypechecks: once the index registered it again, it is');
  stub.registryLog_ = stub.registryLog_.concat('ftc.test.Thing');
  test(full() === 'wrote' && checked.sort().join() === 'More,Thing', 'ftypechecks: a class registered again is checked again, with its refinements (got ' + checked.join() + ')');
  var req = path.join(work, 'generator.json'), was = fs.readFileSync(req, 'utf8');
  fs.writeFileSync(req, was.replace('strict', 'foam'));
  test(full() === 'wrote' && read('lsp.json').level === 'foam', 'ftypechecks: another request is written');
  fs.writeFileSync(req, was);
  fs.rmSync(child);
  fs.rmSync(old);
  logs = [];
})();

// PR #53 review: what the next client's full write says after edits made with no
// client connected. The daemon registers the changed files again at the connect,
// so these go through the real index, not a stub.
(function() {
  var ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-ftc-next-'))), index = h.index;
  var p_ = function(n) { return path.join(ws, 'src', n + '.js'); };
  var out = function(f) { return JSON.parse(fs.readFileSync(path.join(ws, '.foam-check', f), 'utf8')); };
  var cls = function(name, prop, refines) {
    return "foam.CLASS({ package: 'ftc.next', name: '" + name + "', " + ( refines ? "refines: 'ftc.next." + refines + "', " : '' ) + "properties: [ { " + prop + " } ] });\n";
  };
  var texts = {
    Thing: cls('Thing', "name: 'count'"), ThingRefine: cls('ThingRefine', "class: 'String', name: 'extra'", 'Thing'),
    Plain: cls('Plain', "class: 'String', name: 'a'")
  };
  var names = Object.keys(texts), realJrl = index.findWorkspaceJrlFiles_, realSource = foam.sourceFile;
  var pom = { path: path.join(ws, 'pom.js'), location: ws, files: names.map(function(n) { return { name: 'src/' + n }; }) };
  // The app's other classes are not what this asks about.
  var view = Object.create(index);
  view.getIndexedClassIds = function() { return names.map(function(n) { return 'ftc.next.' + n; }); };
  var rowsOn = true, lines = [];
  var full = function() {
    lines = [];
    var client = FTypechecks.create({
      root: ws, log: function(m) { lines.push(m); }, cache: h.cache, typingChecker: diag.typingChecker, index: view,
      jrlHandler: foam.parse.lsp.handlers.JrlHandler.create({ index: index, featureConfig: { enabled: function() { return rowsOn; } } })
    });
    client.write(null);
  };
  // An edit, then what the daemon does at the next connect, then that client's full write.
  var edit = function(n, text) {
    fs.writeFileSync(p_(n), text);
    index.buildFileIndex();
    index.reregisterChanged();
    full();
  };
  var named    = function(n) { return out('lsp.json').seen[p_(n)] === fs.statSync(p_(n)).mtimeMs; };
  var noClass  = function() { return out('report.json').style.filter(function(s) { return s.cls === 'ftc.next.Thing' && s.member === 'count' && s.rule === 'property has no class'; }).length; };
  var trailing = function() { return out('report.json').journal.filter(function(j) { return j.rule === 'text after the row'; }).length; };
  try {
    fs.mkdirSync(path.join(ws, 'src'));
    fs.mkdirSync(path.join(ws, '.foam-check'));
    var past = new Date(Date.now() - 3600000);
    names.forEach(function(n) {
      fs.writeFileSync(p_(n), texts[n]);
      fs.utimesSync(p_(n), past, past);
      foam.sourceFile = p_(n); eval(texts[n]);
    });
    foam.sourceFile = realSource;
    fs.writeFileSync(pom.path, '// read through foam.poms\n');
    fs.writeFileSync(path.join(ws, 'rows.jrl'), 'p({"class":"ftc.next.Plain","a":"x"}, "a":2)\n');
    fs.writeFileSync(path.join(ws, 'journals.json'), JSON.stringify([ path.join(ws, 'rows.jrl') ]));
    fs.writeFileSync(path.join(ws, 'foam-check.config.json'), JSON.stringify({ app: '.', 'package': 'ftc.next', sources: [ 'src' ] }));
    fs.writeFileSync(path.join(ws, '.foam-check', 'generator.json'), JSON.stringify({ generator: 'g', app: ws, style: 'ftc.next', level: 'strict', journals: path.join(ws, 'journals.json') }));
    foam.poms.push(pom);
    index.findWorkspaceJrlFiles_ = function() { return []; };
    index.buildFileIndex();
    index.snapshotRegistered(Date.now());

    rowsOn = false;
    full();
    test(noClass() === 1 && trailing() === 0, 'ftypechecks next client: the first write has the untyped property, and no row findings with diagnostics.journalRows off');
    rowsOn = true;
    full();
    test(trailing() === 1, 'ftypechecks next client: turning diagnostics.journalRows on is written (' + lines.join(' | ') + ')');
    full();
    test(/types are current/.test(lines.join()), 'ftypechecks next client: the same flag again is skipped (' + lines.join(' | ') + ')');

    edit('ThingRefine', cls('ThingRefine', "class: 'Int', name: 'count'", 'Thing'));
    test(noClass() === 0, 'ftypechecks next client: a class given in a refinement clears the finding in the refined file');
    test(named('ThingRefine'), 'ftypechecks next client: a refinement FOAM took is answered for (its own id never resolves)');
    edit('ThingRefine', cls('ThingRefine', "class: 'Strng', name: 'count'", 'Thing'));
    test(! named('ThingRefine'), 'ftypechecks next client: a refinement FOAM refused is not answered for');

    edit('Plain', cls('Plain', "class: 'Strng', name: 'a'"));
    test(! named('Plain'), 'ftypechecks next client: a class FOAM refused is not answered for');
    full();
    test(! named('Plain'), 'ftypechecks next client: nor by the client after that');
    edit('Plain', cls('Plain', "class: 'Int', name: 'a'"));
    test(named('Plain'), 'ftypechecks next client: once fixed, it is');
  } catch ( e ) {
    test(false, 'ftypechecks next client: ' + e.stack);
  } finally {
    foam.sourceFile = realSource;
    if ( foam.poms.indexOf(pom) !== -1 ) foam.poms.splice(foam.poms.indexOf(pom), 1);
    index.findWorkspaceJrlFiles_ = realJrl;
    [ 'registeredStats_', 'registeredIds_', 'registeredModels_', 'registeredPoms_', 'registeredJournals_' ].forEach(function(k) { delete index[k]; });
    index.buildFileIndex();
    index.invalidateSymbolIndex_();
    fs.rmSync(ws, { recursive: true, force: true });
  }
})();

// A package of a large app has more lines than one call can take as arguments.
(function() {
  var out = path.join(os.tmpdir(), 'lsp-ftc-big-' + process.pid + '.d.ts'), n = 400000;
  try {
    for ( var i = 0 ; i < n ; i++ ) foam.util['bigListEntry' + i] = 1;
    require('../src/TypesFile').generate({ out: out });
    test(fs.readFileSync(out, 'utf8').indexOf('const bigListEntry' + ( n - 1 ) + ': any;') !== -1,
      'ftypechecks types: a package with 400,000 members is written');
  } catch ( e ) {
    test(false, 'ftypechecks types: a package with 400,000 members is written (' + e.message + ')');
  } finally {
    for ( var j = 0 ; j < n ; j++ ) delete foam.util['bigListEntry' + j];
    fs.rmSync(out, { force: true });
  }
})();

// The batching, with the events driven here: the second one is waiting to be read
// while the process is busy for longer than the watcher's 30 ms.
function lateEvent(turns, done) {
  var listener, real = fs.watch, before = wrote().length;
  fs.watch = function(d, o, cb) { listener = cb; return { close: function() {} }; };
  try { var stop = ftc.watch(function(f) { ftc.write([ f ]); }); }
  finally { fs.watch = real; }
  setImmediate(function() {
    listener('change', 'One.js');
    fs.stat(__filename, function() { listener('change', 'Two.js'); });
    var until = Date.now() + 100;
    while ( Date.now() < until ) {}
    turns(10, function() { return false; }, function() {   // turns, so a second write is not cut off
      var after = wrote().slice(before);
      stop();
      test(after.length === 1, 'ftypechecks watch: files changed together get one write (got ' + after.length + ')');
      test(after[0] && /One\.js/.test(after[0]) && /Two\.js/.test(after[0]), 'ftypechecks watch: the one write names both files');
      done();
    });
  });
}

// PR #38 review: many files changed at once (a branch switch) get one write.
var wrote = function() { return logs.filter(function(m) { return /wrote types/.test(m); }); };
var watchDone = new Promise(function(resolve) {
  var before = wrote().length, asked = [];
  ftc.watch(function(f) { asked.push(path.basename(f)); ftc.write([ f ]); });
  // Every wait here is counted in turns of the event loop, not in
  // milliseconds. A 500 ms timer can run out while the process is busy, and
  // it then fires before the watcher's events are read: all three tests fail
  // with nothing asked and no write. A nightly run failed that way once, and
  // a 600 ms busy loop after the timer is set fails that way every time. A
  // turn cannot run out: between two of them the loop reads its file events.
  var turns = function(n, until, then) {
    if ( n === 0 || until() ) { then(); return; }
    setTimeout(function() { turns(n - 1, until, then); }, 20);
  };
  var never    = function() { return false; };
  var bothSeen = function() {
    return asked.indexOf('One.js') !== -1 && asked.indexOf('Two.js') !== -1 && wrote().length > before;
  };
  turns(5, never, function() {          // the watcher is listening
    fs.writeFileSync(path.join(src, 'One.js'), '// one\n');
    fs.writeFileSync(path.join(src, 'Two.js'), '// two\n');
    turns(500, bothSeen, function() {   // the watcher's write, or 500 turns without one
      turns(10, never, function() {     // a second write would have come by now
        var after = wrote().slice(before);
        test(asked.indexOf('One.js') !== -1 && asked.indexOf('Two.js') !== -1, 'ftypechecks watch: each changed file is re-registered (got ' + asked.join() + ')');
        // How many writes depends on how far apart the system delivers the events: see below.
        test(/One\.js/.test(after.join()) && /Two\.js/.test(after.join()), 'ftypechecks watch: the writes name both files');
        lateEvent(turns, function() {
          fs.rmSync(dir, { recursive: true, force: true });
          resolve();
        });
      });
    });
  });
});

// PR #37 review: a FOAM file changed on disk while the editor holds unsaved
// text for it. reindexFromDisk_ re-registers the disk text, and while it runs
// the document IS the disk text, so the diagnostics it pushes sit on the disk
// text's lines. Once the editor's text is back, the last push for the file
// must be the editor's own.
var laneDone = h.withServerLane(async function() {
  var origWrite = process.stdout.write;
  var ws = null;
  // On a cold cache the prewarm on 'initialized' starts a worker harvest and index builds, which would
  // run beside the watch test above, whose batching check counts event-loop turns.
  var noPrewarm = process.env.FOAM_LSP_NO_PREWARM;
  process.env.FOAM_LSP_NO_PREWARM = '1';
  try {
    var frames = [], inBuf = Buffer.alloc(0);
    process.stdout.write = function(chunk) {
      inBuf = Buffer.concat([ inBuf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8') ]);
      while ( true ) {
        var headerEnd = inBuf.indexOf('\r\n\r\n');
        if ( headerEnd === -1 ) break;
        var m = /Content-Length:\s*(\d+)/i.exec(inBuf.slice(0, headerEnd).toString('utf8'));
        if ( ! m ) { inBuf = inBuf.slice(headerEnd + 4); continue; }
        var len = parseInt(m[1], 10), bodyStart = headerEnd + 4;
        if ( inBuf.length < bodyStart + len ) break;
        try { frames.push(JSON.parse(inBuf.slice(bodyStart, bodyStart + len).toString('utf8'))); } catch (e) { /* not JSON: not ours */ }
        inBuf = inBuf.slice(bodyStart + len);
      }
      return true;
    };
    var send = function(msg) {
      var json = JSON.stringify(msg);
      process.stdin.emit('data', Buffer.from('Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json, 'utf8'));
    };
    var waitFor = function(pred, what) {
      return new Promise(function(resolve, reject) {
        var deadline = Date.now() + h.WAIT_MS;
        (function poll() {
          for ( var i = 0 ; i < frames.length ; i++ ) if ( pred(frames[i], i) ) return resolve(frames[i]);
          if ( Date.now() > deadline ) return reject(new Error('timed out waiting for ' + what));
          setTimeout(poll, 10);
        })();
      });
    };

    section('FTypechecks — a change on disk keeps the editor text\'s diagnostics');
    ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-ftc-lane-')));
    fs.mkdirSync(path.join(ws, 'src'));
    fs.writeFileSync(path.join(ws, 'foam-check.config.json'), JSON.stringify({ app: '.', 'package': 'ftc.lane', sources: [ 'src' ] }));
    var file = path.join(ws, 'src', 'Shifted.js'), uri = 'file://' + file;
    var editorText = [
      "foam.CLASS({",
      "  package: 'ftc.lane',",
      "  name: 'Shifted',",
      "  properties: [",
      "    { name: 'count', value: 3 }",
      "  ]",
      "});"
    ].join('\n');
    var diskText = '\n\n\n' + editorText;          // the same class, three lines lower
    fs.writeFileSync(file, editorText);

    process.stdin.removeAllListeners('data');
    require('../src/server').start();
    process.stdin.removeAllListeners('end');
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { rootUri: 'file://' + ws, capabilities: {} } });
    await waitFor(function(f) { return f.id === 1 && f.result; }, 'the initialize response');
    send({ jsonrpc: '2.0', method: 'initialized', params: {} });
    send({ jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
      textDocument: { uri: uri, languageId: 'javascript', version: 1, text: editorText } } });
    var isPush = function(f) { return f.method === 'textDocument/publishDiagnostics' && f.params.uri === uri; };
    var lines = function(f) {
      return f.params.diagnostics.filter(function(d) { return d.code === 'typing-property-no-class'; })
        .map(function(d) { return d.range.start.line; });
    };
    var opened = await waitFor(isPush, 'the didOpen push');
    test(lines(opened).join() === '4', 'ftypechecks lane: the open document gets its warning on line 4 (got ' + lines(opened) + ')');

    // Another tool writes the file; the editor keeps its unsaved text.
    var before = frames.length;
    await new Promise(function(r) { setTimeout(r, 100); });   // a new mtime
    fs.writeFileSync(file, diskText);
    await waitFor(function(f, i) { return i >= before && isPush(f); }, 'a push after the change on disk');
    await new Promise(function(r) { setTimeout(r, 300); });   // any push that follows it
    var pushes = frames.slice(before).filter(isPush);
    var last = pushes[pushes.length - 1];
    test(lines(last).join() === '4',
      'ftypechecks lane: after a change on disk, the last push is on the editor text\'s lines (line 4, got ' + lines(last) + ' over ' + pushes.length + ' pushes)');
  } catch (e) {
    test(false, 'ftypechecks lane threw: ' + ( e && e.stack ? e.stack : e ));
  } finally {
    if ( noPrewarm === undefined ) delete process.env.FOAM_LSP_NO_PREWARM; else process.env.FOAM_LSP_NO_PREWARM = noPrewarm;
    process.stdout.write = origWrite;
    process.stdin.removeAllListeners('data');
    process.stdin.removeAllListeners('end');
    process.stdin.pause();
    if ( ws ) fs.rmSync(ws, { recursive: true, force: true });
  }
});

// The start's catch-up registers a file's class after a full write has checked
// the file: the write for that file checks it again. In a workspace of its own,
// for what a write remembers is per workspace.
(function() {
  var ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-ftc-late-')));
  var late = path.join(ws, 'src', 'Late.js'), text = model.replace("name: 'Thing'", "name: 'Late'"), saved = foam.sourceFile;
  try {
    fs.mkdirSync(path.join(ws, 'src'));
    fs.mkdirSync(path.join(ws, '.foam-check'));
    fs.writeFileSync(late, text);
    fs.writeFileSync(path.join(ws, 'foam-check.config.json'), JSON.stringify({ app: '.', 'package': 'ftc.test', sources: [ 'src' ] }));
    fs.writeFileSync(path.join(ws, '.foam-check', 'generator.json'), JSON.stringify({ generator: 'g', app: ws, style: 'ftc.test', level: 'strict' }));
    var client = FTypechecks.create({ root: ws, log: function() {}, cache: h.cache, typingChecker: diag.typingChecker, index: indexStub });
    var found = function() {
      return JSON.parse(fs.readFileSync(path.join(ws, '.foam-check', 'report.json'), 'utf8')).style.filter(function(s) { return s.cls === 'ftc.test.Late'; }).length;
    };
    client.write(null);
    var unchecked = found();
    foam.sourceFile = late;
    eval(text);
    client.write([ late ]);
    test(unchecked === 0 && found() > 0, 'ftypechecks: a class registered after the full write gets its style findings (' + unchecked + ', ' + found() + ')');
  } finally {
    foam.sourceFile = saved;
    fs.rmSync(ws, { recursive: true, force: true });
  }
})();

// An app's namespace can hold more lines than one push(...) takes arguments.
(function() {
  var ids = [];
  for ( var i = 0 ; i < 200000 ; i++ ) ids.push('ftc.big.C' + i);
  var out = path.join(work, 'big.d.ts'), error = null;
  try { require('../src/TypesFile').generate({ out: out, level: 'strict', 'package': 'ftc.test', declared: ids }); }
  catch ( e ) { error = e.message; }
  test(! error, 'ftypechecks: 200000 names in one namespace are written (got ' + error + ')');
})();

module.exports = { done: Promise.all([ laneDone, watchDone ]) };
