import type { Font } from './font.ts'
import { ligaturesOf, type Sequence, type Sequences } from './ligatures.ts'
import { isInvisible } from './pieces.ts'

const JOINER = 0x200d
/** Ask for the drawing of a character in black, or with colors. */
export const STYLES: readonly number[] = [0xfe0e, 0xfe0f]
const KEYCAP = 0x20e3

const isEmoji = (character: number): boolean =>
  character > 0x7f && /[\p{Emoji}\u20e3]/u.test(String.fromCodePoint(character))
/** Digits, `#` and `*` are in fonts with emoji, because `1`, `U+FE0F` and `U+20E3` are a key. */
const isKey = (character: number): boolean => /[\d#*]/.test(String.fromCodePoint(character))
const isTone = (character: number): boolean => character >= 0x1f3fb && character <= 0x1f3ff
const isFlagLetter = (character: number): boolean => character >= 0x1f1e6 && character <= 0x1f1ff
/** These only have a meaning together with others. */
const isGlue = (character: number): boolean =>
  character === JOINER || character === KEYCAP || STYLES.includes(character)

/**
 * Emoji that people use often, without those that belong to a larger group. They share a file, so that a page
 * with ten of them does not load ten files. The list only changes how much a page loads, never what it shows.
 */
const USUAL = new Set(
  Array.from(
    '😂🤣😭😘🥰😍😊🎉😁💕🥺😅☺😆🤗😉🎂🤔😳🥳😎💜😔✨💖👀😋😏😢💗😩💯🌹💞🎈💙😃😡💐😜🙈😄🤤🤪❣😀💀💔😌💓🤩🙃😬😱😴🤭😐🌞😒😇🌸😈🎶🎊🥵😞💚☀🖤💰😚👑🎁💥☹😑🥴💩✅🤮😤🤢🌟❗😥💛😝😫😲‼🔴🌻🤯🤬😕⚡☕🍀💦⭐🦋🤨🌺😹🌷💝💤😓💘🍻😟😣🧐😠🤠😻🌙😛🙊📌📍📷📸📞📱📧📅📈🔗🔒🔑🔔⚠❌✔➡⬇🆕🐛📝📦🏆🥇🎯💡⏰🎵🍕🎨🔴🟢🟡',
    (emoji) => emoji.codePointAt(0)!,
  ),
)

/** True for a font whose characters are mostly emoji. Fonts for text have a few of them as well, such as `©`. */
export function isEmojiFont(characters: readonly number[]): boolean {
  const visible = characters.filter((character) => !isInvisible(character) && !isKey(character))
  return visible.filter(isEmoji).length * 2 > visible.length
}

/** Characters of one file. */
export interface EmojiPiece {
  /** What browsers load the file for. */
  characters: number[]
  /** What the file needs besides these, but must not have in its `unicode-range`. */
  hidden: number[]
  /** Emoji of several characters that the file has to show. */
  sequences: number[][]
  /** True when the characters could write many others, and the file must not have these. */
  isExact: boolean
}

export interface DividedEmoji {
  first: EmojiPiece
  /** In the order of their rules. Browsers prefer the last rule, and then the first file. */
  others: EmojiPiece[]
}

const byNumber = (a: number, b: number): number => a - b
const sorted = (characters: Iterable<number>): number[] => [...new Set(characters)].toSorted(byNumber)

/** What a font has for the emoji that begin with a character. */
class Families {
  readonly #all = new Map<number, Sequence[]>()
  readonly #neighbors = new Map<number, Set<number>>()
  readonly #parts = new Set<number>()

  constructor({ all, neighbors }: Sequences) {
    for (const sequence of all) {
      const [first, ...others] = sequence.characters as [number, ...number[]]
      for (const other of others) this.#parts.add(other)
      const known = this.#all.get(first)
      if (known) known.push(sequence)
      else this.#all.set(first, [sequence])
    }
    for (const group of neighbors) {
      for (const character of group) {
        // An invisible one, such as a letter of a region, does not begin an emoji.
        if (isInvisible(character)) continue
        const known = this.#neighbors.get(character) ?? new Set()
        this.#neighbors.set(character, known)
        for (const other of group) {
          known.add(other)
          this.#parts.add(other)
        }
      }
    }
  }

  of(character: number): readonly Sequence[] {
    return this.#all.get(character) ?? []
  }

  /** Whether an emoji that begins with another character needs this one. */
  isPart(character: number): boolean {
    return this.#parts.has(character)
  }

  /** All characters that can stand in an emoji that begins with one of these. */
  partsOf(characters: Iterable<number>): Set<number> {
    const parts = new Set<number>()
    for (const character of characters) {
      for (const sequence of this.of(character)) for (const part of sequence.characters) parts.add(part)
      for (const other of this.#neighbors.get(character) ?? []) parts.add(other)
    }
    return parts
  }
}

export interface EmojiRequest {
  /** All characters of the font. */
  characters: readonly number[]
  sequences: Sequences
  /** The characters that `unicode-range` allows. */
  available: readonly number[]
  /** The text that the site needs right away. */
  wanted: readonly number[]
  /** Characters for which the font knows a style, although `STYLES` have no glyph. */
  styled: readonly number[]
  /** The size of the whole font as WOFF2. */
  bytes: number
}

/** Aims for files of this size. Smaller ones do not get their own request. */
const FILE_SIZE = 80_000
const SMALLEST = 16_000

/**
 * Divides a font with emoji. An emoji can consist of up to ten characters, and browsers need all of them in one
 * file. They do not agree on which one they take:
 *
 * - Safari takes the last rule whose range has the first character. That file has to have everything that begins
 *   with it, no matter what its range says.
 * - Chrome takes the last rule whose range has all characters. On the way there, it loads each file whose range
 *   has one of them.
 *
 * So a file contains whole families, such as a person with all skin colors and jobs. Characters that many
 * families share, such as the joiner, are only in the ranges of a few files, and small files come first.
 */
export function divideEmoji(request: EmojiRequest): DividedEmoji {
  const { sequences, available, wanted, styled, bytes } = request
  const families = new Families(sequences)
  const allowed = new Set(available)
  const groupOf = groupsOf(families)

  const amountIn = (characters: readonly number[]): number =>
    characters.reduce((sum, character) => sum + 1 + families.of(character).length, 0)
  const total = amountIn(request.characters)
  const sizeOf = (characters: readonly number[]): number => (bytes * amountIn(characters)) / total

  // A list of all emoji, such as the data of a picker, does not mean that a page shows them at once.
  const isTooMuch = sizeOf(wanted) * 3 > sizeOf(available)
  const needed = new Set(isTooMuch ? wanted.filter((character) => !isEmoji(character)) : wanted)
  // Someone who writes digits can also write keys.
  if (allowed.has(KEYCAP) && [...needed].some((character) => families.partsOf([character]).has(KEYCAP)))
    needed.add(KEYCAP)
  // Without `U+FE0F`, Safari looks for `❤`, the joiner and `🔥` on their own. The first file with a joiner has
  // to have the others as well, or a burning heart falls apart.
  if (needed.has(JOINER)) {
    for (const character of available) {
      if (character > 0xffff || groupOf(character) !== 'joined') continue
      const parts = families.partsOf([character])
      if (parts.has(JOINER)) for (const part of [character, ...parts]) if (allowed.has(part)) needed.add(part)
    }
  }

  const pieceOf = (own: readonly number[], withParts: boolean): EmojiPiece => {
    const others = families.partsOf(own)
    const characters = sorted([...own, ...(withParts ? [...others].filter((part) => allowed.has(part)) : [])])
    const has = new Set(characters)
    // Many people write `U+FE0F` after each emoji. Safari shows its own ones when a file does not know it at all.
    const example = styled.some((character) => has.has(character)) ? [] : styled.slice(0, 1)
    return {
      characters,
      hidden: sorted([...others, ...STYLES, ...example]).filter((character) => !has.has(character)),
      sequences: own.flatMap((character) => families.of(character).map((sequence) => sequence.characters)),
      isExact: false,
    }
  }

  const groups: Record<Group, number[]> = {
    joined: [],
    usual: [],
    others: [],
    flags: [],
    toned: [],
    people: [],
  }
  for (const character of available) {
    if (isGlue(character) || isInvisible(character)) continue
    // The first file has everything that begins with it, and nothing else needs it.
    const isDone =
      needed.has(character) &&
      !families.isPart(character) &&
      [...families.partsOf([character])].every((part) => needed.has(part) || !allowed.has(part))
    if (!isDone) groups[groupOf(character)].push(character)
  }
  const files = join(groups, sizeOf).map((own) => pieceOf(own, true))

  let first = pieceOf(sorted(needed), false)
  if (first.characters.every(isInvisible)) {
    const { characters, ...other } = files.shift() ?? first
    first = { ...other, characters: sorted([...characters, ...first.characters]) }
  } else {
    // The parts of one family would write many others, such as all jobs of a man for those of a woman.
    first.isExact = families.partsOf(first.characters).size > 0
  }
  return { first, others: files.toReversed() }
}

/** The glyphs of a file that must not have everything that its characters could write. */
export function glyphsOf(font: Font, sequences: Sequences, piece: EmojiPiece): number[] {
  const { glyphs } = ligaturesOf(font)
  const list = [...piece.characters, ...piece.hidden].flatMap((character) => glyphs.get(character) ?? [])
  const wanted = new Set(piece.sequences.map((characters) => characters.join()))
  for (const { characters, glyphs: own } of sequences.all)
    if (wanted.has(characters.join())) list.push(...own)
  return sorted(sequences.withVariants(list))
}

type Group = 'joined' | 'usual' | 'others' | 'flags' | 'toned' | 'people'

/** Above this, a family has a file with others like it, so that a heart does not load all jobs. */
const LARGE = 12

function groupsOf(families: Families): (character: number) => Group {
  const isLarge = (character: number): boolean => {
    const own = families.of(character)
    return (
      own.length > LARGE || own.some(({ characters }) => characters.length > 2 && characters.some(isTone))
    )
  }
  return (character) => {
    if (isFlagLetter(character)) return 'flags'
    if (isTone(character)) return 'toned'
    const own = families.of(character)
    if (own.length === 0) {
      if (families.isPart(character)) return 'joined'
      return USUAL.has(character) ? 'usual' : 'others'
    }
    if (isLarge(character)) return 'people'
    if (own.every(({ characters }) => characters.slice(1).every(isTone))) return 'toned'
    // The parts of joined emoji are in the ranges of the first files, so they cannot have large families.
    const others = [...families.partsOf([character])].filter((part) => part !== character)
    return others.some((part) => isTone(part) || isFlagLetter(part) || families.of(part).length > 0)
      ? 'people'
      : 'joined'
  }
}

/** Makes lists of a good size. Their order is the one in which browsers look. */
function join(
  groups: Record<Group, number[]>,
  sizeOf: (characters: readonly number[]) => number,
): number[][] {
  const { joined, usual, others, flags, toned, people } = groups
  const slices = Math.max(1, Math.round(sizeOf(others) / FILE_SIZE))
  const length = Math.ceil(others.length / slices)
  const files: number[][] = []
  let waiting: number[] = []
  for (const list of [
    joined,
    usual,
    ...Array.from({ length: slices }, (_, i) => others.slice(i * length, (i + 1) * length)),
    flags,
    toned,
    people,
  ]) {
    waiting = [...waiting, ...list]
    // A small list joins the next one. In the other direction, a character could win over its own family.
    if (waiting.length === 0 || sizeOf(waiting) < SMALLEST) continue
    files.push(waiting)
    waiting = []
  }
  if (waiting.length > 0) files.push([...(files.pop() ?? []), ...waiting])
  return files
}
