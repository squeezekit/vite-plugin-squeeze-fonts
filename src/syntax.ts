import { declarations, type Declaration } from '@squeezekit/core'

export interface FontFace {
  start: number
  end: number
  /** The text between the braces. */
  body: string
  declarations: Declaration[]
}

/** Comments and strings, which can contain anything. */
export const SKIP: string = String.raw`\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'`

/** Finds the `@font-face` rules of a stylesheet. */
export function fontFaces(css: string): FontFace[] {
  const faces: FontFace[] = []
  const opening = new RegExp(`${SKIP}|@font-face\\s*\\{`, 'gi')
  for (let match = opening.exec(css); match; match = opening.exec(css)) {
    if (!match[0].startsWith('@')) continue
    const from = opening.lastIndex
    const closing = new RegExp(`${SKIP}|url\\(\\s*[^"'\\s)][^)]*\\)|\\}`, 'gi')
    closing.lastIndex = from
    let end = closing.exec(css)
    while (end && end[0] !== '}') end = closing.exec(css)
    if (!end) break
    const body = css.slice(from, end.index)
    faces.push({
      start: match.index,
      end: end.index + 1,
      body,
      declarations: [...declarations(body)],
    })
    opening.lastIndex = end.index + 1
  }
  return faces
}

export interface Item {
  text: string
  /** Where the item starts in the value. */
  start: number
}

/** Splits a value at its commas, but not inside of quotes and parentheses. */
export function splitItems(value: string): Item[] {
  const items: Item[] = []
  let start = 0
  let depth = 0
  for (let i = 0; i <= value.length; i++) {
    const char = value[i]
    if (char === '\\') i++
    else if (char === '"' || char === "'") {
      for (i++; i < value.length && value[i] !== char; i++) if (value[i] === '\\') i++
    } else if (char === '(') depth++
    else if (char === ')') depth--
    else if (char === undefined || (char === ',' && depth === 0)) {
      items.push({ text: value.slice(start, i), start })
      start = i + 1
    }
  }
  return items
}

/** Reads names with a backslash, such as `sm\:text-lg`. */
export const unescapeCss = (name: string): string =>
  name.replace(/\\(?:([\da-f]{1,6})\s?|([\s\S]))/gi, (_, hex?: string, char?: string) =>
    hex ? String.fromCodePoint(Number.parseInt(hex, 16)) : char!,
  )

/** The name in `"Open Sans"` or `Open Sans`. */
export function familyName(text: string): string {
  const trimmed = text.trim()
  const quoted = /^(["'])([\s\S]*)\1$/.exec(trimmed)
  const name = quoted ? quoted[2]! : trimmed.replace(/\s+/g, ' ')
  return unescapeCss(name)
}

/** The last descriptor with a name, which is the one that counts. */
export const descriptor = (
  { declarations: all }: Pick<FontFace, 'declarations'>,
  name: string,
): string | undefined => all.findLast(({ property }) => property.toLowerCase() === name)?.value

/** `400 900` as numbers. Fonts without `font-weight` are normal. */
export function weightsOf(face: Pick<FontFace, 'declarations'>): [min: number, max: number] {
  const [min = 400, max = min] = (descriptor(face, 'font-weight') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => (part === 'bold' ? 700 : part === 'normal' ? 400 : Number(part)))
  return [min || 400, max || 400]
}
