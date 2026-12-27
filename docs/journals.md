# Journal files (.jrl)

A journal is not valid JavaScript (FOAM's triple-quoted values are a syntax error), so `src/JrlLoader.js` cuts it into entries on the grammar's entry starts and evaluates each alone. `src/JrlGrammar.js` harvests positions, `src/JournalEntryIndex.js` looks up services and entries, `src/handlers/JrlHandler.js` does hover, tokens and diagnostics. Which journals each lookup reads: [index.md](index.md), "Journals and services".

## Rows as FOAM reads them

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
| `jrl-row-unparsed` | ERROR | the row's object does not parse: skipped. Strings read as FOAM's `StringParser` reads them (`jsonStrings_`): `"""`, `"`, `'` and backtick strings are plain text with `\` escapes, so `${...}` in a backtick string is text, not a template. FOAM reads a row without its last character, so `p({...}` with no `)` loses its `}`: flagged, with its own fix |
| `jrl-row-trailing` | ERROR | text after the object's closing `}` (other than `)`, `;`, a `//` comment): dropped with no error, e.g. a key after the `}`, or two rows on one line (its own fix: a line of its own) |
| `jrl-rows-no-id` | WARNING | two or more rows of one class with no id (read from the class's id axiom, since an id may be computed): a replay merges them into one row, each key keeping the last row's value |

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
