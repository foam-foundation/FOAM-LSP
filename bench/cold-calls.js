#!/usr/bin/env node
// Repeats the first call of bin/foam-lsp-cli.js on an empty store, and reports how often
// the process crashed, whether every answer is the same, and the time of a call.
//
//   node bench/cold-calls.js <root> [--runs 40] [<FOAM-LSP checkout>...]
//
// With no checkout named it measures this one. Two or more take turns, so the load of
// the machine is the same for each: name a checkout of main to compare with. Each cold
// call is followed by a warm one on the store it left. Exit 1 when a call failed.
//
// The crash it was written for is a bug of Node 24 before 24.22.0, which
// bin/foam-lsp-cli.js avoids. It needs a busy machine: run this beside a build.
'use strict';
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const argv = process.argv.slice(2);
const at   = argv.indexOf('--runs');
const runs = at === -1 ? 40 : Number(argv.splice(at, 2)[1]);
const root = argv.shift();
if ( ! root || ! runs ) { console.error('usage: cold-calls.js <root> [--runs N] [<FOAM-LSP checkout>...]'); process.exit(2); }
const checkouts = ( argv.length ? argv : [ path.join(__dirname, '..') ] ).map(p => path.resolve(p));

// A class most files name: its references cover the facts of the whole tree.
const QUESTION = [ 'refs', 'foam.dao.DAO' ];

function call(checkout, cacheDir) {
  const t = Date.now();
  const r = spawnSync(process.execPath, [ path.join(checkout, 'bin', 'foam-lsp-cli.js'), '--root', root ].concat(QUESTION),
    { env: Object.assign({}, process.env, { FOAM_LSP_CACHE_DIR: cacheDir }), maxBuffer: 256 * 1024 * 1024 });
  return { ms: Date.now() - t, crash: r.signal || ( r.status > 128 ? 'exit ' + r.status : null ), status: r.status, err: r.stderr.toString().trim(),
    answer: crypto.createHash('sha1').update(r.stdout).digest('hex').slice(0, 12) };
}
const median = a => a.length ? a.slice().sort((x, y) => x - y)[a.length >> 1] : 0;
const range  = a => a.length ? median(a) + ' ms (' + Math.min(...a) + '-' + Math.max(...a) + ')' : 'none';

const seen = checkouts.map(() => ({ crashes: [], failed: 0, answers: new Map(), cold: [], warm: [], errs: new Map() }));
function count(map, k) { map.set(k, ( map.get(k) || 0 ) + 1); }

console.log('node', process.version, process.platform, process.arch + ',', runs, 'cold calls each, load', os.loadavg()[0].toFixed(0), 'on', os.cpus().length, 'CPUs');
for ( let i = 0 ; i < runs ; i++ ) checkouts.forEach((c, n) => {
  const s = seen[n], dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-cold-'));
  const cold = call(c, dir);
  if ( cold.crash ) s.crashes.push(cold.crash);
  else if ( cold.status !== 0 ) s.failed++;
  else {
    s.cold.push(cold.ms);
    count(s.answers, cold.answer);
    const warm = call(c, dir);
    if ( warm.crash || warm.status !== 0 ) s.failed++; else { s.warm.push(warm.ms); count(s.answers, warm.answer); }
  }
  if ( cold.err ) count(s.errs, cold.err.split('\n')[0]);
  fs.rmSync(dir, { recursive: true, force: true });
});

const all = new Set();
seen.forEach(s => s.answers.forEach((n, a) => all.add(a)));
checkouts.forEach((c, n) => {
  const s = seen[n];
  console.log('\n' + c);
  console.log('  crashed      ', s.crashes.length, 'of', runs, s.crashes.length ? '(' + Array.from(new Set(s.crashes)).join(', ') + ')' : '');
  console.log('  other failure', s.failed);
  console.log('  answers      ', Array.from(s.answers).map(e => e[0] + ' x' + e[1]).join(', ') || 'none');
  console.log('  cold call    ', range(s.cold));
  console.log('  warm call    ', range(s.warm));
  s.errs.forEach((k, e) => console.log('  stderr       ', k + 'x', e));
});
console.log('\nload at the end', os.loadavg()[0].toFixed(0) + ',', all.size === 1 ? 'every answer is the same' : all.size + ' different answers');
process.exit(all.size === 1 && seen.every(s => ! s.crashes.length && ! s.failed) ? 0 : 1);
