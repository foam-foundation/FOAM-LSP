/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// One resident LSP per project, shared by every client (editors/mcp/server.js
// connects each Claude session to it), so a new session answers in
// milliseconds instead of booting the FOAM registry (~3 s warm, ~10 s cold).
// Each connection gets its own server (open documents, config) over the one
// booted index. The daemon exits after FOAM_LSP_DAEMON_IDLE_MS (default 30
// min) with no client, and when git HEAD changes (FOAM_LSP_EXIT_ON_HEAD_CHANGE).

var net = require('net');
var fs  = require('fs');

// Where the daemon for a project and LSP version listens. Both sides compute it,
// so a changed LSP source or another project root reaches a different daemon.
function socketPath(projectRoot) {
  var crypto = require('crypto'), os = require('os'), path = require('path');
  var h = crypto.createHash('sha1').update(String(projectRoot));
  var srcDir = __dirname;
  fs.readdirSync(srcDir).filter(function(f) { return /\.js$/.test(f); }).sort().forEach(function(f) {
    h.update(f); h.update(fs.readFileSync(path.join(srcDir, f)));
  });
  var dir = path.join(os.tmpdir(), 'foam-lsp-' + ( process.getuid ? process.getuid() : 'u' ));
  return path.join(dir, h.digest('hex').slice(0, 12) + '.sock');
}

function listen(sockPath) {
  var idleMs = Number(process.env.FOAM_LSP_DAEMON_IDLE_MS) || 30 * 60 * 1000;
  var clients = 0, lastClosed = Date.now();
  var index = globalThis.__foamLSPIndex__;
  index.snapshotRegistered();

  // The next client's server is built ahead, in the idle time, so a connect
  // pays only the pipe-up: building one (handlers, config) takes ~200 ms.
  var PassThrough = require('stream').PassThrough;
  var makeSpare = function() {
    var spare = { input: new PassThrough(), output: new PassThrough(), sock: null };
    require('./server').start({
      input: spare.input, output: spare.output,
      quit: function() { if ( spare.sock ) spare.sock.destroy(); }
    });
    return spare;
  };
  var spare = makeSpare();

  var server = net.createServer(function(sock) {
    clients++;
    var t0 = Date.now();
    // A new client may follow edits and checkouts made since the daemon booted.
    // The file-model cache re-evals only the files whose mtime or size changed;
    // the derived indexes are dropped only when it re-evaled one, and the
    // registry takes the changed files' classes again.
    try {
      var evals = index.fileModelEvals_ || 0;
      index.buildFileIndex();
      if ( ( index.fileModelEvals_ || 0 ) !== evals ) index.invalidateSymbolIndex_();
      index.reregisterChanged();
    }
    catch ( e ) { require('./logError').logLspError('daemon refresh', e); }
    var mine = spare;
    mine.sock = sock;
    sock.pipe(mine.input);
    mine.output.pipe(sock);
    if ( process.env.FOAM_LSP_TIMING ) console.error('[LSP] [timing] daemon connect ' + ( Date.now() - t0 ) + ' ms');
    sock.on('close', function() { clients--; lastClosed = Date.now(); mine.input.end(); });
    sock.on('error', function() { sock.destroy(); });
    setImmediate(function() { spare = makeSpare(); });
  });

  fs.mkdirSync(require('path').dirname(sockPath), { recursive: true, mode: 0o700 });
  try { fs.unlinkSync(sockPath); } catch ( e ) { if ( e.code !== 'ENOENT' ) throw e; }
  server.listen(sockPath, function() {
    console.error('[LSP] daemon listening on ' + sockPath);
    try { fs.rmdirSync(sockPath + '.lock'); } catch ( e ) { if ( e.code !== 'ENOENT' ) throw e; }
  });
  server.on('error', function(e) { console.error('[LSP] daemon socket error: ' + e.message); process.exit(1); });

  var reaper = setInterval(function() {
    if ( ! clients && Date.now() - lastClosed > idleMs ) {
      console.error('[LSP] daemon idle - exiting');
      fs.rmSync(sockPath, { force: true });
      process.exit(0);
    }
  }, Math.min(60000, idleMs));
  reaper.ref();
}

module.exports = { listen: listen, socketPath: socketPath };
