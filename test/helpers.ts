import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { build, createLogger, type InlineConfig, type PluginOption } from 'vite'
import { openFont, type Font } from '../src/font.ts'
import squeezeFonts, { type FontOptions } from '../src/index.ts'
import { inRanges, parseRanges, type Range } from '../src/ranges.ts'
import { descriptor, familyName, fontFaces } from '../src/syntax.ts'

export const TMP = path.join(import.meta.dirname, '.tmp')

export const codes = (text: string): number[] => Array.from(text, (char) => char.codePointAt(0)!)
export const textOf = (characters: Iterable<number>): string => String.fromCodePoint(...characters)

export const ASCII = textOf(Array.from({ length: 95 }, (_, i) => 32 + i))
export const TURKISH = 'ğüşıöçĞÜŞİÖÇ₺'
export const POLISH = 'ąćęłńóśźżĄĆĘŁŃÓŚŹŻ'

export const u16 = (...values: number[]): Buffer => {
  const buffer = Buffer.alloc(values.length * 2)
  for (const [i, value] of values.entries()) buffer.writeUInt16BE(value & 0xffff, i * 2)
  return buffer
}
export const u32 = (...values: number[]): Buffer => {
  const buffer = Buffer.alloc(values.length * 4)
  for (const [i, value] of values.entries()) buffer.writeUInt32BE(value >>> 0, i * 4)
  return buffer
}
const padded = (data: Buffer): Buffer => Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)])

export interface TestFont {
  /** What the license allows. 0 allows everything. */
  fsType?: number
  license?: string
  /** Width of every letter. The size of the font is 1000. */
  width?: number
  /** Adds an empty table, for example to look like a font with colors. */
  table?: string
  /** Words, and the character whose drawing browsers show for them. */
  ligatures?: Record<string, string>
  /** Characters, and the one with their other drawing. Only a feature shows that one. */
  variants?: Record<string, string>
  /** Characters that only have a glyph. Browsers cannot find it without a ligature, a variant or a color. */
  hidden?: string
  /** Characters whose drawing consists of the ones of others. */
  composites?: Record<string, string>
  /** Characters that the font knows with `U+FE0F`, although that one has no glyph. */
  styled?: string
  /** How many points each drawing has, so that glyphs can be as large as those of real fonts. */
  points?: number
  /** Leaves out all drawings but the one for missing characters, like fonts with pictures. */
  withoutOutlines?: boolean
  /** Writes a wrong address into the table with the ligatures, or says that it has more of them. */
  broken?: 'address' | 'amount'
}

/** A table with one lookup for ligatures, and one for other drawings. */
function gsub(
  glyphOf: (char: string) => number,
  { ligatures = {}, variants = {}, broken }: TestFont,
): Buffer {
  /** Puts tables behind a list of their addresses. `start` is what comes before the list. */
  const withOffsets = (start: Buffer, tables: Buffer[]): Buffer => {
    let offset = start.length + tables.length * 2
    const offsets = tables.map((data) => {
      offset += data.length
      return offset - data.length
    })
    return Buffer.concat([start, u16(...offsets), ...tables])
  }
  const covering = (type: number, content: Buffer, glyphs: number[]): Buffer =>
    Buffer.concat([u16(type, 4 + content.length), content, u16(1, glyphs.length, ...glyphs)])
  const lookup = (type: number, subtable: Buffer): Buffer => withOffsets(u16(type, 0, 1), [subtable])

  const byFirst = new Map<number, [word: string[], char: string][]>()
  for (const [word, char] of Object.entries(ligatures)) {
    const letters = Array.from(word)
    const first = glyphOf(letters[0]!)
    byFirst.set(first, [...(byFirst.get(first) ?? []), [letters, char]])
  }
  const firsts = [...byFirst.keys()].toSorted((a, b) => a - b)
  const sets = firsts.map((first) =>
    withOffsets(
      u16(byFirst.get(first)!.length),
      // The first one that fits counts, so `star_half` comes before `star`.
      byFirst
        .get(first)!
        .toSorted(([a], [b]) => b.length - a.length)
        .map(([word, char]) => u16(glyphOf(char), word.length, ...word.slice(1).map(glyphOf))),
    ),
  )
  const covered = broken === 'amount' ? [...firsts, ...firsts.map((_, i) => firsts.at(-1)! + i + 1)] : firsts
  let offset = 6 + sets.length * 2 + 4 + covered.length * 2
  const offsets = sets.map((set) => (offset += set.length) - set.length)
  const liga = covering(
    1,
    u16(sets.length, ...(broken === 'address' ? offsets.map(() => 0xfff0) : offsets)),
    covered,
  )
  const pairs = Object.entries(variants)
    .map(([from, to]) => [glyphOf(from), glyphOf(to)] as const)
    .toSorted(([a], [b]) => a - b)
  const single = covering(
    2,
    u16(pairs.length, ...pairs.map(([, to]) => to)),
    pairs.map(([from]) => from),
  )
  const lookups = withOffsets(u16(2), [lookup(4, Buffer.concat([liga, ...sets])), lookup(1, single)])
  const scripts = Buffer.concat([u16(1), Buffer.from('DFLT'), u16(8, 4, 0, 0, 0xffff, 2, 0, 1)])
  const features = Buffer.concat([
    u16(2),
    Buffer.from('liga'),
    u16(14),
    Buffer.from('ss01'),
    u16(20, 0, 1, 0, 0, 1, 1),
  ])
  return Buffer.concat([
    u16(1, 0, 10, 10 + scripts.length, 10 + scripts.length + features.length),
    scripts,
    features,
    lookups,
  ])
}

/** The characters of a test font. The glyph of each one has the number of its place, and 0 is the missing one. */
export const glyphsOf = (characters: string): number[] =>
  [...new Set(codes(characters))].toSorted((a, b) => a - b)

/** Draws a TrueType font. Its glyphs are random shapes, so that every character has a size in the file. */
export function testFont(characters: string, options: TestFont = {}): Buffer {
  const { fsType = 0, license = 'Free to use', width = 500, table } = options
  const { hidden = '', composites = {}, points: amount = 24, withoutOutlines } = options
  const list = glyphsOf(characters + hidden)
  let seed = 1
  const random = (limit: number): number => {
    seed = (seed * 48271) % 2147483647
    return seed % limit
  }
  const glyph = (): Buffer => {
    const points = Array.from({ length: amount }, () => [random(480), random(700)] as const)
    const delta = (axis: 0 | 1): number[] =>
      points.map((point, i) => point[axis] - (i > 0 ? points[i - 1]![axis] : 0))
    return padded(
      Buffer.concat([
        u16(1, 0, 0, 480, 700, points.length - 1, 0),
        Buffer.alloc(points.length, 1),
        u16(...delta(0)),
        u16(...delta(1)),
      ]),
    )
  }
  const glyphs = Array.from({ length: list.length + 1 }, (_, i) => {
    if (withoutOutlines && i > 0) return Buffer.alloc(0)
    const parts = Array.from(composites[textOf(i > 0 ? [list[i - 1]!] : [])] ?? '')
    if (parts.length === 0) return glyph()
    // Each part is moved a bit further. The flags say that more follow, and that the numbers are words.
    const records = parts.map((part, n) =>
      u16(n < parts.length - 1 ? 0x23 : 0x3, list.indexOf(codes(part)[0]!) + 1, n * 10, 0),
    )
    return padded(Buffer.concat([u16(-1, 0, 0, 480, 700), ...records]))
  })
  const offsets = [0]
  for (const data of glyphs) offsets.push(offsets.at(-1)! + data.length)

  const others = codes(Object.values(options.variants ?? {}).join('') + hidden)
  const groups = list.flatMap((character, i) =>
    others.includes(character) ? [] : [u32(character, character, i + 1)],
  )
  const styled = glyphsOf(options.styled ?? '')
  const main = Buffer.concat([u16(12, 0), u32(16 + groups.length * 12, 0, groups.length), ...groups])
  const styles = Buffer.concat([
    u16(14),
    u32(25 + styled.length * 4, 1),
    // The selector, where the list for it is, and that there are no other drawings.
    Buffer.from([0, 0xfe, 0x0f]),
    u32(21, 0, styled.length),
    // Each one is a row without neighbors.
    ...styled.map((character) => u32(character * 256)),
  ])
  const cmap =
    styled.length > 0
      ? Buffer.concat([u16(0, 2, 0, 5), u32(20 + main.length), u16(3, 10), u32(20), main, styles])
      : Buffer.concat([u16(0, 1, 3, 10), u32(12), main])
  const names = [
    [0, 'Copyright 2026 Test'],
    [1, 'Test'],
    [2, 'Regular'],
    [4, 'Test Regular'],
    [6, 'Test-Regular'],
    [13, license],
  ] as const
  const texts = names.map(([, text]) => Buffer.from(text, 'utf16le').swap16())
  const nameTable = Buffer.concat([
    u16(0, names.length, 6 + names.length * 12),
    ...names.map(([id], i) =>
      u16(
        3,
        1,
        0x409,
        id,
        texts[i]!.length,
        texts.slice(0, i).reduce((sum, text) => sum + text.length, 0),
      ),
    ),
    ...texts,
  ])
  const os2 = Buffer.alloc(96)
  os2.writeUInt16BE(4, 0)
  os2.writeUInt16BE(400, 4)
  os2.writeUInt16BE(5, 6)
  os2.writeUInt16BE(fsType, 8)
  const tables: Record<string, Buffer> = {
    'OS/2': os2,
    cmap,
    glyf: Buffer.concat(glyphs),
    head: Buffer.concat([
      u32(0x10000, 0x10000, 0, 0x5f0f3cf5),
      u16(0, 1000),
      Buffer.alloc(16),
      u16(0, 0, 480, 700, 0, 8, 2, 1, 0),
    ]),
    hhea: u16(1, 0, 900, -200, 0, width, 0, 0, 480, 1, 0, 0, 0, 0, 0, 0, 0, glyphs.length),
    hmtx: u16(...glyphs.flatMap(() => [width, 0])),
    loca: u32(...offsets),
    maxp: Buffer.concat([u32(0x10000), u16(glyphs.length, amount, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)]),
    name: nameTable,
    post: Buffer.concat([u32(0x30000), Buffer.alloc(28)]),
    ...(table ? { [table]: Buffer.alloc(16) } : {}),
    ...(options.ligatures ? { GSUB: gsub((char) => list.indexOf(char.codePointAt(0)!) + 1, options) } : {}),
  }
  const entries = Object.entries(tables).toSorted(([a], [b]) => (a < b ? -1 : 1))
  const power = 2 ** Math.floor(Math.log2(entries.length))
  let offset = 12 + entries.length * 16
  const directory = entries.map(([tag, data]) => {
    const entry = Buffer.concat([Buffer.from(tag), u32(0, offset, data.length)])
    const all = padded(data)
    let sum = 0
    for (let i = 0; i < all.length; i += 4) sum = (sum + all.readUInt32BE(i)) >>> 0
    entry.writeUInt32BE(sum, 4)
    offset += all.length
    return entry
  })
  return Buffer.concat([
    u32(0x10000),
    u16(entries.length, power * 16, Math.log2(power), (entries.length - power) * 16),
    ...directory,
    ...entries.map(([, data]) => padded(data)),
  ])
}

export interface Output {
  files: string[]
  dir: string
  read(match: string | RegExp): Promise<string>
}

export interface Fixture {
  root: string
  messages: string[]
  build(config?: InlineConfig): Promise<Output>
}

export type Files = Record<string, string | Buffer>

export async function project(files: Files): Promise<string> {
  const root = path.join(TMP, randomUUID().slice(0, 8))
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true })
    await writeFile(path.join(root, name), content)
  }
  return root
}

export const page = (body = '', lang = 'en'): string =>
  `<!doctype html><html lang="${lang}"><head><title>Test</title><link rel="stylesheet" href="/app.css"></head><body>${body}</body></html>`

export const face = (family: string, file: string, more = ''): string =>
  `@font-face { font-family: '${family}'; src: url('${file}'); ${more} }\n`

export async function fixture(
  files: Files,
  options: FontOptions | FontOptions[] = {},
  plugins: PluginOption[] = [],
): Promise<Fixture> {
  const root = await project(files)
  const messages: string[] = []
  const logger = createLogger('info')
  logger.info = logger.warn = logger.warnOnce = logger.error = (message) => void messages.push(message)
  return {
    root,
    messages,
    async build(config = {}) {
      const dir = path.join(root, config.build?.outDir ?? 'dist')
      await build({
        root,
        configFile: false,
        cacheDir: path.join(root, 'node_modules/.vite'),
        customLogger: logger,
        logLevel: 'warn',
        ...config,
        plugins: [...plugins, ...[options].flat().map((one) => squeezeFonts(one)), config.plugins],
        build: { outDir: dir, emptyOutDir: true, modulePreload: false, ...config.build },
      })
      const names = (await readdir(dir, { recursive: true })).map((name) => name.replaceAll('\\', '/'))
      return {
        files: names,
        dir,
        async read(match) {
          const name = names.find((file) => (typeof match === 'string' ? file === match : match.test(file)))
          if (!name) throw new Error(`no output file matches ${match} in ${names.join(', ')}`)
          return readFile(path.join(dir, name), 'utf8')
        },
      }
    },
  }
}

export interface BuiltFace {
  family: string
  /** The name of the file in the output. */
  file: string
  bytes: number
  font: Font
  ranges: Range[] | undefined
  /** The characters that browsers use from this file. */
  shown: string
  weight: string | undefined
  src: string
}

/** Reads the `@font-face` rules of a finished stylesheet and opens their files. */
export async function builtFaces(
  css: string,
  dir: string,
  locate: (url: string) => string = (url) => url.replace(/^\//, ''),
): Promise<BuiltFace[]> {
  const found: BuiltFace[] = []
  for (const rule of fontFaces(css)) {
    const src = descriptor(rule, 'src') ?? ''
    const url = /url\(\s*["']?([^"')]+)/.exec(src)?.[1]
    if (!url) continue
    const file = locate(url)
    const input = await readFile(path.join(dir, decodeURI(file)))
    const font = await openFont(input)
    const range = descriptor(rule, 'unicode-range')
    const ranges = range === undefined ? undefined : parseRanges(range)
    found.push({
      family: familyName(descriptor(rule, 'font-family') ?? ''),
      file,
      bytes: input.length,
      font,
      ranges,
      shown: textOf(font.characters.filter((character) => !ranges || inRanges(ranges, character))),
      weight: descriptor(rule, 'font-weight'),
      src,
    })
  }
  return found
}
