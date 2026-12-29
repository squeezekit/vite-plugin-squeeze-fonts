import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { Cache, defaultCacheDir, digest, fingerprint, safeStem, type Variant } from '@squeezekit/core'
import { createFilter, type ResolvedConfig } from 'vite'
import { firstCharacters, keptCharacters, type Characters } from './characters.ts'
import { STYLES, divideEmoji, glyphsOf, isEmojiFont, type EmojiPiece } from './emoji.ts'
import {
  TOOLS,
  charactersWithStyle,
  limitsFor,
  missingIn,
  openFont,
  subsetWithNumbers,
  toWoff2,
  type Font,
} from './font.ts'
import { divideIcons, iconPattern, readIcons, type IconSet } from './icons.ts'
import { changedIn, joinSequences, lostNames, sequencesOf } from './ligatures.ts'
import { iconModeOf, type ResolvedOptions, type Settings } from './options.ts'
import { divide, hiddenAccents, isWorthIt } from './pieces.ts'
import type { Report } from './report.ts'
import { scanProject, type Found } from './scan.ts'
import { descriptor, familyName, fontFaces } from './syntax.ts'
import { readWords, type Words } from './words.ts'

/** Raise this when the same options and tools give other files or other CSS than before. */
const VERSION = 1
/** The same for fonts with colors or emoji. */
const COLOR_VERSION = 1
/** Gives stylesheets another name when only the files of such fonts change. */
export const COLOR_ID: string = digest(`colors ${COLOR_VERSION}`).slice(0, 8)

export interface SourceFont extends Font {
  file: string
  /** Size of the original file. */
  bytes: number
  key: string
  woff2: boolean
}

export interface Piece extends Variant {
  characters: number[]
  /** The same characters of the other fonts in a rule, for browsers that need another kind of colors. */
  alternatives: Variant[]
}

/** How many icons of a font are in its first file. */
export interface IconCount {
  kept: number
  total: number
  /** The names of the icons in the first file that words in a page need. */
  names: readonly string[]
  /** Beginnings of names that scripts complete, such as `fa-`. */
  open: readonly string[]
  /** True when the others are gone. */
  removed: boolean
}

/** What becomes of a font. */
export interface Plan {
  /** Undefined when the original file stays. */
  first: Piece | undefined
  /** Browsers load these for other characters. A later one wins, and the first file wins over all of them. */
  others: Piece[]
  /** What visitors load right away, in any case. */
  characters: number[]
  /** What `characters: 'used'` took away. */
  removed: number[]
  /** Only for icon fonts that do not stay as they are. */
  icons?: IconCount | undefined
  /** Why a font with colors or emoji could not be divided. */
  problem?: string
  /** True when each file has whole families of emoji. */
  isEmoji?: boolean
  /** True when the font has nothing that the site needs, so that its rule can go. */
  unused?: boolean
  /** Why the original file stays. */
  reason?: string
  /** How many icons the font has, when `icons: 'used'` would make it smaller. */
  removable?: number | undefined
}

/** Everything that the steps of one build share. */
export interface Context {
  options: ResolvedOptions
  config: ResolvedConfig
  report: Report
  /** Identifies the settings and the characters. Changes when the output could change. */
  id: string
  accepts(file: string): boolean
  settingsOf(family: string): Settings
  /** The icons of all stylesheets that have been read, by the id in their marker. */
  icons: ReadonlyMap<string, IconSet>
  /** Reads the icons of a stylesheet before Vite gives it a name. */
  readIcons(css: string, file: string): Promise<IconSet | undefined>
  /** Whether one of these fonts has colors or emoji. */
  hasColors(files: readonly string[]): Promise<boolean>
  /** Opens a font, or applies the `onError` option when that does not work. */
  open(file: string): Promise<SourceFont | undefined>
  /** Opens a font that some browsers load instead of another one. Returns nothing when that does not work. */
  openAlternative(file: string): Promise<SourceFont | undefined>
  /** Creates the files for a font. `range` tells which characters its `unicode-range` allows. */
  plan(
    font: SourceFont,
    settings: Settings,
    range: (character: number) => boolean,
    icons?: IconSet,
    alternatives?: readonly SourceFont[],
  ): Promise<Plan>
}

const isUsed = (settings: Settings): boolean =>
  settings.characters !== 'all' || iconModeOf(settings) !== 'all'

/** Leaves out what has no effect, so that the names of files only change when something else does. */
const relevantSettings = <T extends Settings>({ keepIcons, ...others }: T) => ({
  ...others,
  keepIcons: keepIcons.length > 0 ? keepIcons : undefined,
})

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
    : { text: '', languages: [], files: [] }

  // `preload` only changes HTML files, whose names stay the same. `scripts` does not change any CSS.
  const {
    app,
    preload: _____,
    scripts: ______,
    concurrency: _,
    cacheDir: __,
    onError: ___,
    report: ____,
    ...relevant
  } = options
  // The CSS of an app names fewer formats. `undefined` is left out, so websites keep the names of their files.
  const settings = {
    ...relevantSettings(relevant),
    app: app || undefined,
    families: [...options.families].map(([name, family]) => [name, relevantSettings(family)]),
  }
  const { text, languages } = found
  const id = digest(fingerprint([VERSION, TOOLS, { text, languages }, settings])).slice(0, 8)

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

  let words: Promise<Words> | undefined
  const icons = new Map<string, IconSet>()

  /** What a new file needs besides its characters. */
  interface Needs {
    /** Characters that are not in its `unicode-range`. */
    hidden?: number[]
    glyphs?: number[] | undefined
    names?: string[]
    /** Emoji of several characters. */
    sequences?: number[][]
  }

  const createFile = async (
    font: SourceFont,
    label: string,
    characters: number[] | undefined,
    settings: Settings,
    { hidden = [], glyphs, names, sequences = [] }: Needs = {},
  ): Promise<Variant> => {
    const limits = limitsFor(font, settings.axes)
    const parts: unknown[] = [VERSION, characters, hidden, limits, ...(glyphs ? [glyphs] : [])]
    // A file with all characters is only packed again.
    if (font.colored && (characters || limits.length > 0)) parts.push({ colors: COLOR_VERSION })
    const key = digest(font.key, TOOLS, fingerprint(parts))
    const variant = await cache.store(key, `${safeStem(font.file, 'font')}${label}.woff2`, async () => {
      if (!characters && limits.length === 0) return toWoff2(font.data)
      const { data, numbers } = subsetWithNumbers(
        font,
        characters && [...characters, ...hidden],
        limits,
        glyphs,
      )
      const missing = missingIn(data, characters ?? font.characters)
      if (missing.length > 0) {
        throw new Error(
          `the new file would lose ${missing.length} characters. Leave the font out with "exclude"`,
        )
      }
      const lost = names ? lostNames(font, data, names) : []
      if (lost.length > 0) {
        throw new Error(`the new file would lose the icon "${lost[0]}". Leave the font out with "exclude"`)
      }
      const texts = font.colored
        ? [...(characters ?? font.characters).map((one) => [one]), ...sequences]
        : sequences
      const [text] = texts.length > 0 ? changedIn(font, data, texts, numbers) : []
      if (text) throw new Error(`the new file would lose ${String.fromCodePoint(...text)}`)
      return toWoff2(data)
    })
    report.variant(variant.file, variant.cached)
    return variant
  }

  const create = async (
    [font, ...alternatives]: readonly [SourceFont, ...SourceFont[]],
    label: string,
    characters: number[] | undefined,
    settings: Settings,
    needsOf: (font: SourceFont) => Needs = () => ({}),
  ): Promise<Piece> => {
    const [variant, ...others] = await Promise.all(
      [font, ...alternatives].map((one) => createFile(one, label, characters, settings, needsOf(one))),
    )
    return { ...variant!, characters: characters ?? font.characters, alternatives: others }
  }

  const files = new Map<string, Promise<SourceFont>>()
  const fonts = new Map<string, Promise<SourceFont | undefined>>()
  const failed = (file: string, error: unknown): void => {
    const reason = error instanceof Error ? error.message : String(error)
    const message = `Cannot change the font ${report.relative(file)}: ${reason}.`
    if (options.onError === 'fail') throw Object.assign(new Error(message, { cause: error }), { id: file })
    report.warn(message)
  }
  const readNow = async (file: string): Promise<SourceFont> => {
    const input = await readFile(file)
    return {
      ...(await openFont(input)),
      file,
      bytes: input.length,
      key: digest(input),
      woff2: input.toString('latin1', 0, 4) === 'wOF2',
    }
  }
  const read = (file: string): Promise<SourceFont> => {
    let font = files.get(file)
    if (!font) {
      font = readNow(file)
      files.set(file, font)
    }
    return font
  }
  const accepts = createFilter(options.include, options.exclude, { resolve: root })

  return {
    options,
    config,
    report,
    id,
    accepts: (file) => accepts(file),
    settingsOf: (family) => options.families.get(family.toLowerCase()) ?? options,
    icons,
    async readIcons(css, file) {
      const faces = fontFaces(css)
      const families = faces.map((face) => descriptor(face, 'font-family') ?? '')
      const settings = families.map(
        (family) => options.families.get(familyName(family).toLowerCase()) ?? options,
      )
      if (settings.every((one) => iconModeOf(one) === 'all')) return undefined
      const set = await readIcons({
        css,
        file,
        removes: settings.some((one) => iconModeOf(one) === 'used'),
        hasRanges: faces.every((face) => descriptor(face, 'unicode-range') !== undefined),
        keep: [...new Set(settings.flatMap(({ keepIcons }) => keepIcons))].map(iconPattern),
        readWords: () => (words ??= readWords(found.files)),
      })
      if (set) icons.set(set.id, set)
      return set
    },
    async hasColors(names) {
      const found = await Promise.all(
        names
          .filter((file) => accepts(file))
          .map(async (file) => {
            // Whatever is wrong with this file, the build says it later.
            const font = await read(file).catch(() => undefined)
            return font !== undefined && (font.colored || isEmojiFont(font.characters))
          }),
      )
      return found.includes(true)
    },
    open(file) {
      let font = fonts.get(file)
      if (!font) {
        font = read(file).catch((error: unknown) => {
          failed(file, error)
          return undefined
        })
        fonts.set(file, font)
      }
      return font
    },
    openAlternative: (file) => read(file).catch(() => undefined),
    async plan(font, settings, range, set, alternatives = []) {
      const fonts = [font, ...alternatives] as const
      const available = font.characters.filter(range)
      // Characters outside of `unicode-range` are never shown, so they can go in every case.
      const hidden = font.characters.length > available.length
      const unchanged = font.woff2 && limitsFor(font, settings.axes).length === 0
      const iconMode = iconModeOf(settings)
      const found =
        iconMode === 'all'
          ? undefined
          : divideIcons(font, available, set, iconMode, keptCharacters(settings.keep))
      const pieces = found && 'first' in found ? found : undefined
      const stays = found && 'reason' in found ? found : undefined
      const isEmoji = !pieces && settings.characters === 'split' && isEmojiFont(font.characters)
      const mode = pieces ? iconMode : settings.characters
      const isWhole =
        settings.characters === 'all' ||
        // Removing other characters does not touch the icons.
        (stays !== undefined && !hidden && settings.characters !== 'used')
      const whole = !pieces && isWhole
      const { first, rest } =
        pieces ?? (whole ? { first: available, rest: [] } : divide(available, wantedBy(settings)))
      const icons = pieces && {
        kept: pieces.kept,
        total: pieces.total,
        names: pieces.names,
        open: pieces.open,
        removed: mode === 'used',
      }
      if (first.length === 0 && mode === 'used') {
        return { first: undefined, others: [], characters: [], removed: available, unused: true, icons }
      }
      const removable = settings.icons === undefined ? stays?.removable : undefined
      const keep = async (problem?: string): Promise<Plan> => ({
        first: unchanged ? undefined : await create(fonts, '', undefined, settings),
        others: [],
        characters: first.length > 0 ? first : available,
        removed: [],
        ...(stays?.reason && { reason: stays.reason }),
        ...(problem && { problem }),
        removable,
      })
      const packed = async (): Promise<number> =>
        unchanged ? font.bytes : (await create(fonts, '', undefined, settings)).bytes
      try {
        if (whole) return await keep()
        if (isEmoji && available.length > 0) {
          const known = new Map(fonts.map((one) => [one, sequencesOf(one)]))
          const sequences = joinSequences([...known.values()])
          if (!sequences) return await keep('the plugin does not know how it joins emoji')
          const bytes = await packed()
          const divided = divideEmoji({
            characters: font.characters,
            sequences,
            available,
            wanted: first,
            styled: charactersWithStyle(font, STYLES),
            bytes,
          })
          const createEmoji = (label: string, piece: EmojiPiece): Promise<Piece> =>
            create(fonts, label, piece.characters, settings, (one) => ({
              hidden: piece.hidden,
              sequences: piece.sequences,
              glyphs: piece.isExact ? glyphsOf(one, known.get(one)!, piece) : undefined,
            }))
          const small = await createEmoji('', divided.first)
          if (!isWorthIt(small.bytes, bytes)) return await keep()
          const others = await Promise.all(
            divided.others.map((piece, i) => createEmoji(`-rest${divided.others.length - i}`, piece)),
          )
          return { first: small, others, characters: small.characters, removed: [], isEmoji }
        }
        if (first.length === 0) return await keep()
        if (rest.length === 0 && !hidden) return await keep()
        const accents = (piece: number[]): number[] =>
          pieces || mode === 'used' ? [] : hiddenAccents(piece, font.characters)
        const styles = !pieces && isEmojiFont(font.characters) ? STYLES : []
        const small = await create(fonts, '', first, settings, () => ({
          ...pieces,
          hidden: [...accents(first), ...styles],
        }))
        if (mode === 'used' || rest.length === 0) {
          if (small.bytes >= (await packed())) return await keep()
          return { first: small, others: [], characters: first, removed: rest, icons, removable }
        }
        if (!isWorthIt(small.bytes, await packed())) return await keep()
        const others = await create(fonts, '-rest', rest, settings, () => ({ hidden: accents(rest) }))
        return { first: small, others: [others], characters: first, removed: [], icons }
      } catch (error) {
        const stays: Plan = { first: undefined, others: [], characters: available, removed: [] }
        if (font.colored || isEmoji) {
          // Nobody asked for this font to be divided, and pages show it without that as well.
          const isBroken = !(error instanceof Error) || error instanceof RangeError
          const reason = isBroken ? 'the plugin cannot read its colors' : error.message
          return await keep(reason).catch(() => ({ ...stays, problem: reason }))
        }
        failed(font.file, error)
        return stays
      }
    },
  }
}
