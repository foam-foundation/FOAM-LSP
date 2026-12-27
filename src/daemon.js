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
// min) with no client, when git HEAD changes (FOAM_LSP_EXIT_ON_HEAD_CHANGE),
// when a client connects after an edit the registry cannot follow, and when its
// main thread stops answering (endIfStuck).
//
// socketPath(root) is keyed by project root, resolved foam3 and lib/lspVersion.js.
// listen() refreshes the registry on each connect (FoamIndex.reregisterChanged,
// refreshJournals) and exits when registryStaleReason() names an edit it cannot follow.

var net  = require('net');
var fs   = require('fs');
var path = require('path');

// Where the daemon for a project, its foam3 and the LSP version listens. Both
// sides compute it, so a changed LSP source, another project root or another
// FOAM3_ROOT reaches a different daemon.
function socketPath(projectRoot) {
  var crypto = require('crypto'), os = require('os');
  // With no foam3 found, the daemon's own boot reports why.
  var foam3;
  try { foam3 = require('../lib/resolveFoam')(projectRoot).foam3; }
  catch ( e ) { foam3 = 'none'; }
  var h = crypto.createHash('sha1').update(String(projectRoot) + '\0' + foam3 + '\0' + require('../lib/lspVersion')());
  var dir = path.join(os.tmpdir(), 'foam-lsp-' + ( process.getuid ? process.getuid() : 'u' ));
  return path.join(dir, h.digest('hex').slice(0, 12) + '.sock');
}

// The socket's folder, made if missing, and refused unless it is a folder this
// user owns that no one else can open: under a shared /tmp another user can
// make it first, and mkdir leaves its owner and mode as they are.
function privateDir(sockPath) {
  var dir = path.dirname(sockPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  var st = fs.lstatSync(dir);
  if ( ! st.isDirectory() || ( process.getuid && st.uid !== process.getuid() ) || ( st.mode & 0o077 ) ) {
    throw new Error('FOAM-LSP: ' + dir + ' is not a private folder of this user; remove it, or set FOAM_LSP_NO_DAEMON=1');
  }
  return dir;
}

// Ends this process once its main thread has not run for `ms`. A client gives up
// after 5 minutes (editors/mcp/server.js) and starts another daemon, so by 10 no
// session is still served by this one, and only another thread can end it. It
// counts its own ticks, not the clock: a machine that slept is not stuck.
function endIfStuck(ms) {
  var Worker = require('worker_threads').Worker;
  var ticks = new Int32Array(new SharedArrayBuffer(4)), every = ms / 10;
  new Worker(
    "var d = require('worker_threads').workerData;" +
    "setInterval(function() {" +
    "  if ( Atomics.add(d.ticks, 0, 1) < 10 ) return;" +
    "  try { require('fs').writeSync(2, '[LSP] daemon stuck - ending\\n'); }" +
    "  finally { process.kill(process.pid, 'SIGKILL'); }" +   // also when the disk is full
    "}, d.every);", { eval: true, workerData: { ticks: ticks, every: every } }).unref();
  setInterval(function() { Atomics.store(ticks, 0, 0); }, every).unref();
}

function listen(sockPath) {
  var idleMs = Number(process.env.FOAM_LSP_DAEMON_IDLE_MS) || 30 * 60 * 1000;
  var clients = 0, lastClosed = Date.now(), ino = null;
  var index = globalThis.__foamLSPIndex__;
  index.snapshotRegistered(require('perf_hooks').performance.timeOrigin);

  // Removes the socket only while it is still the one this daemon bound.
  var exit = function(code, why) {
    console.error('[LSP] daemon ' + why + ' - exiting');
    try { if ( ino !== null && fs.lstatSync(sockPath).ino === ino ) fs.unlinkSync(sockPath); }
    catch ( e ) { if ( e.code !== 'ENOENT' ) console.error('[LSP] daemon socket removal: ' + e.message); }
    process.exit(code);
  };

  // The next client's server is built ahead, in the idle time, so a connect
  // pays only the pipe-up: building one (handlers, config) takes ~200 ms.
  var PassThrough = require('stream').PassThrough;
  var makeSpare = function() {
    var spare = { input: new PassThrough(), output: new PassThrough(), sock: null };
    spare.server = require('./server').start({
      input: spare.input, output: spare.output,
      quit: function() { if ( spare.sock ) spare.sock.destroy(); }
    });
    return spare;
  };
  var spare = makeSpare();

  var server = net.createServer(function(sock) {
    var t0 = Date.now();
    // A new client may follow edits and checkouts made since the daemon booted.
    // The derived indexes are dropped only when a file's mtime or size changed (not
    // when one was only read: another worktree may have cached its text), and the
    // registry takes the changed files' classes again. An edit that registering
    // again cannot follow ends the daemon, so the client boots a fresh one.
    try {
      var changes = index.fileChanges_;
      index.buildFileIndex();
      index.refreshDeclarations();
      var changed = index.fileChanges_ !== changes;
      if ( changed ) index.invalidateSymbolIndex_();
      var stale = index.registryStaleReason();
      if ( stale ) { sock.destroy(); return exit(0, stale); }
      if ( index.reregisterChanged() ) changed = true;
      if ( index.refreshJournals() ) changed = true;
      // A server reads journals and the registry when it is built: the spare
      // built before these edits would answer from before them.
      if ( changed ) { spare.server.stop(); spare = makeSpare(); }
    }
    catch ( e ) { require('./logError').logLspError('daemon refresh', e); }
    clients++;
    var mine = spare;
    mine.sock = sock;
    sock.pipe(mine.input);
    mine.output.pipe(sock);
    if ( process.env.FOAM_LSP_TIMING ) console.error('[LSP] [timing] daemon connect ' + ( Date.now() - t0 ) + ' ms');
    sock.on('close', function() { clients--; lastClosed = Date.now(); mine.input.end(); mine.server.stop(); });
    sock.on('error', function() { sock.destroy(); });
    setImmediate(function() { spare = makeSpare(); });
  });
  server.on('error', function(e) { console.error('[LSP] daemon socket error: ' + e.message); process.exit(1); });

  var lock = sockPath + '.lock';
  var dropLock = function() { try { fs.rmdirSync(lock); } catch ( e ) { if ( e.code !== 'ENOENT' ) throw e; } };
  try { privateDir(sockPath); } catch ( e ) { console.error(e.message); process.exit(1); }
  // Another daemon may already answer on this path: leave it be.
  var probe = net.connect(sockPath);
  probe.once('connect', function() {
    probe.destroy();
    dropLock();
    console.error('[LSP] a daemon already listens on ' + sockPath + ' - exiting');
    process.exit(0);
  });
  probe.once('error', function() {
    try { fs.unlinkSync(sockPath); } catch ( e ) { if ( e.code !== 'ENOENT' ) throw e; }
    server.listen(sockPath, function() {
      ino = fs.lstatSync(sockPath).ino;
      console.error('[LSP] daemon listening on ' + sockPath);
      dropLock();
    });
  });

  var reaper = setInterval(function() {
    if ( ! clients && Date.now() - lastClosed > idleMs ) exit(0, 'idle');
  }, Math.min(60000, idleMs));
  reaper.ref();
  // A client told to wait longer (FOAM_LSP_REQUEST_TIMEOUT_MS) is not cut off either.
  endIfStuck(Math.max(10 * 60 * 1000, 2 * ( Number(process.env.FOAM_LSP_REQUEST_TIMEOUT_MS) || 0 )));
}

module.exports = { listen: listen, socketPath: socketPath, privateDir: privateDir, endIfStuck: endIfStuck };
