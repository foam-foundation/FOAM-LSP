# Registration lint

Registration-completeness lint — catches the "authored the class, forgot the
separate registration entry" bug class: a Rule whose `ruleGroup` is defined
nowhere, a StrategyReference pointing at a missing class, strategy
implementors with no StrategyReference entry, and POM membership. These are
cross-file checks the per-file diagnostics above can't see (`LintHandler.js`).

## The checks

| Check | Severity | Consequence |
|---|---|---|
| `pom-membership` | ERROR | `foam.CLASS`/`ENUM`/`INTERFACE` file in no `pom.js` (never compiles into a build), or a `pom.js` entry pointing at a missing file |
| `rule-group` | ERROR (WARN if the group is defined only in a *different* deployment dir) | `rules.jrl` entry's `ruleGroup` isn't defined in a reachable `ruleGroups.jrl` — the rule never runs, and the server only logs `RuleGroup not found` at startup. A rule with no `ruleGroup` takes `default` and is not flagged |
| `typing` (only when named) | WARN | A property with no class, a method argument with no type, an import with no type, a DAO import with no `of` (`TypingChecker`, the same rules as the `diagnostics.typing` warnings). The fix names a class when the property's value says it |
| `journal-rows` (only when named) | ERROR where the row is lost, WARN otherwise | The journal diagnostics (`JrlHandler`): a row FOAM's reader cannot use (split over lines, not a row, does not parse, text after its `}`, rows with no id), an unknown class, an unknown key. Journals over 2 MB are skipped |
| `java-names` (when named, or when the run names its files) | ERROR | Java the compiler refuses, found without a build (`JavaBlockValidator`): a `javaImports` entry or a full class name in the Java that no model or `.java` file declares, `super.x()` in a class that extends nothing, and a short class name that nothing imports. See [What `java-names` does not say](#what-java-names-does-not-say). The editor shows all but the last, which a half-typed name would set off |
| `strategy-ref` | ERROR for a jrl entry pointing at a class in no pom at all; WARN for an entry pointing at a class that is registered but flag-gated (e.g. `js&test` — not loaded under current flags); WARN for a strategy implementor with no `StrategyReference` entry | ERROR case is a stale/typo'd entry; flag-gated WARN is usually expected for test-only strategies; no-entry WARN makes the class invisible in the Rule-creation UI (often intentional for jrl-only actions) |

### What `java-names` does not say

It runs unasked with `--diff` and fails the run, so where it can not know, it is silent:

- A model that imports a jar's package whole, `org.x.*` or `jakarta.servlet.*`: a class of a
  jar is in no index, so none of the model's short names is checked. The same for
  `static java.util.Map.*` and `java.util.Map.*`, which bring in member classes.
- A `javaImports` entry or a full class name in a package that neither FOAM nor the project
  has: `java.util.Lisst` is not reported.
- A model with a Java class above it (`javaExtends`), which may have member classes of any name.
- A model beside a `foam.OpenAPI` spec, whose classes only the build knows.
- An annotation, the Java of a class under `classes:`, and Java under a key that does not
  start with `java`, such as `ruleF:`.
- A name that can be a constant: one all in capitals before a dot (`UUID.randomUUID()`), and
  one that a property of the model has as its constant (`PM`, beside a property `pm`).
- An import the model lacks and one of its `mixins:` has: the build copies it into the class,
  so this is no mistake.

The classes of Java's own `java.*` and `javax.*` packages are in `lib/jdkClasses.json`, so
`java.util.*` imported whole hides nothing. The list is made from Java 27, with the classes
that Java 8 to 26 had in the same packages. Code that is built for an older Java can
thus use a newer class with no error here. A class newer than the list is an error where
its package is imported whole, or where it is one of `java.lang`; an import of the class by its
full name ends the error, and beside a package imported whole the fix says so and names the
Java of the list. To make the list again, with the newest JDK:

```bash
java lib/JdkClasses.java > lib/jdkClasses.json
```

## `foam/lint` request

```
foam/lint  { scope?: 'all' | 'paths', paths?: string[], checks?: string[],
             strategyTargets?: string[] }
        →  { findings: [{ check, severity, path, line, message, fix? }] }
```

- `scope: 'paths'` (with `paths`) keeps the findings a change to those files
  can have caused — pass `git diff --name-only <ref>` output for a
  diff-scoped run; the LSP itself never runs git. A finding is kept when it
  sits in one of the paths, when the paths include a file its check reads
  (`rules.jrl` or `ruleGroups.jrl` for `rule-group`;
  `strategyReferences.jrl` for `strategy-ref`), or when it is
  about a strategy class whose file is among the paths. Renaming a group in
  `ruleGroups.jrl` thus reports every `rules.jrl` that still names the old id,
  and deleting a strategy class reports its now-dangling entry.
  `pom-membership` keeps only findings in the paths: every `pom.js` feeds
  every orphan finding, so adding a class with its entry reports nothing
  about other orphans; an entry removed from a pom shows on a full run.
- `checks` restricts which checks run (default: the three registration
  checks, and `java-names` in a `paths` run, foam3's files included;
  `typing` and `journal-rows` run only when named).
  Unrecognized check names throw rather than silently returning clean.
- `strategyTargets` extends the `strategy-ref` implementor scan beyond the
  default `['foam.core.ruler.RuleAction']`.

## MCP tool: `foam_lint`

Exposed by `editors/mcp/server.js` with params
`{ scope?, paths?, checks?, strategyTargets? }`, forwarding straight to
`foam/lint`. Output is compact text: one `SEVERITY  check  path:line` header
per finding with an indented message (and `fix:` line when present),
followed by an `N error(s), M warn(s)` summary.

## CLI

```bash
node <FOAM-LSP>/bin/lint-cli.js [--diff <ref>] [--checks a,b]
     [--strategy-targets x,y] [--format text|json] [--strict]
```

Run from the FOAM project root (the dir containing `pom.js` + `foam3/`).
Boots pmake directly (no LSP server) — pays the ~30s index boot per run;
fine for CI/pre-push, not per-commit hooks. `--diff <ref>` runs
`git diff --name-only <ref>` (plus untracked files) and scopes findings to
those paths, as `scope: 'paths'` above.

Exit codes:
| Code | Meaning |
|---|---|
| `0` | Clean, or warnings only (without `--strict`) |
| `1` | Errors present, or (with `--strict`) any warnings present |
| `2` | pmake boot failure, or `lint()` threw (e.g. an unrecognized `--checks` name) |

## Suppressing a finding

Add `// foam-lint-ignore: strategy-ref` anywhere in the implementing class's
file to suppress the "no StrategyReference entry" warn for that class —
for strategy implementors that are intentionally jrl-only and never
surfaced in the Rule-creation UI.

## VS Code

The extension paints findings into its own `foam-lint` diagnostic collection —
separate from the `Analyze Workspace` diagnostics, so it refreshes on its own
cadence and can be switched off independently. It lints once at startup and
again (debounced) after every `.js`/`.jrl` save, and adds a `Registration`
section to the FOAM sidebar grouped by check.

| Setting | Default | Meaning |
|---|---|---|
| `foam.lint.enable` | `true` | master switch |
| `foam.lint.checks` | `rule-group`, `strategy-ref` | `pom-membership` is off by default — on a mature workspace it reports hundreds of pre-existing findings |
| `foam.lint.scope` | `openFiles` | which findings become diagnostics; `workspace` shows all. The sidebar always shows workspace-wide totals |
| `foam.lint.strategyTargets` | `[]` | extra implementor targets for `strategy-ref`, set per project in `.vscode/settings.json` |

Commands: **FOAM: Lint Registrations** (also the checklist button on the FOAM
sidebar) and **FOAM: Clear Lint Findings**.

The sidebar caps each check at 100 leaves and closes the list with an
`… and N more` item; set `foam.lint.scope` to `workspace` to see every finding
in the Problems panel, or run `lint-cli.js` for the full list.

Two honest limitations worth knowing about: the `vscodeLint` test category
compiles the extension and tests the pure model only — on a machine without
`editors/vscode/node_modules` it reports 0 passed / 0 failed and the
suite still goes green, so a green run there does not mean the lint model was
exercised. And the sidebar — both its counts and its leaf icons — treats any
severity that is not `'error'` as a warning; today `foam/lint` only emits
`'error'` and `'warn'`, so this is exact, but a future third severity would
silently land in the warning bucket.
