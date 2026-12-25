/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// lib/textStore.js: the texts a boot reads from one file instead of the disk.
// The one rule: what it serves is what the file holds, or it serves nothing.

var h    = require('./_harness');
var fs   = require('fs');
var os   = require('os');
var path = require('path');
var cp   = require('child_process');
var test = h.test, section = h.section;

var textStore = require('../lib/textStore');
var factStore = require('../lib/factStore');
var manifest  = require('../lib/manifest');

function tmp() { return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'foam-lsp-text-test-')); }
function git(dir, args) { return cp.execFileSync('git', [ '-C', dir, '-c', 'protocol.file.allow=always' ].concat(args), { stdio: [ 'ignore', 'pipe', 'pipe' ] }).toString(); }
function write(root, rel, text) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}
function init(dir) {
  git(dir, [ 'init', '-q', '-b', 'main' ]);
  git(dir, [ 'config', 'user.email', 't@t' ]); git(dir, [ 'config', 'user.name', 't' ]);
}
function commit(dir) { git(dir, [ 'add', '-A' ]); git(dir, [ 'commit', '-qm', 'c' ]); }

// A project with a foam3 submodule, `files` in both.
function makeRepo(files) {
  var sub = tmp(), root = tmp();
  init(sub); write(sub, 'src/f.js', 'foam;\n'); commit(sub);
  init(root);
  Object.keys(files).forEach(function(p) { write(root, p, files[p]); });
  git(root, [ 'submodule', 'add', '-q', sub, 'foam3' ]);
  commit(root);
  return root;
}
function roots(r) { return { project: r, foam3: path.join(r, 'foam3') }; }
// Files changed within a second before the manifest are never served.
function settle() { return new Promise(function(r) { setTimeout(r, 1100); }); }
// Puts `text` in the file and its old mtime back.
function sneak(p, text) {
  var st = fs.statSync(p);
  fs.writeFileSync(p, text);
  fs.utimesSync(p, st.atime, st.mtime);
}
// Nothing served, or exactly what the disk holds.
function truth(store, p) { var b = store.text(p); return b === null || b.equals(fs.readFileSync(p)); }
function open(r) { return settle().then(function() { return textStore.open(roots(r)); }); }

var cacheBefore = process.env.FOAM_LSP_CACHE_DIR, noCache = process.env.FOAM_LSP_NO_CACHE;
var FILES = { 'src/a.js': 'var a = 1;\n', 'src/b.js': 'var b = 1;\n', 'src/c.js': 'var c = 1;\n',
  'src/d.js': 'var d = 1;\n', 'src/e.java': 'class E {}\n', 'src/services.jrl': 'p({"a":1})\n' };

async function run() {
  // cli.js changes the cache variables while its own cases run.
  var cli = require.cache[require.resolve('./cli')];
  if ( cli ) await cli.exports.done;
  process.env.FOAM_LSP_CACHE_DIR = tmp();
  delete process.env.FOAM_LSP_NO_CACHE;

  section('text store - serves what the files hold');
  var r = makeRepo(FILES), at = function(p) { return path.join(r, p); };
  var s = await open(r);
  var all = Object.keys(FILES).concat('foam3/src/f.js');
  test(all.every(function(p) { var b = s.text(at(p)); return b && b.equals(fs.readFileSync(at(p))); }),
    'every clean source, the submodule\'s and services.jrl included, is served from the store');
  test(s.blob(git(r, [ 'rev-parse', 'HEAD:src/a.js' ]).trim()).toString() === FILES['src/a.js'], 'a text is read by sha');
  var read = fs.readFileSync, undo = s.serve(), before = s.stats().hits;
  var u = fs.readFileSync(at('src/a.js'), 'utf8'), o = fs.readFileSync(at('src/a.js'), { encoding: 'utf8' }), b = fs.readFileSync(at('src/a.js'));
  var missing; try { fs.readFileSync(at('src/nope.js')); } catch ( e ) { missing = e.code; }
  undo();
  test(u === FILES['src/a.js'] && o === u && b.toString() === u && s.stats().hits === before + 3 && missing === 'ENOENT',
    'fs.readFileSync is answered from the store, with or without an encoding');
  test(fs.readFileSync === read, '... and is as it was afterwards');
  await s.save();
  var file = textStore.storeFile(path.join((await manifest.owner(r)).common, ''));
  test(fs.existsSync(file) && fs.readdirSync(path.dirname(file)).length === 1, 'one store file, no leftover');

  section('text store - never a text the file does not hold');
  var wt = path.join(tmp(), 'wt');
  git(r, [ 'worktree', 'add', '-q', '-b', 'w', wt ]);
  git(wt, [ 'submodule', 'update', '-q', '--init' ]);
  s = await open(wt);
  test(s.stats().fetched === 0 && s.text(path.join(wt, 'src/a.js')) !== null, 'another worktree fetches nothing it shares');

  git(r, [ 'update-index', '--assume-unchanged', 'src/b.js' ]);
  git(r, [ 'update-index', '--skip-worktree', 'src/c.js' ]);
  git(r, [ 'config', 'core.trustctime', 'false' ]);
  git(r, [ 'config', 'core.checkStat', 'minimal' ]);
  sneak(at('src/a.js'), 'var a = 2;\n');
  sneak(at('src/b.js'), 'var b = 2;\n');
  sneak(at('src/c.js'), 'var c = 2;\n');
  s = await open(r);
  test(truth(s, at('src/a.js')), 'an edit with the same size and mtime, whatever git is told to skip');
  test(truth(s, at('src/b.js')), 'an assume-unchanged file that was edited');
  test(truth(s, at('src/c.js')), 'a skip-worktree file that was edited');
  test(s.text(at('src/d.js')) !== null, '... while an untouched one is still served');
  git(r, [ 'config', '--unset', 'core.trustctime' ]); git(r, [ 'config', '--unset', 'core.checkStat' ]);

  sneak(at('src/d.js'), 'var d = 2;\n');
  test(truth(s, at('src/d.js')) && truth(s, at('src/e.java')), 'a file edited after the open, same size and mtime');
  fs.unlinkSync(at('src/e.java'));
  test(s.text(at('src/e.java')) === null, 'a file removed after the open');
  write(r, 'src/new.js', 'var n;\n');
  fs.unlinkSync(at('src/d.js')); fs.symlinkSync('a.js', at('src/d.js'));
  s = await open(r);
  test(truth(s, at('src/new.js')), 'an untracked file');
  test(truth(s, at('src/d.js')), 'a file that became a symlink');

  // A committed link's blob is the name 't.js', as long as the text behind it.
  var l = tmp(); init(l); write(l, 'src/t.js', 't;\n\n'); fs.symlinkSync('t.js', path.join(l, 'src/l.js')); commit(l);
  await settle();
  s = await textStore.open({ project: l, foam3: l });
  test(s.text(path.join(l, 'src/t.js')) !== null && truth(s, path.join(l, 'src/l.js')), 'a committed symlink as long as its target\'s name');

  section('text store - a submodule, a conflict, a filter');
  var m = makeRepo(FILES);
  write(path.join(m, 'foam3'), 'src/f.js', 'other;\n');
  git(path.join(m, 'foam3'), [ 'add', '-A' ]); git(path.join(m, 'foam3'), [ '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'ahead' ]);
  s = await open(m);
  test(s.text(path.join(m, 'foam3/src/f.js')).toString() === 'other;\n', 'a submodule on another commit than the project records');
  git(m, [ 'checkout', '-q', '-b', 'x' ]); write(m, 'src/a.js', 'var a = "x";\n'); commit(m);
  git(m, [ 'checkout', '-q', 'main' ]); write(m, 'src/a.js', 'var a = "y";\n'); commit(m);
  try { git(m, [ 'merge', 'x' ]); } catch ( e ) {}
  s = await open(m);
  test(/<<<<<<</.test(fs.readFileSync(path.join(m, 'src/a.js'), 'utf8')) && truth(s, path.join(m, 'src/a.js')), 'a merge conflict');

  var c = makeRepo(FILES);
  git(c, [ 'config', 'core.autocrlf', 'true' ]);
  fs.unlinkSync(path.join(c, 'src/a.js')); git(c, [ 'checkout', '--', 'src/a.js' ]);
  // git reads a file no older than the index again, which would hide the case.
  var past = new Date(Date.now() - 60000);
  fs.utimesSync(path.join(c, 'src/a.js'), past, past);
  git(c, [ 'update-index', '--refresh' ]);
  git(c, [ 'config', '--unset', 'core.autocrlf' ]);
  s = await open(c);
  test(/\r\n/.test(fs.readFileSync(path.join(c, 'src/a.js'), 'utf8')) && truth(s, path.join(c, 'src/a.js')), 'a CRLF checkout, the setting since removed');
  var f = makeRepo(FILES);
  git(f, [ 'config', 'filter.up.smudge', 'tr a-z A-Z' ]); git(f, [ 'config', 'filter.up.clean', 'tr A-Z a-z' ]);
  write(f, '.git/info/attributes', 'src/a.js filter=up\n');
  fs.unlinkSync(path.join(f, 'src/a.js')); git(f, [ 'checkout', '--', 'src/a.js' ]);
  s = await open(f);
  test(fs.readFileSync(path.join(f, 'src/a.js'), 'utf8') === 'VAR A = 1;\n' && truth(s, path.join(f, 'src/a.js')) && s.text(path.join(f, 'src/b.js')) !== null,
    'a filter that keeps the length');

  section('text store - a damaged or contested store');
  var d = makeRepo(FILES), dfile = textStore.storeFile(path.join((await manifest.owner(d)).common, ''));
  var two = await Promise.all([ open(d), open(d) ]);
  await Promise.all(two.map(function(x) { return x.save(); }));
  s = await open(d);
  test(s.stats().fetched === 0, 'two writers at once leave a whole store');
  var whole = fs.readFileSync(dfile);
  var served = function(st) { return Object.keys(FILES).every(function(p) { var x = st.text(path.join(d, p)); return x && x.equals(fs.readFileSync(path.join(d, p))); }); };
  fs.writeFileSync(dfile, whole.subarray(0, whole.length - 15));
  s = await textStore.open(roots(d));
  test(Object.keys(FILES).every(function(p) { return truth(s, path.join(d, p)); }), 'a store cut off in the middle');
  var bad = Buffer.from(whole); bad.write('X', bad.indexOf('var a') + 4);
  fs.writeFileSync(dfile, bad);
  s = await textStore.open(roots(d));
  test(bad.indexOf('var X') !== -1 && truth(s, path.join(d, 'src/a.js')), 'a store with a changed byte');
  fs.writeFileSync(dfile, 'garbage');
  s = await textStore.open(roots(d));
  test(served(s), 'a store that is not one is fetched again');

  section('text store - prune, no git, no cache');
  await s.save();
  var size = fs.statSync(dfile).size;
  textStore.prune(dfile, new Set([ git(d, [ 'rev-parse', 'HEAD:src/a.js' ]).trim() ]));
  test(fs.statSync(dfile).size < size, 'prune drops the texts no worktree holds');
  var old = path.join(path.dirname(dfile), 'texts-000000000000.bin'), month = new Date(Date.now() - 30 * 864e5);
  fs.writeFileSync(old, ''); fs.utimesSync(old, month, month);
  var facts = factStore.storeFile(path.join((await manifest.owner(d)).common, ''));
  factStore.prune(facts, new Set([ 'f'.repeat(40) + ':js' ]));
  test(! fs.existsSync(old) && fs.statSync(dfile).size < 10, 'the fact store\'s prune cuts this repository\'s texts and drops unused stores');

  process.env.FOAM_LSP_NO_CACHE = '1';
  fs.unlinkSync(dfile);
  s = await textStore.open(roots(d));
  await s.save();
  test(served(s) && ! fs.existsSync(dfile), 'FOAM_LSP_NO_CACHE: nothing is written');
  delete process.env.FOAM_LSP_NO_CACHE;

  var PATH = process.env.PATH;
  process.env.PATH = '';
  var none;
  try { none = await textStore.open(roots(d)); } finally { process.env.PATH = PATH; }
  test(none === null, 'no git on the machine');
  var plain = tmp(); write(plain, 'src/a.js', 'var a;\n');
  test(await textStore.open({ project: plain, foam3: plain }) === null, 'not a git checkout');
}

module.exports = {
  done: run().finally(function() {
    if ( cacheBefore === undefined ) delete process.env.FOAM_LSP_CACHE_DIR; else process.env.FOAM_LSP_CACHE_DIR = cacheBefore;
    if ( noCache !== undefined ) process.env.FOAM_LSP_NO_CACHE = noCache;
  })
};
