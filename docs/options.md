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

Other settings for single families, by the name in `font-family`. `characters`, `languages`, `keep`, `axes` and `fallback` are possible. Everything else comes from the main options.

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
| `SQUEEZEKIT_FONT_CHARACTERS`  | [`characters`](#characters-1), but not for [`families`](#families) with their own value |
| `SQUEEZEKIT_FONT_CACHE_DIR`   | [`cacheDir`](#cachedir)                                                                 |
| `SQUEEZEKIT_FONT_CONCURRENCY` | [`concurrency`](#concurrency)                                                           |
