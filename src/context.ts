import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { Cache, defaultCacheDir, digest, fingerprint, safeStem, type Variant } from '@squeezekit/core'
import { createFilter, type ResolvedConfig } from 'vite'
import { firstCharacters, type Characters } from './characters.ts'
import { TOOLS, limitsFor, missingIn, openFont, subset, toWoff2, type Font } from './font.ts'
import { type ResolvedOptions, type Settings } from './options.ts'
import { divide, hiddenAccents, isWorthIt } from './pieces.ts'
import type { Report } from './report.ts'
import { scanProject, type Found } from './scan.ts'

/** Raise this when the same options and tools give other files or other CSS than before. */
const VERSION = 1

export interface SourceFont extends Font {
  file: string
  /** Size of the original file. */
  bytes: number
  key: string
  woff2: boolean
}

export interface Piece extends Variant {
  characters: number[]
}

/** What becomes of a font. */
export interface Plan {
  /** Undefined when the original file stays. */
  first: Piece | undefined
  rest: Piece | undefined
  /** What visitors load right away, in any case. */
  characters: number[]
  /** What `characters: 'used'` took away. */
  removed: number[]
}

/** The font has nothing that the site needs. */
export const UNUSED = Symbol('unused')

/** Everything that the steps of one build share. */
export interface Context {
  options: ResolvedOptions
  config: ResolvedConfig
  report: Report
  /** Identifies the settings and the characters. Changes when the output could change. */
  id: string
  accepts(file: string): boolean
  settingsOf(family: string): Settings
  /** Opens a font, or applies the `onError` option when that does not work. */
  open(file: string): Promise<SourceFont | undefined>
  /** Creates the files for a font. `range` tells which characters its `unicode-range` allows. */
  plan(
    font: SourceFont,
    settings: Settings,
    range: (character: number) => boolean,
  ): Promise<Plan | typeof UNUSED>
}

const isUsed = ({ characters }: Settings): boolean => characters !== 'all'

export async function createContext(
  options: ResolvedOptions,
  config: ResolvedConfig,
  report: Report,
  outDirs: string[],
): Promise<Context> {
  const { root } = config
  const dir = options.cacheDir ? path.resolve(root, options.cacheDir) : defaultCacheDir(config, 'font')
  const cache = new Cache({ dir, concurrency: options.concurrency })
  const everySetting: Settings[] = [options, ...options.families.values()]
  // Reading the project is not necessary when all fonts keep their characters in one file.
  const found: Found = everySetting.some(isUsed)
    ? await scanProject({ root, content: options.content, skip: [...outDirs, config.cacheDir, dir] })
    : { text: '', languages: [] }

  // `preload` only changes HTML files, whose names stay the same.
  const {
    app,
    preload: _____,
    concurrency: _,
    cacheDir: __,
    onError: ___,
    report: ____,
    ...relevant
  } = options
  // The CSS of an app names fewer formats. `undefined` is left out, so websites keep the names of their files.
  const settings = { ...relevant, app: app || undefined, families: [...options.families] }
  const id = digest(fingerprint([VERSION, TOOLS, found, settings])).slice(0, 8)

  const wanted = new Map<Settings, Characters>()
  const wantedBy = (settings: Settings): Characters => {
    let characters = wanted.get(settings)
    if (!characters) {
      const languages = settings.languages ?? found.languages
      characters = firstCharacters({ text: found.text, languages, keep: settings.keep })
      wanted.set(settings, characters)
    }
    return characters
  }

  const create = async (
    font: SourceFont,
    label: string,
    characters: number[] | undefined,
    settings: Settings,
    hidden: number[] = [],
  ): Promise<Piece> => {
    const limits = limitsFor(font, settings.axes)
    const key = digest(font.key, TOOLS, fingerprint([VERSION, characters, hidden, limits]))
    const variant = await cache.store(key, `${safeStem(font.file, 'font')}${label}.woff2`, async () => {
      if (!characters && limits.length === 0) return toWoff2(font.data)
      const data = subset(font, characters && [...characters, ...hidden], limits)
      const missing = missingIn(data, characters ?? font.characters)
      if (missing.length > 0) {
        throw new Error(
          `the new file would lose ${missing.length} characters. Leave the font out with "exclude"`,
        )
      }
      return toWoff2(data)
    })
    report.variant(variant.file, variant.cached)
    return { ...variant, characters: characters ?? font.characters }
  }

  const fonts = new Map<string, Promise<SourceFont | undefined>>()
  const failed = (file: string, error: unknown): void => {
    const reason = error instanceof Error ? error.message : String(error)
    const message = `Cannot change the font ${report.relative(file)}: ${reason}.`
    if (options.onError === 'fail') throw Object.assign(new Error(message, { cause: error }), { id: file })
    report.warn(message)
  }
  const accepts = createFilter(options.include, options.exclude, { resolve: root })

  return {
    options,
    config,
    report,
    id,
    accepts: (file) => accepts(file),
    settingsOf: (family) => options.families.get(family.toLowerCase()) ?? options,
    open(file) {
      let font = fonts.get(file)
      if (!font) {
        font = readFile(file)
          .then(async (input) => ({
            ...(await openFont(input)),
            file,
            bytes: input.length,
            key: digest(input),
            woff2: input.toString('latin1', 0, 4) === 'wOF2',
          }))
          .catch((error: unknown) => {
            failed(file, error)
            return undefined
          })
        fonts.set(file, font)
      }
      return font
    },
    async plan(font, settings, range) {
      const available = font.characters.filter(range)
      const unchanged = font.woff2 && limitsFor(font, settings.axes).length === 0
      // Glyphs of color fonts are often put together from others, so they stay in one file.
      const whole = settings.characters === 'all' || font.colored
      const { first, rest } = whole ? { first: available, rest: [] } : divide(available, wantedBy(settings))
      if (first.length === 0 && settings.characters === 'used') return UNUSED
      const keep = async (): Promise<Plan> => ({
        first: unchanged ? undefined : await create(font, '', undefined, settings),
        rest: undefined,
        characters: first.length > 0 ? first : available,
        removed: [],
      })
      try {
        if (whole || first.length === 0) return await keep()
        // Characters outside of `unicode-range` are never shown, so they can go in every case.
        const hidden = font.characters.length > available.length
        if (rest.length === 0 && !hidden) return await keep()
        const accents = (piece: number[]): number[] =>
          settings.characters === 'used' ? [] : hiddenAccents(piece, font.characters)
        const small = await create(font, '', first, settings, accents(first))
        if (settings.characters === 'used' || rest.length === 0) {
          const before = unchanged ? font.bytes : (await create(font, '', undefined, settings)).bytes
          if (small.bytes >= before) return await keep()
          return { first: small, rest: undefined, characters: first, removed: rest }
        }
        const complete = unchanged ? font.bytes : (await create(font, '', undefined, settings)).bytes
        if (!isWorthIt(small.bytes, complete)) return await keep()
        const others = await create(font, '-rest', rest, settings, accents(rest))
        return { first: small, rest: others, characters: first, removed: [] }
      } catch (error) {
        failed(font.file, error)
        return { first: undefined, rest: undefined, characters: available, removed: [] }
      }
    },
  }
}
