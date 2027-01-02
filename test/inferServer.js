/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Inference through a real lsp-start.js child on a small project of its own: a
// definition only inference can answer, before and after a saved edit, and with the
// inference child failing. Then a daemon: one inference client for its sessions.

var h  = require('./_harness');
var cp = require('child_process'), os = require('os'), net = require('net');
var test = h.test, section = h.section, fs = h.fs, path = h.path;

// The run covers all of foam3, on a machine the other groups are loading.
var RUN_WAIT_MS = 600000;

var folder = function() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'infer-'))); };
var put    = function(root, rel, text) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
var model = function(name, rest) { return "foam.CLASS({\n  package: 'inf',\n  name: '" + name + "'" + rest + "\n});\n"; };
// Two classes declare the name, so only the class of the receiver tells them apart.
var HELPER = model('Helper', ",\n  methods: [\n    function take(p) { return p.inferredName; }\n  ]");
var caller = function(cls) {
  return model('Caller', ",\n  requires: [ 'inf.Helper', 'inf." + cls + "' ],\n  methods: [\n    function go() { this.Helper.create().take(this." + cls + ".create()); }\n  ]");
};
var FILES = [ 'First', 'Second', 'Helper', 'Caller' ];

function project() {
  var root = folder();
  fs.symlinkSync(h.roots.foam3, path.join(root, 'foam3'));
  put(root, 'pom.js', "foam.POM({\n  name: 'root',\n  projects: [ { name: 'foam3/pom' }, { name: 'src/pom' } ]\n});\n");
  put(root, 'src/pom.js', "foam.POM({\n  name: 'inf',\n  files: [\n" +
    FILES.map(function(f) { return "    { name: 'inf/" + f + "', flags: 'js' }"; }).join(',\n') + "\n  ]\n});\n");
  put(root, 'src/inf/First.js', model('First', ",\n  properties: [ 'inferredName' ]"));
  put(root, 'src/inf/Second.js', model('Second', ",\n  properties: [ 'inferredName' ]"));
  put(root, 'src/inf/Helper.js', HELPER);
  put(root, 'src/inf/Caller.js', caller('First'));
  [ [ 'init', '-q' ], [ 'config', 'user.email', 't@t' ], [ 'config', 'user.name', 't' ], [ 'add', 'pom.js', 'src' ], [ 'commit', '-qm', 'init' ] ].
    forEach(function(a) { cp.execFileSync('git', [ '-C', root ].concat(a), { stdio: 'ignore' }); });
  return root;
}

// The saves of an editor and a commit are waited for 20 s and 5 s: too long for a test.
var out = folder(), root = project(), soon = path.join(out, 'soon.js');
fs.writeFileSync(soon,
  "var file = " + JSON.stringify(require.resolve('../lib/infer/client')) + ", client = require(file);\n" +
  "require.cache[file].exports = function(opt) { return client(Object.assign({ quietMs: 1000, gitMs: 500 }, opt)); };\n");

// Preloaded into the server's process: its inference children die instead of running.
var failing = path.join(out, 'failing.js');
fs.writeFileSync(failing,
  "var cp = require('child_process'), spawn = cp.spawn;\n" +
  "cp.spawn = function(cmd, args, opt) {\n" +
  "  if ( args && args.some(function(a) { return /lib.infer.child\\.js$/.test(a); }) ) args = [ '-e', 'console.error(\"boom\"); process.exit(1)' ];\n" +
  "  return spawn.call(this, cmd, args, opt);\n" +
  "};\n");

function server(cache, preload) {
  var env = Object.assign({}, process.env, { FOAM_LSP_CACHE_DIR: path.join(out, cache) });
  delete env.FOAM3_ROOT;
  delete env.FOAM_LSP_NO_INFER;
  delete env.FOAM_LSP_NO_CACHE;
  var child = cp.spawn(process.execPath,
    [ '--require', preload || soon ].concat(path.join(__dirname, '..', 'bin', 'lsp-start.js'), path.join(root, 'pom')),
    { cwd: root, env: env, stdio: [ 'pipe', 'pipe', 'pipe' ] });
  var buf = Buffer.alloc(0), waiting = {}, nextId = 1, self = { err: '' };
  child.stderr.on('data', function(c) { self.err += c; });
  child.stdout.on('data', function(chunk) {
    buf = Buffer.concat([ buf, chunk ]);
    for ( var end ; ( end = buf.indexOf('\r\n\r\n') ) !== -1 ; ) {
      var len = Number(/Content-Length: (\d+)/.exec(buf.slice(0, end))[1]);
      if ( buf.length < end + 4 + len ) return;
      var msg = JSON.parse(buf.slice(end + 4, end + 4 + len));
      buf = buf.slice(end + 4 + len);
      if ( waiting[msg.id] ) waiting[msg.id](msg);
    }
  });
  self.send = function(msg) {
    var body = JSON.stringify(Object.assign({ jsonrpc: '2.0' }, msg));
    child.stdin.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
  };
  self.request = function(method, params) {
    return new Promise(function(resolve, reject) {
      var id = nextId++;
      var timer = setTimeout(function() { reject(new Error('no answer to ' + method + '\n' + self.err.slice(-800))); }, 150000);
      waiting[id] = function(m) { clearTimeout(timer); resolve(m.result); };
      self.send({ id: id, method: method, params: params });
    });
  };
  self.kill = function() { child.kill(); };
  return self;
}

// A daemon whose inference children note their pid and stay until told to end.
async function daemonCases() {
  var root = project(), spawned = path.join(out, 'spawned'), staying = path.join(out, 'staying.js'), sock = path.join(out, 'd', 's.sock');
  var finish = path.join(out, 'finish');
  var stay = "setInterval(function() { if ( require('fs').existsSync(" + JSON.stringify(finish) + ") ) process.exit(0); }, 100)";
  fs.writeFileSync(staying,
    "var cp = require('child_process'), spawn = cp.spawn;\n" +
    "cp.spawn = function(cmd, args, opt) {\n" +
    "  var ours = args && args.some(function(a) { return /lib.infer.child\\.js$/.test(a); });\n" +
    "  var c = spawn.call(this, cmd, ours ? [ '-e', " + JSON.stringify(stay) + " ] : args, opt);\n" +
    "  if ( ours ) require('fs').appendFileSync(" + JSON.stringify(spawned) + ", c.pid + '\\n');\n" +
    "  return c;\n" +
    "};\n");
  var env = Object.assign({}, process.env, { FOAM_LSP_CACHE_DIR: path.join(out, 'daemon-cache'), FOAM_LSP_DAEMON: sock });
  delete env.FOAM3_ROOT;
  delete env.FOAM_LSP_NO_INFER;
  delete env.FOAM_LSP_NO_CACHE;
  delete env.FOAM_LSP_EXIT_ON_HEAD_CHANGE;
  var daemon = cp.spawn(process.execPath, [ '--require', soon, '--require', staying, path.join(__dirname, '..', 'bin', 'lsp-start.js'), path.join(root, 'pom') ],
    { cwd: root, env: env, stdio: [ 'pipe', 'ignore', 'pipe' ] });
  var err = '';
  daemon.stderr.on('data', function(c) { err += c; });
  var pids = function() { return fs.existsSync(spawned) ? fs.readFileSync(spawned, 'utf8').trim().split('\n').map(Number) : []; };
  var alive = function(pid) { try { process.kill(pid, 0); return true; } catch ( e ) { if ( e.code === 'ESRCH' ) return false; throw e; } };
  var sleep = function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); };
  var stop = function() {
    daemon.kill('SIGKILL');
    pids().filter(alive).forEach(function(pid) { process.kill(pid, 'SIGKILL'); });
  };
  // --bail ends the process inside a check. First, as another handler removes the folder that pids() reads.
  process.prependListener('exit', stop);
  // --jobs --bail ends the other processes with it, and no exit handler runs by itself then.
  var ended = function() { process.exit(1); };
  process.once('SIGTERM', ended);
  // A session that has initialized; destroy() drops it without a shutdown.
  var session = async function() {
    var c = net.connect(sock);
    var body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { rootUri: 'file://' + root, capabilities: {} } });
    c.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
    await new Promise(function(done, fail) { c.once('data', done); c.once('error', fail); });
    return c;
  };
  try {
    await until(async function() { return err.indexOf('daemon listening') !== -1; }, 150000);
    section('infer - the sessions of a daemon share one client');
    var sessions = [ await session(), await session(), await session() ];
    await until(async function() { return pids().length; }, 60000);
    await sleep(1000);
    test(pids().length === 1, 'three sessions start one child: ' + pids().length);
    sessions.forEach(function(c) { c.destroy(); });
    await sleep(1000);
    test(pids().filter(alive).length === 1, 'the run goes on when the last has gone');
    var meanwhile = await session();
    await sleep(2000);
    test(pids().length === 1, 'a session that joins then uses it: ' + pids().length);
    meanwhile.destroy();
    fs.writeFileSync(finish, '');
    var none = await until(async function() { return ! pids().some(alive); }, 30000);
    test(none, 'and none runs once it has ended');
    fs.rmSync(finish);

    put(root, 'src/inf/Second.js', model('Second', ",\n  properties: [ 'inferredName', 'more' ]"));
    cp.execFileSync('git', [ '-C', root, 'commit', '-aqm', 'more' ], { stdio: 'ignore' });
    // Two of the client's looks at git, also if `soon` no longer makes them quick. The other part takes longer.
    await sleep(11000);
    test(pids().length === 1, 'a commit with nobody connected starts none: ' + pids().length);
    var again = await session();
    await until(async function() { return pids().length > 1; }, 60000);
    test(pids().length === 2, 'the next session starts one: ' + pids().length);
    again.destroy();
    fs.writeFileSync(finish, '');
    test(await until(async function() { return ! pids().some(alive); }, 30000), 'and it ends with it');
  } finally {
    process.removeListener('exit', stop);
    process.removeListener('SIGTERM', ended);
    stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

var helperUri = 'file://' + path.join(root, 'src/inf/Helper.js');
var callerFile = path.join(root, 'src/inf/Caller.js'), callerUri = 'file://' + callerFile;

async function open(s) {
  await s.request('initialize', { processId: process.pid, rootUri: 'file://' + root, capabilities: {} });
  s.send({ method: 'initialized', params: {} });
  [ [ helperUri, HELPER ], [ callerUri, fs.readFileSync(callerFile, 'utf8') ] ].forEach(function(d) {
    s.send({ method: 'textDocument/didOpen', params: { textDocument: { uri: d[0], languageId: 'javascript', version: 1, text: d[1] } } });
  });
}

// The file definition of `p.inferredName` opens, or ''.
async function opens(s) {
  var lines = HELPER.split('\n'), line = lines.findIndex(function(l) { return l.indexOf('p.inferredName') !== -1; });
  var r = await s.request('textDocument/definition', { textDocument: { uri: helperUri },
    position: { line: line, character: lines[line].indexOf('p.inferredName') + 3 } });
  r = [].concat(r || [])[0];
  return r ? path.basename(r.uri || r.targetUri) : '';
}

async function until(done, ms) {
  var end = Date.now() + ms, got;
  while ( ! ( got = await done() ) && Date.now() < end ) await new Promise(function(r) { setTimeout(r, 500); });
  return got;
}

async function serverCases() {
  var s = server('cache'), broken;
  try {
    await open(s);
    var first = await until(async function() { return await opens(s) === 'First.js'; }, RUN_WAIT_MS);
    section('infer - through a real server');
    test(first, 'definition opens the class only inference knows' + ( first ? '' : '\n' + s.err.slice(-800) ));

    fs.writeFileSync(callerFile, caller('Second'));
    s.send({ method: 'textDocument/didChange', params: { textDocument: { uri: callerUri, version: 2 }, contentChanges: [ { text: caller('Second') } ] } });
    s.send({ method: 'textDocument/didSave', params: { textDocument: { uri: callerUri } } });
    var second = await until(async function() { return await opens(s) === 'Second.js'; }, RUN_WAIT_MS);
    test(second, 'and after a saved edit the class the edit hands over' + ( second ? '' : ': ' + await opens(s) + '\n' + s.err.slice(-800) ));
    s.kill();

    broken = server('broken-cache', failing);
    await open(broken);
    var said = await until(async function() { return /\[LSP\] infer: run exited 1\s+boom/.test(broken.err); }, 150000);
    test(said, 'a server whose inference child dies logs it' + ( said ? '' : '\n' + broken.err.slice(-800) ));
    test(await opens(broken) === '', 'and opens nothing where only inference could');
  } finally {
    s.kill();
    if ( broken ) broken.kill();
  }
}

// Side by side: each has a project of its own.
module.exports.done = Promise.all([ serverCases, daemonCases ].map(function(cases) {
  return cases().catch(function(e) { test(false, cases.name + ' threw - ' + ( e && e.stack ? e.stack : e )); });
})).then(function() {
  [ root, out ].forEach(function(d) { fs.rmSync(d, { recursive: true, force: true }); });
});
