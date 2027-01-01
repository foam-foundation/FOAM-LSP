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
var sourceHash = require('../src/sourceHash');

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
// What open answers in a process with `env`, which here would hold for every git that another group starts: 'null',
// or the text of src/a.js. The process ends when the store is written, or with `quit` as soon as open answers.
function openWith(env, r, opt_ms, opt_quit) {
  return new Promise(function(resolve) {
    cp.execFile(process.execPath, [ '-e', 'require(process.argv[1]).open(JSON.parse(process.argv[2]), +process.argv[3] || undefined)' +
      '.then(function(s) { require("fs").writeSync(1, String(s && ( s.text(process.argv[5]) || "a store without it" ))); if ( process.argv[4] ) process.exit(0); });',
      path.join(__dirname, '..', 'lib', 'textStore.js'), JSON.stringify(roots(r)), String(opt_ms || ''), opt_quit ? '1' : '', path.join(r, 'src/a.js') ],
      { env: Object.assign({}, process.env, env) }, function(e, out, err) { resolve(out || String(e) + err); });
  });
}
function open(r) { return settle().then(function() { return textStore.open(roots(r)); }); }

function isPrivate(p) { return process.platform === 'win32' || ( fs.statSync(p).mode & 0o77 ) === 0; }

var cacheBefore = process.env.FOAM_LSP_CACHE_DIR, noCache = process.env.FOAM_LSP_NO_CACHE;
var FILES = { 'src/a.js': 'var a = 1;\n', 'src/b.js': 'var b = 1;\n', 'src/c.js': 'var c = 1;\n',
  'src/d.js': 'var d = 1;\n', 'src/e.java': 'class E {}\n', 'src/services.jrl': 'p({"a":1})\n' };

async function run() {
  process.env.FOAM_LSP_CACHE_DIR = tmp();
  delete process.env.FOAM_LSP_NO_CACHE;

  section('text store - serves what the files hold');
  var r = makeRepo(FILES), at = function(p) { return path.join(r, p); };
  var s = await open(r);
  var all = Object.keys(FILES).concat('foam3/src/f.js');
  test(all.every(function(p) { var b = s.text(at(p)); return b && b.equals(fs.readFileSync(at(p))); }),
    'every clean source, the submodule\'s and services.jrl included, is served from the store');
  var read = fs.readFileSync, undo = s.serve(), before = s.stats().hits;
  var u = fs.readFileSync(at('src/a.js'), 'utf8'), o = fs.readFileSync(at('src/a.js'), { encoding: 'utf8' }), b = fs.readFileSync(at('src/a.js'));
  var missing; try { fs.readFileSync(at('src/nope.js')); } catch ( e ) { missing = e.code; }
  undo();
  test(u === FILES['src/a.js'] && o === u && b.toString() === u && s.stats().hits === before + 3 && missing === 'ENOENT',
    'fs.readFileSync is answered from the store, with or without an encoding');
  test(fs.readFileSync === read, '... and is as it was afterwards');
  await s.close();
  var file = textStore.storeFile(path.join((await manifest.owner(r)).common, ''));
  // Other groups of this process may keep their own stores in this folder.
  var kept = fs.readdirSync(path.dirname(file)).filter(function(n) { return n.indexOf(path.basename(file)) === 0; });
  test(kept.length === 1 && kept[0] === path.basename(file), 'one store file, no leftover (got ' + kept.join() + ')');
  test(isPrivate(file), 'only its owner may read the store');

  s = await open(r);
  var shared = path.join(tmp(), 'texts.bin');
  s.share(shared);
  await s.close();
  var child = textStore.attach(shared), got = child.text(at('src/a.js'));
  test(got !== null && got.toString() === FILES['src/a.js'], 'a shared snapshot serves a child process the same texts');
  var fnName = cp.execFileSync(process.execPath, [ '--require', path.join(__dirname, 'servedTexts.js'), '-e', 'process.stdout.write(require("fs").readFileSync.name)' ],
    { env: Object.assign({}, process.env, { FOAM_LSP_TEST_TEXTS: shared }) }).toString();
  test(fnName === 'served', '... and the preload puts it in front of fs.readFileSync (' + fnName + ')');
  sneak(at('src/a.js'), 'var a = 9;\n');
  test(child.text(at('src/a.js')) === null, '... and not a file edited since, same size and mtime');
  await settle();
  test(textStore.attach(shared).text(at('src/a.js')) === null, '... nor to a process started later');
  fs.writeFileSync(at('src/a.js'), FILES['src/a.js']);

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

  var e = makeRepo(FILES);
  write(e, '.gitattributes', 'src/a.js text eol=crlf\nsrc/b.js ident\nsrc/c.js working-tree-encoding=latin1\n');
  write(e, 'src/b.js', '// $Id$\n');
  commit(e);
  [ 'a', 'b' ].forEach(function(n) { fs.unlinkSync(path.join(e, 'src/' + n + '.js')); git(e, [ 'checkout', '--', 'src/' + n + '.js' ]); });
  s = await open(e);
  test([ 'a', 'b', 'c' ].every(function(n) { return truth(s, path.join(e, 'src/' + n + '.js')); }) && s.text(path.join(e, 'src/c.js')) === null,
    'eol=crlf, ident and working-tree-encoding attributes');

  var k = makeRepo(FILES), gone = git(k, [ 'rev-parse', 'HEAD:src/b.js' ]).trim();
  fs.unlinkSync(path.join(k, '.git/objects', gone.slice(0, 2), gone.slice(2)));
  s = await open(k);
  test(s.stats().texts === Object.keys(FILES).length, '... a missing object leaves no text of its own');
  test(s && [ 'a', 'c', 'd' ].every(function(n) { var x = s.text(path.join(k, 'src/' + n + '.js')); return x && x.equals(fs.readFileSync(path.join(k, 'src/' + n + '.js'))); }) &&
    truth(s, path.join(k, 'src/b.js')), 'a missing git object does not shift the texts after it');

  var g = makeRepo(FILES), swap = path.join(g, 'swap');
  fs.writeFileSync(swap, 'var a = 2;\n');
  git(g, [ 'replace', git(g, [ 'rev-parse', 'HEAD:src/a.js' ]).trim(), git(g, [ 'hash-object', '-w', swap ]).trim() ]);
  s = await open(g);
  test(truth(s, path.join(g, 'src/a.js')) && s.text(path.join(g, 'src/b.js')) !== null, 'an object that `git replace` swaps for another');

  var other = makeRepo({ 'src/z.js': 'z;\n' });
  await settle();
  var hooked = await openWith({ GIT_DIR: path.join(other, '.git'), GIT_WORK_TREE: other }, k);
  test(hooked === FILES['src/a.js'], 'GIT_DIR in the environment, as a hook sets it (got ' + hooked + ')');

  var kept = fs.readFileSync;
  s = await open(k);
  var off = s.serve(), held = fs.readFileSync;
  off();
  var hits = s.stats().hits;
  held(path.join(k, 'src/a.js'));
  await s.close();
  test(s.stats().hits === hits && s.stats().texts === 0 && fs.readFileSync === kept, 'after the boot the texts are let go and a kept reference reads the disk');

  var st = makeRepo(FILES);
  write(st, 'src/a.js', 'var a = 2;\n'); git(st, [ 'add', 'src/a.js' ]);
  s = await open(st);
  test(s.text(path.join(st, 'src/a.js')) === null && s.text(path.join(st, 'src/b.js')) !== null, 'a staged, uncommitted text is not stored');

  git(st, [ 'update-index', '--assume-unchanged', 'src/b.js' ]);
  write(st, 'src/b.js', 'var b = 2;\n');
  var dirtyOf = async function(repo, p) { return ( await manifest.manifest(roots(repo)) ).find(function(x) { return x.path === p; }).dirty; };
  test(await dirtyOf(st, 'src/b.js') === true, 'an edited assume-unchanged file is dirty');

  var cr = makeRepo(FILES);
  git(cr, [ 'config', 'core.autocrlf', 'true' ]);
  [ 'a', 'b' ].forEach(function(n) { fs.unlinkSync(path.join(cr, 'src/' + n + '.js')); git(cr, [ 'checkout', '--', 'src/' + n + '.js' ]); });
  git(cr, [ 'update-index', '--assume-unchanged', 'src/a.js' ]);
  git(cr, [ 'update-index', '--skip-worktree', 'src/b.js' ]);
  test(/\r\n/.test(fs.readFileSync(path.join(cr, 'src/a.js'), 'utf8')) && await dirtyOf(cr, 'src/a.js') === false && await dirtyOf(cr, 'src/b.js') === false,
    'an unedited flagged file in an autocrlf checkout is not dirty');

  var ln = tmp(); init(ln); write(ln, 'src/t.js', 't;\n'); fs.symlinkSync('t.js', path.join(ln, 'src/l.js')); commit(ln);
  git(ln, [ 'update-index', '--assume-unchanged', 'src/l.js' ]);
  test(( await manifest.manifest({ project: ln, foam3: ln }) ).every(function(x) { return ! x.dirty; }), '... nor is an unedited flagged symlink');
  fs.unlinkSync(path.join(ln, 'src/l.js')); fs.symlinkSync('u.js', path.join(ln, 'src/l.js')); write(ln, 'src/u.js', 'u;\n');
  test(( await manifest.manifest({ project: ln, foam3: ln }) ).find(function(x) { return x.path === 'src/l.js'; }).dirty, '... but one that points elsewhere is');

  var nf = makeRepo(FILES);
  git(nf, [ 'update-index', '--assume-unchanged', 'src/a.js' ]);
  write(nf, 'src/a.js', 'var a = 2;\n');
  write(nf, '.git/info/attributes', 'src/a.js filter=gone\n');
  git(nf, [ 'config', 'filter.gone.clean', 'no-such-filter' ]); git(nf, [ 'config', 'filter.gone.required', 'true' ]);
  test(await dirtyOf(nf, 'src/a.js') === true && await dirtyOf(nf, 'src/b.js') === false, 'a flagged file whose filter does not run is dirty, and the rest is still listed');

  section('text store - kept and written');
  var sh = makeRepo(FILES), shwt = path.join(tmp(), 'wt');
  git(sh, [ 'worktree', 'add', '-q', '-b', 'w', shwt ]);
  git(shwt, [ 'submodule', 'update', '-q', '--init' ]);
  write(shwt, 'src/a.js', 'var a = "w";\n'); commit(shwt);
  await ( await open(sh) ).close();
  await ( await open(shwt) ).close();
  s = await open(sh);
  test(s.stats().fetched === 0, 'a write keeps the texts of the other worktrees');

  // A server stopped as soon as it can be: nothing asynchronous gets to run.
  var quick = makeRepo(FILES), qfile = textStore.storeFile(path.join((await manifest.owner(quick)).common, ''));
  await settle();
  cp.execFileSync(process.execPath, [ '-e', 'require(process.argv[1]).open(JSON.parse(process.argv[2])).then(function(s) { s.close(); process.exit(0); });',
    path.join(__dirname, '..', 'lib', 'textStore.js'), JSON.stringify(roots(quick)) ]);
  test(fs.existsSync(qfile), 'a process that exits right after close() leaves a store');

  // The pid of a writer on another machine is not running here either.
  var dead = cp.spawnSync(process.execPath, [ '-e', '' ]).pid, hours = new Date(Date.now() - 2 * 3600e3);
  var left = qfile + '.' + dead + '.tmp', busy = qfile + '.' + ( dead + 1 ) + '.tmp';
  fs.writeFileSync(left, 'x'); fs.utimesSync(left, hours, hours); fs.writeFileSync(busy, 'x'); fs.unlinkSync(qfile);
  await ( await textStore.open(roots(quick)) ).close();
  test(! fs.existsSync(left) && fs.existsSync(busy) && fs.existsSync(qfile), 'a write removes a tmp left hours ago, not one that may still be written');
  fs.unlinkSync(busy);

  // Only cat-file is slow, so the first open gives up while the texts are on their way.
  var slow = tmp(), real = cp.execFileSync('which', [ 'git' ]).toString().trim();
  fs.writeFileSync(path.join(slow, 'git'), '#!/bin/sh\ncase "$*" in *cat-file*) sleep 1;; esac\nexec ' + real + ' "$@"\n', { mode: 0o755 });
  fs.unlinkSync(qfile);
  got = await openWith({ PATH: slow + path.delimiter + process.env.PATH }, quick, 200);
  test(got === 'null' && fs.existsSync(qfile), 'texts that arrive after the limit are still written (got ' + got + ')');

  section('text store - a damaged or contested store');
  var d = makeRepo(FILES), dfile = textStore.storeFile(path.join((await manifest.owner(d)).common, ''));
  var two = await Promise.all([ open(d), open(d) ]);
  await Promise.all(two.map(function(x) { return x.close(); }));
  s = await open(d);
  test(s.stats().fetched === 0, 'two writers at once leave a whole store');
  var whole = fs.readFileSync(dfile);
  var served = function(st) { return Object.keys(FILES).every(function(p) { var x = st.text(path.join(d, p)); return x && x.equals(fs.readFileSync(path.join(d, p))); }); };
  fs.writeFileSync(dfile, whole.subarray(0, whole.length - 15));
  s = await textStore.open(roots(d));
  test(s.stats().fetched > 0 && served(s), 'a store cut off in the middle is fetched again, in one go');
  var bad = Buffer.from(whole); bad.write('X', bad.indexOf('var a') + 4);
  fs.writeFileSync(dfile, bad);
  s = await textStore.open(roots(d));
  test(bad.indexOf('var X') !== -1 && s.stats().fetched === 1 && served(s), 'a store with a changed byte');
  fs.writeFileSync(dfile, 'garbage');
  s = await textStore.open(roots(d));
  test(served(s), 'a store that is not one is fetched again');

  section('text store - prune, no git, no cache');
  await s.close();
  var size = fs.statSync(dfile).size;
  textStore.prune(dfile, new Set([ git(d, [ 'rev-parse', 'HEAD:src/a.js' ]).trim() ]));
  test(fs.statSync(dfile).size < size, 'prune drops the texts no worktree holds');
  test(isPrivate(dfile), '... and leaves the store private');
  var old = path.join(path.dirname(dfile), 'texts-000000000000.bin'), month = new Date(Date.now() - 30 * 864e5);
  fs.writeFileSync(old, ''); fs.utimesSync(old, month, month);
  var facts = factStore.storeFile(path.join((await manifest.owner(d)).common, ''));
  factStore.prune(facts, new Set([ 'f'.repeat(40) + ':js' ]));
  test(! fs.existsSync(old) && fs.statSync(dfile).size < 10, 'the fact store\'s prune cuts this repository\'s texts and drops unused stores');

  process.env.FOAM_LSP_NO_CACHE = '1';
  fs.unlinkSync(dfile);
  s = await textStore.open(roots(d));
  var all = served(s);
  await s.close();
  test(all && ! fs.existsSync(dfile), 'FOAM_LSP_NO_CACHE: nothing is written');
  delete process.env.FOAM_LSP_NO_CACHE;

  var none = await openWith({ PATH: '' }, d);
  test(none === 'null', 'no git on the machine (got ' + none + ')');
  var stuck = tmp(), from = Date.now();
  fs.writeFileSync(path.join(stuck, 'git'), '#!/bin/sh\nexec sleep 60\n', { mode: 0o755 });
  none = await openWith({ PATH: stuck + path.delimiter + process.env.PATH }, d, 200, true);
  test(none === 'null' && Date.now() - from < 50000, 'a git that does not answer does not hold up the start');
  var plain = tmp(); write(plain, 'src/a.js', 'var a;\n');
  test(await textStore.open({ project: plain, foam3: plain }) === null, 'not a git checkout');
}

// The model rows of `file` as a server of this project finds them: a new index, so only the disk holds anything.
function serverRows(file) {
  var index = foam.parse.lsp.FoamIndex.create();
  var rows  = index.fileModelSummary_(file, fs);
  index.saveDiskCaches_();
  return { index: index, reads: index.fileModelReads_ || 0, names: rows.map(function(r) { return r.name; }).join() };
}

function sharedModels() {
  section('text store - the model cache, one for all worktrees');
  var init = globalThis.__foamLSPInitSourceHash__, repoWas = globalThis.__foamLSPRepo__;
  globalThis.__foamLSPInitSourceHash__ = sourceHash(globalThis.__foamLSPRoots__.foam3);
  globalThis.__foamLSPRepo__ = { id: tmp() };
  var rootsWas = globalThis.__foamLSPRoots__;
  var elsewhere = function(file) {
    globalThis.__foamLSPRoots__ = Object.assign({}, rootsWas, { project: '/another/worktree' });
    try { return serverRows(file); } finally { globalThis.__foamLSPRoots__ = rootsWas; }
  };
  var cache = process.env.FOAM_LSP_CACHE_DIR = tmp();
  try {
    var one = tmp(), two = tmp(), a = path.join(one, 'M.js'), b = path.join(two, 'sub', 'M.js'), c = path.join(one, 'N.js');
    var model = function(n) { return "foam.CLASS({ package: 'm', name: '" + n + "' });\n"; };
    write(one, 'M.js', model('One')); write(two, 'sub/M.js', model('One')); write(one, 'N.js', model('Nnn'));
    var first = serverRows(a), second = elsewhere(b);
    test(first.reads === 1 && second.reads === 0 && second.names === 'One', 'the same text in another worktree is not parsed again');
    sneak(b, model('Two'));
    var edited = serverRows(b);
    test(edited.reads === 1 && edited.names === 'Two', 'an edit with the same size and mtime is');
    var files = function() { return fs.readdirSync(cache).filter(function(n) { return n.startsWith('models-'); }); };
    test(files().length === 1 && ( fs.statSync(path.join(cache, files()[0])).mode & 0o777 ) === 0o600, 'one file for the repository, readable by its owner only');

    var live = foam.parse.lsp.FoamIndex.create();
    live.fileModelSummary_(b, fs);
    var changes = live.fileChanges_;
    live.fileModelSummary_(b, fs);
    var still = live.fileChanges_;
    write(two, 'sub/M.js', model('One') + '\n'); live.fileModelSummary_(b, fs);
    var evals = live.fileModelReads_;
    write(two, 'sub/M.js', model('Two')); live.fileModelSummary_(b, fs);
    test(still === changes && live.fileChanges_ === changes + 2 && live.fileModelReads_ === evals, 'an edit undone counts as a change, though its rows come from the cache');

    // A whole-second time, which utimes puts back exactly.
    fs.utimesSync(b, 1700000000, 1700000000); live.fileModelSummary_(b, fs);
    var read = fs.readFileSync, reads = 0;
    fs.readFileSync = function() { reads++; return read.apply(this, arguments); };
    try { live.fileModelSummary_(b, fs); } finally { fs.readFileSync = read; }
    sneak(b, model('Six'));
    test(reads === 0 && live.fileModelSummary_(b, fs)[0].name === 'Six', 'a running server reads a file again only when it was touched, its mtime put back or not');
    sneak(b, model('Two'));

    globalThis.__foamLSPRepo__.sha = function(f) { return f === c ? manifest.blobSha(Buffer.from(model('One'))) : null; };
    var told = serverRows(c), untold = serverRows(a);
    test(told.names === 'One' && told.reads === 0 && untold.names === 'One', 'a sha the text store is sure of saves reading the file');
    globalThis.__foamLSPRepo__.sha = function(f) { return f === c ? manifest.blobSha(fs.readFileSync(c)) : null; };
    live.fileModelSummary_(a, fs);
    test(live.fileModelSummary_(c, fs)[0].name === 'Nnn', '... and a sha with no rows yet has the file itself parsed, not the one before it');
    delete globalThis.__foamLSPRepo__.sha;

    var x = foam.parse.lsp.FoamIndex.create(), y = foam.parse.lsp.FoamIndex.create();
    x.diskCache_('file-models'); y.diskCache_('file-models');
    write(one, 'X.js', model('Xx')); write(one, 'Y.js', model('Yy'));
    x.fileModelSummary_(path.join(one, 'X.js'), fs); y.fileModelSummary_(path.join(one, 'Y.js'), fs);
    x.saveDiskCaches_(); y.saveDiskCaches_();
    test(serverRows(path.join(one, 'X.js')).reads === 0 && serverRows(path.join(one, 'Y.js')).reads === 0, 'two servers writing keep each other\'s rows');

    var merged = foam.parse.lsp.FoamIndex.create(), worker = {};
    var bytes = Buffer.from(model('Worker'));
    worker['/gone/W.js'] = { mtimeMs: 1, size: 1, sha: manifest.blobSha(bytes), value: [ { name: 'Worker' } ] };
    merged.diskCache_('file-models').merge(worker); merged.saveDiskCaches_();
    write(one, 'W.js', String(bytes));
    var w = serverRows(path.join(one, 'W.js'));
    test(w.reads === 0 && w.names === 'Worker', 'a harvest worker\'s row is kept under the sha it parsed');

    var file = path.join(cache, files()[0]), whole = fs.readFileSync(file);
    fs.writeFileSync(file, whole.subarray(0, whole.length - 20));
    var errors = console.error; console.error = function() {};
    var cut; try { cut = serverRows(a); } finally { console.error = errors; }
    test(cut.reads === 1 && cut.names === 'One', 'a cut-off file is read as empty');

    serverRows(c);
    var facts = path.join(cache, 'facts-x-' + require('crypto').createHash('sha1').update(globalThis.__foamLSPRepo__.id).digest('hex').slice(0, 12) + '.jsonl');
    var used = path.join(cache, files()[0]), week = new Date(Date.now() - 6 * 864e5), old = used.replace(/-\w+\.json$/, '-000000000000.json');
    fs.utimesSync(used, week, week); serverRows(a);
    test(fs.statSync(used).mtimeMs > Date.now() - 864e5, 'a start that writes nothing still marks the cache as used');
    fs.utimesSync(used, week, week);
    fs.writeFileSync(old, '{"key":"","files":{"x":[]}}'); fs.utimesSync(old, new Date(0), new Date(0));
    factStore.prune(facts, new Set([ manifest.blobSha(fs.readFileSync(a)) + ':js' ]));
    test(! fs.existsSync(old) && Math.abs(fs.statSync(used).mtimeMs - week) < 1000, 'prune drops the cache of another version unused for a week, and a cut is not a use');
    test(serverRows(a).reads === 0 && serverRows(c).reads === 1, 'prune drops the rows of texts no worktree holds');

    delete globalThis.__foamLSPRepo__;
    // A whole-second time, which utimes puts back exactly.
    var past = new Date(1700000000000);
    fs.utimesSync(a, past, past);
    serverRows(a);
    sneak(a, model('Six'));
    test(serverRows(a).names === 'One', 'outside a git checkout: per project, by mtime and size, as before');
  } finally {
    globalThis.__foamLSPRoots__ = rootsWas;
    globalThis.__foamLSPInitSourceHash__ = init;
    if ( repoWas === undefined ) delete globalThis.__foamLSPRepo__; else globalThis.__foamLSPRepo__ = repoWas;
  }
}

module.exports = {
  done: h.withCacheDir(function() {
    return run().then(sharedModels).finally(function() {
      if ( cacheBefore === undefined ) delete process.env.FOAM_LSP_CACHE_DIR; else process.env.FOAM_LSP_CACHE_DIR = cacheBefore;
      if ( noCache !== undefined ) process.env.FOAM_LSP_NO_CACHE = noCache;
    });
  })
};
