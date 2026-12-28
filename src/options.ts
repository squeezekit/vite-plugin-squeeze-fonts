import type { FilterPattern } from 'vite'
import { OptionChecks, given, isOn, show, suggest } from '@squeezekit/core'
import { findLanguage, parseKeep } from './characters.ts'
import { LANGUAGES } from './data/languages.ts'

/** What happens with characters that the site does not seem to need. */
export type CharacterMode = 'split' | 'all' | 'used'

/** What happens with the icons of an icon font that the site does not seem to need. */
export type IconMode = 'split' | 'all' | 'used'

/** One value, or the smallest and the largest one. */
export type AxisLimit = number | readonly [min: number, max: number]

/** A font that most computers have. It is shown until the web font is there. */
export type LocalFont = 'Arial' | 'Times New Roman' | 'Georgia' | 'Courier New'

export interface FamilyOptions {
  /**
   * - `'split'` keeps all characters. Those that the site needs are in a first file. Browsers
   *   load the others only when they show up, for example in the name of a user.
   * - `'all'` keeps all characters in one file.
   * - `'used'` removes the characters that are not in your files, `languages` or `keep`.
   * @default 'split'
   */
  characters?: CharacterMode
  /**
   * Languages whose letters, punctuation and currency symbol are always in the first file,
   * such as `['tr', 'en']`. An empty list turns this off.
   * @default the languages in `<html lang="…">`
   */
  languages?: string[]
  /**
   * More characters for the first file: the characters themselves, such as `'₺€™'`,
   * or ranges, such as `'U+0400-04FF'`.
   */
  keep?: string | string[]
  /**
   * What happens with icon fonts, such as Font Awesome or Material Symbols.
   *
   * - `'split'` keeps all icons. Those whose class is in your files are in a first file. Browsers
   *   load the others only when a page shows one. Fonts that show an icon for a word, such as
   *   Material Symbols, stay in one file.
   * - `'all'` keeps all icons in one file.
   * - `'used'` removes the icons whose names are not in your files or `keepIcons`.
   * @default 'all' when `characters` is 'all', and 'split' otherwise
   */
  icons?: IconMode
  /**
   * Names of icons that your files do not contain as a whole, such as `['fa-user', 'fa-arrow-*']`
   * or `['home']`. They are in the first file, and always stay with `icons: 'used'`.
   */
  keepIcons?: string | string[]
  /**
   * Makes variable fonts smaller. `{ wght: [400, 700] }` keeps a part of an axis,
   * and `{ opsz: 14 }` replaces an axis by one value.
   */
  axes?: Record<string, AxisLimit>
  /**
   * Adds a font from the visitor's computer, stretched to the size of the web font, so that
   * the page does not move when the web font arrives. Name one to choose it yourself.
   * @default true
   */
  fallback?: boolean | LocalFont
}

export interface FontOptions extends FamilyOptions {
  /**
   * The build goes into a mobile app, for example with Capacitor. All fonts are a part of the
   * app then, so each one becomes a single file:
   * - `characters` is `'all'`, unless you set it
   * - originals and other formats that no file uses any more are removed from the output
   * @default false
   * @example process.env.APP === 'true'
   */
  app?: boolean
  /**
   * Adds `<link rel="preload">` to the HTML files of a build, for the fonts that the first
   * view of each page needs. Browsers then load them together with the CSS, and not after it.
   * @default false
   */
  preload?: boolean
  /**
   * What happens with fonts that scripts import, for `new FontFace()` or a game engine. A script
   * gets one URL, so such a font stays one file and only becomes WOFF2.
   *
   * - `'auto'` changes a font when its script gives it to the browser, or to an engine that does.
   * - `true` changes all of them. Some libraries, such as opentype.js and troika-three-text,
   *   cannot read WOFF2. Leave their fonts out with `exclude`.
   * - `false` changes none of them.
   * @default 'auto'
   */
  scripts?: boolean | 'auto'
  /** Other settings for single families, by the name in `font-family`. */
  families?: Record<string, FamilyOptions>
  /**
   * More files and folders with text of the site, relative to the Vite root. The files in the
   * root are always read, except for those that Git ignores.
   */
  content?: string | string[]
  /** Only change font files that match. */
  include?: FilterPattern
  /** Never change font files that match. */
  exclude?: FilterPattern
  /**
   * Where finished fonts are kept.
   * @default 'node_modules/.cache/squeezekit/font'
   */
  cacheDir?: string
  /**
   * How many files are created at the same time.
   * @default half of the processor cores, at most 8
   */
  concurrency?: number
  /**
   * What to do when a font cannot be read: stop the build, or print a warning and keep the file.
   * @default 'fail'
   */
  onError?: 'fail' | 'warn'
  /**
   * What to print after a build.
   * @default 'summary'
   */
  report?: 'summary' | 'verbose' | false
}

/** The settings of one family. */
export interface Settings {
  characters: CharacterMode
  /** Undefined means: the languages of the site. */
  languages: string[] | undefined
  keep: string[]
  /** Undefined means: like `characters`, but never `'used'`. */
  icons: IconMode | undefined
  keepIcons: string[]
  axes: Record<string, AxisLimit>
  fallback: boolean | LocalFont
}

export interface ResolvedOptions extends Settings {
  app: boolean
  preload: boolean
  scripts: boolean | 'auto'
  /** By the name in lower case, because `font-family` does not care about case. */
  families: Map<string, Settings & { name: string }>
  content: string[]
  include: FilterPattern
  exclude: FilterPattern
  cacheDir: string | undefined
  concurrency: number | undefined
  onError: 'fail' | 'warn'
  report: 'summary' | 'verbose' | false
  disabled: boolean
}

/** Nobody loses an icon without asking for it, so `characters: 'used'` does not count for icons. */
export const iconModeOf = ({ icons, characters }: Settings): IconMode =>
  icons ?? (characters === 'all' ? 'all' : 'split')

export const NAME = '@squeezekit/vite-plugin-squeeze-fonts'
const ENV = 'SQUEEZEKIT_FONT_'

const MODES: readonly CharacterMode[] = ['split', 'all', 'used']
const LOCAL_FONTS: readonly LocalFont[] = ['Arial', 'Times New Roman', 'Georgia', 'Courier New']

export const defaultSettings: Settings = {
  characters: 'split',
  languages: undefined,
  keep: [],
  icons: undefined,
  keepIcons: [],
  axes: {},
  fallback: true,
}

/** What `app` changes. A second file would not save anything, because an app contains both. */
const APP_DEFAULTS = { characters: 'all' } satisfies FamilyOptions

const FAMILY_KEYS = Object.keys(defaultSettings)
/** The names of all options. */
export const OPTION_NAMES: readonly string[] = [
  ...FAMILY_KEYS,
  'app',
  'preload',
  'scripts',
  'families',
  'content',
  'include',
  'exclude',
  'cacheDir',
  'concurrency',
  'onError',
  'report',
]

const check: OptionChecks = new OptionChecks(NAME)

function listOf(value: unknown, source: string): string[] {
  const list = Array.isArray(value) ? value : [value]
  for (const item of list) {
    if (typeof item !== 'string' || !item) {
      throw check.error(`${source} must contain texts that are not empty, got ${show(item)}.`)
    }
  }
  return list as string[]
}

function parseAxes(value: unknown, source: string): Record<string, AxisLimit> {
  check.object(value, source)
  for (const [tag, limit] of Object.entries(value)) {
    if (!/^[\x20-\x7e]{4}$/.test(tag)) {
      throw check.error(`${source} has the axis ${show(tag)}, but the names of axes have four characters.`)
    }
    const isNumber = (part: unknown): part is number => typeof part === 'number' && Number.isFinite(part)
    const isRange =
      Array.isArray(limit) && limit.length === 2 && limit.every(isNumber) && (limit[0] as number) <= limit[1]!
    if (!isNumber(limit) && !isRange) {
      throw check.error(
        `The axis "${tag}" in ${source} must be a number or [smallest, largest], got ${show(limit)}.`,
      )
    }
  }
  return value as Record<string, AxisLimit>
}

/** Checks the options that also exist for single families. */
function parseSettings(input: FamilyOptions, defaults: Settings, label: (key: string) => string): Settings {
  const merged = { ...defaults, ...given(input) } as Settings
  check.oneOf(merged.characters, MODES, label('characters'))
  if (merged.languages !== undefined) {
    if (!Array.isArray(merged.languages)) {
      throw check.error(`${label('languages')} must be an array, got ${show(merged.languages)}.`)
    }
    for (const language of listOf(merged.languages, label('languages'))) {
      if (findLanguage(language)) continue
      const short = Object.keys(LANGUAGES).filter((name) => name.length === 2)
      const hint = language.length > 3 ? ' Use a code such as "tr" or "en".' : suggest(language, short)
      throw check.error(`${label('languages')} has the unknown language ${show(language)}.${hint}`)
    }
  }
  merged.keep = input.keep === undefined ? defaults.keep : listOf(input.keep, label('keep'))
  for (const value of merged.keep) {
    if (parseKeep(value)) continue
    throw check.error(`${label('keep')} has the range ${show(value)}, but ranges look like "U+0400-04FF".`)
  }
  if (merged.icons !== undefined) check.oneOf(merged.icons, MODES, label('icons'))
  merged.keepIcons =
    input.keepIcons === undefined ? defaults.keepIcons : listOf(input.keepIcons, label('keepIcons'))
  for (const name of merged.keepIcons) {
    if (/^[^\s.,]+$/.test(name)) continue
    throw check.error(
      `${label('keepIcons')} has ${show(name)}, but it needs one name for each icon, such as "fa-user" or "home".`,
    )
  }
  merged.axes = parseAxes(merged.axes, label('axes'))
  check.oneOf(merged.fallback, [true, false, ...LOCAL_FONTS], label('fallback'))
  return merged
}

export function resolveOptions(
  input: FontOptions = {},
  env: Record<string, string | undefined> = process.env,
): ResolvedOptions {
  check.object(input)
  check.keys(input, OPTION_NAMES)
  const inApp = env[`${ENV}APP`]
  const app = inApp === undefined ? (input.app ?? false) : isOn(inApp)
  check.flag(app, '"app"')
  const preload = input.preload ?? false
  check.flag(preload, '"preload"')
  const scripts = input.scripts ?? 'auto'
  check.oneOf(scripts, ['auto', true, false], '"scripts"')
  const { characters, languages, keep, icons, keepIcons, axes, fallback } = input
  const settings = parseSettings(
    given({ characters, languages, keep, icons, keepIcons, axes, fallback }) as FamilyOptions,
    { ...defaultSettings, ...(app ? APP_DEFAULTS : {}) },
    (key) => `"${key}"`,
  )
  const mode = env[`${ENV}CHARACTERS`]
  if (mode) {
    check.oneOf(mode, MODES, `${ENV}CHARACTERS`)
    settings.characters = mode as CharacterMode
  }
  const iconMode = env[`${ENV}ICONS`]
  if (iconMode) {
    check.oneOf(iconMode, MODES, `${ENV}ICONS`)
    settings.icons = iconMode as IconMode
  }

  const families: ResolvedOptions['families'] = new Map()
  if (input.families !== undefined) {
    check.object(input.families, '"families"')
    for (const [name, family] of Object.entries(input.families)) {
      check.object(family, `"families" → "${name}"`)
      check.keys(family, FAMILY_KEYS, `option for the family "${name}"`)
      const own = parseSettings(family, settings, (key) => `"${key}" of the family "${name}"`)
      families.set(name.toLowerCase(), { ...own, name })
    }
  }

  const onError = input.onError ?? 'fail'
  const report = input.report ?? 'summary'
  check.oneOf(onError, ['fail', 'warn'], '"onError"')
  check.oneOf(report, ['summary', 'verbose', false], '"report"')
  if (input.concurrency !== undefined) check.positiveInteger(input.concurrency, '"concurrency"')
  const concurrency = env[`${ENV}CONCURRENCY`]
  return {
    ...settings,
    app,
    preload,
    scripts,
    families,
    content: input.content === undefined ? [] : listOf(input.content, '"content"'),
    include: input.include ?? null,
    exclude: input.exclude ?? null,
    cacheDir: env[`${ENV}CACHE_DIR`] || input.cacheDir,
    concurrency: concurrency
      ? check.positiveInteger(Number(concurrency), `${ENV}CONCURRENCY`)
      : input.concurrency,
    onError,
    report,
    disabled: isOn(env[`${ENV}DISABLE`]),
  }
}
