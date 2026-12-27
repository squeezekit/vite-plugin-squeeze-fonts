// Writes src/data/languages.ts from the Unicode CLDR: `node scripts/languages.mjs`
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const folder = (name) => path.dirname(require.resolve(`${name}/package.json`))
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))

const misc = path.join(folder('cldr-misc-full'), 'main')
const numbers = path.join(folder('cldr-numbers-full'), 'main')
const supplemental = path.join(folder('cldr-core'), 'supplemental')
const { likelySubtags } = read(path.join(supplemental, 'likelySubtags.json')).supplemental
const { region: currencies } = read(path.join(supplemental, 'currencyData.json')).supplemental.currencyData

/** Letters that people use every day, but that CLDR lists together with foreign ones. */
const EXTRA = { tr: 'âîû' }

/** Chinese characters and Korean syllables are too many for a file that every visitor loads. */
const TOO_MANY = /[\p{Script=Han}\p{Script=Hangul}]/u
const isAscii = (char) => char <= '\u007f'

/** Reads a set such as `[a b {ch} \- à-å]`. */
function characters(set) {
  const result = []
  const tokens = Array.from(set.slice(1, -1).matchAll(/\\u([\da-f]{4})|\\?(.)/gsu), ([text, hex, char]) => ({
    char: hex ? String.fromCharCode(Number.parseInt(hex, 16)) : char,
    escaped: text.startsWith('\\'),
  }))
  for (let i = 0; i < tokens.length; i++) {
    const { char, escaped } = tokens[i]
    if (!escaped && (char === ' ' || char === '{' || char === '}')) continue
    const next = tokens[i + 1]
    const last = tokens[i + 2]
    if (next?.char === '-' && !next.escaped && last && last.char !== ' ') {
      for (let code = char.codePointAt(0); code <= last.char.codePointAt(0); code++)
        result.push(String.fromCodePoint(code))
      i += 2
    } else result.push(char)
  }
  return result
}

/** The symbol of the money that people who speak the language most likely use. */
function currencySymbol(locale, language) {
  const [, , region] = (likelySubtags[locale] ?? likelySubtags[language] ?? '').split('-')
  const current = currencies[locale.split('-').find((part) => /^[A-Z]{2}$/.test(part)) ?? region]?.find(
    (entry) => {
      const [{ _to, _tender }] = Object.values(entry)
      return !_to && _tender !== 'false'
    },
  )
  const code = current && Object.keys(current)[0]
  if (!code) return ''
  try {
    const data = read(path.join(numbers, locale, 'currencies.json')).main[locale].numbers.currencies[code]
    return data?.['symbol-alt-narrow'] ?? data?.symbol ?? ''
  } catch {
    return ''
  }
}

const lists = {}
for (const locale of readdirSync(misc).toSorted((a, b) => a.length - b.length || (a < b ? -1 : 1))) {
  const { characters: data } = read(path.join(misc, locale, 'characters.json')).main[locale]
  const [language] = locale.split('-')
  const letters = [data.exemplarCharacters, data.index, data.punctuation, data.numbers].flatMap((set) =>
    set ? characters(set) : [],
  )
  const text = [...letters, EXTRA[language] ?? '', currencySymbol(locale, language)].join('').normalize('NFC')
  const both = text + text.toLocaleLowerCase(locale) + text.toLocaleUpperCase(locale)
  const list = [...new Set(both)]
    .filter((char) => !isAscii(char) && !TOO_MANY.test(char))
    .toSorted((a, b) => a.codePointAt(0) - b.codePointAt(0))
    .join('')
  // `de-AT` is only listed when it needs something that `de` does not have.
  const parent = lists[locale.split('-').slice(0, -1).join('-')]
  if (parent !== list) lists[locale] = list
}

/** Combining characters would stick to their neighbors in an editor. */
const literal = (text) =>
  `'${Array.from(text, (char) =>
    /[\p{L}\p{N}\p{P}\p{S}]/u.test(char) && char !== "'" && char !== '\\'
      ? char
      : `\\u{${char.codePointAt(0).toString(16)}}`,
  ).join('')}'`

const { version } = require('cldr-core/package.json')
writeFileSync(
  path.join(import.meta.dirname, '../src/data/languages.ts'),
  `// Created by scripts/languages.mjs from the Unicode CLDR ${version}. Do not edit it.
// CLDR data files: Copyright © 1991-present Unicode, Inc. License: https://www.unicode.org/license.txt

/** The characters of a language that are not a part of ASCII, in both cases. */
export const LANGUAGES: Readonly<Record<string, string>> = {
${Object.entries(lists)
  .toSorted(([a], [b]) => (a < b ? -1 : 1))
  .map(([locale, list]) => `  ${/^[a-z]+$/.test(locale) ? locale : `'${locale}'`}: ${literal(list)},`)
  .join('\n')}
}
`,
)
console.log(`${Object.keys(lists).length} languages. Turkish: ${lists.tr}`)
