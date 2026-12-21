#!/usr/bin/env node
// Times the MCP bridge cold start by phase on a FOAM project.
// Usage: FOAM_PROJECT_ROOT=<root> node bench/cold-start.js [--runs N]
// Phases come from the server's stderr lines, stamped on arrival.
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const root = process.env.FOAM_PROJECT_ROOT || process.cwd();
const t0 = Date.now();
const ms = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(6) + 's';
const child = spawn('node', [path.join(__dirname, '..', 'editors', 'mcp', 'server.js')],
  { env: Object.assign({}, process.env, { FOAM_PROJECT_ROOT: root }), stdio: ['pipe', 'pipe', 'pipe'] });
let errBuf = '';
child.stderr.on('data', d => {
  errBuf += d;
  let i;
  while ( (i = errBuf.indexOf('\n')) >= 0 ) {
    const l = errBuf.slice(0, i); errBuf = errBuf.slice(i + 1);
    if ( /\[LSP\] (init|Loading|\d+ models|index|build|timing)|foam-mcp|\[timing\]/.test(l) ) console.log(ms(), l.slice(0, 140));
  }
});
let buf = '', nextId = 1; const pending = {};
child.stdout.on('data', d => {
  buf += d; let i;
  while ( (i = buf.indexOf('\n')) >= 0 ) {
    const l = buf.slice(0, i); buf = buf.slice(i + 1);
    try { const m = JSON.parse(l); if ( pending[m.id] ) pending[m.id](m); } catch (e) {}
  }
});
function rpc(method, params) {
  const id = nextId++;
  return new Promise(r => { pending[id] = r; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
}
async function timed(label, method, params) {
  const s = Date.now(); const r = await rpc(method, params);
  const txt = r.result && r.result.content ? r.result.content[0].text : JSON.stringify(r.error || r.result);
  console.log(ms(), label.padEnd(28), ((Date.now() - s) / 1000).toFixed(1) + 's', '|', txt.split('\n')[0].slice(0, 80));
}
(async () => {
  await timed('initialize', 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'bench', version: '0' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const call = (n, a) => ({ name: n, arguments: a });
  await timed('first definition', 'tools/call', call('foam_definition', { symbol: 'foam.u2.DetailView' }));
  await timed('second definition', 'tools/call', call('foam_definition', { symbol: 'foam.u2.View' }));
  // BENCH_DELAY_MS: idle time before the first references call, as an agent's thinking time would be.
  if ( process.env.BENCH_DELAY_MS ) await new Promise(r => setTimeout(r, Number(process.env.BENCH_DELAY_MS)));
  await timed('first references', 'tools/call', call('foam_references', { symbol: 'foam.u2.DetailView' }));
  await timed('second references', 'tools/call', call('foam_references', { symbol: 'foam.u2.View' }));
  console.log(ms(), 'total');
  child.kill(); process.exit(0);
})();
setTimeout(() => { console.log('timeout'); child.kill(); process.exit(1); }, 600000);
