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
const LIGATURE = 4
const EXTENSION = 7

interface Lookups {
  /** The glyphs of a ligature, and the one that takes their place. */
  ligatures: { parts: number[]; glyph: number }[]
  variants: Map<number, number[]>
}

/**
 * Reads the rules of a font that replace glyphs. Returns nothing when it has other rules than those for names.
 * Throws when an address in the table is wrong.
 */
function readLookups(table: Uint8Array): Lookups | undefined {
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

  const found: Lookups = { ligatures: [], variants: new Map() }
  const readSubtable = (type: number, offset: number): boolean => {
    if (type === EXTENSION) return readSubtable(u16(offset + 2), offset + view.getUint32(offset + 4))
    if (type !== SINGLE && type !== LIGATURE) return false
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
  return {
    names,
    glyphs,
    withVariants(from) {
      const all = new Set(from)
      // The set grows while the loop runs, so this also finds variants of variants.
      for (const glyph of all) for (const other of lookups?.variants.get(glyph) ?? []) all.add(other)
      return all
    },
  }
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
