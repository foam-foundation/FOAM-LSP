/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Inference through a real lsp-start.js child on a small project of its own: a
// definition only inference can answer, before and after a saved edit, and with the
// inference child failing.

var h  = require('./_harness');
var cp = require('child_process'), os = require('os');
var test = h.test, section = h.section, fs = h.fs, path = h.path;

// The run covers all of foam3, on a machine the other groups are loading.
var RUN_WAIT_MS = 600000;

var root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'infer-')));
var out  = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'infer-')));
var put  = function(rel, text) {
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

fs.symlinkSync(h.roots.foam3, path.join(root, 'foam3'));
put('pom.js', "foam.POM({\n  name: 'root',\n  projects: [ { name: 'foam3/pom' }, { name: 'src/pom' } ]\n});\n");
put('src/pom.js', "foam.POM({\n  name: 'inf',\n  files: [\n" +
  FILES.map(function(f) { return "    { name: 'inf/" + f + "', flags: 'js' }"; }).join(',\n') + "\n  ]\n});\n");
put('src/inf/First.js', model('First', ",\n  properties: [ 'inferredName' ]"));
put('src/inf/Second.js', model('Second', ",\n  properties: [ 'inferredName' ]"));
put('src/inf/Helper.js', HELPER);
put('src/inf/Caller.js', caller('First'));
[ [ 'init', '-q' ], [ 'config', 'user.email', 't@t' ], [ 'config', 'user.name', 't' ], [ 'add', 'pom.js', 'src' ], [ 'commit', '-qm', 'init' ] ].
  forEach(function(a) { cp.execFileSync('git', [ '-C', root ].concat(a), { stdio: 'ignore' }); });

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
    ( preload ? [ '--require', preload ] : [] ).concat(path.join(__dirname, '..', 'bin', 'lsp-start.js'), path.join(root, 'pom')),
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

module.exports.done = (async function() {
  section('infer - through a real server');
  var s = server('cache'), broken;
  try {
    await open(s);
    var first = await until(async function() { return await opens(s) === 'First.js'; }, RUN_WAIT_MS);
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
  } catch ( e ) {
    test(false, 'infer server threw - ' + ( e && e.stack ? e.stack : e ));
  } finally {
    s.kill();
    if ( broken ) broken.kill();
    [ root, out ].forEach(function(d) { fs.rmSync(d, { recursive: true, force: true }); });
  }
})();
