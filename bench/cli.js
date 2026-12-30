#!/usr/bin/env node
// Times bin/foam-lsp-cli.js and compares its references with the LSP's.
//
//   node bench/cli.js calls <root>                         per-call time, warm cache
//   node bench/cli.js worktrees <main> <worktree>...       a worktree's first call: cold cache vs
//                                                          the cache another checkout filled
//   node bench/cli.js accuracy <root> <truth.json>         precision / recall of `refs` against
//                                                          foam_references (truth.json is written
//                                                          from the LSP when it does not exist)
//   node bench/cli.js members <root> <truth.json>          `refs Class.member` against foam_references
//                                                          (truth.json is written when it does not exist)
//
// Each run uses its own FOAM_LSP_CACHE_DIR, so no run reads another's cache.
'use strict';
const { spawn, spawnSync } = require('child_process');
const fs   = require('fs');
const os   = require('os');
const path = require('path');

const CLI = path.join(__dirname, '..', 'bin', 'foam-lsp-cli.js');
const CLASSES = [
  'foam.u2.DetailView', 'foam.u2.view.ReferenceView', 'foam.u2.view.ChoiceView', 'foam.core.app.AppConfig',
  'foam.lang.Method', 'foam.swift.type.Type', 'foam.core.notification.sms.SMSStatus', 'foam.dao.DAO',
  'foam.dao.EasyDAO', 'foam.core.auth.User', 'foam.dao.MDAO',
  'foam.core.ruler.Rule', 'foam.u2.view.TableCellFormatter', 'foam.dao.ArraySink'
];

function cli(root, cacheDir, args) {
  const t = Date.now();
  const r = spawnSync('node', [ CLI, '--root', root ].concat(args), { env: Object.assign({}, process.env, { FOAM_LSP_CACHE_DIR: cacheDir }), maxBuffer: 256 * 1024 * 1024 });
  return { ms: Date.now() - t, out: r.stdout.toString(), status: r.status };
}
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-bench-')); }
const median = a => a.slice().sort((x, y) => x - y)[a.length >> 1];

function calls(root) {
  const cache = tmp();
  cli(root, cache, [ 'status' ]);   // fills the cache
  const set = [ [ 'status' ], [ 'def', 'foam.u2.DetailView' ], [ 'def', 'foam.u2.Element.init' ], [ 'refs', 'foam.u2.DetailView' ],
    [ 'refs', 'foam.dao.DAO' ], [ 'symbols', 'DetailView' ], [ 'hierarchy', 'foam.u2.view.ReferenceView' ],
    [ 'changes', 'foam3/src/foam/u2/view/ReferenceView.js' ] ];
  for ( const args of set ) {
    const ms = []; for ( let i = 0 ; i < 5 ; i++ ) ms.push(cli(root, cache, args).ms);
    console.log(args.join(' ').padEnd(48), 'median', median(ms), 'ms  range', Math.min(...ms) + '-' + Math.max(...ms));
  }
}

function worktrees(main, wts) {
  const shared = tmp();
  const t0 = cli(main, shared, [ 'status' ]);
  console.log('main, empty cache:'.padEnd(34), t0.ms, 'ms', JSON.parse(t0.out).parsed, 'files parsed');
  for ( const wt of wts ) {
    const cold = cli(wt, tmp(), [ 'status' ]);
    const copy = tmp(); for ( const f of fs.readdirSync(shared) ) fs.copyFileSync(path.join(shared, f), path.join(copy, f));
    const warm = cli(wt, copy, [ 'status' ]);
    const c = JSON.parse(cold.out), w = JSON.parse(warm.out);
    console.log(path.basename(wt).padEnd(34), 'cold', cold.ms, 'ms (' + c.parsed + ' parsed) | main\'s cache', warm.ms, 'ms (' + w.cacheHits + ' hits, ' + w.parsed + ' parsed, ' + ( 100 * w.cacheHits / ( w.cacheHits + w.parsed ) ).toFixed(1) + '%)');
  }
}

function lspTruth(root, file, onlyRefs) {
  return new Promise(resolve => {
    const child = spawn('node', [ path.join(__dirname, '..', 'editors', 'mcp', 'server.js') ],
      { env: Object.assign({}, process.env, { FOAM_PROJECT_ROOT: root, FOAM_LSP_NO_DAEMON: '1', FOAM_LSP_CACHE_DIR: tmp() }), stdio: [ 'pipe', 'pipe', 'ignore' ] });
    let buf = '', id = 1; const pending = {};
    child.stdout.on('data', d => { buf += d; let i; while ( (i = buf.indexOf('\n')) >= 0 ) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(l); if ( pending[m.id] ) pending[m.id](m); } catch (e) {} } });
    const rpc = (method, params) => new Promise(r => { const n = id++; pending[n] = r; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
    (async () => {
      await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'bench', version: '0' } });
      const truth = { refs: {}, def: {}, hier: {} };
      const ask = async (name, symbol) => ( await rpc('tools/call', { name, arguments: { symbol } }) ).result.content.map(x => x.text).join('\n');
      if ( onlyRefs ) { for ( const m of onlyRefs ) truth.refs[m] = ( await ask('foam_references', m) ).split('\n'); child.kill(); return resolve(truth.refs); }
      for ( const c of CLASSES ) {
        truth.refs[c] = ( await ask('foam_references', c) ).split('\n');
        truth.def[c]  = ( await ask('foam_definition', c) ).split('\n')[0];
        truth.hier[c] = await ask('foam_type_hierarchy', c);
      }
      child.kill(); fs.writeFileSync(file, JSON.stringify(truth, null, 1)); resolve(truth);
    })();
  });
}

// The LSP's list has what the CLI does not index (deployment journals, the LSP's own
// sources) and entries with no position (0:0: a file that requires or extends a
// subtype of the class). So: score the LSP's in-scope entries, positioned ones by
// file:line, the rest by file against `refs --subtypes`; and say what each extra CLI
// entry is, since an extra is often a real mention the LSP does not list.
const IN_SCOPE = p => /^(src|foam3\/src)\//.test(p);
function kind(text, file) {
  return /^\s*import /.test(text) ? 'java import' : /\.java$/.test(file) ? 'java other'
    : /^\s*(requires: \[ )?'[\w.]+',?( \],?)?\s*$/.test(text) ? 'requires entry' : /class:/.test(text) ? 'class: spec'
    : /extends|implements/.test(text) ? 'extends/implements' : /of:/.test(text) ? 'of:' : 'other string or code';
}

async function accuracy(root, truthFile) {
  const truth = fs.existsSync(truthFile) ? JSON.parse(fs.readFileSync(truthFile, 'utf8')) : await lspTruth(root, truthFile);
  const cache = tmp(); cli(root, cache, [ 'status' ]);
  const t = { pos: 0, posBoth: 0, posFiles: 0, posFilesBoth: 0, bare: 0, bareBoth: 0, out: 0, cliFiles: 0, extraFiles: 0 };
  const extras = {};
  console.log('class'.padEnd(46), 'LSP positioned files/lines  found | LSP no-position files  found via subtypes | CLI-only files');
  for ( const c of CLASSES ) {
    const lsp = truth.refs[c].map(l => /^(.+):(\d+):(\d+)$/.exec(l)).filter(Boolean).map(m => ( { p: m[1], l: +m[2] + 1, c: +m[3] + 1 } ));
    const direct = JSON.parse(cli(root, cache, [ '--limit', '0', 'refs', c ]).out).references;
    const wide   = JSON.parse(cli(root, cache, [ '--limit', '0', '--subtypes', 'refs', c ]).out).references;
    t.out += lsp.filter(x => ! IN_SCOPE(x.p)).length;
    const mine = lsp.filter(x => IN_SCOPE(x.p));
    const positioned = mine.filter(x => x.l > 1 || x.c > 1), bare = mine.filter(x => x.l <= 1 && x.c <= 1);
    const dFiles = new Set(direct.map(x => x.path)), dLines = new Set(direct.map(x => x.path + ':' + x.line)), wFiles = new Set(wide.map(x => x.path));
    const pFiles = new Set(positioned.map(x => x.p)), pLines = new Set(positioned.map(x => x.p + ':' + x.l));
    const bFiles = new Set(bare.map(x => x.p).filter(p => ! pFiles.has(p)));
    const pf = [ ...pFiles ].filter(p => dFiles.has(p)).length, pl = [ ...pLines ].filter(k => dLines.has(k)).length;
    const bf = [ ...bFiles ].filter(p => wFiles.has(p)).length;
    const lspFiles = new Set(mine.map(x => x.p));
    const extra = [ ...dFiles ].filter(p => ! lspFiles.has(p));
    extra.forEach(p => {
      const o = direct.find(x => x.path === p);
      let text = ''; try { text = fs.readFileSync(path.join(root, p), 'utf8').split('\n')[o.line - 1]; } catch (e) {}
      const k = kind(text, p); ( extras[k] = extras[k] || [] ).push(c + ' ' + p + ':' + o.line + '  ' + text.trim().slice(0, 60));
    });
    console.log(c.padEnd(46), String(pFiles.size).padStart(6) + '/' + String(pLines.size).padEnd(6), String(pf).padStart(5) + '/' + String(pl).padEnd(5), '|', String(bFiles.size).padStart(11), String(bf).padStart(10), '|', String(extra.length).padStart(6));
    t.posFiles += pFiles.size; t.posFilesBoth += pf; t.pos += pLines.size; t.posBoth += pl; t.bare += bFiles.size; t.bareBoth += bf; t.extraFiles += extra.length; t.cliFiles += dFiles.size;
  }
  const pct = (a, b) => b ? ( 100 * a / b ).toFixed(1) + '%' : 'n/a';
  console.log('positioned entries, by file: recall ' + pct(t.posFilesBoth, t.posFiles) + ' (' + t.posFilesBoth + '/' + t.posFiles + '), by file:line ' + pct(t.posBoth, t.pos) + ' (' + t.posBoth + '/' + t.pos + ')');
  console.log('no-position entries (via subtypes): recall ' + pct(t.bareBoth, t.bare) + ' (' + t.bareBoth + '/' + t.bare + ')');
  console.log('LSP entries outside src/ and foam3/src/ (not indexed): ' + t.out);
  console.log('CLI files the LSP does not list: ' + t.extraFiles + ' of ' + t.cliFiles + '; by what the first mention is:');
  for ( const k of Object.keys(extras) ) console.log('  ' + String(extras[k].length).padStart(4), k.padEnd(22), extras[k][0]);

  let defOk = 0, supOk = 0, subOk = 0, n = 0;
  for ( const c of CLASSES ) {
    n++;
    const d = JSON.parse(cli(root, cache, [ 'def', c ]).out || '[]')[0];
    const m = /^(.+):(\d+):(\d+)$/.exec(truth.def[c] || '');
    if ( d && m && d.path === m[1] && d.line === +m[2] + 1 ) defOk++;
    const h = JSON.parse(cli(root, cache, [ 'hierarchy', c ]).out || 'null');
    const [ sup, sub ] = truth.hier[c].split(/Subtypes:/).map(t => ( t.match(/\(([\w.]+)\)/g) || [] ).map(x => x.slice(1, -1)).filter(x => x !== 'none'));
    const mine = h || { supertypes: [], subtypes: [] };
    if ( JSON.stringify(sup || []) === JSON.stringify(mine.supertypes) ) supOk++;
    if ( JSON.stringify(( sub || [] ).slice().sort()) === JSON.stringify(mine.subtypes) ) subOk++;
  }
  console.log('definition (file:line equal): ' + defOk + '/' + n + '; hierarchy supertypes equal: ' + supOk + '/' + n + '; direct subtypes equal: ' + subOk + '/' + n);
}

const MEMBERS = [ 'foam.u2.Element.addClass', 'foam.u2.Element.start', 'foam.u2.Element.show', 'foam.dao.ArraySink.array',
  'foam.u2.DetailView.data', 'foam.u2.view.ChoiceView.choices', 'foam.dao.DAO.find', 'foam.dao.DAO.put',
  'foam.u2.TableView.selection', 'foam.lang.FObject.clone' ];

// foam_references of a member: positioned entries by file:line; the CLI's entries by how.
async function members(root, truthFile) {
  let truth;
  if ( fs.existsSync(truthFile) ) truth = JSON.parse(fs.readFileSync(truthFile, 'utf8'));
  else {
    truth = await lspTruth(root, truthFile, MEMBERS);
    fs.writeFileSync(truthFile, JSON.stringify(truth, null, 1));
  }
  const cache = tmp(); cli(root, cache, [ 'status' ]);
  console.log('member'.padEnd(34), 'ms   LSP lines writing the name  found | CLI entries  in LSP files | by how');
  const tot = { lsp: 0, hit: 0, cli: 0, inFiles: 0 }, byHow = {};
  for ( const m of MEMBERS ) {
    const r = cli(root, cache, [ '--limit', '0', 'refs', m ]);
    // The LSP lists subtypes at their class header too; only a line that writes the member name is a usage.
    const writes = x => { try { return fs.readFileSync(path.join(root, x.p), 'utf8').split('\n')[x.l - 1].includes(m.slice(m.lastIndexOf('.') + 1)); } catch (e) { return false; } };
    const cliRefs = r.status === 0 ? ( o => o.references.concat(o.candidates) )(JSON.parse(r.out)) : [];
    const lsp = truth[m].map(l => l.replace(path.resolve(root) + '/', '')).map(l => /^(.+):(\d+):(\d+)$/.exec(l)).filter(Boolean).map(x => ( { p: x[1], l: +x[2] + 1, c: +x[3] + 1 } ))
      .filter(x => IN_SCOPE(x.p) && ( x.l > 1 || x.c > 1 ));
    const lspW = lsp.filter(writes);
    const lines = new Set(cliRefs.map(x => x.path + ':' + x.line)), files = new Set(lsp.map(x => x.p));
    const lspLines = new Set(lspW.map(x => x.p + ':' + x.l));
    const hit = [ ...lspLines ].filter(k => lines.has(k)).length, inFiles = cliRefs.filter(x => files.has(x.path)).length;
    const how = {}; cliRefs.forEach(x => { how[x.how] = ( how[x.how] || 0 ) + 1; byHow[x.how] = ( byHow[x.how] || 0 ) + 1; } );
    console.log(m.padEnd(34), String(r.ms).padStart(4), String(lspLines.size).padStart(8), String(hit).padStart(6), '|', String(cliRefs.length).padStart(10), String(inFiles).padStart(12), '|', JSON.stringify(how));
    tot.lsp += lspLines.size; tot.hit += hit; tot.cli += cliRefs.length; tot.inFiles += inFiles;
  }
  console.log('LSP file:line entries found: ' + tot.hit + '/' + tot.lsp + '; CLI entries: ' + tot.cli + ', in a file the LSP lists: ' + tot.inFiles + '; by how: ' + JSON.stringify(byHow));
}

const [ mode, ...rest ] = process.argv.slice(2);
if ( mode === 'calls' ) calls(rest[0]);
else if ( mode === 'worktrees' ) worktrees(rest[0], rest.slice(1));
else if ( mode === 'members' ) members(rest[0], rest[1]);
else if ( mode === 'accuracy' ) accuracy(rest[0], rest[1]);
else { console.error('usage: node bench/cli.js calls|worktrees|accuracy|members ...'); process.exit(2); }
