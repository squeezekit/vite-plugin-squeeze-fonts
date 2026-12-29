import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { inflateSync } from 'node:zlib'
import * as harfbuzz from 'harfbuzzjs'
import { compress, decompress } from 'woff2-encoder'
import { hasColors, hasVariableColors, openColors, type Colors } from './colors.ts'
import { isReadable } from './ligatures.ts'
import type { AxisLimit } from './options.ts'
import { readTables, viewOf, writeTables, type Tables } from './tables.ts'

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
  /** True for emoji and other fonts with colors. */
  colored: boolean
  /** True when the colors change with the axes. Nothing here can write them for other axes. */
  hasVariableColors: boolean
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
  const axes = Object.fromEntries(
    Object.entries(face.getAxisInfos()).map(([tag, info]) => [
      tag,
      { min: info.min, default: info.default, max: info.max },
    ]),
  )
  const tables = readTables(data)
  return {
    data,
    characters,
    axes,
    locked: lockedBy(face),
    colored: hasColors(tables),
    hasVariableColors: hasVariableColors(tables),
  }
}

/** Fonts with colors can have many megabytes, and the encoder needs seconds for each one. */
const LARGE = 500_000

const WORKER = `
const { parentPort, workerData } = require('node:worker_threads')
import(workerData.encoder)
  .then(({ compress }) => compress(workerData.data))
  .then((data) => parentPort.postMessage(data))`

/** Gives the same bytes for the same font. Other encoders do not, and then file names would change. */
export function toWoff2(data: Uint8Array): Promise<Uint8Array> {
  if (data.length < LARGE) return compress(data)
  // The encoder stops everything else while it works, so large fonts have a thread of their own.
  return new Promise((resolve, reject) => {
    const encoder = pathToFileURL(require.resolve('woff2-encoder')).href
    const worker = new Worker(WORKER, { eval: true, workerData: { encoder, data } })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', () => reject(new Error('the encoder stopped')))
  })
}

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
const SAME_NUMBERS = 0x2
const OUTLINE_OF_MISSING = 0x40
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

/** The limits that have an effect on a font. Those of `axes` do not reach colors that change with an axis. */
export function limitsFor(font: Font, limits: Record<string, AxisLimit>): [tag: string, limit: AxisLimit][] {
  if (font.hasVariableColors) return []
  return Object.entries(limits).filter(([tag, limit]) => {
    const axis = font.axes[tag]
    if (!axis) return false
    return typeof limit === 'number' || limit[0] > axis.min || limit[1] < axis.max
  })
}

/** HarfBuzz itself. It leaves out all colors. */
function shrink(
  font: Pick<Font, 'data' | 'axes'>,
  characters: Iterable<number> | undefined,
  limits: [tag: string, limit: AxisLimit][],
  glyphs: Iterable<number> | undefined,
  flags = 0,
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
  hb.hb_subset_input_set_flags(input, (glyphs ? NO_LAYOUT_CLOSURE : 0) | flags)
  if (glyphs) {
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

const amountOf = (tables: Tables): number => viewOf(tables.get('maxp')!).getUint16(4)

/** The colors of a font. Reading them takes a while when they are drawings, and each new file needs them. */
function colorsOf(font: Font): Colors {
  let colors = opened.get(font)
  if (!colors) {
    const tables = readTables(font.data)
    colors = openColors(tables, amountOf(tables))
    opened.set(font, colors)
  }
  return colors
}

const opened = new WeakMap<Font, Colors>()

/**
 * The glyphs that HarfBuzz would keep. It has no function for that, so this gives it a font in which every glyph
 * is one unit wide. All that are still wide in the result are kept.
 */
function reachable(
  tables: Tables,
  font: Font,
  characters: Iterable<number> | undefined,
  glyphs: Iterable<number> | undefined,
): Set<number> {
  const amount = amountOf(tables)
  const probe: Tables = new Map()
  for (const name of ['cmap', 'fvar', 'GDEF', 'GSUB', 'head', 'hhea', 'maxp']) {
    const table = tables.get(name)
    if (table) probe.set(name, table.slice())
  }
  viewOf(probe.get('hhea')!).setUint16(34, amount)
  const widths = new Uint8Array(amount * 4)
  for (let glyph = 0; glyph < amount; glyph++) widths[glyph * 4 + 1] = 1
  probe.set('hmtx', widths)
  const data = writeTables(probe, font.data)
  const result = readTables(shrink({ data, axes: font.axes }, characters, [], glyphs, SAME_NUMBERS))
  const view = viewOf(result.get('hmtx')!)
  const wide = viewOf(result.get('hhea')!).getUint16(34)
  const found = new Set<number>()
  for (let glyph = 0; glyph < amountOf(result); glyph++) {
    if (view.getUint16(Math.min(glyph, wide - 1) * 4) > 0) found.add(glyph)
  }
  return found
}

const COMPOSITE = { words: 0x1, scale: 0x8, more: 0x20, twoScales: 0x40, matrix: 0x80 }

/** Adds the glyphs that TrueType outlines are made of, such as the accent of `é`. */
function addComponents(tables: Tables, glyphs: Set<number>): void {
  const [glyf, loca, head] = ['glyf', 'loca', 'head'].map((name) => tables.get(name))
  if (!glyf || !loca || !head) return
  const isLong = viewOf(head).getUint16(50) === 1
  const places = viewOf(loca)
  const placeOf = (glyph: number): number =>
    isLong ? places.getUint32(glyph * 4) : places.getUint16(glyph * 2) * 2
  const view = viewOf(glyf)
  for (const glyph of glyphs) {
    const start = placeOf(glyph)
    if (placeOf(glyph + 1) <= start || view.getInt16(start) >= 0) continue
    for (let at = start + 10, flags = COMPOSITE.more; flags & COMPOSITE.more;) {
      flags = view.getUint16(at)
      glyphs.add(view.getUint16(at + 2))
      at += flags & COMPOSITE.words ? 8 : 6
      if (flags & COMPOSITE.scale) at += 2
      else if (flags & COMPOSITE.twoScales) at += 4
      else if (flags & COMPOSITE.matrix) at += 8
    }
  }
}

export interface Subset {
  data: Uint8Array
  /** The new numbers of the glyphs. HarfBuzz does not tell them, so only fonts with colors have them. */
  numbers?: ReadonlyMap<number, number>
}

function subsetColors(
  font: Font,
  characters: Iterable<number> | undefined,
  limits: [tag: string, limit: AxisLimit][],
  glyphs: Iterable<number> | undefined,
): Subset {
  const tables = readTables(font.data)
  const colors = colorsOf(font)
  const all = reachable(tables, font, characters, glyphs).add(0)
  for (let before = 0; before < all.size;) {
    before = all.size
    colors.complete(all)
    addComponents(tables, all)
  }
  const kept = new Set([...all].toSorted((a, b) => a - b))
  const numbers = new Map([...kept].map((glyph, i) => [glyph, i]))
  // Fonts with pictures often have a single outline, the one for missing characters. Chrome, Edge and Firefox
  // refuse a font without any.
  const data = shrink(font, characters, limits, kept, OUTLINE_OF_MISSING)
  const result = readTables(data)
  // HarfBuzz keeps all glyphs that it is asked for, in the same order. So equal amounts mean equal glyphs.
  if (amountOf(result) !== kept.size) throw new Error('its colors use glyphs in an unknown way')
  if ((result.get('glyf')?.length ?? 2) < 2) throw new Error('browsers would not accept the new file')
  for (const [name, table] of colors.only({ glyphs: kept, numberOf: (glyph) => numbers.get(glyph)! })) {
    result.set(name, table)
  }
  return { data: writeTables(result, data), numbers }
}

type Request = [
  font: Font,
  characters: Iterable<number> | undefined,
  limits?: [tag: string, limit: AxisLimit][],
  glyphs?: Iterable<number>,
]

/**
 * Makes a font with fewer characters or smaller axes. `characters` can be left out to keep all of them.
 * With `glyphs`, only these stay besides the characters, and not every glyph that features can show.
 */
export const subset = (...request: Request): Uint8Array => subsetWithNumbers(...request).data

export const subsetWithNumbers = (...[font, characters, limits = [], glyphs]: Request): Subset =>
  font.colored
    ? subsetColors(font, characters, limits, glyphs)
    : { data: shrink(font, characters, limits, glyphs) }

/** Characters that have a drawing for a style, such as `❤` with `U+FE0F`, although the style has no glyph. */
export function charactersWithStyle(font: Font, styles: readonly number[]): number[] {
  const view = new harfbuzz.Font(faceOf(font.data))
  return font.characters.filter((character) =>
    styles.some((style) => view.variationGlyph(character, style) !== undefined),
  )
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
