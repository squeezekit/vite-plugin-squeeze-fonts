import { describe, expect, it } from 'vite-plus/test'
import { formatRanges, inRanges, parseRanges } from '../src/ranges.ts'

describe('parseRanges', () => {
  it('reads single characters, ranges and wildcards', () => {
    expect(parseRanges('U+26')).toEqual([[0x26, 0x26]])
    expect(parseRanges('u+0-7F, U+0025-00ff')).toEqual([
      [0, 0x7f],
      [0x25, 0xff],
    ])
    expect(parseRanges('U+4??')).toEqual([[0x400, 0x4ff]])
  })

  it.each(['', 'U+', 'U+110000', 'U+20-10', 'U+4??-500', 'a-z', 'U+20;U+30'])('rejects %j', (value) => {
    expect(parseRanges(value)).toBeUndefined()
  })
})

describe('formatRanges', () => {
  it('joins neighbors', () => {
    expect(formatRanges([0x20, 0x21, 0x22, 0x41, 0x1f600])).toBe('U+20-22,U+41,U+1F600')
  })

  it('gives back what it wrote', () => {
    const characters = [1, 2, 3, 9, 11, 12, 0x3000]
    const ranges = parseRanges(formatRanges(characters))!
    expect(Array.from({ length: 0x3001 }, (_, i) => i).filter((i) => inRanges(ranges, i))).toEqual(characters)
  })

  it('closes the smallest gaps when there are too many ranges', () => {
    expect(formatRanges([10, 12, 20, 40], () => true, 2)).toBe('U+A-14,U+28')
  })

  it('never closes a gap that is not free', () => {
    expect(formatRanges([10, 12, 20, 40], (first) => first !== 11, 2)).toBe('U+A,U+C-28')
  })
})
