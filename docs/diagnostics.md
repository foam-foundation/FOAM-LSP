# Diagnostics

## Adding a check

1. Add check in `DiagnosticsHandler.validateModel_()`
2. Read model fields directly (e.g., `model.extends`, `model.properties`); they are those of `lib/read/models`
3. Use `this.classKnown_(id)` to check class existence: any declared class, loaded or not. Before reporting a member as missing, ask `index.membersUnknown(classId, model)`
4. Take the position from the tree (`model.node_`, `lib/read/declarations`) and pass it to `this.addDiag_()`
5. Add the test to `test/diagnostics.js`; see `.claude/skills/add-feature/SKILL.md`

## Tags and related locations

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
bare handler (tests, other tooling) has none and sends neither. An empty pull
answer means checked and clean: a file that cannot be read or checked answers an
error. A kind of file nothing checks (`.java`) answers an empty list with `foamUnchecked: true`. The MCP server pulls, so it waits for the check. The MCP
client declares `relatedInformation: false` and no `tagSupport`, so agents
see neither.

| Code / message | tags | relatedInformation |
|---|---|---|
| `Unused CSS class '^x'` | UNNECESSARY | — |
| `deprecated-class` (HINT) — any class reference in a model (extends/requires/of/implements/class:) to a class whose source model has `deprecated:` | DEPRECATED | the class declaration |
| `deprecated-property` (HINT) — a key of `X.create({…})` / `.tag(this.X, {…})` naming a property declared `deprecated:` on X or an ancestor | DEPRECATED | the property declaration |
| `deprecated-property` (HINT, `JrlHandler`) — a journal row key (`"wizardView": …`, bare `wizardView: …`, nested objects with their own `class` included) naming such a property | DEPRECATED | — |
| `'V' is not a valid <Enum> value` | — | the enum declaration |

`deprecated:` is an author convention, not a Model property — the registry
drops it (`foam.u2.DetailView`'s `model_.deprecated` is undefined), so
`FoamIndex.getDeprecation(classId, opt_propName)` re-reads the class's source
file with `FileModelCache.parseFileModels` (`rawModelOf_`), mtime-cached; a
file whose text lacks the word `deprecated` is cached as markerless without
being parsed. So a property's OWNER is found in the registry
(`cls.model_.properties` up the extends chain) and only that owner's file is
read — a subclass re-declaring an ancestor's deprecated property owns it and
gets no hint. Diagnostics, completion tags and hover all ask this one method.
`true` and a string (`'Use X instead.'`, appended to the message) both count.
No `codeDescription`: foam3 has no per-code documentation URL to point at.

Only the marker counts. A property deprecated in prose alone — `Menu.authenticate`
(`foam3 src/foam/core/menu/Menu.js`, "now legacy … proxied to
authorizationStatus"), `CronSchedule`'s `documentation: 'deprecated, replaced by
hours'` — gets no signifier until its model says `deprecated: 'Use X.'`.

The journal check costs nothing on a journal with no deprecated key: the
`JrlGrammar` key harvest (which places the HINT) runs only after the evaluated
entries named one, lookups are memoized per class + property for the run, and
journals over `JrlHandler.maxJrlGrammarSize` (1 MB) are skipped.

## A fallback leaves a trace

Anything that catches an error and falls back calls
`require('./logError').logLspError(context, err)` on the way. The reason is
diagnosis, not tidiness: a silent catch makes a broken index and a class
nobody references produce the same answer, an empty list, and no editor shows
the difference. `context` names the operation and its subject
(`'jrl usage index for ' + file`), so the trace says which file or class
dropped out. The `bareCatch` test category counts the empty catches in
`src/`, `bin/`, `lib/` and `editors/` and fails when the count grows past its
baseline (`node <FOAM-LSP>/test/run.js bareCatch`); a file opts out with a
`// foam-lint-ignore: bare-catch` line of its own saying why.

The same rule shapes the counters: `WorkspaceAnalyzer` reports a file it could
not analyze as `filesFailed` rather than counting it scanned, and a failed
read of member positions is not cached, since a cached
null is a permanent silent empty.

Reference rows pass `References.unique_()`, which keeps one row per position.
