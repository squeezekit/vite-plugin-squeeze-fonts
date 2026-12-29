---
name: squeezekit-font
description: Set up, configure and debug @squeezekit/vite-plugin-squeeze-fonts, a Vite plugin that makes web fonts smaller at build time (subsets with unicode-range, WOFF2, fallback fonts without layout shift). Use it when a project built with Vite or Vite+ has large or slow web fonts, text that jumps when a font arrives, missing letters or icons after subsetting, a large icon font such as Font Awesome or Material Symbols, a font with emoji such as Noto Color Emoji or Twemoji, or TTF, OTF and WOFF files, also in games that load them with a script, and when the code mentions @squeezekit/vite-plugin-squeeze-fonts or squeezeFonts.
---

# SqueezeKit font plugin

`@squeezekit/vite-plugin-squeeze-fonts` finds the fonts in `@font-face` rules during `vite build`. It writes WOFF2 files, puts the characters that the site needs into a first file, and keeps all others in a second one that browsers load only when they need it. Fonts that a script imports for `new FontFace()` or a game engine become WOFF2 in one piece. The source code keeps its plain `@font-face` rules or font packages.

## Set it up

1. Check the requirements: Vite 8 or later (or Vite+) and Node.js 26 or later. Do not install it with an older Vite.
2. Install it: `npm install -D @squeezekit/vite-plugin-squeeze-fonts`, or the same with the package manager of the project. Tell the user about the license: it is free for people and for companies with up to US $500,000 a year and up to 50 people, and larger companies need a [paid license](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md).
3. Add it to the Vite config, next to the plugins that are already there. The order does not matter.

   ```ts
   import { defineConfig } from 'vite'
   import squeezeFonts from '@squeezekit/vite-plugin-squeeze-fonts'

   export default defineConfig({
     plugins: [squeezeFonts()],
   })
   ```

4. Make sure that `<html lang="…">` has the right language. All letters of this language are then in the first file. For sites in several languages, set `languages: ['tr', 'en']`.
5. Remove subsets, `unicode-range` rules and fallback fonts that somebody made by hand, if the user agrees. The plugin makes them itself.
6. Run the build and read the summary. Use `report: 'verbose'` to see why a font stayed as it was.

Start without options. The defaults suit most projects.

## Choose settings

| Goal                                           | Setting                                                          |
| ---------------------------------------------- | ---------------------------------------------------------------- |
| Names or texts of users                        | Nothing. The default `characters: 'split'` keeps every character |
| Letters of a language always in the first file | `languages: ['tr', 'de']`                                        |
| A few more characters in the first file        | `keep: '₺€™'` or `keep: 'U+0400-04FF'`                           |
| One file with everything, for text on a canvas | `characters: 'all'`                                              |
| The smallest files, when all texts are known   | `characters: 'used'`                                             |
| Only the icons that the project names          | `icons: 'used'`                                                  |
| Icons with names from a database               | `keepIcons: ['fa-user', 'fa-arrow-*']`                           |
| A page with all emoji, such as a picker        | `families: { 'Noto Color Emoji': { characters: 'all' } }`        |
| Only some weights of a variable font           | `axes: { wght: [400, 700] }`                                     |
| Texts in a folder outside of the project       | `content: ['../translations']`                                   |
| Other settings for one family                  | `families: { 'Inter': { characters: 'all' } }`                   |
| No fallback font                               | `fallback: false`                                                |
| A mobile app, such as Capacitor                | `app: true`, or `SQUEEZEKIT_FONT_APP=1` for one build            |
| Text in its own font sooner                    | `preload: true`, for HTML files that Vite builds                 |
| All fonts that scripts import                  | `scripts: true`, and `exclude` for libraries that read TTF       |

Read [references/options.md](references/options.md) for every option, its type and default, and the environment variables. Do not guess option names: a wrong one stops the build. [references/how-it-works.md](references/how-it-works.md) explains the limits.

## Icon fonts

Fonts whose icons have classes, such as Font Awesome, need no setting: the icons that the project names are in the first file, and all others load when a page shows one. Fonts that show an icon for a word, such as Material Symbols, stay whole, and the report says so.

`icons: 'used'` makes both kinds small, but an icon that the plugin does not find is missing on the site. Before you set it:

1. Look for names that do not stand in the code as a whole: icons from a database, a CMS or an API, and names that scripts put together, such as `'fa-' + name`.
2. Look for packages in `node_modules` that show icons of this font themselves, such as component libraries.
3. Add these names to `keepIcons`, or the folder of the package to `content`. Tell the user which ones you added, and why.
4. Run the build and read its warnings. It names icons that the output still contains, but the font does not. Then look at the pages in a browser.

[references/how-it-works.md](references/how-it-works.md#icon-fonts) explains how names are found.

## Emoji

Fonts with emoji need no setting. The emoji in the files of the project are in the first file, and browsers load the others in groups when a page shows one. Digits and normal text do not load them.

A page that shows all emoji at once, such as a picker, loads all files. Use `characters: 'all'` for that family. [references/how-it-works.md](references/how-it-works.md#emoji-and-fonts-with-colors) has sizes and limits.

## Fonts in scripts and games

A font that a script imports becomes WOFF2, with all characters, when the script gives it to `new FontFace()`, to CSS text, or to the loader of Phaser, PixiJS, Excalibur or Kaplay. Nothing has to be set for this.

When the report says that a font "stays as it is" for a script, find out what loads it:

1. If the URL ends in `new FontFace()` or CSS, for example in another file, set `scripts: true`.
2. If a library reads the file itself, leave it as it is. opentype.js, troika-three-text, the TTFLoader of three.js, jsPDF and p5.js cannot read WOFF2. If other fonts need `scripts: true`, add this one to `exclude`.
3. Then open the page in a browser, and look at the text that uses the font.

Fonts in `public/` stay as they are. Move them next to the code, and import them.

## Preload links

`preload: true` adds `<link rel="preload">` for the fonts that the first text of each HTML file needs. Text gets its own font sooner, but the first text appears a little later on slow lines. Tell the user about both. Keep the links that they wrote: the plugin counts them and corrects their names.

It cannot work when a framework writes the HTML, such as SvelteKit or Nuxt. The build then prints a warning. For SvelteKit, use the `preload` filter in `src/hooks.server.js`, as [references/how-it-works.md](references/how-it-works.md#html-from-frameworks) shows, and leave out files with `-rest` in their name.

## Mobile apps

If the project has a `capacitor.config` file, the build goes into an app, and every file makes it larger. Set `app: true`. If the project is also a website, run the build of the app with `SQUEEZEKIT_FONT_APP=1` instead, before `npx cap sync`. Move fonts from `public/` next to the CSS, because Vite copies that folder into the app as it is.

## Common mistakes

- Setting `characters: 'used'` on a site that shows content from a database, a CMS or users. Missing letters then appear in another font.
- Setting `characters: 'used'` for a font with emoji when people can write messages. All other emoji are then missing.
- Setting `icons: 'used'` when users or a CMS choose the icons. Those are then missing.
- Drawing text on a canvas before the font is there. Call `await document.fonts.load('24px "Name"', text)` first, or use `characters: 'all'`.
- Looking for smaller fonts in `vite dev`. They are only created in a build.
- Ignoring the license of a font. Some do not allow changed files. Tell the user, and use `exclude` for these.
- Writing preload links for the files with `-rest` in their name. They only contain rare characters, icons or emoji.
- Counting the size of all files together. The other files are only loaded when one of their characters shows up.

## Check the result

After a build, the CSS has two `@font-face` rules with `unicode-range` for each font, more for a font with emoji, or one with `app: true`. In a browser, the network list should only show the first file on a normal page.
