# How it works

1. **Collect characters.** The plugin reads the text files in the Vite root: source code, translations, Markdown. It skips `node_modules`, tests and files that Git ignores. `&ccedil;` and `\u00e7` count as `ç`, and each letter counts as uppercase and lowercase. The letters of your languages, [`keep`](options.md#keep) and ASCII are added. For [icon fonts](#icon-fonts), it looks for the names of icons as well.
2. **Mark fonts.** While Vite compiles CSS, each font URL in `@font-face` gets a mark. It contains a fingerprint of the characters, icons and options, so that the CSS file gets a new name when they change.
3. **Divide fonts.** HarfBuzz creates the first file and the rest. Ligatures, kerning and other features stay. When the first file would not be at least 10% and 2 kB smaller, the font stays in one file.
4. **Write WOFF2.** Finished files go to a cache, so the next build is fast.
5. **Change the CSS.** Each `@font-face` becomes two, or more for [emoji](#emoji-and-fonts-with-colors), with a `unicode-range` that tells browsers when to load which file. Then come the fallback fonts, and their names are added to `font-family` and to variables such as `--font-sans`.

## What to know

**Canvas.** Browsers do not wait for a font when a script draws text, and only load a second file when it is needed for the first time. Load the font with the text before you draw it, or use `characters: 'all'` for this family:

```js
await document.fonts.load('24px "Besley Variable"', userName)
context.fillText(userName, 0, 24)
```

**Kerning.** Browsers do not adjust the space between two letters from different files. With `'split'`, a rare letter can stand a little closer to a common one, or a little farther away. Add the language to [`languages`](options.md#languages) if it matters.

**Scripts whose letters connect.** Letters in Arabic, Hebrew, Hindi, Thai and similar scripts change with their neighbors. Each of these scripts stays together in one file.

**Accents.** `ñ` can also be written as `n` and a tilde of its own. Chrome shows both in the same way. Safari puts them together itself, as it does with the original font, and can use another font for some letters.

**Fonts that stay as they are.** Fonts whose settings forbid embedding or subsets are not changed at all. The report with [`report: 'verbose'`](options.md#report) says why.

**Licenses of fonts.** The new files keep the copyright and license texts of the font. Some licenses forbid changed files, or changed files with the same name, called "Reserved Font Name" in the SIL Open Font License. Check the license, and use [`exclude`](options.md#exclude) if you must not change a font.

**Original files.** The originals of fonts in stylesheets stay in the output, because a server or a script may still use them. Browsers do not load them. Only [`app`](options.md#app) removes them, unless a script, a stylesheet or an HTML file of the build still uses them.

**Preload.** Links such as `<link rel="preload" as="font">` in HTML files point to the first file after a build. The plugin can also [add them](#preload-links).

**Nuxt.** Nuxt writes the `<style>` of Vue components into the HTML, and fonts in there stay as they are. Put your `@font-face` rules into a stylesheet that you add to [`css`](https://nuxt.com/docs/api/nuxt-config#css), or turn this off with `features: { inlineStyles: false }`.

## Fonts in scripts

A script loads a font with a URL, for `new FontFace()` or for a game engine:

```js
import inter from './Inter.ttf'

const font = await new FontFace('Inter', `url(${inter})`).load()
document.fonts.add(font)
```

The script has only one URL, so the font stays one file. It becomes WOFF2 and keeps all of its characters. Only [`characters: 'used'`](options.md#characters-1) removes some, and never icons. [`keep`](options.md#keep) and [`axes`](options.md#axes) work as well, and [`families`](options.md#families) uses the name that the script gives the font.

**Which fonts change.** Browsers know WOFF2, but some libraries read font files themselves and do not. So the plugin reads the script and follows the URL. By default, it changes a font when the URL goes to one of these places:

- `new FontFace()`
- CSS that a script writes, such as `` `@font-face { src: url(${inter}) }` ``
- `this.load.font()` of Phaser
- `Assets.load()`, `Assets.add()`, `Assets.addBundle()`, `Assets.backgroundLoad()` and `Assets.init()` of PixiJS
- `new FontSource()` of Excalibur
- `loadFont()` of Kaplay

It follows constants and functions of the same file. When the URL also goes somewhere else, for example into another file, the font stays as it is, and the report says so. If a browser loads it in the end, set [`scripts: true`](options.md#scripts).

**Libraries that cannot read WOFF2** are opentype.js, troika-three-text, the TTFLoader of three.js, jsPDF and p5.js. Leave their fonts out with [`exclude`](options.md#exclude) when you use `scripts: true`.

**What it saves.** Many servers compress TTF and OTF files, but none of the files here became smaller than WOFF2. A mobile app contains the file as it is. All sizes are in kB:

| Font                         | Original | With gzip | With Brotli 5 | With Brotli 11 | WOFF2 |
| ---------------------------- | -------- | --------- | ------------- | -------------- | ----- |
| Inter, TTF                   | 342.4    | 166.4     | 146.5         | 127.9          | 114.3 |
| Roboto, TTF                  | 159.1    | 94.7      | 87.3          | 77.7           | 69.0  |
| Press Start 2P, TTF          | 116.0    | 38.9      | 35.4          | 32.4           | 29.2  |
| Source Sans, variable TTF    | 556.3    | 195.8     | 168.2         | 147.7          | 137.7 |
| Source Sans Pro, OTF         | 293.2    | 160.9     | 146.1         | 127.2          | 126.8 |
| Source Sans Pro, TTF in WOFF | 119.3    | 119.3     | 119.3         | 119.3          | 89.7  |

An OTF file gains almost nothing when your server already uses the highest level of Brotli.

**What stays as it is:**

- Fonts in `public/`. Scripts load them by their name, and the plugin cannot see that. Import them instead.
- Fonts in web workers, because Vite builds workers with their own list of plugins. Add `squeezeFonts()` to [`worker.plugins`](https://vite.dev/config/worker-options#worker-plugins) too, and they change as well.
- Fonts that are already WOFF2, unless `characters: 'used'` or `axes` makes them smaller.
- Fonts for PixiJS whose file name has special characters, such as `Özel yazı.ttf`. PixiJS uses the file name as the name of the font. Set `data: { family: '…' }` to give it one.

If a stylesheet uses the same font, it gets its own files as always. With `characters: 'all'`, both use the same file.

## Icon fonts

An icon font has hundreds or thousands of icons, and most sites use a few of them. There are two kinds. The plugin finds out which one a font is.

**Icons with classes**, such as Font Awesome, Bootstrap Icons or Remix Icon. Their CSS has a rule for each icon, such as `.fa-user::before { content: "\f007" }`. The plugin reads these rules and looks for the classes in your files. The icons that it finds are in the first file. Browsers load the second one only when a page shows another icon, so nothing is missing.

**Icons with words**, such as Material Icons and Material Symbols. The page contains the word `home`, and the font shows an icon for it. All names consist of the same letters, so browsers cannot load a part of them. Without an option, such a font stays as it is.

[`icons: 'used'`](options.md#icons) removes the icons that your files do not name, for both kinds. Measured with ten icons on a page:

| Font                       | Before   | First file | With `icons: 'used'` |
| -------------------------- | -------- | ---------- | -------------------- |
| Font Awesome 7, solid      | 119.5 kB | 2.0 kB     | 2.0 kB               |
| Bootstrap Icons            | 134.0 kB | 1.4 kB     | 1.4 kB               |
| Material Design Icons      | 403.2 kB | 0.9 kB     | 0.9 kB               |
| Material Icons             | 128.4 kB | 128.4 kB   | 1.1 kB               |
| Material Symbols, variable | 4,033 kB | 4,033 kB   | 13.4 kB              |

For fonts with classes, `'used'` only leaves out the second file. That is useful in a mobile app. On a website, the default is safer and just as fast.

### How names are found

- **A class** counts when it is anywhere in a file: HTML, components, scripts, Markdown, and programs of a server, such as Python or Ruby. Stylesheets do not count, because they name all icons. Only `composes`, `@extend` and icons in your own `content` count there.
- **A word** counts when it stands alone, such as `<span>home</span>`, `icon: 'home'` or `md:home`. In a sentence, `home` is only a word.
- **A name in two parts** counts too. With `` `fa-arrow-${direction}` ``, all icons that begin with `fa-arrow-` stay. Almost all icons begin with `fa-`, so with `` `fa-${name}` `` the other half has to stand alone somewhere, such as `'user'`.
- **A character** counts as text or as a number, such as `&#xf007;` or `'\uf007'`.

### Names that nobody can find

Names can also come from a database, a CMS or a package in `node_modules`. By default, these icons load with the second file. With `icons: 'used'`, they are gone, and visitors see a gap or a word instead. So tell the plugin about them:

- Write the names into [`keepIcons`](options.md#keepicons).
- For packages with their own buttons and menus, add their folder to [`content`](options.md#content).

After a build, the plugin looks for names in the finished scripts and HTML files. It warns when one of them is an icon that is gone. It cannot see names that a server sends later.

### What else to know

- **The CSS keeps its rules for all icons.** Only the font gets smaller.
- **Material Symbols** has four axes. If all icons have the same weight and size, limit the [`axes`](options.md#axes) of this family as well. With 60 icons, `{ GRAD: 0, opsz: 24, wght: 400 }` made the font 11.5 kB instead of 70.7 kB.
- **CSS modules** give classes other names. A font in a `.module.css` file keeps all icons.
- **Icons with colors**, such as the two-tone icons of Material Icons, work like all others. With `icons: 'used'`, that font has 38.9 kB for 317 icons instead of 215.7 kB for all of them.

## Emoji and fonts with colors

Fonts with colors are divided like all others, and look the same afterwards. It does not matter how a font stores its colors: as layers and gradients (`COLR`), as pictures (`CBDT` and `sbix`) or as SVG.

Fonts with emoji need more than two files. One emoji can consist of up to ten characters. `👩‍💻` is a woman, an invisible joiner and a computer, and browsers only show it as one picture when a single file has all three. So the plugin keeps everything together that begins with the same character:

- **The first file** has the emoji that stand in your files.
- **The others** have groups, such as emoji that people use often, flags, hands with their skin colors, and people. Browsers load a group when a page shows one of its emoji, for example in a message of a user. Text with digits, `©` or `™` in another font loads none of them.

Measured in Edge, for a page that shows these emoji. All sizes are in kB:

| Emoji on the page         | Noto Color Emoji, in your files | From a user | Twemoji, in your files | From a user |
| ------------------------- | ------------------------------- | ----------- | ---------------------- | ----------- |
| Before, for any emoji     | 1,999                           | 1,999       | 476                    | 476         |
| `🎉`                      | 10                              | 73          | 3                      | 46          |
| Ten that people use often | 16                              | 255         | 5                      | 79          |
| `👩‍💻`                      | 97                              | 454         | 29                     | 140         |
| `🇹🇷`                      | 85                              | 708         | 10                     | 76          |
| All emoji, one by one     | 2,145                           | 2,145       | 475                    | 475         |

What to know:

- **Pages with all emoji**, such as a picker, load all files, and these can be 7% larger than one. Set `characters: 'all'` for this family in [`families`](options.md#families). A list of all emoji in your code does not put them into the first file.
- **`characters: 'used'`** removes every emoji that is not in your files. Never use it when people can write their own text.
- **Files for different browsers.** A rule can name several fonts with `tech(color-COLRv1)` and `tech(color-SVG)`. All of them are divided in the same way. They need the same characters.
- **The first build takes longer.** Noto Color Emoji with both kinds of colors needs 10 to 30 seconds. After that, the files come from the cache.
- **Safari and couples.** In fonts such as Twemoji and OpenMoji, a couple with skin colors becomes two people and a heart when the invisible `U+FE0F` behind the heart is missing, and the first file has one of the people. Keyboards normally write it.

**When such a font stays in one file**, the report with [`report: 'verbose'`](options.md#report) says why. For example, the plugin does not know how the font joins its emoji, or another plugin adds the `@font-face` rule while Vite reads the CSS.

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
