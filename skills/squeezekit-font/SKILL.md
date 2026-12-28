---
name: squeezekit-font
description: Set up, configure and debug @squeezekit/vite-plugin-squeeze-fonts, a Vite plugin that makes web fonts smaller at build time (subsets with unicode-range, WOFF2, fallback fonts without layout shift). Use it when a project built with Vite or Vite+ has large or slow web fonts, text that jumps when a font arrives, missing letters after subsetting, or TTF, OTF and WOFF files, and when the code mentions @squeezekit/vite-plugin-squeeze-fonts or squeezeFonts.
---

# SqueezeKit font plugin

`@squeezekit/vite-plugin-squeeze-fonts` finds the fonts in `@font-face` rules during `vite build`. It writes WOFF2 files, puts the characters that the site needs into a first file, and keeps all others in a second one that browsers load only when they need it. The source code keeps its plain `@font-face` rules or font packages.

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
| Only some weights of a variable font           | `axes: { wght: [400, 700] }`                                     |
| Texts in a folder outside of the project       | `content: ['../translations']`                                   |
| Other settings for one family                  | `families: { 'Inter': { characters: 'all' } }`                   |
| No fallback font                               | `fallback: false`                                                |
| A mobile app, such as Capacitor                | `app: true`, or `SQUEEZEKIT_FONT_APP=1` for one build            |
| Text in its own font sooner                    | `preload: true`, for HTML files that Vite builds                 |

Read [references/options.md](references/options.md) for every option, its type and default, and the environment variables. Do not guess option names: a wrong one stops the build. [references/how-it-works.md](references/how-it-works.md) explains the limits.

## Preload links

`preload: true` adds `<link rel="preload">` for the fonts that the first text of each HTML file needs. Text gets its own font sooner, but the first text appears a little later on slow lines. Tell the user about both. Keep the links that they wrote: the plugin counts them and corrects their names.

It cannot work when a framework writes the HTML, such as SvelteKit or Nuxt. The build then prints a warning. For SvelteKit, use the `preload` filter in `src/hooks.server.js`, as [references/how-it-works.md](references/how-it-works.md#html-from-frameworks) shows, and leave out files with `-rest` in their name.

## Mobile apps

If the project has a `capacitor.config` file, the build goes into an app, and every file makes it larger. Set `app: true`. If the project is also a website, run the build of the app with `SQUEEZEKIT_FONT_APP=1` instead, before `npx cap sync`. Move fonts from `public/` next to the CSS, because Vite copies that folder into the app as it is.

## Common mistakes

- Setting `characters: 'used'` on a site that shows content from a database, a CMS or users. Missing letters then appear in another font.
- Drawing text on a canvas before the font is there. Call `await document.fonts.load('24px "Name"', text)` first, or use `characters: 'all'`.
- Looking for smaller fonts in `vite dev`. They are only created in a build.
- Ignoring the license of a font. Some do not allow changed files. Tell the user, and use `exclude` for these.
- Writing preload links for the files with `-rest` in their name. They only contain rare characters.
- Counting the size of all files together. The second file is only loaded when one of its characters shows up.

## Check the result

After a build, the CSS has two `@font-face` rules with `unicode-range` for each font, or one with `app: true`. In a browser, the network list should only show the first file on a normal page.
