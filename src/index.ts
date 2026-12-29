import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  MARKER,
  builtUrl,
  removeUnused,
  replaceStylesheets,
  sourceFinder,
  textOf,
  updateMetadata,
} from '@squeezekit/core'
import type { Plugin, ResolvedConfig } from 'vite'
import { COLOR_ID, createContext, type Context } from './context.ts'
import { replacePreloads, replaceStyles, stylesIn } from './html.ts'
import { classNames, iconPattern, iconRules, namedInOutput } from './icons.ts'
import { FONT_FILE, fontFilesOf } from './imports.ts'
import { NAME, resolveOptions, type FontOptions } from './options.ts'
import { addPreloads, finishedBuild, isInside } from './preload.ts'
import { Report } from './report.ts'
import { scriptFonts } from './scripts.ts'
import { ANY_FONT_FILE, Stylesheets, markFonts, type Output } from './stylesheets.ts'
import { takeStyles, wordsIn } from './words.ts'

/** Finds fonts with emoji or several kinds of colors by their rule, also when `@import` loads it. */
const NAMES_COLORS = /moji|\btech\(\s*color-/i
const STYLESHEETS = {
  include: /\.(?:css|scss|sass|less|styl|stylus|pcss|postcss|sss)(?:$|\?)|[?&]inline-css\b/,
  exclude: /[?&](?:inline|raw|url)(?:$|[&=])/,
}

export type { AxisLimit, CharacterMode, FamilyOptions, FontOptions, IconMode, LocalFont } from './options.ts'

/** Characters that the output contains, but that a font lost. */
function lost(texts: string[], removed: ReadonlySet<number>): string[] {
  const found = new Set<string>()
  if (removed.size === 0) return []
  for (const text of texts) {
    for (const char of text) if (char > '\u007f' && removed.has(char.codePointAt(0)!)) found.add(char)
  }
  return [...found].toSorted()
}

/**
 * Makes web fonts smaller at build time. Works on the `@font-face` rules you already have:
 * writes WOFF2, puts the characters that your site needs into a first file, and adds
 * fallback fonts that do not move the page. Fonts that scripts give to the browser become
 * WOFF2 too. Nothing changes in dev.
 *
 * @example
 * import { defineConfig } from 'vite'
 * import squeezeFonts from '@squeezekit/vite-plugin-squeeze-fonts'
 *
 * export default defineConfig({
 *   plugins: [squeezeFonts()],
 * })
 */
export function squeezeFonts(options: FontOptions = {}): Plugin[] {
  const resolved = resolveOptions(options)
  if (resolved.disabled) return []

  let config: ResolvedConfig
  let report: Report
  /** One for each environment of a build. It is only created when there are fonts. */
  const contexts = new Map<string, Promise<Context>>()
  const contextOf = (environment: string): Promise<Context> => {
    let context = contexts.get(environment)
    if (!context) {
      const outDirs = [config, ...Object.values(config.environments)].flatMap(({ build }) => [
        build.outDir,
        ...[build.rolldownOptions.output ?? []].flat().flatMap(({ dir }) => dir ?? []),
      ])
      context = createContext(resolved, config, report, outDirs)
      contexts.set(environment, context)
    }
    return context
  }

  const scripts = resolved.scripts
    ? scriptFonts(
        resolved,
        () => config,
        () => report,
        // Servers need the same URLs as browsers.
        () => contextOf('client'),
      )
    : undefined

  /** Stylesheets that name a font with colors or emoji. */
  const colored = new Set<string>()
  // After Vite has read a stylesheet, nobody can say which file a URL belongs to until the bundle is ready.
  const colors: Plugin = {
    name: `${NAME}:colors`,
    apply: 'build',
    enforce: 'pre',
    transform: {
      filter: { id: STYLESHEETS, code: /@font-face|@import/i },
      async handler(code, id) {
        if (this.environment.config.consumer === 'server') return
        const resolveId = async (url: string, from: string): Promise<string | undefined> =>
          (await this.resolve(url, from))?.id
        // When something is wrong with the stylesheet, Vite says it better.
        const files = await fontFilesOf(code, id.replace(/\?.*$/s, ''), config, resolveId).catch(() => [])
        const hasColors =
          files.length > 0 && (await (await contextOf(this.environment.name)).hasColors(files))
        // Several environments can be built at once, so the answer must not be missing in between.
        if (hasColors) colored.add(id)
        else colored.delete(id)
      },
    },
  }

  const css: Plugin = {
    name: `${NAME}:css`,
    apply: 'build',
    configResolved(final) {
      config = final
      report = new Report(final.root, final.logger, resolved.report)
      // Scripts can use the same plugin for several builds, and the text can change in between.
      contexts.clear()
    },
    // In watch mode, the text of the site can change between two builds. `buildStart` also runs for each
    // output, and the second one would read the files of the first one, and give the stylesheet another name.
    watchChange() {
      contexts.clear()
    },
    transform: {
      filter: { id: STYLESHEETS, code: /@font-face/i },
      async handler(code, file) {
        if (this.environment.config.consumer === 'server') return undefined
        const context = await contextOf(this.environment.name)
        const icons = await context.readIcons(code, file.replace(/\?.*$/s, ''))
        const hasColors = colored.has(file) || NAMES_COLORS.test(code)
        const ids = [context.id, ...(icons ? [icons.id] : []), ...(hasColors ? [COLOR_ID] : [])]
        const marked = markFonts(code, ids, (reference) => this.getFileName(reference))
        return marked === code ? undefined : { code: marked, map: null }
      },
    },
  }

  const output: Plugin = {
    name: `${NAME}:output`,
    apply: 'build',
    enforce: 'post',
    async generateBundle(_, bundle) {
      if (this.environment.config.consumer === 'server') return
      // Without fonts, nothing asked for the context.
      if (!contexts.has(this.environment.name)) {
        scripts?.finish(bundle)
        return
      }
      const context = await contextOf(this.environment.name)
      const sheets = new Stylesheets(context)
      const sourceOf = sourceFinder(bundle, config, resolved.app ? ANY_FONT_FILE : FONT_FILE)
      const replaced = new Map<string, Set<string>>()
      const sources = new Map<string, string>()
      /** The sizes of new files. The bundle does not contain them before this hook ends. */
      const sizes = new Map<string, number>()
      const outputFor = (fileName: string): Output => ({
        fileName,
        sourceOf,
        emit: async (name, file) => {
          const source = await readFile(file)
          const added = this.getFileName(this.emitFile({ type: 'asset', name, source }))
          sizes.set(added, source.length)
          return { name: added, url: builtUrl(config, added, fileName) }
        },
        replaced(name, source, by) {
          replaced.set(name, new Set([...(replaced.get(name) ?? []), ...by]))
          sources.set(name, source)
        },
      })

      const styles = new Map<string, string>()
      const pages = new Map<string, string>()
      const stylesInScripts: string[] = []
      for (const [fileName, file] of Object.entries(bundle)) {
        if (file.type === 'chunk') {
          if (file.code.includes(MARKER)) stylesInScripts.push(fileName)
        } else if (fileName.endsWith('.css')) styles.set(fileName, textOf(file.source))
        else if (fileName.endsWith('.html')) pages.set(fileName, textOf(file.source))
      }
      /** Runs step 2 for the stylesheets inside of a script. */
      const inScript = async (
        fileName: string,
        change: (css: string) => Promise<string>,
      ): Promise<string> => {
        const file = bundle[fileName]
        const code = file?.type === 'chunk' ? file.code : ''
        return replaceStylesheets(code, this.parse(code), context.id, change)
      }

      const all: string[] = []
      const read = async (text: string, fileName: string): Promise<void> => {
        all.push(text)
        await sheets.read(text, outputFor(fileName))
      }
      for (const [fileName, text] of styles) await read(text, fileName)
      for (const [fileName, html] of pages) for (const text of stylesIn(html)) await read(text, fileName)
      for (const fileName of stylesInScripts) {
        await inScript(fileName, async (text) => {
          await read(text, fileName)
          return text
        })
      }
      sheets.prepare(all)

      const write = (text: string, fileName: string): string => sheets.write(text, outputFor(fileName))
      const update = (fileName: string, text: string): void => {
        const file = bundle[fileName]
        if (file?.type === 'asset') file.source = text
      }
      for (const [fileName, text] of styles) update(fileName, write(text, fileName))
      for (const fileName of stylesInScripts) {
        const file = bundle[fileName]
        const code = await inScript(fileName, async (text) => write(text, fileName))
        if (file?.type === 'chunk') file.code = code
      }
      const loaded = scripts?.finish(bundle)
      for (const [fileName, html] of pages) {
        const changed = replaceStyles(html, (text) => (all.includes(text) ? write(text, fileName) : text))
        const page = replacePreloads(changed, { fileName, sourceOf }, (name) => {
          const names = replaced.get(name)
          return names ? ([...names][0] ?? false) : loaded?.renamed.get(name)
        })
        pages.set(fileName, page)
        update(fileName, page)
      }
      if (resolved.preload) {
        const output = finishedBuild(bundle, config.publicDir, { sizes, rest: sheets.rest })
        for (const [fileName, html] of pages) {
          const result = addPreloads(html, fileName, output)
          report.preloaded(fileName, result.added, result.reason)
          pages.set(fileName, result.html)
          update(fileName, result.html)
        }
        if (pages.size === 0) report.withoutPages()
      }
      const { build } = this.environment.config
      // Fonts are ready in any order. Without sorting, each build could write another manifest.
      const inOrder = new Map([...replaced].toSorted(([a], [b]) => (a < b ? -1 : 1)))
      updateMetadata(bundle, inOrder, build)
      if (resolved.app) {
        removeUnused(bundle, [...replaced.keys(), ...(loaded?.renamed.keys() ?? [])])
        for (const file of build.copyPublicDir ? sources.values() : []) {
          if (isInside(file, config.publicDir)) report.copied(file, (await stat(file)).size)
        }
      }

      const chunks = Object.values(bundle).flatMap((file) => (file.type === 'chunk' ? [file] : []))
      for (const [name, source] of [...sources].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
        const base = path.posix.basename(name)
        const users = [...chunks.map(({ fileName, code }) => [fileName, code] as const), ...pages]
        const by = users.filter(([, text]) => text.includes(base)).map(([fileName]) => fileName)
        if (by.length > 0) report.alsoUsed(source, by)
      }
      const texts = [...chunks.map(({ code }) => code), ...pages.values()]
      const families = [...sheets.families, ...(loaded?.families ?? [])].flatMap(({ name, removed }) => {
        const characters = lost(texts, removed)
        return characters.length > 0 ? [{ name, characters }] : []
      })
      if (families.length > 0) {
        const characters = new Set(families.flatMap((family) => family.characters))
        report.removed(
          families.map(({ name }) => name),
          [...characters].toSorted(),
        )
      }
      if (sheets.icons.length > 0) {
        // A script with a stylesheet inside contains the classes of all icons.
        const withoutStyles = chunks.filter(({ fileName }) => !stylesInScripts.includes(fileName))
        const html = [...pages.values()].map((page) => takeStyles(page).text)
        const words = wordsIn([...withoutStyles.map(({ code }) => code), ...html])
        const rules = sheets.icons.some(({ removed }) => removed) ? all.flatMap(iconRules) : []
        const own = new Set(sheets.icons.flatMap(({ set }) => set?.rules ?? []).flatMap(classNames))
        const others = rules.filter((rule) => !classNames(rule).some((name) => own.has(name)))
        // A family can have several fonts, such as filled icons and outlines.
        for (const family of new Set(sheets.icons.map((font) => font.family))) {
          const fonts = sheets.icons.filter((font) => font.family === family)
          const names = new Set(fonts.flatMap((font) => namedInOutput(font, words, others)))
          const removed = fonts.some((font) => font.removed)
          if (names.size > 0) report.missingIcons(family, [...names].toSorted(), removed)
        }
      }
      const keepIcons = [resolved, ...resolved.families.values()].flatMap((settings) => settings.keepIcons)
      for (const name of new Set(keepIcons)) {
        const pattern = iconPattern(name)
        if (![...sheets.iconNames].some((one) => pattern.test(one)))
          report.unknownIcon(name, [...sheets.iconNames])
      }
      const known = [...sheets.families, ...(loaded?.families ?? [])].map(({ name }) => name)
      for (const [key, { name }] of resolved.families) {
        if (!known.some((family) => family.toLowerCase() === key)) report.unknownFamily(name, known)
      }
    },
    closeBundle() {
      report.print()
    },
  }

  return [...(scripts ? [scripts.plugin] : []), colors, css, output]
}

export default squeezeFonts
