# Copied parser

| File | Package | Version | Licence |
|---|---|---|---|
| `acorn.js` | acorn `dist/acorn.js` | 8.19.2 | MIT, `LICENSE` |
| `acorn-loose.js` | acorn-loose `dist/acorn-loose.js` | 8.5.2 | MIT, `LICENSE-loose` |

From the npm registry tarballs (https://github.com/acornjs/acorn). One line is changed:
`acorn-loose.js` requires `./acorn` instead of `acorn`. To update, copy the same files from the
new tarballs and make that change again.
