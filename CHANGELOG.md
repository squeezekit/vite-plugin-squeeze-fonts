# Changelog

This project follows [Semantic Versioning](https://semver.org).

## Unreleased

- Adds [`app`](docs/options.md#app) for mobile apps, for example with Capacitor. Each font becomes one file with all of its characters, and originals that nothing uses any more are left out
- Adds [`preload`](docs/options.md#preload), which writes `<link rel="preload">` for the fonts that the first view of a page needs. It is off by default
- **Changed:** Makes fonts smaller that a script imports for `new FontFace()`, Phaser, PixiJS, Excalibur or Kaplay. They become WOFF2 and keep all characters. Only with [`characters: 'used'`](docs/options.md#characters-1), they lose the characters that your site does not use, but no icons. With [`scripts`](docs/options.md#scripts), you choose to change all imported fonts, or none. Before, they stayed as they were
- Divides icon fonts whose icons have classes, such as Font Awesome. The icons that your files name are in the first file, and browsers load the others only when a page shows one. Before, every page loaded all of them
- Adds [`icons`](docs/options.md#icons) and [`keepIcons`](docs/options.md#keepicons). `icons: 'used'` keeps only the icons that your files name, also in fonts that show an icon for a word, such as Material Symbols
- Keeps the icons of a font with `characters: 'used'`. Before, icons from a package were removed, although the site showed them
- **Changed:** Divides [emoji and other fonts with colors](docs/how-it-works.md#emoji-and-fonts-with-colors), so that a page does not load all emoji to show one. `characters: 'used'` and `icons: 'used'` work for them too. Before, they stayed in one file
- Keeps emoji together that consist of several characters, such as `👩‍💻`, also in fonts without colors, such as Noto Emoji. Before, some of them fell apart
- Keeps the colors of a font with [`axes`](docs/options.md#axes). Before, they were gone
- Can change fonts with a broken table of ligatures, such as Lucide. Before, they stopped the build
- No longer spends 40 seconds on Material Symbols to find out that it cannot be divided
- Reads the project only once when a build has several outputs, and skips their folders. Before, a page could name a stylesheet that did not exist
- Finds fonts when their names have parentheses or quotes, such as `Font (1).woff2`
- Writes the fonts in Vite's manifest, and the notes of the report, in the same order in every build

## 0.3.0

The first version. It starts with 0.3.0, because all SqueezeKit packages start with the same number.

- Divides fonts into the characters that a site needs first, and all others
- Knows the letters of 481 languages, from Unicode CLDR
- Writes WOFF2, and makes variable fonts smaller with `axes`
- Adds fallback fonts that do not move the page
