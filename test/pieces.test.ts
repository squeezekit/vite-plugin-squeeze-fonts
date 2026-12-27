import { describe, expect, it } from 'vite-plus/test'
import { Characters } from '../src/characters.ts'
import { divide, hiddenAccents, isWorthIt, looseAccents } from '../src/pieces.ts'
import { codes, textOf } from './helpers.ts'

const split = (available: string, wanted: string): [string, string] => {
  const { first, rest } = divide(codes(available), new Characters().add(wanted))
  return [textOf(first), textOf(rest)]
}

describe('divide', () => {
  it('puts what is wanted into the first piece', () => {
    expect(split('abcşł漢字', 'aş字')).toEqual(['aş字', 'bcł漢'])
  })

  it('has every character exactly once', () => {
    const all = 'abcşłαβжы漢字한עבسلامनमस्ते\u0301\u0327 \u200b'
    const unique = [...new Set(all)].join('')
    const [first, rest] = split(unique, 'aжس')
    expect([...first, ...rest].toSorted()).toEqual([...unique].toSorted())
  })

  it('never divides a script whose letters depend on each other', () => {
    expect(split('abسلامनम', 'aس')).toEqual(['aسلام', 'bनम'])
    expect(split('abשלום', 'a')).toEqual(['a', 'bשלום'])
  })

  it('takes the vowels and signs of such a script along', () => {
    expect(split('aس\u064b\u0670،م', 'س')).toEqual(['س\u064b\u0670،م', 'a'])
  })

  it('leaves accents out of the first piece, because browsers would build letters with them', () => {
    expect(split('zź\u0301', 'z')).toEqual(['z', 'ź\u0301'])
  })

  it('has all letters that browsers could build, when an accent is wanted', () => {
    expect(split('szńźż\u0301', 'sz\u0301')).toEqual(['szź\u0301', 'ńż'])
    // `ṩ` is `ṣ` and a dot, or `s` and two dots.
    expect(split('ṣṩ\u0307', 'ṣ\u0307')).toEqual(['ṣṩ\u0307', ''])
  })

  it('does not load a file for invisible characters', () => {
    expect(split('ab\r\u200b\u2009', 'a')).toEqual(['a\r\u200b\u2009', 'b'])
  })

  it('has no first piece when nothing is wanted', () => {
    expect(split('жы\u0301 ', 'a \u0301')).toEqual(['', 'жы\u0301 '])
  })
})

describe('looseAccents', () => {
  it('finds the accents of letters whose base is in another file', () => {
    expect(looseAccents(codes('ñşệ한😀'))).toEqual(codes('\u0303\u0327\u0323\u0302'))
    expect(looseAccents(codes('nñş'))).toEqual(codes('\u0327'))
    expect(looseAccents(codes('ñ\u0303'))).toEqual([])
  })
})

describe('hiddenAccents', () => {
  it('finds the accents that the piece does not have', () => {
    expect(hiddenAccents(codes('nz\u0327'), codes('nzñs\u0303\u0327'))).toEqual(codes('\u0303'))
    expect(hiddenAccents(codes('n'), codes('nñ'))).toEqual([])
  })

  it('leaves pieces without letters alone', () => {
    expect(hiddenAccents(codes('1€'), codes('1€n\u0303'))).toEqual([])
  })
})

describe('isWorthIt', () => {
  it.each([
    [30_000, 40_000, true],
    [37_000, 40_000, false],
    [1000, 2500, false],
    [1000, 3500, true],
  ])('%i of %i bytes: %s', (first, whole, expected) => {
    expect(isWorthIt(first, whole)).toBe(expected)
  })
})
