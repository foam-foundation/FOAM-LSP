# Features

## Completion
| Context | What it suggests |
|---|---|
| `class: '▊'` | Property types from the registry |
| `extends: '▊'` | All class IDs |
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

## Hover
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

## Go-to-Definition
- Classes in `extends:`, `requires:`, `of:` → navigates to source file
- Property types → navigates to type definition
- `obj.name` with no written class for `obj` → the classes it can be are inferred over the whole project, in a child process started after the server is ready (about a minute and 1 GB on a large app; it exits when done). Until it ends, and for files a later save puts in doubt, such a name has no answer. The result is kept in the cache folder and shared by the sessions of a worktree. `FOAM_LSP_NO_INFER=1` (or `FOAM_LSP_NO_CACHE=1`) turns it off

## Diagnostics
- Unknown class in `extends:` / `requires:` / `implements:` / `of:` / `class:` (checks runtime, file index and every `.js` / `.java` under `src/`)
- Unknown property type (both short and full names)
- Wrong Java imports (`foam.nanos.*` → suggests correct package)
- Java classes that do not exist, in `javaImports` or named in full in the code, and `super.x()` in a class with no parent: the build would fail
- Invalid getter/setter in `javaCode` (bare calls on `this`)
- `css:` blocks, read through the CSS grammar (comments and strings are skipped): unknown `$tokens`, raw colours, unused `^classes`, and syntax errors such as a missing `;` or a `//` line
- Flag-aware: test/swift/node classes known but not flagged

## Find References
- Every place that means the class or member, read from the syntax tree and types: JS, `javaCode`, `.java` files and, for a class, journals
- A member's subclass overrides count; a row whose receiver is unknown is left out (the MCP tool lists those apart)
- Results shown in VS Code References panel

## Signature Help
- Shows parameter names inside method parentheses
- Triggered by `(` and `,`

## Workspace Analyzer
- On-demand full codebase scan
- Auto-runs on startup
- Respects active flags (test/swift/node files filtered)
- Pattern grouping for false positive identification
- Results in VS Code Problems panel + sidebar

## Semantic Tokens
- Highlights resolved class references (`this.ShortName`) as type tokens
- Highlights typed variables (assigned from `.create()`) as class tokens
- Marks `this.<property>` with a `permissioned` modifier when the property needs a permission to be read, written or listed; VS Code underlines it (`semanticTokens.permissions`, on by default)
- VS Code renders these with theme-aware colors for better readability

## Colour Swatches
- A swatch next to every CSS `$token` in a `css:` block whose resolved value is a colour (hex, `rgb()`/`rgba()`, `hsl()`/`hsla()`), and next to raw colour values written in declarations
- A token that does not resolve, or resolves to a non-colour, gets no swatch
- Picking a colour on a `$token` swatch leaves the token as written — the editor never replaces a token with a hex value. Raw values are offered back as hex, `rgb()` or `hsl()` (`documentColor`, on by default)

## Document Links
- Class ids in `extends:` / `requires:` / `implements:` / `refines:` / `of:` / `class:` / `view:` strings are clickable and open the class's file at its declaration
- In `javaCode` blocks and `.java` files a name opens what it means: a local, a member of its receiver's class, an imported class. A JDK name, or a receiver whose class is unknown, gives no answer. `.java` files need a client that sends them (the VS Code extension does not yet)
- In `.jrl` journals, `"class"` values, other string values naming a class (`"of"`), and class ids inside `serviceScript`/`javaCode`/client JSON are clickable too
- Unknown ids and classes with no file on record get no link (`documentLink`, on by default)

## i18n Translation
- Hardcoded `.add('...')` display strings get an "Extract to messages:" code action (plain, or with a seeded `messageMap`)
- With a reachable translation model, extraction can also translate on the spot, and a HINT flags `messages:` entries missing a configured language with a one-click translate fix
- Setup: [i18n.md](i18n.md)

## CodeLens
- **Missing translations**: a `messages:` entry short of a configured language gets a "N translations missing" lens; clicking it translates (`codeLens.i18n`, on by default — also needs `hints.i18nMissingLanguage`, since clicking is a translate)
- **Subclass counts**: each class gets a "N subclasses" lens (`codeLens.hierarchy`, off by default — informational only, nothing to click yet)

## Inlay Hints
Short read-only notes drawn inline in a model file (`inlayHints`, on by default):
- `×N refinements` after a class's `name:` — N other files refine the class
- `: String` after a property's name when it has no `class:` of its own — the type it inherits
- `overrides View` after a property's name when a superclass already declares it
- `🔒 read, write` after a property's name when it needs a permission whose flag is set elsewhere — on a superclass or an interface — and kept by this re-declaration; the tooltip names the permissions and the class that sets each flag

Types and overrides come from the booted class registry, so a property added
since the server started gets no hint until the class is reloaded. Journals
(`.jrl`) get none.

## Permissions
Who may see a property is set by flags that often sit on a superclass or an interface, out of sight. Four surfaces show them:
- Hover on a property names the permissions that grant each access, and the class that sets the flag
- `this.<property>` carries the `permissioned` semantic-token modifier (see Semantic Tokens)
- An inlay hint marks a re-declared property whose flag is set elsewhere (see Inlay Hints)
- The MCP tool `foam_permissions` (`{ symbol }`, a class or `Class.member`) lists every check the class drives, with the exact names to grant: flagged properties (read / write / update / column, each with the class that sets the flag), sections marked `permissionRequired` (`<class>.section.<name>`), and actions with `availablePermissions` / `enabledPermissions` / `confirmationRequiredPermissions`

Names are a class's short name and the member name, lowercased: the object's class for find, select and the detail view, the declaring class for predicates, the table's `of` for columns. `User.created` needs `user.ro.created` or `user.rw.created` to be read; on a subclass `Admin` it needs `admin.ro.created`. On an interface the class part is `<class>`, the implementing class: `CreatedByAware.createdBy` shows `<class>.column.createdby`.

## New Class
- `foam.scaffold.newClass` builds a new FOAM class file plus its `pom.js` `files:` entry as a single WorkspaceEdit — one undo step, nothing written server-side
- The license header is copied verbatim from a sibling `.js` in the same folder, and the package is derived from the path below `src/` (or below the nearest `pom.js`)
- Refuses to scaffold outside the workspace root the client opened

## Registration Lint
- `foam/lint` reports the registration a new class still needs in another file: a `pom.js` entry, the `ruleGroups.jrl` group its rule names, a `StrategyReference` entry. For the files it is given it also reports Java the build would refuse
- Runs only when asked (VS Code **FOAM: Lint Registrations** and on save, MCP `foam_lint`, `lint-cli.js`), so it has no `foam.features.*` flag; VS Code has its own `foam.lint.*` settings
- See [lint.md](lint.md)

## Feature toggles
- Every noisy feature above can be turned off: diagnostics, hints, completion, hover, semantic tokens, signature help, folding, colour swatches, document links, inlay hints, and each CodeLens
- Three layers, lowest precedence first: built-in defaults, a `foam-lsp.json` at the workspace root (team defaults, checked in), then the client's own `initializationOptions.foam` (one developer's editor settings)
- Read once at `initialize` — changing a flag takes effect on the next server restart
- Flags: [feature-toggles.md](feature-toggles.md)

## Additional LSP Features
- **Workspace Symbols** (`Cmd+T`): search all FOAM classes by name
- **Folding Ranges**: fold properties/methods/requires/etc. blocks
- **Code Actions**: "Did you mean X?" for unknown classes, fix wrong imports
- **TextMate Grammar**: Java syntax highlighting in `javaCode` blocks
- **Document Symbols**: outline of properties/methods, each with its full extent — breadcrumbs, sticky scroll and "select symbol" know where a member ends

## VS Code sidebar

- **Analysis**: run button, stats, auto-analyze on startup
- **Files with Issues**: expandable tree with clickable diagnostics
- **Registration**: foam-lint findings grouped by check, workspace-wide totals
- **Patterns**: grouped diagnostic patterns with counts
- **Active Flags**: js, java, web, test, node, swift — clickable toggles
- **Server Info**: indexed classes, files, property types

## VS Code extension parts

- `editors/vscode/src/` has one file per part; each says what it does at its top.
- `syntaxes/foam-js.tmLanguage.json` injects Java and CSS regions for `javaCode:`-style and `css:` template strings into `source.js`, and marks class-id keys and `foam.<X>(` calls. The CSS region is `meta.foam.css-block.js`, read by `source.css`.
- `syntaxes/foam-css.tmLanguage.json` is FOAM-only CSS syntax injected into that region: one rule, `self-class-selector`, so that `<<popup-title` or `^x:hover` opens a selector. Comments, strings, values and attribute selectors are excluded. No tokenizer is in the test suite; `editorFeatures` checks the wiring and runs the rule's patterns.
- Zed reads `css:` through the external `foam_css` tree-sitter grammar (`editors/zed-foam3/extension.toml`), whose `foam_class_selector` is a separate copy of that pattern.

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

## Known limitations

1. **Incomplete files**: a half-typed file is read by acorn-loose, so what it cannot recover is missing until the syntax is whole
2. **Java-only properties**: Properties added by Java code generation (not in JS model) can't be validated
3. **Flag toggle**: Changing flags shows a message but requires LSP restart to take effect
4. **Refinement properties**: Some properties added by refinements after class boot may not be visible
5. **Boot time**: 10 to 30 s to load all FOAM models on startup
