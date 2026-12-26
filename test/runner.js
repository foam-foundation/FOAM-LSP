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
module.exports = { done: new Promise(function(resolve) {
  var fired = false;
  var timer = h.watchdog(1000, function() { fired = true; });
  setTimeout(function() {
    test(true, 'a finished test, 700 ms into a 1000 ms limit');
    setTimeout(function() {
      test(! fired, '... restarts it: it has not fired 1400 ms in');
      setTimeout(function() {
        test(fired, '... and it fires when no test finishes for the limit');
        clearTimeout(timer);
        resolve();
      }, 1500);
    }, 700);
  }, 700);
}) };
