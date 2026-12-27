# How it works

1. **Collect characters.** The plugin reads the text files in the Vite root: source code, translations, Markdown. It skips `node_modules`, tests and files that Git ignores. `&ccedil;` and `\u00e7` count as `ç`, and each letter counts as uppercase and lowercase. The letters of your languages, [`keep`](options.md#keep) and ASCII are added.
2. **Mark fonts.** While Vite compiles CSS, each font URL in `@font-face` gets a mark. It contains a fingerprint of the characters and options, so that the CSS file gets a new name when they change.
3. **Divide fonts.** HarfBuzz creates the first file and the rest. Ligatures, kerning and other features stay. When the first file would not be at least 10% and 2 kB smaller, the font stays in one file.
4. **Write WOFF2.** Finished files go to a cache, so the next build is fast.
5. **Change the CSS.** Each `@font-face` becomes two, with a `unicode-range` that tells browsers when to load which file. Then come the fallback fonts, and their names are added to `font-family` and to variables such as `--font-sans`.

## What to know

**Canvas.** Browsers do not wait for a font when a script draws text, and only load a second file when it is needed for the first time. Load the font with the text before you draw it, or use `characters: 'all'` for this family:

```js
await document.fonts.load('24px "Besley Variable"', userName)
context.fillText(userName, 0, 24)
```

**Fonts in scripts.** The plugin only changes fonts in `@font-face` rules, not those that a script loads with `new FontFace()`.

**Kerning.** Browsers do not adjust the space between two letters from different files. With `'split'`, a rare letter can stand a little closer to a common one, or a little farther away. Add the language to [`languages`](options.md#languages) if it matters.

**Scripts whose letters connect.** Letters in Arabic, Hebrew, Hindi, Thai and similar scripts change with their neighbors. Each of these scripts stays together in one file.

**Accents.** `ñ` can also be written as `n` and a tilde of its own. Chrome shows both in the same way. Safari puts them together itself, as it does with the original font, and can use another font for some letters.

**Fonts that stay as they are.** Color fonts are not divided. Fonts whose settings forbid embedding or subsets are not changed at all. The report with [`report: 'verbose'`](options.md#report) says why.

**Licenses of fonts.** The new files keep the copyright and license texts of the font. Some licenses forbid changed files, or changed files with the same name, called "Reserved Font Name" in the SIL Open Font License. Check the license, and use [`exclude`](options.md#exclude) if you must not change a font.

**Original files.** They stay in the output, because a server or a script may still use them. Browsers do not load them.

**Preload.** Links such as `<link rel="preload" as="font">` in HTML files point to the first file after a build.
