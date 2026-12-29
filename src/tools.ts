/**
 * What the `squeezekit` command needs from this package. It can change in every version, so do
 * not use it in a project.
 */
import { firstCharacters } from './characters.ts'
import { STYLES, divideEmoji, glyphsOf, isEmojiFont } from './emoji.ts'
import { charactersWithStyle, openFont, subset, toWoff2, type Font } from './font.ts'
import { ligaturesOf, namedShare, sequencesOf } from './ligatures.ts'
import { divide, hiddenAccents, isWorthIt } from './pieces.ts'

export interface TriedFont {
  /** What a page loads first. */
  bytes: number
  /** Why the font has to stay as it is. */
  reason?: string
}

/** Makes a font as small as `characters: 'split'` does, for one page with some text. */
export async function tryFont(input: Buffer, text: string, languages: string[]): Promise<TriedFont> {
  const font = await openFont(input)
  if (font.locked) return { bytes: input.length, reason: font.locked }
  const whole = input.toString('latin1', 0, 4) === 'wOF2' ? input.length : (await toWoff2(font.data)).length
  const stays = { bytes: Math.min(whole, input.length) }
  // Letters write the names of all icons, so none of them can go.
  if (namedShare(ligaturesOf(font)) >= 0.9) return stays
  const { first } = divide(font.characters, firstCharacters({ text, languages, keep: [] }))
  let small: Uint8Array | undefined
  try {
    if (isEmojiFont(font.characters)) small = firstEmoji(font, first, whole)
    else if (first.length > 0) small = subset(font, [...first, ...hiddenAccents(first, font.characters)])
  } catch (error) {
    // Builds also leave such a font as it is.
    if (!font.colored) throw error
  }
  if (!small) return stays
  const { length } = await toWoff2(small)
  return { bytes: Math.min(isWorthIt(length, whole) ? length : whole, input.length) }
}

function firstEmoji(font: Font, wanted: number[], bytes: number): Uint8Array | undefined {
  const sequences = sequencesOf(font)
  if (!sequences) return undefined
  const styled = charactersWithStyle(font, STYLES)
  const { characters } = font
  const { first } = divideEmoji({ characters, sequences, available: characters, wanted, styled, bytes })
  const glyphs = first.isExact ? glyphsOf(font, sequences, first) : undefined
  return subset(font, [...first.characters, ...first.hidden], [], glyphs)
}
