/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The guides stay true: the paths, files, headings, tool names and arguments, test groups, command
// flags, environment variables and feature toggles they name exist, no home folder is written in one,
// and every tool, entry point and test group is named in one.

var h = require('./_harness');
var test = h.test, section = h.section;
var fs = require('fs');
var path = require('path');

var mcp = require('../editors/mcp/server');
var FeatureConfig = require('../src/FeatureConfig');

var ROOT = path.resolve(__dirname, '..');

function read(p) { return fs.readFileSync(path.join(ROOT, p), 'utf8'); }

function list(dir, out) {
  fs.readdirSync(path.join(ROOT, dir || '.'), { withFileTypes: true }).forEach(function(e) {
    if ( e.name === 'node_modules' || e.name === '.git' || e.name === 'target' || e.name === 'out' ) return;
    var p = dir ? dir + '/' + e.name : e.name;
    if ( e.isDirectory() ) list(p, out);
    else out.push(p);
  });
  return out;
}

var files  = list('', []);
var guides = files.filter(function(p) {
  return /^(AGENTS|README)\.md$/.test(p) || /^docs\/[^/]+\.md$/.test(p) ||
    /^editors\/mcp\/[^/]+\.md$/.test(p) || /^\.claude\/skills\/.+\.md$/.test(p);
});
var text = guides.map(read).join('\n');

// Files the guides name that are in foam3, in a project or made at run time.
var OUTSIDE = ( 'pom.js services.jrl rules.jrl ruleGroups.jrl strategyReferences.jrl locales.jrl foam.js ' +
  'Property.js UnstyledTableView.js Menu.js FromCsvRefines.js F3FileJournal.js EndBoot.js build.sh ' +
  'foam-lsp.json foam-check.config.json check.js generator.json report.json lsp.json app.d.ts .mcp.json ' +
  'mcp.json GEMINI.md settings.json config.toml texts.bin params.json New.js init.el package.json tsconfig.json ' +
  'foam-lsp-*.vsix source.js meta.foam.css-block.js' ).split(' ');
var names = new Set(files.map(function(p) { return path.basename(p); }));

section('guides — paths and files');

var missing = [];
guides.forEach(function(guide) {
  var t = read(guide), m;
  var link = /\]\((?!https?:|#)([^)#\s]+)/g;
  while ( ( m = link.exec(t) ) ) {
    if ( ! fs.existsSync(path.resolve(ROOT, path.dirname(guide), m[1])) ) missing.push(guide + ': ' + m[1]);
  }
  // Paths in this repo, in backticks or in a command.
  var repo = /(?:`|<FOAM-LSP>\/|~\/\.foam\/lsp\/)((?:bin|src|lib|test|bench|docs|editors|\.claude|\.github)\/[\w./-]*)/g;
  while ( ( m = repo.exec(t) ) ) {
    var p = m[1].replace(/\.$/, '');
    if ( p.indexOf('src/foam/') === 0 ) continue;   // foam3's
    // A module may be named without its .js, as require() takes it, or with a member.
    if ( ! fs.existsSync(path.join(ROOT, p)) && ! fs.existsSync(path.join(ROOT, p + '.js')) &&
         ! fs.existsSync(path.join(ROOT, p.replace(/\.\w+$/, '') + '.js')) &&
         p.indexOf('node_modules') === -1 ) missing.push(guide + ': ' + p);
  }
  var file = /`([\w.*-]+\.(?:js|ts|json|sh|md|el|toml|jrl))`/g;
  while ( ( m = file.exec(t) ) ) {
    if ( m[1][0] !== '*' && ! names.has(m[1]) && OUTSIDE.indexOf(m[1]) === -1 ) missing.push(guide + ': ' + m[1]);
  }
});
test(! missing.length, 'every path and file a guide names exists — missing: ' + missing.join(', '));

var comments = [];
files.filter(function(p) { return /^(src|lib|bin|editors\/mcp)\/.*\.js$/.test(p); }).forEach(function(p) {
  ( read(p).match(/docs\/[\w-]+\.md/g) || [] ).forEach(function(d) {
    if ( ! fs.existsSync(path.join(ROOT, d)) ) comments.push(p + ': ' + d);
  });
});
test(! comments.length, 'every page a source comment points at exists — missing: ' + comments.join(', '));

// A heading named beside its page: page.md#anchor, or page.md, "Heading".
function headings(page) {
  return ( fs.readFileSync(page, 'utf8').match(/^#+ .+$/gm) || [] ).map(function(h) { return h.replace(/^#+ /, ''); });
}
function slug(h) { return h.toLowerCase().replace(/[^\w\- ]/g, '').replace(/ /g, '-'); }
var badHeadings = [];
files.filter(function(p) { return guides.indexOf(p) !== -1 || /^(src|lib|bin|editors\/mcp)\/.*\.js$/.test(p); }).forEach(function(p) {
  // A name may wrap, in a comment too.
  var t = read(p).replace(/\n\s*(?:\/\/|\*)?\s*/g, ' '), m;
  var anchor = /\]\(([^)#\s]*)#([\w-]+)\)/g;
  while ( ( m = anchor.exec(t) ) ) {
    if ( /^https?:/.test(m[1]) ) continue;
    var page = path.resolve(ROOT, path.dirname(p), m[1] || path.basename(p));
    if ( fs.existsSync(page) && headings(page).map(slug).indexOf(m[2]) === -1 ) badHeadings.push(p + ': #' + m[2]);
  }
  var named = /([\w./-]+\.md)\)?, "([^"]+)"/g;
  while ( ( m = named.exec(t) ) ) {
    var found = [ path.resolve(ROOT, m[1]), path.resolve(ROOT, path.dirname(p), m[1]) ].filter(fs.existsSync)[0];
    if ( found && headings(found).indexOf(m[2]) === -1 ) badHeadings.push(p + ': "' + m[2] + '" of ' + m[1]);
  }
});
test(! badHeadings.length, 'every heading named beside its page exists — missing: ' + badHeadings.join(', '));

var homes = [];
guides.forEach(function(g) {
  ( read(g).match(/\/(?:Users|home)\/(?!you\b)[\w.-]+/g) || [] ).forEach(function(p) { homes.push(g + ': ' + p); });
});
test(! homes.length, 'no guide has a home folder of one machine (write /home/you) — found: ' + homes.join(', '));

var code = files.filter(function(p) { return /^(bin|src|lib|editors)\/.*\.(js|ts|sh|el|rs|json)$|^[^/]+\.(sh|js)$/.test(p); })
  .map(read).join('\n');
var badVars = ( text.match(/\bFOAM3?_[A-Z0-9_]+/g) || [] ).filter(function(v) {
  return ! new RegExp('\\b' + v + ( v.endsWith('_') ? '' : '(?![A-Z0-9_])' )).test(code);
});
test(! badVars.length, 'every environment variable a guide names is read — unknown: ' + badVars.join(', '));

section('guides — MCP tools, entry points, test groups');

var tools = mcp.toolSchemas().map(function(t) { return t.name; });
var unknownTools = ( text.match(/\bfoam_[a-z_0-9]+/g) || [] ).filter(function(n) {
  return n !== 'foam_lsp' && n !== 'foam_css' && n !== 'foam_node' && n !== 'foam_class_selector' && tools.indexOf(n) === -1;
});
test(! unknownTools.length, 'every foam_ tool a guide names exists — unknown: ' + unknownTools.join(', '));

['editors/mcp/README.md', 'editors/mcp/SKILL.md'].forEach(function(g) {
  var absent = tools.filter(function(n) { return read(g).indexOf(n) === -1; });
  test(! absent.length, g + ' names every MCP tool — missing: ' + absent.join(', '));
});

// Arguments, as a call writes them and as the README's table lists them.
var args = {};
mcp.toolSchemas().forEach(function(t) { args[t.name] = Object.keys(t.inputSchema.properties || {}); });
var badToolArgs = [];
function toolArg(tool, a) {
  if ( args[tool] && args[tool].indexOf(a) === -1 ) badToolArgs.push(tool + ' ' + a);
}
var call = /\b(foam_\w+) \{([^}]*)\}/g, c;
while ( ( c = call.exec(text) ) ) {
  ( c[2].replace(/"[^"]*"/g, '').match(/\w+(?=:)/g) || [] ).forEach(toolArg.bind(null, c[1]));
}
read('editors/mcp/README.md').split('\n').forEach(function(row) {
  var cells = row.split(/(?<!\\)\|/), tool = /^ `(foam_\w+)` $/.exec(cells[1] || '');
  if ( ! tool ) return;
  ( cells[2].replace(/\([^()]*\)/g, '').match(/`\w+`/g) || [] ).forEach(function(a) { toolArg(tool[1], a.slice(1, -1)); });
});
test(! badToolArgs.length, 'every tool argument a guide names exists — unknown: ' + badToolArgs.join(', '));

var entries = files.filter(function(p) { return /^bin\/.*\.js$/.test(p); });
var unnamed = entries.filter(function(p) { return text.indexOf(path.basename(p)) === -1; });
test(! unnamed.length, 'every command line entry is named in a guide — missing: ' + unnamed.join(', '));

var run = read('test/run.js');
var groups = run.slice(run.indexOf('var CATEGORIES'), run.indexOf('];', run.indexOf('var CATEGORIES'))).match(/'\w+'/g)
  .map(function(s) { return s.slice(1, -1); });
var testing = read('docs/testing.md');
var unlisted = groups.filter(function(g) { return g !== 'foamTests' ? testing.indexOf('`' + g + '`') === -1 : testing.indexOf(g) === -1; });
test(! unlisted.length, 'docs/testing.md names every test group — missing: ' + unlisted.join(', '));
var badGroups = [];
( text.match(/test\/run\.js [\w,]+/g) || [] ).forEach(function(c) {
  c.split(' ')[1].split(',').forEach(function(g) { if ( groups.indexOf(g) === -1 ) badGroups.push(g); });
});
var listed = /The groups, in run order: (.*?)\. The list/.exec(testing);
( listed ? listed[1].match(/`\w+`/g) : [] ).forEach(function(g) {
  if ( groups.indexOf(g.slice(1, -1)) === -1 ) badGroups.push(g);
});
test(listed && ! badGroups.length, 'every test group a guide names exists — unknown: ' + badGroups.join(', '));

section('guides — command lines');

var SOURCES = { 'foam-lsp-cli.js': 'bin/foam-lsp-cli.js', 'lint-cli.js': 'bin/lint-cli.js', 'doctor.js': 'bin/doctor.js' };
var badFlags = [];
// A usage may go on over the next lines, up to the end of its code.
text.replace(/\n\s+(?=\[?--)/g, ' ').split('\n').forEach(function(line) {
  Object.keys(SOURCES).forEach(function(name) {
    var at = line.indexOf(name + ' ');
    if ( at === -1 ) return;
    ( line.slice(at).split('`')[0].match(/--[a-z][\w-]*/g) || [] ).forEach(function(flag) {
      if ( read(SOURCES[name]).indexOf("'" + flag + "'") === -1 ) badFlags.push(name + ' ' + flag);
    });
  });
});
var commands = ( /\[ ('def'[^\]]*)\]/.exec(read('bin/foam-lsp-cli.js')) || [ '', '' ] )[1];
( text.match(/foam-lsp-cli\.js(?: --\w+)* (?!--)\w+/g) || [] ).forEach(function(c) {
  if ( commands.indexOf("'" + c.split(' ').pop() + "'") === -1 ) badFlags.push(c);
});
test(! badFlags.length, 'every flag a guide passes to a command exists — unknown: ' + badFlags.join(', '));

var badArgs = [];
( text.match(/~\/\.foam\/lsp\/(?:editors\/mcp\/)?install\.sh(?: --?[\w-]+| [\w-]+)+/g) || [] ).forEach(function(c) {
  var parts = c.split(' '), script = read(parts[0].replace('~/.foam/lsp/', ''));
  parts.slice(1).forEach(function(a) {
    if ( ! new RegExp('(^|[\\s|])' + a + '(\\)|\\|)', 'm').test(script) ) badArgs.push(c);
  });
});
test(! badArgs.length, 'every install.sh argument a guide names exists — unknown: ' + badArgs.join(', '));

section('guides — feature toggles');

var flags = Object.keys(FeatureConfig.DEFAULTS);
var table = ( read('docs/feature-toggles.md').match(/^\| `[\w.]+` \| `(?:true|false)` \|/gm) || [] )
  .map(function(row) { return row.split('`')[1]; });
test(flags.slice().sort().join() === table.slice().sort().join(),
  'the toggle table has exactly the flags of FeatureConfig.DEFAULTS — table: ' + table.join(', '));
var badToggles = ( text.match(/`(?:diagnostics|hints|completion|semanticTokens|codeLens)\.\w+`/g) || [] )
  .map(function(s) { return s.slice(1, -1); })
  .filter(function(f) { return flags.indexOf(f) === -1 && ! /\.(js|json)$/.test(f); });
test(! badToggles.length, 'every toggle a guide names exists — unknown: ' + badToggles.join(', '));

section('guides — what an agent loads');

var words = read('AGENTS.md').split(/\s+/).filter(Boolean).length;
test(words <= 700, 'AGENTS.md is at most 700 words (' + words + ')');
test(read('CLAUDE.md').trim() === '@AGENTS.md', 'CLAUDE.md only imports AGENTS.md');
var length = mcp.instructions().length;
test(length < 2048, 'the MCP instructions fit in 2 KB (' + length + ')');
