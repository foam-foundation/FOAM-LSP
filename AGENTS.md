# FOAM LSP

A language server for the FOAM3 framework: LSP for editors, MCP tools for coding agents, and a
command line. It boots the project's own FOAM through `pmake`, so it knows the class registry, and
reads files from their syntax tree. Plain Node, no root `package.json`.

## Folders

| Path | What is there |
|---|---|
| `bin/` | Entry points: `lsp-start.js`, `foam-lsp-cli.js`, `lint-cli.js`, `doctor.js`, `harvest.js` |
| `src/` | The server: `server.js`, `FoamIndex.js` (registry queries), binders, `FeatureConfig.js` |
| `src/handlers/` | One file per LSP request |
| `lib/` | Reads files with no FOAM boot: `read/`, `infer/`, the worktree index and its caches |
| `editors/` | `mcp/` (agent tools), `vscode/`, `emacs/`, `zed-foam3/` |
| `test/` | One file per test group; `run.js` runs them |
| `bench/` | Accuracy and timing scripts |

Each source file says what it does in the comment at its top or in its `documentation:`.

## How a request flows

Editor: JSON-RPC on stdio to `src/server.js`, which answers from the `DOC_REQUESTS` table or its
`switch`, calls a handler, which asks `FoamIndex`, a binder or `lib/`.
Agent: `editors/mcp/server.js` turns a tool call into an LSP request (or a `foam/*` method) to the
resident server (`src/daemon.js`), and shapes the result as text.
The MCP server asks for everything (diagnostics by `textDocument/diagnostic`); an editor is also pushed `publishDiagnostics`.

## Run and test

Run from a foam3 or app root, never from this repo (`<FOAM-LSP>` is this checkout):

```bash
node <FOAM-LSP>/test/run.js hover      # one group; no name runs all
node <FOAM-LSP>/test/run.js cli --bail # stop at the first failure
node <FOAM-LSP>/bin/lsp-start.js       # the server
<FOAM-LSP>/install.sh check            # does the install work?
```

## Rules that break things when ignored

- Add a test to `test/<group>.js`. It must fail without your change. A new group goes in `CATEGORIES` in `test/run.js`.
- A catch that falls back calls `logLspError(context, err)` from `src/logError.js`. An empty catch fails `bareCatch`.
- Stdout is the protocol. Log to stderr.
- Do not run a file's code to read it: use the syntax tree (`lib/read`).
- MCP positions are 0-based; the command line and lint print 1-based.
- A tool description is a promise: try the call before you write it.
- Feature toggles are read once at `initialize`. No MCP tool is hidden by one, but a `diagnostics.*` set in `foam-lsp.json` also changes what `foam_diagnostics` reports.
- Plain comments: say why, no history.

## You want to ... then read

| You want to | Read |
|---|---|
| add or change a feature | [.claude/skills/add-feature](.claude/skills/add-feature/SKILL.md) |
| find why an answer is wrong or missing | [.claude/skills/wrong-answer](.claude/skills/wrong-answer/SKILL.md) |
| how files and classes are read | [docs/reading-code.md](docs/reading-code.md) |
| class lookups, refinements, services, reindex on save | [docs/index.md](docs/index.md) |
| journals | [docs/journals.md](docs/journals.md) |
| the worktree command line and its caches | [docs/worktree-cli.md](docs/worktree-cli.md) |
| diagnostics, their tags, adding a check | [docs/diagnostics.md](docs/diagnostics.md) |
| permission flags | [docs/permissions.md](docs/permissions.md) |
| request routing | [docs/dispatch.md](docs/dispatch.md) |
| feature toggles | [docs/feature-toggles.md](docs/feature-toggles.md) |
| translation | [docs/i18n.md](docs/i18n.md) |
| registration lint | [docs/lint.md](docs/lint.md) |
| what each editor feature does | [docs/features.md](docs/features.md) |
| tests and benches | [docs/testing.md](docs/testing.md) |
| the MCP tools | [editors/mcp/README.md](editors/mcp/README.md), [editors/mcp/SKILL.md](editors/mcp/SKILL.md) |
| user setup | [docs/LSP.md](docs/LSP.md), [docs/IDE-INTEGRATION.md](docs/IDE-INTEGRATION.md) |
