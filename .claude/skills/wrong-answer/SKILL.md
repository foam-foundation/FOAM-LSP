---
name: wrong-answer
description: Use when the server gives a wrong, empty or old answer - a missing reference, a false diagnostic, hover on the wrong class, a tool that says "No results" - to find which layer is at fault.
---

# Find why an answer is wrong or missing

Why this page: an empty answer looks the same from five different layers.

Work from a foam3 or app root. Stop at the first step that shows the fault.

1. **Is it this checkout that answered?** The MCP tools run the copy named in `.mcp.json`
   (often `~/.foam/lsp`), not your branch. `install.sh check` names it. A resident server started
   before your edit keeps its code: run with `FOAM_LSP_NO_DAEMON=1`, or stop that `lsp-start.js` process by its id.
2. **Read the log.** A fallback logs `context` and error (`src/logError.js`). The resident server's log is
   `$TMPDIR/foam-lsp-<uid>/*.log`; an editor shows it in its output channel.
3. **Ask with no registry:** `node <FOAM-LSP>/bin/foam-lsp-cli.js --text def <symbol>` and `refs`. It reads only
   files, so a different answer points at the registry, a stale cache or the binder. `FOAM_LSP_NO_CACHE=1` rules out the caches.
4. **Is the class loaded?** Test-flagged classes, files no pom lists and Java-only classes are answered
   from files ([docs/index.md](../../../docs/index.md)). A file written after the server started needs a save.
5. **Call the handler.** A script run from the project root, with your checkout's test harness:

   ```js
   var h = require('<FOAM-LSP>/test/_harness');     // boots FOAM for the current folder
   h.index.buildFileIndex();
   console.log(h.index.getFilePath('foam.dao.ProxyDAO'));
   ```

   A handler is `foam.parse.lsp.handlers.<Name>.create({ root: process.cwd() })`. See the group in `test/` for its arguments.
6. **Is it the timing?** The first diagnostics of a session can take longer than the MCP server waits, and the tool
   then says `No diagnostics.`.
7. Write the failing case as a test in `test/<group>.js` first, then fix ([add-feature](../add-feature/SKILL.md)).
