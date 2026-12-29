import { deflateSync } from 'node:zlib'
import * as harfbuzz from 'harfbuzzjs'
import { readTables, writeTables } from '../src/tables.ts'
import { codes, glyphsOf, testFont, textOf, u16, u32, type TestFont } from './helpers.ts'

export const KINDS = ['COLR 0', 'COLR 1', 'CBDT', 'sbix', 'SVG'] as const
export type Kind = (typeof KINDS)[number]

export interface ColorFont extends TestFont {
  kind: Kind
  /** A character without a color, whose drawing is a layer of all others. */
  shared?: string
  /** Characters that show the picture of another one. Only sbix has this. */
  copies?: Record<string, string>
  /** How CBLC lists its pictures. */
  list?: 1 | 2 | 3 | 4 | 5
  /** All drawings in one SVG file, and what it contains besides them. */
  sheet?: (drawings: readonly string[]) => string
  /** Changes the name of the drawings in SVG files. */
  rename?: (svg: string) => string
}

const f2dot14 = (value: number): number => Math.round(value * 16384)
const u24 = (value: number): Buffer => u32(value).subarray(1)
const u8 = (...values: number[]): Buffer => Buffer.from(values)

/** Puts tables behind a list of their addresses. `size` is the length of one address. */
function listed(head: Buffer, tables: Buffer[], numbers?: readonly number[]): Buffer {
  let offset = head.length + tables.length * (numbers ? 6 : 4)
  const entries = tables.map((table, i) => {
    offset += table.length
    return Buffer.concat([numbers ? u16(numbers[i]!) : Buffer.alloc(0), u32(offset - table.length)])
  })
  return Buffer.concat([head, ...entries, ...tables])
}

const COLORS = 40
const palette = (): Buffer =>
  Buffer.concat([
    u16(0, COLORS, 1, COLORS),
    u32(14),
    u16(0),
    ...Array.from({ length: COLORS }, (_, i) => u8(i * 6, 255 - i * 5, i * 3, 255)),
  ])

/** The numbers of the glyphs with a color, and the one of the shared layer. */
interface Glyphs {
  colored: number[]
  shared: number
  glyphOf(char: string): number
}

const flatColors = ({ colored, shared }: Glyphs): Buffer => {
  const records = colored.map((glyph, i) => u16(glyph, i * 2, 2))
  const layers = colored.flatMap((glyph) => [u16(glyph, glyph % COLORS), u16(shared, 0xffff)])
  return Buffer.concat([
    u16(0, records.length),
    u32(14, 14 + records.length * 6),
    u16(layers.length),
    ...records,
    ...layers,
  ])
}

/** Every kind of paint that has no variation, by its number. */
const paint = {
  layers: (amount: number, first: number) => Buffer.concat([u8(1, amount), u32(first)]),
  solid: (color: number) => Buffer.concat([u8(2), u16(color, f2dot14(0.5))]),
  linear: (line: Buffer) => Buffer.concat([u8(4), u24(16), u16(0, 0, 100, 100, 50, 0), line]),
  radial: (line: Buffer) => Buffer.concat([u8(6), u24(16), u16(0, 0, 10, 100, 100, 90), line]),
  sweep: (line: Buffer) => Buffer.concat([u8(8), u24(12), u16(50, 50, 0, f2dot14(0.5)), line]),
  glyph: (glyph: number, inner: Buffer) => Buffer.concat([u8(10), u24(6), u16(glyph), inner]),
  other: (glyph: number) => Buffer.concat([u8(11), u16(glyph)]),
  transform: (inner: Buffer) =>
    Buffer.concat([
      u8(12),
      u24(7),
      u24(7 + inner.length),
      inner,
      u32(0x10000, 0, 0x4000, 0x8000, 0, 0x30000),
    ]),
  move: (inner: Buffer) => Buffer.concat([u8(14), u24(8), u16(20, 30), inner]),
  scale: (inner: Buffer) => Buffer.concat([u8(16), u24(8), u16(f2dot14(0.5), f2dot14(0.75)), inner]),
  rotate: (inner: Buffer) => Buffer.concat([u8(24), u24(6), u16(f2dot14(0.25)), inner]),
  skew: (inner: Buffer) => Buffer.concat([u8(28), u24(8), u16(f2dot14(0.1), 0), inner]),
  /** Draws the first one on the second one. */
  composite: (above: Buffer, below: Buffer) =>
    Buffer.concat([u8(32), u24(8), u8(3), u24(8 + above.length), above, below]),
}
const gradient = (...colors: number[]): Buffer =>
  Buffer.concat([
    u8(0),
    u16(colors.length),
    ...colors.map((color, i) => u16(f2dot14(i / (colors.length - 1)), color, f2dot14(1))),
  ])

/** The paint of the first glyphs are of all kinds, and the others are layers. */
function paintedColors({ colored, shared }: Glyphs): Buffer {
  const color = (glyph: number, more = 0): number => (glyph + more) % COLORS
  const layers: Buffer[] = []
  const paints = colored.map((glyph, i) => {
    const line = gradient(color(glyph), color(glyph, 7), color(glyph, 11))
    const fills = [paint.solid(color(glyph)), paint.linear(line), paint.radial(line), paint.sweep(line)]
    const own = paint.glyph(glyph, fills[i % 4]!)
    const ground = paint.glyph(shared, paint.solid(color(glyph, 3)))
    switch (i % 8) {
      case 0:
        return paint.transform(own)
      case 1:
        return paint.composite(paint.move(own), paint.scale(ground))
      case 2:
        return paint.rotate(paint.skew(own))
      case 3:
        return i > 3 ? paint.composite(paint.other(colored[i - 1]!), ground) : own
      default:
        // Every glyph has a layer that nothing else uses, so that the numbers of layers have gaps.
        layers.push(own, paint.glyph(shared, paint.solid(color(glyph, 5))))
        return paint.layers(2, layers.length - 2)
    }
  })
  const glyphList = listed(u32(paints.length), paints, colored)
  const layerList = listed(u32(layers.length), layers)
  const boxes = colored.map((_, i) => Buffer.concat([u8(1), u16(-i, 0, 480 + i, 700)]))
  let offset = 5 + boxes.length * 7
  const clips = Buffer.concat([
    u8(1),
    u32(boxes.length),
    ...colored.map((glyph, i) => {
      offset += boxes[i]!.length
      return Buffer.concat([u16(glyph, glyph), u24(offset - boxes[i]!.length)])
    }),
    ...boxes,
  ])
  return Buffer.concat([
    u16(1, 0),
    u32(0, 0),
    u16(0),
    u32(34, 34 + glyphList.length, 34 + glyphList.length + layerList.length, 0, 0),
    glyphList,
    layerList,
    clips,
  ])
}

function png(glyph: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer =>
    // Nothing here looks at the checksum.
    Buffer.concat([u32(data.length), Buffer.from(type), data, u32(0)])
  const row = u8(0, ...Array.from({ length: 8 * 4 }, (_, i) => (glyph * 31 + i * 7) & 0xff))
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk('IHDR', Buffer.concat([u32(8, 8), u8(8, 6, 0, 0, 0)])),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: 8 }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function applePictures({ colored, glyphOf }: Glyphs, amount: number, copies: Record<string, string>): Buffer {
  const references = new Map(Object.entries(copies).map(([to, from]) => [glyphOf(to), glyphOf(from)]))
  const pictures = Array.from({ length: amount }, (_, glyph) => {
    const from = references.get(glyph)
    if (from !== undefined) return Buffer.concat([u16(0, 0), Buffer.from('dupe'), u16(from)])
    return colored.includes(glyph)
      ? Buffer.concat([u16(0, -5), Buffer.from('png '), png(glyph)])
      : Buffer.alloc(0)
  })
  const sizes = [32, 64].map((size) => {
    let offset = 4 + (amount + 1) * 4
    const offsets = pictures.map((picture) => (offset += picture.length) - picture.length)
    return Buffer.concat([u16(size, 72), u32(...offsets, offset), ...pictures])
  })
  return listed(Buffer.concat([u16(1, 1), u32(sizes.length)]), sizes)
}

function googlePictures({ colored }: Glyphs, kind: number): { CBDT: Buffer; CBLC: Buffer } {
  // Kinds 2 and 5 have pictures of one size, and their measures are in the list.
  const isEven = kind === 2 || kind === 5
  const longest = Math.max(...colored.map((glyph) => png(glyph).length))
  const pictures = colored.map((glyph) => {
    const data = png(glyph)
    if (isEven) return Buffer.concat([u32(data.length), data, Buffer.alloc(longest - data.length)])
    return Buffer.concat([u8(8, 8, 0, 8, 10), u32(data.length), data])
  })
  // Neighbors share a strip, except when a strip can have gaps.
  const strips: number[][] = []
  for (const [i, glyph] of colored.entries()) {
    if (kind > 3 ? i > 0 : colored[i - 1] === glyph - 1) strips.at(-1)!.push(i)
    else strips.push([i])
  }
  const measures = Buffer.concat([u32(longest + 4), u8(8, 8, 0, 8, 10, 0, 8, 10)])
  let place = 4
  const tables = strips.map((strip) => {
    const start = place
    const offsets = strip.map((i) => (place += pictures[i]!.length) - pictures[i]!.length - start)
    const end = place - start
    const head = Buffer.concat([u16(kind, isEven ? 19 : 17), u32(start)])
    const glyphs = strip.map((i) => colored[i]!)
    switch (kind) {
      case 1:
        return Buffer.concat([head, u32(...offsets, end)])
      case 3:
        return Buffer.concat([head, u16(...offsets, end), u16(...(strip.length % 2 ? [] : [0]))])
      case 4: {
        const pairs = glyphs.flatMap((glyph, i) => [glyph, offsets[i]!])
        return Buffer.concat([head, u32(strip.length), u16(...pairs, 0, end)])
      }
      case 5:
        return Buffer.concat([
          head,
          measures,
          u32(strip.length),
          u16(...glyphs, ...(strip.length % 2 ? [0] : [])),
        ])
      default:
        return Buffer.concat([head, measures])
    }
  })
  let offset = strips.length * 8
  const entries = strips.map((strip, i) => {
    offset += tables[i]!.length
    const [first, last] = [colored[strip[0]!]!, colored[strip.at(-1)!]!]
    return Buffer.concat([u16(first, last), u32(offset - tables[i]!.length)])
  })
  const list = Buffer.concat([...entries, ...tables])
  const line = u8(8, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0)
  const size = Buffer.concat([
    u32(56, list.length, strips.length, 0),
    line,
    line,
    u16(colored[0]!, colored.at(-1)!),
    u8(8, 8, 32, 1),
  ])
  return {
    CBDT: Buffer.concat([u16(3, 0), ...pictures]),
    CBLC: Buffer.concat([u16(3, 0), u32(1), size, list]),
  }
}

export const drawingOf = (glyph: number): string =>
  `<path d="M0 0h${glyph}v9z" fill="var(--color${glyph % 9}, red)"/>`
const svgFile = (content: string): string => `<svg xmlns="http://www.w3.org/2000/svg">${content}</svg>`

function drawings({ colored }: Glyphs, { sheet, rename = (svg) => svg }: ColorFont): Buffer {
  const named = colored.map((glyph) => `<g id="glyph${glyph}">${drawingOf(glyph)}</g>`)
  const files = (sheet ? [svgFile(sheet(named))] : named.map(svgFile)).map((svg) => Buffer.from(rename(svg)))
  const entries = sheet
    ? [[colored[0]!, colored.at(-1)!, 0] as const]
    : colored.map((glyph, i) => [glyph, glyph, i] as const)
  let offset = 2 + entries.length * 12
  const places = files.map((file) => (offset += file.length) - file.length)
  return Buffer.concat([
    u16(0),
    u32(10, 0),
    u16(entries.length),
    ...entries.map(([first, last, i]) =>
      Buffer.concat([u16(first, last), u32(places[i]!, files[i]!.length)]),
    ),
    ...files,
  ])
}

/** A font that shows every character in colors, except digits, letters and the invisible ones. */
export function colorFont(characters: string, options: ColorFont): Buffer {
  const { kind, shared = '', copies = {}, hidden = '' } = options
  const base = testFont(characters, {
    ...options,
    hidden: hidden + shared,
    withoutOutlines: !kind.startsWith('COLR'),
  })
  const list = glyphsOf(characters + hidden + shared)
  const glyphOf = (char: string): number => list.indexOf(codes(char)[0]!) + 1
  const glyphs: Glyphs = {
    colored: list
      .filter((character) => !/[\p{ASCII}\p{Cf}\p{M}]/u.test(textOf([character])))
      .map((character) => glyphOf(textOf([character])))
      .filter((glyph) => glyph !== glyphOf(shared || '\0')),
    shared: shared ? glyphOf(shared) : 1,
    glyphOf,
  }
  const tables = readTables(base)
  switch (kind) {
    case 'COLR 0':
      tables.set('COLR', flatColors(glyphs)).set('CPAL', palette())
      break
    case 'COLR 1':
      tables.set('COLR', paintedColors(glyphs)).set('CPAL', palette())
      break
    case 'CBDT': {
      const { CBDT, CBLC } = googlePictures(glyphs, options.list ?? 1)
      tables.set('CBDT', CBDT).set('CBLC', CBLC)
      break
    }
    case 'sbix':
      tables.set('sbix', applePictures(glyphs, list.length + 1, copies))
      break
    default:
      tables.set('SVG ', drawings(glyphs, options))
  }
  return Buffer.from(writeTables(tables, base))
}

/** Everything that a browser would paint for a text, without the numbers of glyphs. */
export function painted(data: Uint8Array): (text: string) => string {
  const font = new harfbuzz.Font(new harfbuzz.Face(new harfbuzz.Blob(data)))
  let steps: string[] = []
  const note =
    (name: string) =>
    (...values: unknown[]): void =>
      void steps.push(`${name} ${JSON.stringify(values.slice(0, -2))}`)
  const funcs = new harfbuzz.PaintFuncs()
  funcs.setPushTransformFunc(note('transform'))
  funcs.setPopTransformFunc(note('transform end'))
  funcs.setPushClipGlyphFunc((glyph) => void steps.push(`shape ${font.glyphToPath(glyph)}`))
  funcs.setPushClipRectangleFunc(note('box'))
  funcs.setPopClipFunc(note('clip end'))
  funcs.setColorFunc(note('color'))
  funcs.setLinearGradientFunc(note('linear'))
  funcs.setRadialGradientFunc(note('radial'))
  funcs.setSweepGradientFunc(note('sweep'))
  funcs.setPushGroupFunc(note('group'))
  funcs.setPopGroupFunc(note('group end'))
  funcs.setImageFunc((image, width, height, format, _extents) => {
    steps.push(`image ${width} ${height} ${format} ${Buffer.from(image).toString('latin1')}`)
    return true
  })
  return (text) => {
    const buffer = new harfbuzz.Buffer()
    buffer.addText(text)
    buffer.guessSegmentProperties()
    harfbuzz.shape(font, buffer)
    steps = []
    for (const { codepoint } of buffer.getGlyphInfos()) {
      steps.push(codepoint === 0 ? 'missing' : `glyph ${font.glyphHAdvance(codepoint)}`)
      const start = steps.length
      font.paintGlyph(codepoint, funcs)
      // An SVG file can contain other glyphs, so only the drawing of this one counts.
      for (let i = start; i < steps.length; i++) {
        const [, own] = new RegExp(`(<g id="glyph${codepoint}">.*?</g>)`, 's').exec(steps[i]!) ?? []
        if (own) steps[i] = own.replaceAll(/glyph\d+/g, 'glyph')
      }
    }
    return steps.join('\n')
  }
}
