import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { inflateSync } from 'node:zlib'
import * as harfbuzz from 'harfbuzzjs'
import { compress, decompress } from 'woff2-encoder'
import { isReadable } from './ligatures.ts'
import type { AxisLimit } from './options.ts'

const require = createRequire(import.meta.url)

/** Changes when the same settings can give another file. */
export const TOOLS: string = ['harfbuzzjs', 'woff2-encoder']
  .map((name) => {
    // harfbuzzjs does not export its package.json, so read the one next to its files.
    const entry = require.resolve(name)
    const folder = entry.slice(0, entry.lastIndexOf(name) + name.length)
    return `${name}@${(JSON.parse(readFileSync(`${folder}/package.json`, 'utf8')) as { version: string }).version}`
  })
  .join()

/** A font as TrueType or OpenType data, and what the plugin has to know about it. */
export interface Font {
  data: Uint8Array
  /** Sorted code points. */
  characters: number[]
  axes: Record<string, { min: number; default: number; max: number }>
  /** Why the font must stay as it is. */
  locked: string | undefined
  /** True for emoji and other fonts with colors. Their glyphs depend on each other. */
  colored: boolean
}

/** WOFF is TrueType with tables that are compressed one by one. */
function fromWoff(input: Buffer): Uint8Array {
  const amount = input.readUInt16BE(12)
  const tables = Array.from({ length: amount }, (_, i) => {
    const entry = 44 + i * 20
    const offset = input.readUInt32BE(entry + 4)
    const packed = input.subarray(offset, offset + input.readUInt32BE(entry + 8))
    const length = input.readUInt32BE(entry + 12)
    const data = packed.length < length ? inflateSync(packed) : packed
    return { tag: input.subarray(entry, entry + 4), checksum: input.subarray(entry + 16, entry + 20), data }
  })
  const power = 2 ** Math.floor(Math.log2(amount))
  const header = Buffer.alloc(12 + amount * 16)
  input.copy(header, 0, 4, 8)
  header.writeUInt16BE(amount, 4)
  header.writeUInt16BE(power * 16, 6)
  header.writeUInt16BE(Math.log2(power), 8)
  header.writeUInt16BE((amount - power) * 16, 10)
  let offset = header.length
  const parts: Uint8Array[] = [header]
  for (const [i, { tag, checksum, data }] of tables.entries()) {
    const entry = 12 + i * 16
    tag.copy(header, entry)
    checksum.copy(header, entry + 4)
    header.writeUInt32BE(offset, entry + 8)
    header.writeUInt32BE(data.length, entry + 12)
    const padding = Buffer.alloc((4 - (data.length % 4)) % 4)
    parts.push(data, padding)
    offset += data.length + padding.length
  }
  return Buffer.concat(parts)
}

async function toSfnt(input: Buffer): Promise<Uint8Array> {
  switch (input.toString('latin1', 0, 4)) {
    case 'wOF2':
      return decompress(input)
    case 'wOFF':
      return fromWoff(input)
    case '\0\u0001\0\0':
    case 'OTTO':
    case 'true':
      return input
    default:
      throw new Error('it is not a WOFF2, WOFF, TrueType or OpenType file')
  }
}

/** Reads `fsType`, where a font says what its license allows. */
function lockedBy(face: harfbuzz.Face): string | undefined {
  const table = face.referenceTable('OS/2')
  if (!table || table.length < 10) return undefined
  const flags = (table[8]! << 8) | table[9]!
  if (flags & 0x0100) return 'the font does not allow subsetting'
  // Older fonts can set several levels, and then the least strict one counts.
  if ((flags & 0x000e) === 0x0002) return 'the font does not allow embedding'
  return undefined
}

const faceOf = (data: Uint8Array): harfbuzz.Face => new harfbuzz.Face(new harfbuzz.Blob(data))

export async function openFont(input: Buffer): Promise<Font> {
  const data = await toSfnt(input)
  const face = faceOf(data)
  const characters = Array.from(face.collectUnicodes()).toSorted((a, b) => a - b)
  if (characters.length === 0) throw new Error('it has no characters')
  const colored = ['COLR', 'CBDT', 'sbix', 'SVG '].some(
    (table) => (face.referenceTable(table)?.length ?? 0) > 0,
  )
  const axes = Object.fromEntries(
    Object.entries(face.getAxisInfos()).map(([tag, info]) => [
      tag,
      { min: info.min, default: info.default, max: info.max },
    ]),
  )
  return { data, characters, axes, locked: lockedBy(face), colored }
}

/** Gives the same bytes for the same font. Other encoders do not, and then file names would change. */
export const toWoff2 = (data: Uint8Array): Promise<Uint8Array> => compress(data)

interface SubsetExports {
  memory: WebAssembly.Memory
  _initialize(): void
  malloc(size: number): number
  hb_blob_create(data: number, length: number, mode: number, userData: number, destroy: number): number
  hb_blob_get_data(blob: number, length: number): number
  hb_blob_get_length(blob: number): number
  hb_face_create(blob: number, index: number): number
  hb_face_reference_blob(face: number): number
  hb_set_add(set: number, value: number): void
  hb_set_clear(set: number): void
  hb_set_invert(set: number): void
  hb_subset_input_create_or_fail(): number
  hb_subset_input_unicode_set(input: number): number
  hb_subset_input_glyph_set(input: number): number
  hb_subset_input_set_flags(input: number, flags: number): void
  hb_subset_input_set(input: number, kind: number): number
  hb_subset_input_pin_axis_location(input: number, face: number, tag: number, value: number): number
  hb_subset_input_set_axis_range(
    input: number,
    face: number,
    tag: number,
    min: number,
    max: number,
    middle: number,
  ): number
  hb_subset_or_fail(face: number, input: number): number
}

const SET = { droppedTable: 3, nameId: 4, layoutFeature: 6 }
const NO_LAYOUT_CLOSURE = 0x200
const WRITABLE = 2
/** Copyright, license and the address of the license. The Open Font License wants them to stay. */
const LICENSE_NAMES = [0, 13, 14]

let subsetter: WebAssembly.Module | undefined

/** Tables with features that HarfBuzz cannot read. */
function brokenTables(data: Uint8Array): string[] {
  const face = faceOf(data)
  return (['GSUB', 'GPOS'] as const).filter(
    (table) => (face.referenceTable(table)?.length ?? 0) > 0 && !isReadable(face, table),
  )
}

const tagOf = (name: string): number => Buffer.from(name.padEnd(4)).readUInt32BE(0) | 0

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

/** The limits that have an effect on a font. */
export function limitsFor(font: Font, limits: Record<string, AxisLimit>): [tag: string, limit: AxisLimit][] {
  return Object.entries(limits).filter(([tag, limit]) => {
    const axis = font.axes[tag]
    if (!axis) return false
    return typeof limit === 'number' || limit[0] > axis.min || limit[1] < axis.max
  })
}

/**
 * Makes a font with fewer characters or smaller axes. `characters` can be left out to keep all of them.
 * With `glyphs`, only these stay besides the characters, and not every glyph that features can show.
 */
export function subset(
  font: Font,
  characters: Iterable<number> | undefined,
  limits: [tag: string, limit: AxisLimit][] = [],
  glyphs?: Iterable<number>,
): Uint8Array {
  subsetter ??= new WebAssembly.Module(readFileSync(require.resolve('harfbuzzjs/dist/harfbuzz-subset.wasm')))
  // A new instance costs a millisecond. In exchange, nothing has to be freed, and no call can harm another.
  const hb = new WebAssembly.Instance(subsetter).exports as unknown as SubsetExports
  hb._initialize()
  const pointer = hb.malloc(font.data.length)
  if (!pointer) throw new Error('there is not enough memory')
  new Uint8Array(hb.memory.buffer).set(font.data, pointer)
  const face = hb.hb_face_create(hb.hb_blob_create(pointer, font.data.length, WRITABLE, 0, 0), 0)
  const input = hb.hb_subset_input_create_or_fail()

  const unicodes = hb.hb_subset_input_unicode_set(input)
  if (characters) for (const character of characters) hb.hb_set_add(unicodes, character)
  else {
    hb.hb_set_clear(unicodes)
    hb.hb_set_invert(unicodes)
  }
  if (glyphs) {
    hb.hb_subset_input_set_flags(input, NO_LAYOUT_CLOSURE)
    const wanted = hb.hb_subset_input_glyph_set(input)
    for (const glyph of glyphs) hb.hb_set_add(wanted, glyph)
  }
  // By default, features such as `ss01` get lost.
  const features = hb.hb_subset_input_set(input, SET.layoutFeature)
  hb.hb_set_clear(features)
  hb.hb_set_invert(features)
  const names = hb.hb_subset_input_set(input, SET.nameId)
  for (const id of LICENSE_NAMES) hb.hb_set_add(names, id)

  for (const [tag, limit] of limits) {
    const axis = font.axes[tag]!
    if (typeof limit === 'number') {
      hb.hb_subset_input_pin_axis_location(input, face, tagOf(tag), clamp(limit, axis.min, axis.max))
    } else {
      const min = clamp(limit[0], axis.min, axis.max)
      const max = clamp(limit[1], axis.min, axis.max)
      hb.hb_subset_input_set_axis_range(input, face, tagOf(tag), min, max, clamp(axis.default, min, max))
    }
  }

  let result = hb.hb_subset_or_fail(face, input)
  if (!result) {
    // Some tools write tables with too many ligatures. Browsers show the font without them.
    const broken = brokenTables(font.data)
    const dropped = hb.hb_subset_input_set(input, SET.droppedTable)
    for (const table of broken) hb.hb_set_add(dropped, tagOf(table))
    if (broken.length > 0) result = hb.hb_subset_or_fail(face, input)
  }
  if (!result) throw new Error('HarfBuzz could not make it smaller')
  const blob = hb.hb_face_reference_blob(result)
  const start = hb.hb_blob_get_data(blob, 0)
  return new Uint8Array(hb.memory.buffer).slice(start, start + hb.hb_blob_get_length(blob))
}

/** Makes sure that a new font has the characters that `unicode-range` promises. */
export function missingIn(data: Uint8Array, characters: Iterable<number>): number[] {
  const present = new Set(faceOf(data).collectUnicodes())
  return [...characters].filter((character) => !present.has(character))
}

/** Letter frequencies of English text. They only have to be the same for the two fonts that are compared. */
const FREQUENCY =
  'e12.7t9.1a8.2o7.5i7n6.7s6.3h6.1r6d4.3l4c2.8u2.8m2.4w2.4f2.2g2y2p1.9b1.5v1k.8 19T.5A.4I.4S.4M.3C.3W.3B.2,1.2.1'
const LETTERS = Array.from(FREQUENCY.matchAll(/(\D)((?:\d*\.)?\d+)/g), ([, char, share]) => ({
  code: char!.codePointAt(0)!,
  share: Number(share),
}))

export interface Metrics {
  /** All values are parts of the font size. */
  width: number
  ascent: number
  descent: number
  lineGap: number
}

/** Measures how much room text needs. Returns nothing for a font without Latin letters. */
export function measure(data: Uint8Array, weight?: number): Metrics | undefined {
  const face = faceOf(data)
  const font = new harfbuzz.Font(face)
  if (weight !== undefined && face.getAxisInfos().wght) {
    font.setVariations([new harfbuzz.Variation('wght', weight)])
  }
  let width = 0
  let total = 0
  for (const { code, share } of LETTERS) {
    const glyph = font.nominalGlyph(code)
    if (!glyph) return undefined
    width += font.glyphHAdvance(glyph) * share
    total += share
  }
  const { ascender, descender, lineGap } = font.hExtents()
  const size = face.upem
  return {
    width: width / total / size,
    ascent: ascender / size,
    descent: -descender / size,
    lineGap: lineGap / size,
  }
}
