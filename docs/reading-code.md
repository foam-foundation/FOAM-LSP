# How files and classes are read

## Two sources

The server boots the FOAM runtime through `pmake`, as `build.sh` does, so it knows every loaded class from the registry. Files are read from their syntax tree (`lib/read/`: acorn, or acorn-loose for a half-typed file). No handler runs a file's code. The one eval is `FoamIndex.runModels_`, which registers a saved file again, since the registry needs real functions.

`lib/infer/` answers what the object in `obj.name` can be when no class is written: it reads the whole project from its files, in child processes (`lib/infer/client.js`, `lib/infer/project.js`). `bench/infer.js` scores it against the classes seen while FOAM ran.

## Class registry

- `foam.__context__.__cache__` — ALL registered classes (including lazy factories)
- `foam.USED` / `foam.UNUSED` — classes tracked after EndBoot.js (NOT bootstrap classes)
- `foam.maybeLookup(id)` — resolves a class, returns null if not found
- `foam.isRegistered(id)` — checks if class ID exists in cache
- `cls.getAxiomsByClass(foam.lang.Property)` — ALL properties including inherited
- `cls.getOwnAxiomsByClass(foam.lang.Property)` — only properties on this class

## Model positions

`lib/read/declarations.calls` lists the `foam.<X>(` calls of a file, those in a
`forEach` or `map` body included, and each model keeps its call node (`call_`).
A position is a node's offset, so a call written in a comment or a string is
never a model and no second scan has to be paired with the first.

A class made by a loop or a method that only running the code can tell is not
listed. `FoamIndex.runModels_` runs a saved file with stand-ins for `process`
and timers (not a sandbox: `globalThis` stays reachable), one block at a time
when the file does not parse.

## Interfaces, refinements, flags

- FOAM interfaces (`foam.INTERFACE`) define properties/methods
- Implementing classes get interface properties ONLY if explicitly declared in JS
- Some interface properties are Java-only (added by Java code generation)
- Handlers check `model.implements` array to resolve interface properties
- `refines: 'target.Class'` modifies an existing class, doesn't create a new one
- A file can have multiple `refines:` blocks — ALL of them are read
- Refinements are in `foam.USED` with `m.refines` set
- `foam.flags` controls which files are loaded: `{ js, java, web, test, node, swift, debug }`
- POM file entries have `flags: "js|java"` or `flags: "js&test|java&test"`
- Test/swift/node classes aren't loaded by default but ARE in the file index
- File index stores per-class flag metadata for filtering

## Property types

- All subclasses of `foam.lang.Property`, found with `PropertyClass.isSubClass(cls)`, the project's own included.

## Relationship properties

A relationship's `sourceProperty` / `targetProperty` objects are found by `outline.relationshipPropertyAt`, because foam3 installs each as a property of the source or target model. `FoamIndex.getRelationshipProperty(rel, side)` says what it becomes, `{ hostClassId, propertyClassId }`: a 1:* target is a `foam.lang.Reference`, a 1:* source a `foam.dao.OneToManyRelationshipProperty`, either side of a *:* a `foam.dao.ManyToManyRelationshipProperty`; a `class:` written in the object is ignored by foam3 and here.

- `FoamIndex.getRelationships(classId)` (relationship hover) and `FoamIndex.getPropertyInfo(classId, prop)` (enum/primitive value resolution) back the index-side lookups.
