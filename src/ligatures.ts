import * as harfbuzz from 'harfbuzzjs'
import type { Font } from './font.ts'

/** Icons that a font shows for a word, such as `home`. */
export interface Ligatures {
  /** The glyph of each name. */
  names: ReadonlyMap<string, number>
  /** The glyph of each character. */
  glyphs: ReadonlyMap<number, number>
  /** Also adds the other drawings of these glyphs, such as the filled ones of a variable font. */
  withVariants(glyphs: Iterable<number>): Set<number>
}

const SINGLE = 1
const SEVERAL = 2
const LIGATURE = 4
const CONTEXT = 5
const CHAIN = 6
const EXTENSION = 7

interface Lookups {
  /** The glyphs of a ligature, and the one that takes their place. */
  ligatures: { parts: number[]; glyph: number }[]
  variants: Map<number, number[]>
  /** Glyphs that rules look for next to each other, with one list for each rule. */
  neighbors: number[][]
}

/**
 * Reads the rules of a font that replace glyphs. Without `withNeighbors`, it returns nothing when the font has
 * other rules than those for names. Throws when an address in the table is wrong, or for an unknown rule.
 */
function readLookups(table: Uint8Array, withNeighbors = false): Lookups | undefined {
  const view = new DataView(table.buffer, table.byteOffset, table.byteLength)
  const u16 = (offset: number): number => view.getUint16(offset)
  const list = (offset: number): number[] =>
    Array.from({ length: u16(offset) }, (_, i) => u16(offset + 2 + i * 2))

  const coverage = (offset: number): number[] => {
    if (u16(offset) === 1) return list(offset + 2)
    return Array.from({ length: u16(offset + 2) }, (_, i) => offset + 4 + i * 6).flatMap((range) => {
      const first = u16(range)
      return Array.from({ length: u16(range + 2) - first + 1 }, (_, i) => first + i)
    })
  }

  /** Tools write the rules of emoji fonts as lists of glyphs. The other two forms are not read. */
  const neighborsIn = (type: number, offset: number): number[] => {
    if ((type !== CONTEXT && type !== CHAIN) || u16(offset) !== 3) throw new Error('an unknown rule')
    const places: number[] = []
    if (type === CONTEXT) {
      for (let i = 0; i < u16(offset + 2); i++) places.push(u16(offset + 6 + i * 2))
    } else {
      // What is in front of the glyphs, the glyphs, and what is behind them.
      for (let i = 0, position = offset + 2; i < 3; i++) {
        const some = list(position)
        places.push(...some)
        position += 2 + some.length * 2
      }
    }
    return places.flatMap((place) => coverage(offset + place))
  }

  const found: Lookups = { ligatures: [], variants: new Map(), neighbors: [] }
  const readSubtable = (type: number, offset: number): boolean => {
    if (type === EXTENSION) return readSubtable(u16(offset + 2), offset + view.getUint32(offset + 4))
    if (type !== SINGLE && type !== LIGATURE) {
      // One glyph becomes several others, or none. Its neighbors do not matter.
      if (withNeighbors && type !== SEVERAL) found.neighbors.push(neighborsIn(type, offset))
      return withNeighbors
    }
    // The first form of a single replacement adds the same number to all glyphs, so it has no list.
    const amount = type === SINGLE && u16(offset) === 1 ? undefined : u16(offset + 4)
    for (const [i, glyph] of coverage(offset + u16(offset + 2))
      .slice(0, amount)
      .entries()) {
      if (type === SINGLE) {
        const other = u16(offset) === 1 ? (glyph + u16(offset + 4)) & 0xffff : u16(offset + 6 + i * 2)
        found.variants.set(glyph, [...(found.variants.get(glyph) ?? []), other])
        continue
      }
      const set = offset + u16(offset + 6 + i * 2)
      for (const ligature of list(set)) {
        const start = set + ligature
        const others = Array.from({ length: u16(start + 2) - 1 }, (_, part) => u16(start + 4 + part * 2))
        found.ligatures.push({ parts: [glyph, ...others], glyph: u16(start) })
      }
    }
    return true
  }

  const lookups = u16(8)
  for (const start of list(lookups)) {
    const lookup = lookups + start
    for (const offset of list(lookup + 4)) {
      if (!readSubtable(u16(lookup), lookup + offset)) return undefined
    }
  }
  return found
}

/** HarfBuzz finds no features in a broken table. Chrome, Edge and Firefox use HarfBuzz, and ignore the table too. */
export const isReadable = (face: harfbuzz.Face, table: 'GSUB' | 'GPOS'): boolean =>
  face.getTableFeatureTags(table).length > 0

/** What several fonts can write. Returns nothing when this is not known for one of them. */
export function joinSequences(fonts: readonly (Sequences | undefined)[]): Sequences | undefined {
  const known = fonts.filter((one) => one !== undefined)
  const [first, ...others] = known
  if (!first || known.length < fonts.length) return undefined
  if (others.length === 0) return first
  const all = new Map(known.flatMap(({ all }) => all.map((one) => [one.characters.join(), one])))
  return { ...first, all: [...all.values()], neighbors: known.flatMap(({ neighbors }) => neighbors) }
}

const withVariants =
  (variants: ReadonlyMap<number, readonly number[]>) =>
  (glyphs: Iterable<number>): Set<number> => {
    const all = new Set(glyphs)
    // The set grows while the loop runs, so this also finds variants of variants.
    for (const glyph of all) for (const other of variants.get(glyph) ?? []) all.add(other)
    return all
  }

const known = new WeakMap<Uint8Array, Ligatures | undefined>()

/** Words of letters and digits. Ligatures such as `ffi` are words too, but no font has mostly those. */
const NAME = /^[a-z\d][\w -]*$/i

function read({ data, characters }: Font): Ligatures {
  const face = new harfbuzz.Face(new harfbuzz.Blob(data))
  const font = new harfbuzz.Font(face)
  const glyphs = new Map<number, number>()
  const letters = new Map<number, string>()
  for (const character of characters) {
    const glyph = font.nominalGlyph(character)
    if (!glyph) continue
    glyphs.set(character, glyph)
    if (character < 0x7f) letters.set(glyph, String.fromCodePoint(character))
  }
  const names = new Map<string, number>()
  const table = letters.size > 0 && isReadable(face, 'GSUB') ? face.referenceTable('GSUB') : undefined
  let lookups: Lookups | undefined
  try {
    lookups = table && readLookups(table)
  } catch {
    // HarfBuzz does not check everything. Without names, the font is divided like one for text.
  }
  for (const { parts, glyph } of lookups?.ligatures ?? []) {
    const name = parts.map((part) => letters.get(part) ?? '\0').join('')
    if (name.length > 1 && NAME.test(name) && !names.has(name)) names.set(name, glyph)
  }
  return { names, glyphs, withVariants: withVariants(lookups?.variants ?? new Map()) }
}

/** Finds the icons of a font that have a name. Fonts for text have a few such ligatures as well. */
export function ligaturesOf(font: Font): Ligatures {
  let ligatures = known.get(font.data)
  if (!ligatures) {
    ligatures = read(font)
    known.set(font.data, ligatures)
  }
  return ligatures
}

/** Characters that a font shows as one glyph. */
export interface Sequence {
  characters: number[]
  /** The glyphs of the characters, and the one that takes their place. */
  glyphs: number[]
}

/** Characters that belong together, such as those of a flag. */
export interface Sequences {
  all: Sequence[]
  /** Characters that rules look for next to each other, without one glyph for all of them. */
  neighbors: number[][]
  /** Also adds the glyphs that can take the place of these ones. */
  withVariants(glyphs: Iterable<number>): Set<number>
}

/** Finds the emoji that several characters make. Returns nothing when the font has rules that are not known. */
export function sequencesOf({ data, characters }: Font): Sequences | undefined {
  const face = new harfbuzz.Face(new harfbuzz.Blob(data))
  const table = face.referenceTable('GSUB')
  // Only programs of Apple know this one, and HarfBuzz leaves it out.
  if ((face.referenceTable('morx')?.length ?? 0) > 0) return undefined
  if (!table || table.length === 0) return { all: [], neighbors: [], withVariants: withVariants(new Map()) }
  if (!isReadable(face, 'GSUB')) return undefined
  const font = new harfbuzz.Font(face)
  /** Several characters can have the same glyph. */
  const byGlyph = new Map<number, number[]>()
  for (const character of characters) {
    const glyph = font.nominalGlyph(character)
    if (glyph) byGlyph.set(glyph, [...(byGlyph.get(glyph) ?? []), character])
  }
  let lookups: Lookups | undefined
  try {
    lookups = readLookups(table, true)
  } catch {
    return undefined
  }
  const all: Sequence[] = []
  for (const { parts, glyph } of lookups?.ligatures ?? []) {
    const choices = parts.map((part) => byGlyph.get(part) ?? [])
    // A part that another rule has created. Nobody can say which characters it stands for.
    if (choices.some((choice) => choice.length === 0)) return undefined
    for (const [i, choice] of choices.entries()) {
      // With two characters for one glyph, each of them counts once.
      for (const character of i === 0 ? choice : choice.slice(1)) {
        const written = choices.map(([first]) => first!)
        written[i] = character
        all.push({ characters: written, glyphs: [...parts, glyph] })
      }
    }
  }
  const neighbors = (lookups?.neighbors ?? []).map((glyphs) =>
    glyphs.flatMap((glyph) => byGlyph.get(glyph) ?? []),
  )
  return { all, neighbors, withVariants: withVariants(lookups?.variants ?? new Map()) }
}

/** Which part of the glyphs that a font shows are icons with a name. */
export function namedShare({ names, glyphs }: Ligatures): number {
  const named = new Set(names.values())
  const all = new Set([...glyphs.values(), ...named])
  return all.size === 0 ? 0 : named.size / all.size
}

/** Names that do not become exactly one glyph any more, or one without a drawing. */
export function lostNames(before: Font, data: Uint8Array, names: Iterable<string>): string[] {
  const draw = (from: Uint8Array): ((name: string) => string) => {
    const font = new harfbuzz.Font(new harfbuzz.Face(new harfbuzz.Blob(from)))
    return (name) => {
      const buffer = new harfbuzz.Buffer()
      buffer.addText(name)
      buffer.guessSegmentProperties()
      harfbuzz.shape(font, buffer)
      const [first, ...others] = buffer.getGlyphInfos()
      return first?.codepoint && others.length === 0 ? font.glyphToPath(first.codepoint) : ''
    }
  }
  const [old, now] = [draw(before.data), draw(data)]
  return [...names].filter((name) => !now(name) && old(name))
}

/**
 * Characters and emoji that a new font does not draw like the old one, or not as a single glyph any more.
 * `numbers` are the new numbers of the glyphs, if somebody knows them.
 */
export function changedIn(
  before: Font,
  data: Uint8Array,
  texts: Iterable<readonly number[]>,
  numbers: ReadonlyMap<number, number> | undefined,
): number[][] {
  const shape = (from: Uint8Array): ((characters: readonly number[]) => number[]) => {
    const font = new harfbuzz.Font(new harfbuzz.Face(new harfbuzz.Blob(from)))
    return (characters) => {
      const buffer = new harfbuzz.Buffer()
      buffer.addText(String.fromCodePoint(...characters))
      buffer.guessSegmentProperties()
      harfbuzz.shape(font, buffer)
      return buffer.getGlyphInfos().map(({ codepoint }) => codepoint)
    }
  }
  const [old, now] = [shape(before.data), shape(data)]
  return [...texts]
    .filter((characters) => {
      const [glyphs, others] = [now(characters), old(characters)]
      return numbers
        ? glyphs.join() !== others.map((glyph) => numbers.get(glyph)).join()
        : glyphs.length !== others.length || glyphs.includes(0)
    })
    .map((characters) => [...characters])
}
