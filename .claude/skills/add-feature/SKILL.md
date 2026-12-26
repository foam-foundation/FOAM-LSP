---
name: add-feature
description: Use to add or change anything the server answers - a completion, hover line, diagnostic, MCP tool, command line flag, feature toggle - from the request to the test.
---

# Add or change a feature

Why this page: a change touches several files that nothing links, and reviewers run the same checks each time.

## Where it goes

| Change | Files |
|---|---|
| an LSP request | the handler in `src/handlers/`; its capability in the `initialize` answer of `src/server.js`; a `DOC_REQUESTS` row, or a `switch` case when it needs more ([docs/dispatch.md](../../../docs/dispatch.md)) |
| a diagnostic | `DiagnosticsHandler.validateModel_()` and [docs/diagnostics.md](../../../docs/diagnostics.md) |
| an MCP tool | `toolSchemas()`, `callTool()` and, if agents should pick it, `instructions()` in `editors/mcp/server.js`; the tables in `editors/mcp/README.md` and `editors/mcp/SKILL.md` |
| a lint check | `src/lintChecks.js`, `src/handlers/LintHandler.js`, [docs/lint.md](../../../docs/lint.md) |
| a toggle | `DEFAULTS` in `src/FeatureConfig.js`, the gate in the handler or `server.js`, [docs/feature-toggles.md](../../../docs/feature-toggles.md), the settings in `editors/vscode/package.json` |
| something VS Code shows | `editors/vscode/src/extension.ts`, `editors/vscode/package.json` |

## Before you push

1. Test in `test/<group>.js`. Undo your change and see the test fail, then restore it.
2. Ask through the server, not only the handler: a `dispatch` or `mcp` test. An unwired route and an empty answer look the same.
3. Try it on every kind of file it can get: a model, `pom.js`, `.jrl`, `.java`, a half-typed file, a test class.
4. Time it before and after on a large project (`bench/`, or a timed call), and time it again after a save.
5. If a description, `--help` text or page says what it does, call it and compare.
6. Run the group, `bareCatch` and `guides`.
