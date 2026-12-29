import { describe, expect, it } from 'vite-plus/test'
import { openFont, subset } from '../src/font.ts'
import { changedIn, joinSequences, sequencesOf } from '../src/ligatures.ts'
import { readTables, writeTables } from '../src/tables.ts'
import { codes, testFont, textOf, u16 } from './helpers.ts'

const JOINED = '\ue001'
const CHARACTERS = '😀😁\u200d👩🚀'
const joined = '👩\u200d🚀'
const font = await openFont(testFont(CHARACTERS, { hidden: JOINED, ligatures: { [joined]: JOINED } }))

/** The same font with other rules, each one as its number and its content. */
const withRules = (...rules: [type: number, content: Buffer][]) => {
  const lookups = rules.map(([type, content]) => Buffer.concat([u16(type, 0, 1, 8), content]))
  let offset = 2 + lookups.length * 2
  const places = lookups.map((lookup) => (offset += lookup.length) - lookup.length)
  // One feature with the first rule, or HarfBuzz ignores the table.
  const feature = Buffer.concat([u16(1), Buffer.from('ccmp'), u16(8), u16(0, 1, 0)])
  const list = Buffer.concat([u16(lookups.length, ...places), ...lookups])
  const table = Buffer.concat([u16(1, 0, 10, 12, 12 + feature.length), u16(0), feature, list])
  const base = testFont(CHARACTERS)
  return openFont(Buffer.from(writeTables(readTables(base).set('GSUB', table), base)))
}

describe('sequencesOf', () => {
  it('finds emoji of several characters', () => {
    const { all, neighbors } = sequencesOf(font)!
    expect(all.map(({ characters }) => textOf(characters))).toEqual([joined])
    expect(all[0]!.glyphs).toHaveLength(4)
    expect(neighbors).toEqual([])
  })

  it('finds nothing in a font without rules', async () => {
    expect(sequencesOf(await openFont(testFont(CHARACTERS)))!.all).toEqual([])
  })

  it.each([
    ['in front of and behind each other', 6, u16(3, 1, 20, 2, 20, 26, 1, 32, 0), [1, 1, 2, 3]],
    ['next to each other', 5, u16(3, 2, 0, 10, 16), [1, 2]],
  ])('finds characters that rules look for %s', async (_, type, head, places) => {
    // Three lists with one glyph each.
    const lists = Buffer.concat([1, 2, 3].map((glyph) => u16(1, 1, glyph)))
    const glyphs = codes(CHARACTERS).toSorted((a, b) => a - b)
    const padding = type === 6 ? Buffer.alloc(20 - head.length) : Buffer.alloc(0)
    const { all, neighbors } = sequencesOf(await withRules([type, Buffer.concat([head, padding, lists])]))!
    expect(all).toEqual([])
    expect(neighbors).toEqual([places.map((place) => glyphs[place - 1])])
  })

  it('returns nothing when it does not know the rules', async () => {
    const parts = { [joined]: JOINED, [`${JOINED}😀`]: '\ue002' }
    for (const other of [
      // The list for Apple's programs, a rule in another form, and an emoji that begins with another one.
      await openFont(testFont(CHARACTERS, { table: 'morx' })),
      await withRules([6, u16(1, 0, 0)]),
      await openFont(testFont(CHARACTERS, { hidden: `${JOINED}\ue002`, ligatures: parts })),
      await openFont(
        testFont(CHARACTERS, { hidden: JOINED, ligatures: { [joined]: JOINED }, broken: 'address' }),
      ),
    ]) {
      expect(sequencesOf(other)).toBeUndefined()
    }
  })
})

describe('joinSequences', () => {
  it('has the emoji of all fonts, each one once', async () => {
    const more = { [joined]: JOINED, '😀\u200d😁': '\ue002' }
    const other = await openFont(testFont(CHARACTERS, { hidden: `${JOINED}\ue002`, ligatures: more }))
    const both = joinSequences([sequencesOf(font), sequencesOf(other)])!
    expect(both.all.map(({ characters }) => textOf(characters))).toEqual([joined, '😀\u200d😁'])
  })

  it('returns nothing when one font is not known', () => {
    expect(joinSequences([sequencesOf(font), undefined])).toBeUndefined()
  })
})

describe('changedIn', () => {
  it('finds emoji that fall apart, and characters that are gone', () => {
    const texts = [joined, '👩', '😀'].map(codes)
    expect(changedIn(font, subset(font, codes('😀👩🚀')), texts, undefined).map(textOf)).toEqual([joined])
    expect(changedIn(font, subset(font, codes(joined)), texts, undefined).map(textOf)).toEqual(['😀'])
    expect(changedIn(font, subset(font, codes(CHARACTERS)), texts, undefined)).toEqual([])
  })

  it('finds another drawing when the numbers of the glyphs are known', () => {
    const same = new Map(Array.from({ length: 7 }, (_, i) => [i, i]))
    expect(changedIn(font, font.data, [codes(joined), codes('😀')], same)).toEqual([])
    const wrong = new Map(same).set(3, 4)
    const found = changedIn(
      font,
      font.data,
      codes(CHARACTERS).map((one) => [one]),
      wrong,
    )
    expect(found).toHaveLength(1)
  })
})
