#!/usr/bin/env node
/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Does this install work for the project in the current folder? One line per check,
// each failure or warning with its fix. Run by `install.sh check`.

'use strict';

var fs   = require('fs');
var path = require('path');
var cp   = require('child_process');

var LSP  = path.join(__dirname, '..');
var argv = process.argv.slice(2);

if ( argv.indexOf('--help') !== -1 || argv.indexOf('-h') !== -1 ) {
  console.log([
    'Checks the install for one FOAM project: node, git, foam3, the clone, the server, the MCP config.',
    '',
    'usage: node doctor.js [--root <dir>] [--no-server]',
    '',
    '--root       the project (default: FOAM_PROJECT_ROOT, else the current folder)',
    '--no-server  skip starting the server (the other checks take under a second)',
    'Exit: 0 no failure, 1 a check failed, 2 usage.',
    '',
    'example: cd ~/myapp && ~/.foam/lsp/install.sh check'
  ].join('\n'));
  process.exit(0);
}

var i    = argv.indexOf('--root');
if ( i !== -1 && ( ! argv[i + 1] || argv[i + 1].startsWith('--') ) ) { console.error('--root needs a folder'); process.exit(2); }
var root = path.resolve(i !== -1 ? argv[i + 1] : process.env.FOAM_PROJECT_ROOT || process.cwd());
var failed = 0;

function ok(text)        { console.log('ok    ' + text); }
function warn(text, fix) { console.log('warn  ' + text + '\n      fix: ' + fix); }
function fail(text, fix) { console.log('FAIL  ' + text + '\n      fix: ' + fix); failed++; }

function git(dir, args) {
  return cp.execFileSync('git', [ '-C', dir ].concat(args), { encoding: 'utf8', stdio: [ 'ignore', 'pipe', 'pipe' ] }).trim();
}

function checkNode() {
  var v = process.versions.node.split('.').map(Number);
  if ( v[0] < 22 ) warn('node ' + process.versions.node + ': only node 22 is tested by CI', 'install node 22 or newer');
  else if ( v[0] === 24 && v[1] < 22 ) warn('node ' + process.versions.node + ' can crash (nodejs/node#62393)', 'install node 24.22.0 or newer');
  else ok('node ' + process.versions.node);
}

function checkGit() {
  try { ok(cp.execFileSync('git', [ '--version' ], { encoding: 'utf8' }).trim()); }
  catch ( e ) { warn('git not found: ' + e.message, 'install git; without it the worktree CLI and lint --diff fail'); }
}

function checkProject() {
  if ( ! fs.existsSync(path.join(root, 'pom.js')) ) {
    fail('no pom.js in ' + root, 'run from the FOAM project root, or pass --root <dir>');
    return false;
  }
  try {
    var roots = require('../lib/resolveFoam')(root);
    ok('project ' + root + ', foam3 ' + roots.foam3);
  } catch ( e ) {
    fail(e.message, 'add foam3 to the project (git submodule update --init), or set FOAM3_ROOT');
    return false;
  }
  if ( ! fs.existsSync(path.join(roots.foam3, 'node_modules')) && ! fs.existsSync(path.join(root, 'node_modules')) ) {
    warn('no node_modules in the project or its foam3', 'run npm install in ' + roots.foam3 + ' if the server fails to boot');
  }
  return true;
}

// A clone that is dirty or off main is never auto-updated.
function checkClone() {
  try {
    var branch = git(LSP, [ 'rev-parse', '--abbrev-ref', 'HEAD' ]);
    var dirty  = git(LSP, [ 'status', '--porcelain' ]);
    var head   = git(LSP, [ 'rev-parse', '--short', 'HEAD' ]);
    if ( branch !== 'main' || dirty ) {
      warn('LSP at ' + LSP + ' is on ' + branch + ' ' + head + ( dirty ? ' with local changes' : '' ) + ', so it is never auto-updated',
        ( dirty ? 'git -C ' + LSP + ' status, then git -C ' + LSP + ' stash -u and ' : '' ) +
        'git -C ' + LSP + ' checkout main (fine to ignore in a development checkout)');
    } else ok('LSP ' + head + ' on main');
  } catch ( e ) {
    warn('cannot read the git state of ' + LSP + ': ' + e.message.split('\n')[0], 'reinstall with ./build.sh lsp-install');
  }
}

var CONFIGS = [
  [ '.mcp.json', 'claude' ], [ '.codex/config.toml', 'codex' ], [ '.gemini/settings.json', 'gemini' ],
  [ '.cursor/mcp.json', 'cursor' ], [ '.pi/mcp.json', 'pi' ]
];

// The agents fill in ${VAR} and ${VAR:-default} in a JSON config (Gemini CLI $VAR too), in the project they start in.
// A variable that is not set is empty for Gemini CLI and Pi, and stays as written for Claude Code.
function fill(text, agent) {
  var vars = Object.assign({}, process.env, { PWD: root });
  // Claude Code sets it for the server it starts, not for the config it reads.
  delete vars.CLAUDE_PROJECT_DIR;
  if ( agent === 'cursor' ) Object.assign(vars, { workspaceFolder: root, userHome: require('os').homedir() });
  return String(text).replace(/\$(?:\{(?:env:)?(\w+)(?::-([^}]*))?\}|(\w+))/g, function(all, name, fallback, bare) {
    if ( bare && agent !== 'gemini' ) return all;
    var value = vars[name || bare];
    return value !== undefined ? value : fallback !== undefined ? fallback : agent === 'gemini' || agent === 'pi' ? '' : all;
  });
}

// A path to paste into a shell.
function quoted(p) { return /[^\w@%+=:,.\/-]/.test(p) ? "'" + p.replace(/'/g, "'\\''") + "'" : p; }

function isServer(arg) { return /server\.js$/.test(arg); }

function checkRegistered() {
  var install = quoted(path.join(LSP, 'editors', 'mcp', 'install.sh'));
  var found = 0;
  CONFIGS.forEach(function(c) {
    var file = path.join(root, c[0]);
    if ( ! fs.existsSync(file) ) return;
    var server = null, project = null;
    try {
      var text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
      if ( c[0].endsWith('.json') ) {
        // Gemini CLI reads comments in its settings.json.
        if ( c[1] === 'gemini' ) text = text.replace(/("(?:\\.|[^"\\])*")|\/\/.*|\/\*[\s\S]*?\*\//g, '$1');
        var entry = text.trim() ? ( JSON.parse(text).mcpServers || {} )['foam-lsp'] : null;
        server = entry && ( entry.args || [] ).map(function(a) { return fill(a, c[1]); }).filter(isServer)[0];
        project = entry && ( entry.env || {} ).FOAM_PROJECT_ROOT;
        project = project && fill(project, c[1]);
      } else {
        var toml = text.replace(/("(?:\\.|[^"\\\n])*"|'[^'\n]*')|#.*/g, '$1');
        // The server's own table and its env table; env may also be inline, `env = { ... }`.
        var tables = toml.split(/^(?=\[)/m).filter(function(s) { return /^\[mcp_servers\.["']?foam-lsp["']?(\.env)?\]/.test(s); }).join('');
        var m = tables.match(/^\s*args\s*=\s*\[((?:\s|,|"[^"\n]*"|'[^'\n]*')*)\]/m);
        server = m && ( m[1].match(/"[^"]*"|'[^']*'/g) || [] ).map(function(s) { return s.slice(1, -1); }).filter(isServer)[0];
        m = tables.match(/\bFOAM_PROJECT_ROOT["']?\s*=\s*(?:"([^"]*)"|'([^']*)')/);
        project = m && ( m[1] || m[2] );
        // As a table or a key: a path in another entry may hold the name too.
        if ( ! server && /^\s*(\[\s*["']?mcp_servers["']?\s*\.\s*["']?foam-lsp["']?\s*[.\]]|(["']?mcp_servers["']?\s*(\.|=.*[{,])\s*)?["']?foam-lsp["']?\s*(\.[^\n=,]*)?=)/m.test(toml) ) {
          found++;
          warn(c[0] + ' names foam-lsp in a form this check does not read', 'write it as [mcp_servers.foam-lsp] with command and args');
          return;
        }
      }
    } catch ( e ) {
      // The file may well hold the entry, so "no foam-lsp entry" is not said too.
      found++;
      fail(c[0] + ( e.code ? ' cannot be read: ' : ' does not parse: ' ) + e.message, 'repair the file, then ' + install + ' ' + c[1]);
      return;
    }
    if ( ! server ) return;
    found++;
    var unfilled = project && ( /\$\{[^}]*\}/.exec(project) || [] )[0];
    project = project && ! unfilled ? path.resolve(root, project) : null;
    if ( ! fs.existsSync(path.resolve(root, server)) ) fail(c[0] + ' points at a missing server: ' + server, install + ' ' + c[1]);
    // The server gets the variable's name as its folder: Codex fills in none, Claude Code not this one.
    else if ( unfilled && ( c[1] === 'codex' || c[1] === 'claude' && unfilled === '${CLAUDE_PROJECT_DIR}' ) ) {
      fail(c[0] + ' has FOAM_PROJECT_ROOT ' + unfilled + ', which is never filled in', 'cd ' + quoted(root) + ' && ' + install + ' ' + c[1]);
    }
    // Its own settings may set it. Cursor has names of its own that are not known here.
    else if ( unfilled && c[1] === 'claude' ) {
      warn(c[0] + ' has FOAM_PROJECT_ROOT ' + unfilled + ', which is not set in this shell', 'set it, or give it a default, as in ' + unfilled.replace('}', ':-.}'));
    }
    // A config copied from another checkout: every answer would be about that one.
    else if ( project && ( ! fs.existsSync(project) || fs.realpathSync(project) !== fs.realpathSync(root) ) ) {
      fail(c[0] + ' answers for another project: ' + project, 'cd ' + quoted(root) + ' && ' + install + ' ' + c[1]);
    } else if ( fs.realpathSync(path.resolve(root, server)) !== fs.realpathSync(path.join(LSP, 'editors', 'mcp', 'server.js')) ) {
      warn(c[0] + ' runs another copy: ' + server, install + ' ' + c[1] + ' to run this one');
    } else ok('MCP registered in ' + c[0]);
  });
  if ( ! found ) warn('no foam-lsp entry in this project\'s agent configs (only an editor needs none)', install + ' claude   (or codex, gemini, cursor, pi)');
}

// The first error lines of the server's log: what follows them is their consequence.
function causes(log) {
  var lines = log.split('\n').filter(function(l) { return l.trim() && ! /\]\s+at /.test(l); });
  var bad = lines.filter(function(l) { return /error|unable|cannot/i.test(l); }).slice(0, 4);
  return ( bad.length ? bad : lines.slice(-5) ).join('\n      ');
}

// Starts a private server as an agent would and asks one question.
function checkServer() {
  return new Promise(function(resolve) {
    var c = cp.spawn('node', [ path.join(LSP, 'editors', 'mcp', 'server.js') ], {
      cwd: root, stdio: [ 'pipe', 'pipe', 'pipe' ],
      env: Object.assign({}, process.env, { FOAM_PROJECT_ROOT: root, FOAM_LSP_NO_DAEMON: '1', FOAM_LSP_NO_INFER: '1' })
    });
    var t0 = Date.now(), errors = '', done = false;
    var finish = function(problem) {
      if ( done ) return;
      done = true;
      clearTimeout(timer);
      if ( problem ) fail('server: ' + problem + '\n      ' + causes(errors),
        'fix the error above (a broken pom.js stops the model load), then run this again');
      else ok('server answers (' + Math.round(( Date.now() - t0 ) / 1000) + ' s to load and answer)');
      c.stdin.end();
      resolve();
    };
    var timer = setTimeout(function() { finish('no answer within 180 s'); c.kill(); }, 180000);
    c.stderr.on('data', function(d) { errors = ( errors + d ).slice(0, 200000); });
    c.on('error', function(e) { finish(e.message); });
    c.on('exit', function(code) { finish('exited with code ' + code); });
    require('readline').createInterface({ input: c.stdout }).on('line', function(line) {
      var m = JSON.parse(line);
      if ( m.id !== 2 ) return;
      var text = m.result && m.result.content[0].text;
      finish(text && ! m.result.isError && /FObject/.test(text) ? null : 'wrong answer: ' + ( text || JSON.stringify(m.error) ));
    });
    var send = function(o) { c.stdin.write(JSON.stringify(o) + '\n'); };
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'foam_definition', arguments: { symbol: 'foam.lang.FObject' } } });
  });
}

( async function() {
  checkNode();
  checkGit();
  var project = checkProject();
  checkClone();
  if ( project ) {
    checkRegistered();
    if ( argv.indexOf('--no-server') === -1 ) await checkServer();
  }
  console.log(failed ? failed + ' check(s) failed.' : 'No failures.');
  process.exit(failed ? 1 : 0);
} )();
