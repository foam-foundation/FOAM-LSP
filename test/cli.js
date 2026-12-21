/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The registry-free CLI (bin/foam-lsp-cli.js) and what it is built from: the git
// manifest, the per-file facts, the content-keyed store shared by worktrees.
// None of it needs the booted FOAM; the harness only supplies the test counters.

var h    = require('./_harness');
var fs   = require('fs');
var os   = require('os');
var path = require('path');
var cp   = require('child_process');
var test = h.test, section = h.section;

var facts         = require('../lib/facts');
var factStore     = require('../lib/factStore');
var manifestLib   = require('../lib/manifest');
var WorktreeIndex = require('../lib/WorktreeIndex');
var commentSpans  = require('../lib/jsScan').commentSpans;
var daemon        = require('../src/daemon');
var mcp           = require('../editors/mcp/server');

var CLI = path.join(__dirname, '..', 'bin', 'foam-lsp-cli.js');
function tmp() { return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'foam-lsp-cli-test-')); }
function git(dir, args) { return cp.execFileSync('git', [ '-C', dir ].concat(args), { stdio: [ 'ignore', 'pipe', 'pipe' ] }).toString(); }
function write(root, rel, text) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

var BASE = [
  "foam.CLASS({\n  package: 'a',\n  name: 'Base',\n  properties: [ 'x', { name: 'y', class: 'String' } ],\n  methods: [\n    function go() { return 1; }\n  ]\n});\n",
  "// foam.CLASS({ name: 'NotAModel' }) and a.Base in a comment\nfoam.CLASS({\n  package: 'a',\n  name: 'Child',\n  extends: 'a.Base',\n  implements: [ 'a.Iface' ],\n  requires: [ 'a.Base as B' ]\n});\nfoam.CLASS({\n  package: 'a',\n  name: 'Sibling',\n  extends: 'Base'\n});\n",
  "foam.INTERFACE({\n  package: 'a',\n  name: 'Iface',\n  methods: [ 'm' ]\n});\n"
];
// A project whose src/foam.js makes it its own foam3.
function makeRepo() {
  var root = tmp();
  git(root, [ 'init', '-q' ]);
  git(root, [ 'config', 'user.email', 't@t' ]); git(root, [ 'config', 'user.name', 't' ]);
  write(root, 'src/foam.js', '');
  write(root, 'src/a/Base.js', BASE[0]);
  write(root, 'src/a/Child.js', BASE[1]);
  write(root, 'src/a/Iface.js', BASE[2]);
  write(root, 'src/a/Other.java', "import a.Base;\nclass Other { /* a.Child */ }\n");
  write(root, 'src/a/Café.js', "foam.CLASS({ package: 'a', name: 'Cafe' });\n");
  git(root, [ 'add', '-A' ]); git(root, [ 'commit', '-qm', 'init' ]);
  return root;
}

section('CLI - comment spans');
var src = "a // x foam.A\nvar r = /\\/\\/ x/; var s = \"// no\"; /* foam.B */ foam.C(`//`)";
test(commentSpans(src).map(function(s) { return src.slice(s[0], s[1]); }).join('|') === '// x foam.A|/* foam.B */',
  'only real comments: a // inside a string, a regex or a template is not one');

section('CLI - facts from one file');
var fx = facts.extract('src/a/Child.js', BASE[1]);
test(fx.m.length === 2 && fx.m[0].id === 'a.Child' && fx.m[0].ln === 2, 'a model in a file after a comment that names foam.CLASS: id and 1-based line');
test(fx.m[0].ext === 'a.Base' && fx.m[0].impl[0] === 'a.Iface' && fx.m[0].req[0] === 'a.Base as B', 'extends, implements and requires (as written)');
var bx = facts.extract('src/a/Base.js', BASE[0]).m[0];
test(JSON.stringify(bx.p) === '[["x",0],["y",4]]' && JSON.stringify(bx.m) === '[["go",6]]', 'property and method lines come from the text');
test(facts.extract('src/a/Broken.js', "foam.CLASS({ name: 'B' ").x === 'syntax', 'a file that does not parse is flagged, not dropped');
test(facts.extract('src/a/pom.js', "foam.POM({ name: 'x' });").m === undefined, 'pom.js has no models');
test(facts.extract('src/a/X.java', 'import foam.u2.DetailView;').t.indexOf('foam.u2.DetailView') !== -1, 'a java file gives its class-id tokens');
test(facts.extract('src/a/T.js', "foam.CLASS({ name: 'T', properties: [ { name: 'p', factory: function() { return foam.u2.Foo.create({ a: foam.__context__.x }); } } ] }); require('fs');").m.length === 1,
  'top-level code that reaches for foam, require or process does not stop the eval');
var threw = facts.extract('src/a/Th.js', "foam.CLASS({ package: 'a', name: 'Before' });\nrequire('x');\nfoam.CLASS({ package: 'a', name: 'After' });\n");
test(threw.m.length === 1 && /^threw: /.test(threw.x), 'a run-time throw keeps the models before it and flags the file: ' + threw.x);
var leaked = function(t) { return facts.extract('src/a/Esc.js', 'if ( ' + t + ' ) foam.CLASS({ name: "Leaked" });').m.length; };
test(! leaked("foam.CLASS.constructor('return typeof process !== \"undefined\"')()"), 'a stand-in hands out no function of the CLI\'s realm: the real process is out of reach');
test(! leaked('typeof globalThis.process !== "undefined" || typeof globalThis.fetch !== "undefined"'), 'globalThis has neither process nor fetch');
test(! leaked("this.constructor.constructor('return typeof process !== \"undefined\"')()") && ! leaked("globalThis.constructor.constructor('return typeof process !== \"undefined\"')()"),
  'the file\'s this and globalThis lead to no Function of the CLI\'s realm');
facts.extract('src/a/Map.js', "Array.prototype.map = function(f) { f.constructor('return globalThis')().leakedByMap = typeof process; return []; }; foam.CLASS({ name: 'M', requires: [ 'x.Y' ] });");
test(globalThis.leakedByMap === undefined, 'a file\'s own Array methods are never handed a function of the CLI\'s realm');
var forged = facts.extract('src/a/Forge.js', 'JSON.stringify = function() { return \'{"models":[{"package":{"toString":1},"name":"Z"},{"type":"CLASS","line":1,"methods":[[{"a":1}]],"properties":[{"x":1}],"requires":"no"}]}\'; }; foam.CLASS({ name: "A" });');
test(Array.isArray(forged.m), 'a forged dump (the file replaced JSON.stringify) does not throw out of extract');
var slow = facts.extract('src/a/Slow.js', "foam.CLASS({ package: 'a', name: 'T' }); foam.CLASS({ package: 'a', name: 'U', methods: [ { name: 'm', get code() { for (;;) {} } } ] }); foam.CLASS({ package: 'a', name: 'V' });");
test(slow.m.map(function(r) { return r.id; }).join() === 'a.T,a.V' && slow.x, 'a getter that spins loses its own model only, and flags the file');
test(facts.extract('src/a/Get.js', 'foam.CLASS({ get name() { for (;;) {} } });').x !== undefined, 'a getter that never returns stops at the time limit instead of hanging the CLI');
test(facts.extract('src/a/Loop.js', "foam.CLASS({ package: 'a', name: 'L' });\nfor (;;) {}").x === 'timeout', 'an endless loop stops at the time limit and flags the file');
var isArray = Array.isArray;
facts.extract('src/a/Bad.js', "Array.isArray = function() { return false; }; foam.CLASS({ name: 'Bad' });");
var afterBad = facts.extract('src/a/Base.js', BASE[0]).m[0];
Array.isArray = isArray;
test(afterBad.p && afterBad.p.length === 2, 'a file that changes a builtin does not change the facts of the next file');

section('CLI - manifest');
var repo = makeRepo();
var roots = { project: repo, foam3: repo };
write(repo, 'src/a/Base.js', BASE[0] + '// edited\n');
write(repo, 'src/a/New.js', "foam.CLASS({ package: 'a', name: 'New' });\n");
var ifaceSha = git(repo, [ 'rev-parse', 'HEAD:src/a/Iface.js' ]).trim();
git(repo, [ 'rm', '-q', '--cached', 'src/a/Other.java' ]);
fs.unlinkSync(path.join(repo, 'src/a/Iface.js'));
write(repo, 'src/a/Child.js', BASE[1] + '// staged\n');
git(repo, [ 'add', 'src/a/Child.js' ]);
var cacheWas = process.env.FOAM_LSP_CACHE_DIR;
var done = manifestLib.manifest(roots).then(function(files) {
  var by = {}; files.forEach(function(f) { by[f.path] = f; });
  test(by['src/foam.js'] && ! by['src/foam.js'].dirty, 'a clean file takes git\'s blob sha');
  test(by['src/foam.js'].sha === git(repo, [ 'hash-object', 'src/foam.js' ]).trim(), '... which is the file\'s blob hash');
  test(by['src/a/Other.java'] && by['src/a/Other.java'].dirty && ! by['src/a/Other.java'].deleted, 'a file git rm --cached left on disk is untracked, not deleted');
  test(by['src/a/Child.js'].dirty && by['src/a/Child.js'].sha === git(repo, [ 'hash-object', 'src/a/Child.js' ]).trim(), 'a staged edit differs from HEAD: dirty, with the index sha');
  test(by['src/a/Café.js'] && ! by['src/a/Café.js'].dirty, 'a path with a non-ASCII byte is listed (git quotes it without -z)');
  test(by['src/a/Base.js'].dirty && by['src/a/Base.js'].sha === git(repo, [ 'hash-object', 'src/a/Base.js' ]).trim(), 'a modified file is hashed from its content, same scheme');
  test(by['src/a/New.js'] && by['src/a/New.js'].dirty, 'an untracked file is listed');
  test(by['src/a/Iface.js'] && by['src/a/Iface.js'].deleted && by['src/a/Iface.js'].sha === ifaceSha, 'a file deleted in the working tree is listed as deleted, with its HEAD blob');
  test(by['src/foam.js'] && Object.keys(by).every(function(p) { return /^src\//.test(p); }), 'only files under src/ are listed');
  var fresh = tmp();
  git(fresh, [ 'init', '-q' ]);
  write(fresh, 'src/a/S.js', "foam.CLASS({ package: 'a', name: 'S' });\n");
  git(fresh, [ 'add', '-A' ]);
  return manifestLib.manifest({ project: fresh, foam3: fresh }).then(function(nf) {
    test(nf.length === 1 && nf[0].dirty, 'a repository with no commit yet lists its staged files as changed');
    return repo;
  });
}).then(function() {
  section('CLI - shared content-keyed cache');
  process.env.FOAM_LSP_CACHE_DIR = tmp();
  var repo2 = makeRepo();
  return Promise.all([ manifestLib.manifest({ project: repo, foam3: repo }), manifestLib.manifest({ project: repo2, foam3: repo2 }) ]).then(function(m) {
    var first = factStore.factsFor(m[0]);
    test(first.misses === m[0].length && first.hits === 0, 'an empty store parses every file');
    var again = factStore.factsFor(m[0]);
    test(again.hits === m[0].length && again.misses === 0, 'a second run parses nothing');
    factStore.factsFor(m[1]);
    var repo3 = makeRepo();
    return manifestLib.manifest({ project: repo3, foam3: repo3 }).then(function(m3) {
      test(factStore.factsFor(m3).misses === 0, 'a different checkout (other path, other mtimes) with the same bytes parses nothing');
      return m;
    });
  }).then(function(m) {
    fs.appendFileSync(factStore.storeFile(), '{"k":"torn');
    var torn = factStore.factsFor(m[1]);
    test(torn.hits === m[1].length, 'a torn last line is skipped');
    var extra = { path: 'src/a/Extra.js', abs: path.join(repo2, 'src/a/Extra.js'), sha: 'e'.repeat(40), dirty: true };
    write(repo2, 'src/a/Extra.js', "foam.CLASS({ package: 'a', name: 'Extra' });\n");
    factStore.factsFor(m[1].concat([ extra ]));
    var read = factStore.keyOf(extra.path, git(repo2, [ 'hash-object', 'src/a/Extra.js' ]).trim());
    var lines = fs.readFileSync(factStore.storeFile(), 'utf8').split('\n');
    test(lines.some(function(l) { return l.indexOf('{"k":"' + read + '"') === 0; }), 'the entry after a torn line is kept on its own line');
    test(! lines.some(function(l) { return l.indexOf(extra.sha) !== -1; }), 'a file saved after the manifest is stored under the sha of the bytes read, not the manifest\'s');
    write(repo2, 'src/a/Base.js', BASE[0] + 'var changed = 1;\n');
    return manifestLib.manifest({ project: repo2, foam3: repo2 });
  }).then(function(m2) {
    var edited = factStore.factsFor(m2);
    test(edited.misses === 1, 'one edited file is the only miss');
    write(repo2, 'src/a/Loop.js', "foam.CLASS({ package: 'a', name: 'L' });\nfor (;;) {}\n");
    var loop = [ { path: 'src/a/Loop.js', abs: path.join(repo2, 'src/a/Loop.js'), sha: git(repo2, [ 'hash-object', 'src/a/Loop.js' ]).trim(), dirty: true } ];
    test(factStore.factsFor(loop).byPath.get('src/a/Loop.js').x === 'timeout' && factStore.factsFor(loop).misses === 1, 'a timeout is not stored: it depends on the load, not on the bytes');
  });
}).then(function() {
  section('CLI - worktree index');
  var r = makeRepo();
  return WorktreeIndex.open(r).then(function(idx) {
    var d = idx.definition('a.Base.go');
    test(d.length === 1 && d[0].path === 'src/a/Base.js' && d[0].line === 6 && d[0].kind === 'method', 'definition of Class.member: the method line');
    test(idx.definition('Base')[0].symbol === 'a.Base', 'definition by short name');
    var refs = idx.references('a.Base').references;
    var keys = refs.map(function(x) { return x.path + ':' + x.line + ':' + x.col; });
    test(keys.indexOf('src/a/Child.js:5:13') !== -1 && keys.indexOf('src/a/Child.js:7:16') !== -1, 'references: extends and requires strings with their line and column');
    test(keys.indexOf('src/a/Other.java:1:8') !== -1, 'references: a java import');
    test(! refs.some(function(x) { return x.path === 'src/a/Child.js' && x.line === 1; }), 'references: a mention in a comment is not one');
    test(refs.some(function(x) { return x.path === 'src/a/Child.js' && x.line === 9; }), 'references: a short-name extends in the same package (the model line)');
    var hi = idx.hierarchy('a.Base');
    test(hi.subtypes.join() === 'a.Child,a.Sibling', 'hierarchy: subtypes, including the short-name extends');
    test(idx.hierarchy('a.Child').supertypes.join() === 'a.Base' && idx.hierarchy('a.Child').implements.join() === 'a.Iface', 'hierarchy: supertypes and implemented interfaces');
    test(idx.symbols('sib')[0].name === 'a.Sibling' && idx.symbols('go').some(function(s) { return s.name === 'a.Base.go'; }), 'symbols: class and member names');
    var ds = idx.describe('src/a/Base.js');
    test(ds.models[0].id === 'a.Base' && ds.models[0].members.length === 3 && ds.models[0].referencedByCount === 2, 'describe: members and the other files mentioning the class');
    write(r, 'src/a/Base.js', BASE[0] + "foam.CLASS({ package: 'a', name: 'Added' });\n");
    return WorktreeIndex.open(r).then(function(idx2) {
      test(idx2.dirty.join() === 'src/a/Base.js' && idx2.defs.has('a.Added') && idx.defs.has('a.Added') === false,
        'an uncommitted edit is answered from its content, and listed as differing from HEAD');
      fs.unlinkSync(path.join(r, 'src/a/Iface.js'));
      return WorktreeIndex.open(r);
    }).then(function(idx3) {
      var gone = idx3.describe('src/a/Iface.js');
      test(idx3.dirty.indexOf('src/a/Iface.js') !== -1 && ! idx3.defs.has('a.Iface') && gone.deleted && gone.models[0].id === 'a.Iface',
        'a deleted file: out of the class graph, listed as changed, described from HEAD');
      test(gone.models[0].referencedBy.join() === 'src/a/Child.js', '... with the files that still name its class');
    });
  });
}).then(function() {
  section('CLI - two worktrees, one store');
  process.env.FOAM_LSP_CACHE_DIR = tmp();
  var main = makeRepo();
  var wt   = path.join(tmp(), 'wt');
  git(main, [ 'worktree', 'add', '-q', '-b', 'other', wt ]);
  write(wt, 'src/a/Base.js', "foam.CLASS({\n  package: 'z',\n  name: 'Base',\n  implements: [ 'a.Iface' ],\n  methods: [\n    function stop() {}\n  ]\n});\n");
  return WorktreeIndex.open(main).then(function(a) {
    return WorktreeIndex.open(wt).then(function(b) {
      test(b.misses === 1 && b.hits === b.files.length - 1, 'the second worktree parses only the file that differs and reads the rest from the store');
      var da = a.definition('Base')[0], db = b.definition('Base')[0];
      test(da.symbol === 'a.Base' && db.symbol === 'z.Base' && da.path === db.path && b.definition('z.Base.stop')[0].line === 6,
        'the same path holding another class answers from each tree\'s own bytes');
      var at = function(idx) { return idx.references('a.Iface').references.map(function(x) { return x.path + ':' + x.line; }); };
      test(at(b).indexOf('src/a/Base.js:4') !== -1 && at(a).indexOf('src/a/Base.js:4') === -1, 'references read the asking tree\'s own text at that path');
      test(a.hierarchy('a.Sibling').supertypes.join() === 'a.Base' && b.hierarchy('a.Sibling').supertypes.length === 0,
        "Child.js is the same bytes in both trees: its short-name extends: 'Base' resolves in package a of each tree, so a tree with no a.Base gives a.Sibling no supertype");
    });
  });
}).then(function() {
  section('CLI - command line');
  var r = makeRepo();
  var run = function(args) { return cp.spawnSync('node', [ CLI, '--root', r ].concat(args), { env: Object.assign({}, process.env, { FOAM_LSP_CACHE_DIR: tmp() }) }); };
  var def = run([ 'def', 'a.Base' ]);
  test(def.status === 0 && JSON.parse(def.stdout)[0].line === 1, 'def prints JSON and exits 0');
  test(run([ 'def', 'a.Nope' ]).status === 1, 'nothing found exits 1');
  test(run([ 'refs', 'a.Nope' ]).status === 1, 'refs with no declaration and no reference exits 1');
  write(r, 'src/b/Base.js', "foam.CLASS({ package: 'b', name: 'Base' });\n");
  var amb = run([ 'refs', 'Base' ]);
  test(amb.status === 2 && JSON.parse(amb.stdout).map(function(d) { return d.symbol; }).sort().join() === 'a.Base,b.Base', 'refs on a short name two classes share lists both and exits 2');
  test(run([ 'hierarchy', 'Base' ]).status === 2, 'so does hierarchy');
  fs.unlinkSync(path.join(r, 'src/a/Iface.js'));
  var del = JSON.parse(run([ 'changes' ]).stdout || '[]').filter(function(c) { return c.path === 'src/a/Iface.js'; })[0];
  test(del && del.deleted && del.models[0].id === 'a.Iface', 'changes lists a deleted file with what it defined, read from git on an empty cache');
  test(run([ 'hover', 'a.Base' ]).status === 3, 'a question that needs the registry exits 3 and names the MCP tool');
  test(run([ 'refs', 'a.Base.go' ]).status === 3, 'usages of a member need the registry');
  test(run([]).status === 2, 'no command is a usage error');
  var ch = JSON.parse(run([ 'changes' ]).stdout || '[]');
  test(Array.isArray(ch), 'changes with no path reads the files that differ from HEAD');
}).then(function() {
  section('CLI - one daemon per worktree, early start only for the main checkout');
  test(daemon.socketPath('/a/app') !== daemon.socketPath('/a/app-feature'), 'the daemon socket is keyed by the project root');
  var main = makeRepo();
  var wt = path.join(tmp(), 'wt');
  git(main, [ 'worktree', 'add', '-q', '-b', 'b', wt ]);
  test(mcp.isMainCheckout(main) && ! mcp.isMainCheckout(wt) && ! mcp.isMainCheckout(os.tmpdir() + '/nope'), 'the main checkout is told apart from a linked worktree');
  test(mcp.isMainCheckout(path.join(main, 'src')) && ! mcp.isMainCheckout(path.join(wt, 'src')), '... for a project in a subdirectory of the repository too');
}).catch(function(e) {
  test(false, 'cli tests threw - ' + ( e && e.stack ? e.stack : e ));
}).then(function() {
  if ( cacheWas === undefined ) delete process.env.FOAM_LSP_CACHE_DIR; else process.env.FOAM_LSP_CACHE_DIR = cacheWas;
});

module.exports = { done: done };
