<img src="https://raw.githubusercontent.com/squeezekit/vite-plugin-squeeze-fonts/main/.github/brand/banner.png" width="100%" alt="Squeeze Fonts: smaller web fonts at build time" />

# @squeezekit/vite-plugin-squeeze-fonts

Makes the web fonts of a Vite project smaller. You write `@font-face` or import a font package as always, and the build does the rest.

_Part of [SqueezeKit](https://github.com/squeezekit), a family of Vite plugins that make websites lighter._

**Free for personal projects and small companies.** Companies with more than US $500,000 a year or more than 50 people [need a license](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md).

## Install

```bash
npm install -D @squeezekit/vite-plugin-squeeze-fonts
```

Then add the plugin to your Vite config:

```ts
import { defineConfig } from 'vite'
import squeezeFonts from '@squeezekit/vite-plugin-squeeze-fonts'

export default defineConfig({
  plugins: [squeezeFonts()],
})
```

It needs Vite 8 or later (or Vite+) and Node.js 26 or later.

## What it does

- **Splits fonts.** The characters that your site needs go to a first file. All others stay available in a second file, and browsers load it only when one of them shows up, for example in the name of a user.
- **Knows your language.** With `<html lang="tr">`, all Turkish letters and `₺` are in the first file, even if your texts do not use them yet.
- **Writes WOFF2.** TTF, OTF and WOFF files become WOFF2.
- **Keeps the page still.** Until the web font is there, visitors see a font of their computer that is stretched to the same size.
- **Divides icon fonts.** Pages with Font Awesome or Bootstrap Icons only load the icons that you use. With [`icons: 'used'`](docs/options.md#icons), Material Symbols shrinks as well, from 4 MB to 13 kB for ten icons.
- **Divides emoji.** When your files have one emoji, a page loads 10 kB of Noto Color Emoji instead of 2 MB. All others stay available. [Fonts with colors](docs/how-it-works.md#emoji-and-fonts-with-colors) keep their colors.
- **Loads fonts early.** With [`preload: true`](docs/options.md#preload), each HTML file gets links for the fonts that its first text needs, so text gets its own font sooner.
- **Knows scripts and games.** Fonts for `new FontFace()`, Phaser, PixiJS, Excalibur and Kaplay become WOFF2 too, [with all characters](docs/how-it-works.md#fonts-in-scripts).
- **Knows mobile apps.** With [`app: true`](docs/options.md#app), each font is one file in your Capacitor app, without the original.

It works with CSS, Sass, Tailwind CSS, `<style>` in HTML files and packages such as Fontsource. `vite dev` uses the original fonts.

## Results

Measured in a build of a Turkish game with two variable fonts from Fontsource:

|                                      | Before   | After   |
| ------------------------------------ | -------- | ------- |
| Fonts that the first page loads      | 104.3 kB | 68.2 kB |
| All four fonts, without rare letters | 122.8 kB | 72.2 kB |

Rare letters are in four more files with 63.6 kB in total. Together, the files are larger than before, but most visitors never load the second part.

## Names of users, and other text from outside

Nothing is lost by default. Choose with [`characters`](docs/options.md#characters) what happens to characters that are not in your files:

| `characters`        | What happens                 | Good for                                           |
| ------------------- | ---------------------------- | -------------------------------------------------- |
| `'split'` (default) | They are in a second file    | Most sites, also with names of users               |
| `'all'`             | Everything stays in one file | Text that can be anything, and games with a canvas |
| `'used'`            | They are removed             | Sites and games whose texts never change           |

```ts
import squeezeFonts from '@squeezekit/vite-plugin-squeeze-fonts'

squeezeFonts({
  languages: ['tr', 'en'],
  keep: '₺€™',
  families: { 'Schibsted Grotesk Variable': { characters: 'all' } },
})
```

## Documentation

- [All options](docs/options.md)
- [How it works, and its limits](docs/how-it-works.md), also with [icon fonts](docs/how-it-works.md#icon-fonts), with [emoji](docs/how-it-works.md#emoji-and-fonts-with-colors) and in [mobile apps](docs/how-it-works.md#mobile-apps-with-capacitor)
- [Changelog](CHANGELOG.md)

### For AI assistants

The package contains a skill that teaches your coding assistant to set up and configure the plugin. Run this once after you install the package:

```bash
npx skills sync --include @squeezekit/vite-plugin-squeeze-fonts
```

There is also an [llms.txt](llms.txt) with a short summary and links to all documentation.

## Roadmap

Everything that was planned here is done. If you need something else, please [open an issue](https://github.com/squeezekit/vite-plugin-squeeze-fonts/issues).

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

The source code is public under the [Business Source License 1.1](LICENSE):

- **Free** for you and for companies with up to US $500,000 a year and up to 50 people.
- **Larger companies** need a [license](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md#prices), from US $49 a month. The [bundle](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md#prices) with all SqueezeKit packages costs as much as two of them.
- You cannot offer the plugin, or a copy of it, as a competing product.
- Each version changes to the MIT license four years after its release.

[The license in simple words](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md). The lists of letters come from the Unicode CLDR, see [LICENSE-UNICODE.txt](LICENSE-UNICODE.txt).
