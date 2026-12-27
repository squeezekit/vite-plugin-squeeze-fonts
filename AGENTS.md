# Working on this repository

`@squeezekit/vite-plugin-squeeze-fonts` is a Vite plugin that makes web fonts smaller. This file is for people and AI agents who change it. To use it, read [README.md](README.md).

## Commands

```bash
npm install
npm test                                     # all tests
npx vp test run test/pieces.test.ts          # one file
npm run check                                # formatting, lint and types
npm run fix                                  # fix formatting and lint
npm run build                                # dist/, with tsdown
node scripts/languages.mjs                   # creates src/data/languages.ts from Unicode CLDR
```

Run `npm run check` and `npm test` before you say that something is done.

## Code

| File                    | Task                                                                     |
| ----------------------- | ------------------------------------------------------------------------ |
| `src/index.ts`          | Entry. Returns two Vite plugins: CSS marking and output                  |
| `src/tools.ts`          | What the `squeezekit` command uses from this package                     |
| `src/options.ts`        | Option types with their editor documentation, defaults and checks        |
| `src/context.ts`        | What the steps share in one build, and the decision how to divide a font |
| `src/scan.ts`           | Reads the text of the project                                            |
| `src/characters.ts`     | Which characters belong in the first file                                |
| `src/data/languages.ts` | Characters of 481 languages, created by a script. Do not edit it         |
| `src/pieces.ts`         | Divides characters, and knows how browsers put letters together          |
| `src/ranges.ts`         | Reads and writes `unicode-range`                                         |
| `src/font.ts`           | HarfBuzz, WOFF and WOFF2, and measuring                                  |
| `src/syntax.ts`         | Reads `@font-face` rules                                                 |
| `src/stylesheets.ts`    | Replaces fonts in finished CSS                                           |
| `src/fallback.ts`       | Fallback fonts, and their place in `font-family`                         |
| `src/html.ts`           | `<style>` and preload links in HTML files                                |
| `src/report.ts`         | What is printed after a build                                            |

## Rules

- The license is BUSL-1.1, see [the license in simple words](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md). Do not call the project open source. Do not copy code from other projects, because company licenses are sold.
- Do not change the terms in `LICENSE` below the parameters. The Business Source License forbids it.
- Never lose a character with `'split'` or `'all'`. `missingIn` checks every new file.
- Leave a font as it was when something about it is not understood, and say why in the report.
- Only add dependencies that are maintained and have a permissive license, such as MIT or Apache 2.0.
- Never delete files from the cache of a user.
- Write short sentences in simple English.

## Things that are easy to get wrong

- The name of the CSS file is decided before the fonts exist. `id` in `src/context.ts` has to contain everything that changes them.
- For the same reason, the same input has to give the same bytes. `@napi-rs/woff-build` 1.0.1 is twice as fast as `woff2-encoder`, but writes random bytes at the end of some files. Compare many different fonts in one process before you change the encoder. One font again and again does not show it.
- Raise `VERSION` in `src/context.ts` when the same options give other files or other CSS.
- When ranges overlap, the last `@font-face` rule wins. The rest comes first, so its ranges can be short and include characters of the first file.
- With `z` and a loose accent in the range of a file, Chrome builds `ź` from both, and never loads the file with the real one. So accents are in the range of the rest, and `divide` adds all letters that could be built.
- Safari looks for the accent in the file of the letter, and ignores the range. So `hiddenAccents` puts accents into the file, but not into its range.
- Test changes to accents in Chrome and Safari, with letters in both forms (`normalize('NFC')` and `'NFD'`). Compare single letters without kerning, because kerning does not work across files.
- The scan also reads `public/` and scripts in the root. A test page that contains `Ł` has `Ł` in its first file.
- Invisible characters, such as spaces and line breaks, are always in the first file. Otherwise they load the rest on every page.
- Since Vite 8.4, references to assets with a query or `#` have a second part: `__VITE_ASSET__<22 characters>_<24 characters>__`.
- Import only types from `vite` in `@squeezekit/core`. While you develop, it can be a link, and would load a second copy of Vite.

`docs/options.md` has to match `src/options.ts`. `test/docs.test.ts` checks this, and also examples and links in the documents.
