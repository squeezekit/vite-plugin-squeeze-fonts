import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { digest } from '@squeezekit/core'
import type { Font } from './font.ts'
import { ligaturesOf, namedShare } from './ligatures.ts'
import { isInvisible } from './pieces.ts'
import { SKIP, splitItems, unescapeCss } from './syntax.ts'
import type { Words } from './words.ts'

/** CSS that shows an icon, such as `.fa-user::before { content: "\f007" }`. */
export interface IconRule {
  /** The classes in each selector. Nested rules have one list for each level. */
  levels: string[][][]
  characters: number[]
}

/** Characters without a meaning of their own. Icon fonts use them, because no text contains them. */
export const isPrivate = (character: number): boolean =>
  (character >= 0xe000 && character <= 0xf8ff) || character >= 0xf0000

const CLASS = /\.((?:\\[\da-f]{1,6}\s?|\\[^\n]|[\w-]|[^\0-\x7f])+)/gi

/** Classes that an element needs. Those in `:not()` and `:is()` are left out, because it can go without them. */
function classesOf(selector: string): string[] {
  let text = selector.replace(new RegExp(SKIP, 'g'), '').replace(/\[[^\]]*\]/g, '')
  for (let before = ''; before !== text;) {
    before = text
    text = text.replace(/\([^()]*\)/g, '')
  }
  return Array.from(text.matchAll(CLASS), ([, name]) => unescapeCss(name!))
}

/** The characters that a declaration shows. Text such as `content: "New"` is no icon. */
function iconsIn(declaration: string): number[] {
  const text = declaration.replace(/\/\*[\s\S]*?\*\//g, '')
  const [, value] = /^\s*(?:content|--[\w-]+)\s*:([\s\S]*)$/i.exec(text) ?? []
  if (!value) return []
  return Array.from(value.matchAll(new RegExp(SKIP, 'g')), ([string]) => [
    ...unescapeCss(string.slice(1, -1)),
  ])
    .filter((characters) => characters.length === 1 || characters.every((character) => character > '\u007f'))
    .flatMap((characters) => characters.map((character) => character.codePointAt(0)!))
}

/** Finds the rules of a stylesheet that show single characters. */
export function iconRules(css: string): IconRule[] {
  const rules: IconRule[] = []
  const levels: (string[][] | undefined)[] = []
  let start = 0
  for (const { 0: part, index } of css.matchAll(
    new RegExp(`${SKIP}|\\\\[\\s\\S]|url\\(\\s*[^"'\\s)][^)]*\\)|[{};]`, 'gi'),
  )) {
    if (part === '{') {
      const prelude = css.slice(start, index).trim()
      levels.push(
        prelude.startsWith('@') ? undefined : splitItems(prelude).map(({ text }) => classesOf(text)),
      )
    } else if (part === ';' || part === '}') {
      const characters = iconsIn(css.slice(start, index))
      if (characters.length > 0)
        rules.push({ levels: levels.filter((level) => level !== undefined), characters })
      if (part === '}') levels.pop()
    } else continue
    start = index + 1
  }
  return rules
}

/** Whether an element can have the classes of a rule. */
export const isShown = ({ levels }: IconRule, hasClass: (name: string) => boolean): boolean =>
  levels.every((selectors) => selectors.some((classes) => classes.every(hasClass)))

export const classNames = ({ levels }: IconRule): string[] => levels.flat(2)

const START = /[-_]+/g

/**
 * Decides which names the project uses. Scripts can put names together, as in `fa-${name}`:
 *
 * - `fa-arrow-` only fits a few icons, so all of them count.
 * - `fa-` fits all of them, so the other half has to be somewhere as well, such as `'user'`.
 */
export class Names {
  readonly #words: Words
  readonly #keep: RegExp[]
  readonly #isWritten: (name: string) => boolean
  /** How many names begin with these letters. */
  readonly #starts = new Map<string, number>()
  readonly #amount: number
  /** Beginnings of names that the project adds something to, although they fit many icons. */
  readonly open = new Set<string>()

  constructor(
    all: Iterable<string>,
    words: Words,
    keep: readonly RegExp[],
    isWritten: (name: string) => boolean,
  ) {
    const names = new Set(all)
    this.#words = words
    this.#keep = [...keep]
    this.#isWritten = isWritten
    this.#amount = names.size
    for (const name of names) {
      for (const start of this.#startsOf(name)) this.#starts.set(start, (this.#starts.get(start) ?? 0) + 1)
    }
  }

  isUsed(name: string): boolean {
    if (this.#isWritten(name) || this.#keep.some((pattern) => pattern.test(name))) return true
    if (this.#withEnding(name, this.#isWritten)) return true
    const { alone } = this.#words
    for (const start of this.#startsOf(name)) {
      if (this.#starts.get(start)! * 4 <= this.#amount) return true
      this.open.add(start)
      const rest = name.slice(start.length)
      if (alone.has(rest) || this.#withEnding(rest, (part) => alone.has(part))) return true
    }
    return false
  }

  /** The beginnings of a name that a script adds something to. */
  #startsOf(name: string): string[] {
    return Array.from(name.matchAll(START), ({ 0: sign, index }) =>
      name.slice(0, index + sign.length),
    ).filter((start) => start.length < name.length && this.#words.starts.has(start))
  }

  /** `${name}-fill` needs the first half of the name. */
  #withEnding(name: string, has: (part: string) => boolean): boolean {
    return Array.from(name.matchAll(START)).some(
      ({ index }) => index > 0 && this.#words.ends.has(name.slice(index)) && has(name.slice(0, index)),
    )
  }
}

/** What a stylesheet says about its icons, and what the project needs of them. */
export interface IconSet {
  /** Changes with everything in here. It becomes a part of the CSS, so the CSS file gets another name. */
  id: string
  rules: IconRule[]
  /** The characters that rules show, and whether something has their classes. */
  named: ReadonlyMap<number, boolean>
  /** Characters in the files of the project. */
  written: ReadonlySet<number>
  words: Words | undefined
  keep: readonly RegExp[]
  /** Beginnings of names that scripts complete, such as `fa-`. */
  open: readonly string[]
}

const byNumber = (a: number, b: number): number => a - b
const hasPrivate = (rules: readonly IconRule[]): boolean =>
  rules.some(({ characters }) => characters.some(isPrivate))

/**
 * The icons in other stylesheets of the folder, by the path of these. Font Awesome has its fonts in
 * `solid.css`, and the icons in `fontawesome.css`. Stylesheets with their own fonts are not about these.
 */
async function rulesNextTo(file: string): Promise<Map<string, IconRule[]>> {
  const folder = path.dirname(file)
  const names = await readdir(folder).catch(() => [])
  const files = names.filter((name) => /\.css$/i.test(name) && name !== path.basename(file)).toSorted()
  const found = await Promise.all(
    files.map(async (name) => {
      const other = path.join(folder, name)
      const css = await readFile(other, 'utf8').catch(() => '')
      return [other, /@font-face/i.test(css) ? [] : iconRules(css)] as const
    }),
  )
  return new Map(found.filter(([, rules]) => hasPrivate(rules)))
}

export interface StylesheetIcons {
  css: string
  /** The path of the stylesheet, without a query. */
  file: string
  /** Icons that nobody uses get removed, so names in a font matter too. */
  removes: boolean
  /** Every font of the stylesheet already says which characters it is for. */
  hasRanges: boolean
  keep: readonly RegExp[]
  readWords: () => Promise<Words>
}

/** Below this, it is not worth to find out where icons are defined. */
const FEW = 10

/** Reads the icons of a stylesheet with fonts. Returns nothing when it has none. */
export async function readIcons(request: StylesheetIcons): Promise<IconSet | undefined> {
  const { css, removes, keep } = request
  const file = path.normalize(request.file)
  let sources = new Map([[file, iconRules(css)]])
  // CSS modules give classes other names, so nobody can find them in the project.
  if (/\.module\.\w+$/.test(file)) sources.clear()
  else if (!hasPrivate(sources.get(file)!)) sources = request.hasRanges ? new Map() : await rulesNextTo(file)
  const rules = [...sources.values()].flat()
  if (rules.length === 0 && !removes) return undefined

  const words = await request.readWords()
  const classes = rules.flatMap(classNames)
  // Names with other signs, such as `md:fa-user`, are not one word in the files. So they count as used.
  const names = new Names(classes, words, keep, (name) => words.all.has(name) || /[^\w-]/.test(name))
  const named = new Map<number, boolean>()
  for (const rule of rules) {
    const shown = isShown(rule, (name) => names.isUsed(name))
    for (const character of rule.characters) named.set(character, shown || (named.get(character) ?? false))
  }

  const written = new Set(words.characters)
  const own = [...named.keys()].filter(isPrivate)
  for (const [style, characters] of words.styles) {
    // This is where the icons come from, for example a Sass file with all of them. It does not use them.
    const defines =
      sources.has(style) || (own.length >= FEW && own.every((character) => characters.has(character)))
    for (const character of characters) if (!defines || !named.has(character)) written.add(character)
  }
  const used = [...named].filter(([, shown]) => shown).map(([character]) => character)
  const parts = [rules, used.toSorted(byNumber), [...written].toSorted(byNumber)]
  // Only the font knows which words are names, and nobody has opened it yet. So all words count.
  const id = digest(JSON.stringify(parts), removes ? words.id : '').slice(0, 8)
  return { id, rules, named, written, words: removes ? words : undefined, keep, open: [...names.open] }
}

/** How the icons of a font are divided. */
export interface DividedIcons {
  first: number[]
  rest: number[]
  /** Glyphs to keep besides those of `first`. Without it, HarfBuzz keeps every word that the letters can write. */
  glyphs: number[] | undefined
  /** Names that words in a page need. */
  names: string[]
  /** Icons in the first file, and in the whole font. */
  kept: number
  total: number
  /** Beginnings of names that scripts complete, such as `fa-`. */
  open: readonly string[]
}

/** Why an icon font stays in one piece. */
export interface WholeIcons {
  reason: string
  /** How many icons it has, when `icons: 'used'` would help. */
  removable?: number
}

/** Names in Quasar begin with a letter for the style: `o_home`, or `sym_o_home` for Material Symbols. */
const QUASAR = ['o_', 'r_', 's_', 'sym_o_', 'sym_r_', 'sym_s_']

const isAlone = (name: string, { alone }: Pick<Words, 'alone'>): boolean =>
  alone.has(name) || QUASAR.some((style) => alone.has(style + name))

/** The names of a font that stand alone somewhere, also several of them, as in `star star star_half`. */
function wordsOfFont(all: ReadonlyMap<string, number>, words: Words, keep: readonly RegExp[]): Names {
  const together = new Set<string>()
  for (const group of words.groups) {
    const parts = group.split(' ')
    if (parts.every((part) => all.has(part))) for (const part of parts) together.add(part)
  }
  return new Names(all.keys(), words, keep, (name) => together.has(name) || isAlone(name, words))
}

/**
 * Finds out which icons of a font belong together. Returns nothing for fonts that are not made of icons,
 * and those get divided by languages.
 */
export function divideIcons(
  font: Font,
  characters: readonly number[],
  set: IconSet | undefined,
  mode: 'split' | 'used',
  extra: (character: number) => boolean,
): DividedIcons | WholeIcons | undefined {
  const ligatures = ligaturesOf(font)
  const { glyphs, names } = ligatures
  const glyphOf = (character: number): number => glyphs.get(character) ?? 0
  const visible = characters.filter((character) => !isInvisible(character))
  const icons = new Set<number>()
  for (const character of set?.named.keys() ?? []) if (glyphs.has(character)) icons.add(glyphOf(character))
  const hasClasses =
    visible.filter((character) => icons.has(glyphOf(character))).length * 2 >= visible.length &&
    icons.size > 0
  const share = namedShare(ligatures)
  if (!hasClasses && mode === 'split') {
    // Letters write every icon, so all icons would be in the file with the letters.
    if (share < 0.9) return undefined
    return {
      reason: 'its icons are words, so browsers need them in one file',
      removable: new Set(names.values()).size,
    }
  }
  if (!hasClasses && share < 0.5) return undefined

  for (const glyph of names.values()) icons.add(glyph)
  const wanted = new Set<number>()
  for (const character of characters) {
    if (set?.named.get(character) || set?.written.has(character) || extra(character))
      wanted.add(glyphOf(character))
  }
  const found = mode === 'used' && set?.words ? wordsOfFont(names, set.words, set.keep) : undefined
  const words = found ? [...names.keys()].filter((name) => found.isUsed(name)) : []
  for (const name of words) wanted.add(names.get(name)!)

  const isFirst = (character: number): boolean =>
    isInvisible(character) ||
    wanted.has(glyphOf(character)) ||
    // Nobody can tell what these are, so they are not removed.
    (mode === 'used' && !icons.has(glyphOf(character)))
  const first = characters.filter(isFirst)
  const kept = [...wanted].filter((glyph) => icons.has(glyph)).length
  if (mode === 'used' && kept === 0 && ![...(set?.named.values() ?? [])].includes(true)) {
    return { reason: 'none of its icons is in your files, so all of them stay' }
  }
  return {
    first: kept > 0 || mode === 'used' ? first : [],
    rest: characters.filter((character) => !isFirst(character)),
    glyphs:
      mode === 'used' && names.size > 0
        ? [
            ...ligatures.withVariants([...first.map(glyphOf), ...words.map((name) => names.get(name)!)]),
          ].toSorted(byNumber)
        : undefined,
    names: words,
    kept,
    total: icons.size,
    open: [...new Set([...(set?.open ?? []), ...(found?.open ?? [])])],
  }
}

/** All names that `keepIcons` can have for a font. */
export const namesOf = (font: Font, set: IconSet | undefined): string[] => [
  ...(set?.rules ?? []).flatMap(classNames),
  ...ligaturesOf(font).names.keys(),
]

/** A font whose first file does not have all icons. */
export interface DividedFont {
  family: string
  font: Font
  set: IconSet | undefined
  /** The characters that are not in the first file. */
  others: ReadonlySet<number>
  /** The icons in the first file that words in a page need. */
  names: readonly string[]
  /** True when the other icons are gone. */
  removed: boolean
}

/**
 * Icons that the finished site names, although they are not in the first file. Most of them come from a
 * package that brings its own buttons. Its files are not a part of the project, so nobody has read them.
 */
export function namedInOutput(
  { font, set, others, names, removed }: DividedFont,
  output: Pick<Words, 'all' | 'alone'>,
  styles: readonly IconRule[],
): string[] {
  const found = new Set<string>()
  const add = (rules: readonly IconRule[]): void => {
    for (const rule of rules) {
      const isMissing = rule.characters.some((character) => others.has(character))
      if (!isMissing || !isShown(rule, (name) => output.all.has(name))) continue
      const name = classNames(rule).at(-1)
      if (name) found.add(name)
    }
  }
  add(set?.rules ?? [])
  if (removed) {
    add(styles)
    const kept = new Set(names)
    for (const name of ligaturesOf(font).names.keys()) {
      // Scripts are full of words such as `menu`, but `arrow_drop_down` can only be an icon.
      if (!kept.has(name) && /[-_]/.test(name) && isAlone(name, output)) found.add(name)
    }
  }
  return [...found].toSorted()
}

/** Reads the names in `keepIcons`. `*` stands for any text. */
export const iconPattern = (name: string): RegExp =>
  new RegExp(
    `^${name
      .split('*')
      .map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'))
      .join('.*')}$`,
  )
