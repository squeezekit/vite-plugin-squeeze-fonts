import { compress, decompress } from 'woff2-encoder'
import { describe, expect, it } from 'vite-plus/test'
import { openFont, subset, toWoff2 } from '../src/font.ts'
import { readTables, viewOf, writeTables } from '../src/tables.ts'
import { KINDS, colorFont, drawingOf, painted, type ColorFont } from './colors.ts'
import { ASCII, codes, glyphsOf, testFont, textOf } from './helpers.ts'

const FACES = textOf(Array.from({ length: 80 }, (_, i) => 0x1f600 + i))
const [SHARED, JOINED] = ['\ue000', '\ue001']
const CHARACTERS = `${ASCII}\u200d${FACES}`
/** `😀` and `😁` become one drawing with a joiner between them. */
const OPTIONS = { shared: SHARED, hidden: JOINED, ligatures: { '😀\u200d😁': JOINED } }
const KEPT = 'ab😀😃😄😇🙏'

const create = (options: ColorFont): Buffer => colorFont(CHARACTERS, { ...OPTIONS, ...options })
const amountOf = (data: Uint8Array): number => viewOf(readTables(data).get('maxp')!).getUint16(4)

async function smaller(font: Buffer, text: string): Promise<Uint8Array> {
  return subset(await openFont(font), codes(text))
}

/** Compares single characters, because the space between two of them can be another one. */
function expectSame(before: Uint8Array, after: Uint8Array, texts: Iterable<string>): void {
  const [old, now] = [painted(before), painted(after)]
  for (const text of texts) {
    expect(old(text)).not.toContain('missing')
    expect(now(text)).toBe(old(text))
  }
}

describe.each(KINDS)('colors in %s', (kind) => {
  it('are found', async () => {
    expect((await openFont(create({ kind }))).colored).toBe(true)
  })

  it('stay the same in a font with fewer characters', async () => {
    const before = create({ kind })
    const after = await smaller(before, KEPT)
    expectSame(before, after, KEPT)
    expect((await openFont(Buffer.from(after))).characters).toEqual(codes(KEPT))
    expect(after.length).toBeLessThan(before.length / 4)
    // The missing one, seven characters, and the layer that some kinds share.
    expect(amountOf(after)).toBe(kind.startsWith('COLR') ? 9 : 8)
  })

  it('stay the same for every character, no matter how the font is divided', async () => {
    const before = create({ kind })
    const all = [...FACES]
    for (const [start, end] of [
      [0, 1],
      [1, 30],
      [30, 80],
      [0, 80],
    ]) {
      const part = all.slice(start, end)
      expectSame(before, await smaller(before, part.join('')), part)
    }
  })

  it('also stay in glyphs that only a ligature shows', async () => {
    const before = create({ kind })
    const joined = '😀\u200d😁'
    expect(painted(before)(joined).match(/^glyph/gm)).toHaveLength(1)
    expectSame(before, await smaller(before, joined), [joined, '😀', '😁'])
  })

  it('do not change the font that they come from', async () => {
    const input = create({ kind })
    const copy = Buffer.concat([input])
    const font = await openFont(input)
    subset(font, codes('😀'))
    expect(input.equals(copy)).toBe(true)
    expectSame(copy, subset(font, codes(KEPT)), KEPT)
  })

  it('are in the same bytes every time', async () => {
    const font = create({ kind })
    expect(Buffer.from(await smaller(font, KEPT)).equals(Buffer.from(await smaller(font, KEPT)))).toBe(true)
  })

  it('come with an outline, because browsers refuse a font without any', async () => {
    const after = await smaller(create({ kind }), '😀')
    expect(readTables(await decompress(await toWoff2(after))).get('glyf')!.length).toBeGreaterThan(20)
  })
})

describe('tables with layers', () => {
  it('keep the parts of a layer that consists of other drawings', async () => {
    for (const kind of ['COLR 0', 'COLR 1'] as const) {
      const before = create({ kind, composites: { [SHARED]: 'xy', x: 'z' } })
      const after = await smaller(before, '😀😃')
      expectSame(before, after, '😀😃')
      expect(amountOf(after)).toBe(7)
    }
  })

  it('only keep the colors that are left', async () => {
    const after = readTables(await smaller(create({ kind: 'COLR 0' }), '😀'))
    const colors = after.get('CPAL')!.subarray(14)
    // The numbers stay the same, so that `@font-palette-values` still works.
    expect(colors.length).toBe(160)
    expect(
      Array.from({ length: 40 }, (_, i) => colors.subarray(i * 4, i * 4 + 4)).filter((one) => one[3]),
    ).toHaveLength(1)
  })

  it('lose nothing when axes get smaller, and only tell when they cannot', async () => {
    const font = await openFont(create({ kind: 'COLR 1' }))
    expect(font.hasVariableColors).toBe(false)
    const tables = readTables(font.data)
    const colr = tables.get('COLR')!.slice()
    viewOf(colr).setUint32(30, colr.length)
    const other = await openFont(Buffer.from(writeTables(tables.set('COLR', colr), font.data)))
    expect(other.hasVariableColors).toBe(true)
  })

  it('are not changed when their version is not known', async () => {
    const font = create({ kind: 'COLR 0' })
    const tables = readTables(font)
    const colr = tables.get('COLR')!.slice()
    viewOf(colr).setUint16(0, 2)
    const other = Buffer.from(writeTables(tables.set('COLR', colr), font))
    await expect(smaller(other, 'a')).rejects.toThrow('COLR table of version 2')
  })
})

describe('tables with pictures', () => {
  it.each([1, 2, 3, 4, 5] as const)('can list them in way %i', async (list) => {
    const before = create({ kind: 'CBDT', list })
    expectSame(before, await smaller(before, KEPT), KEPT)
    expectSame(before, await smaller(before, FACES), FACES)
  })

  it('keep the picture that another character copies', async () => {
    const before = create({ kind: 'sbix', copies: { '😃': '😅', '😅': '😇' } })
    const after = await smaller(before, '😀😃')
    expect(amountOf(after)).toBe(5)
    const pictures = readTables(after).get('sbix')!
    const kinds = Buffer.from(pictures).toString('latin1')
    // Both sizes have two copies and two pictures.
    expect(kinds.match(/dupe/g)).toHaveLength(4)
    expect(kinds.match(/png /g)).toHaveLength(4)
    // The first copy shows glyph 3, and that one shows glyph 4.
    const targets = Array.from(kinds.matchAll(/dupe/g), ({ index }) => viewOf(pictures).getUint16(index + 4))
    expect(targets).toEqual([3, 4, 3, 4])
  })
})

describe('drawings in one SVG file', () => {
  const svgIn = (data: Uint8Array): string => Buffer.from(readTables(data).get('SVG ')!).toString()

  it('only have what the characters need', async () => {
    const defs =
      '<defs><style>.x{fill:url(#d)}</style><path id="a"/>' +
      '<g id="b"><use href="#c"/></g><g id="c"/><g id="d"/></defs><!-- <g id="glyph1"> -->'
    // The first drawing is the one of the ligature, and the second one belongs to `😀`.
    const sheet = (all: readonly string[]): string =>
      defs + all.map((one, i) => one.replace('</g>', `<use href="#${i === 1 ? 'b' : 'a'}"/></g>`)).join('')
    const before = create({ kind: 'SVG', sheet })
    const svg = svgIn(await smaller(before, '😀'))
    expect(svg).toContain('<g id="b"><use href="#c"/></g><g id="c"/><g id="d"/></defs>')
    expect(svg).toContain('<style>')
    expect(svg).not.toContain('id="a"')
    expect(svg.match(/id="glyph\d+"/g)).toEqual(['id="glyph1"'])
    const place = glyphsOf(CHARACTERS + SHARED + JOINED).indexOf(0x1f600) + 1
    expect(svg).toContain(drawingOf(place))
    expect(svg).not.toContain(drawingOf(place + 1))
    expectSame(before, await smaller(before, FACES), FACES)
  })

  it('stay complete when the file is built in another way', async () => {
    const before = create({ kind: 'SVG', sheet: (all) => `<g>${all.join('')}</g>` })
    const after = await smaller(before, '😀😃')
    const svg = svgIn(after)
    expect(svg.match(/<path/g)).toHaveLength(81)
    // Two glyphs have new numbers, and no other one has a name like them.
    expect(svg.match(/id="glyph[12]"/g)).toHaveLength(2)
    expect(svg.match(/id="other\d+"/g)).toHaveLength(79)
    expectSame(before, after, '😀😃')
  })

  it('are not changed when nobody can find the glyphs', async () => {
    const before = create({ kind: 'SVG', rename: (svg) => svg.replaceAll('id="glyph', 'id="&#103;lyph') })
    await expect(smaller(before, '😀')).rejects.toThrow('drawings without a name')
  })
})

describe('large fonts', () => {
  it('get the same bytes from their own thread', async () => {
    const font = testFont(textOf(Array.from({ length: 5000 }, (_, i) => 0x4e00 + i)))
    expect(font.length).toBeGreaterThan(500_000)
    expect(Buffer.from(await toWoff2(font)).equals(Buffer.from(await compress(font)))).toBe(true)
  })

  it('report an error from their thread', async () => {
    await expect(toWoff2(new Uint8Array(600_000))).rejects.toThrow()
  })

  it('can be opened again with a single character', async () => {
    // Browsers refuse a file that gets more than a hundred times larger.
    const many = textOf(Array.from({ length: 20_000 }, (_, i) => 0x20000 + i))
    const font = colorFont(`a${many}😀`, { kind: 'COLR 0', points: 3 })
    const after = await toWoff2(await smaller(font, '😀'))
    expect((await openFont(Buffer.from(after))).characters).toContain(0x1f600)
  })
})
