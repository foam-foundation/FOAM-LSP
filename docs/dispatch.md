# Request routing in server.js

`handleMessage` consults `DOC_REQUESTS` before it reaches its `switch`. That
table holds the document-scoped requests that are all answered the same
way — look up the open document, answer an empty value if the request does not
apply to it, call one handler inside a try, answer the empty value again on a
throw. Only four things differ per request, so a row declares only those:

| Field | Meaning |
|---|---|
| `run(doc, params)` | the handler call, the only required field |
| `list: true` | the empty answer is a fresh `[]`; absent means `null` |
| `anyDoc: true` | any open document will do; the default requires a FOAM class file |
| `java: true` | a `.java` file is answered too |

A client that sets `initializationOptions.errorsAsErrors` (the MCP server does) gets an
error instead of the empty value when a handler throws (`failed` in `src/server.js`).
A thrown error with `refusal: true` reaches every client with its message: `rename` does so
when it cannot read a file that may use the class.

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
