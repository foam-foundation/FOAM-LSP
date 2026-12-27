#!/usr/bin/env node
// Times tree.parse on broken text made from the .js files of a folder: each file cut off
// somewhere, and with one of its backticks taken out.
//
//   node bench/broken.js <folder> [files]
'use strict';
const fs   = require('fs');
const path = require('path');
const tree = require('../lib/read/tree');

const [ dir, count ] = process.argv.slice(2);
if ( ! dir ) { console.error('usage: broken.js <folder> [files]'); process.exit(2); }

const all = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.js') && ! f.includes('node_modules')).sort();
const step = Math.max(1, Math.floor(all.length / ( Number(count) || 500 )));
let seed = 1;
const rnd = (n) => ( seed = seed * 48271 % 2147483647 ) % n;

const times = { cut: [], backtick: [] };
for ( let i = 0 ; i < all.length ; i += step ) {
  const text = fs.readFileSync(path.join(dir, all[i]), 'utf8'), ticks = [ ...text.matchAll(/`/g) ];
  const time = (kind, broken) => {
    const start = process.hrtime.bigint();
    try { tree.parse(broken); } catch ( e ) { if ( ! ( e instanceof RangeError ) ) throw e; }
    times[kind].push({ ms: Number(process.hrtime.bigint() - start) / 1e6, file: all[i] });
  };
  time('cut', text.slice(0, rnd(text.length + 1)));
  if ( ticks.length ) {
    const at = ticks[rnd(ticks.length)].index;
    time('backtick', text.slice(0, at) + text.slice(at + 1));
  }
}
for ( const [ kind, t ] of Object.entries(times) ) {
  if ( ! t.length ) continue;
  t.sort((a, b) => a.ms - b.ms);
  const q = (p) => t[Math.min(t.length - 1, Math.floor(t.length * p))].ms.toFixed(1);
  console.log(`${ kind }: ${ t.length } texts, median ${ q(0.5) } ms, p95 ${ q(0.95) } ms, max ${ q(1) } ms (${ t[t.length - 1].file })`);
}
