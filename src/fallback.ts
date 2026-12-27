import type { Metrics } from './font.ts'
import type { LocalFont } from './options.ts'
import { familyName, fontFaces, splitItems } from './syntax.ts'
import { declarations, replaceDeclarations } from '@squeezekit/core'

interface Local {
  /** Average width of a letter, measured with `measure()`. */
  regular: number
  bold: number
  /** Names for `local()`. Roboto is as wide as Arial, and Android has no Arial. */
  names: string[]
  boldNames: string[]
}

const LOCAL: Record<LocalFont, Local> = {
  Arial: { regular: 0.4475, bold: 0.483, names: ['Arial', 'Roboto'], boldNames: ['Arial Bold'] },
  'Times New Roman': {
    regular: 0.4068,
    bold: 0.4328,
    names: ['Times New Roman'],
    boldNames: ['Times New Roman Bold'],
  },
  Georgia: { regular: 0.446, bold: 0.5199, names: ['Georgia'], boldNames: ['Georgia Bold'] },
  'Courier New': { regular: 0.6001, bold: 0.6001, names: ['Courier New'], boldNames: ['Courier New Bold'] },
}

/** Which local font comes closest to a font that the author named. */
const CLOSEST: Record<string, LocalFont> = {
  ...Object.fromEntries(
    'arial,helvetica,helvetica neue,sans-serif,ui-sans-serif,ui-rounded,system-ui,-apple-system,blinkmacsystemfont,segoe ui,roboto,verdana,tahoma,trebuchet ms'
      .split(',')
      .map((name) => [name, 'Arial']),
  ),
  ...Object.fromEntries(
    'times new roman,times,serif,ui-serif,cambria,garamond,palatino,baskerville'
      .split(',')
      .map((name) => [name, 'Times New Roman']),
  ),
  georgia: 'Georgia',
  ...Object.fromEntries(
    'courier new,courier,monospace,ui-monospace,menlo,monaco,consolas,sfmono-regular,liberation mono'
      .split(',')
      .map((name) => [name, 'Courier New']),
  ),
}

/** A local font would look very different from what the author wants here. */
const SPECIAL = new Set(['cursive', 'fantasy', 'math', 'emoji', 'fangsong'])

export const fallbackName = (family: string): string => `${family} Fallback`

const quote = (name: string): string => `"${name.replace(/["\\]/g, '\\$&')}"`

const percent = (value: number): string => `${Number((value * 100).toFixed(2))}%`

/** Writes the rule for a local font that takes up as much room as the web font. */
export function fallbackFace(
  family: string,
  local: LocalFont,
  metrics: Metrics,
  bold: boolean,
  range: string,
): string {
  const { regular, bold: boldWidth, names, boldNames } = LOCAL[local]
  const size = metrics.width / (bold ? boldWidth : regular)
  return `@font-face{${[
    `font-family:${quote(fallbackName(family))}`,
    ...(bold ? ['font-weight:700'] : []),
    `src:${(bold ? boldNames : names).map((name) => `local(${quote(name)})`).join(',')}`,
    `size-adjust:${percent(size)}`,
    `ascent-override:${percent(metrics.ascent / size)}`,
    `descent-override:${percent(metrics.descent / size)}`,
    `line-gap-override:${percent(metrics.lineGap / size)}`,
    `unicode-range:${range}`,
  ].join(';')}}`
}

interface Mention {
  /** The family in lower case. */
  family: string
  /** Where its name ends in the value. */
  end: number
}

/** Finds a family in a list of fonts, in `font`, or in a variable such as `--font-sans`. */
function mentions(property: string, value: string, families: ReadonlySet<string>): Mention[] {
  const kind = property.startsWith('--') ? 'variable' : property.toLowerCase()
  if (kind !== 'variable' && kind !== 'font-family' && kind !== 'font') return []
  const items = splitItems(value)
  // A variable with one text could be anything, such as a value for `content`.
  if (kind === 'variable' && items.length < 2 && !/font|family|typeface/i.test(property)) return []
  return items.flatMap(({ text, start }, i) => {
    const plain = text.replace(/\s*!important\s*$/i, '').trimEnd()
    const end = start + plain.length
    // `font: 700 1rem/1.2 "Inter"` has the size in front of the first name.
    const name =
      i === 0 && kind !== 'font-family' ? (/(["'])(?:(?!\1).)*\1$/.exec(plain)?.[0] ?? plain) : plain
    const exact = familyName(name).toLowerCase()
    if (families.has(exact)) return { family: exact, end }
    if (kind !== 'font' || i > 0) return []
    const unquoted = [...families].find((family) => exact.endsWith(` ${family}`))
    return unquoted ? { family: unquoted, end } : []
  })
}

/** What an author wants to see when a font is missing. `false` when no local font fits. */
export type Choice = LocalFont | false

/** Reads from the font lists of a stylesheet which local font fits to a family. */
export function readChoices(css: string, families: ReadonlySet<string>, choices: Map<string, Choice>): void {
  const faces = fontFaces(css)
  for (const { start, property, value } of declarations(css)) {
    if (faces.some((face) => start > face.start && start < face.end)) continue
    for (const { family, end } of mentions(property, value, families)) {
      if (choices.has(family)) continue
      for (const { text } of splitItems(value.slice(end)).slice(1)) {
        const name = familyName(text.replace(/\s*!important\s*$/i, '')).toLowerCase()
        const choice = SPECIAL.has(name) ? false : CLOSEST[name]
        if (choice === undefined) continue
        choices.set(family, choice)
        break
      }
    }
  }
}

/** Adds the local fonts to all lists that name the web fonts. */
export function addToLists(css: string, names: ReadonlyMap<string, string>): string {
  const faces = fontFaces(css)
  const families = new Set(names.keys())
  return replaceDeclarations(css, ({ start, property, value }) => {
    if (faces.some((face) => start > face.start && start < face.end)) return undefined
    // Somebody took care of this list already.
    if (/fallback/i.test(value)) return undefined
    const found = mentions(property, value, families)
    if (found.length === 0) return undefined
    let result = value
    for (const { family, end } of found.toReversed()) {
      result = `${result.slice(0, end)},${quote(fallbackName(names.get(family)!))}${result.slice(end)}`
    }
    return `${property}:${result}`
  })
}
