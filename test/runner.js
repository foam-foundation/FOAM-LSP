/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What test/run.js itself promises: a temp folder per run, and a watchdog that
// only a hang sets off.

var h  = require('./_harness');
var fs = h.fs, path = h.path, os = require('os'), cp = require('child_process');
var test = h.test, section = h.section;

section('runner - a temp folder per run');
(function() {
  var base  = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r-')));
  var seen  = path.join(base, '..', path.basename(base) + '.seen');
  var probe = path.join(base, '..', path.basename(base) + '.js');
  fs.writeFileSync(probe, "if ( /run\\.js$/.test(process.argv[1]) ) process.on('exit', function() {" +
    " require('fs').writeFileSync(" + JSON.stringify(seen) + ", require('os').tmpdir()); });");
  var env = Object.assign({}, process.env, { TMPDIR: base, TEMP: base, TMP: base,
    NODE_OPTIONS: ( process.env.NODE_OPTIONS || '' ) + ' --require=' + JSON.stringify(probe) });
  var run = function(cwd) {
    return cp.spawnSync(process.execPath, [ path.join(__dirname, 'run.js'), 'roots' ], { cwd: cwd, env: env, timeout: h.WAIT_MS }).status;
  };
  try {
    var status = run(process.cwd()), used = fs.readFileSync(seen, 'utf8');
    test(status === 0 && path.dirname(used) === base, 'a run works in its own folder under TMPDIR (' + used + ')');
    test(fs.readdirSync(base).length === 0, '... and removes it at the end');
    // No foam3 here: the run dies before its first test.
    var empty = fs.mkdtempSync(path.join(os.tmpdir(), 'e-'));
    delete env.FOAM3_ROOT;
    test(run(empty) !== 0 && fs.readdirSync(base).length === 0, '... also when the run fails');
  } finally {
    [ base, seen, probe ].forEach(function(p) { fs.rmSync(p, { recursive: true, force: true }); });
  }
})();

section('runner - the watchdog');
(function() {
  // A timer of its own: the other groups' tests run at the same time and restart every real one.
  var real = global.setTimeout, armed, restarts = 0, fired = 0;
  global.setTimeout = function(f, ms) {
    armed = { fire: f, ms: ms };
    return { unref: function() { return this; }, refresh: function() { restarts++; } };
  };
  try { require('./_watchdog').start(1000, function() { fired++; }); }
  finally { global.setTimeout = real; }
  test(armed && armed.ms === 1000 && restarts === 0, 'it is armed with its limit');
  test(restarts === 1, 'a finished test restarts it');
  armed.fire();
  test(fired === 1, '... and at the limit it ends the run');
})();
(function() {
  // A run whose texts never arrive, with the limit cut from 240 s: it hangs before the harness.
  var probe = path.join(os.tmpdir(), 'hang.js');
  fs.writeFileSync(probe, "if ( /run\\.js$/.test(process.argv[1]) ) {" +
    " var real = setTimeout; global.setTimeout = function(f, ms) { return real(f, ms === 240000 ? 200 : ms); };" +
    " require(" + JSON.stringify(path.join(__dirname, '..', 'lib', 'textStore.js')) + ").open = function() {" +
    " setInterval(function() {}, 1000); return new Promise(function() {}); }; }");
  var env = Object.assign({}, process.env, { NODE_OPTIONS: '--require=' + JSON.stringify(probe) });
  delete env.FOAM_LSP_NO_CACHE;
  var run = cp.spawnSync(process.execPath, [ path.join(__dirname, 'run.js'), 'roots' ], { env: env, encoding: 'utf8', timeout: 60000 });
  fs.rmSync(probe);
  test(run.status === 2 && /WATCHDOG/.test(run.stderr), 'run.js starts it before anything that can hang (' + run.status + ')');
})();
