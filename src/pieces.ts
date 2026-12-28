import type { Characters } from './characters.ts'

/** Letters of these scripts look the same in every word, so they can come from two files. */
const INDEPENDENT =
  /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Georgian}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Script=Common}\p{Script=Inherited}\p{Script=Unknown}\p{Co}]/u

/** In other scripts, letters change with their neighbors. Each of these stays in one piece. */
const SCRIPTS = [
  'Arabic',
  'Hebrew',
  'Syriac',
  'Thaana',
  'Devanagari',
  'Bengali',
  'Gurmukhi',
  'Gujarati',
  'Oriya',
  'Tamil',
  'Telugu',
  'Kannada',
  'Malayalam',
  'Sinhala',
  'Thai',
  'Lao',
  'Tibetan',
  'Myanmar',
  'Khmer',
  'Ethiopic',
  'Mongolian',
  'Nko',
  'Tifinagh',
].map((name) => ({
  name,
  own: new RegExp(`\\p{Script=${name}}`, 'u'),
  // Also has signs that several scripts share, such as the vowels of Arabic.
  shared: new RegExp(`\\p{Script_Extensions=${name}}`, 'u'),
}))
const OTHER = 'another script'

/** Invisible characters, such as line breaks. They cost almost nothing, and must not load a file. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Z}\ufe00-\ufe0f]/u

const ACCENT = /\p{Script=Inherited}/u

const textOf = (character: number): string => String.fromCodePoint(character)

export const isInvisible = (character: number): boolean => INVISIBLE.test(textOf(character))

/** Whether browsers can put a letter together from others that are in a file. */
function canBeBuilt(character: number, has: (character: number) => boolean): boolean {
  const parts = [...textOf(character).normalize('NFD')]
  for (let i = 1; i < parts.length; i++) {
    const start = [...parts.slice(0, i).join('').normalize('NFC')]
    if ([...start, ...parts.slice(i)].every((part) => has(part.codePointAt(0)!))) return true
  }
  return false
}

export interface Pieces {
  /** What the site needs right away. */
  first: number[]
  /** What only shows up in text that the build does not know. */
  rest: number[]
}

/** Divides the characters of a font. */
export function divide(characters: readonly number[], wanted: Characters): Pieces {
  const scripts = new Set<string>()
  const first = new Set<number>()
  for (const character of characters) {
    const text = textOf(character)
    if (!wanted.has(character) || INVISIBLE.test(text)) continue
    first.add(character)
    if (!INDEPENDENT.test(text)) scripts.add(SCRIPTS.find(({ own }) => own.test(text))?.name ?? OTHER)
  }
  // Accents alone are of no use.
  if ([...first].every((character) => ACCENT.test(textOf(character)))) {
    return { first: [], rest: [...characters] }
  }
  const complex = SCRIPTS.filter(({ name }) => scripts.has(name))
  for (const character of characters) {
    const text = textOf(character)
    const belongs =
      INVISIBLE.test(text) ||
      complex.some(({ shared }) => shared.test(text)) ||
      (scripts.has(OTHER) && !INDEPENDENT.test(text) && !SCRIPTS.some(({ own }) => own.test(text)))
    if (belongs) first.add(character)
  }
  // With `z` and `◌́` in the first file, browsers would build `ź` themselves, and never look for the real one.
  const complete = characters.filter((character) => canBeBuilt(character, (part) => first.has(part)))
  for (const character of complete) first.add(character)
  return {
    first: characters.filter((character) => first.has(character)),
    rest: characters.filter((character) => !first.has(character)),
  }
}

/**
 * Accents that `unicode-range` needs in addition. Text can contain `ñ` as `n` and `◌̃`. When `n` is in
 * another file, browsers only find the `ñ` of this one if its range has the accent.
 */
export function looseAccents(characters: readonly number[]): number[] {
  const own = new Set(characters)
  const found = new Set<number>()
  for (const character of characters) {
    const [base = '', ...parts] = textOf(character).normalize('NFD')
    if (parts.length === 0 || own.has(base.codePointAt(0)!)) continue
    for (const part of parts) if (ACCENT.test(part)) found.add(part.codePointAt(0)!)
  }
  return [...found].filter((accent) => !own.has(accent))
}

/**
 * Accents that the file of a piece needs, but not its `unicode-range`. Safari looks for the accent of `n`
 * and `◌̃` in the file that has the `n`, and does not check the range. Chrome does check it. With the accent
 * in the range, it would build `ñ` from both, and never load the real one.
 */
export function hiddenAccents(piece: readonly number[], font: readonly number[]): number[] {
  const own = new Set(piece)
  if (!piece.some((character) => /\p{L}/u.test(textOf(character)))) return []
  return font.filter((character) => !own.has(character) && ACCENT.test(textOf(character)))
}

/** Two files need a second request sometimes, so the first one has to be clearly smaller. */
export const isWorthIt = (first: number, whole: number): boolean =>
  first <= whole * 0.9 && whole - first >= 2048
