# Vendored test tools

Used only by the node tests (`tests/lint/free-identifiers.test.js`), never served. RaceWorks has no package.json, so
these are copied in unchanged from the npm tarballs (`npm pack <name>@<version>`), each with its own package.json and
licence. Only the file each package's `main` names is kept.

| Package | Version | Licence | Kept |
|---|---|---|---|
| acorn | 8.19.0 | MIT | `dist/acorn.js`, `LICENSE` |
| eslint-scope | 7.2.2 | BSD-2-Clause | `dist/eslint-scope.cjs`, `LICENSE` |
| esrecurse | 4.3.0 | BSD-2-Clause (in the file's header) | `esrecurse.js` |
| estraverse | 5.3.0 | BSD-2-Clause | `estraverse.js`, `LICENSE.BSD` |

To update one: `npm pack <name>@<version>`, unpack, and copy the same files over.
