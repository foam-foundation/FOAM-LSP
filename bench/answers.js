#!/usr/bin/env node
// Runs a fixed set of MCP queries and writes each answer (and its time) to a file, so two builds can be
// diffed: the answers must match, the times show the win.
// Usage: FOAM_PROJECT_ROOT=<root> node bench/answers.js <out.json>
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const root = process.env.FOAM_PROJECT_ROOT || process.cwd();
const child = spawn('node', [path.join(__dirname, '..', 'editors', 'mcp', 'server.js')],
  { env: Object.assign({}, process.env, { FOAM_PROJECT_ROOT: root }), stdio: ['pipe', 'pipe', 'ignore'] });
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
const QUERIES = [
  ['foam_definition', { symbol: 'foam.dao.DAO' }],
  ['foam_definition', { symbol: 'foam.u2.DetailView' }],
  ['foam_definition', { symbol: 'clientProgramDAO' }],
  ['foam_definition', { symbol: 'foam.u2.Element.initE' }],
  ['foam_workspace_symbols', { query: 'DetailView' }],
  ['foam_workspace_symbols', { query: 'ProgramDAO' }],
  ['foam_type_hierarchy', { symbol: 'foam.dao.DAO' }],
  ['foam_hover', { symbol: 'foam.u2.DetailView' }],
  ['foam_references', { symbol: 'foam.dao.DAO' }],
  ['foam_references', { symbol: 'foam.u2.DetailView' }],
  ['foam_references', { symbol: 'foam.u2.Element.initE' }],
  ['foam_implementation', { symbol: 'foam.dao.DAO' }],
];
(async () => {
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'bench', version: '0' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const out = [];
  for ( const [name, args] of QUERIES ) {
    const s = Date.now(); const r = await rpc('tools/call', { name, arguments: args });
    const text = r.result && r.result.content ? r.result.content.map(c => c.text).join('\n') : JSON.stringify(r.error || r.result);
    out.push({ name, args, ms: Date.now() - s, text });
    console.log(String(Date.now() - s).padStart(6) + ' ms', name, JSON.stringify(args), '|', text.split('\n')[0].slice(0, 60), '| lines', text.split('\n').length);
  }
  fs.writeFileSync(process.argv[2], JSON.stringify(out, null, 1));
  child.kill(); process.exit(0);
})();
