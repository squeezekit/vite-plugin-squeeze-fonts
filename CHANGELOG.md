# Changelog

This project follows [Semantic Versioning](https://semver.org).

## Unreleased

- Adds [`app`](docs/options.md#app) for mobile apps, for example with Capacitor. Each font becomes one file with all of its characters, and originals that nothing uses any more are left out
- Adds [`preload`](docs/options.md#preload), which writes `<link rel="preload">` for the fonts that the first view of a page needs. It is off by default
- Finds fonts when their names have parentheses or quotes, such as `Font (1).woff2`
- Writes the fonts in Vite's manifest in the same order in every build

## 0.3.0

The first version. It starts with 0.3.0, because all SqueezeKit packages start with the same number.

- Divides fonts into the characters that a site needs first, and all others
- Knows the letters of 481 languages, from Unicode CLDR
- Writes WOFF2, and makes variable fonts smaller with `axes`
- Adds fallback fonts that do not move the page
