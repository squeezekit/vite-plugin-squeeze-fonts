import { LANGUAGES } from './data/languages.ts'
import { inRanges, parseRanges, type Range } from './ranges.ts'

/** Every first file has these. Almost every site needs them, and they are cheap. */
const BASIC = Array.from({ length: 95 }, (_, i) => String.fromCodePoint(32 + i)).join('') + '\u00a0–—‘’“”…•'

/** A set of characters. Ranges stay ranges, because some have a million entries. */
export class Characters {
  readonly #single = new Set<number>()
  readonly #ranges: Range[] = []

  add(text: string): this {
    for (const char of text) this.#single.add(char.codePointAt(0)!)
    return this
  }

  addRanges(ranges: readonly Range[]): this {
    this.#ranges.push(...ranges)
    return this
  }

  /** Adds a value of the `keep` option. */
  addKept(value: string): this {
    const kept = parseKeep(value)
    if (kept && 'text' in kept) this.add(kept.text)
    else if (kept) this.addRanges(kept.ranges)
    return this
  }

  has(character: number): boolean {
    return this.#single.has(character) || inRanges(this.#ranges, character)
  }

  /** The same text for the same characters, no matter in which order they were found. */
  toString(): string {
    const single = [...this.#single].toSorted((a, b) => a - b)
    const ranges = this.#ranges.toSorted((a, b) => a[0] - b[0] || a[1] - b[1])
    return `${String.fromCodePoint(...single)}|${ranges.join()}`
  }
}

/** Finds the list for `tr-TR` under `tr`. Returns nothing for a language that Unicode does not describe. */
export function findLanguage(code: string): string | undefined {
  const parts = code.replaceAll('_', '-').split('-')
  const [language = '', ...rest] = parts
  // `zh-hant-TW` is written as `zh-Hant-TW`.
  const name = [
    language.toLowerCase(),
    ...rest.map((part) =>
      part.length === 4 ? part[0]!.toUpperCase() + part.slice(1).toLowerCase() : part.toUpperCase(),
    ),
  ]
  for (; name.length > 0; name.pop()) if (Object.hasOwn(LANGUAGES, name.join('-'))) return name.join('-')
  return undefined
}

/** Text in both cases, because CSS can change it with `text-transform`. */
function bothCases(text: string, languages: readonly string[]): string {
  let result = text + text.toLowerCase() + text.toUpperCase()
  // Turkish writes the capital of `i` as `İ`, and has a small `ı`.
  for (const language of languages)
    result += text.toLocaleLowerCase(language) + text.toLocaleUpperCase(language)
  return result
}

/** Reads the `keep` option: characters, or ranges such as `U+0400-04FF`. */
export function parseKeep(value: string): { text: string } | { ranges: Range[] } | undefined {
  if (!/^\s*u\+[\da-f?]/i.test(value)) return { text: value }
  const ranges = parseRanges(value)
  return ranges && { ranges }
}

/** The characters in the `keep` option, as a test. */
export function keptCharacters(keep: readonly string[]): (character: number) => boolean {
  const kept = new Characters()
  for (const value of keep) kept.addKept(value)
  return (character) => kept.has(character)
}

export interface CharacterSettings {
  /** Characters from the files of the project. */
  text: string
  languages: readonly string[]
  keep: readonly string[]
}

/** Everything that has to be in the first file of a font. */
export function firstCharacters({ text, languages, keep }: CharacterSettings): Characters {
  const known = languages.map(findLanguage).filter((language) => language !== undefined)
  // Text can contain a letter and its accent as two characters. Fonts have them as one.
  const composed = text + text.normalize('NFC')
  const result = new Characters().add(BASIC).add(bothCases(composed, known))
  for (const language of known) result.add(LANGUAGES[language]!)
  for (const value of keep) result.addKept(value)
  return result
}
