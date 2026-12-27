# Feature toggles (FeatureConfig)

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

**Restart-only, by design.** Feature flags are read once, at `initialize`.
There is no live-reload: editing `foam-lsp.json`, flipping
a VS Code setting, or changing Zed's `initialization_options` does nothing
until the server restarts. This mirrors the existing i18n provider-detection
rule (probed once at boot) rather than adding a second reload mechanism.

`caps.*Provider` flags in the `initialize` response are only ever ADDED when
a feature is on, never sent as `false` — a client that never sees the
capability never sends the request, so a disabled feature costs nothing at
all.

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
from the boolean `features` map — see [i18n.md](i18n.md) for what each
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
settings a human editor happens to have. What a tool reports does follow
`foam-lsp.json`: with `diagnostics.java: false` there, `foam_diagnostics` lists
no Java findings. This is intentional, not an
oversight: the flags exist to let a human tune their own editor's noise
(fewer squiggles, no hierarchy lens cluttering a file), not to restrict what
an agent can ask the server to do. Guards that protect a *shared* resource
rather than tune per-client noise — `hints.i18nMissingLanguage` gating
translation code actions, `translationReady` gating unsolicited scans — still
apply on the MCP lane too, since those live inside the handler logic
(`I18nHandler`, `CodeActionHandler`) rather than in capability advertisement.

## Client settings

VS Code settings are under `foam.features.*` and `foam.i18n.*`; Zed uses `lsp.foam3-lsp.initialization_options`. Team defaults are a `foam-lsp.json` at the workspace root:

```json
{
  "features": { "codeLens.hierarchy": true, "diagnostics.java": false },
  "i18n": { "languages": ["fr", "de"], "model": "translategemma:4b" }
}
```
