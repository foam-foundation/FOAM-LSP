# FOAM LSP — AI Agent Context

## What This Is
A runtime-aware Language Server Protocol implementation for the FOAM3 framework. It provides IDE features (autocomplete, hover, go-to-definition, diagnostics) for FOAM model files (`.js` files using `foam.CLASS`, `foam.ENUM`, `foam.INTERFACE`).

## How It Works
The LSP boots the FOAM runtime via `pmake` (same as `build.sh`), loading all model definitions into memory. It then serves IDE features over stdio JSON-RPC. The FOAM class registry (`foam.__context__.__cache__`) provides complete metadata about every class, property, method, and axiom.

**Model extraction** uses eval-intercept: `FileModelCache` executes file text with overridden `foam.CLASS/ENUM/INTERFACE` to capture raw model objects directly (same pattern as `ModelFileDAO.js`). All handlers read model fields instead of regex parsing. For incomplete files (user mid-edit), falls back to regex.

## Key Files

### Core
| File | Purpose | Key Functions |
|---|---|---|
| `Binder.js` | What the name at a position of a `.js` file means, from the syntax tree (`lib/read`): rows with `sure`/`why`. Definition answers from it; `bench/definition.js` judges it, against what `bench/record.js <root> <truth dir>` recorded while FOAM ran | `at()`, `place()` |
| `NameResolver.js` | Which class or member hover, type definition, parameter help and member completion are about: the two binders' rows, and what to answer where they are unsure. `bench/hover.js` and `bench/completion.js` judge it | `at()`, `membersAt()` |
| `JavaBinder.js` | What the name at a position in Java means, in a `javaCode` template or a `.java` file, over the token scan of `lib/javaScan`: the same rows. Definition, completion (`membersOf`) and semantic tokens (`spans`) answer from it; `bench/java.js` judges it against names a compiler resolved |
| `lib/importEntry.js` | The one reader of an `imports:` entry written as a string, `[Type ]key[?][ as name]`, with the pattern of FOAM's own adapter |
| `World.js` | What a class has: the class order from the registry (from the files for a class not loaded), the places from the files | `member()`, `valueType()` |
| `lib/infer/` | What the object in `obj.name` can be, for a whole project, from its files alone (no FOAM registry): `project.js` runs every file until no fact changes; `classes.js` (declarations), `facts.js` (who says what, who asked), `types.js`, `vars.js` (what the variables hold in each branch), and the evaluator (`file.js` with `members`, `calls`, `expressions`, `statements`, `models`). `bench/infer.js` scores it against the classes seen while FOAM ran | `project.run()` |
| `lib/infer/client.js` | The server's side, which holds rows only: the facts are hundreds of MB and stay in children. It starts `child.js` (the whole run, heap capped at 1 GB, one at a time per machine by a lock file) when the stored result is not of the files as they are, after the child has said what of an earlier result still holds (`base.js`: this worktree's, else the nearest worktree's). An edited file is evaluated by `helper.js`, which exits after a minute without a question; until it answers, rows of unchanged lines move with the edit. It polls git's index, since a checkout saves nothing. A save asks for a run only when it makes another file stale or changes what a class declares, after `quietMs` without such a save; the sessions of a daemon share one client (`src/server.js` `joinInfer_`): when the last leaves, its git watch, timers and helper stop, and a run already started finishes and stores its result; a held lock is watched, not found out by starting a child; one child per machine compares at a time; a run is at low priority | `receiver()`, `changed()` |
| `logError.js` | The one logging idiom for a degraded-but-not-fatal failure — see "A fallback leaves a trace" below | `logLspError(context, err)` |
| `FileModelCache.js` | Eval-intercept model extraction + caching | `getModels()`, `getModelAt()`, `parseFileModels()`. The file's top-level code runs in this process, so `process` and timers are stand-ins and `require`/`module` read as absent (`scriptStandins_`, fresh per file): a test runner in a source folder ending in `process.exit(...)` used to stop the server when it was read. Not a sandbox: `globalThis` stays reachable. `sourceLine_` and `sourceOffset_` on each model come from `FileClassifier.significantCalls()`; the offset only breaks ties when `FoamClassGrammar.modelEntryFor` pairs a model with its extent by name |
| `FoamIndex.js` | Query layer over FOAM registry | `getAllClassIds()`, `getProperties()`, `getFilePath()`, `getClassLine()`, `getSymbolPosition()`, `resolveSymbol()` (a short name means the class FOAM registers under it, a `foam.lang` one; `all` lists every class of that name, and a definition by name answers with all), `buildFileIndex()`, `getRefinements()`, `getRelationshipProperty()`, `getDeprecation()` (the `deprecated:` marker every surface reads — see "Diagnostic tags and related locations"), `classDeclared()` (registered, in the file index, or declared by a `.js` or hand-written `.java` file under a `src/` folder: what a journal row may name), `membersUnknown()` (it, or with its model a class it takes members from (`memberSources()`), is declared but not loaded or cannot be built, so nothing is reported missing from it), `getPermissions()` / `isPermissioned()` / `getPermissionSurface()` (permission flags — see "Permission flags") |
| `FoamClassGrammar.js` | Grammar parser: completion `sug()` plus the single-parse position harvest | Skip-and-match pattern, dynamic `sug()` from registry; `collectAxiomPositions()`, `collectModelExtents()`, `modelEntryFor()`, `collectRelationshipProperties()` — see "Grammar-harvested positions" |
| `CursorAnalyzer.js` | Shared text/position utilities + regex fallback | `offsetToPosition()`, `offsetMapper()` (many offsets, one text), `resolveClassId()`, `parseRequires()` |
| `JrlLoader.js` | Load and parse .jrl (journal) files containing FOAM FObject records | `loadString()`, `loadStringWithLines()`, `readEntries()`, `sliceEntries()`, `filterByClass()`. **A journal is not valid JavaScript** — FOAM's triple-quoted values are a syntax error, so the content is cut into entries on the grammar's entry starts and each is evaluated alone with its triple-quoted spans blanked (`readEntries(content, { keepTriples: true })` keeps their text instead, read with `StringParser`'s escapes, and returns every p/c/r call unmerged plus the lines that did not evaluate). Evaluating the whole file as one body threw at construction and returned nothing: 68 of 78 `services.jrl` and 119 of 365 journals were silently empty |
| `JrlGrammar.js` | Position-harvesting grammar for .jrl files (entry heads, embedded class refs, triple-string spans, object keys); also the class value being typed at the cursor, for completion | `collectJrlPositions()`, `openClassValue()`. `keys` holds the identifier of each `"name":` / `name:` key, quotes excluded; a lookahead matches the closing quote and colon, so a value, a dotted or spaced key, or text inside a string leaves no record |
| `JournalEntryIndex.js` | Query-driven journal lookup: service name / model-entry id → journal file + line. Entry slicing is `JrlLoader.sliceEntries()`; this class only adds ordered ops + a per-entry key. Service lookups touch only services.jrl, but EVERY services.jrl in the workspace (`FoamIndex.getServiceJournalFiles()`, nearest-first from the asking file); entry lookups stay on the pom/source directory answer (`getJournalDirs()`); journals over maxFileSize skipped; raw-text pre-gate skips parsing non-matching files; per-entry eval isolates malformed entries; per-file parses cached by mtime+size; invalidated on .jrl save | `getServiceLocations()`, `getEntryLocations()`, `invalidate()` |
| `FileClassifier.js` | The ONE answer to "what kind of file is this", and the ONE scan for where a file's `foam.<X>(` calls are | `classify(uri, text)`. `.jrl` and `pom.js` are decided by FILENAME; everything else by PARSE — the first significant `foam.UPPERCASE(` call, where significant means outside comments and string literals. Every gate routes through one shared instance — server dispatch, `DiagnosticsHandler`, and the six handlers that used to sniff with their own regex (CodeLens, Completion, Definition, Hover, MemberCompletion, Symbol), which is also what makes its per-URI memo effective. `significantCalls(text)` returns every such call as `{ name, offset, line, nested }` — `nested` marks a call inside another foam call's parentheses (a class a method builds at runtime); the bracket count skips regex literals by the previous-token rule — see "Model positions" below; `commentSpans(text)` returns the comments that same walk skipped, so it shares the regex-literal rule: the `/*` in `var re = /[/*]/;` is part of the regex, not a comment |
| `server.js` | JSON-RPC main loop | Message dispatch, handler creation, helper functions. A handler that throws answers the empty value, or an error for a client that sets `initializationOptions.errorsAsErrors` (the MCP). `start({ input, output, quit })` serves one client over any stream pair and returns `{ stop }`, which clears its timers and passes the process's one FTypechecks watcher to the next server. After `initialized`, a stdio server lists the files again (`lib/manifest.js`, against the list `lsp-start.js` took before the boot) and registers those edited, added or removed since (`FoamIndex.catchUp`); without git there is no list, and nothing is caught up. The daemon exits on such a file instead (`registryStaleReason`) |
| `gitWatch.js` | Whether git moved a repository's files | Reads the reflog (`<gitdir>/logs/HEAD`, so worktrees and submodules too): a new line whose two shas differ and whose action is not a plain commit ends the server (`FOAM_LSP_EXIT_ON_HEAD_CHANGE`), and so does a new `MERGE_HEAD`, `REBASE_HEAD`, `CHERRY_PICK_HEAD` or `REVERT_HEAD` (stopped on a conflict: files written, no reflog line). With no reflog, HEAD's text |
| `daemon.js` | One resident LSP per project, shared by every MCP session over a unix socket | `socketPath(root)` keys on project root, resolved foam3 and `lib/lspVersion.js`; `listen()` refreshes the registry on each connect (`FoamIndex.reregisterChanged`, `refreshJournals`; a changed file goes through the same `reregisterModels` as a save), building the waiting server again when anything changed and exits when `registryStaleReason()` names an edit it cannot follow (pom changed, file gone, class dropped, parse sources changed). A main thread that has not run for 10 minutes is ended from a worker thread (`endIfStuck`): every client gave up at 5 |
| `lib/lspVersion.js` | The LSP's version | Hash of every `.js` under `src/`, `lib/`, `bin/` plus the two makers; keys the daemon socket (the disk caches are keyed by `src/sourceHash.js`) |
| `lintChecks.js` | foam-lint check names | The one list `LintHandler.ALL_CHECKS` and the MCP `foam_lint` enum both read, so a new check shows up on every surface. `.DEFAULT` runs when no checks are named; `.OPT_IN` (`typing`, `journal-rows`) only when named, so adding them did not change what an existing CI run reports |
| `bin/lint-cli.js` | foam-lint without the LSP server | Boots pmake, runs `LintHandler.lint()`; `--diff <ref>`, `--checks`, `--format text\|json`, `--strict`; exit 0 clean or warns only, 1 any error (any finding with `--strict`), 2 boot, check-name or `--diff` ref error. `--diff` paths are cwd-relative (`git diff --relative`), so the project may be a repo subdirectory |
| `lsp-start.js` | Entry point | Console redirect, buildlib globals, pmake invocation |
| `FTypechecks.js` | EXPERIMENT: files for the FTypechecks plugin | Off unless the workspace has a `foam-check.config.json`. After a source file changes (an editor save, or `fs.watch` for edits made outside the editor) it writes `.foam-check/app.d.ts` (`TypesFile`), `report.json` (the plugin's format and rule names, built from `TypingChecker` and `JrlHandler`, so each check exists once) and `lsp.json` (which file versions it saw; `generator` echoes the plugin's request so the plugin knows these files answer it). Findings are kept per file while its mtime is unchanged (a journal's are dropped when a class changed: its unknown keys and classes are read from the live classes): about 0.6 s per write on a 1144-file app, 6 s for the first. They live per process, not per server (`states`), so the next daemon client that owns the watcher does not check every file again, and its full write is skipped (`types are current`) when the request, the `diagnostics.journalRows` flag, the registered classes (`FoamIndex.registryLog_`), the sources, the journals and the files on disk are as the last full write left them. A full write names a changed file in `lsp.json` only when FOAM built its classes (`FoamIndex.holdsFile`): one FOAM refused has no findings, and the plugin must not read that as clean. Files the watcher sees change together (a branch switch) get one write. Its style list holds only classes this process loaded, the scope the plugin's starting lists were made with |
| `TypesFile.js` | A `.d.ts` from the live classes | `generate({ out, level, package })` → `{ classes, lines, asserts, shapes }`. Moved from the plugin's `scripts/gen-types.js` (the plugin keeps a copy for the case with no LSP). Empty catches opt out of the bare-catch count, each a lookup that means "type unknown" |
| `LSPMaker.js` | Build Maker for pmake | Sets flags, builds file index, starts server |

### Worktree CLI (no registry)
`bin/foam-lsp-cli.js` answers `def`, `refs`, `symbols`, `hierarchy`, `changes` and `status` for one worktree in 0.2-0.6 s, without booting FOAM. Hover, a member's usages through a typed receiver and diagnostics still need the LSP (exit 3 names the MCP tool). Lines and columns it prints are 1-based; the LSP's `path:line:col` output is 0-based. Its first line turns V8's baseline compiler (Sparkplug) off for the process and its workers: Node 24 before 24.22.0 can crash in a garbage collection inside that compiler's code (exit 139, no answer; nodejs/node#62393). `node bench/cold-calls.js <root> <checkout>...` repeats cold calls and prints crashes, answers and times.

| File | Purpose |
|---|---|
| `lib/manifest.js` | A worktree's `src/` .js/.java/.jrl files (project and foam3) as `{ path, sha, dirty }`: git's blob sha from `ls-files -s -v -z`; only a file that differs from the index, or that git is told not to look at (assume-unchanged, skip-worktree, unmerged), is read and hashed (git's blob hash, so one key serves both). `dirty` is "differs from HEAD" (staged, unstaged, untracked); a file deleted since HEAD is an entry with `deleted: true` and its HEAD blob sha, so `changes` can say which classes went away and who still names them |
| `lib/read/index.js` | One file's facts from its bytes alone: class-id-shaped tokens; outside .java, the lower-case names before a member (`chains()`: `foam.util` in `foam.util.clone(x)`, for a `foam.LIB` of such a name; not a package before a class, in a string of its own or imported whole); and the model rows of `declarations.js` (a `.java` file's come from `javaTypes.js`). A `.js` file that does not parse sets `x` (`unparsed` in `status`) and still gives the rows that can be read. Editing anything it reads with starts a new store |
| `lib/read/tree.js` | A file's text as a syntax tree; the only code that knows the parser: acorn, then acorn-loose for a file with a syntax error. Both are copied into `lib/read/acorn/`, whose README.md gives versions and licences |
| `lib/read/declarations.js` | The model rows of a tree: each `foam.X({...})` call not inside a function (one called where it is written counts), its names as written (strings, or strings joined with `+`), member lines at the `name:` key else at the element, and a method written as a signature string (`'Type name(args)'`, or an object's `signature:`) at its name inside the string, where `elements()` also reads its type and args for `World.js`; kinds in `MEMBERS`; the classes `proxy:` / `client:` on an interface make and a relationship's generated id are rows too; the members of a `foam.LIB` are its functions and constants. No code of the file runs, so what code makes is not read: a name from a loop or a variable, a spread of anything but a list written there, members a `.map()` builds |
| `lib/javaTypes.js` | The one reader of hand-written `.java` files, for the CLI and the live server: the top-level types a file declares (`class`, `interface`, `enum`, `record`) with id, line, `extends` and `implements`; each supertype name with its line and column and the type that names it, member classes included (`supers`); its package and the packages it imports whole (`wild`); and the class names it writes short with no import of them (`names`). A scan of the text with comments and strings blanked by `lib/jsScan.js`; no methods. The CLI gets them as rows with kind `JAVA CLASS`, ..., and a class that also has a model keeps the model's place, though what its java extends still counts as a subtype link; the live server gets them through `FoamIndex.getJavaOnlyClasses()` and `getJavaOnlySupertypeRefs()` |
| `lib/factStore.js` | The facts keyed by blob sha in `~/.cache/foam-lsp/facts-<hash of lib/read, javaTypes.js and jsScan.js>-<hash of the git common dir and the project's folder in it>.jsonl`: one store per repository and project, shared by its worktrees (a separate clone has its own); a submodule root (foam3 in any worktree) uses its superproject's store (`FOAM_LSP_CACHE_DIR`, `FOAM_LSP_NO_CACHE`). A new worktree parses only the files whose bytes the store has not seen: 84-97% hit across the worktrees of a large app. A cold run of 300+ files extracts on up to 4 worker threads (`factWorker.js`); a worker that exits before it answers fails the call. A store that cannot be written still answers. A load that finds at least twice as many lines as keys (cold runs at once) rewrites the store once each. `prune(file, keep)` (`status --prune`) keeps only the keys of the project's live worktrees and drops any other store (another project's, repository's or extraction version's) and any inference result (`infer-*`) unused for 7 days; a run that only reads touches its store's mtime. A miss is stored under the sha of the bytes read, not the manifest's, so a save in between cannot file new facts under the old sha |
| `lib/factWorker.js` | Reads and extracts one slice of files on a worker thread, with `factStore.extractOne` (the bytes read, their sha, a deleted file's bytes from git), posts the rows back |
| `lib/textStore.js` | Source texts keyed by blob sha in `texts-<hash of the git common dir and the project's folder in it>.bin`, beside the facts and shared by all worktrees. `bin/lsp-start.js` serves `fs.readFileSync` from it while the server boots, then puts `fs` back; helper processes do not load it. The test run also writes a per-run snapshot (`share`), which its child processes read through `test/servedTexts.js` (`attach`). `open`, `text(path)`. A text that does not hash to its sha is fetched again, and one is served only if the file has its length and has not changed since the manifest; a dirty file, one with a `filter` or `working-tree-encoding` attribute, a symlink, no git, or a git that takes over 15 s (what it fetches is still written) means the disk is read (an eol or ident conversion changes the length). Git runs without `GIT_*` variables. Only this worktree's texts are read, and `close()` lets them go. Only its owner may read the file. Replaced by rename; `factStore.prune` cuts it to the live shas |
| `lib/WorktreeIndex.js` | The queries over manifest + facts: class graph (of the rows with one id a model declares it, before a `foam.LIB` of that name and hand-written java; a short name in a model means the `foam.lang` class, as in FOAM's own lookup, in java one of its package or of a package it imports whole), `definition` (a class also gets `refinedIn`, the `path:line` of each refinement, and `alsoIn`, that of each other `foam.LIB` of its name; a member is looked up in every row of `rowsOf(id)`, the declaring one, each other LIB of that name and each refinement, so a member that several files declare has several answers, the CLASS's first), `refinementsNamed` (a refinement by its own name, for `def`), `lookup` / `sources` (which class a member comes from, in the order FOAM installs them, last first: refinements, mixins, the class itself, interfaces, then superclass, except that an interface method, which has no code, yields to a superclass's), `hierarchy` (a refinement's `implements:` is a subtype link; `mixins:` are `mixins` / `mixedInto`, not subtypes), token index, `filesNaming(id)` (files with the full id, models that write its short name in `extends`, `implements` or `refines`, and .java files of its package or that import the package whole and write its short name; a model with no .java file loses the name to a JDK class or a class that has one), positions (comments skipped by `lib/jsScan.js`), hierarchy, symbols, `describe` (what a file defines and who mentions it), `memberReferences` (`refs Class.member`, by name: `references` holds the sure kinds: `this` (`this.m`, `this.M`) inside the models and refinements of the hierarchy, not their inner `classes:` or strings other than java code, and `constant` (`Class.M`, `this.Class.M` or a `requires` alias, in .js and .java files that name the class) and `named` (`a.B.m` in full, such as a LIB's function); `candidates` the name matches `call`, `accessor` (`getM(`, in .js and .java files), `slot`, `key`, and `this` found elsewhere, which may be another class's member; the token index has no name without a dot, so for the LIB `foam` the files that write the function in full are found by a search of the .js files' text, and `refs foam` exits 3) |
| `lib/textStore.js` | Source texts keyed by blob sha in `texts-<hash of the git common dir and the project's folder in it>.bin`, beside the facts and shared by all worktrees. `bin/lsp-start.js` serves `fs.readFileSync` from it while the server boots, then puts `fs` back; helper processes do not load it. The test run also writes a per-run snapshot (`share`), which its child processes read through `test/servedTexts.js` (`attach`). `open`, `text(path)`. A text that does not hash to its sha is fetched again, and one is served only if the file has its length and has not changed since the manifest; a dirty file, one with a `filter` or `working-tree-encoding` attribute, a symlink, no git, or a git that takes over 15 s (what it fetches is still written) means the disk is read (an eol or ident conversion changes the length). Git runs without `GIT_*` variables. Only this worktree's texts are read, and `close()` lets them go. Only its owner may read the file. Replaced by rename; `factStore.prune` cuts it to the live shas |
| `models-<repo>-<key>.json` (`FoamIndex.diskCache_`) | The `file-models` rows (classes a file declares, with lines) keyed by blob sha, one file for all worktrees of a repository, in a git checkout only. The rows come from the file's text alone, except when its eval stopped early: those are keyed by sha and project (the usage and journal caches also depend on the registry, so they stay per project). `bin/harvest.js` sends the sha of the bytes it parsed; during the boot the text store gives the shas; a save merges what another server wrote; `factStore.prune` cuts it to the live shas and drops one unused for 7 days |
| `lib/WorktreeIndex.js` | The queries over manifest + facts: class graph (of the rows with one id a model declares it, before a `foam.LIB` of that name and hand-written java; a short name in a model means the `foam.lang` class, as in FOAM's own lookup, in java one of its package or of a package it imports whole), `definition` (a class also gets `refinedIn`, the `path:line` of each refinement, and `alsoIn`, that of each other `foam.LIB` of its name; a member is looked up in every row of `rowsOf(id)`, the declaring one, each other LIB of that name and each refinement, so a member that several files declare has several answers, the CLASS's first), `refinementsNamed` (a refinement by its own name, for `def`), `lookup` / `sources` (which class a member comes from, in the order FOAM installs them, last first: refinements, mixins, the class itself, interfaces, then superclass, except that an interface method, which has no code, yields to a superclass's), `hierarchy` (a refinement's `implements:` is a subtype link; `mixins:` are `mixins` / `mixedInto`, not subtypes), token index, `filesNaming(id)` (files with the full id, models that write its short name in `extends`, `implements` or `refines`, and .java files of its package or that import the package whole and write its short name; a model with no .java file loses the name to a JDK class or a class that has one), positions (comments skipped by `lib/jsScan.js`), hierarchy, symbols, `describe` (what a file defines and who mentions it), `memberReferences` (`refs Class.member`, by name: `references` holds the sure kinds: `this` (`this.m`, `this.M`) inside the models and refinements of the hierarchy, not their inner `classes:` or strings other than java code, and `constant` (`Class.M`, `this.Class.M` or a `requires` alias, in .js and .java files that name the class) and `named` (`a.B.m` in full, such as a LIB's function); `candidates` the name matches `call`, `accessor` (`getM(`, in .js and .java files), `slot`, `key`, and `this` found elsewhere, which may be another class's member; the token index has no name without a dot, so for the LIB `foam` the files that write the function in full are found by a search of the .js files' text, and `refs foam` exits 3) |

Known gaps against the LSP: a class or member that code makes is not read (`lib/read/declarations.js`); an id written behind `globalThis.` is not read; member refs search only the files of the class, its subtypes and the files that name one of them, so a use through a receiver whose file names none of them is missed (that search still goes by the full id only), java code inside a model that writes a class of its own package by its short name is not a reference, and `candidates` may hold another class's member of the same name (`bench/cli.js members` measures both); Java inside a journal string (a `serviceScript`) is not searched for member refs; file-level references that come from a subtype (`refs --subtypes` finds about a quarter), deployment journals (not indexed), and a file with a syntax error lists only the models and members that can be read around it (`unparsed` in `status`). `node bench/declarations.js answers|registry <root> <ref>` judges the declarations read from files, against another commit's reader and against the loaded registry.

### Handlers
| Handler | LSP Method | What It Does |
|---|---|---|
| `CompletionHandler.js` | `textDocument/completion` | Grammar-based + context fallback for partial values. Items carry `labelDetails` where the data is on hand — the package of a property type (`{ description: 'foam.u2' }`), the type of a column/axiom property (`{ detail: ': String' }`); every list leaves through `CompletionItem.toLSPItems`, which drops `labelDetails` unless the client declared `completionItem.labelDetailsSupport` (`completionItemSupport`, wired from `initialize`), and keeps an item's `tags` only as far as `completionItem.tagSupport.valueSet` lists them. `detail` is unchanged either way. Column-name items (`tableColumns:` and the like) carry no Deprecated tag |
| `MemberCompletionHandler.js` | (routed from completion) | Members after a dot and `.create({})` keys, of the class `NameResolver.membersAt` names; a guessed list says so in each item's documentation. Requires/imports, same `labelDetails` shaping. **Auto-require** (`completion.autoRequires`): `this.<Capital>` also offers registered classes the model does not require yet, inserting the short name with an `additionalTextEdits` entry that adds the id to that model's `requires:` — sorted place and the array's own quote/indent when it exists, a new `requires: [ … ]` after the last package/name/extends/refines/implements entry when it doesn't. Positions come from the grammar's `requiresEntry`/`headEntry` harvest inside the model's significant-call span, minus any record inside a comment (`FileClassifier.commentSpans` — the grammar parses a commented-out `foam.CLASS` like a live one), and no edit is written inside a comment. With two `requires:` keys the edit goes into the last, the one JS keeps. A class already required, or whose short name the model already uses, is not offered; nor is anything when no safe edit exists. The list is `isIncomplete` while the flag is on, so it re-asks as the partial grows. A model that has a `requires:` the grammar harvest never reached (it stops at the first value it cannot parse, e.g. a call in `axioms: [ foam.pattern.Faceted.create() ]`) gets no offer, since writing a second `requires:` key would lose the new require. Java-only classes (`flags: ['java']`) are offered only in a Java-only model. Inserted line breaks copy the ending of the line they are written next to (CRLF-aware, per line, so a mixed file stays consistent locally). Property items (`this.`, a typed variable's members, `.create({})` keys) whose property is declared `deprecated:` carry `tags: [1]` (CompletionItemTag.Deprecated, struck through) via `tagDeprecated_` → `FoamIndex.getDeprecation`; `toLSPItems` drops the tag for a client without `tagSupport` |
| `HoverHandler.js` | `textDocument/hover` | Class docs, method signatures, property types, create info. A property's type carries its `of:` target — `` `Enum<ButtonStyle>` `` — except the primitive `of:` an array class already implies (`StringArray of: 'String'`). A class or property declared `deprecated:` gets a `**Deprecated.** <marker text>` line (`FoamIndex.deprecationLine`; the property one is in `FoamIndex.getPropertyDoc`, so every property hover path and `foam/byName` carry it). A property that needs a permission gets a `**Needs permission.**` line the same way (`FoamIndex.permissionLine`). Names come from `NameResolver`: an unsure name says nothing, or says it is a guess (`this` not fixed, a short name of `requires:`, a view builder chain). Hovers `.java` files too |
| `DefinitionHandler.js` | `textDocument/definition` | A position in a `.js` file or in Java (`javaCode`, `.java`) answers from its binder, only when sure; class ids, journals and the rest from the file index |
| `DiagnosticsHandler.js` | `textDocument/{publishDiagnostics,diagnostic}` | Push + pull diagnostic models. `tags` / `relatedInformation` only when the client declared them — see "Diagnostic tags and related locations" |
| `JavaBlockValidator.js` | (called by Diagnostics) | Java import validation, getter/setter validation via model fields |
| `TypingChecker.js` | (called by Diagnostics and CodeAction) | Typing style rules, gated by `diagnostics.typing`: `typing-property-no-class`, `typing-untyped-args`, `typing-import-no-type`, `typing-dao-import-no-of` (WARNING, on the member's name). Reads the model as written (only what the file declares), and asks the live class where FOAM fills a type in: a property with no class that overrides a parent's gets the parent's class; a method override inherits the parent's `args`. For a class this process did not load (a test class) it asks what the model extends and implements. `check(m, text)` returns each finding with its fixes, so the warning and the quick fix are one answer: `class: 'Float'/'String'/'Boolean'/'Array'` from a property's literal `value:`, one fix and preferred; for a whole number `Int`, `Long` and `Float`, three fixes, none preferred (FOAM gives no class a plain `Property`, and `Int` truncates, so no auto fix may pick it), and the lint text names all three and how to pick (`NUMBER_FIX`); no fix when the value does not say. The gate is explicit, not `featureOn_`: a bare handler (no config) gets no typing warnings. Over a 1144-file app it agrees with FTypechecks' own report on every finding in a loaded class, minus 4 FOAM-added members the plugin flagged wrongly |
| `SymbolHandler.js` | `textDocument/documentSymbol` | Document outline via model objects. `range` is the whole definition (the `foam.CLASS({...})` call, a property's `{...}` or `'name'`, a method's `function ... {}`), `selectionRange` just the name inside it, both from `collectModelExtents`. A member the grammar could not reach keeps the old zero-width point at its name |
| `InlayHintHandler.js` | `textDocument/inlayHint` | `×N refinements` after a class name (`FoamIndex.getRefinements`, other files only), `: Type` after a property with no `class:` (the registry's resolved axiom; plain `Property` skipped), `overrides Parent` after a property a superclass declares (the parent axiom's `sourceCls_`), `🔒 read, write` after a property whose permission flag is set elsewhere and not written on this declaration (`FoamIndex.getPermissions`; tooltip names each permission and the class that sets the flag). Type hints are kind 1 (Type); the other two carry no kind. Only hints inside the requested range; none on `.jrl`. Gated by `inlayHints` |
| `WorkspaceAnalyzer.js` | `foam/analyzeWorkspace` | Full codebase scan |
| `SemanticTokenHandler.js` | `textDocument/semanticTokens/full` | A token for each member after a dot and each variable whose class the `Binder` knows, and for every word of Java from `JavaBinder.spans`. u2 builder calls (`semanticTokens.u2`) are method tokens whose modifier names the intent, so a theme can colour `start()`/`end()` as one pair: `u2Pair` (start/end), `u2Content` (add/tag), `u2Styling` (addClass/enableClass/style/attrs), `u2Reactive` (dynamic). The calls come from `FoamClassGrammar.collectU2Calls`; a plain method token on the same span (`this.start` on an Element subclass) gives way to the u2 one. The modifier list `TOKEN_MODIFIERS` is the legend `server.js` advertises, and VS Code maps each `method.<modifier>` to a TextMate scope for default colours (`semanticTokenScopes` in `editors/vscode/package.json`). A matching call on something that is not an Element (`new Set().add(x)`) is marked too: the grammar sees the call, not the receiver's type. A `this.<property>` token whose property needs a permission carries the `permissioned` modifier (`semanticTokens.permissions`; `FoamIndex.isPermissioned`), which VS Code maps to `markup.underline` |
| `ReferencesHandler.js` | `textDocument/references` | Subclasses, implementors, requires, of-users + JS/Java/string/journal usages |
| `SignatureHelpHandler.js` | `textDocument/signatureHelp` | Method parameter hints inside `(...)`, for the method `NameResolver` names; none for an unknown receiver |
| `FoldingRangeHandler.js` | `textDocument/foldingRange` | Folds `properties:`/`methods:`/`requires:`/etc. arrays |
| `CodeActionHandler.js` | `textDocument/codeAction` | Quick-fixes: "Did you mean X?", single-quote conversion, raw-color → $token, wrong-Java-package, deprecated css `^` → `<<`, i18n extract/translate |
| `I18nHandler.js` | (called by Diagnostics/CodeAction/server.js custom methods) | i18n edit building (extract, messageMap), missing-language scan, translate-command execution |
| `WorkspaceSymbolHandler.js` | `workspace/symbol` | Class + property + method search with ranking, cap 500 |
| `RenameHandler.js` | `textDocument/{prepareRename,rename}` | Rename a class id in every `.js` file the poms name (open buffers read in place of the disk), the class's `package:`/`name:`, `this.Short` where a model requires it unaliased or inherits that, and the short name in the Java code, `args` and `type` of models that import it. Null when the declaration cannot be edited, the class has no package, or the new name is no class id, is taken, or is another class in a file that uses the old one. Journals and hand-written `.java` files are left |
| `JrlHandler.js` | (custom hover + tokens for `.jrl`) | JRL class-ref resolution, embedded block tokens, cross-reference go-to-definition (daoKey → services.jrl CSpec, Reference values → journal entry, class ids inside serviceScript/client strings). A key naming a property declared `deprecated:` gets a `deprecated-property` HINT (see "Diagnostic tags and related locations"), a `**Deprecated.**` hover line, and `tags: [1]` on its completion item; `completionItemSupport` and `clientDiagnosticCaps` are wired from `initialize` like the other handlers, and the pull lane passes its own caps to `handleDiagnostics(text, uri, caps)`. Row-shape diagnostics read rows the way the server will — see "Journal rows as FOAM reads them" |
| `DocumentHighlightHandler.js` | `textDocument/documentHighlight` | Highlight all occurrences of identifier under cursor |
| `TypeHierarchyHandler.js` | `textDocument/prepareTypeHierarchy` + `typeHierarchy/{supertypes,subtypes}` | Inheritance tree for any class, interface implementors and the classes of hand-written `.java` files included |
| `ImplementationHandler.js` | `textDocument/implementation` | Classes that name a FOAM interface in `implements:` (or direct subclasses of a class), those of hand-written `.java` files included; not their subclasses. `locationsForClassId` answers `foam/byName` too |
| `TypeDefinitionHandler.js` | `textDocument/typeDefinition` | For a property usage, jump to the property's class (e.g. `foam.lang.Long`), of the class `NameResolver` names; for a variable, to its class |
| `CallHierarchyHandler.js` | `textDocument/prepareCallHierarchy` + `callHierarchy/{incomingCalls,outgoingCalls}` | Who calls / who's called for any FOAM method |
| `PomValidator.js` | `foam/validatePoms` (+ called by Diagnostics on pom.js files) | Orphan files, missing POM entries, duplicate registrations; `validateEntries(text, pomPath)` adds entry-level checks — whitespace in name/flags values (`pom-name-whitespace`/`pom-flag-whitespace` ERROR), unknown flag tokens (`pom-flag-unknown` WARNING, vocabulary drifts), entries pointing at missing files (`pom-file-missing` ERROR). Positions come from the grammar harvest (`pomFileName`/`pomJavaFileName`/`pomFlagValue` kinds), never regex; `validate()` rolls them up as `entryIssues`. An OPEN pom is re-pushed on EVERY save (`reindexFile`), not gated on the affected-class set the class lane uses: `pom-file-missing` resolves each entry against disk, so the save that clears one is the save creating a file the pom names — a file whose class the pom's axiom state knows nothing about |
| `CodeLensHandler.js` | `textDocument/codeLens` | Two independent, feature-toggled lenses: `codeLens.i18n` (missing-translation counts, delegates to `I18nHandler.scanMissingLanguages` — so it inherits that entry point's `translationReady` gate AND its test/demo/mock URI exemption; also requires `hints.i18nMissingLanguage`, since clicking translates) and `codeLens.hierarchy` (subclass counts, informational — anchored on the advertised no-op command `foam.lens.info`; a click is answered with null). Both bail on a multi-model file. |
| `DocumentColorHandler.js` | `textDocument/{documentColor,colorPresentation}` | Swatches for `$token`s and raw colour values inside `css:` blocks. Block spans come from the grammar's `cssBlock` records (`FoamClassGrammar.collectCssBlocks`), not `text.indexOf(model.css)`; tokens resolve through `CSSTokenResolver.resolveTokenValue` against the class whose `css:` block uses them (Tabs and SegmentedTabs both declare `tabActiveColor`, with different values), and a token that does not resolve to a colour gets no swatch. A raw literal counts only on the value side of a declaration and outside `url(...)` and quoted strings, so `#add` selectors, `url(#abc)` and `content: '#fff'` get no swatch. Raw literals are offered back as hex, rgb and hsl, with the author's current form first. `colorPresentation` on a `$token` answers the token's own text, so picking a colour never rewrites a token into a literal |
| `DocumentLinkHandler.js` | `textDocument/documentLink` | Clickable class ids, target `file://<class file>#L<declaration line>`. Model files: the grammar's `classRef` + `instClassRef` records, kept only when the span is a WHOLE quoted string (a requires rename, `'foam.u2.DetailView as DV'`, counts: the alias sits between id and quote) — the grammar records a registered prefix before it checks the closing quote, so `'foam.u2.ViewXYZ'` leaves a `foam.u2.View` record that would link the wrong class. Journals: `FoamIndex.scanJrlClassRefs` (the semantic-token refs) plus `JrlGrammar` string refs that name a registered class, deduped by span. The `JrlGrammar` pass is skipped (and logged) above `maxJrlGrammarSize` (1 MB, the `JournalEntryIndex.maxFileSize` line): on a 4.6 MB data journal it cost ~5.5 s per request; the scan-only path takes ~120 ms. The grammar instance is JrlHandler's, so both share one parse cache. No file on record, no link |
| `JournalValuesHandler.js` | `foam/journalValues` (custom request; MCP `foam_journal_values`) | The effective value of one property per journal row, SET or DEFAULT, read as the server replays the file: short names read as full names, rows of one id merge as `mergeFObject` does, the id comes from the class (`IDAlias`, `MultiPartID`), triple-quoted values keep their text. Rows it cannot answer for are listed: no class, class not registered, no such property, entries that do not evaluate |
| `LintHandler.js` | `foam/lint` (custom request; also MCP `foam_lint`, `lint-cli.js`) | Registration checks across files: `pom-membership` (delegates to `PomValidator`), `rule-group`, `strategy-ref`; and two per-file checks run only when named (`lintChecks.OPT_IN`): `typing` (`TypingChecker`) and `journal-rows` (`JrlHandler`'s `jrl-*` diagnostics), which in a `paths` run read only the given files, and leave out the files of the foam3 a project builds with. 18 s for both over a 1144-file app, boot included. Findings are `{ check, severity: 'error'\|'warn', path, line, message, fix? }`, line = where the jrl entry starts (`JrlLoader.loadStringWithLines`); `scope: 'paths'` keeps findings in the given files plus every finding of a check whose input file (`CHECK_INPUTS`) is among them, so a renamed group reports the `rules.jrl` files still naming it. One workspace walk per `lint()` for all the journals the selected checks read. No `featureConfig` — it runs only when asked; VS Code's `foam.lint.*` settings gate the client side. Suppression marker: `foam-lint-ignore: strategy-ref` |
| `ScaffoldHandler.js` | `workspace/executeCommand` `foam.scaffold.newClass` | Builds a `WorkspaceEdit` (new class file + pom.js `files:` append) from `{ dir, name }`. Nothing written to disk server-side — the client applies the edit. No `featureConfig` — the command only runs when explicitly invoked. Containment: `wsRoot` and the target dir are both `fs.realpathSync`'d before comparison (a lexical compare let `ln -s / <ws>/escape` target `/etc`), and with `requireWsRoot` set and no `rootUri` from the client it refuses outright rather than inheriting `process.cwd()`. The derived package is validated as a dotted identifier path — a folder named `it's` is refused, not emitted into `package: '…'`. |

### Workspace usage indexes
`FoamIndex` lazy-builds four byTarget maps on first request:

| Method | Returns | Source |
|---|---|---|
| `getJsUsages(classId)` | classes whose JS code references the class: `this.<Short>` via requires, `.create()` receivers, `.tag(X, {})` args, `{ class: 'dotted.Id' }` spec strings | Grammar `collectAxiomPositions` per source file (memberRef / instCreateReceiver / instTagClass / instClassRef); registry `fn.toString()` scan only for file-less (runtime-registered) classes |
| `getJavaUsages(classId)` | classes whose javaCode / javaPostSet / etc. reference the type | Same axiom walk, `javaImports` resolves short→full |
| `getStringUsages(name)` | classes importing the name + Producer classes exporting it + services.jrl CSpec entries | `cls.getOwnAxiomsByClass(foam.lang.Import/Export)` + `loadStringWithLines()` over `getServiceJournalFiles()` — the same list the service lookup resolves against |
| `getJrlUsages(classId)` | journal rows referencing the class: `"class"` / `"of"` values, and dotted ids inside embedded blocks (`serviceScript`, `javaCode`, client JSON) | `scanJrlClassRefs` over every `*.jrl` under the workspace root, registry-filtered so an unregistered dotted word is not a reference; embedded text is scanned, never evaluated |
| `getJavaOnlyClasses()` | Classes of the hand-written `.java` files (the poms' `javaFiles:` and every one under `src/`), member classes included, that no model declares, with file and line. `resolveSymbol()` puts them after the loaded classes of a short name (`javaOnly` lists them when no loaded class has the name, and `foam/byName` then answers the implementation and type hierarchy only for a name one of them has) and `searchSymbols()` adds them to every search | `lib/javaTypes.js` per file, kept in `javaTypesCache_` by mtime and size and checked on each call |
| `declarations_()` | What the `.js` files under `src/`, and those a pom lists, declare: the classes FOAM did not load (test, node and swift builds, files no pom lists), relationships and the classes made from an interface. Type hierarchy, implementation, definition, hover and symbol search answer for them from here (`declaredClass()`, `getSuperIds()`, `getDirectSubtypes()`, `World.member()`). A class that is not loaded has no call hierarchy or permissions | `lib/read/declarations.js`, parsed on the first question the registry cannot answer (about 2 s of CPU for 6000 files, 10 s or more where opening a file is slow); `reindexPath` reads a saved file again, `refreshDeclarations` the files changed with no save (each daemon client) |
| `getJavaOnlySupertypeRefs(classId)` | `extends` / `implements` spans naming the class in hand-written `.java` files (a pom's `javaFiles:`), member classes included | The same `javaTypesCache_` as `getJavaOnlyClasses()`, checked on every call, so a `.java` edit shows without a reindex; the names are resolved again after such an edit and after a class save |
| `getDirectSubtypes(classId)` | Direct subclasses, and an interface's implementors, models first, then the classes only a `.java` file declares; each once, with file, line and `via` (`extends` or `implements`). The type hierarchy, implementation and the subclass lens read it | `getSubclasses` + `getImplementors` + `declarations_` + `getJavaOnlySupertypeRefs` |
| `getMemberUsages(classId, memberName)` | per-class `this.X` usages of an own / inherited property or method | Reuses `scanFunctions_` axiom walk |

The class-keyed indexes share one invalidation hook (`invalidateSymbolIndex_`)
so the LSP's reindexFile on save keeps them coherent. The jrl usage index keys
off journal text rather than the class registry, so it carries its own
(`invalidateJrlUsageIndex`) — see the journal section below for the save path
that drops all of them together.

`getSubclasses`, `getImplementors`, `getRequirers` and `getOfUsers` read four
reverse maps that `reverseMaps_` builds in one pass over the registry. Their
keys are full ids (`fullIdOf()`): the foam.lang files write `extends: 'Property'`.
`invalidate` and `invalidateAll` drop them, so code that calls `foam.CLASS`
itself after they were built (a test) has to call `invalidate`.
Hand-written `.java` methods (`getJavaMethods`) are kept per file in
`javaMethodCache_` and parsed again when its mtime or size changes.

### VS Code Extension
| File | Purpose |
|---|---|
| `extension.ts` | Spawns LSP server, registers commands, auto-analyzes on startup |
| `FoamTreeProvider.ts` | Sidebar tree view (analysis, files, patterns, flags) |
| `FoamAnalysisRunner.ts` | Sends workspace analysis request, handles progress |
| `FoamLintRunner.ts` | Sends `foam/lint`, paints the `foam-lint` diagnostic collection, re-lints after `.js`/`.jrl` saves |
| `lintModel.ts` | Pure lint model (scope filter, grouping, finding → diagnostic, counts) — imports nothing from `vscode`, so the `vscodeLint` test category runs it in plain node |
| `syntaxes/foam-js.tmLanguage.json` | TextMate injection into `source.js`: Java and CSS regions for `javaCode:`-style and `css:` template strings, class-id keys, `foam.<X>(` calls. The `css:` region is named `meta.foam.css-block.js` and its content is read by `source.css` |
| `syntaxes/foam-css.tmLanguage.json` | FOAM-only CSS syntax, injected into the `meta.foam.css-block.js` region; one rule today, `self-class-selector`: `<<` / `^` with its suffix (`<<popup-title`) opens a `meta.selector.css` that `source.css#selector-innards` reads on. `source.css` knows neither shorthand, so before this `<<x:hover` was plain text. Being an injection, it also reaches a shorthand inside a selector `source.css` opened (`.x <<y`, `:not(<<y)`); comments, strings, values and attribute selectors (`[class^=x]`) are excluded. No tokenizer in the test suite (vscode-textmate is not a dependency); `editorFeatures` checks the files' wiring and runs the rule's patterns. Zed reads `css:` through the external `foam_css` tree-sitter grammar (`editors/zed-foam3/extension.toml`), whose `foam_class_selector` token is a separate copy of this pattern |

## FOAM Concepts for AI Agents

### Class Registry
- `foam.__context__.__cache__` — ALL registered classes (including lazy factories)
- `foam.USED` / `foam.UNUSED` — classes tracked after EndBoot.js (NOT bootstrap classes)
- `foam.maybeLookup(id)` — resolves a class, returns null if not found
- `foam.isRegistered(id)` — checks if class ID exists in cache
- `cls.getAxiomsByClass(foam.lang.Property)` — ALL properties including inherited
- `cls.getOwnAxiomsByClass(foam.lang.Property)` — only properties on this class

### Eval-Intercept Pattern
`FileModelCache.parseFileModels(text)` captures model objects by:
1. Creating a context with overridden `foam.CLASS`, `foam.ENUM`, `foam.INTERFACE`, `foam.RELATIONSHIP`
2. Each override pushes the raw JS object into an array
3. `eval(text)` with this context — JS executes the file, calls our overrides
4. SyntaxError fallback: bracket-matching extracts individual blocks, evals each separately
5. Returns array of raw model objects with all fields: `package`, `name`, `extends`, `requires`, `properties`, `javaImports`, etc.

### Model positions: one scan, never a second regex

A file's models are located by `FileClassifier.significantCalls(text)` — every
`foam.<X>(` written outside comments and string literals, with its offset and
line. Two things read it:

- `FileModelCache` sets each model's `sourceLine_` from it (where the model STARTS).
- `DiagnosticsHandler.validateExpressions_` takes the next call's offset as
  where the model ENDS.

A third reads it too: `FileModelCache`'s SyntaxError fallback, which
bracket-matches and evals one block at a time when the file does not parse.

**Known issue — `sourceLine_` pairing.** On the normal (eval) path
`parseFileModels` gives the k-th EVALUATED model the line of the k-th
significant call. A call that never runs at load time (a `foam.CLASS` inside
a method, `src/foam/dao/Relationship.js:329`) or runs more than once
(`[...].forEach(M => foam.CLASS(...))`) breaks the pairing for every later
model, so `getModelAt` can answer a neighbouring model. Not fixed yet;
`MemberCompletionHandler.modelMatchesLayout_` guards auto-require against it
(offers nothing when the counts or the call line disagree).

All three used to run their own `foam\.[A-Z]...\(` regex over the source, and a
regex cannot tell a real call from one written in a doc comment or a test
fixture string. `src/foam/lang/Proxy.js` has 4 real calls and 6 regex matches;
`Enum.js` has 6 and 9. The failure was silent in the worst way: a model whose
text was cut short at a comment simply stopped being validated, so a genuinely
wrong `expression:` argument produced no diagnostic at all rather than a
degraded one.

Two details worth keeping straight:

- A model's start offset is the start of its CALL, not of its line. Taking the
  line start made an indented `foam.CLASS(` match as its own next model, and the
  model's text became the indentation — 93 files under `src/` have their first
  foam call at a column other than 0.
- The fallback path sets `sourceLine_` from the call it is evaluating
  (`evalState.forcedLine`), not from a running count. A block that fails to eval
  must not shift the line of the next one.

If you need to know where something is in a model file, ask this scan. Adding
another regex re-opens the same hole.

### Refinements declare members, and they live in another file

A refined class keeps its OWN file as its definition site — `fileIndex_` only
falls back to a refining file when nothing else claims the id. So a member that
only a refinement declares has no entry in the class's own position map, and
`getSymbolPosition` used to fall back to the class's declaration line: every one
of them landed at the top of the wrong file.

`refinementIndex_` (built next to `fileIndex_`) maps a refined class id to every
file refining it, each with the refining model's own `[line, endLine)` range.
`refinementMemberPosition_` walks those files' position maps and accepts a hit
only inside the range. Two things make the range necessary:

- A refinement usually shares a file with the class that motivated it, and both
  can declare the same member name.
- `collectAxiomPositions` keeps ONE record per name per file for
  single-occurrence kinds. `FromCsvRefines.js` declares `fromCSV` six times, for
  six classes. The record now carries `also` — the later sightings — so a caller
  that knows which model it means can pick. Readers wanting just a position see
  the same first record as before.

A refinement's `name:` is optional; the index's name guard runs AFTER the
`refines` branch for that reason.

`getSymbolPosition` returns a `uri` along with the line, and that uri is
authoritative — a member's declaration is not always in its class's file. Every
caller must use it. `WorkspaceSymbolHandler` and `CallHierarchyHandler` used to
keep the class's own path and take only the line, which put a line number in a
file that had no such line: 34 workspace symbols pointed past the end of the
file they named, 21 of them through the Java path long before refinements were
indexed. `DefinitionHandler.buildLocationAtProperty` takes the class id for the
same reason — when the class's own file does not declare the property, it asks
the index instead of landing on line 0.

`getRefinements(classId)` hands out a copy of those rows (one per refining
model) — the inlay hint's refinement count. Every index pass over a file drops
that file's rows first (`dropRefinementsFrom_`, driven by the reverse map
`refinedBy_`); rows used to be appended on every save, so two saves of a
refining file counted its refinement three times. The drop is unconditional:
gating it on `pathIndex_` missed a file whose only models are nameless
refinements, which never gets a `pathIndex_` row.

A built class is a copy of its parent, and registering it again drops what
`refines` blocks and relationships added. So `reregisterModels` (a save, and a
daemon connect) rebuilds the saved classes' subclasses and implementors and
the classes with a property of their type, transitively, drops a class the file
renamed or removed, and applies their refinements and relationships again
(`rebuildDependents_`). The models come from FOAM's own tables and from
`registeredModels_`, which keeps the last model of a class FOAM refused to
build: FOAM keeps none. Such a class stays listed under its parent
(`getSubclasses`) and is tried again at each save. A file is read only for a
refinement no table holds (two share one id) and for a class refused before the
index looked. `foam.lang`, the LSP's own classes and what they extend are never
rebuilt (`lspRuns_`), since the server runs on them. A save of `foam.u2.View`
(294 subclasses) takes about 55 ms (5 ms before) on an idle machine, and the
next reverse lookup, which builds them all, about 155 ms (10 ms before).

Known gap: a `foam.RELATIONSHIP` edited in its own file is not followed until
restart, since FOAM records no file for the ends it installed.

Known gap (predates this): deleting or renaming a refining file leaves its rows
behind until restart. Nothing re-indexes a path that no longer exists — the
server has no `workspace/didChangeWatchedFiles` handler.

Cost: a lookup that misses parses each refining file once, mtime-cached.
`foam.lang.Property` is the worst case in this repo at 26 refining files —
181ms cold, 0ms warm, 0.11ms per warm hit.

Known residue (not this machinery): members whose refining file never reaches
the grammar's whole-file parse. Concentrated in `Element2.js`,
`java/refinements.js`, `u2/view/TableCellFormatter.js` and
`swift/refines/Method.js`.

### Services are symbols too

A registered service (`services.jrl` CSpec row) is not an axiom of any class, so
the class walk that builds `symbolIndex_` cannot see one. `localUserDAO` returned
no symbol at all while `src/foam/core/auth/services.jrl:409` registered it.
`pushServiceSymbols_` appends them as kind 13 (Variable — a name in the context,
not a type), each carrying its own file and line because there is no class to
resolve a position from. `searchSymbols` passes that `line` through and
`WorkspaceSymbolHandler` prefers it when present. One row per registration: a
name in several journals is several symbols (the string-usage dedupe key
includes `file` for these class-less records), which touches 9 of 346 names in
this repo and 32 of 786 in an app workspace with 11 deployment targets.

Two things had to be true first:

- `JrlLoader` had to return anything at all (see its row above).
- A CSpec's identity is its `name`, not its `id`. The index required `id` and
  skipped every row in the repo. `cspecRecords` went 0 → 272, and 190 of those
  names had no other record anywhere in the string-usage index.

Cost: `buildStringUsageIndex_` 294ms → 370ms, one-time and lazy.

`DefinitionHandler` gained the mirror of `JrlHandler`'s service rule: the value
of a **service key** — `CursorAnalyzer.getEnclosingKey()` must name one of
`SERVICE_KEY_NAMES` — whose whole content is a registered service jumps to the
row registering it. Schema-blind on purpose (nothing in a model declares that
`daoKey` points at a journal), and the key is what bounds it: the lookup alone
does not, since `file` and `blobStore` are registered services that also occur
as ordinary string values across the tree. It runs after every schema-driven
branch has declined. `SERVICE_KEY_NAMES` lives on `JournalEntryIndex` so the two
handlers share one copy of the convention.

Journal discovery has two answers, on purpose:

- **Services** (`getServiceLocations`, and the CSpec records behind service
  symbols) read `FoamIndex.getServiceJournalFiles()`: every `services.jrl` the
  workspace walk (`findWorkspaceJrlFiles_`, rooted at `process.cwd()`) reaches,
  unioned with the `services.jrl` in each `getJournalDirs()` directory so a pom
  location outside the root is not lost. Per-target deployment journals live in
  directories with no pom and no class file, which is why the directory answer
  alone saw 22 of 78 `services.jrl` here and resolved 36 of 80 `daoKey` values;
  the walk sees all 78 and resolves 77. Results rank nearest the asking file
  first, and inside one journal the LAST registration first.
- **Entries** (`getEntryLocations`, a Reference property naming a journal row)
  read `JournalEntryIndex.findJournalFiles_`, which asks `getJournalDirs()` —
  pom locations ∪ indexed-source directories (110 journals here against the
  walk's 367; the 257 extra are directories carrying neither, 39 of them under
  `deployment/`, 196 under `src/`). Kept narrow because seed journals are copied
  per deployment target: widening resolves one id to the same row in every
  target, a longer answer, not a better one.

Both readers of the services list take the same method, so the row F12 lands on
and the symbol Go to Symbol returns cannot disagree — they did when the index
built its own list from `getJournalDirs()`.

A `.jrl` save invalidates three indexes, gathered in the `didSave` case behind
`isJrlFile`: `journalEntryIndex.invalidate()`, `index.invalidateSymbolIndex_()`
and `index.invalidateJrlUsageIndex(uri)`. `reindexFile` reaches none of them on
a journal save, since it invalidates only for a file that classifies as a class.

A class or pom save also calls `index.reindexPath(path)`: the class→file map
(`fileIndex_`) is built from the POMs once at boot, so without it a file or
pom entry added after boot is invisible to `getFilePath`, `foam/byName` and
`workspace/symbol` until a restart. A saved pom re-indexes every file it
names whose flags or owning pom moved; a saved class file keeps its existing
entry's flags and pom, or takes the nearest `pom.js` up the tree with the `js`
flag when no entry names it yet. It takes the classifier's `kind` rather than
re-deriving it, since four poms here are not named `pom.js`. `pathIndex_` (a
path→row map written beside every `fileIndex_` row, dropped at the top of each
`indexFileClasses_` pass so the newest row answers) serves the "is this already
indexed" question the skip asks, so a save of a 1500-entry pom costs one eval
rather than 1500 file reads. `splitFlags_` takes the array form too: a loaded
pom hands its entry flags over as `['js','java']`, and stringifying that made
one flag named `js,java` that matched no active flag.

### Interfaces
- FOAM interfaces (`foam.INTERFACE`) define properties/methods
- Implementing classes get interface properties ONLY if explicitly declared in JS
- Some interface properties are Java-only (added by Java code generation)
- Handlers check `model.implements` array to resolve interface properties

### Refinements
- `refines: 'target.Class'` modifies an existing class, doesn't create a new one
- A file can have multiple `refines:` blocks — eval-intercept captures ALL of them
- Refinements are in `foam.USED` with `m.refines` set

### Flags
- `foam.flags` controls which files are loaded: `{ js, java, web, test, node, swift, debug }`
- POM file entries have `flags: "js|java"` or `flags: "js&test|java&test"`
- Test/swift/node classes aren't loaded by default but ARE in the file index
- File index stores per-class flag metadata for filtering

### A fallback leaves a trace

Anything that catches an error and falls back calls
`require('./logError').logLspError(context, err)` on the way. The reason is
diagnosis, not tidiness: a silent catch makes a broken index and a class
nobody references produce the same answer, an empty list, and no editor shows
the difference. `context` names the operation and its subject
(`'getStringUsages for ' + classId`), so the trace says which file or class
dropped out. The `bareCatch` test category counts the empty catches in
`src/`, `bin/`, `lib/` and `editors/` and fails when the count grows past its
baseline (`node <FOAM-LSP>/test/run.js bareCatch`); a file opts out with a
`// foam-lint-ignore: bare-catch` line of its own saying why.

The same rule shapes the counters: `WorkspaceAnalyzer` reports a file it could
not analyze as `filesFailed` rather than counting it scanned, and a failed
grammar parse retries instead of caching a null position map, since a cached
null is a permanent silent empty.

Reference rows all push through `ReferencesHandler.locationSink_()`, which
dedups by position. The guard sits in the sink rather than at each call site,
so a collector added later cannot reintroduce duplicate rows.

### Property Types
- All subclasses of `foam.lang.Property` (76 types: String, Long, FObjectProperty, etc.)
- Discovered dynamically via `PropertyClass.isSubClass(cls)`
- Includes custom types from the project

## Testing
```bash
# Quick test (all categories):
cd <foam3 or app root> && node <FOAM-LSP>/test/run.js

# The same in N processes with one summary, foamTests included (CI uses 4).
# A new group needs no entry in test/parallel.js, only a slow one.
node <FOAM-LSP>/test/run.js --jobs=4

# One category (see test/run.js CATEGORIES for the full list —
# foamIndex, grammar, utilities, completion, hover, diagnostics, i18n,
# navigation, java, jrl, lint, vscodeLint, bareCatch, editorFeatures, typeHierarchy, usageIndex,
# callHierarchy, pomValidation, pomNavigation, mcp, typing, ftypechecks, infer, inferServer):
node <FOAM-LSP>/test/run.js i18n

# A run reads the checkout's sources from one file (lib/textStore.js), in every
# process it starts; a file changed since is read from disk. To read them all
# from disk: FOAM_LSP_NO_CACHE=1

# FOAM-model tests (src/test, opt-in, run alone):
node <FOAM-LSP>/test/run.js foamTests
```
The `i18n` category is async (mock HTTP providers, timeouts, TTL waits) —
`test/run.js` awaits its exported `done` promise before tallying.

Each run has its own temp folder (`TMPDIR`, removed at the end), so two runs at
once do not share files. The watchdog stops a run only when no test has finished
for 240s, and one wait in a test may take `h.WAIT_MS` (150s).

## Common Patterns for Modifications

### Adding a new LSP feature
1. Add handler method in appropriate handler file
2. Add capability in `server.js` initialize response
3. Add dispatch case in `server.js` handleMessage switch
4. Add the test to its category in `test/<category>.js`
5. If VS Code-specific, update `extension.ts` and `package.json`

### Adding a new diagnostic check
1. Add check in `DiagnosticsHandler.validateModel_()`
2. Read model fields directly (e.g., `model.extends`, `model.properties`)
3. Use `this.classKnown_(id)` to check class existence: any declared class, loaded or not. Before reporting a member as missing, ask `index.membersUnknown(classId, model)`
4. Use `this.findInText_()` + `this.addDiag_()` for position-aware diagnostics
5. Add test case in tools test

### Diagnostic tags and related locations
`Diagnostic` carries `tags` (`UNNECESSARY` 1 = faded, `DEPRECATED` 2 = struck
through) and `relatedInformation` (`[{ location, message }]`); pass them as
`addDiag_`'s last argument, `{ tags, relatedInformation }`. `toLSP(caps)` puts
them on the wire only as far as the client declared in
`textDocument.publishDiagnostics` at `initialize` — tags filtered to
`tagSupport.valueSet`, related info only for `relatedInformation: true`.
`server.js` hands that object to both diagnostics handlers (its own and the
workspace analyzer's) as `clientDiagnosticCaps`. The pull lane passes its own
caps to `handle(text, uri, caps)`: each field `textDocument.diagnostic`
declares wins, an undeclared one falls back to `publishDiagnostics`. A
bare handler (tests, other tooling) has none and sends neither. The MCP
client declares `relatedInformation: false` and no `tagSupport`, so agents
see neither.

| Code / message | tags | relatedInformation |
|---|---|---|
| `Unused CSS class '^x'` | UNNECESSARY | — |
| `deprecated-class` (HINT) — any class reference the grammar sees (extends/requires/of/implements/class:) to a class whose source model has `deprecated:` | DEPRECATED | the class declaration |
| `deprecated-property` (HINT) — a key of `X.create({…})` / `.tag(this.X, {…})` naming a property declared `deprecated:` on X or an ancestor | DEPRECATED | the property declaration |
| `deprecated-property` (HINT, `JrlHandler`) — a journal row key (`"wizardView": …`, bare `wizardView: …`, nested objects with their own `class` included) naming such a property | DEPRECATED | — |
| `'V' is not a valid <Enum> value` | — | the enum declaration |

`deprecated:` is an author convention, not a Model property — the registry
drops it (`foam.u2.DetailView`'s `model_.deprecated` is undefined), so
`FoamIndex.getDeprecation(classId, opt_propName)` re-reads the class's source
file with `FileModelCache.parseFileModels` (`rawModelOf_`), mtime-cached; a
file whose text lacks the word `deprecated` is cached as markerless without
being evaluated. So a property's OWNER is found in the registry
(`cls.model_.properties` up the extends chain) and only that owner's file is
read — a subclass re-declaring an ancestor's deprecated property owns it and
gets no hint. Diagnostics, completion tags and hover all ask this one method.
`true` and a string (`'Use X instead.'`, appended to the message) both count.
No `codeDescription`: foam3 has no per-code documentation URL to point at.

Only the marker counts. A property deprecated in prose alone — `Menu.authenticate`
(`foam3 src/foam/core/menu/Menu.js:141-158`, "now legacy … proxied to
authorizationStatus"), `CronSchedule`'s `documentation: 'deprecated, replaced by
hours'` — gets no signifier until its model says `deprecated: 'Use X.'`.

The journal check costs nothing on a journal with no deprecated key: the
`JrlGrammar` key harvest (which places the HINT) runs only after the evaluated
entries named one, lookups are memoized per class + property for the run, and
journals over `JrlHandler.maxJrlGrammarSize` (1 MB) are skipped.

### Permission flags
A property opts into permission checks with `readPermissionRequired`,
`writePermissionRequired`, `updatePermissionRequired` (foam3
`src/foam/lang/Property.js`) or `columnPermissionRequired` (refined onto
Property by `src/foam/u2/table/UnstyledTableView.js`). Unlike `deprecated:`
these are real Property properties, so the registry keeps them, and a
re-declaration in a subclass keeps the parent's values
(`Property.createChildProperty_` clones the parent axiom). The axiom is the
answer; no source file is read.

`FoamIndex.getPermissions(classId, prop)` returns
`[{ access, flag, permissions, from }]`. The names are a class's short name
and the property name, lowercased: read is `x.ro.p` or `x.rw.p`, write and
update are `x.rw.p`, column is `x.column.p`. Which class `x` is depends on the
check: the object's class for find, select and the detail view
(`PermissionedPropertyDAO`, `Element2`'s controller-mode slot), the declaring
class for predicates (`AbstractPropertyInfo.authorize`), the table's `of` for
columns and filters (`TableComponentView`, `FilterView`). On an interface `x`
is the placeholder `<class>`, since no object's class is an interface and
`createdbyaware.column.createdby` would match nothing; an abstract class keeps
its name, which a predicate or a table of that class does check. A registry id
that is a `foam.dao.Relationship`, not a class, answers null. `from` is the
nearest class up the extends chain whose own declaration sets the flag, an
implemented interface counting at its implementor's level (`CreatedByAware`
sets `columnPermissionRequired` on `createdBy`); it is null when no class or
directly implemented interface declares it (a refinement such as
`User.twoFactorEnabled`, a relationship such as `User.notificationSettings`).

Readers: hover (`getPropertyDoc`), the inlay hint (only flags not written on
the declaration in view), the `permissioned` token modifier
(`isPermissioned`, a yes/no per axiom), and `foam/byName` op `permissions`,
which answers `getPermissionSurface` — properties, `permissionRequired`
sections (`x.section.s`) and actions' permission lists — for the MCP
`foam_permissions` tool. `Class.member` resolves properties and actions only
(`memberKind_`), so a section is listed with its class, never alone.

### Journal rows as FOAM reads them
`JrlHandler.findEntryAtLine_` and `JrlLoader` join a row's lines by brackets,
which reads more rows as whole than the server does. `foamRows_` cuts the
journal exactly as `foam.dao.AbstractF3FileJournal.getEntry` does: a line that
is exactly `p({`, `c({` or `r({` starts a row that ends at a line that is
exactly `})`; every other line is a row of its own. `parseFoamRow_` then reads
it as `JSONParser.parseString` does: the first object after `p(`, the rest
ignored. `addRowShapeDiags_` reports what the server cannot use, one code each
(`ROW_RULES` holds the message and the fix):

| Code | Severity | What happens on the server |
|---|---|---|
| `jrl-row-split` | ERROR | a row over several lines whose first line is not exactly `p({`: each line is read as a row, so it loads half-filled or not at all. Flagged once, on its first line |
| `jrl-not-a-row` | WARNING | a line that is no row and no comment (a comment starts with `/` in column 0): read as a row, fails. An indented row gets its own fix (remove the spaces) |
| `jrl-row-unparsed` | ERROR | the row's object does not parse: skipped. Strings read as FOAM's `StringParser` reads them (`jsonStrings_`): `"""`, `"`, `'` and backtick strings are plain text with `\` escapes, so `${...}` in a backtick string is text, not a template. FOAM reads a row without its last character (`F3FileJournal.js:161`), so `p({...}` with no `)` loses its `}`: flagged, with its own fix |
| `jrl-row-trailing` | ERROR | text after the object's closing `}` (other than `)`, `;`, a `//` comment): dropped with no error, e.g. a key after the `}`, or two rows on one line (its own fix: a line of its own) |
| `jrl-rows-no-id` | WARNING | two or more rows of one class with no id (read from the class's id axiom, since an id may be computed): a replay merges them into one row (`F3FileJournal.js:195-197`), each key keeping the last row's value |

The unknown-class check accepts any class `FoamIndex.classDeclared` knows: a
test or Java-only class is valid on the server even though this process never
loaded it (219 of foam3's journal class names were flagged before). Over
foam3's journals the row-shape rules find 3 real rows (a key after the `}`,
two rows on one line, a missing comma). A row with `{name}` placeholders that a
setup script fills in (`tools/setup/*.jrl`) is a template, not flagged. The
no-id rule reads the class's id axiom (`ID.propNames` for `ids:`, else the id
property's expression/factory/getter/default) and never creates an object.
Gated by `diagnostics.journalRows` (default on). `evalJrlObject_` evaluates a
row's text: the `journal-rows` lint check does that for every journal it reads.

### Adding to the grammar
1. Add rule in `FoamClassGrammar.buildGrammar_()`
2. Use `P.sug()` for completions, `P.sym()` for rule references
3. Dynamic parsers built from registry in `buildDynamicParsers_()`

### Grammar-harvested positions (single-parse `P.msg` records)
`FoamClassGrammar` emits position-tagged `P.msg` records harvested by the `apply` hook in one parse. Beyond axiom positions (`collectAxiomPositions`):
- `collectRanges(text)` → `{comment, documentation}` spans (`P.msg({kind:'comment'|'documentation'})`). Drives comment/doc suppression in `HoverHandler` (no hover inside) and `SemanticTokenHandler` (no non-comment tokens inside).
- `collectCssBlocks(text)` → content spans of every top-level `css:` value (`P.msg({kind:'cssBlock'})` on the backtick string, backticks excluded). Drives `DocumentColorHandler`.
- `collectU2Calls(text)` → every u2 builder call in code, `{ name, intent, startPos, endPos, line, col }` with the span on the method name (`P.msg({kind:'u2Call'})`). The names and intents are the `U2_BUILDER_CALLS` constant. Found on `this.`/`self.` (inside `thisMemberRef`, whose `memberRef` record is unchanged) and on any receiver (`.start(` in a chain). The name must be whole and called: `.addClass(` is not `.add(`, `var f = this.start;` is no call. Strings and comments are skipped by the code walk. Drives `SemanticTokenHandler.addU2Tokens_`.
- `collectInstantiations(text)` → grouped `X.create({…})` / `.tag(this.X,{…})` calls with receiver class + key/value spans (`instCall`/`instCreateReceiver`/`instTagClass`/`instKey`/`instValue` kinds; `instValueRest` marks a value that is only the start of an expression, which gets no value). The rules use `P.seq0`: `P.repeat0` answers with the value before it, so a `P.seq` copies a nested call's value many times per level (6 nested calls took 29 s). Their closing brackets are optional (`instBraces`, `instFunction`, the groups): a group that fails at the end of half-typed code is read again by the next rule, at each level. The receiver chain uses `P.not` negative lookahead so only real create/tag calls match — generic `foo.bar(...)` emits nothing. Drives enum value completion (`MemberCompletionHandler`) and value diagnostics (`DiagnosticsHandler`).
- `collectModelExtents(text)` → one entry per top-level model call (calls the significant-call scan also sees): `{ startPos, endPos, windowEnd, closed, headEnd, name, package, refines, nameStart, nameEnd, properties, methods, propertyPoints, methodPoints }`, each member `{ name, startPos, endPos, nameStart, nameEnd }`. Built from SPAN kinds (`modelCall`, `modelName`, `modelPackage`, `modelRefines`, `propertyDef`, `methodDef`, and the closer kinds below) stored as plain lists, not keyed by name — a name key for a whole `foam.CLASS({...})` would be the class's text. Drives `SymbolHandler` ranges and `InlayHintHandler` positions (the latter only on closed entries).
- **Only spans that closed.** The grammar's closing `}` / `)` / `]` are optional (completion needs that mid-edit), so a parse that gives up partway still ends a span wherever it stopped: 338 of 3895 class ranges under `src/` once ended mid-body (`demos/snake/Snake.js`'s Game at line 296, methods past 391). Each optional closer is tagged with its owner's kind (`callClose`, `bodyClose`, `propClose`, `methodClose`, `close` for generic array/object). An entry is `closed` only when its body `}` and call `)` both matched. When code (not whitespace, `;` or comments) follows it before the next top-level call, `modelEntryFor` also checks the model's own members: a member the extent does not list, named after its end, means the extent closed too early — an arrow function in `src/foam/box/KeepAliveBox.js` made the class "close" on a `}))` inside `send`, at 86:8, with `resetIdle` still to come at 88:4. Plain script code after a finished class (`src/foam/lang/stdlib.js`, most demos) keeps the extent; refusing on code alone had cost 16 models their extents and inlay hints, and 4 are refused now (KeepAliveBox, EventSource, ModeAltView, ApplicationSideNav). Members (`properties`/`methods`) are listed only for closed entries, and only when their own closer matched (or their rule cannot succeed without one: a quoted shorthand, `function ... {}`). Known corner: a `[ name, value ]` pair that is unclosed but ends in a nested array's `]` still reads as closed.
- **Pairing by identity.** `modelEntryFor(text, model)` matches an entry's `name:` (and `package:` / `refines:` wherever either side has one) against the FileModelCache model; the call offset only breaks ties. One call run in a loop gives several models, so every later model has another call's offset. `parseFileModels` skips a call nested in another one (`src/foam/dao/Relationship.js:329`): it does not run when the file loads. Only top-level calls (`nested: false`) become entries, and `windowEnd` is the next top-level one: a runtime `foam.CLASS` inside a method (`src/foam/core/reflow/Mapping.js:249`, `src/foam/core/Boot.js:263`) had ended the member search there and put every later member on the model's own line (Mapping `process` L136 instead of L415).
- **How `SymbolHandler` places a member**, best first: its closed extent (the whole definition); the grammar's name position inside its model (`propertyPoints`/`methodPoints`, which exist even where the parse later gave up — a name token, not a point); the old name regex inside its model's window, then (for a model without a closed extent) from its call to the end of the file, logged per model through `logLspError`; the model's call. The window keeps the regex out of other models (the whole-file search put Snake.js Food's `init` at Snake's line 21) and the grammar-first order keeps it out of nested classes (`DAOConfigSummaryView.render` at the inner class's L112 instead of L229). A model the grammar cannot pair falls back to exactly the pre-extent behavior: whole-file regex, 0:0 on a miss. A class with no closed extent gets a synthesized range — from its call (or class point when unpaired) to its furthest member, covering every member — instead of its members being clamped onto one point, which had moved 4233 of them to the class line. Nothing is clamped any more; containment holds by construction.
- **Measured over `src/`** against an acorn parse of every file (the member's name-token line is the truth; 18722 of 18790 members have one): 0 where the branch is wrong and origin/development was right, 4835 where the branch is right and development was wrong, 286 wrong on both; 0 children outside their parent, 0 selections outside their range. 3383 of 3910 models have a closed extent.
- **Known overlap:** `src/foam/demos/m0/M0.js` stamps classes out in a loop — several models share one `foam.CLASS(` call, so their ranges coincide (8 overlaps). Left as is.
- The name-keyed buckets are `Object.create(null)`. A plain `{}` already answered `toString` / `hasOwnProperty` / `constructor`, so the first such name in a file's code (`o.hasOwnProperty(k)`, `x.toString()`) was read as an existing MULTI record, `arr.push` threw, and the catch kept only what had been harvested so far. Across `src/`: 506 of 3910 models and 5307 of 18790 members had no extent; after the fix 15 and 2627.
- Three shapes that ended a class body now have arms: `[ 'name', value ]` property pairs, regex-literal values (`value: /^[\w-]*$/`), and aliased (`'X as Y'`) or object-form (`{ path, flags }`) requires. Members without an extent: 2627 → 2397 of 18790. The rest are further unparsed shapes (quoted object keys, `new X()` / call expressions as values); `Element2.js`, `ThemeGlyphs.js`, `Relationship.js` lead.
- `collectRelationshipProperties(text)` → `[{ side: 'source'|'target', startPos, endPos }]`, one per `sourceProperty: { … }` / `targetProperty: { … }` object of a `foam.RELATIONSHIP` (SPAN kinds `relationshipSource` / `relationshipTarget`, from `{` to its end); `relationshipPropertyAt(text, offset)` is the one holding an offset. Each object parses through the same `propertyObject` rule as a `properties:` entry, because foam3 installs it as a property of the source/target model (#10). `FoamIndex.getRelationshipProperty(rel, side)` says what it becomes — `{ hostClassId, propertyClassId }`: a 1:* target is a `foam.lang.Reference`, a 1:* source a `foam.dao.OneToManyRelationshipProperty`, either side of a *:* a `foam.dao.ManyToManyRelationshipProperty`; a `class:` written in the object is ignored by foam3 and here. Readers: `CompletionHandler.findCurrentPropertyClassId_` (class-specific keys, when the cursor's enclosing `{` opens the object), `HoverHandler.detectKeyScope_` (property-key hints) and `NameResolver.current_` (expression args hover as the host's properties), `DiagnosticsHandler.validateExpressions_` (args checked against the host; an unregistered host is not checked).
- `FoamIndex.getRelationships(classId)` (relationship hover, #5091) and `FoamIndex.getPropertyInfo(classId, prop)` (enum/primitive value resolution, #5093) back the index-side lookups.

## Dispatch: a table for the uniform requests, a switch for the rest

`handleMessage` consults `DOC_REQUESTS` before it reaches its `switch`. That
table holds the twelve document-scoped requests that are all answered the same
way — look up the open document, answer an empty value if the request does not
apply to it, call one handler inside a try, answer the empty value again on a
throw. Only four things differ per request, so a row declares only those:

| Field | Meaning |
|---|---|
| `run(doc, params)` | the handler call, the only required field |
| `list: true` | the empty answer is a fresh `[]`; absent means `null` |
| `anyDoc: true` | any open document will do; the default requires a FOAM class file |
| `java: true` | a `.java` file is answered too |

`answerDocRequest_` holds the shape itself, once. **Adding a request of this
kind is one row, not a new case** — and a case that needs anything else
(feature-flag gating, a `.jrl` branch, disk reads, multi-step commands) stays
a real case in the switch, which is why `initialize`, `workspace/executeCommand`,
the `foam/i18n*` methods and the pull-diagnostic endpoint are still written out.

The routing is pinned over the wire in the `dispatch` test category, against a
spawned server: each routed method is asked once on a class document and once
on a plain one. Note that the guard assertions only prove a route is WIRED —
an empty answer and a handler that ran and found nothing look identical over
the wire. Three cases (`documentSymbol`, `foldingRange`, `documentHighlight`)
assert a NON-empty answer on the fixture, and those are the ones that catch a
row calling the wrong handler or losing its `anyDoc` flag.

## Feature toggles (FeatureConfig)

`FeatureConfig.js` is a plain Node module (not `foam.CLASS` — `server.js` and
its handlers are plain Node consumers, so it stays a bare `require()` with no
FOAM boot cost) that merges three layers into one config object, lowest to
highest precedence:

1. **`DEFAULTS`** (`FeatureConfig.js`) — baked-in fallback for every flag;
   then **`projectDefaults`**, defaults `server.js` derives from the project
   and passes in (a `foam-check.config.json` → `diagnostics.typing: true`).
   FeatureConfig reads no file for this layer, so Ruling R1 holds.
2. **`foam-lsp.json`** at the workspace root — optional; a missing file is
   silent, malformed JSON gets one warning and that layer is skipped.
3. **`initializationOptions.foam`** from the LSP client (VS Code settings,
   Zed's `lsp.<id>.initialization_options`, or any other client) — highest
   precedence, applied at `initialize`.

An unknown key at any layer (a typo, a renamed flag) is dropped with a
`console.error('[LSP] config: Unknown feature flag "X" ignored')` warning
rather than silently accepted — a typo that would otherwise just never take
effect gets flagged instead. Three more things are said out loud for the same
reason:
- an unknown key inside the `i18n:` section (`langauges`, `endpiont`) is
  dropped and warned the same way, against `FeatureConfig.I18N_KEYS`;
- a non-boolean feature value still coerces to `false` (`=== true`, so the
  string `"false"` can never turn a flag ON) but the coercion is now warned
  about, naming the flag and the discarded value — `"true"` and `1` are both
  easy to write by hand in JSON and both mean OFF;
- `enabled(flag)` called with a name that isn't in `DEFAULTS` logs once via
  `console.error`. That one is a MISUSE guard for future handlers, not user
  config: only a typo in our own code reaches it, and it would otherwise
  answer a silent, permanent `false` — a feature that quietly never runs.

**Restart-only, by design.** Feature flags are read once, at `initialize`
(`server.js:519`). There is no live-reload: editing `foam-lsp.json`, flipping
a VS Code setting, or changing Zed's `initialization_options` does nothing
until the server restarts. This mirrors the existing i18n provider-detection
rule (probed once at boot) rather than adding a second reload mechanism.

`caps.*Provider` flags in the `initialize` response are only ever ADDED when
a feature is on, never sent as `false` — a client that never sees the
capability never sends the request, so a disabled feature costs nothing at
all (`server.js:613-635`).

| Flag | Default | Gates |
|---|---|---|
| `diagnostics.java` | `true` | Java-block validation diagnostics |
| `diagnostics.i18n` | `true` | Hardcoded-display-string diagnostic |
| `diagnostics.pom` | `true` | Entry-level pom.js diagnostics (`PomValidator.validateEntries` via `DiagnosticsHandler.pomDiagnostics_`) |
| `diagnostics.journalRows` | `true` | Journal row-shape diagnostics (`JrlHandler.addRowShapeDiags_`: `jrl-row-split`, `jrl-not-a-row`, `jrl-row-unparsed`, `jrl-row-trailing`, `jrl-rows-no-id`). The unknown-class and unknown-key checks stay on |
| `diagnostics.typing` | `false` | Typing style warnings and their quick fixes (`TypingChecker`). A workspace with a `foam-check.config.json` turns it on (`projectDefaults`, below); `foam-lsp.json` or the client can still turn it off |
| `diagnostics.cssSyntax` | `true` | `CSS syntax:` diagnostics from the `foam.u2.parse.CSSParser` grammar over `css:` (`DiagnosticsHandler.validateCSSSyntax_`); the token, raw-colour and unused-`^class` checks read the same parse and stay on |
| `hints.i18nMissingLanguage` | `true` | Every unsolicited offer to machine-translate: the missing-translation HINT, code actions C/D, AND the `codeLens.i18n` lens (clicking it translates) |
| `completion` | `true` | `completionProvider` capability |
| `completion.autoRequires` | `true` | Unrequired classes under `this.<Capital>` plus the `requires:` edit that makes them resolve (`MemberCompletionHandler.autoRequireItems_`). Off: `this.` lists only what the model already requires |
| `hover` | `true` | `hoverProvider` capability |
| `semanticTokens` | `true` | `semanticTokensProvider` capability |
| `semanticTokens.u2` | `true` | u2 builder-call modifiers on method tokens (`SemanticTokenHandler.addU2Tokens_`). Off: those calls keep whatever token they had before, a plain method token on `this.` or none |
| `semanticTokens.permissions` | `true` | `permissioned` modifier on `this.<property>` tokens whose property needs a permission (`SemanticTokenHandler.collectNameTokens_`). Off: those tokens carry no modifier |
| `signatureHelp` | `true` | `signatureHelpProvider` capability |
| `folding` | `true` | `foldingRangeProvider` capability |
| `documentColor` | `true` | `colorProvider` capability (swatches + colour presentations) |
| `documentLink` | `true` | `documentLinkProvider` capability |
| `codeLens.i18n` | `true` | i18n lens in `CodeLensHandler` — requires `hints.i18nMissingLanguage` as well, since the lens is itself a translate offer |
| `codeLens.hierarchy` | `false` | Subclass-count lens in `CodeLensHandler` — OFF by default: it's informational-only (no click action yet) and adds a lens to every class file |
| `inlayHints` | `true` | `inlayHintProvider` capability (`InlayHintHandler`) |

`i18n.*` config (`languages`, `sourceLanguage`, `endpoint`, `model`) rides the
same three-layer merge but is a separate top-level key (`featureConfig.i18n`)
from the boolean `features` map — see "i18n translation" below for what each
key does. `FeatureConfig` deliberately reads nothing else: env vars
(`OLLAMA_HOST`, `OLLAMA_TRANSLATION_MODEL`) and the `journals/locales.jrl`
fallback stay in `server.js` (Ruling R1 in `FeatureConfig.js`).

**Design ruling — the MCP/agent lane is deliberately ungated at the
capability level.** `editors/mcp/server.js` never sends
`initializationOptions` when it spawns the LSP, and never reads
`featureConfig` at all — the MCP tool list (`foam_hover`, `foam_diagnostics`,
`foam_i18n_translate`, …) is static and independent of which `caps.*Provider`
flags the LSP would have advertised to an editor client. A coding agent
always gets the full toolset, regardless of `foam-lsp.json` or any client
settings a human editor happens to have. This is intentional, not an
oversight: the flags exist to let a human tune their own editor's noise
(fewer squiggles, no hierarchy lens cluttering a file), not to restrict what
an agent can ask the server to do. Guards that protect a *shared* resource
rather than tune per-client noise — `hints.i18nMissingLanguage` gating
translation code actions, `translationReady` gating unsolicited scans — still
apply on the MCP lane too, since those live inside the handler logic
(`I18nHandler`, `CodeActionHandler`) rather than in capability advertisement.

## i18n translation (#5283)

Turns two existing i18n surfaces into translate-capable ones: the hardcoded-
display-string extraction diagnostic (`i18n-hardcoded-display-string`,
`DiagnosticsHandler.js:359-362`) gains a "translate while extracting" variant, and
a new `i18n-missing-language` HINT (`DiagnosticsHandler.js:140-150`) flags
`messages:` entries whose `messageMap` is missing a configured language and
offers a fix. All translation logic lives in `I18nHandler.js`; the HTTP
provider lives in `I18nProviders.js` (`foam.parse.lsp.HttpChatProvider`).

**Config** — the i18n settings come from `featureConfig.i18n`, the merge of
`foam-lsp.json` at the workspace root and `initializationOptions.foam.i18n`
(`FeatureConfig.js`); `server.js`'s `initialize` case applies it:
- `languages` — target language codes. Falls back to every distinct `locale`
  in `journals/locales.jrl` (`I18nHandler.deriveLanguagesFromJournals`,
  `handlers/I18nHandler.js:1036-1064`) when unset or `[]`.
- `sourceLanguage` — language the bare `message:` value is written in
  (default `'en'`); seeds `messageMap[sourceLanguage]` when a map is created.
- `endpoint` / `model` — provider config; `OLLAMA_HOST` / `OLLAMA_TRANSLATION_MODEL`
  env vars are the fallback when the merged config doesn't set them. Those two
  env fallbacks and the locales.jrl derivation stay in `server.js` on purpose —
  `FeatureConfig` merges its three declared layers and reads nothing else.

**Provider** — `HttpChatProvider` (`I18nProviders.js`) is OpenAI-compatible
(`/v1/models` + `/v1/chat/completions`): Ollama, LM Studio, llama.cpp, vLLM
all work. `detect()` caches a positive result until something disproves it and
a negative one for `negativeCacheTtlMs` (60s default) so a down server isn't
hammered (`I18nProviders.js:74-136`). What disproves a positive: a `translate()`
whose `fetch` REJECTS (connection refused, DNS, timeout) — OR whose body read
rejects right after a 2xx response (the connection drops mid-body, or the
abort timeout fires while still reading) — clears the cache so the next
`detect()` re-probes — a provider that dies mid-session would otherwise keep
every lane on the "available" path until an LSP restart. A non-2xx answer
does not clear it: that server is up, only the request failed.
Whether a server *started* mid-session is noticed soon after depends on the
lane: the MCP lane re-probes on every call
(`foam/i18nStatus` → `refreshAvailability()`, `server.js:911-927`), so it's
noticed within `negativeCacheTtlMs`. The editor lane probes exactly once, at
boot (`server.js:573`) — a model that comes up mid-session is never noticed
without a restart; see the README's Troubleshooting section for the same
restart advice from the user's side.
Placeholder sentinels (`${...}`, `{0}`, `%s`, HTML tags/entities —
`PLACEHOLDER_PATTERN`, `I18nProviders.js:389`) are token-protected before the
prompt and restored after, with a warning on any sentinel a model drops.

**Gating** — `translationReady` (`I18nHandler.js:40-42`) is set by
`refreshAvailability()` probing `provider.detect()`, fired at boot as
fire-and-forget (`server.js:573`, never awaited by `initialize`). It gates:
- `scanMissingLanguages()` (`I18nHandler.js:506-534`) — the public entry point,
  with exactly TWO direct callers: `DiagnosticsHandler` (the
  `i18n-missing-language` HINT) and `CodeLensHandler` (the "N translations
  missing" lens). No confirmed provider means no unsolicited HINT/lens noise.
- Code action C ("extract + translate") and D ("translate missing") in
  `CodeActionHandler.js` — both also require non-empty `targetLanguages` and
  the `hints.i18nMissingLanguage` feature flag (turning the hints off is how a
  user says "stop offering me machine translation"). `CodeActionHandler` does
  NOT call `scanMissingLanguages` itself: action D is diagnostic-driven, offered
  off the HINT that scan already produced, so it inherits the gates at one
  remove.

The **test/demo/mock URI exemption lives on that same public entry point**
(`isI18nExemptUri_`, `I18nHandler.js:486-503`), not in each consumer. It was
originally only in `DiagnosticsHandler`, so a demo file got no
missing-language HINT and yet still got a clickable "N translations missing"
CodeLens that really translated it when clicked. One check at the source is
what makes both direct callers agree — and, because action D rides the HINT,
what keeps the code actions out of demo files too.
`DiagnosticsHandler` keeps its own copy of the same predicate for
`validateAddStrings_` — a different scan, with the same exemption, that never
goes through `I18nHandler`.

The *internal* `scanMissingLanguages_()` (trailing underscore) is UNGATED on
both counts — `foam/i18nTranslate`'s dry-run path calls it directly (via
`resolveTranslateTargets_`, `I18nHandler.js:190-214`) because "what needs
translating" from an explicit tool call isn't the noise the gate suppresses,
and `translationReady === false` is exactly the situation dry-run exists for
(no local model — hand the agent the strings instead). A pinned
`messageName` skips the scan but not its missing-language filter
(`missingLanguagesFor_`): an entry that already carries every requested
language resolves to no targets at all, so the dry run reports an empty
`strings` map and the real path makes no provider call.

**Only entries an edit can follow are offered.** `scanMissingLanguages_`
drops any entry `buildMessageMapEdit` could not write — today that means a
`message:` written as a template literal (backticks), whose no-map branch
matches `'`/`"` only. The model objects the scanner reads report a template
literal as a plain string, so without the source-level check
(`messageMapEditable_`) the HINT and action D were offered and then failed on
click with "the file changed since the action was offered". An entry that
already has a `messageMap` stays eligible whatever its quoting — that takes
the append branch, which never reads the message literal.

**Commands / custom methods**:
- `workspace/executeCommand` — `foam.i18n.extractAndTranslate` (action C) and
  `foam.i18n.translateMessage` (action D), both routed to
  `I18nHandler.executeCommand()` (`server.js:1048-1074`); the built edit is sent
  to the client via outbound `workspace/applyEdit` (`server.js:1056`), never
  applied server-side.
- `foam/i18nStatus` — probe + report `{ available, model, endpoint, targetLanguages }`
  (`server.js:911-927`).
- `foam/i18nTranslate` — `{ uri, messageName?, languages?, dryRun? }`; real
  branch calls `translateMessages()`, `dryRun:true` calls
  `dryRunTranslateStrings()` (no network) — `server.js:929-946`.
- `foam/i18nApply` — `{ uri, translations: { NAME: { lang: '...' } } }`, routes
  to `applyTranslations()`, which validates every placeholder in the current
  source survives in every offered translation before building any edit
  (`server.js:948-963`, `handlers/I18nHandler.js:280-342`).

**MCP two-phase dance** (`editors/mcp/server.js:767-812`) — `foam_i18n_translate`
calls `foam/i18nStatus` first:
- provider up → calls `foam/i18nTranslate` for real, writes the resulting edit
  straight to disk (`applyWorkspaceEdit`, `editors/mcp/server.js:82-96` — no
  editor client in a headless MCP host).
- provider down → calls `foam/i18nTranslate` with `dryRun:true`, returns a
  `needs-translations` payload (`{ strings, targetLanguages, instructions }`)
  for the calling agent to translate itself, which it then hands back via
  `foam_i18n_apply` → `foam/i18nApply` → same placeholder-validated edit,
  applied to disk the same way.
- Both tools report honestly when there's nothing to do, rather than a blanket
  success: `foam_i18n_translate` returns `{ status: 'nothing-to-translate' }`
  when the dry-run scan found no missing strings, and `foam_i18n_apply`
  returns a "nothing to apply" message (no disk write) when every requested
  language was already present — `applyTranslations` legally builds zero
  edits in that case.

## Metrics
- ~19,800 lines of LSP code
- ~1,200 assertions across the automated test suite
- 4310 classes indexed
- 76 property types
- Boot time: ~10-15s
