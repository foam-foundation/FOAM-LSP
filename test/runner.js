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

section('runner - a split run');
(function() {
  var parallel = require('./parallel');
  var groups = parallel.split([ 'cli', 'textStore', 'aNewGroup', 'foamTests' ], 2, [ 'foamTests' ]);
  test(JSON.stringify(groups) === '[["textStore"],["cli","aNewGroup"],["foamTests"]]',
    'the slowest first, a group with no time is placed, foamTests is alone and last (' + JSON.stringify(groups) + ')');

  // The processes are stand-ins: a preload answers for each in place of run.js.
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 's-')), probe = path.join(dir, 'probe.js'), seen = path.join(dir, 'seen');
  function split(child, silentMs, flag) {
    fs.writeFileSync(probe, "var fs = require('fs'), list = process.argv[2] || '';" +
      "function summary(p, f) { fs.writeSync(2, '=== SUMMARY ===\\n' + p + ' passed, ' + f + ' failed\\n'); }" +
      "if ( /run\\.js$/.test(process.argv[1]) ) {" +
      " if ( /^--jobs/.test(list) ) { var real = setTimeout; global.setTimeout = function(f, ms) { return real(f, ms === 300000 ? " + ( silentMs || 60000 ) + " : ms); }; }" +
      " else { fs.appendFileSync(" + JSON.stringify(seen) + ", list + ',');" +
      "  var bad = list.split(',').indexOf('roots') !== -1;" + child + " } }");
    var env = Object.assign({}, process.env, { NODE_OPTIONS: '--require=' + JSON.stringify(probe) });
    fs.writeFileSync(seen, '');
    return cp.spawnSync(process.execPath, [ path.join(__dirname, 'run.js'), '--jobs=3' ].concat(flag || []), { env: env, encoding: 'utf8', timeout: 60000 });
  }
  var ok = 'summary(2, 0); process.exit(0);';
  try {
    var r = split(ok);
    var all = cp.spawnSync(process.execPath, [ path.join(__dirname, 'run.js'), 'noSuchGroup' ], { encoding: 'utf8' })
      .stderr.split('Available: ')[1].trim().split(', ');
    var ran = fs.readFileSync(seen, 'utf8').split(',').filter(Boolean);
    test(ran.sort().join() === all.sort().join(), 'every group runs exactly once');
    test(r.status === 0 && /8 passed, 0 failed/.test(r.stderr), 'one summary adds the processes up (' + r.status + ')');

    [ [ "if ( bad ) process.exit(0);", /printed no summary \(exit 0\)/, 'a process that exits 0 with no summary' ],
      [ "if ( bad ) process.kill(process.pid, 'SIGKILL');", /printed no summary \(exit SIGKILL\)/, 'a process that is killed' ],
      [ "if ( bad ) { summary(2, 0); process.exit(1); }", /failed \(exit 1\)/, 'a process that exits 1 with nothing failed' ],
      [ "if ( bad ) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);", /hung: no output/, 'a process that hangs', 3000 ],
      [ "if ( bad ) { summary(2, 0); process.kill(process.pid, 'SIGKILL'); }", /failed \(exit SIGKILL\)/, 'a process killed after its summary' ],
      [ "if ( bad ) { fs.writeSync(2, '  ✘ FAIL: the check\\n'); summary(1, 1); process.exit(1); }",
        /=== TOTAL ===\n.*FAIL: the check\n7 passed, 1 failed/, 'a failed check, named again' ]
    ].forEach(function(c) {
      var r = split(c[0] + ok, c[3]);
      test(r.status === 1 && c[1].test(r.stderr), c[2] + ' fails the run (' + r.status + ')');
    });

    // --bail: a real run with a check that fails, then the split run.
    fs.writeFileSync(probe, "if ( /run\\.js$/.test(process.argv[1]) ) { var load = module.constructor._load;" +
      " module.constructor._load = function(id) { var m = load.apply(this, arguments); if ( id === './roots' ) require(" + JSON.stringify(path.join(__dirname, '_harness')) + ").test(false, 'made to fail'); return m; }; }");
    r = cp.spawnSync(process.execPath, [ path.join(__dirname, 'run.js'), 'roots,classify', '--bail' ],
      { env: Object.assign({}, process.env, { NODE_OPTIONS: '--require=' + JSON.stringify(probe) }), encoding: 'utf8', timeout: 60000 });
    test(r.status === 1 && /made to fail\n\n=== SUMMARY ===\n\d+ passed, 1 failed .*\n$/.test(r.stderr), '--bail ends at the first failure (' + r.status + ')');

    r = split("if ( bad ) { summary(1, 1); process.exit(1); } if ( process.argv[3] !== '--bail' ) process.exit(3);" +
      " Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);" + ok, 0, '--bail');
    test(r.status === 1 && /=== TOTAL ===\n1 passed, 1 failed\n$/.test(r.stderr), 'a split run with --bail stops the other processes (' + r.status + ')');

    r = split("if ( bad ) { for ( var i = 0 ; i < 11 ; i++ ) { fs.writeSync(2, '.'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); } }" + ok, 10000);
    test(r.status === 0, 'a process that keeps printing is not hung, however long it takes (' + r.status + ')');

    r = cp.spawnSync(process.execPath, [ path.join(__dirname, 'run.js'), '--jobs=4x' ], { encoding: 'utf8', timeout: 20000 });
    test(r.status === 2 && /--jobs=4x/.test(r.stderr), 'a mistyped --jobs is refused (' + r.status + ')');

    fs.writeFileSync(probe, "if ( /run\\.js$/.test(process.argv[1]) ) { var log = console.error; console.error = function(s) {" +
      " if ( / passed, /.test(s) ) log('x'.repeat(1e6)); log.apply(console, arguments); }; }");
    r = cp.spawnSync(process.execPath, [ path.join(__dirname, 'run.js'), 'roots' ],
      { env: Object.assign({}, process.env, { NODE_OPTIONS: '--require=' + JSON.stringify(probe) }), encoding: 'utf8', timeout: 60000, maxBuffer: 1e8 });
    test(/ passed, 0 failed\n$/.test(r.stderr), 'a run that wrote a lot still ends with its summary');

    // Told to stop, it takes its processes with it.
    fs.writeFileSync(probe, "if ( /run\\.js$/.test(process.argv[1]) && ! /^--jobs/.test(process.argv[2]) ) {" +
      " require('fs').writeSync(2, 'got this far');" +
      " require('fs').appendFileSync(" + JSON.stringify(seen) + ", process.pid + ',');" +
      " Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000); }");
    fs.writeFileSync(seen, '');
    var env = Object.assign({}, process.env, { NODE_OPTIONS: '--require=' + JSON.stringify(probe) });
    // Into a file: spawnSync reads no more once its time is over.
    var said = path.join(dir, 'said'), fd = fs.openSync(said, 'w');
    cp.spawnSync(process.execPath, [ path.join(__dirname, 'run.js'), '--jobs=2' ], { env: env, stdio: [ 'ignore', 'ignore', fd ], timeout: 8000 });
    fs.closeSync(fd);
    var living = function() {
      return fs.readFileSync(seen, 'utf8').split(',').filter(Boolean).map(Number).filter(function(pid) {
        try { process.kill(pid, 0); return true; } catch ( e ) { return false; }
      });
    };
    // A killed process has its pid until the system clears it away, on Linux a moment after its parent ended.
    for ( var alive = living(), until = Date.now() + 5000 ; alive.length && Date.now() < until ; alive = living() )
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    test(fs.readFileSync(seen, 'utf8') !== '' && ! alive.length, 'a stopped run leaves none of its processes (' + alive.length + ')');
    alive.forEach(function(pid) { process.kill(pid, 'SIGKILL'); });
    test(/\(stopped\)\n[^#]*got this far/.test(fs.readFileSync(said, 'utf8')), 'a stopped run shows what its processes wrote');

    // A process whose reader is gone ends.
    r = cp.spawnSync('/bin/sh', [ '-c', '{ "$0" "$1" config 2>&1 >/dev/null & echo $! >&2; wait; } | head -1; echo ended', process.execPath, path.join(__dirname, 'run.js') ],
      { encoding: 'utf8', timeout: 30000 });
    test(/ended/.test(r.stdout), 'a run whose output nobody reads ends');
    if ( ! /ended/.test(r.stdout) ) process.kill(+r.stderr, 'SIGKILL');

    // A process that cannot start is a failed one, not the end of the run.
    fs.writeFileSync(probe, "if ( /^--jobs/.test(process.argv[2]) ) { var sp = require('child_process'), real = sp.spawn, n = 0;" +
      " sp.spawn = function(cmd, args, opts) { return real.call(this, n++ ? cmd : '/no/such/node', args, opts); }; }" +
      " else if ( /run\\.js$/.test(process.argv[1]) ) { console.error('=== SUMMARY ===\\n1 passed, 0 failed'); process.exit(0); }");
    r = cp.spawnSync(process.execPath, [ path.join(__dirname, 'run.js'), '--jobs=2' ], { env: env, encoding: 'utf8', timeout: 60000 });
    test(r.status === 1 && /ENOENT/.test(r.stderr) && /=== TOTAL ===/.test(r.stderr), 'a process that cannot start fails the run, and the others finish (' + r.status + ')');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})();
