import { describe, expect, it } from 'vite-plus/test'
import { findLanguage, firstCharacters, type CharacterSettings } from '../src/characters.ts'
import { ASCII, TURKISH, codes } from './helpers.ts'

const first = (settings: Partial<CharacterSettings>) =>
  firstCharacters({ text: '', languages: [], keep: [], ...settings })
const hasAll = (settings: Partial<CharacterSettings>, text: string): boolean => {
  const characters = first(settings)
  return codes(text).every((character) => characters.has(character))
}

describe('findLanguage', () => {
  it.each([
    ['tr', 'tr'],
    ['TR-tr', 'tr'],
    ['tr_TR', 'tr'],
    ['zh-hant-TW', 'zh-Hant'],
    ['de-Latn-DE', 'de'],
    ['xx', undefined],
    ['constructor', undefined],
  ])('finds %s', (code, name) => {
    expect(findLanguage(code)).toBe(name)
  })
})

describe('firstCharacters', () => {
  it('always has letters, digits and punctuation', () => {
    expect(hasAll({}, `${ASCII}–—‘’“”…`)).toBe(true)
    expect(hasAll({}, 'ş')).toBe(false)
  })

  it('has everything that a language needs', () => {
    expect(hasAll({ languages: ['tr'] }, `${TURKISH}âîûÂÎÛ`)).toBe(true)
    expect(hasAll({ languages: ['tr-TR'] }, TURKISH)).toBe(true)
    expect(hasAll({ languages: ['de'] }, 'äöüÄÖÜß€„“')).toBe(true)
    expect(hasAll({ languages: ['ru'] }, 'яЯёЁ₽')).toBe(true)
    expect(hasAll({ languages: ['tr'] }, 'ł')).toBe(false)
  })

  it('leaves out Chinese characters and Korean syllables of languages', () => {
    expect(hasAll({ languages: ['ja'] }, 'あア。「」')).toBe(true)
    expect(hasAll({ languages: ['ja'] }, '日')).toBe(false)
    expect(hasAll({ languages: ['ko'] }, '한')).toBe(false)
  })

  it('adds the other case, because of text-transform', () => {
    expect(hasAll({ text: 'łé' }, 'ŁÉ')).toBe(true)
    expect(hasAll({ text: 'ŁÉ' }, 'łé')).toBe(true)
  })

  it('knows how Turkish writes the capital of i', () => {
    expect(hasAll({ text: 'i' }, 'İ')).toBe(false)
    expect(hasAll({ text: 'i', languages: ['tr'] }, 'İ')).toBe(true)
  })

  it('has letters that the text contains together with a loose accent', () => {
    expect(hasAll({ text: 's\u0327' }, 'ş')).toBe(true)
  })

  it('keeps characters and ranges', () => {
    expect(hasAll({ keep: ['₿☃'] }, '₿☃')).toBe(true)
    expect(hasAll({ keep: ['U+0400-04FF, U+2603'] }, 'ЖжЀӿ☃')).toBe(true)
  })

  it('is the same text for the same characters', () => {
    expect(String(first({ text: 'şı' }))).toBe(String(first({ text: 'ış' })))
    expect(String(first({ text: 'ş' }))).not.toBe(String(first({ text: 'ł' })))
  })
})
