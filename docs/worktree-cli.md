# Worktree CLI (no registry)

`bin/foam-lsp-cli.js` answers `def`, `refs`, `symbols`, `hierarchy`, `changes` and `status` for one worktree in 0.2-0.6 s, without booting FOAM. Hover, a member's usages through a typed receiver and diagnostics still need the LSP (exit 3 names the MCP tool). Lines and columns it prints are 1-based; the LSP's `path:line:col` output is 0-based. Its first statement turns V8's baseline compiler (Sparkplug) off for the process and its workers: Node 24 before 24.22.0 can crash in a garbage collection inside that compiler's code (exit 139, no answer; nodejs/node#62393). `node bench/cold-calls.js <root> <checkout>...` repeats cold calls and prints crashes, answers and times.

## Parts

Each file says what it does in its top comment: `lib/manifest.js`, `lib/candidates.js`, `lib/read/`, `lib/javaTypes.js`, `lib/factStore.js`, `lib/factWorker.js`, `lib/textStore.js`, `lib/WorktreeIndex.js`.

## Which answer wins

- Of the rows with one id, a model declares the class before a `foam.LIB` of that name and hand-written java. A short name in a model means the `foam.lang` class; in java, one of its package or of a package it imports whole.
- `def` of a class also gives `refinedIn` and, for each other `foam.LIB` of its name, `alsoIn`. A member declared in several files has several answers, the class's first.
- A member comes from, in this order: refinements, mixins, the class itself, interfaces, then superclass; an interface method, which has no code, yields to a superclass's.
- A refinement's `implements:` is a subtype link; `mixins:` show as `mixins` / `mixedInto`, not subtypes.
- `refs <Class>`: files with the full id, models that write its short name in `extends`, `implements` or `refines`, and `.java` files of its package or that import it whole. A model with no `.java` file loses the name to a JDK class or a class that has one.
- `refs Class.member` is by name. `references` holds the sure kinds: `this` inside the models and refinements of the hierarchy (not inner classes or non-java strings), `constant` (`Class.M` or a `requires` alias, in files that name the class, and in java of its package or java that imports the package whole; `M` alone in java of the hierarchy) and `named` (`a.B.m` in full). `candidates` are name matches: `call`, `accessor`, `slot`, `key`, and `this` elsewhere. `refs foam` exits 3.

## Known gaps against the server

A class or member that code makes is not read (`lib/read/declarations.js`); an id written behind `globalThis.` is not read; member refs search only the files of the class, its subtypes and the files that name one of them, so a use through a receiver whose file names none of them is missed (that search goes by the full id, but for `Class.CONSTANT`), for `refs Class` java code inside a model that writes a class of its own package by its short name is not a reference, and `candidates` may hold another class's member of the same name (`bench/cli.js members` measures both); Java inside a journal string (a `serviceScript`) is not searched for member refs; file-level references that come from a subtype (`refs --subtypes` finds about a quarter), deployment journals (not indexed), and a file with a syntax error lists only the models and members that can be read around it (`unparsed` in `status`). `node bench/declarations.js answers|registry <root> <ref>` judges the declarations read from files, against another commit's reader and against the loaded registry.
