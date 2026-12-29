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
| `src/index.ts`          | Entry. Returns four Vite plugins: scripts, colors, CSS marking, output   |
| `src/tools.ts`          | What the `squeezekit` command uses from this package                     |
| `src/options.ts`        | Option types with their editor documentation, defaults and checks        |
| `src/context.ts`        | What the steps share in one build, and the decision how to divide a font |
| `src/scan.ts`           | Reads the text of the project                                            |
| `src/characters.ts`     | Which characters belong in the first file                                |
| `src/data/languages.ts` | Characters of 481 languages, created by a script. Do not edit it         |
| `src/pieces.ts`         | Divides characters, and knows how browsers put letters together          |
| `src/icons.ts`          | Divides icon fonts, and decides which icons the project uses             |
| `src/emoji.ts`          | Divides fonts with emoji, so that each emoji is complete in one file     |
| `src/ligatures.ts`      | Reads names of icons, such as `home`, and emoji of several characters    |
| `src/words.ts`          | Finds everything in the project that could be the name of an icon        |
| `src/ranges.ts`         | Reads and writes `unicode-range`                                         |
| `src/font.ts`           | HarfBuzz, WOFF and WOFF2, and measuring                                  |
| `src/colors.ts`         | Writes the tables with colors again, for the glyphs that are left        |
| `src/tables.ts`         | Reads and writes the list of tables in a font                            |
| `src/imports.ts`        | Finds the font files of a stylesheet, also behind `@import`              |
| `src/syntax.ts`         | Reads `@font-face` rules                                                 |
| `src/stylesheets.ts`    | Replaces fonts in finished CSS                                           |
| `src/scripts.ts`        | Replaces fonts that scripts import                                       |
| `src/uses.ts`           | Finds out what a script does with a font                                 |
| `src/fallback.ts`       | Fallback fonts, and their place in `font-family`                         |
| `src/html.ts`           | `<style>` and preload links in HTML files                                |
| `src/preload.ts`        | Adds preload links for the fonts that the first view of a page needs     |
| `src/cascade.ts`        | Decides which font an element gets, like a browser does                  |
| `src/selectors.ts`      | Reads CSS selectors, and finds out if an element matches                 |
| `src/report.ts`         | What is printed after a build                                            |

## Rules

- The license is BUSL-1.1, see [the license in simple words](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md). Do not call the project open source. Do not copy code from other projects, because company licenses are sold.
- Do not change the terms in `LICENSE` below the parameters. The Business Source License forbids it.
- Never lose a character or an icon with `'split'` or `'all'`. `missingIn` checks every new file.
- Only `icons: 'used'` removes icons, never `characters: 'used'`. A missing icon is a visible mistake.
- A font in a script stays one file with all characters, unless `characters` is `'used'`. Its icons always stay.
- Leave a font as it was when something about it is not understood, and say why in the report.
- Only add dependencies that are maintained and have a permissive license, such as MIT or Apache 2.0.
- Never delete files from the cache of a user.
- Write short sentences in simple English.

## Things that are easy to get wrong

- The name of the CSS file is decided before the fonts exist. `id` in `src/context.ts` has to contain everything that changes them.
- For the same reason, the same input has to give the same bytes. `@napi-rs/woff-build` 1.0.1 is twice as fast as `woff2-encoder`, but writes random bytes at the end of some files. Compare many different fonts in one process before you change the encoder. One font again and again does not show it.
- `id` only contains `app` when it is on. Otherwise all websites would get new names for the same CSS files.
- Only `app` may remove files from the output. On websites, a server can still use the originals.
- A rule can name one font in several formats. Browsers only load the first one they know, but an app contains all of them. So with `app`, `replaced` also gets the others, and a WOFF2 that stays as it is loses them. With `tech()`, some web views need the others.
- Raise `VERSION` in `src/context.ts` when the same options give other files or other CSS.
- When ranges overlap, the last `@font-face` rule wins. The rest comes first, so its ranges can be short and include characters of the first file.
- With `z` and a loose accent in the range of a file, Chrome builds `ź` from both, and never loads the file with the real one. So accents are in the range of the rest, and `divide` adds all letters that could be built.
- Safari looks for the accent in the file of the letter, and ignores the range. So `hiddenAccents` puts accents into the file, but not into its range.
- Test changes to accents in Chrome and Safari, with letters in both forms (`normalize('NFC')` and `'NFD'`). Compare single letters without kerning, because kerning does not work across files.
- The scan also reads `public/` and scripts in the root. A test page that contains `Ł` has `Ł` in its first file.
- Invisible characters, such as spaces and line breaks, are always in the first file. Otherwise they load the rest on every page.
- Since Vite 8.4, references to assets with a query or `#` have a second part: `__VITE_ASSET__<22 characters>_<24 characters>__`.
- A wrong preload link is worse than none. When `src/preload.ts` does not know something, it adds no link and says why.
- Browsers only warn about an unused preload when no `@font-face` rule names the file. So no warning does not mean that the link is right. Compare it with the fonts that the page loads without the link, on a small and on a large screen.
- A preload link needs the same URL as the CSS, or browsers load the font twice. `renderBuiltUrl` can give other URLs for HTML files, so `resolveUrl` reads the one in the CSS.
- `bundle` does not contain files that the same `generateBundle` created. That is why `src/index.ts` remembers their sizes.
- `readStyles()` in `@squeezekit/core/pages` finds everything that a page could load, for a budget. It does not know which text gets which font, so it is not enough for preload links.
- Compare `src/cascade.ts` with `getComputedStyle()` in a browser when you change it. Random pages with random CSS find mistakes fast. They need `<meta name="viewport">`, or phones are 980 pixels wide.
- `id` does not contain `preload`, because it only changes HTML files.
- Rolldown calls `buildStart` again for each output. A new context there reads the files of the first output, gives the stylesheet another name, and the HTML keeps the old one. So `watchChange` starts a new one.
- Which icons are used has to be known in `transform`, because the name of the CSS file depends on it. The finished output can only give a warning.
- A stylesheet with icons gets a second mark, `#sqk-<id>_<icons>`. One without icons keeps a single one, so its name does not change.
- Stylesheets name all icons, also a Sass file in the project that defines them. So they never say that an icon is used, except for `content` in other stylesheets, `composes` and `@extend`.
- Normal words are names of Material Icons. In six projects, 121 to 396 of 2,122 names were somewhere in the code. So a name of a ligature has to stand alone.
- Browsers take the height of a line from the first font whose range contains a space, even when the font has none. Without a space in the range of the first file, icons move by a few pixels.
- HarfBuzz keeps every ligature that the letters of a font can write, and that is all of them. `glyphs` in `subset()` turns this off, so every glyph has to be in the list, also those that features show. `lostNames` checks the result.
- Some icon fonts have more ligatures than their table can address, such as `lucide-static` 1.96. HarfBuzz and browsers ignore such a table, and `subset()` leaves it out.
- HarfBuzz in `harfbuzzjs` 1.6 removes all tables with colors when it makes a font smaller, without an error. `src/colors.ts` writes them again. When a new version keeps them, compare both before you remove that file.
- `changedIn` compares the glyphs of every character and every emoji before and after. An error in one emoji of 3,700 is easy to miss, so compare all of them as pixels too, in Edge or Chrome and in Safari. Chrome shows `COLR` and `CBDT`, and Safari shows `COLR` version 0, `sbix` and `SVG`.
- Glyphs get new numbers. With the old ones, a small file has long empty tables, and browsers refuse a WOFF2 file that gets more than 100 times larger. The numbers are also in `sbix` and in the names inside of SVG.
- Fonts with pictures only have an outline for the missing glyph, and HarfBuzz removes it. Browsers then refuse the font because of an empty `glyf` table. `OUTLINE_OF_MISSING` keeps it.
- `slice()` of a `Buffer` does not copy. TTF files are read into one, so writing into a part of it changes the font for all other files.
- Safari takes the last rule that has the first character of an emoji, and its file has to know all others. Chrome takes the last rule that has all characters, and loads every file on the way that has one of them. So `src/emoji.ts` keeps families together, and puts files with shared characters last.
- Many fonts with emoji have no glyph for `U+FE0F`, only a list of characters in `cmap` that it can follow. HarfBuzz keeps the list when `U+FE0F` is in the characters of the new file and one character of the list is there. Without it, Safari shows its own emoji. That is why nearly every file has a `#`, which is not in its range.
- Without `U+FE0F`, Safari looks for `❤`, the joiner and `🔥` one by one. The first file has the joiner, so it needs the other two as well.
- A stylesheet with fonts that have colors or emoji gets `COLOR_ID` as another mark. Raise `COLOR_VERSION` when only these fonts give other files. After Vite has read a stylesheet, a URL does not tell which file it was, so `src/imports.ts` looks for the fonts before that. Fonts with colors that it does not find stay in one file. Otherwise the same name would stand for another stylesheet.
- WOFF2 needs up to 13 seconds for one file of a large font with emoji. `toWoff2` does this in threads. They use the same encoder, so the bytes are the same.
- Compare icons in a browser as pixels, before and after. Test one font with classes, one with words and one with two colors.
- Not everything that loads a font knows WOFF2. opentype.js, troika-three-text, the TTFLoader of three.js, jsPDF and p5.js do not. So `src/uses.ts` has to prove that a font goes to a browser. When a step is not clear, the font stays.
- Before you add an engine to `LOADERS` in `src/uses.ts`, read in its code how it loads fonts, and which names of files it accepts.
- Browsers ignore a wrong `format('truetype')` when the file is WOFF2, in CSS and in `new FontFace()`. Phaser always writes it. They refuse formats they do not know, such as `format('ttf')`, with every file.
- PixiJS makes the name of a font from the name of its file. The new file has the same name, except when `safeStem` has to change it. Such a font stays as it is.
- A server and a browser need the same URL for a font. So `src/scripts.ts` always uses the context of `client`.
- `id` does not contain `scripts`, because it does not change any CSS.
- In `'auto'`, a broken font in a script is only a warning. Nobody asked for a change, and the build worked before.
- `package.json` has `sideEffects: false`, and this counts for the projects in `test/.tmp` too. A script that another one imports there has to export something that is used, or Rolldown removes it.
- Import only types from `vite` in `@squeezekit/core`. While you develop, it can be a link, and would load a second copy of Vite.

`docs/options.md` has to match `src/options.ts`. `test/docs.test.ts` checks this, and also examples and links in the documents.
