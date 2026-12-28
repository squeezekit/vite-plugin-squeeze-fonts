# Options

All options are optional. Your editor completes them and shows these descriptions. A misspelled option stops the build with a suggestion.

## Characters

### `characters`

**Type:** `'split' | 'all' | 'used'`\
**Default:** `'split'`

What happens with characters that the site does not seem to need.

- `'split'` keeps all characters. Those that the site needs are in a first file. Browsers load the others only when they show up, for example in the name of a user.
- `'all'` keeps all characters in one file. The font still becomes WOFF2 and gets a fallback font.
- `'used'` removes the characters that are not in your files, [`languages`](#languages) or [`keep`](#keep). When they show up, visitors see them in another font.

Letters and digits of ASCII are always in the first file.

### `languages`

**Type:** `string[]`\
**Default:** `undefined`

Languages whose letters, punctuation and currency symbol are always in the first file, such as `['tr', 'en']`. Without it, the plugin uses the languages in `<html lang="…">`. An empty list turns this off.

```ts
import squeezeFonts from '@squeezekit/vite-plugin-squeeze-fonts'

squeezeFonts({ languages: ['tr', 'de'] })
```

The lists come from Unicode CLDR. They do not have Chinese characters or Korean syllables, because there are too many. For these languages, only those in your files are in the first file.

### `keep`

**Type:** `string | string[]`\
**Default:** `[]`

More characters for the first file: the characters themselves, such as `'₺€™'`, or ranges, such as `'U+0400-04FF'`.

### `content`

**Type:** `string | string[]`\
**Default:** `[]`

More files and folders with text of the site, relative to the Vite root. The files in the root are always read, except for those that Git ignores. Use it for texts that are in another folder, such as a package of a monorepo.

```ts
import squeezeFonts from '@squeezekit/vite-plugin-squeeze-fonts'

squeezeFonts({ content: ['../translations', '../ui/src'] })
```

## Icon fonts

### `icons`

**Type:** `'split' | 'all' | 'used'`\
**Default:** `undefined`

What happens with the icons of fonts such as Font Awesome or Material Symbols.

- `'split'` keeps all icons. Those whose class is in your files are in a first file. Browsers load the others only when a page shows one. Fonts that show an icon for a word, such as Material Symbols, stay in one file.
- `'all'` keeps all icons in one file.
- `'used'` removes the icons whose names are not in your files or in [`keepIcons`](#keepicons). The report says how many stay.

Without this option, it is `'all'` when [`characters`](#characters-1) is `'all'`, and `'split'` otherwise. So no icon is removed until you ask for it, also not with `characters: 'used'`.

```ts
import squeezeFonts from '@squeezekit/vite-plugin-squeeze-fonts'

squeezeFonts({ icons: 'used', keepIcons: ['fa-user', 'fa-arrow-*'] })
```

[Icon fonts](how-it-works.md#icon-fonts) explains how names are found, and which ones the plugin cannot find.

### `keepIcons`

**Type:** `string | string[]`\
**Default:** `[]`

Names of icons that your files do not contain as a whole, for example because they come from a database. This is the class, such as `'fa-user'`, or the word, such as `'home'`. `*` stands for any text. These icons are in the first file, and always stay with `icons: 'used'`.

## Fonts

### `axes`

**Type:** `Record<string, number | [min: number, max: number]>`\
**Default:** `{}`

Makes variable fonts smaller. `{ wght: [400, 700] }` keeps a part of an axis, and `{ opsz: 14 }` replaces an axis by one value.

Text with a weight outside of the range uses the nearest one.

### `fallback`

**Type:** `boolean | 'Arial' | 'Times New Roman' | 'Georgia' | 'Courier New'`\
**Default:** `true`

Adds a font from the visitor's computer, stretched to the size of the web font, so that the page does not move when the web font arrives. The plugin chooses it by the fonts that follow in your `font-family`. Name one to choose it yourself.

A family that already has a fallback, such as `Inter Fallback`, keeps it.

### `families`

**Type:** `Record<string, FamilyOptions>`\
**Default:** `{}`

Other settings for single families, by the name in `font-family`. `characters`, `languages`, `keep`, `icons`, `keepIcons`, `axes` and `fallback` are possible. Everything else comes from the main options.

```ts
import squeezeFonts from '@squeezekit/vite-plugin-squeeze-fonts'

squeezeFonts({
  families: {
    'Besley Variable': { characters: 'used' },
    'Schibsted Grotesk Variable': { characters: 'all', axes: { wght: [400, 700] } },
  },
})
```

### `include`

**Type:** `string | RegExp | (string | RegExp)[]`\
**Default:** `undefined`

Only change font files that match. Globs are resolved from the Vite root.

### `exclude`

**Type:** `string | RegExp | (string | RegExp)[]`\
**Default:** `undefined`

Never change font files that match.

## Build

### `app`

**Type:** `boolean`\
**Default:** `false`

For builds that go into a mobile app, for example with [Capacitor](how-it-works.md#mobile-apps-with-capacitor). A browser only loads the files that a page needs, but an app contains all of them, so a second file only makes it larger. With `app: true`, each font becomes one WOFF2 file:

- [`characters`](#characters-1) is `'all'`, so no character and no icon is lost.
- Originals are removed from the output when nothing else uses them, and so are other formats of the same font, such as WOFF.
- The build warns about originals in `public/`, because Vite copies that folder into the app as it is.

Options that you set yourself win over these defaults, also in [`families`](#families). If the same project is also a website, use the environment variable for the build of the app:

```bash
SQUEEZEKIT_FONT_APP=1 npx vite build
```

### `preload`

**Type:** `boolean`\
**Default:** `false`

Adds `<link rel="preload">` to the HTML files of a build, for the fonts that the first view of each page needs. Without a link, browsers find out about a font only when the CSS is there. With it, both load at the same time.

```ts
import squeezeFonts from '@squeezekit/vite-plugin-squeeze-fonts'

squeezeFonts({ preload: true })
```

Text gets its own font sooner, and often appears in it right away. In return, the first text appears a little later, because the fonts share the line with the CSS. We measured a page with two variable fonts (71 kB) in Microsoft Edge:

|                                           | Without links | With links |
| ----------------------------------------- | ------------- | ---------- |
| First text, with 1.6 Mbit/s               | 0.82 s        | 1.17 s     |
| All text in its own font, with 1.6 Mbit/s | 1.33 s        | 1.17 s     |
| First text, with 9 Mbit/s                 | 0.28 s        | 0.34 s     |
| All text in its own font, with 9 Mbit/s   | 0.42 s        | 0.34 s     |

A server that sends the CSS before the fonts makes the first text faster. With 1.6 Mbit/s, it appeared after 0.92 s, and the fonts were there after 1.21 s.

The plugin only adds a link when it is sure that a page needs the font:

- It reads the CSS of the page and the first 1,000 characters that are visible. Both a phone and a laptop have to use the font.
- A page gets links for at most two fonts, with four files and 100 kB together. Links that you wrote count too, and never get a second one.
- A second file with rare characters never gets a link. The same is true for fonts that some visitors have on their computer, because of `local()` or a name in front of the web font.
- When scripts write the text of a page, only the font that the page itself gives to all text gets a link. See [Preload links](how-it-works.md#preload-links).

The report says which pages have no link, and why. Pages that a framework writes, for example SvelteKit, are not HTML files of the build. [They need another way](how-it-works.md#html-from-frameworks).

### `scripts`

**Type:** `boolean | 'auto'`\
**Default:** `'auto'`

What happens with fonts that scripts import, for `new FontFace()` or a game engine. A script gets one URL, so such a font stays one file and only becomes WOFF2.

- `'auto'` changes a font when its script gives it to the browser, or to an engine that does: Phaser, PixiJS, Excalibur or Kaplay.
- `true` changes all of them. Some libraries, such as opentype.js and troika-three-text, cannot read WOFF2. Leave their fonts out with [`exclude`](#exclude).
- `false` changes none of them.

```ts
import squeezeFonts from '@squeezekit/vite-plugin-squeeze-fonts'

squeezeFonts({ scripts: true, exclude: 'src/3d/*.ttf' })
```

With `'auto'`, a font that cannot be read only gives a warning, also with [`onError: 'fail'`](#onerror). [Fonts in scripts](how-it-works.md#fonts-in-scripts) explains how the plugin decides, and what it saves.

### `cacheDir`

**Type:** `string`\
**Default:** `undefined`

Where finished fonts are kept. Without it, this is `node_modules/.cache/squeezekit/font`. The plugin never deletes files there.

### `concurrency`

**Type:** `number`\
**Default:** `undefined`

How many files are created at the same time. Without it, this is half of the processor cores, and at most 8. All SqueezeKit plugins in a build share this limit.

### `onError`

**Type:** `'fail' | 'warn'`\
**Default:** `'fail'`

What to do when a font cannot be read: stop the build, or print a warning and keep the file.

### `report`

**Type:** `'summary' | 'verbose' | false`\
**Default:** `'summary'`

What to print after a build. `'verbose'` lists every font, and why the plugin left some alone.

## Environment variables

They win over the options.

| Variable                      | Value                                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------- |
| `SQUEEZEKIT_FONT_DISABLE`     | `1` turns the plugin off                                                                |
| `SQUEEZEKIT_FONT_APP`         | `1` turns [`app`](#app) on, and `0` turns it off                                        |
| `SQUEEZEKIT_FONT_CHARACTERS`  | [`characters`](#characters-1), but not for [`families`](#families) with their own value |
| `SQUEEZEKIT_FONT_ICONS`       | [`icons`](#icons), but not for [`families`](#families) with their own value             |
| `SQUEEZEKIT_FONT_CACHE_DIR`   | [`cacheDir`](#cachedir)                                                                 |
| `SQUEEZEKIT_FONT_CONCURRENCY` | [`concurrency`](#concurrency)                                                           |
