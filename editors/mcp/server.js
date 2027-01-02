#!/usr/bin/env node
/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// FOAM LSP MCP Server — exposes the FOAM Language Server as MCP tools
// for any MCP-speaking coding agent (Claude Code, Codex, Gemini, Cursor,
// Pi, ...). Speaks MCP (NDJSON) on its own stdio, spawns the FOAM LSP
// (`bin/lsp-start.js` in this repo) as a child, and speaks LSP (Content-
// Length-framed JSON-RPC) to it.
//
// Tool results are shaped into compact `path:line:character` text rather
// than raw LSP JSON, and navigation tools accept a `symbol` name in place
// of a cursor position — both so AI agents can trace through FOAM code
// efficiently. All positions are 0-based (LSP convention).
//
// Environment:
//   FOAM_PROJECT_ROOT  — absolute path to the FOAM project root (the dir
//                        containing pom.js). Falls back to process.cwd()
//                        if unset.
//
// Requiring this file (e.g. from tests) loads the pure helpers + schemas
// WITHOUT spawning the LSP; the server only boots when run directly.

'use strict';

const { spawn, execFileSync } = require('child_process');
const fs          = require('fs');
const path        = require('path');
const readline    = require('readline');
// Canonical lint-check names — shared with LintHandler.ALL_CHECKS so the
// foam_lint schema can't drift from the checks the server actually runs.
const LINT_CHECKS = require('../../src/lintChecks');

// The LSP entry ships in this repo, two levels up from editors/mcp/.
const LSP_ENTRY = path.join(__dirname, '..', '..', 'bin', 'lsp-start.js');

// --- stderr logger (stdout is reserved for MCP protocol) -----------------

function log() {
  const args = Array.prototype.slice.call(arguments);
  process.stderr.write('[foam-mcp] ' + args.join(' ') + '\n');
}


// --- URI helpers ---------------------------------------------------------

function normalizeUri(raw, projectRoot) {
  if ( ! raw ) return raw;
  if ( raw.startsWith('file://') ) return raw;
  if ( path.isAbsolute(raw) ) return 'file://' + raw;
  return 'file://' + path.resolve(projectRoot, raw);
}

function uriToPath(uri) {
  if ( ! uri ) return uri;
  if ( uri.startsWith('file://') ) return decodeURIComponent(uri.slice(7));
  return uri;
}

// Project-relative path for compact output. Falls back to the absolute path
// when the file lives outside the project root.
function relPath(uri, projectRoot) {
  var p = uriToPath(uri);
  if ( ! p ) return '';
  if ( projectRoot && p.indexOf(projectRoot) === 0 ) {
    var rel = p.slice(projectRoot.length);
    return rel.replace(/^\/+/, '');
  }
  return p;
}

// --- Disk-apply helper (foam_i18n_translate / foam_i18n_apply) -----------

// Writes a WorkspaceEdit (`{ changes: { uri: [ { range, newText } ] } }`)
// straight to disk — these two tools apply their own edits rather than
// asking an editor client (there may not be one; this runs headless from an
// MCP host). Edits within one file are applied in DESCENDING start-offset
// order so an earlier edit's offsets are never invalidated by inserting text
// at a later one first. Safe to merge multiple messages: entries' edits into
// one file's list precisely because each is a single non-overlapping
// insertion (see I18nHandler.translateMessages / applyTranslations) — sorting
// descending here is a second layer of safety on top of that, not a
// substitute for it.
function applyWorkspaceEdit(edit) {
  const changed = [];
  const changes = ( edit && edit.changes ) || {};
  for ( const uri of Object.keys(changes) ) {
    const p = uriToPath(uri);
    let text = fs.readFileSync(p, 'utf8');
    const offs = changes[uri].map(function(e) {
      return { start: posToOffset(text, e.range.start), end: posToOffset(text, e.range.end), newText: e.newText };
    }).sort(function(a, b) { return b.start - a.start; });
    for ( const e of offs ) text = text.slice(0, e.start) + e.newText + text.slice(e.end);
    fs.writeFileSync(p, text);
    changed.push(p);
  }
  return changed;
}
// A position past the end of the document clamps to the end of the document
// rather than throwing: `lines[i].length` on an out-of-range line is a
// TypeError on undefined, which would take down a whole foam_i18n_apply over
// one stale range (an edit built against text that has since shrunk). Per
// the LSP spec, a character past the end of a (non-final) line clamps to
// that LINE's end, not the document's — otherwise an oversized character on
// an early line would swallow every line after it.
function posToOffset(text, pos) {
  const lines = text.split('\n');
  const line  = Math.max(pos.line, 0);
  if ( line >= lines.length ) return text.length;   // past the last line → end of document
  let off = 0;
  for ( let i = 0 ; i < line ; i++ ) off += lines[i].length + 1;
  const lineEnd = off + lines[line].length;
  return Math.min(off + Math.max(pos.character, 0), lineEnd);
}

// --- LSP SymbolKind names (compact output) -------------------------------

const KIND_NAMES = {
  5: 'class', 6: 'method', 7: 'property', 8: 'field', 9: 'constructor',
  10: 'enum', 11: 'interface', 12: 'function', 13: 'variable',
  22: 'enum-value', 24: 'action'
};
function kindName(kind) { return KIND_NAMES[kind] || ('kind' + kind); }

const SEVERITY_NAMES = { 1: 'error', 2: 'warn', 3: 'info', 4: 'hint' };
function severityName(sev) { return SEVERITY_NAMES[sev] || 'info'; }

// --- Output shapers: raw LSP result -> compact agent-friendly text --------

function posOf(range) {
  var s = ( range && range.start ) || { line: 0, character: 0 };
  return s.line + ':' + s.character;
}

var UNSURE_LISTED = 40;

function shapeLocations(res, projectRoot) {
  // { locations, unsure }: an agent must know what may be missing.
  if ( res && res.locations ) {
    var sure = shapeLocations(res.locations, projectRoot);
    var doubt = res.unsure || [];
    if ( ! doubt.length ) return sure;
    var later = doubt.some(function(l) { return l.why === 'still computing'; }) ?
      '\n"still computing": types are still being read, call again for the full answer.' : '';
    return sure + '\n\n' + doubt.length + ' more may refer to it, but what they are read from is not known' +
      ( doubt.length > UNSURE_LISTED ? ' (the first ' + UNSURE_LISTED + ')' : '' ) + ':\n' +
      doubt.slice(0, UNSURE_LISTED).map(function(loc) {
        return relPath(loc.uri, projectRoot) + ':' + posOf(loc.range) + ' (' + loc.why + ')';
      }).join('\n') + later;
  }
  var arr = ! res ? [] : ( Array.isArray(res) ? res : [ res ] );
  if ( arr.length === 0 ) return 'No results.';
  return arr.map(function(loc) {
    return relPath(loc.uri, projectRoot) + ':' + posOf(loc.range);
  }).join('\n');
}

function shapeHover(res) {
  if ( res && res.contents ) {
    if ( typeof res.contents === 'string' ) return res.contents;
    if ( res.contents.value ) return res.contents.value;
  }
  return 'No hover information.';
}

function shapeDocumentSymbols(res, projectRoot) {
  if ( ! Array.isArray(res) || res.length === 0 ) return 'No symbols.';
  var lines = [];
  function walk(sym, depth) {
    var indent = '  '.repeat(depth);
    // range covers the whole definition (a property's `{` line); the name's
    // own line is selectionRange, which is what a caller wants to jump to.
    var at   = sym.selectionRange || sym.range;
    var line = ( at && at.start ) ? at.start.line : 0;
    lines.push(indent + sym.name + ' [' + kindName(sym.kind) + '] @' + line);
    if ( Array.isArray(sym.children) ) {
      for ( var i = 0 ; i < sym.children.length ; i++ ) walk(sym.children[i], depth + 1);
    }
  }
  for ( var i = 0 ; i < res.length ; i++ ) walk(res[i], 0);
  return lines.join('\n');
}

function shapeWorkspaceSymbols(res, projectRoot, cap) {
  if ( ! Array.isArray(res) || res.length === 0 ) return 'No matching symbols.';
  cap = cap || 60;
  var shown = res.slice(0, cap);
  var lines = shown.map(function(s) {
    var loc  = s.location || {};
    var line = ( loc.range && loc.range.start ) ? loc.range.start.line : 0;
    var name = s.containerName ? ( s.containerName + '.' + s.name ) : s.name;
    // A class, enum or interface is contained by its own id.
    if ( [ 5, 10, 11 ].indexOf(s.kind) !== -1 && s.containerName &&
         ( '.' + s.containerName ).endsWith('.' + s.name) ) name = s.containerName;
    return name + ' [' + kindName(s.kind) + '] ' + relPath(loc.uri, projectRoot) + ':' + line;
  });
  if ( res.length > cap ) {
    lines.push('… ' + ( res.length - cap ) + ' more — narrow the query for the rest.');
  }
  return lines.join('\n');
}

function shapeDiagnostics(res, projectRoot, uri) {
  // A single-file request returns Diagnostic[]; a whole-workspace request
  // returns { uri: Diagnostic[] }.
  function fmt(rel, d) {
    var line = ( d.range && d.range.start ) ? d.range.start.line : 0;
    var col  = ( d.range && d.range.start ) ? d.range.start.character : 0;
    var code = d.code ? ( ' ' + d.code ) : '';
    return rel + ':' + line + ':' + col + ' [' + severityName(d.severity) + code + '] ' + d.message;
  }
  var unchecked = ': not checked (only FOAM models, pom.js and .jrl files are).';
  if ( res === null ) return relPath(uri, projectRoot) + unchecked;
  if ( Array.isArray(res) ) {
    if ( res.length === 0 ) return 'No diagnostics.';
    var rel = relPath(uri, projectRoot);
    return res.map(function(d) { return fmt(rel, d); }).join('\n');
  }
  if ( res && typeof res === 'object' ) {
    if ( Object.keys(res).length === 0 ) return 'No file checked: none is open since the server started. Pass uri.';
    var lines = [];
    for ( var u in res ) {
      var r = relPath(u, projectRoot);
      if ( res[u] === null ) { lines.push(r + unchecked); continue; }
      if ( res[u] && res[u].failed ) { lines.push(r + ': check failed: ' + res[u].failed); continue; }
      var ds = res[u] || [];
      for ( var i = 0 ; i < ds.length ; i++ ) lines.push(fmt(r, ds[i]));
    }
    return lines.length ? lines.join('\n') : 'No diagnostics.';
  }
  return 'No diagnostics.';
}

function shapeItems(items, projectRoot) {
  // items: TypeHierarchyItem[] / CallHierarchyItem[] (name + uri + range).
  if ( ! Array.isArray(items) || items.length === 0 ) return null;
  return items.map(function(it) {
    return it.name + ' (' + ( it.detail || '' ) + ') — ' +
      relPath(it.uri, projectRoot) + ':' + posOf(it.range);
  });
}

function shapeCodeActions(res) {
  if ( ! Array.isArray(res) || res.length === 0 ) return 'No code actions.';
  return res.map(function(a, i) {
    var title = a.title || ( a.command && a.command.title ) || ( 'action ' + i );
    return '- ' + title;
  }).join('\n');
}

function shapeLintFindings(result, projectRoot) {
  const findings = ( result && result.findings ) || [];
  if ( ! findings.length ) return 'No lint findings.';
  const lines = [];
  for ( const f of findings ) {
    lines.push(f.severity.toUpperCase().padEnd(6) + f.check.padEnd(16) +
      relPath('file://' + f.path, projectRoot) + ':' + f.line);
    lines.push('       ' + f.message);
    if ( f.fix ) lines.push('       fix: ' + f.fix);
  }
  lines.push('---');
  lines.push(findings.filter(f => f.severity === 'error').length + ' error(s), ' +
             findings.filter(f => f.severity === 'warn').length + ' warn(s)');
  return lines.join('\n');
}

// --- MCP tool schemas -----------------------------------------------------

function toolSchemas() {
  // Every navigation tool accepts EITHER a `symbol` name OR a cursor position
  // (uri + line + character). Positions are 0-based.
  const target = {
    symbol:    { type: 'string',  description: "Name-addressed target: a class id (\"foam.u2.DetailView\"), a short class name (\"DetailView\"), or Class.member (\"foam.u2.DetailView.data\", \"foam.dao.DAO.find\"). Use this instead of uri+line+character to navigate by name." },
    uri:       { type: 'string',  description: 'Absolute path, project-relative path, or file:// URI (used with line+character)' },
    line:      { type: 'integer', description: '0-based line number' },
    character: { type: 'integer', description: '0-based column' }
  };
  return [
    {
      name:        'foam_hover',
      description: 'FOAM-aware hover for a class or member. Returns class docs, property types, method signatures, and short-name resolution from the live FOAM registry. Address by symbol name or cursor position.',
      inputSchema: { type: 'object', properties: target }
    },
    {
      name:        'foam_definition',
      description: 'Where is class X defined? Use instead of grep for "where is X defined" / "which file has class X": resolves the FOAM class id or short name to path:line even when the filename differs from the class name. A short name that several classes share gives one line for each. Address by symbol name ("RulerDAO", "foam.dao.ProxyDAO", "Class.member") or cursor position.',
      inputSchema: { type: 'object', properties: target }
    },
    {
      name:        'foam_references',
      description: 'Who uses class X, or Class.member? Use instead of grep for "who extends X", "who implements X", "what uses / references X", "where is X required or imported": returns the direct subclasses and implementors (not their subclasses) and the JS usages, javaCode blocks, context-key strings and .jrl journal rows that name X, in one call, with path:line:character, .java files and test-flagged classes included. For a member, uses whose receiver class is unknown are listed apart as "may refer". Files over 2 MB are skipped. Address by symbol name ("foam.core.ruler.RuleAction", "foam.core.ruler.Rule.enabled") or cursor position.',
      inputSchema: { type: 'object', properties: target }
    },
    {
      name:        'foam_implementation',
      description: 'Who implements interface X / who extends class X directly? Use instead of grep for "implementors of X", "classes that extend X directly": returns the classes that name X in implements: (or extend class X directly) with path:line, including those defined in a different file; their own subclasses are not listed (call foam_type_hierarchy on each to go deeper). Address by symbol name or cursor position.',
      inputSchema: { type: 'object', properties: target }
    },
    {
      name:        'foam_type_definition',
      description: 'For a property usage, jump to the property type class (e.g. a CurrencyCode property → foam.lang.CurrencyCode). Address by symbol name or cursor position.',
      inputSchema: { type: 'object', properties: target }
    },
    {
      name:        'foam_type_hierarchy',
      description: 'What does class X extend, and what extends it? Use instead of grep for "extends chain of X", "subclasses of X", "is A a kind of B": supertypes is the whole extends chain up to FObject (implemented interfaces are not in it, nor are library classes such as HttpServlet that a hand-written .java class extends, so read the .java file when it says none); subtypes are the direct subclasses only, counted (for an interface, also the classes that implement it), so call again on a subtype to go deeper. Address by symbol name or cursor position.',
      inputSchema: {
        type: 'object',
        properties: Object.assign({}, target, {
          direction: { type: 'string', enum: ['subtypes','supertypes','both'], description: 'Which way to walk the hierarchy (default both)' }
        })
      }
    },
    {
      name:        'foam_call_hierarchy',
      description: 'Who calls method Class.method, and what does it call? Use instead of grep for "callers of X.y", "who calls y", "what does y call": returns the calling and called methods (each line is that method\'s declaration, not the call; an inner class has no such line and shows the call) across JS, javaCode and .java files, resolving overrides that a text search cannot tell apart. Address by symbol name (Class.method) or cursor position.',
      inputSchema: {
        type: 'object',
        properties: Object.assign({}, target, {
          direction: { type: 'string', enum: ['incoming','outgoing','both'], description: 'incoming = who calls this, outgoing = what this calls (default both)' }
        })
      }
    },
    {
      name:        'foam_journal_values',
      description: 'Which journal rows have property X = value Y, counting the rows that leave X unset? Use instead of grep for "which rows have strictMode / enabled / lifecycleState ...": a .jrl row stores only what it sets, every other property takes the model default, and an Enum is stored as its ordinal, so grep misses the defaulted rows and shows numbers for the rest. Returns one line per row (its line is 1-based, unlike positions): row id (or line), class, the value (enum NAME, plus ordinal when stored as a number) and SET (in the journal) or DEFAULT (from the model). A dotted property reads a nested object ("action.strictMode"). Rows of one id in a file are merged as the server replays them; the same id in another journal of that name, among those the path matches, is noted. Rows whose class lacks the property, or that carry no class (the DAO supplies it), are listed as skipped, and entries that do not evaluate are counted with their lines.',
      inputSchema: {
        type: 'object', required: ['path', 'property'],
        properties: {
          path:     { type: 'string', description: 'A .jrl file or glob relative to the workspace root, e.g. "deployment/demo/rules.jrl" or "deployment/*/rules.jrl"' },
          property: { type: 'string', description: 'Property name, or a dotted path into a nested object, e.g. "strictMode" or "action.strictMode"' },
          class:    { type: 'string', description: 'Only rows of this class (class id, short name, or a superclass id)' }
        }
      }
    },
    {
      name:        'foam_document_symbols',
      description: 'Outline of a FOAM file: classes, properties, methods, actions, with line numbers. Good for quickly understanding a model.',
      inputSchema: {
        type: 'object', required: ['uri'], properties: { uri: target.uri }
      }
    },
    {
      name:        'foam_workspace_symbols',
      description: 'Find a FOAM class, property or method by part of its name (substring). Use instead of grep/find when you do not know the exact class id or file: "is there a class called ...Rule", "which DAOs are named ...Dispute...". Returns up to 60 ranked hits as name [kind] path:line; narrow the query if truncated.',
      inputSchema: {
        type:     'object',
        required: ['query'],
        properties: {
          query: { type: 'string', description: 'Class/member name or substring, e.g. "DetailView" or "DAO"' }
        }
      }
    },
    {
      name:        'foam_diagnostics',
      description: 'FOAM-aware diagnostics for a file: unknown class references, wrong foam.nanos.* imports, CSS-token violations, invalid getters/setters in javaCode blocks. Without uri: the files this session has opened and those a save of one of them checked again, not the whole workspace. Answers after the check is done; the first one of a session can take some 20 s.',
      inputSchema: {
        type: 'object', properties: { uri: target.uri }
      }
    },
    {
      name:        'foam_code_actions',
      description: 'Lists the titles of the quick fixes for a file\'s FOAM diagnostics (it does not apply them): extract hardcoded display strings to messages: entries (i18n), replace raw colors with $css-tokens, correct wrong Java import packages, did-you-mean class suggestions. Optionally scope to one 0-based line.',
      inputSchema: {
        type:     'object',
        required: ['uri'],
        properties: {
          uri:  target.uri,
          line: { type: 'integer', description: 'Optional 0-based line — only return actions for diagnostics touching this line' }
        }
      }
    },
    {
      name:        'foam_i18n_translate',
      description: 'Translate the FOAM messages: entries of a file that lack one of the languages. With a local model running (Ollama/LM Studio), translates and applies the edit directly. Without one, returns a needs-translations payload — translate the strings yourself (preserve ${...}, {0}, HTML tags exactly) and call foam_i18n_apply. The languages are those given, else the project\'s (foam-lsp.json i18n.languages or journals/locales.jrl); with neither, the answer asks for them.',
      inputSchema: {
        type:     'object',
        required: ['file'],
        properties: {
          file:        { type: 'string', description: 'Absolute path or project-relative path to the FOAM model file' },
          messageName: { type: 'string', description: 'Optional — translate only this messages: entry name. Omit to translate every entry in the file that lacks one of the languages.' },
          languages:   { type: 'array', items: { type: 'string' }, description: 'Optional — target language codes (e.g. ["fr","de"]). Omit to use the workspace-configured target languages.' }
        }
      }
    },
    {
      name:        'foam_i18n_apply',
      description: "Apply translations produced after a needs-translations response from foam_i18n_translate. Input: { file, translations: { MESSAGE_NAME: { fr: '...' } } }. Validates placeholder survival; rejects the whole call listing offending strings if any placeholder was lost.",
      inputSchema: {
        type:     'object',
        required: ['file', 'translations'],
        properties: {
          file:         { type: 'string', description: 'Absolute path or project-relative path to the FOAM model file' },
          translations: { type: 'object', description: 'Map of message name -> { languageCode: translatedText }, e.g. { UPLOAD_COMPLETE_MSG: { fr: "Envoi terminé" } }' }
        }
      }
    },
    {
      name:        'foam_permissions',
      description: "Which permissions a FOAM class asks for, and the exact names to grant: properties flagged readPermissionRequired / writePermissionRequired / updatePermissionRequired / columnPermissionRequired (set on the class or inherited), sections marked permissionRequired, and actions with availablePermissions / enabledPermissions / confirmationRequiredPermissions. Names follow the runtime's rule, e.g. User.created needs 'user.ro.created' or 'user.rw.created' to be read. On an interface the class part is `<class>`: use the implementing class's short name. It lists what the flags and keys of the class declare, not the auth.check calls in javaCode or JS. Address by symbol: a class, or Class.member for one property or action.",
      inputSchema: {
        type:     'object',
        required: ['symbol'],
        properties: { symbol: target.symbol }
      }
    },
    {
      name:        'foam_lint',
      description: 'Registration-completeness lint (it also loads the files it is given, or git\'s changed ones, so a new file\'s class becomes known to the other tools; its lines are 1-based): classes missing from pom.js, Rules whose ruleGroup is undefined (rule never runs), StrategyReference entries pointing at missing classes / implementors invisible in the Rule-creation UI. With scope=paths also Java the build would refuse: classes that do not exist or are not imported, super calls with no parent class. Run after adding classes, rules, jrl entries or Java.',
      inputSchema: {
        type: 'object',
        properties: {
          scope:           { type: 'string', enum: [ 'all', 'paths' ], description: "Default 'all'. 'paths' filters findings to the given files (pass changed files for a diff-scoped run)." },
          paths:           { type: 'array', items: { type: 'string' }, description: 'Project-relative or absolute paths (used with scope=paths)' },
          checks:          { type: 'array', items: { type: 'string', enum: LINT_CHECKS }, description: 'Subset of: ' + LINT_CHECKS.join(', ') + '. Default: ' + LINT_CHECKS.DEFAULT.join(', ') + ', with scope=paths also ' + LINT_CHECKS.PATHS.join(', ') + '; ' + LINT_CHECKS.OPT_IN.join(', ') + ' otherwise run only when named (typing: a property with no class, an untyped argument or import; journal-rows: journal rows FOAM cannot use, unknown classes and keys; java-names: Java classes that do not exist or are not imported, super calls with no parent class).' },
          strategyTargets: { type: 'array', items: { type: 'string' }, description: "Extra strategy interfaces for the strategy-ref check. Default: ['foam.core.ruler.RuleAction']." }
        }
      }
    }
  ];
}

// --- Server instructions ---

// Shown to the agent at connect. Some clients cut it at 2 KB (test/guides.js holds it under that).
function instructions() {
  return [
    'Ask here before grep. These tools read the FOAM class registry and the files.',
    '- Where is X: foam_definition {symbol:"RulerDAO"}',
    '- Only part of a name: foam_workspace_symbols {query:"Ruler"}',
    '- Who uses X, in JS, javaCode, .java, .jrl: foam_references {symbol:"foam.core.ruler.RuleAction"} or a Class.member',
    '- What X extends and what extends it: foam_type_hierarchy {symbol:"foam.dao.ProxyDAO"}; who implements an interface: foam_implementation',
    '- Who calls a method, what it calls: foam_call_hierarchy {symbol:"foam.dao.DAO.find"}',
    '- Docs, type, signature: foam_hover {symbol:"foam.u2.DetailView.data"}',
    '- Journal rows by property value, unset ones too: foam_journal_values {path:"src/**/rules.jrl", property:"enabled"}',
    '- Permission names: foam_permissions {symbol:"foam.core.auth.User"}',
    '- A file you just wrote: foam_lint {scope:"paths", paths:["src/x/New.js"]} first. Until then its class is unknown to definition and hierarchy.',
    'Positions are 0-based (lint and journal lines 1-based). symbol takes a class id, short name or Class.member.',
    'Cannot see: what code builds at runtime; files or journals over 2 MB (grep them). A use through a receiver of unknown class is listed apart. Read behaviour with Read.',
    'First call loads the models: 10-30 s, more on a first run. If the server is down, reconnect it (Claude Code: /mcp); meanwhile this answers with no server:',
    'node ' + path.join(__dirname, '..', '..', 'bin', 'foam-lsp-cli.js') + ' def|refs|symbols|hierarchy <name>'
  ].join('\n');
}

// --- FOAM LSP client ------------------------------------------------------

class FoamLSPClient {
  constructor(projectRoot) {
    this.projectRoot       = projectRoot;
    this.nextId            = 1;
    this.pending           = new Map();       // id -> { resolve, reject }
    this.openedUris        = new Map();       // uri -> { mtimeMs, version }
    this.pushedUris        = new Set();       // files the server pushed diagnostics for, open or not
    this.buffer            = Buffer.alloc(0);
    this.isReady           = false;
    this.child             = null;
    this.lastUsed          = Date.now();
    this._resetReady();

    // Idle reaper: the LSP holds the whole FOAM registry in memory, which is
    // wasted on a session that stopped calling foam tools. Kill the child
    // after FOAM_LSP_IDLE_MS without use (default 30 min); the exit handler
    // resets state so the next tool call boots a fresh one.
    const idleMs = Number(process.env.FOAM_LSP_IDLE_MS) || 30 * 60 * 1000;
    setInterval(function() {
      if ( this.keepWarm ) return;          // FTypechecks waits on it: see keepWarm
      if ( this.child && this.isReady && this.pending.size === 0 &&
           Date.now() - this.lastUsed > idleMs ) {
        log('LSP idle for ' + Math.round(idleMs / 60000) + 'min — stopping (next call reboots it)');
        this.child.kill();
      }
    }.bind(this), Math.min(60000, idleMs)).unref();
  }

  _resetReady() {
    this._whenReady = new Promise(function(resolve, reject) {
      this._resolveReady = resolve;
      this._rejectReady  = reject;
    }.bind(this));
    // Silence unhandledRejection when a boot fails with no awaiter;
    // awaiters still observe the rejection.
    this._whenReady.catch(function() {});
  }

  // Lazy boot: the LSP costs ~10-15s and a large registry to start, and many
  // MCP sessions never call a foam tool. Spawn on first use, not at startup.
  whenReady() {
    this.lastUsed = Date.now();
    if ( ! this.child ) this.start();
    return this._whenReady;
  }

  start() {
    if ( this.child ) return;
    const entry = LSP_ENTRY;
    if ( ! fs.existsSync(entry) ) {
      this._rejectReady(new Error('FOAM LSP entry not found at ' + entry));
      return;
    }
    log('spawning LSP:', 'node', entry, '(cwd=' + this.projectRoot + ')');

    // When the child dies mid-boot, the exit handler rejects the ready
    // promise and swaps in a fresh one for the NEXT boot — and only then
    // does the initialize .catch below fire. Settle the promise THIS boot
    // owns, not whatever is current at that point.
    const rejectBoot = this._rejectReady;

    // Default: one resident LSP per project, shared by every session
    // (src/daemon.js). FOAM_LSP_NO_DAEMON=1 spawns a private one as before.
    // Stale-index guard: the LSP exits when git HEAD changes (branch switch);
    // our exit handler resets state and the next tool call boots a fresh index.
    this.child = process.env.FOAM_LSP_NO_DAEMON
      ? spawn('node', [entry], {
          cwd:   this.projectRoot,
          stdio: ['pipe', 'pipe', 'pipe'],
          env:   Object.assign({}, process.env, { FOAM_LSP_EXIT_ON_HEAD_CHANGE: '1' })
        })
      : connectDaemon(this.projectRoot, entry);

    // A write can race the child's death (idle reap, crash): stdin then
    // emits a stream 'error' which, unhandled, would crash the wrapper.
    // The 'exit' handler already rejects the in-flight requests.
    this.child.stdin.on('error', function() {});
    this.child.stderr.on('data', function(chunk) {
      // Forward LSP stderr to our stderr with a prefix; never touch stdout.
      const text = chunk.toString('utf8');
      text.split('\n').forEach(function(ln) {
        if ( ln ) process.stderr.write('[foam-lsp] ' + ln + '\n');
      });
    });
    const child = this.child;
    // A dropped server may still write: its bytes must not reach the next one's buffer.
    child.stdout.on('data', function(d) { if ( this.child === child ) this._onStdout(d); }.bind(this));
    child.on('exit', function(code, signal) { this._onExit(child, code, signal); }.bind(this));

    // Kick off initialize.
    this._rawRequest('initialize', {
      processId:    process.pid,
      rootUri:      'file://' + this.projectRoot,
      initializationOptions: { errorsAsErrors: true },
      capabilities: {
        textDocument: {
          publishDiagnostics: { relatedInformation: false },
          hover:              { contentFormat: ['markdown', 'plaintext'] }
        }
      },
      workspaceFolders: [{
        uri:  'file://' + this.projectRoot,
        name: path.basename(this.projectRoot)
      }]
    }).then(function(initResult) {
      log('LSP initialized');
      this._wasReady = true;
      this._notify('initialized', {});
      this.isReady = true;
      this._resolveReady(initResult);
    }.bind(this)).catch(function(e) {
      log('LSP initialize failed:', e.message);
      rejectBoot(e);
      // Reap the half-booted child; its exit handler resets state so a
      // later tool call can retry from scratch.
      if ( this.child && ! this.child.killed ) this.child.kill();
    }.bind(this));
  }

  _onExit(child, code, signal) {
    if ( this.child !== child ) return;   // dropped already
    log('LSP exited code=' + code + ' signal=' + signal);
    if ( ! this.isReady ) {
      const why = this.child && this.child.exitReason;
      this._rejectReady(new Error('LSP exited during init (code=' + code + ')' + ( why ? ': ' + why : '' )));
    }
    // Reset to the pre-boot state so the next tool call respawns a fresh
    // LSP (idle exit, crash, or kill — all recover the same way).
    this.child   = null;
    this.isReady = false;
    this.buffer  = Buffer.alloc(0);
    this.openedUris.clear();
    this.pushedUris = new Set();
    for ( const p of this.pending.values() ) {
      p.reject(new Error('LSP exited (code=' + code + ', signal=' + signal + ')'));
    }
    this.pending.clear();
    const wasReady = this._wasReady;
    this._wasReady = false;
    this._resetReady();
    // EXPERIMENT (FTypechecks): keep an LSP running, so the check after an edit
    // finds the types file written. A branch switch (HEAD change) restarts it at
    // once. Not after a failed boot: that would loop.
    // At most 5 restarts in 10 minutes: an LSP that keeps dying is left stopped.
    const now = Date.now();
    this._restarts = ( this._restarts || [] ).filter(function(t) { return now - t < 600000; });
    if ( this.keepWarm && wasReady && this._restarts.length < 5 ) {
      this._restarts.push(now);
      setTimeout(function() { if ( ! this.child ) this.start(); }.bind(this), 2000);
    } else if ( this.keepWarm && wasReady ) {
      log('LSP exited 5 times in 10 minutes; not restarting it until the next request');
    }
  }

  // Stream parser — LSP uses Content-Length framing.
  _onStdout(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while ( true ) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if ( headerEnd < 0 ) return;
      const header = this.buffer.slice(0, headerEnd).toString('utf8');
      const match  = header.match(/Content-Length:\s*(\d+)/i);
      if ( ! match ) {
        // Malformed header — skip past it.
        this.buffer = this.buffer.slice(headerEnd + 4);
        continue;
      }
      const len   = parseInt(match[1], 10);
      const total = headerEnd + 4 + len;
      if ( this.buffer.length < total ) return;
      const body  = this.buffer.slice(headerEnd + 4, total).toString('utf8');
      this.buffer = this.buffer.slice(total);
      let msg;
      try { msg = JSON.parse(body); }
      catch (e) { log('LSP body parse error:', e.message); continue; }
      this._onMessage(msg);
    }
  }

  _onMessage(msg) {
    if ( msg.id !== undefined && this.pending.has(msg.id) ) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if ( msg.error ) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else             p.resolve(msg.result);
      return;
    }
    if ( msg.method === 'textDocument/publishDiagnostics' ) {
      const params = msg.params || {};
      if ( params.uri ) this.pushedUris.add(params.uri);
      return;
    }
    // Ignore server-initiated window/* and other notifications.
  }

  _sendRaw(message) {
    if ( ! this.child ) throw new Error('LSP not running');
    const body   = JSON.stringify(message);
    const buf    = Buffer.from(body, 'utf8');
    const header = 'Content-Length: ' + buf.length + '\r\n\r\n';
    this.child.stdin.write(header);
    this.child.stdin.write(buf);
  }

  _rawRequest(method, params) {
    const id   = this.nextId++;
    const self = this;
    // Generous: the first references query on a cold large app takes over 30 s,
    // and a lint run longer. Past it the server is taken to be stuck.
    // A translation asks its model once per string and language, so a whole file
    // of them takes longer on a server that is not stuck.
    const ms = ( Number(process.env.FOAM_LSP_REQUEST_TIMEOUT_MS) || 5 * 60 * 1000 ) *
      ( method === 'foam/i18nTranslate' ? 12 : 1 );
    return new Promise(function(resolve, reject) {
      const timer = setTimeout(function() {
        self.pending.delete(id);
        reject(new Error('the FOAM LSP did not answer ' + method + ' within ' + Math.round(ms / 1000) +
          ' s; the connection is dropped and the next call starts over'));
        self._drop();
      }, ms);
      self.pending.set(id, {
        resolve: function(r) { clearTimeout(timer); resolve(r); },
        reject:  function(e) { clearTimeout(timer); reject(e); }
      });
      self._sendRaw({ jsonrpc: '2.0', id: id, method: method, params: params });
    });
  }

  // Gives up on a server that stopped answering. It may never emit 'exit' (a
  // stopped process), so the state is reset here.
  _drop() {
    const child = this.child;
    if ( ! child ) return;
    // A resident LSP is taken off its socket, or the next call reaches it again.
    if ( child.abandon ) child.abandon();
    else child.kill('SIGKILL');
    this._onExit(child, null, 'SIGKILL');
  }

  _notify(method, params) {
    this._sendRaw({ jsonrpc: '2.0', method: method, params: params });
  }

  async request(method, params) {
    await this.whenReady();
    return this._rawRequest(method, params);
  }

  async ensureOpen(uri) {
    await this.whenReady();
    const fsPath = uriToPath(uri);
    // File gone from disk (deleted, or branch switched away) or unreadable: close our
    // copy so the server drops its old text and a later recreate starts
    // from a clean didOpen.
    const gone = (e) => {
      if ( this.openedUris.has(uri) ) {
        this.openedUris.delete(uri);
        this.pushedUris.delete(uri);
        this._notify('textDocument/didClose', { textDocument: { uri: uri } });
      }
      return new Error(e.code === 'ENOENT' ? 'file not found: ' + fsPath : 'cannot read ' + fsPath + ': ' + e.message);
    };
    let st;
    try { st = fs.statSync(fsPath); }
    catch (e) { throw gone(e); }

    const entry = this.openedUris.get(uri);
    if ( entry && entry.mtimeMs === st.mtimeMs ) return;

    let text;
    try { text = fs.readFileSync(fsPath, 'utf8'); }
    catch (e) { throw gone(e); }

    if ( ! entry ) {
      this._notify('textDocument/didOpen', {
        textDocument: {
          uri:        uri,
          languageId: 'javascript',
          version:    1,
          text:       text
        }
      });
      this.openedUris.set(uri, { mtimeMs: st.mtimeMs, version: 1 });
      return;
    }

    // File changed on disk since we opened it (git checkout, pull, editor
    // save) — refresh the server's copy, then didSave so it re-registers the
    // file's classes in the live FOAM registry, not just the text cache.
    entry.version++;
    entry.mtimeMs = st.mtimeMs;
    this._notify('textDocument/didChange', {
      textDocument:   { uri: uri, version: entry.version },
      contentChanges: [{ text: text }]
    });
    this._notify('textDocument/didSave', { textDocument: { uri: uri } });
  }

  // Bring the server up to date with `uris` and every document already open.
  // ensureOpen alone is not enough for a file the server has never seen: a
  // first didOpen caches the text but registers no class, so a freshly
  // written MyAction.js stayed invisible to the registry and to the pom
  // index until a didSave. Send that didSave here for a file that was not
  // open before this call.
  async syncFiles(uris) {
    await this.whenReady();
    const all = new Set(this.openedUris.keys());
    for ( const uri of uris ) all.add(uri);
    for ( const uri of all ) {
      const wasOpen = this.openedUris.has(uri);
      try { await this.ensureOpen(uri); }
      catch (e) { continue; }   // deleted from disk: ensureOpen already closed it
      if ( ! wasOpen ) this._notify('textDocument/didSave', { textDocument: { uri: uri } });
    }
  }

  // Asked for, not read from publishDiagnostics: the reply comes only after the
  // check, and the first one of a session can take 20 s. An empty list not yet
  // published would read as a clean file.
  async getDiagnostics(uri) {
    await this.whenReady();
    const self = this;
    async function check(u) {
      const report = await self.request('textDocument/diagnostic', { textDocument: { uri: u } });
      return report.foamUnchecked ? null : report.items;
    }
    if ( uri ) {
      await this.ensureOpen(uri);
      return check(uri);
    }
    const out = {}, opened = Array.from(this.openedUris.keys());
    // Every edit is sent first: a check reads the classes of the other files.
    const known = this.pushedUris;   // a server that dies starts a new set
    for ( const u of opened ) await this.ensureOpen(u).catch(function() {});
    // A save also checks files that are not open, a while after it. A server that dies meanwhile
    // comes back for the checks below and no longer knows which those were.
    await this.request('foam/affectedChecked', {})
      .catch(function(e) { out['other files that the last edits reach'] = { failed: e.message }; });
    const pushed = new Set([ ...known, ...this.pushedUris ]);
    for ( const u of opened ) {
      try { await this.ensureOpen(u); }
      catch (e) {
        // Deleted from disk: ensureOpen already closed it. Any other failure is told.
        if ( fs.existsSync(uriToPath(u)) ) out[u] = { failed: e.message };
        continue;
      }
      try { out[u] = await check(u); }
      catch (e) { out[u] = { failed: e.message }; }   // the other files are still checked
    }
    // What was pushed may no longer be true, so only its file names are used.
    for ( const u of pushed ) {
      if ( u in out || ! fs.existsSync(uriToPath(u)) ) continue;
      // One that is clean stays forgotten until a save reaches it again.
      this.pushedUris.delete(u);
      try { out[u] = await check(u); }
      catch (e) { out[u] = { failed: e.message }; }
      if ( ! out[u] || out[u].failed || out[u].length ) this.pushedUris.add(u);
    }
    return out;
  }
}

// foam/byName op 'permissions' -> one line per permission check. Each row
// names the property, section or action, what it gates, and the permission
// names any one of which grants it.
function shapePermissions(r) {
  if ( ! r ) return 'No permission data.';
  const lines = [];
  ( r.properties || [] ).forEach(function(p) {
    p.access.forEach(function(a) {
      lines.push('property ' + p.name + ' ' + a.access + ': ' + a.permissions.join(' | ') +
        ( a.from ? '  (' + a.flag + ' on ' + a.from + ')' : '' ));
    });
  });
  ( r.sections || [] ).forEach(function(s) {
    lines.push('section ' + s.name + ' shown: ' + s.permission);
  });
  ( r.actions || [] ).forEach(function(a) {
    [ [ 'availablePermissions', 'available' ], [ 'enabledPermissions', 'enabled' ],
      [ 'confirmationRequiredPermissions', 'confirmation required' ] ].forEach(function(k) {
      if ( a[k[0]] ) lines.push('action ' + a.name + ' ' + k[1] + ': ' + a[k[0]].join(' | '));
    });
  });
  const who = r.member ? r.classId + '.' + r.member : r.classId;
  return lines.length ? who + '\n' + lines.join('\n') : who + ': no permission checks.';
}

// --- Position resolution --------------------------------------------------

// Returns { uri, line, character } for cursor-position addressing. Name
// addressing is handled server-side by foam/byName (see navRaw/hierarchyRaw),
// so this only ever sees an explicit uri + line + character.
function resolvePos(projectRoot, args) {
  if ( ! args.uri ) throw new Error('provide either "symbol" or "uri"+"line"+"character"');
  // line/character default to 0 when omitted with a uri (start of file).
  return {
    uri:       normalizeUri(args.uri, projectRoot),
    line:      args.line | 0,
    character: args.character | 0
  };
}

// Raw result for a single-request nav op: foam/byName (by class id) when
// addressed by `symbol`, else the cursor-position LSP request. `extraParams`
// merges into the position request (e.g. references' includeDeclaration).
// Symbol mode and position mode return the same LSP shape, so callers run one
// shaper over either.
// foam/byName, throwing what the caller is told when the name has no answer.
async function byName(lsp, symbol, op) {
  const r = await lsp.request('foam/byName', { name: symbol, op: op });
  if ( r === null ) throw new Error('could not resolve symbol: ' + symbol);
  if ( r.unresolved ) throw new Error(r.unresolved);
  return r;
}

async function navRaw(lsp, projectRoot, args, op, lspMethod, extraParams) {
  if ( args.symbol ) {
    return byName(lsp, args.symbol, op);
  }
  const t = resolvePos(projectRoot, args);
  await lsp.ensureOpen(t.uri);
  const params = Object.assign({
    textDocument: { uri: t.uri },
    position:     { line: t.line, character: t.character }
  }, extraParams || {});
  return lsp.request(lspMethod, params);
}

// Two-list hierarchy result. kind 'type' → { a: supertypes, b: subtypes };
// kind 'call' → { a: incoming-callers, b: outgoing-callees }. Symbol mode goes
// through foam/byName (by class id); position mode does the LSP prepare +
// sub-calls. Returns null when the position can't be prepared.
async function hierarchyRaw(lsp, projectRoot, args, kind) {
  if ( args.symbol ) {
    const r = await byName(lsp, args.symbol, kind === 'type' ? 'typeHierarchy' : 'callHierarchy');
    if ( kind === 'type' ) return { a: r.supertypes || [], b: r.subtypes || [] };
    return { a: ( r.incoming || [] ).map(function(c) { return c.from; }),
             b: ( r.outgoing || [] ).map(function(c) { return c.to; }) };
  }
  const t = resolvePos(projectRoot, args);
  await lsp.ensureOpen(t.uri);
  const prepMethod = kind === 'type' ? 'textDocument/prepareTypeHierarchy' : 'textDocument/prepareCallHierarchy';
  const prep = await lsp.request(prepMethod, {
    textDocument: { uri: t.uri }, position: { line: t.line, character: t.character }
  });
  const item = Array.isArray(prep) ? prep[0] : prep;
  if ( ! item ) return null;
  if ( kind === 'type' ) {
    return {
      a: await lsp.request('typeHierarchy/supertypes', { item: item }),
      b: await lsp.request('typeHierarchy/subtypes', { item: item })
    };
  }
  const inc = await lsp.request('callHierarchy/incomingCalls', { item: item });
  const og  = await lsp.request('callHierarchy/outgoingCalls', { item: item });
  return { a: ( inc || [] ).map(function(c) { return c.from; }),
           b: ( og || [] ).map(function(c) { return c.to; }) };
}

// Files foam/lint can be wrong about because the server booted before they
// were written: the ones named in `paths`, else every modified or untracked
// .js / .jrl file git reports under the project root. A project that is not
// a git checkout syncs only the already-open documents.
function lintSyncUris(projectRoot, args) {
  let files;
  if ( args.scope === 'paths' && Array.isArray(args.paths) ) {
    files = args.paths.map(function(p) { return path.resolve(projectRoot, uriToPath(p)); });
  } else {
    try {
      // -m modified, -o untracked; paths are relative to the cwd. A deleted
      // file is listed too and skipped later, when ensureOpen cannot stat it.
      files = execFileSync('git', [ 'ls-files', '-m', '-o', '--exclude-standard', '-z' ],
        { cwd: projectRoot, encoding: 'utf8', stdio: [ 'ignore', 'pipe', 'ignore' ] })
        .split('\0')
        .filter(Boolean)
        .map(function(f) { return path.resolve(projectRoot, f); });
    } catch (e) { files = []; }
  }
  return files
    .filter(function(f) { return /\.(js|jrl)$/.test(f); })
    .map(function(f) { return normalizeUri(f, projectRoot); });
}

// foam/journalValues → one line per row, then a count line. Rows whose class
// lacks the property are listed after, so a typo in the property name shows,
// and entries that did not evaluate last, so a partial answer says so.
function shapeJournalValues(r) {
  const unreadable = ( r && r.unreadable ) || [];
  const tail = unreadable.length ? '\n' + unreadable.length + ' unreadable entr' + ( unreadable.length > 1 ? 'ies' : 'y' ) + ': ' +
    unreadable.map(function(u) { return u.file + ':' + u.line; }).join(', ') : '';
  if ( ! r || ! r.rows || ! r.rows.length ) return 'No rows' + ( r && r.files === 0 ? ' (no journal matched the path).' : '.' ) + tail;
  const fmt = function(row) {
    return row.file + ':' + row.line + '  ' + ( row.id || '(no id)' ) + '  ' + ( row.class || '(no class)' );
  };
  const where = function(row) {
    return ( row.alsoAt ? '  (also at line ' + row.alsoAt.join(', ') + ')' : '' ) +
           ( row.alsoIn ? '  (also in ' + row.alsoIn.join(', ') + ')' : '' );
  };
  // A triple-quoted script is many lines: one line per row shows its start,
  // its size and a hash, so rows holding the same text still read as equal.
  const show = function(v) {
    if ( typeof v === 'object' && v !== null ) return JSON.stringify(v);
    if ( typeof v !== 'string' ) return String(v);
    if ( v.length <= 80 ) return v.indexOf('\n') === -1 ? v : JSON.stringify(v);
    const hash = require('crypto').createHash('sha1').update(v).digest('hex').slice(0, 8);
    return JSON.stringify(v.slice(0, 50)).slice(0, -1) + '..." (' + v.length + ' chars, #' + hash + ')';
  };
  const shown   = r.rows.filter(function(x) { return ! x.skipped; });
  const skipped = r.rows.filter(function(x) { return x.skipped; });
  const lines = shown.map(function(x) {
    let v = show(x.value);
    if ( x.ordinal !== undefined && x.ordinal !== null ) v += ' (ordinal ' + x.ordinal + ')';
    return fmt(x) + '  =  ' + v + '  ' + x.source + ( x.note ? ' (' + x.note + ')' : '' ) + where(x);
  });
  // Counted by the printed value: a cut long string carries its hash, so equal labels mean equal values.
  const counts = {};
  shown.forEach(function(x) { const k = x.source + ' ' + show(x.value); counts[k] = ( counts[k] || 0 ) + 1; });
  lines.push('');
  lines.push(shown.length + ' rows in ' + r.files + ' journal(s): ' +
    Object.keys(counts).sort().map(function(k) { return k + ' x' + counts[k]; }).join(', '));
  if ( skipped.length ) {
    lines.push(skipped.length + ' skipped:');
    skipped.forEach(function(x) { lines.push('  ' + fmt(x) + '  ' + x.skipped + where(x)); });
  }
  return lines.join('\n') + tail;
}

// --- Tool dispatch --------------------------------------------------------

// Returns a compact text string for the MCP text content block.
async function callTool(lsp, projectRoot, name, args) {
  args = args || {};
  switch ( name ) {
    case 'foam_hover':
      return shapeHover(await navRaw(lsp, projectRoot, args, 'hover', 'textDocument/hover'));
    case 'foam_definition':
      return shapeLocations(await navRaw(lsp, projectRoot, args, 'definition', 'textDocument/definition'), projectRoot);
    case 'foam_references':
      // References read the open documents: bring them up to date with the disk.
      await lsp.syncFiles([]);
      return shapeLocations(await navRaw(lsp, projectRoot, args, 'references', 'textDocument/references',
        { context: { includeDeclaration: false, unsure: true } }), projectRoot);
    case 'foam_implementation':
      return shapeLocations(await navRaw(lsp, projectRoot, args, 'implementation', 'textDocument/implementation'), projectRoot);
    case 'foam_type_definition':
      // Symbol mode resolves the symbol's PROPERTY TYPE (op: 'typeDefinition'
      // routes foam/byName to the same class-jump Case B does below); position
      // mode jumps to the property type at the cursor via the LSP method.
      return shapeLocations(await navRaw(lsp, projectRoot, args, 'typeDefinition', 'textDocument/typeDefinition'), projectRoot);
    case 'foam_permissions': {
      if ( ! args.symbol ) throw new Error('provide "symbol": a class id or Class.member');
      return shapePermissions(await byName(lsp, args.symbol, 'permissions'));
    }
    case 'foam_type_hierarchy': {
      const hr = await hierarchyRaw(lsp, projectRoot, args, 'type');
      if ( ! hr ) return 'No type hierarchy at this target.';
      const dir = args.direction || 'both';
      const out = [];
      if ( dir === 'supertypes' || dir === 'both' ) {
        const lines = shapeItems(hr.a, projectRoot);
        out.push('Supertypes:\n' + ( lines ? lines.join('\n') : '  (none)' ));
      }
      if ( dir === 'subtypes' || dir === 'both' ) {
        const lines = shapeItems(hr.b, projectRoot);
        out.push('Subtypes' + ( lines ? ' (' + lines.length + ' direct):\n' + lines.join('\n') : ':\n  (none)' ));
      }
      return out.join('\n\n');
    }
    case 'foam_call_hierarchy': {
      await lsp.syncFiles([]);
      const hr = await hierarchyRaw(lsp, projectRoot, args, 'call');
      if ( ! hr ) return 'No call hierarchy at this target (point at a method).';
      const dir = args.direction || 'both';
      const out = [];
      if ( dir === 'incoming' || dir === 'both' ) {
        const lines = shapeItems(hr.a, projectRoot);
        out.push('Incoming (callers):\n' + ( lines ? lines.join('\n') : '  (none)' ));
      }
      if ( dir === 'outgoing' || dir === 'both' ) {
        const lines = shapeItems(hr.b, projectRoot);
        out.push('Outgoing (callees):\n' + ( lines ? lines.join('\n') : '  (none)' ));
      }
      return out.join('\n\n');
    }
    case 'foam_journal_values': {
      let r;
      try {
        r = await lsp.request('foam/journalValues', { path: args.path, property: args.property, class: args.class });
      } catch (e) { throw new Error(( e && e.message ) || String(e)); }
      return shapeJournalValues(r);
    }
    case 'foam_document_symbols': {
      const uri = normalizeUri(args.uri, projectRoot);
      await lsp.ensureOpen(uri);
      const res = await lsp.request('textDocument/documentSymbol', {
        textDocument: { uri: uri }
      });
      return shapeDocumentSymbols(res, projectRoot);
    }
    case 'foam_workspace_symbols': {
      const res = await lsp.request('workspace/symbol', { query: String(args.query || '') });
      return shapeWorkspaceSymbols(res, projectRoot, 60);
    }
    case 'foam_diagnostics': {
      const uri = args.uri ? normalizeUri(args.uri, projectRoot) : null;
      const res = await lsp.getDiagnostics(uri);
      return shapeDiagnostics(res, projectRoot, uri);
    }
    case 'foam_code_actions': {
      const uri   = normalizeUri(args.uri, projectRoot);
      const diags = await lsp.getDiagnostics(uri);
      const list  = Array.isArray(diags) ? diags : [];
      const scoped = ( args.line === undefined || args.line === null ) ? list :
        list.filter(function(d) {
          return d.range &&
            d.range.start.line <= (args.line | 0) &&
            (args.line | 0) <= d.range.end.line;
        });
      if ( scoped.length === 0 ) return 'No code actions.';
      const res = await lsp.request('textDocument/codeAction', {
        textDocument: { uri: uri },
        range:        scoped[0].range,
        context:      { diagnostics: scoped }
      });
      return shapeCodeActions(res);
    }
    case 'foam_i18n_translate': {
      const uri = normalizeUri(args.file, projectRoot);
      await lsp.ensureOpen(uri);
      const status = await lsp.request('foam/i18nStatus', {});
      const given  = [].concat(args.languages || []).filter(Boolean);
      const asked  = given.length ? given : ( status && status.targetLanguages ) || [];
      if ( ! asked.length ) return 'Nothing was checked: the project configures no languages. Pass languages, e.g. ["fr"].';
      if ( ! status || ! status.available ) {
        // No local model reachable — hand the agent the source strings and
        // let IT translate (any coding agent already speaks translation),
        // then come back through foam_i18n_apply. dryRun:true skips the
        // provider round trip entirely on the LSP side.
        const dry = await lsp.request('foam/i18nTranslate', {
          uri: uri, messageName: args.messageName, languages: asked, dryRun: true
        });
        const strings = ( dry && dry.strings ) || {};
        // Nothing needs translating (every target language is already
        // present — messageName pinned to an already-complete entry, or a
        // scan that found nothing missing): an empty needs-translations
        // payload with the full instructions text reads as "go translate
        // nothing", which is not actionable. Say so plainly instead.
        // What the answer does not cover: entries no edit can write, and a file read in part.
        const left = {};
        if ( dry && dry.skipped && dry.skipped.length ) {
          left.skipped = dry.skipped;
          left.skippedBecause = 'They lack a language, or may: their text is no plain string, their messageMap is not written out (such as a constant or a spread), or two entries of the file have the name. Look at them, and write what is missing by hand.';
        }
        if ( dry && dry.broken ) left.syntaxError = 'The file has a syntax error, so part of it may not have been read.';
        if ( Object.keys(strings).length === 0 ) {
          return JSON.stringify(Object.assign({ status: left.syntaxError ? 'not-checked' : left.skipped ? 'cannot-translate' : 'nothing-to-translate' }, left));
        }
        return JSON.stringify({
          ...left,
          status:          'needs-translations',
          strings:         strings,
          targetLanguages: ( dry && dry.targetLanguages ) ||
            ( status && status.targetLanguages ) || [],
          instructions: 'Translate each string into each target language, preserving ${...} ' +
            'placeholders, {0} tokens, and HTML tags EXACTLY. Then call foam_i18n_apply with ' +
            '{ file, translations: { NAME: { fr: "..." } } }.'
        });
      }
      const res = await lsp.request('foam/i18nTranslate', {
        uri: uri, messageName: args.messageName, languages: asked
      });
      // Count EDITS actually produced, not Object.keys(res.translated) — a
      // message whose requested languages were all already present gets no
      // edit (buildMessageMapEdit returns null for it), and "N messages
      // translated" should mean N messages whose file content changed.
      // Zero edits also skips the disk write entirely — same contract as
      // foam_i18n_apply below — instead of rewriting identical bytes and
      // bumping the file's mtime.
      const edits = ( res && res.edit && res.edit.changes && res.edit.changes[uri] ) || [];
      const warn  = ( res.warnings && res.warnings.length ) ? res.warnings.join('; ') : 'none';
      if ( edits.length === 0 ) {
        return relPath(uri, projectRoot) + ': nothing to write — requested languages already ' +
          'present or dropped by validation. Warnings: ' + warn;
      }
      applyWorkspaceEdit(res.edit);
      return relPath(uri, projectRoot) + ': ' + edits.length + ' messages translated to ' +
        asked.join(', ') + ' via ' + status.model + '. Warnings: ' + warn;
    }
    case 'foam_i18n_apply': {
      const uri = normalizeUri(args.file, projectRoot);
      await lsp.ensureOpen(uri);
      const res = await lsp.request('foam/i18nApply', { uri: uri, translations: args.translations || {} });
      // applyTranslations legally produces zero edits — every requested
      // language was already present for every message name in the payload
      // (buildMessageMapEdit's no-op contract). Reporting "applied" then
      // would be a false success claim (and there is nothing to write to
      // disk, so skip applyWorkspaceEdit entirely rather than write nothing
      // and call it done).
      const edits = ( res && res.edit && res.edit.changes && res.edit.changes[uri] ) || [];
      if ( edits.length === 0 ) {
        return relPath(uri, projectRoot) + ': nothing to apply — all languages already present.';
      }
      applyWorkspaceEdit(res.edit);
      const warn = ( res.warnings && res.warnings.length ) ? res.warnings.join('; ') : 'none';
      return relPath(uri, projectRoot) + ': ' + edits.length + ' entries updated. Warnings: ' + warn;
    }
    case 'foam_lint': {
      // The lint reads the class registry and file index built at boot, so
      // bring both up to date with what the agent just wrote first.
      await lsp.syncFiles(lintSyncUris(projectRoot, args));
      const r = await lsp.request('foam/lint', {
        scope:           args.scope,
        paths:           args.paths,
        checks:          args.checks,
        strategyTargets: args.strategyTargets
      });
      return shapeLintFindings(r, projectRoot);
    }
    default:
      throw new Error('Unknown tool: ' + name);
  }
}

// --- MCP server over stdio (NDJSON) --------------------------------------

function sendMCP(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function mcpResult(id, result) { sendMCP({ jsonrpc: '2.0', id: id, result: result }); }
function mcpError(id, code, message) {
  sendMCP({ jsonrpc: '2.0', id: id, error: { code: code, message: message } });
}
function toolContent(text) {
  return { content: [{ type: 'text', text: typeof text === 'string' ? text : JSON.stringify(text, null, 2) }] };
}

function main() {
  // The working directory, as before, when it is a FOAM app (it has a pom.js). Else
  // CLAUDE_PROJECT_DIR, which Claude Code sets in every MCP server it starts: the
  // session's project root (a worktree's own root in a worktree).
  const cwdIsApp = fs.existsSync(path.join(process.cwd(), 'pom.js'));
  const projectRoot = process.env.FOAM_PROJECT_ROOT ||
    ( cwdIsApp ? process.cwd() : process.env.CLAUDE_PROJECT_DIR ) || process.cwd();
  log('project root:', projectRoot);

  // No eager boot — whenReady() spawns the LSP on the first foam tool call.
  const lsp = new FoamLSPClient(projectRoot);
  // EXPERIMENT (FTypechecks): a project with foam-check.config.json wants the types
  // file written after every edit, so the LSP starts now and stays running.
  if ( process.env.FTYPECHECKS_CONFIG || fs.existsSync(path.join(projectRoot, 'foam-check.config.json')) ) {
    lsp.keepWarm = true;
    log('foam-check.config.json found: starting the LSP now and keeping it running (FTypechecks)');
    lsp.start();
  }

  // The first foam tool call otherwise waits for the registry boot (~4 s warm, ~10 s
  // cold); started here, the resident LSP is usually up by then. Only for the main
  // checkout: a session in each of dozens of worktrees would hold a ~700 MB LSP it may
  // never ask (bin/foam-lsp-cli.js answers the common questions without one).
  if ( ! process.env.FOAM_LSP_NO_DAEMON && ! process.env.FOAM_LSP_NO_EARLY_START && fs.existsSync(path.join(projectRoot, 'pom.js')) && isMainCheckout(projectRoot) ) {
    ensureDaemon(projectRoot, LSP_ENTRY);
  }

  const tools = toolSchemas();

  const rl = readline.createInterface({ input: process.stdin, terminal: false });

  rl.on('line', async function(line) {
    if ( ! line.trim() ) return;
    let msg;
    try { msg = JSON.parse(line); }
    catch (e) { log('MCP parse error:', e.message); return; }

    const id     = msg.id;
    const method = msg.method;

    if ( id === undefined ) {
      // MCP notification (e.g. notifications/initialized) — no response.
      return;
    }

    try {
      if ( method === 'initialize' ) {
        mcpResult(id, {
          protocolVersion: '2024-11-05',
          capabilities:    { tools: {} },
          serverInfo:      { name: 'foam-lsp', version: '0.2.0' },
          instructions: instructions()
        });
        return;
      }
      if ( method === 'tools/list' ) {
        mcpResult(id, { tools: tools });
        return;
      }
      if ( method === 'tools/call' ) {
        const name = msg.params && msg.params.name;
        const args = msg.params && msg.params.arguments;
        try {
          const out = await callTool(lsp, projectRoot, name, args);
          mcpResult(id, toolContent(out));
        } catch (e) {
          log('tool error (' + name + '):', e.message);
          mcpResult(id, {
            content: [{ type: 'text', text: 'Error: ' + e.message }],
            isError: true
          });
        }
        return;
      }
      mcpError(id, -32601, 'Method not found: ' + method);
    } catch (e) {
      mcpError(id, -32603, 'Internal error: ' + e.message);
    }
  });

  rl.on('close', function() {
    log('stdin closed, shutting down');
    shutdown();
  });

  // stdin 'close' only covers a graceful client exit. When the MCP host
  // terminates us with a signal, reap the LSP child too — otherwise it's
  // orphaned and lives forever.
  function shutdown() {
    if ( lsp.child && ! lsp.child.killed ) lsp.child.kill();
    process.exit(0);
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT',  shutdown);
  process.on('SIGHUP',  shutdown);
}

// --- resident daemon -----------------------------------------------------

// A child-like object (stdin, stdout, stderr, kill, 'exit') over a socket to
// the project's resident LSP, which is spawned detached when none listens.
// What the client writes is kept until the daemon first answers: a daemon that
// closes before then (it found the project changed under it) gets nothing lost,
// the next one receives the same requests.
function connectDaemon(projectRoot, entry) {
  const net = require('net');
  const { EventEmitter } = require('events');
  const { PassThrough } = require('stream');
  const daemon = require('../../src/daemon');
  const sockPath = daemon.socketPath(projectRoot);
  const child = new EventEmitter();
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.killed = false;
  let sock = null, exited = false, answered = false, sent = [], resends = 0;
  const done = function(code, why) {
    if ( exited ) return;
    exited = true; child.killed = true;
    if ( sock ) sock.destroy();
    if ( why ) { child.exitReason = why; child.stderr.write(why + '\n'); }
    // Next tick: the caller attaches its listeners after connectDaemon returns.
    process.nextTick(function() { child.emit('exit', code, null); });
  };
  child.kill = function() { child.killed = true; if ( sock ) sock.destroy(); else done(null); };
  let boundIno = null;   // the socket file of the daemon this one reached
  child.abandon = function() {
    try { if ( boundIno !== null && fs.lstatSync(sockPath).ino === boundIno ) fs.unlinkSync(sockPath); }
    catch ( e ) { if ( e.code !== 'ENOENT' ) log('socket removal: ' + e.message); }
    child.kill();
  };
  child.stdin.on('data', function(c) { if ( ! answered ) sent.push(c); if ( sock ) sock.write(c); });
  child.stdin.on('end', function() { if ( sock ) sock.end(); });

  let spawned = null;
  const startedAt = Date.now();
  const retry = function() {
    if ( Date.now() - startedAt > 180000 ) return done(1, 'no resident LSP answered on ' + sockPath + ' within 180 s');
    setTimeout(attempt, 100);
  };
  const attempt = function() {
    if ( child.killed ) return;
    // Another user's socket at this path would be trusted with every request.
    try { daemon.privateDir(sockPath); } catch ( e ) { return done(1, e.message); }
    const s = net.connect(sockPath);
    s.once('connect', function() {
      if ( exited ) return s.destroy();   // the connect ended while this attempt was in flight
      s.removeListener('error', onConnectError);
      sock = s;
      try { boundIno = fs.lstatSync(sockPath).ino; } catch ( e ) { log('socket stat: ' + e.message); }
      sent.forEach(function(c) { s.write(c); });
      s.on('data', function(c) {
        if ( ! answered ) { answered = true; sent = null; }
        child.stdout.write(c);
      });
      s.on('error', function() { s.destroy(); });
      s.on('close', function() {
        sock = null;
        if ( answered || child.killed ) return done(0);
        // A daemon that exits when it finds the project changed is followed by a
        // fresh one; after two such resends (a crash on initialize) this ends with its log.
        if ( ++resends > 2 ) return done(1, 'the resident LSP closed ' + resends + ' times before answering:\n' + logTail(sockPath));
        retry();
      });
    });
    const onConnectError = function() {
      if ( exited ) return;
      if ( ! spawned ) {
        try { spawned = spawnDaemon(projectRoot, entry, sockPath) || booting(earlyDaemon); }
        catch ( e ) { return done(1, e.message); }
        // A boot that fails ends this connect at once, with what the daemon logged.
        const d = spawned;
        if ( d ) d.on('close', function(code) {
          spawned = null;
          if ( d.spawnError && ! answered ) return done(1, 'the resident LSP could not start: ' + d.spawnError);
          if ( d.diedInBoot && ! answered ) done(code || 1, 'the resident LSP exited during boot (code=' + code + '):\n' + logTail(sockPath));
        });
      }
      retry();
    };
    s.once('error', onConnectError);
  };
  attempt();
  return child;
}

// The daemon main() started early, while it may still be booting: its death fails
// the first tool call at once too.
let earlyDaemon = null;
function booting(d) { return d && d.exitCode === null && d.signalCode === null ? d : null; }

function logTail(sockPath) {
  try {
    const lines = fs.readFileSync(sockPath.replace(/\.sock$/, '.log'), 'utf8').trimEnd().split('\n');
    return lines.slice(-15).join('\n');
  } catch ( e ) { return '(no log: ' + e.message + ')'; }
}

// One session wins the lock and spawns the daemon; the others wait for the socket.
// Returns the daemon's process, or null when another session holds the lock.
function spawnDaemon(projectRoot, entry, sockPath) {
  const lock = sockPath + '.lock';
  require('../../src/daemon').privateDir(sockPath);
  try {
    if ( fs.existsSync(lock) && Date.now() - fs.statSync(lock).mtimeMs > 120000 ) fs.rmdirSync(lock);
    fs.mkdirSync(lock);
  } catch ( e ) { return null; }
  const lockIno = fs.statSync(lock).ino;
  log('starting the resident LSP: ' + sockPath);
  const c = fs.constants;
  let d, logFd = null;
  try {
    logFd = fs.openSync(sockPath.replace(/\.sock$/, '.log'), c.O_WRONLY | c.O_CREAT | c.O_APPEND | ( c.O_NOFOLLOW || 0 ), 0o600);
    d = spawn('node', [entry], {
      cwd: projectRoot, detached: true, stdio: ['ignore', 'ignore', logFd],
      env: Object.assign({}, process.env, { FOAM_LSP_EXIT_ON_HEAD_CHANGE: '1', FOAM_LSP_DAEMON: sockPath })
    });
  } catch ( e ) {
    fs.rmdirSync(lock);
    throw e;
  } finally {
    if ( logFd !== null ) fs.closeSync(logFd);
  }
  // A spawn that fails (no node on PATH, a missing cwd) emits 'error' and 'close', not 'exit'.
  d.on('error', function(e) { d.spawnError = e.message; log('resident LSP could not start: ' + e.message); });
  // The daemon removes the lock when it listens, or when it finds another one
  // listening. Still there at its exit (the same folder, not another session's),
  // it died in boot, whatever its exit code: a boot with no pom.js exits 0.
  d.on('close', function() {
    try {
      if ( fs.statSync(lock).ino !== lockIno ) return;
      fs.rmdirSync(lock);
      d.diedInBoot = true;
    } catch ( e ) { if ( e.code !== 'ENOENT' ) log('lock removal: ' + e.message); }
  });
  d.unref();
  return d;
}

// Starts the project's resident LSP if none listens, without connecting to it, so
// its boot runs while the session starts instead of on the first foam tool call.
function ensureDaemon(projectRoot, entry) {
  const daemon = require('../../src/daemon');
  const sockPath = daemon.socketPath(projectRoot);
  try { daemon.privateDir(sockPath); } catch ( e ) { return log('resident LSP not started: ' + e.message); }
  const s = require('net').connect(sockPath);
  s.once('connect', function() { s.destroy(); });
  s.once('error', function() {
    try { earlyDaemon = spawnDaemon(projectRoot, entry, sockPath); }
    catch ( e ) { log('resident LSP not started: ' + e.message); }
  });
}

// A linked worktree's git dir is not the repository's common dir; the main checkout's
// is. Asking git answers for a project at any depth in its repository.
function isMainCheckout(root) {
  try {
    const dirs = execFileSync('git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split('\n');
    return dirs.length === 2 && dirs[0] === dirs[1];
  } catch (e) { return false; }
}

// --- exports (for tests) + entrypoint guard ------------------------------

module.exports = {
  normalizeUri, uriToPath, relPath, kindName, severityName,
  shapeLocations, shapeHover, shapeDocumentSymbols, shapeWorkspaceSymbols,
  shapeDiagnostics, shapeItems, shapeCodeActions, shapeLintFindings, shapePermissions,
  toolSchemas, instructions, resolvePos, callTool, FoamLSPClient,
  applyWorkspaceEdit, posToOffset, lintSyncUris, shapeJournalValues, LSP_ENTRY, isMainCheckout, connectDaemon
};

if ( require.main === module ) main();
