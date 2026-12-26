# FOAM LSP

A language server for the FOAM3 framework, for editors and coding agents: completion, hover,
go to definition, find references, type and call hierarchy, diagnostics and registration lint for
`foam.CLASS`, `foam.ENUM`, `foam.INTERFACE` and `.jrl` journals. It loads the project's own FOAM,
so it knows every class the project has.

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

To check an install, run this from your project root. It prints each problem with its fix:

    ~/.foam/lsp/install.sh check

## First use

- **Editor:** open a folder with `pom.js`. The first answer waits for the models to load (10 to 30 seconds).
- **Coding agent:** restart it and approve the MCP config. Ask "who extends `foam.dao.ProxyDAO`?";
  it should call `foam_type_hierarchy`. A guide to teach the agent which tool answers what:
  [editors/mcp/SKILL.md](editors/mcp/SKILL.md) (`~/.foam/lsp/editors/mcp/install.sh --skill claude` puts it in the project).
- **Terminal, no server:** `node ~/.foam/lsp/bin/foam-lsp-cli.js --help`.

## Read more

| Topic | Page |
|---|---|
| Editor and agent setup, team settings, troubleshooting | [docs/LSP.md](docs/LSP.md) |
| Any other LSP client | [docs/IDE-INTEGRATION.md](docs/IDE-INTEGRATION.md) |
| MCP tools | [editors/mcp/README.md](editors/mcp/README.md) |
| Features | [docs/features.md](docs/features.md) |
| Feature toggles | [docs/feature-toggles.md](docs/feature-toggles.md) |
| Translating messages | [docs/i18n.md](docs/i18n.md) |
| Registration lint, CI | [docs/lint.md](docs/lint.md) |

## Develop

    git clone git@github.com:foam-foundation/FOAM-LSP.git
    cd <foam3 checkout> && node <FOAM-LSP>/test/run.js

Point an editor at a development checkout with VS Code `foam.lspPath`, Zed
`lsp.foam3-lsp.binary.arguments`, or Emacs `lsp-foam-server-command`. A clone on
a branch other than main, or with local changes, is never auto-updated.

Before changing code, read [AGENTS.md](AGENTS.md): the map of the folders and where each topic is.

## License

Apache 2.0, see [LICENSE](LICENSE).
