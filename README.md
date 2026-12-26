# FOAM LSP — Language Server Protocol for FOAM3

A runtime-aware Language Server for FOAM3 that provides autocomplete, hover, go-to-definition, diagnostics, workspace analysis, and Java code validation for `foam.CLASS`, `foam.ENUM`, and `foam.INTERFACE` definitions.

## Install

From any FOAM project (foam3 itself or an app that carries foam3):

    ./build.sh lsp-install            # pick editors interactively
    ./build.sh lsp-install:vscode     # or one editor / MCP agent

This clones FOAM-LSP into `~/.foam/lsp` (set `FOAM_LSP_HOME` to change it) and
registers it. Every build fast-forwards the clone at most once a day:

    ./build.sh lsp-auto-update:false     # off from now on (saved in the clone)
    ./build.sh lsp-auto-update:true      # back on
    ./build.sh lsp-update                # update by hand any time

An editor set up while the LSP lived in foam3 still points at
`foam3/tools/lsp-start.js`; run `./build.sh lsp-install:<editor>` again to
repoint it.

The LSP loads the project's own foam3 (`<project>/foam3`, or the project when it
is foam3). Set `FOAM3_ROOT` to point it elsewhere.

## Develop

    git clone git@github.com:foam-foundation/FOAM-LSP.git
    cd <foam3 checkout> && node <FOAM-LSP>/test/run.js

Point an editor at a development checkout with VS Code `foam.lspPath`, Zed
`lsp.foam3-lsp.binary.arguments`, or Emacs `lsp-foam-server-command`. A clone on
a branch other than main, or with local changes, is never auto-updated.

## Quick Start

```bash
# Run from your FOAM project root (the dir holding pom.js):
node ~/.foam/lsp/bin/lsp-start.js

# Run tests:
cd <foam3 or app root> && node <FOAM-LSP>/test/run.js

# VS Code debug mode:
cd <FOAM-LSP>/editors/vscode && npm install && npx tsc -p ./
# Open editors/vscode/ in VS Code, press F5
```

## Architecture

```
VS Code Extension (TypeScript)              FOAM LSP Server (Node.js)
editors/vscode/                    src/

  extension.ts ──stdio──►  server.js (JSON-RPC main loop)
  FoamTreeProvider.ts                │
  FoamAnalysisRunner.ts              ├── FileModelCache.js (eval-intercept model extraction)
                                     ├── FoamIndex.js (class registry queries)
                                     ├── FoamClassGrammar.js (FOAM grammar parser)
                                     ├── CursorAnalyzer.js (shared text utilities)
                                     └── handlers/
                                         ├── CompletionHandler.js
                                         ├── HoverHandler.js
                                         ├── DefinitionHandler.js
                                         ├── DiagnosticsHandler.js
                                         ├── MemberCompletionHandler.js
                                         ├── SymbolHandler.js
                                         ├── JavaBlockValidator.js
                                         ├── WorkspaceAnalyzer.js
                                         └── SemanticTokenHandler.js
```

### Boot Sequence

1. `lsp-start.js` redirects console.log to stderr, sets buildlib globals
2. `pmake` loads FOAM runtime via `foam_node.js`, walks all POMs, loads all models
3. `LSPMaker.js` runs after POM traversal — builds file index, starts server
4. `server.js` creates FoamIndex, FileModelCache, grammar, handlers — listens on stdio for JSON-RPC

### Key Components

#### FileModelCache (`src/FileModelCache.js`)
Eval-intercept cache that captures FOAM model objects directly. Same pattern as `ModelFileDAO.js` — executes file text with overridden `foam.CLASS/ENUM/INTERFACE` to capture the raw JS objects passed to each call. This gives handlers direct access to all model fields (`extends`, `requires`, `properties`, `javaImports`, etc.) without any regex parsing.

- **`getModels(uri, text)`**: returns cached array of model objects, or parses fresh
- **`getModelAt(uri, text, line)`**: returns the model at a given line number
- **`parseFileModels(text)`**: eval-intercept extraction, with bracket-matching fallback for SyntaxError
- **Caching**: per-URI, invalidated on file change

#### FoamIndex (`src/FoamIndex.js`)
The query layer over the FOAM runtime. All handlers go through FoamIndex, never touch `foam.*` directly.

- **Class discovery**: `getAllClassIds()` uses `foam.__context__.__cache__` (includes bootstrap classes)
- **File index**: `buildFileIndex()` walks ALL POMs recursively (including test/swift/node projects), stores `{ path, flags }` per class
- **Properties**: `getProperties()`, `getOwnProperties()`, `getInheritedProperties()`
- **Java mappings**: `getJavaImportMappings()`, `getPropertyJavaType()`
- **Documentation**: `getClassDoc()`, `getPropertyDoc()`

#### FoamClassGrammar (`src/FoamClassGrammar.js`)
FOAM grammar that parses entire `.js` files using a skip-and-match pattern, for the positions of names, values and spans. Its `sug()` suggestions are for `pom.js` only.

```
START = repeat(alt(foamCall, ignoredContent))
foamCall = foam.CLASS/ENUM/INTERFACE + classBody
ignoredContent = anyChar()  // skip one character, try again
```

Dynamic parsers built from FOAM registry: property type names (subclasses of `foam.lang.Property`) and class ids.

#### CursorAnalyzer (`src/CursorAnalyzer.js`)
Shared text/position utilities used by handlers. Provides fallback regex parsing for incomplete files where eval fails.

9 methods: `offsetToPosition`, `positionToOffset`, `getDottedWordAtPosition`, `getSegmentAtPosition`, `resolveClassId`, `parseRequires`, `parseImports`, `resolveShortName`, `getMethodSignature`

## Data Flow

```
File text ──► FileModelCache.parseFileModels()
                  │
                  ├── eval with overridden foam.CLASS ──► model objects
                  │     (captures: package, name, extends, requires,
                  │      implements, properties, methods, javaImports, ...)
                  │
                  └── SyntaxError fallback ──► bracket-matching + individual eval
                  │
                  ▼
              model objects ──► handlers read fields directly
                  │
                  ├── DiagnosticsHandler: model.extends, model.requires, model.properties[].class
                  ├── JavaBlockValidator: model.javaImports, model.javaCode, model.properties[].javaPostSet
                  ├── HoverHandler: model.package + model.name → classId → FoamIndex
                  ├── MemberCompletionHandler: model.requires, model.imports
                  ├── SymbolHandler: model.properties, model.methods → document outline
                  └── InlayHintHandler: model.properties, model.extends → inline notes
```

## Features

### Completion
| Context | What it suggests |
|---|---|
| `class: '▊'` | Property types (76 types from registry) |
| `extends: '▊'` | All class IDs (4000+) |
| `extends: 'foam.▊'` | Filtered class IDs |
| `of: '▊'` | Class IDs |
| `requires: ['▊']` | Class IDs |
| `javaImports: ['▊']` | Java package names |
| `view: { class: 'foam.u2.tag.Select', ▊ }` | That class's properties |
| `value:` of an enum or boolean, a boolean key | The enum's values, `true`/`false` |
| `tableColumns:`, `searchColumns:`, `ids:`, `exports:`, `imports: ['▊']` | Property (and action) names, the model's names, names the loaded classes export |
| `this.▊` | Properties + methods + constants + messages + requires + imports |
| `x.▊`, a variable or parameter of a written class | That class's members |
| `this.X.create({▊})` | Target class properties |
| Top-level key position | package, name, extends, properties, etc. |
| Property key position | class, name, of, value, factory, etc. |
| Java block: `get▊` / `set▊` | Getters/setters with Java types |
| Java block: `receiver.▊` | Getters, setters, methods and constants of the receiver's class |
| Java block: empty line | All getters and setters for current model |

### Hover
- **Class names**: own vs inherited properties, documentation, methods
- **Short names from requires**: resolves to full class
- **`create` keyword**: shows target class properties
- **Method names**: signature with parameters
- **Properties inside `.create({})`**: type from target class
- **Property types**: type info and documentation
- **Permissioned properties**: a property flagged `readPermissionRequired`, `writePermissionRequired`, `updatePermissionRequired` or `columnPermissionRequired` (set on it or inherited) says which permissions grant access, e.g. `user.ro.created` or `user.rw.created`
- **Java block getters/setters**: shows return/parameter types inside `javaCode` blocks
- **Java block type names**: resolves FOAM class names inside Java blocks
- **Which name**: hover, type definition and signature help describe what go-to-definition opens. A variable shows its class. Where the class of a receiver is not known they say nothing, and a hover that is a guess says so

### Go-to-Definition
- Classes in `extends:`, `requires:`, `of:` → navigates to source file
- Property types → navigates to type definition
- `obj.name` with no written class for `obj` → the classes it can be are inferred over the whole project, in a child process started after the server is ready (about a minute and 1 GB on a large app; it exits when done). Until it ends, and for files a later save puts in doubt, such a name has no answer. The result is kept in the cache folder and shared by the sessions of a worktree. `FOAM_LSP_NO_INFER=1` (or `FOAM_LSP_NO_CACHE=1`) turns it off
- 4310 files indexed from POM tree

### Diagnostics
- Unknown class in `extends:` / `requires:` (checks runtime, file index and every `.js` / `.java` under `src/`)
- Unknown property type (both short and full names)
- Wrong Java imports (`foam.nanos.*` → suggests correct package)
- Invalid getter/setter in `javaCode` (bare calls on `this`)
- `css:` blocks, read through the CSS grammar (comments and strings are skipped): unknown `$tokens`, raw colours, unused `^classes`, and syntax errors such as a missing `;` or a `//` line
- Flag-aware: test/swift/node classes known but not flagged

### Find References
- Find all subclasses of a class (`extends:`)
- Find all implementors of an interface (`implements:`)
- Results shown in VS Code References panel

### Signature Help
- Shows parameter names inside method parentheses
- Triggered by `(` and `,`

### Workspace Analyzer
- On-demand full codebase scan
- Auto-runs on startup
- Respects active flags (test/swift/node files filtered)
- Pattern grouping for false positive identification
- Results in VS Code Problems panel + sidebar

### Semantic Tokens
- Highlights resolved class references (`this.ShortName`) as type tokens
- Highlights typed variables (assigned from `.create()`) as class tokens
- Marks `this.<property>` with a `permissioned` modifier when the property needs a permission to be read, written or listed; VS Code underlines it (`semanticTokens.permissions`, on by default)
- VS Code renders these with theme-aware colors for better readability

### Colour Swatches
- A swatch next to every CSS `$token` in a `css:` block whose resolved value is a colour (hex, `rgb()`/`rgba()`, `hsl()`/`hsla()`), and next to raw colour values written in declarations
- A token that does not resolve, or resolves to a non-colour, gets no swatch
- Picking a colour on a `$token` swatch leaves the token as written — the editor never replaces a token with a hex value. Raw values are offered back as hex, `rgb()` or `hsl()` (`documentColor`, on by default)

### Document Links
- Class ids in `extends:` / `requires:` / `implements:` / `refines:` / `of:` / `class:` / `view:` strings are clickable and open the class's file at its declaration
- In `javaCode` blocks and `.java` files a name opens what it means: a local, a member of its receiver's class, an imported class. A JDK name, or a receiver whose class is unknown, gives no answer. `.java` files need a client that sends them (the VS Code extension does not yet)
- In `.jrl` journals, `"class"` values, other string values naming a class (`"of"`), and class ids inside `serviceScript`/`javaCode`/client JSON are clickable too
- Unknown ids and classes with no file on record get no link (`documentLink`, on by default)

### i18n Translation
- Hardcoded `.add('...')` display strings get an "Extract to messages:" code action (plain, or with a seeded `messageMap`)
- With a reachable translation model, extraction can also translate on the spot, and a HINT flags `messages:` entries missing a configured language with a one-click translate fix
- See **i18n Translation** below for setup and configuration

### CodeLens
- **Missing translations**: a `messages:` entry short of a configured language gets a "N translations missing" lens; clicking it translates (`codeLens.i18n`, on by default — also needs `hints.i18nMissingLanguage`, since clicking is a translate)
- **Subclass counts**: each class gets a "N subclasses" lens (`codeLens.hierarchy`, off by default — informational only, nothing to click yet)

### Inlay Hints
Short read-only notes drawn inline in a model file (`inlayHints`, on by default):
- `×N refinements` after a class's `name:` — N other files refine the class
- `: String` after a property's name when it has no `class:` of its own — the type it inherits
- `overrides View` after a property's name when a superclass already declares it
- `🔒 read, write` after a property's name when it needs a permission whose flag is set elsewhere — on a superclass or an interface — and kept by this re-declaration; the tooltip names the permissions and the class that sets each flag

Types and overrides come from the booted class registry, so a property added
since the server started gets no hint until the class is reloaded. Journals
(`.jrl`) get none.

### Permissions
Who may see a property is set by flags that often sit on a superclass or an interface, out of sight. Four surfaces show them:
- Hover on a property names the permissions that grant each access, and the class that sets the flag
- `this.<property>` carries the `permissioned` semantic-token modifier (see Semantic Tokens)
- An inlay hint marks a re-declared property whose flag is set elsewhere (see Inlay Hints)
- The MCP tool `foam_permissions` (`{ symbol }`, a class or `Class.member`) lists every check the class drives, with the exact names to grant: flagged properties (read / write / update / column, each with the class that sets the flag), sections marked `permissionRequired` (`<class>.section.<name>`), and actions with `availablePermissions` / `enabledPermissions` / `confirmationRequiredPermissions`

Names are a class's short name and the member name, lowercased: the object's class for find, select and the detail view, the declaring class for predicates, the table's `of` for columns. `User.created` needs `user.ro.created` or `user.rw.created` to be read; on a subclass `Admin` it needs `admin.ro.created`. On an interface the class part is `<class>`, the implementing class: `CreatedByAware.createdBy` shows `<class>.column.createdby`.

### New Class
- `foam.scaffold.newClass` builds a new FOAM class file plus its `pom.js` `files:` entry as a single WorkspaceEdit — one undo step, nothing written server-side
- The license header is copied verbatim from a sibling `.js` in the same folder, and the package is derived from the path below `src/` (or below the nearest `pom.js`)
- Refuses to scaffold outside the workspace root the client opened

### Registration Lint
- `foam/lint` reports the registration a new class still needs in another file: a `pom.js` entry, the `ruleGroups.jrl` group its rule names, a `StrategyReference` entry
- Runs only when asked (VS Code **FOAM: Lint Registrations** and on save, MCP `foam_lint`, `lint-cli.js`), so it has no `foam.features.*` flag; VS Code has its own `foam.lint.*` settings
- See **Lint** below

### Feature toggles
- Every noisy feature above can be turned off: diagnostics, hints, completion, hover, semantic tokens, signature help, folding, colour swatches, document links, inlay hints, and each CodeLens
- Three layers, lowest precedence first: built-in defaults, a `foam-lsp.json` at the workspace root (team defaults, checked in), then the client's own `initializationOptions.foam` (one developer's editor settings)
- Read once at `initialize` — changing a flag takes effect on the next server restart
- See **Feature toggles** in `CLAUDE.md` for the full flag table

### Additional LSP Features
- **Workspace Symbols** (`Cmd+T`): search all FOAM classes by name
- **Folding Ranges**: fold properties/methods/requires/etc. blocks
- **Code Actions**: "Did you mean X?" for unknown classes, fix wrong imports
- **TextMate Grammar**: Java syntax highlighting in `javaCode` blocks
- **Document Symbols**: outline of properties/methods, each with its full extent — breadcrumbs, sticky scroll and "select symbol" know where a member ends

## Feature toggles

Team defaults live in a `foam-lsp.json` at the workspace root — checked in, so
everyone on the project starts from the same settings:

```json
{
  "features": {
    "codeLens.hierarchy": true,
    "diagnostics.java": false
  },
  "i18n": {
    "languages": ["fr", "de"],
    "model": "translategemma:4b"
  }
}
```

An individual developer overrides any of it from their own editor
(`initializationOptions.foam` — VS Code settings under `foam.features.*` /
`foam.i18n.*`, Zed's `lsp.foam-lsp.initialization_options`). Unknown flag
names and unknown `i18n` keys are reported on stderr and ignored rather than
silently accepted, so a typo is visible instead of merely inert.

Flags are read once, at `initialize`. Editing `foam-lsp.json` or an editor
setting does nothing until the language server restarts (in VS Code: the FOAM
status bar item → **Restart FOAM LSP**).

## i18n Translation

Two i18n surfaces in the LSP can call out to a local translation model:
extracting a hardcoded display string to a `messages:` entry, and filling in
a `messageMap` translation that's missing for a configured language. Both are
optional — with no model reachable, the LSP still offers the non-translating
extract actions; it just won't offer the translate-while-extracting or
translate-missing actions.

### Setup

Run any OpenAI-compatible chat server locally and have `translategemma:4b`
(or another translation-capable model) loaded. The LSP probes
`http://127.0.0.1:11434` (Ollama's default) then `http://127.0.0.1:1234`
(LM Studio's default), in order, and uses the first one that lists the
configured model.

```bash
# Ollama
ollama pull translategemma:4b
ollama serve   # listens on 127.0.0.1:11434

# LM Studio: load a translation-capable chat model in the app, then
# start its local server (Developer tab) — default 127.0.0.1:1234
```

Any other OpenAI-compatible server (llama.cpp, vLLM, ...) works too — just
point `endpoint` at it.

### Configuration

Passed via LSP `initializationOptions.foam.i18n` (all optional):

| Key | Default | Notes |
|---|---|---|
| `languages` | every distinct `locale` in `journals/locales.jrl`, excluding `sourceLanguage` | Target language codes, e.g. `['fr', 'de']` |
| `sourceLanguage` | `'en'` | Language the bare `message:` value is written in |
| `endpoint` | `http://127.0.0.1:11434`, `http://127.0.0.1:1234` | Also settable via the `OLLAMA_HOST` env var |
| `model` | `translategemma:4b` | Also settable via the `OLLAMA_TRANSLATION_MODEL` env var |

### Code actions

| Action | Offered when | What it does |
|---|---|---|
| Extract `'<text>'` to a messages: entry | Always (on the hardcoded-string diagnostic) | Rewrites the usage to `this.<NAME>`, adds a plain `{ name, message }` entry |
| Extract `'<text>'` to messages: with messageMap | Always | Same, plus an empty `messageMap` seeded with the source-language key |
| Extract `'<text>'` + translate to `<langs>` via `<model>` | Model reachable AND target languages configured | Extracts and translates into every configured language in one edit |
| Translate `'<name>'` to `<lang>` via `<model>` (one per missing language, plus an "all missing languages" variant) | Model reachable AND target languages configured | Fills in the missing `messageMap[lang]` entries for a `messages:` entry the `i18n-missing-language` HINT flagged |

### Troubleshooting

**The translate/extract-and-translate actions never show up.** They're gated
on a confirmed-reachable model — check `foam/i18nStatus` (any MCP-connected
agent can call it, or use `foam_i18n_translate`, which surfaces the same
status) or probe the endpoint directly:

```bash
curl http://127.0.0.1:11434/v1/models   # or :1234 for LM Studio
```

If the model isn't in that list, `translationReady` stays `false` and only
the plain (non-translating) extract actions are offered. Also confirm target
languages are actually configured — an empty `languages` list with nothing
in `journals/locales.jrl` closes the gate even with a live model.

**Flag toggle / model swap not picked up.** Same as changing `foam.flags` —
restart the LSP (kill the MCP server or restart the agent) to re-probe.

## Lint

Registration-completeness lint — catches the "authored the class, forgot the
separate registration entry" bug class: a Rule whose `ruleGroup` is defined
nowhere, a StrategyReference pointing at a missing class, strategy
implementors with no StrategyReference entry, and POM membership. These are
cross-file checks the per-file diagnostics above can't see (`LintHandler.js`).

### The checks

| Check | Severity | Consequence |
|---|---|---|
| `pom-membership` | ERROR | `foam.CLASS`/`ENUM`/`INTERFACE` file in no `pom.js` (never compiles into a build), or a `pom.js` entry pointing at a missing file |
| `rule-group` | ERROR (WARN if the group is defined only in a *different* deployment dir) | `rules.jrl` entry's `ruleGroup` isn't defined in a reachable `ruleGroups.jrl` — the rule never runs, and the server only logs `RuleGroup not found` at startup. A rule with no `ruleGroup` takes `default` and is not flagged |
| `typing` (only when named) | WARN | A property with no class, a method argument with no type, an import with no type, a DAO import with no `of` (`TypingChecker`, the same rules as the `diagnostics.typing` warnings). The fix names a class when the property's value says it |
| `journal-rows` (only when named) | ERROR where the row is lost, WARN otherwise | The journal diagnostics (`JrlHandler`): a row FOAM's reader cannot use (split over lines, not a row, does not parse, text after its `}`, rows with no id), an unknown class, an unknown key. Journals over 2 MB are skipped |
| `strategy-ref` | ERROR for a jrl entry pointing at a class in no pom at all; WARN for an entry pointing at a class that is registered but flag-gated (e.g. `js&test` — not loaded under current flags); WARN for a strategy implementor with no `StrategyReference` entry | ERROR case is a stale/typo'd entry; flag-gated WARN is usually expected for test-only strategies; no-entry WARN makes the class invisible in the Rule-creation UI (often intentional for jrl-only actions) |

### `foam/lint` request

```
foam/lint  { scope?: 'all' | 'paths', paths?: string[], checks?: string[],
             strategyTargets?: string[] }
        →  { findings: [{ check, severity, path, line, message, fix? }] }
```

- `scope: 'paths'` (with `paths`) keeps the findings a change to those files
  can have caused — pass `git diff --name-only <ref>` output for a
  diff-scoped run; the LSP itself never runs git. A finding is kept when it
  sits in one of the paths, when the paths include a file its check reads
  (`rules.jrl` or `ruleGroups.jrl` for `rule-group`;
  `strategyReferences.jrl` for `strategy-ref`), or when it is
  about a strategy class whose file is among the paths. Renaming a group in
  `ruleGroups.jrl` thus reports every `rules.jrl` that still names the old id,
  and deleting a strategy class reports its now-dangling entry.
  `pom-membership` keeps only findings in the paths: every `pom.js` feeds
  every orphan finding, so adding a class with its entry reports nothing
  about other orphans; an entry removed from a pom shows on a full run.
- `checks` restricts which checks run (default: the three registration
  checks; `typing` and `journal-rows` run only when named).
  Unrecognized check names throw rather than silently returning clean.
- `strategyTargets` extends the `strategy-ref` implementor scan beyond the
  default `['foam.core.ruler.RuleAction']`.

### MCP tool: `foam_lint`

Exposed by `editors/mcp/server.js` with params
`{ scope?, paths?, checks?, strategyTargets? }`, forwarding straight to
`foam/lint`. Output is compact text: one `SEVERITY  check  path:line` header
per finding with an indented message (and `fix:` line when present),
followed by an `N error(s), M warn(s)` summary.

### CLI

```bash
node <FOAM-LSP>/bin/lint-cli.js [--diff <ref>] [--checks a,b]
     [--strategy-targets x,y] [--format text|json] [--strict]
```

Run from the FOAM project root (the dir containing `pom.js` + `foam3/`).
Boots pmake directly (no LSP server) — pays the ~30s index boot per run;
fine for CI/pre-push, not per-commit hooks. `--diff <ref>` runs
`git diff --name-only <ref>` (plus untracked files) and scopes findings to
those paths, as `scope: 'paths'` above.

Exit codes:
| Code | Meaning |
|---|---|
| `0` | Clean, or warnings only (without `--strict`) |
| `1` | Errors present, or (with `--strict`) any warnings present |
| `2` | pmake boot failure, or `lint()` threw (e.g. an unrecognized `--checks` name) |

### Suppressing a finding

Add `// foam-lint-ignore: strategy-ref` anywhere in the implementing class's
file to suppress the "no StrategyReference entry" warn for that class —
for strategy implementors that are intentionally jrl-only and never
surfaced in the Rule-creation UI.

### VS Code

The extension paints findings into its own `foam-lint` diagnostic collection —
separate from the `Analyze Workspace` diagnostics, so it refreshes on its own
cadence and can be switched off independently. It lints once at startup and
again (debounced) after every `.js`/`.jrl` save, and adds a `Registration`
section to the FOAM sidebar grouped by check.

| Setting | Default | Meaning |
|---|---|---|
| `foam.lint.enable` | `true` | master switch |
| `foam.lint.checks` | `rule-group`, `strategy-ref` | `pom-membership` is off by default — on a mature workspace it reports hundreds of pre-existing findings |
| `foam.lint.scope` | `openFiles` | which findings become diagnostics; `workspace` shows all. The sidebar always shows workspace-wide totals |
| `foam.lint.strategyTargets` | `[]` | extra implementor targets for `strategy-ref`, set per project in `.vscode/settings.json` |

Commands: **FOAM: Lint Registrations** (also the checklist button on the FOAM
sidebar) and **FOAM: Clear Lint Findings**.

The sidebar caps each check at 100 leaves and closes the list with an
`… and N more` item; set `foam.lint.scope` to `workspace` to see every finding
in the Problems panel, or run `lint-cli.js` for the full list.

Two honest limitations worth knowing about: the `vscodeLint` test category
compiles the extension and tests the pure model only — on a machine without
`editors/vscode/node_modules` it reports 0 passed / 0 failed and the
suite still goes green, so a green run there does not mean the lint model was
exercised. And the sidebar — both its counts and its leaf icons — treats any
severity that is not `'error'` as a warning; today `foam/lint` only emits
`'error'` and `'warn'`, so this is exact, but a future third severity would
silently land in the warning bucket.

## Type checking with FTypechecks (experiment)

[FTypechecks](https://github.com/ajeetgill/foam-type-check) is a Claude Code
plugin that type-checks plain FOAM JavaScript against TypeScript types made
from the live classes, with no build step. Its hook checks each edit Claude
makes. Install and set-up steps:
[foam-type-check README](https://github.com/ajeetgill/foam-type-check#install).

This server helps it in two ways:
- The typing warnings (`foam.features.diagnostics.typing`) and the journal row
  warnings (`foam.features.diagnostics.journalRows`) are the plugin's style and
  journal rules, shown in the editor. `lint-cli.js --checks typing,journal-rows`
  runs them with no server.
- In a workspace with a `foam-check.config.json`, the server writes the
  plugin's types and report after each change (`src/FTypechecks.js`), which
  halves the hook's time. The same file turns the typing warnings on.

What it does not check: anything typed `Object`, `Array` or `any`, the
string-based parts of FOAM (expression arguments by name, templates, CSS,
class names in strings), and Java.

## VS Code Extension

### Sidebar Panel
- **Analysis**: run button, stats, auto-analyze on startup
- **Files with Issues**: expandable tree with clickable diagnostics
- **Registration**: foam-lint findings grouped by check, workspace-wide totals
- **Patterns**: grouped diagnostic patterns with counts
- **Active Flags**: js, java, web, test, node, swift — clickable toggles
- **Server Info**: indexed classes, files, property types

### Installation

```bash
cd <FOAM-LSP>/editors/vscode
npm install
npx tsc -p ./

# Debug mode: press F5 in VS Code
# Or package: npx @vscode/vsce package --allow-missing-repository
# Then: code --install-extension foam-lsp-*.vsix
```

## Testing

### Quick Test (seconds, no build)
```bash
cd <foam3 or app root> && node <FOAM-LSP>/test/run.js
```

123 tests covering:
- FoamIndex queries (class discovery, property types, file index)
- Grammar parsing (5 real FOAM files)
- FileModelCache (single/multi-class, enums, refines, implements, broken files, caching)
- Completion (property types, class names, partial values, this., .create({}))
- Hover (class, property type, short names, create, methods)
- Diagnostics (valid/invalid classes, property types, constants)
- Definition (real file path resolution)
- CursorAnalyzer (position math, class resolution, requires parsing)
- WorkspaceAnalyzer (single file, pattern grouping)
- Folding ranges, code actions, workspace symbols
- SemanticTokenHandler (members, typed variables, Java)
- Flag-aware file index (test classes not flagged as unknown)
- Java block completions (receiver members, Builder setters, empty-line)
- Java block hover (getter types, class name resolution)
- `bench/hover.js`: hover and signature help judged against the classes a running app and a compiler saw
- `bench/completion.js`: member completion and semantic tokens judged the same way
- `bench/keys.js`: completion inside a model (keys and values), on places of real model files
- ReferencesHandler (subclasses, implementors)

### FOAM Test Framework
The `foam.parse.lsp.test.*` JSTests in `src/test/` run as an opt-in category
(they load test-flagged poms into the shared registry, so they stay out of the
default run):
```bash
cd <foam3 or app root> && node <FOAM-LSP>/test/run.js foamTests
```

## File Structure

```
FOAM-LSP/
├── LSPMaker.js                    # Build Maker — hooks into pmake
├── bin/lsp-start.js               # Entry point for LSP server
├── bin/lint-cli.js                # foam-lint from the command line (no LSP server)
├── lib/resolveFoam.js             # Finds the project's foam3
├── src/
│   ├── pom.js
│   ├── FileModelCache.js          # Eval-intercept model extraction
│   ├── FoamIndex.js               # Class registry queries
│   ├── FoamClassGrammar.js        # FOAM grammar parser
│   ├── CursorAnalyzer.js          # Shared text utilities
│   ├── server.js                  # JSON-RPC main loop (500+ lines)
│   ├── lintChecks.js              # foam-lint check names (one list for every surface)
│   ├── handlers/
│   │   ├── pom.js
│   │   ├── CompletionHandler.js   # textDocument/completion
│   │   ├── HoverHandler.js        # textDocument/hover
│   │   ├── DefinitionHandler.js   # textDocument/definition
│   │   ├── DiagnosticsHandler.js  # textDocument/publishDiagnostics
│   │   ├── MemberCompletionHandler.js  # this. and .create({}) completion
│   │   ├── SymbolHandler.js       # textDocument/documentSymbol
│   │   ├── JavaBlockValidator.js  # javaCode validation
│   │   ├── WorkspaceAnalyzer.js   # foam/analyzeWorkspace
│   │   ├── SemanticTokenHandler.js # textDocument/semanticTokens
│   │   ├── LintHandler.js         # foam/lint
│   │   └── ReferencesHandler.js   # textDocument/references
│   └── test/
│       ├── pom.js
│       ├── tests.jrl
│       ├── FoamIndexTest.js
│       ├── FoamClassGrammarTest.js
│       ├── HandlersTest.js
│       ├── JavaBlockValidatorTest.js
│       └── LSPIntegrationTest.js
├── test/
│   └── run.js              # Node test suite entry (categories in test/*.js)
└── editors/
    ├── vscode/                    # VS Code extension
    │   ├── package.json
    │   ├── tsconfig.json
    │   ├── install.sh
    │   ├── resources/foam-icon.svg
    │   ├── syntaxes/foam-js.tmLanguage.json
    │   ├── syntaxes/foam-css.tmLanguage.json
    │   └── src/
    │       ├── extension.ts
    │       ├── FoamTreeProvider.ts
    │       ├── FoamAnalysisRunner.ts
    │       ├── FoamLintRunner.ts
    │       └── lintModel.ts
    ├── emacs/                     # Emacs (eglot + lsp-mode)
    │   ├── lsp-foam.el
    │   └── install.sh
    └── zed-foam3/                 # Zed IDE extension
        ├── extension.toml
        ├── Cargo.toml
        ├── install.sh
        └── src/lib.rs
```

## Known Limitations

1. **Incomplete files**: When user is mid-edit with syntax errors, eval-intercept falls back to regex for requires/imports
2. **Java-only properties**: Properties added by Java code generation (not in JS model) can't be validated
3. **Flag toggle**: Changing flags shows a message but requires LSP restart to take effect
4. **Refinement properties**: Some properties added by refinements after class boot may not be visible
5. **Boot time**: ~10-15s to load all FOAM models on startup
