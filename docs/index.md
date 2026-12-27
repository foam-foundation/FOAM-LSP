# FoamIndex: classes, refinements, services

`src/FoamIndex.js` is the query layer over the registry. `resolveSymbol()` reads a short name as the class FOAM registers under it (a `foam.lang` one); `all` lists every class of that name, and a definition by name answers with all of them. `classDeclared()` is true for a class that is registered, in the file index, or declared by a `.js` or hand-written `.java` file under `src/`. `membersUnknown()` is true when a class, or one it takes members from, is declared but not loaded, so nothing is reported missing from it.

## Lookups by class

`References` (`src/References.js`) finds what names a class or member, with no project-wide index: `lib/candidates.js` asks `git grep` (in each checked-out submodule too, plus the files a POM lists that git ignores) for the files holding the name in one of FOAM's forms (`name`, `name$`, `getName`, `NAME`, a short class name), and `Binder.names()` / `JavaBinder.names()` bind each. A row counts when it means the declaring class's member or one a subclass declares over it. Call hierarchy reads the same rows.

`FoamIndex` answers the rest:

| Method | Returns | Source |
|---|---|---|
| `getJrlUsages(classId)` | journal rows referencing the class: `"class"` / `"of"` values, and dotted ids inside embedded blocks (`serviceScript`, `javaCode`, client JSON) | `scanJrlClassRefs` over every `*.jrl` under the workspace root, registry-filtered so an unregistered dotted word is not a reference; embedded text is scanned, never evaluated |
| `getJavaOnlyClasses()` | Classes of the hand-written `.java` files (the poms' `javaFiles:` and every one under `src/`), member classes included, that no model declares, with file and line. `resolveSymbol()` puts them after the loaded classes of a short name (`javaOnly` lists them when no loaded class has the name, and `foam/byName` then answers the implementation and type hierarchy only for a name one of them has) and `searchSymbols()` adds them to every search | `lib/javaTypes.js` per file, kept in `javaTypesCache_` by mtime and size and checked on each call |
| `declarations_()` | What the `.js` files under `src/`, and those a pom lists, declare: the classes FOAM did not load (test, node and swift builds, files no pom lists), relationships and the classes made from an interface. Type hierarchy, implementation, definition, hover and symbol search answer for them from here (`declaredClass()`, `getSuperIds()`, `getDirectSubtypes()`, `World.member()`). A class that is not loaded has no call hierarchy or permissions | `lib/read/declarations.js`, parsed on the first question the registry cannot answer (about 2 s of CPU for 6000 files, 10 s or more where opening a file is slow); `reindexPath` reads a saved file again, `refreshDeclarations` the files changed with no save (each daemon client) |
| `getJavaOnlySupertypeRefs(classId)` | `extends` / `implements` spans naming the class in hand-written `.java` files (a pom's `javaFiles:`), member classes included | The same `javaTypesCache_` as `getJavaOnlyClasses()`, checked on every call, so a `.java` edit shows without a reindex; the names are resolved again after such an edit and after a class save |
| `getDirectSubtypes(classId)` | Direct subclasses, and an interface's implementors, models first, then the classes only a `.java` file declares; each once, with file, line and `via` (`extends` or `implements`). The type hierarchy, implementation and the subclass lens read it | `getSubclasses` + `getImplementors` + `declarations_` + `getJavaOnlySupertypeRefs` |

The jrl usage index keys off journal text rather than the class registry, so it
carries its own invalidation (`invalidateJrlUsageIndex`); see the journal section
below.

`getSubclasses`, `getImplementors`, `getRequirers` and `getOfUsers` read four
reverse maps that `reverseMaps_` builds in one pass over the registry. Their
keys are full ids (`fullIdOf()`): the foam.lang files write `extends: 'Property'`.
`invalidate` and `invalidateAll` drop them, so code that calls `foam.CLASS`
itself after they were built (a test) has to call `invalidate`.
Hand-written `.java` methods (`getJavaMethods`) are kept per file in
`javaMethodCache_` and parsed again when its mtime or size changes.

## Refinements

A refined class keeps its own file as its definition site; `fileIndex_` falls back to a refining file only when nothing else claims the id. So a member that only a refinement declares is in another file.

`refinementIndex_` (built next to `fileIndex_`) maps a refined class id to every file that refines it, each with the refining model's own `[line, endLine)` range. `refinementMemberPosition_` asks `memberSightings_` of each file and accepts a hit only inside the range, because a refinement usually shares a file with a class that declares the same member name, and one file can declare one name several times (`FromCsvRefines.js` declares `fromCSV` for six classes).

A refinement's `name:` is optional, so the index's name guard runs after the `refines` branch.

`getSymbolPosition` returns a `uri` with the line, and every caller must use it: a member is not always in its class's file. `DefinitionHandler.buildLocationAtProperty` takes the class id for the same reason.

`getRefinements(classId)` returns a copy of the rows, one per refining model. Every index pass over a file drops that file's rows first (`dropRefinementsFrom_`, by the reverse map `refinedBy_`), for every file: a file whose only models are nameless refinements has no `pathIndex_` row.

Known gap: deleting or renaming a refining file leaves its rows until restart, because nothing re-indexes a path that no longer exists (there is no `workspace/didChangeWatchedFiles` handler).

A lookup that misses parses each refining file once, cached by mtime. `foam.lang.Property` has the most refining files.

## Services are symbols

A service (`services.jrl` CSpec row) is no axiom of a class, so `pushServiceSymbols_` adds each to the symbol index as kind 13 (Variable), with its own file and line. `searchSymbols` passes the `line` through and `WorkspaceSymbolHandler` prefers it. There is one row per registration: a name in several journals is several symbols. A CSpec is identified by `name`, not `id`.

`DefinitionHandler` jumps from the value of a service key to the row that registers it, when `CursorAnalyzer.getEnclosingKey()` names one of `SERVICE_KEY_NAMES` (on `JournalEntryIndex`, shared with `JrlHandler`) and the whole string is a registered service. The key bounds it: `file` and `blobStore` are services and also ordinary strings. It runs after every schema-driven branch has declined.

## Journals and services

Finding journals has two answers, on purpose:

- **Services** (`getServiceLocations`, and the CSpec records behind service symbols) read `FoamIndex.getServiceJournalFiles()`: every `services.jrl` the workspace walk (`findWorkspaceJrlFiles_`, from `process.cwd()`) reaches, plus those in `getJournalDirs()`. Deployment journals sit in folders with no pom and no class file. Results rank nearest the asking file first, and inside one journal the last registration first.
- **Entries** (`getEntryLocations`, a Reference naming a journal row) read `JournalEntryIndex.findJournalFiles_`, which asks `getJournalDirs()` (pom folders and indexed source folders). It is kept narrow because seed journals are copied per deployment target.

Both readers of the services list use one method, so go to definition and symbol search agree.

## What a save re-indexes

A `.jrl` save calls `journalEntryIndex.invalidate()`, `index.invalidateSymbolIndex_()` and `index.invalidateJrlUsageIndex(uri)` (the `didSave` case, behind `isJrlFile`). `reindexFile` reaches none of them.

A class or pom save also calls `index.reindexPath(path)`, because `fileIndex_` is built from the poms once at boot. A saved pom re-indexes every file whose flags or owning pom moved. A saved class file keeps its entry's flags and pom, or takes the nearest `pom.js` with the `js` flag. It takes the classifier's `kind`, since some poms are not named `pom.js`. `pathIndex_` answers "is this already indexed", so saving a large pom costs one eval. `splitFlags_` takes the array form, which a loaded pom hands over.

## What a save rebuilds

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
rebuilt (`lspRuns_`), since the server runs on them. A saved one is registered
again with its refinements but without its subclasses, and the old one stays when the new one does not build
(`replaceRunning_`). The classes `foam.boot` makes (`isBootClass_`: `FObject`,
`Property`, `Model` ...) are left alone, since a second one breaks every class
made after it: their edit shows after a restart. A save of `foam.u2.View`
(294 subclasses) takes about 55 ms (5 ms before) on an idle machine, and the
next reverse lookup, which builds them all, about 155 ms (10 ms before).

Known gap: a `foam.RELATIONSHIP` edited in its own file is not followed until
restart, since FOAM records no file for the ends it installed.

## Edits made while the server boots

After `initialized`, a stdio server lists the files again (`lib/manifest.js`, against the list `lsp-start.js` took before the boot) and registers those edited, added or removed since (`FoamIndex.catchUp`). Without git there is no list, and nothing is caught up. The daemon exits on such a file instead (`registryStaleReason`).
