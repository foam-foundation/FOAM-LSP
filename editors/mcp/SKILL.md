---
name: foam-lsp
description: Use before searching FOAM code with grep or find - "where is class X", "who extends / implements / uses X", "who calls y", "which journal rows have property = value", "what permission does it need" - and when a foam_* tool errors, hangs or gives an old answer.
---

# Asking the FOAM language server

The `foam_*` MCP tools read the FOAM class registry and the project's files. One call replaces a
grep sweep and finds classes whose file name differs from the class. Then read the files for behaviour.

`symbol` takes a class id, a short class name or `Class.member`. Positions in MCP answers are
0-based: add 1 before you quote a line (`foam_lint` and `foam_journal_values` lines are already 1-based).

| Question | Call |
|---|---|
| Where is X defined? | `foam_definition {symbol:"RulerDAO"}` gives `src/foam/core/ruler/RulerDAO.js:6:0` |
| I only know part of the name | `foam_workspace_symbols {query:"Ruler"}` |
| Who uses X (JS, javaCode, `.java`, `.jrl`)? | `foam_references {symbol:"foam.core.ruler.RuleAction"}` |
| Where is a property, method or constant used? | `foam_references {symbol:"foam.core.ruler.Rule.enabled"}` |
| What does X extend, what extends X? | `foam_type_hierarchy {symbol:"foam.dao.ProxyDAO", direction:"both"}` |
| Who implements interface X? | `foam_implementation {symbol:"foam.core.ruler.RuleAction"}` |
| Who calls this method, what does it call? | `foam_call_hierarchy {symbol:"foam.dao.DAO.find", direction:"incoming"}` |
| What is this: docs, type, signature? | `foam_hover {symbol:"foam.core.auth.User.created"}` |
| What class is this property? | `foam_type_definition {symbol:"foam.core.auth.User.created"}` |
| What is in this file? | `foam_document_symbols {uri:"src/foam/core/ruler/RulerDAO.js"}` |
| Which rows have property = value? | `foam_journal_values {path:"src/**/rules.jrl", property:"enabled"}` |
| Which permission names does it check? | `foam_permissions {symbol:"foam.core.auth.User"}` |
| Did I register my new class, rule, strategy? | `foam_lint {scope:"paths", paths:["src/x/New.js"]}` |
| Is this file wrong? | `foam_diagnostics {uri:"..."}`, then `foam_code_actions` for fix titles |
| Add missing translations | `foam_i18n_translate {file:"..."}`, then `foam_i18n_apply` if it asks |

`foam_journal_values` counts the rows that leave a property unset (SET or DEFAULT), which grep misses.

## What the tools cannot see

- A class or member that code builds while it runs (a name from a loop or a variable).
- Files and journals over 2 MB, in references. Grep those.
- A use through a receiver whose class is unknown: `foam_references` lists it apart as "may refer". Check it.
- In `foam_call_hierarchy` a line is the calling method's declaration, not the call.
- `foam_permissions` lists what a class's flags declare, not `auth.check` calls in code.
- Behaviour. The tools say where, not what happens.

## After you write files

A file written in this session is unknown by name (definition, hierarchy) until the server reads it.
Run `foam_lint {scope:"paths", paths:[...]}` with the files first: linting a file is what makes its class known. `foam_references` finds its uses anyway.
After a `pom.js` change or a branch switch, reconnect the MCP server.

## When an answer looks wrong

- `could not resolve symbol`: check the spelling with `foam_workspace_symbols`; for a new file see above.
- An answer about another project's code: the agent's config (`.mcp.json` or its like) may name another checkout in `FOAM_PROJECT_ROOT`.
- The first call takes 10-30 s (more on a first run) while the models load.
- The server is down or hangs: reconnect it (Claude Code: `/mcp`). Check the install from the project
  root with `~/.foam/lsp/install.sh check` (with `FOAM_LSP_HOME` set, the clone is there instead of `~/.foam/lsp`).
- With no server, this answers `def`, `refs`, `symbols` and `hierarchy` in under a second, and `refs` of a service or DAO name in 1-3 s (1-based lines):
  `node ~/.foam/lsp/bin/foam-lsp-cli.js --text refs foam.dao.ProxyDAO`
