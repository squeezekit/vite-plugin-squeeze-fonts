/**
 * What the `squeezekit` command needs from this package. It can change in every version, so do
 * not use it in a project.
 */
import { firstCharacters } from './characters.ts'
import { openFont, subset, toWoff2 } from './font.ts'
import { ligaturesOf, namedShare } from './ligatures.ts'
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
  // Letters write the names of all icons, so none of them can go.
  if (font.colored || namedShare(ligaturesOf(font)) >= 0.9) return { bytes: Math.min(whole, input.length) }
  const { first } = divide(font.characters, firstCharacters({ text, languages, keep: [] }))
  if (first.length === 0) return { bytes: Math.min(whole, input.length) }
  const { length } = await toWoff2(subset(font, [...first, ...hiddenAccents(first, font.characters)]))
  return { bytes: Math.min(isWorthIt(length, whole) ? length : whole, input.length) }
}
