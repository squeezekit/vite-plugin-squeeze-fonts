import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { deflateSync } from 'node:zlib'
import * as harfbuzz from 'harfbuzzjs'
import { describe, expect, it } from 'vite-plus/test'
import { limitsFor, measure, missingIn, openFont, subset, toWoff2 } from '../src/font.ts'
import { ASCII, TURKISH, codes, testFont, textOf } from './helpers.ts'

const require = createRequire(import.meta.url)
const besley = (): Promise<Buffer> =>
  readFile(require.resolve('@fontsource-variable/besley/files/besley-latin-wght-normal.woff2'))

/** Packs a TrueType font the way WOFF 1 does it. */
function toWoff(font: Buffer): Buffer {
  const amount = font.readUInt16BE(4)
  const header = Buffer.alloc(44 + amount * 20)
  header.write('wOFF')
  font.copy(header, 4, 0, 4)
  header.writeUInt16BE(amount, 12)
  let offset = header.length
  const parts = [header]
  for (let i = 0; i < amount; i++) {
    const from = 12 + i * 16
    const data = font.subarray(
      font.readUInt32BE(from + 8),
      font.readUInt32BE(from + 8) + font.readUInt32BE(from + 12),
    )
    const packed = deflateSync(data)
    const stored = packed.length < data.length ? packed : data
    const to = 44 + i * 20
    font.copy(header, to, from, from + 4)
    header.writeUInt32BE(offset, to + 4)
    header.writeUInt32BE(stored.length, to + 8)
    header.writeUInt32BE(data.length, to + 12)
    font.copy(header, to + 16, from + 4, from + 8)
    parts.push(Buffer.from(stored), Buffer.alloc((4 - (stored.length % 4)) % 4))
    offset += stored.length + parts.at(-1)!.length
  }
  return Buffer.concat(parts)
}

const nameIn = (data: Uint8Array, id: number): string =>
  new harfbuzz.Face(new harfbuzz.Blob(data)).getName(id, 'en')

describe('openFont', () => {
  it('reads TrueType, WOFF and WOFF2 in the same way', async () => {
    const font = testFont(ASCII + TURKISH)
    const expected = codes(ASCII + TURKISH).toSorted((a, b) => a - b)
    for (const input of [font, toWoff(font), Buffer.from(await toWoff2(font))]) {
      const { characters, locked, colored } = await openFont(input)
      expect(characters).toEqual(expected)
      expect(locked).toBeUndefined()
      expect(colored).toBe(false)
    }
  })

  it('reads the axes of a variable font', async () => {
    expect((await openFont(await besley())).axes).toEqual({ wght: { min: 400, default: 400, max: 900 } })
  })

  it.each([
    [0x0000, undefined],
    [0x0004, undefined],
    [0x0008, undefined],
    [0x0100, 'subsetting'],
    [0x0108, 'subsetting'],
    [0x0002, 'embedding'],
    [0x0006, undefined],
  ])('reads what the license allows: %i', async (fsType, reason) => {
    const { locked } = await openFont(testFont('abc', { fsType }))
    if (reason) expect(locked).toContain(reason)
    else expect(locked).toBeUndefined()
  })

  it.each(['COLR', 'CBDT', 'sbix', 'SVG '])('notices colors in %s', async (table) => {
    expect((await openFont(testFont('abc', { table }))).colored).toBe(true)
  })

  it.each(['', 'no font', 'wOF2 but not really a font at all', 'wOFF'])('rejects %j', async (text) => {
    await expect(openFont(Buffer.from(text))).rejects.toThrow()
  })
})

describe('subset', () => {
  it('has exactly the characters that were asked for', async () => {
    const font = await openFont(testFont(ASCII + TURKISH))
    const data = subset(font, codes('aşk'))
    expect(textOf((await openFont(Buffer.from(data))).characters)).toBe('akş')
    expect(data.length).toBeLessThan(font.data.length / 4)
    expect(missingIn(data, codes('akşz'))).toEqual(codes('z'))
  })

  it('keeps all characters when none are named', async () => {
    const font = await openFont(await besley())
    expect((await openFont(Buffer.from(subset(font, undefined)))).characters).toEqual(font.characters)
  })

  it('keeps the copyright and the license', async () => {
    const font = await openFont(testFont(ASCII, { license: 'SIL Open Font License' }))
    const data = subset(font, codes('a'))
    expect(nameIn(data, 0)).toBe('Copyright 2026 Test')
    expect(nameIn(data, 13)).toBe('SIL Open Font License')
  })

  it('keeps the features of the font', async () => {
    const font = await openFont(await besley())
    const features = (data: Uint8Array): string[] => {
      const face = new harfbuzz.Face(new harfbuzz.Blob(data))
      return [...new Set([...face.getTableFeatureTags('GSUB'), ...face.getTableFeatureTags('GPOS')])]
    }
    // Without accents, there would be nothing left for `mark` to do.
    expect(features(subset(font, codes(`${ASCII}\u0304`))).toSorted()).toEqual(features(font.data).toSorted())
  })

  it('makes axes smaller or removes them', async () => {
    const font = await openFont(await besley())
    const range = await openFont(Buffer.from(subset(font, undefined, [['wght', [500, 700]]])))
    expect(range.axes).toEqual({ wght: { min: 500, default: 500, max: 700 } })
    const fixed = await openFont(Buffer.from(subset(font, undefined, [['wght', 700]])))
    expect(fixed.axes).toEqual({})
    expect(fixed.data.length).toBeLessThan(font.data.length * 0.7)
    // The fixed font really has the bold letters.
    expect(measure(fixed.data)!.width).toBeCloseTo(measure(font.data, 700)!.width, 3)
  })

  it('only counts limits that change something', async () => {
    const font = await openFont(await besley())
    expect(limitsFor(font, { wght: [100, 900], opsz: 14 })).toEqual([])
    expect(limitsFor(font, { wght: [400, 700] })).toEqual([['wght', [400, 700]]])
  })

  it('writes the same file every time', async () => {
    const font = await openFont(await besley())
    const make = async (): Promise<Uint8Array> => toWoff2(subset(font, codes(ASCII)))
    expect(Buffer.from(await make()).equals(Buffer.from(await make()))).toBe(true)
  })
})

describe('measure', () => {
  it('measures the average letter', () => {
    const { width, ascent, descent, lineGap } = measure(testFont(ASCII, { width: 600 }))!
    expect(width).toBeCloseTo(0.6)
    expect([ascent, descent, lineGap]).toEqual([0.9, 0.2, 0])
  })

  it('needs Latin letters', () => {
    expect(measure(testFont('şğ'))).toBeUndefined()
  })
})
