# Testing

Run from a foam3 or app root (`<FOAM-LSP>` is this checkout):

```bash
node <FOAM-LSP>/test/run.js            # all groups
node <FOAM-LSP>/test/run.js hover      # one group, or several: hover,completion
node <FOAM-LSP>/test/run.js foamTests  # the FOAM JSTests in src/test/, opt-in, run alone
```

The groups, in run order: `config`, `roots`, `foamIndex`, `utilities`, `completion`, `hover`, `diagnostics`, `i18n`, `codelens`, `scaffold`, `pom`, `navigation`, `java`, `jrl`, `lint`, `lintCli`, `vscodeLint`, `bareCatch`, `editorFeatures`, `typeHierarchy`, `usageIndex`, `callHierarchy`, `pomValidation`, `pomNavigation`, `mcp`, `dispatch`, `classify`, `typing`, `ftypechecks`, `cli`, `textStore`, `infer`, `inferServer`, `guides`. The list is `CATEGORIES` in `test/run.js`.

- A healthy run ends with a `SUMMARY` section and `N passed, M failed`. A run with no `SUMMARY` line failed to boot.
- The run stops itself after 240 s. On a busy machine run fewer groups, and run a failed group again alone before you read it as a bug: the worker, dispatch and provider timeouts trip under load.
- Do not pipe a run through `tail`: it cuts the failing lines. Write the log to a file and search it for `✘`.
- A run reads the checkout's sources from one file (`lib/textStore.js`); a file changed since is read from disk. `FOAM_LSP_NO_CACHE=1` reads all from disk.
- `guides` checks that the guides still name things that exist (`test/guides.js`).
- `vscodeLint` passes with nothing run when `editors/vscode/node_modules` is missing.
- CI (`.github/workflows/test.yml`) runs all groups and `foamTests` on foam3 `development` and on the oldest supported commit.

## A tool with a stubbed client

`test/mcp.js` starts no server: it calls `mcp.callTool(stub, ROOT, name, args)`, and the stub is an object with
the `FoamLSPClient` methods the tool uses, for most `{ request: async function(method, params) { ... } }`.
To run the client's own method (`getDiagnostics`, `syncFiles`), make one with
`Object.create(mcp.FoamLSPClient.prototype)` and replace `whenReady`, `_notify` and `_rawRequest`.
An asynchronous test joins the promise the file exports (`lintSyncDone`), or the run ends before it.

## Benches

The scripts in `bench/` judge answers against recorded truth, and time them. Each file's top comment says how to run it: `answers.js`, `checks.js`, `classes.js`, `cli.js`, `cold-calls.js`, `cold-start.js`, `completion.js`, `declarations.js`, `definition.js`, `hover.js`, `infer.js`, `java.js`, `keys.js`, `references.js`, `rest.js`.
