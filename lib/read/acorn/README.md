# Copied parser

| File | Package | Version | Licence |
|---|---|---|---|
| `acorn.js` | acorn `dist/acorn.js` | 8.19.2 | MIT, `LICENSE` |
| `acorn-loose.js` | acorn-loose `dist/acorn-loose.js` | 8.5.2 | MIT, `LICENSE-loose` |

From the npm registry tarballs (https://github.com/acornjs/acorn). Two lines of `acorn-loose.js`
are changed: it requires `./acorn` instead of `acorn`, and `readToken` takes all the text after an
unterminated template as one token instead of one line, so that it does not scan to the end once
for each line (8.5.2 is the newest release). To update, copy the same files from the new tarballs
and make those changes again.
