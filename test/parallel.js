/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// run.js --jobs=N: the groups split over N processes, with one summary.

var cp = require('child_process'), path = require('path');

// Seconds of a group run by itself on a Mac, less the start, for the slow groups only; any
// other counts as 1. A group far over its number here makes its process the last to end.
var SECONDS = { infer: 51, inferServer: 48, textStore: 44, mcp: 29, runner: 29, cli: 20, usageIndex: 13, lintCli: 13,
  foamIndex: 9, startEdits: 9, ftypechecks: 9, dispatch: 7, navigation: 7, typeHierarchy: 4, diagnostics: 3 };
// No output for this long is a hang: longer than the watchdog's 240s, which a blocked
// event loop never reaches.
var SILENT_MS = 300000;

// Longest first, each to the process with the least so far. Each of `alone` gets a
// process of its own, started when one of the others has ended.
function split(names, jobs, alone) {
  var units = [], own = [], bins = [];
  names.forEach(function(n) {
    if ( alone.indexOf(n) !== -1 ) own.push([ n ]);
    else units.push({ name: n, s: SECONDS[n] || 1 });
  });
  for ( var i = jobs ; i > 0 ; i-- ) bins.push({ names: [], s: 0 });
  units.sort(function(a, b) { return b.s - a.s; }).forEach(function(u) {
    var bin = bins.reduce(function(a, b) { return b.s < a.s ? b : a; });
    bin.names.push(u.name);
    bin.s += u.s;
  });
  return bins.map(function(b) { return b.names; }).concat(own).filter(function(g) { return g.length; });
}

var children = [];

// One process for a list of groups. Its output is written in one piece when it ends.
function start(names, bail) {
  return new Promise(function(resolve) {
    var t0 = Date.now(), out = [], hung = false, timer;
    var child = cp.spawn(process.execPath, [ path.join(__dirname, 'run.js'), names.join(',') ].concat(bail ? '--bail' : []), { stdio: [ 'ignore', 'pipe', 'pipe' ] });
    children.push({ child: child, names: names, out: out });
    child.on('error', function(e) { out.push(Buffer.from(e.message + '\n')); });
    function alive() {
      clearTimeout(timer);
      timer = setTimeout(function() {
        hung = true;
        child.kill('SIGKILL');
        // A process it started may still hold the pipes.
        child.stdout.destroy();
        child.stderr.destroy();
      }, SILENT_MS);
    }
    alive();
    [ child.stdout, child.stderr ].forEach(function(s) { s.on('data', function(d) { out.push(d); alive(); }); });
    child.on('close', function(code, signal) {
      clearTimeout(timer);
      children = children.filter(function(c) { return c.child !== child; });
      // Another process has the first failure.
      if ( child.killed && bail && ! hung ) return resolve({ passes: 0, failures: 0, failed: [] });
      var text = Buffer.concat(out).toString();
      process.stderr.write('\n##### ' + names.join(',') + ' (' + Math.round((Date.now() - t0) / 1000) + 's)\n' + text);
      var sum    = text.split('=== SUMMARY ===').slice(1).pop();
      var counts = sum && /(\d+) passed, (\d+) failed/.exec(sum);
      var failed = text.split('\n').filter(function(l) { return /✘ (FAIL|WATCHDOG)/.test(l); });
      var died   = hung ? 'hung: no output for ' + SILENT_MS / 1000 + 's' :
        ! counts ? 'printed no summary' : ( ( code || signal ) && ! +counts[2] ) ? 'failed' : '';
      if ( died ) failed.push('process ' + names.join(',') + ' ' + died + ' (exit ' + ( signal || code ) + ')');
      resolve({ passes: counts ? +counts[1] : 0, failures: ( counts ? +counts[2] : 0 ) + ( died ? 1 : 0 ), failed: failed });
    });
  });
}

function run(names, jobs, alone, bail) {
  // A stopped run takes its processes with it, and shows how far each got.
  [ 'SIGINT', 'SIGTERM', 'SIGHUP' ].forEach(function(s) {
    process.on(s, function() {
      queue.length = 0;   // a process that ends starts no other
      children.forEach(function(c) { c.child.kill(); });
      process.stderr.write(children.map(function(c) {
        return '\n##### ' + c.names.join(',') + ' (stopped)\n' + Buffer.concat(c.out).toString();
      }).join(''), function() { process.exit(1); });
    });
  });
  var queue = split(names, jobs, alone), results = [];
  function next() {
    return queue.length ? start(queue.shift(), bail).then(function(r) {
      results.push(r);
      if ( bail && r.failures ) {
        queue.length = 0;
        children.forEach(function(c) { c.child.kill(); });
      }
      return next();
    }) : null;
  }
  Promise.all(queue.slice(0, jobs).map(next)).then(function() {
    var passes = 0, failures = 0;
    console.error('\n=== TOTAL ===');
    results.forEach(function(r) {
      passes   += r.passes;
      failures += r.failures;
      r.failed.forEach(function(l) { console.error(l); });
    });
    console.error(passes + ' passed, ' + failures + ' failed');
    process.exitCode = failures ? 1 : 0;
  });
}

module.exports = { split: split, run: run };
