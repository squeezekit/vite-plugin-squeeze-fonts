import {
  isMarkedFor,
  replaceDeclarations,
  replaceUrls,
  findOutput,
  mark,
  isLocalUrl,
  unmark,
  urlsIn,
  withoutMarkers,
  type Declaration,
} from '@squeezekit/core'
import type { Context, Plan, SourceFont } from './context.ts'
import { addToLists, fallbackFace, readChoices, type Choice } from './fallback.ts'
import { limitsFor, measure } from './font.ts'
import { isPrivate, namesOf, type DividedFont, type IconSet } from './icons.ts'
import { iconModeOf, type Settings } from './options.ts'
import { looseAccents } from './pieces.ts'
import { formatRanges, inRanges, parseRanges } from './ranges.ts'
import { descriptor, familyName, fontFaces, splitItems, weightsOf, type FontFace } from './syntax.ts'

export const FONT_FILE = /\.(?:woff2?|ttf|otf)$/i
/** Also the formats that only very old browsers load. */
export const ANY_FONT_FILE = /\.(?:woff2?|ttf|otf|eot|svg)$/i

/** Step 1: marks the fonts in the CSS that Vite compiled. */
export const markFonts = (
  css: string,
  ids: readonly string[],
  assetName: (reference: string) => string,
): string =>
  replaceDeclarations(css, ({ property, value }) => {
    if (property.toLowerCase() !== 'src') return undefined
    const marked = replaceUrls(value, (url) =>
      isLocalUrl(url, FONT_FILE, assetName, true) ? `url("${ids.reduce(mark, url)}")` : undefined,
    )
    return marked === value ? undefined : `${property}:${marked}`
  })

/** A stylesheet in the output, and what the plugin can do there. */
export interface Output {
  fileName: string
  /** Finds the source of a file by its name in the output. */
  sourceOf(name: string): string | undefined
  /** Writes a new file and returns its URL for this stylesheet. */
  emit(name: string, file: string): Promise<{ name: string; url: string }>
  /** Notes that new files took the place of another one. */
  replaced(name: string, source: string, by: string[]): void
}

interface FontFile {
  name: string
  file: string
}

/** The file of a rule that browsers load. */
interface Source extends FontFile {
  /** What `src` says about it. */
  text: string
  /** What the stylesheet of the rule says about icons. */
  icons: IconSet | undefined
  local: string[]
}

interface Edit {
  start: number
  end: number
  text: string
}

interface UsedFont {
  font: SourceFont
  weights: [min: number, max: number]
  italic: boolean
  characters: number[]
}

interface Family {
  name: string
  settings: Settings
  fonts: UsedFont[]
  removed: Set<number>
}

interface Sheet {
  edits: Edit[]
  /** Families that this stylesheet defines, by their name in lower case. */
  families: Set<string>
}

const SPACE = 0x20
/** Arial and the others have no letters above this. */
const LAST_LOCAL = 0x2e80

const sheetKey = (css: string, { fileName }: Output): string => `${fileName}\0${css}`

/** Step 2: replaces the fonts in all stylesheets of a build. Reads everything first, because files depend on each other. */
export class Stylesheets {
  readonly #context: Context
  readonly #sheets = new Map<string, Sheet>()
  readonly #families = new Map<string, Family>()
  /** Families whose fallback the author wrote. */
  readonly #handmade = new Set<string>()
  /** The new files that browsers only load for rare characters. */
  readonly rest = new Set<string>()
  readonly icons: DividedFont[] = []
  /** The names of all icons, when `keepIcons` has to be checked. */
  readonly iconNames = new Set<string>()
  #fallbacks: Map<string, string[]> | undefined

  constructor(context: Context) {
    this.#context = context
  }

  get families(): Iterable<Family> {
    return this.#families.values()
  }

  async read(css: string, output: Output): Promise<void> {
    const sheet: Sheet = { edits: [], families: new Set() }
    this.#sheets.set(sheetKey(css, output), sheet)
    const faces = fontFaces(css)
    const results = await Promise.all(faces.map((face) => this.#replace(face, output, sheet)))
    for (const [i, text] of results.entries()) {
      const { start, end } = faces[i]!
      if (text !== undefined) sheet.edits.push({ start, end, text })
    }
  }

  /** Decides on the local fonts, when all stylesheets are known. */
  prepare(sheets: Iterable<string>): void {
    const wanted = [...this.#families].filter(([, { settings }]) => settings.fallback)
    const names = new Set(wanted.map(([key]) => key).filter((key) => !this.#handmade.has(`${key} fallback`)))
    const choices = new Map<string, Choice>()
    for (const css of sheets) readChoices(css, names, choices)
    this.#fallbacks = new Map()
    for (const [key, family] of wanted) {
      if (!names.has(key)) continue
      const { fallback } = family.settings
      const local = typeof fallback === 'string' ? fallback : (choices.get(key) ?? 'Arial')
      const rules = local ? this.#facesFor(family, local) : []
      if (rules.length > 0) this.#fallbacks.set(key, rules)
    }
  }

  /** The new text of a stylesheet that was read before. */
  write(css: string, output: Output): string {
    const sheet = this.#sheets.get(sheetKey(css, output))
    const fallbacks = this.#fallbacks!
    let result = css
    if (sheet) {
      const last = fontFaces(css).at(-1)
      const rules = [...sheet.families].toSorted().flatMap((key) => fallbacks.get(key) ?? [])
      if (last && rules.length > 0) sheet.edits.push({ start: last.end, end: last.end, text: rules.join('') })
      for (const { start, end, text } of sheet.edits.toSorted((a, b) => b.start - a.start || b.end - a.end)) {
        result = result.slice(0, start) + text + result.slice(end)
      }
    }
    const names = new Map([...fallbacks.keys()].map((key) => [key, this.#families.get(key)!.name]))
    return unmarkAll(addToLists(result, names), [this.#context.id, ...this.#context.icons.keys()])
  }

  #facesFor({ name, fonts, settings }: Family, local: Exclude<Choice, false>): string[] {
    const latin = fonts
      .filter(({ italic }) => !italic)
      .map((used) => ({ ...used, distance: (weight: number) => distanceTo(used.weights, weight) }))
    const pick = (weight: number) => {
      for (const used of latin.toSorted((a, b) => a.distance(weight) - b.distance(weight))) {
        const [min, max] = used.weights
        // Limited axes also limit the weights.
        const limit = settings.axes.wght
        const [low, high] =
          limit === undefined ? [min, max] : typeof limit === 'number' ? [limit, limit] : limit
        const real = Math.min(Math.max(weight, min, low), max, high)
        const metrics = measure(used.font.data, real)
        if (metrics) return { metrics, weight: real, font: used.font }
      }
      return undefined
    }
    const regular = pick(400)
    if (!regular) return []
    const characters = [...new Set(fonts.flatMap((used) => used.characters))]
      .filter((character) => character < LAST_LOCAL)
      .toSorted((a, b) => a - b)
    const range = formatRanges(characters, () => true, 60)
    const rules: string[] = []
    if (regular.weight < 600) rules.push(fallbackFace(name, local, regular.metrics, false, range))
    const bold = pick(700)
    if (bold && bold.weight >= 600) rules.push(fallbackFace(name, local, bold.metrics, true, range))
    return rules
  }

  async #replace(face: FontFace, output: Output, sheet: Sheet): Promise<string | undefined> {
    const { report, id } = this.#context
    const family = familyName(descriptor(face, 'font-family') ?? '')
    const key = family.toLowerCase()
    if (key.endsWith('fallback')) this.#handmade.add(key)
    const src = face.declarations.findLast(
      ({ property, value }) =>
        property.toLowerCase() === 'src' && urlsIn(value).some((url) => isMarkedFor(url, id)),
    )
    if (!src || !family) return undefined

    const skip = (reason: string): undefined => void report.skipped(output.fileName, family, reason)
    const source = this.#sourceOf(src, output)
    if (typeof source === 'string') return skip(source)
    if (!this.#context.accepts(source.file)) return skip('excluded by include/exclude')
    const rangeText = descriptor(face, 'unicode-range')
    const range = rangeText === undefined ? undefined : parseRanges(rangeText)
    if (rangeText !== undefined && !range) return skip(`cannot read its unicode-range: ${rangeText}`)

    const font = await this.#context.open(source.file)
    if (!font) return undefined
    const settings = this.#context.settingsOf(family)
    if (settings.keepIcons.length > 0)
      for (const name of namesOf(font, source.icons)) this.iconNames.add(name)
    const known = this.#families.get(key) ?? { name: family, settings, fonts: [], removed: new Set<number>() }
    this.#families.set(key, known)
    sheet.families.add(key)
    const allowed = (character: number): boolean => !range || inRanges(range, character)
    const others = this.#context.options.app ? this.#othersOf(face, source, output) : []
    const replaced = (files: FontFile[], by: string[]): void => {
      for (const { name, file } of files) output.replaced(name, file, by)
    }
    const plan: Plan = font.locked
      ? { first: undefined, rest: undefined, characters: font.characters.filter(allowed), removed: [] }
      : await this.#context.plan(font, settings, allowed, source.icons)
    if (font.locked) skip(font.locked)
    if (plan.icons) {
      const { icons: set } = source
      const { names, removed } = plan.icons
      const others = new Set(plan.rest?.characters ?? plan.removed)
      this.icons.push({ family, font, set, others, names, removed })
      report.icons(font.file, plan.icons, font.bytes, plan.first?.bytes ?? 0)
    }
    for (const character of plan.removed) {
      // Text can have a sun or an arrow, and does not get them from an icon font.
      if (!plan.icons || isPrivate(character)) known.removed.add(character)
    }
    if (plan.unused) {
      report.optimized(font.file, { before: font.bytes, first: 0, rest: 0 })
      replaced([source, ...others], [])
      return ''
    }
    known.fonts.push({
      font,
      weights: weightsOf(face),
      italic: /italic|oblique/i.test(descriptor(face, 'font-style') ?? ''),
      characters: plan.characters,
    })
    const { first, rest } = plan
    if (plan.reason && iconModeOf(settings) === 'used') {
      report.note(`stays ${font.file}`, `${report.relative(font.file)} stays as it is: ${plan.reason}`)
    }
    if (plan.removable) report.canRemoveIcons(font.file, plan.removable, font.bytes)
    if (!first) {
      if (font.locked || !font.woff2) return undefined
      skip(plan.reason ?? 'a smaller file would not help')
      // With `tech()`, web views that cannot show the first file load another one.
      if (others.length === 0 || /\btech\(/i.test(source.text)) return undefined
      replaced(others, [source.name])
      return writeFace(face, src, {
        file: source.text,
        ranges: rangeText,
        weights: undefined,
        local: source.local,
      })
    }

    const { bytes, file } = first
    report.optimized(font.file, { before: font.bytes, first: bytes, rest: rest?.bytes ?? 0, file })
    const main = await output.emit(nameOf(first.file), first.file)
    const other = rest && (await output.emit(nameOf(rest.file), rest.file))
    if (other) this.rest.add(other.name)
    replaced([source, ...others], [main.name, ...(other ? [other.name] : [])])
    const weights = limitedWeights(font, settings)
    const cut = first.characters.length < font.characters.filter(allowed).length
    // Browsers take the height of a line from the first font whose range has a space, even when the font has
    // none. Most icon fonts have none, and icons would move by a few pixels.
    const withSpace =
      plan.icons && allowed(SPACE) ? [...new Set([SPACE, ...first.characters])] : first.characters
    const own = new Set(first.characters)
    const all = new Set(font.characters)
    // Later rules win, so the ranges of `rest` can include characters of `first`.
    const free = (from: number, to: number): boolean => {
      for (let character = from; character <= to; character++) {
        if (all.has(character) && !own.has(character)) return false
      }
      return true
    }
    const empty = (from: number, to: number): boolean => {
      for (let character = from; character <= to; character++) if (all.has(character)) return false
      return true
    }
    const rangesOf = (characters: number[], mayClose: typeof free): string =>
      formatRanges(
        [...characters, ...looseAccents(characters)].toSorted((a, b) => a - b),
        mayClose,
        // Icon fonts have gaps everywhere, and nobody writes text with them. So short lists are better.
        plan.icons ? 40 : undefined,
      )
    const rule = (url: string, ranges: string | undefined): string =>
      writeFace(face, src, { file: `url(${url}) format("woff2")`, ranges, weights, local: source.local })
    return (
      (rest ? rule(other!.url, rangesOf(rest.characters, free)) : '') +
      rule(main.url, cut ? rangesOf(withSpace, empty) : rangeText)
    )
  }

  /** Finds the file that browsers would load, or says why it has to stay. */
  #sourceOf({ value }: Declaration, output: Output): Source | string {
    const { id } = this.#context
    const local: string[] = []
    for (const { text } of splitItems(value)) {
      if (/^\s*local\(/i.test(text)) local.push(text.trim())
      const [url] = urlsIn(text)
      if (url === undefined) continue
      const clean = withoutMarkers(url)
      // Browsers skip these formats, and only very old ones needed them.
      if (/\.(?:eot|svg)(?:$|[?#])/i.test(clean) || /format\(\s*["']?(?:embedded-opentype|svg)/i.test(text)) {
        continue
      }
      if (/^data:/i.test(clean)) return 'a part of the CSS file'
      if (!isMarkedFor(url, id)) return 'browsers load another file first'
      const found = findOutput(unmark(url, id), output.fileName, output.sourceOf)
      const [, icons] = [...this.#context.icons].find(([one]) => isMarkedFor(url, one)) ?? []
      return found ? { ...found, text: text.trim(), icons, local } : 'file not found'
    }
    return 'file not found'
  }

  /** The same font in other formats. Web views do not load them, but an app would contain them. */
  #othersOf(face: FontFace, { name }: Source, output: Output): FontFile[] {
    return face.declarations
      .filter(({ property }) => property.toLowerCase() === 'src')
      .flatMap(({ value }) => urlsIn(value))
      .filter((url) => !/^data:/i.test(url))
      .flatMap((url) => findOutput(withoutMarkers(url), output.fileName, output.sourceOf) ?? [])
      .filter((found) => found.name !== name)
  }
}

const unmarkAll = (css: string, ids: readonly string[]): string =>
  css.replace(/#sqk-[\da-f_]+/g, (marker) => ids.reduce(unmark, marker))

const nameOf = (file: string): string =>
  file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1)

const distanceTo = ([min, max]: [number, number], weight: number): number =>
  weight < min ? min - weight : weight > max ? weight - max : 0

/** The weights that are left after `axes` made the font smaller. */
function limitedWeights(font: SourceFont, { axes }: Settings): [min: number, max: number] | undefined {
  const [, limit] = limitsFor(font, axes).find(([tag]) => tag === 'wght') ?? []
  if (limit === undefined) return undefined
  return typeof limit === 'number' ? [limit, limit] : [limit[0], limit[1]]
}

interface NewFace {
  /** The `url()` in `src`, with its format. */
  file: string
  ranges: string | undefined
  weights: [min: number, max: number] | undefined
  local: string[]
}

/** Writes a rule again with another file. Descriptors that nothing changes stay as they are. */
function writeFace(face: FontFace, src: Declaration, { file, ranges, weights, local }: NewFace): string {
  const body = replaceDeclarations(face.body, ({ start, property, value }) => {
    switch (property.toLowerCase()) {
      case 'src':
        return start === src.start ? `src:${[...local, file].join(',')}` : ''
      case 'unicode-range':
        return ''
      case 'font-weight': {
        const [min, max] = weightsOf(face)
        if (!weights || min === max || !/\s/.test(value)) return undefined
        const [low, high] = [Math.max(min, weights[0]), Math.min(max, weights[1])]
        if (low > high) return undefined
        return `font-weight:${low === high ? low : `${low} ${high}`}`
      }
      default:
        return undefined
    }
  })
  const text = body.replace(/;(?:\s*;)+/g, ';').replace(/^\s*;|;?\s*$/g, '')
  return `@font-face{${text}${ranges === undefined ? '' : `;unicode-range:${ranges}`}}`
}
