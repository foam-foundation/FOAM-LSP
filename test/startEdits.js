/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Files edited, added and removed after the boot read them and before the server
// listens: a real lsp-start.js child on a small project of its own.

var h  = require('./_harness');
var cp = require('child_process'), os = require('os');
var test = h.test, section = h.section, fs = h.fs, path = h.path;

var root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'boot-')));
var out  = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'boot-')));
var put  = function(rel, text) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
var model = function(name, rest) { return "foam.CLASS({\n  package: 'late',\n  name: '" + name + "'" + rest + "\n});\n"; };
var pom = function(files) {
  return "foam.POM({\n  name: 'late',\n  files: [\n" +
    files.map(function(f) { return "    { name: 'late/" + f + "', flags: 'js' }"; }).join(',\n') + "\n  ]\n});\n";
};
var SUB = model('Sub', ",\n  extends: 'late.Base',\n  methods: [\n    function go() { return this.before; }\n  ]");

fs.symlinkSync(h.roots.foam3, path.join(root, 'foam3'));
put('pom.js', "foam.POM({\n  name: 'root',\n  projects: [ { name: 'foam3/pom' }, { name: 'src/pom' } ]\n});\n");
put('src/pom.js', pom([ 'Base', 'Gone', 'Sub' ]));
put('src/late/Base.js', model('Base', ",\n  properties: [ 'before' ]"));
put('src/late/Gone.js', model('Gone', ''));
put('src/late/Sub.js', SUB);
[ [ 'init', '-q' ], [ 'config', 'user.email', 't@t' ], [ 'config', 'user.name', 't' ], [ 'add', 'pom.js', 'src' ], [ 'commit', '-qm', 'init' ] ].
  forEach(function(a) { cp.execFileSync('git', [ '-C', root ].concat(a), { stdio: 'ignore' }); });

// Preloaded into the server's process: makes the edits when the boot is over,
// just before the server is loaded.
var edits = [
  [ 'src/late/Base.js', model('Base', ",\n  properties: [ 'before', 'writtenLate' ]") ],
  [ 'src/late/Gone.js', null ],
  [ 'src/late/Fresh.js', model('Fresh', '') ],
  [ 'src/pom.js', pom([ 'Base', 'Fresh', 'Sub' ]) ]
];
var probe = path.join(out, 'edit.js');
fs.writeFileSync(probe,
  "var Module = require('module'), fs = require('fs'), path = require('path'), load = Module._load;\n" +
  "Module._load = function(request, parent) {\n" +
  "  if ( request === './src/server' && /LSPMaker\\.js$/.test(parent && parent.filename) ) {\n" +
  "    " + JSON.stringify(edits) + ".forEach(function(e) {\n" +
  "      var p = path.join(" + JSON.stringify(root) + ", e[0]);\n" +
  "      if ( e[1] === null ) fs.unlinkSync(p); else fs.writeFileSync(p, e[1]);\n" +
  "    });\n" +
  "  }\n" +
  "  return load.apply(this, arguments);\n" +
  "};\n");

module.exports.done = (async function() {
  section('start - files edited while the server booted');
  var env = Object.assign({}, process.env, { FOAM_LSP_CACHE_DIR: path.join(out, 'cache') });
  delete env.FOAM3_ROOT;
  var child = cp.spawn(process.execPath,
    [ '--require', probe, path.join(__dirname, '..', 'bin', 'lsp-start.js'), path.join(root, 'pom') ],
    { cwd: root, env: env, stdio: [ 'pipe', 'pipe', 'pipe' ] });
  var buf = Buffer.alloc(0), waiting = {}, nextId = 1, err = '';
  child.stderr.on('data', function(c) { err += c; });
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
  var send = function(msg) {
    var body = JSON.stringify(Object.assign({ jsonrpc: '2.0' }, msg));
    child.stdin.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
  };
  var request = function(method, params) {
    return new Promise(function(resolve, reject) {
      var id = nextId++;
      var timer = setTimeout(function() { reject(new Error('no answer to ' + method + '\n' + err.slice(-800))); }, 150000);
      waiting[id] = function(m) { clearTimeout(timer); resolve(m.result); };
      send({ id: id, method: method, params: params });
    });
  };
  try {
    await request('initialize', { processId: process.pid, rootUri: 'file://' + root, capabilities: {} });
    send({ method: 'initialized', params: {} });
    var uri = 'file://' + path.join(root, 'src/late/Sub.js'), typed = SUB.replace('this.before', 'this.');
    send({ method: 'textDocument/didOpen', params: { textDocument: { uri: uri, languageId: 'javascript', version: 1, text: typed } } });
    var lines = typed.split('\n'), line = lines.findIndex(function(l) { return l.indexOf('this.') !== -1; });
    var answers = async function() {
      var members = await request('textDocument/completion', { textDocument: { uri: uri },
        position: { line: line, character: lines[line].indexOf('this.') + 5 } });
      var classes = async function(name) {
        return ( await request('workspace/symbol', { query: name }) || [] ).some(function(s) { return s.name === 'late.' + name || s.name === name; });
      };
      return {
        edited:  ( members && members.items || members || [] ).some(function(i) { return i.label === 'writtenLate'; }),
        added:   await classes('Fresh'),
        removed: ! await classes('Gone')
      };
    };
    var got, until = Date.now() + 30000;
    do {
      got = await answers();
      if ( got.edited && got.added && got.removed ) break;
      await new Promise(function(r) { setTimeout(r, 200); });
    } while ( Date.now() < until );
    test(got.edited, 'a property written into a class during the start is seen by its subclass');
    test(got.added, 'a class added during the start is found');
    test(got.removed, 'a class removed during the start is no longer offered');
  } catch ( e ) {
    test(false, 'start edits threw - ' + ( e && e.stack ? e.stack : e ));
  } finally {
    child.kill();
    [ root, out ].forEach(function(d) { fs.rmSync(d, { recursive: true, force: true }); });
  }
})();
