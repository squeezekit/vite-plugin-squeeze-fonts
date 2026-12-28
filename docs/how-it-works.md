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

**Original files.** They stay in the output, because a server or a script may still use them. Browsers do not load them. Only [`app`](options.md#app) removes them, unless a script, a stylesheet or an HTML file of the build still uses them.

**Preload.** Links such as `<link rel="preload" as="font">` in HTML files point to the first file after a build. The plugin can also [add them](#preload-links).

## Preload links

With [`preload: true`](options.md#preload), the plugin adds links to the HTML files of a build, behind the CSS. It works on the finished files, when all names are known:

1. It reads the stylesheets of the page, also those in `<style>` and in `public/`, and decides like a browser which font each text gets. It does this for a phone and for a laptop.
2. It counts the letters that each font file shows at the start of the page. Letters in `<h1>` and `<h2>` count more, because they are larger. Hidden text does not count.
3. The two fonts with the most letters get a link, when both screens need them.

**Pages that scripts fill.** A page such as `<div id="app"></div>` has no text yet, and nobody knows which fonts its components will use. One font is still safe: the one that your CSS gives to this element, or to `<body>`. Almost all text inherits it. It gets a link, with the letters of the language in `<html lang="…">`. Fonts of headings do not. If the CSS sets no font there, the page gets no link.

**When a page has no link**, the report says why. For example, the plugin cannot read a stylesheet from another server, and that stylesheet could change every font.

**If a choice is wrong for your site**, turn the option off and write the links yourself. They only need the original file, and the build corrects them:

```html
<link rel="preload" as="font" type="font/woff2" href="/src/fonts/title.woff2" crossorigin />
```

### HTML from frameworks

SvelteKit, Nuxt, Astro, React Router and others write their HTML themselves. Vite never sees it as a file, so the plugin cannot add links there. It prints a warning when a build has no HTML files.

In SvelteKit, choose the files in `src/hooks.server.js`. SvelteKit knows the new names. Leave out files with `-rest` in their name, because they only contain rare characters:

```js
const first = ['besley-latin-wght', 'schibsted-grotesk-latin-wght']

export const handle = ({ event, resolve }) =>
  resolve(event, {
    preload: ({ type, path }) =>
      type === 'js' ||
      type === 'css' ||
      (type === 'font' && !path.includes('-rest') && first.some((name) => path.includes(name))),
  })
```

If your own server writes the HTML, turn on [`build.manifest`](https://vite.dev/config/build-options#build-manifest) in Vite. The list `assets` of each entry has the names of the new fonts. We have not tried other frameworks yet, so look for their own option to preload fonts.

## Mobile apps with Capacitor

Capacitor puts the output of `vite build` into an app. Turn on [`app`](options.md#app) for that build, so each font becomes one file with all of its characters:

```bash
SQUEEZEKIT_FONT_APP=1 npx vite build
npx cap sync
```

If the project is only an app, write `squeezeFonts({ app: true })` into the Vite config instead.

- **Import fonts or use relative paths.** Everything in `public/` is copied into the app, also when a smaller version exists. The build lists those files.
- **Fonts that are already WOFF2 stay as they are.** To make variable fonts smaller, limit their [`axes`](options.md#axes).
- **Font packages** such as Fontsource have one file for each script, such as Latin or Cyrillic. The app contains all files that the CSS names, so only import the scripts that you need.
- **Only use [`characters: 'used'`](options.md#characters-1)** if the app never shows text from outside, such as names of users.
