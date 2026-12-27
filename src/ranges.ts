/** Code points from the first to the last one, both included. */
export type Range = readonly [first: number, last: number]

const LAST = 0x10ffff

/** Reads the value of `unicode-range`. Returns nothing when a part of it makes no sense. */
export function parseRanges(value: string): Range[] | undefined {
  const ranges: Range[] = []
  for (const part of value.split(',')) {
    const match = /^\s*u\+([\da-f]{0,6})(\?{0,6})(?:-([\da-f]{1,6}))?\s*$/i.exec(part)
    if (!match) return undefined
    const [, digits = '', wild = '', end] = match
    if (!digits && !wild) return undefined
    if (wild && end) return undefined
    const first = Number.parseInt(digits + wild.replaceAll('?', '0'), 16)
    const last = Number.parseInt(end ?? digits + wild.replaceAll('?', 'f'), 16)
    if (first > last || last > LAST) return undefined
    ranges.push([first, last])
  }
  return ranges
}

export const inRanges = (ranges: readonly Range[], character: number): boolean =>
  ranges.some(([first, last]) => character >= first && character <= last)

const hex = (character: number): string => character.toString(16).toUpperCase()

/**
 * Writes sorted characters as a `unicode-range`. Gaps may only be closed where `free` allows
 * it, and only the smallest ones, when there would be more than `limit` ranges.
 */
export function formatRanges(
  characters: Iterable<number>,
  free: (first: number, last: number) => boolean = () => false,
  limit = 200,
): string {
  let ranges: [number, number][] = []
  for (const character of characters) {
    const current = ranges.at(-1)
    if (current && character === current[1] + 1) current[1] = character
    else ranges.push([character, character])
  }
  if (ranges.length > limit) {
    const gaps = ranges
      .slice(1)
      .map(([first], i) => ({ first, size: first - ranges[i]![1] - 1, end: ranges[i]![1] }))
      .filter(({ first, end }) => free(end + 1, first - 1))
      .toSorted((a, b) => a.size - b.size || a.first - b.first)
      .slice(0, ranges.length - limit)
    const closed = new Set(gaps.map(({ first }) => first))
    const merged: [number, number][] = []
    for (const range of ranges) {
      if (closed.has(range[0])) merged.at(-1)![1] = range[1]
      else merged.push(range)
    }
    ranges = merged
  }
  return ranges.map(([first, last]) => `U+${hex(first)}${last > first ? `-${hex(last)}` : ''}`).join(',')
}
