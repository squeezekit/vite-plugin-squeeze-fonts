import path from 'node:path'
import {
  isInlined,
  originOf,
  resolveReplaced,
  safeStem,
  setOrigin,
  transformReplaced,
  type AssetReplacer,
} from '@squeezekit/core'
import type { Plugin, ResolvedConfig, Rolldown } from 'vite'
import type { Context } from './context.ts'
import { NAME, defaultSettings, type ResolvedOptions, type Settings } from './options.ts'
import type { Report } from './report.ts'
import { FONT_FILE } from './stylesheets.ts'
import { fontUses, type Goal } from './uses.ts'

const FONT_ID = /\.(?:woff2?|ttf|otf)(?:$|\?)/i
/** Nobody can tell which icons a script draws, and a missing one is a visible mistake. */
const ICONS = ['U+E000-F8FF', 'U+F0000-10FFFD']

/** Libraries that read font files themselves, and do not know WOFF2. */
const PARSERS: readonly (readonly [name: string, module: RegExp])[] = [
  ['opentype.js', /\/node_modules\/opentype\.js\//],
  ['troika-three-text', /\/node_modules\/troika-three-text\//],
  ['the TTFLoader of three.js', /\/TTFLoader\.js$/],
  ['jsPDF', /\/node_modules\/jspdf\//],
  ['p5.js', /\/node_modules\/p5\//],
]

const normal = (file: string): string => file.replaceAll('\\', '/')
const inOrder = <T>(map: ReadonlyMap<string, T>): [string, T][] =>
  [...map].toSorted(([a], [b]) => (a < b ? -1 : 1))
const withoutQuery = (id: string): string => id.replace(/[?#].*$/s, '')
/** Parts of a component, such as `App.vue?vue&type=script`, belong to the whole one. */
const scriptOf = (id: string): string => (/\?html-proxy\b/.test(id) ? id : withoutQuery(id))

/** A new file for a script, and what it does not have any more. */
interface Created {
  file: string
  bytes: number
  before: number
  removed: number[]
  families: string[]
  /** False when only `scripts: true` allowed it. */
  isClear: boolean
}

/** What a build did with the fonts of its scripts. */
export interface ScriptResult {
  /** The names of new files, by the names of the originals that no script uses any more. */
  renamed: ReadonlyMap<string, string>
  families: { name: string; removed: ReadonlySet<number> }[]
}

export interface ScriptFonts {
  plugin: Plugin
  /** Reports what is in the finished scripts. */
  finish(bundle: Rolldown.OutputBundle): ScriptResult
}

/**
 * Changes fonts that scripts load, with `new FontFace()` or with a game engine. A script gets a single URL,
 * so a font stays one file here, with all of its characters unless `characters` is `'used'`.
 */
export function scriptFonts(
  options: ResolvedOptions,
  getConfig: () => ResolvedConfig,
  getReport: () => Report,
  getContext: () => Promise<Context>,
): ScriptFonts {
  /** What each script does with its fonts, by the paths of both. */
  const uses = new Map<string, Map<string, Goal[] | undefined>>()
  /** Fonts that stay as they are, because nobody knows what reads them. */
  const unclear = new Set<string>()
  const created = new Map<string, Map<string, Created>>()

  /** For a font whose name is not known, when `families` has other settings for one of them. */
  const careful: Settings = defaultSettings
  const variants = new Map<Settings, Settings>()
  const forScript = (settings: Settings): Settings => {
    let own = variants.get(settings)
    if (!own) {
      const characters = settings.characters === 'used' ? 'used' : 'all'
      own = { ...settings, characters, icons: 'all', keep: [...settings.keep, ...ICONS] }
      variants.set(settings, own)
    }
    return own
  }
  const settingsFor = (goals: readonly Goal[] | undefined): Settings => {
    if (options.families.size === 0) return forScript(options)
    const names = goals ? goals.map(({ family }) => family) : [undefined]
    const [settings, ...others] = new Set(
      names.map((name) =>
        name === undefined ? careful : (options.families.get(name.toLowerCase()) ?? options),
      ),
    )
    return forScript(settings && others.length === 0 ? settings : careful)
  }

  const replace = async (script: string, file: string): Promise<string | undefined> => {
    // Another instance of this plugin has created it.
    if (originOf(file)) return undefined
    const report = getReport()
    const skip = (reason: string): undefined =>
      void report.skipped(report.relative(withoutQuery(script)), report.relative(file), reason)
    const goals = uses.get(scriptOf(script))?.get(normal(file))
    const settings = settingsFor(goals)
    if (/\.woff2$/i.test(file) && settings.characters === 'all' && Object.keys(settings.axes).length === 0) {
      return undefined
    }
    if (options.scripts === 'auto') {
      if (!goals) {
        unclear.add(normal(file))
        return undefined
      }
      const { name } = path.parse(file)
      if (goals.some(({ namedByFile }) => namedByFile) && safeStem(file) !== name)
        return skip('an engine takes the name of the font from its file. Set one with "data.family"')
    }
    try {
      const context = await getContext()
      if (!context.accepts(file)) return skip('excluded by include/exclude')
      const font = await context.open(file)
      if (!font) return undefined
      if (font.locked) return skip(font.locked)
      const { first, removed } = await context.plan(font, settings, () => true)
      if (!first || first.bytes >= font.bytes) return skip('a smaller file would not help')
      setOrigin(first.file, file)
      const files = created.get(normal(file)) ?? new Map<string, Created>()
      const known = files.get(normal(first.file))
      const families = (goals ?? []).flatMap(({ family }) => family ?? [])
      files.set(normal(first.file), {
        file: first.file,
        bytes: first.bytes,
        before: font.bytes,
        removed,
        families: [...new Set([...(known?.families ?? []), ...families])],
        isClear: goals !== undefined && known?.isClear !== false,
      })
      created.set(normal(file), files)
      return first.file
    } catch (error) {
      // Nobody asked for this font to be changed, so it must not stop a build that worked before.
      if (options.scripts !== 'auto') throw error
      report.warn(error instanceof Error ? error.message : String(error))
      return undefined
    }
  }

  const replacer = (hook: Rolldown.PluginContext, script: string): AssetReplacer => ({
    pattern: FONT_FILE,
    config: getConfig(),
    inlines: (file) => isInlined(getConfig(), file),
    async replace(file) {
      const font = await replace(script, file)
      if (font) hook.addWatchFile(file)
      return font
    },
    fail(error) {
      throw error
    },
  })

  /** The paths that a URL in a script can have. A link in the file system has two of them. */
  const filesOf = async (hook: Rolldown.PluginContext, url: string, id: string): Promise<string[]> => {
    const resolved = await hook.resolve(url, id)
    const file = resolved && !resolved.external ? withoutQuery(resolved.id) : undefined
    const direct = path.resolve(path.dirname(withoutQuery(id)), withoutQuery(url))
    return [direct, ...(file ? [originOf(file) ?? file] : [])].map(normal)
  }

  const plugin: Plugin = {
    name: `${NAME}:scripts`,
    apply: 'build',
    // The source code is the same for browsers and servers, so both get the same URLs.
    enforce: 'pre',
    transform: {
      filter: {
        id: { exclude: /[?&](?:raw|url)\b|\.(?:css|scss|sass|less|styl|stylus|pcss|postcss|sss)(?:$|\?)/ },
        code: /\.(?:woff2?|ttf|otf)\b/i,
      },
      async handler(code, id) {
        if (id === scriptOf(id)) {
          const found = new Map<string, Goal[] | undefined>()
          for (const { url, goals } of fontUses(code, id)) {
            for (const file of new Set(await filesOf(this, url, id))) {
              const known = found.get(file)
              found.set(file, found.has(file) ? known && goals && [...known, ...goals] : goals)
            }
          }
          uses.set(id, found)
        }
        return transformReplaced(this, code, id, replacer(this, id))
      },
    },
    resolveId: {
      filter: { id: FONT_ID },
      handler(id, importer, hookOptions) {
        if (!importer) return undefined
        return resolveReplaced(this, [id, importer, hookOptions], replacer(this, importer))
      },
    },
  }

  return {
    plugin,
    finish(bundle) {
      const report = getReport()
      const { root } = getConfig()
      const chunks = Object.values(bundle).flatMap((file) => (file.type === 'chunk' ? [file] : []))
      const modules = chunks.flatMap(({ moduleIds }) => moduleIds.map(normal))
      /** The names in the output, by the path of the file they come from. */
      const names = new Map<string, string>()
      for (const file of Object.values(bundle)) {
        if (file.type !== 'asset') continue
        for (const name of file.originalFileNames) names.set(normal(path.resolve(root, name)), file.fileName)
      }
      const used = new Set([...modules.map(withoutQuery), ...names.keys()])
      const usersOf = (file: string): string[] => {
        const name = names.get(file)
        if (name === undefined) return []
        const base = path.posix.basename(name)
        return chunks.filter(({ code }) => code.includes(base)).map(({ fileName }) => fileName)
      }
      const parsers = PARSERS.filter(([, pattern]) => modules.some((id) => pattern.test(id)))
      const parserNames = parsers.map(([name]) => name)

      const renamed = new Map<string, string>()
      const families: ScriptResult['families'] = []
      const risky: string[] = []
      // Fonts are ready in any order, but warnings must not depend on it.
      for (const [original, files] of inOrder(created)) {
        for (const [file, font] of inOrder(files)) {
          if (!used.has(file)) continue
          report.inScript(original, font)
          if (!font.isClear) risky.push(original)
          for (const name of font.families.toSorted()) families.push({ name, removed: new Set(font.removed) })
          if (font.families.length === 0 && font.removed.length > 0) {
            families.push({ name: path.parse(original).name, removed: new Set(font.removed) })
          }
          const [before, after] = [names.get(original), names.get(file)]
          if (before !== undefined && after !== undefined && usersOf(original).length === 0)
            renamed.set(before, after)
        }
      }
      if (risky.length > 0 && parserNames.length > 0) report.riskyScripts([...new Set(risky)], parserNames)
      for (const file of [...unclear].toSorted()) {
        const users = usersOf(file)
        if (users.length > 0) report.unclearScript(file, users, parserNames)
      }
      return { renamed, families }
    },
  }
}
