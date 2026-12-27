import { Messages, count, formatBytes, suggest, type ReportLevel } from '@squeezekit/core'
import type { Logger } from 'vite'
import { NAME } from './options.ts'

interface Entry {
  before: number
  first: number
  rest: number
}

const listOf = (names: string[]): string =>
  names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '')

/** Collects what happened during a build and prints it once at the end. */
export class Report extends Messages {
  readonly #fonts = new Map<string, Entry>()
  readonly #notes = new Map<string, string>()

  constructor(root: string, logger: Pick<Logger, 'info' | 'warn'>, level: ReportLevel) {
    super(NAME, root, logger, level)
  }

  /** Fonts from packages are listed by the name of the package. */
  override relative(file: string): string {
    const [, name] = /.*[\\/]node_modules[\\/](.+)$/.exec(file) ?? []
    return name?.replaceAll('\\', '/') ?? super.relative(file)
  }

  /** `first` is what every visitor loads, and `rest` only comes with rare characters. */
  optimized(file: string, entry: Entry): void {
    this.#fonts.set(this.relative(file), entry)
  }

  /** Something that the author can improve. */
  note(key: string, text: string): void {
    this.#notes.set(key, text)
  }

  /** The original is loaded as well, because something else than CSS refers to it. */
  alsoUsed(file: string, by: string[]): void {
    this.note(
      file,
      `${this.relative(file)} is also used by ${listOf(by)}, which still loads the original file.`,
    )
  }

  /** Characters that `characters: 'used'` removed, although the output contains them. */
  removed(families: string[], characters: string[]): void {
    const shown = characters.slice(0, 20).join(' ')
    const more = characters.length > 20 ? ` and ${characters.length - 20} more` : ''
    this.warn(
      `The output contains characters that are not in the fonts any more: ${shown}${more} (${listOf(families)}). ` +
        'If visitors can see them, add them to "keep" or use characters: "split".',
    )
  }

  unknownFamily(name: string, known: string[]): void {
    this.warn(
      `"families" has settings for "${name}", but no font has this name.${known.length > 0 ? suggest(name, known) : ''}`,
    )
  }

  print(): void {
    if (this.level !== false && this.#fonts.size + this.reasons.size > 0) {
      const entries = [...this.#fonts].toSorted(([a], [b]) => (a < b ? -1 : 1))
      const lines: string[] = []
      const sum = (key: keyof Entry): number => entries.reduce((total, [, entry]) => total + entry[key], 0)
      if (entries.length > 0) {
        const [before, first, rest] = [sum('before'), sum('first'), sum('rest')]
        const saved = Math.round((1 - first / before) * 100)
        const { created, cached } = this.counts
        lines.push(
          `${count(entries.length, 'font')}, ${formatBytes(before)} -> ${formatBytes(first)} (-${saved}%)` +
            `${rest > 0 ? `, and ${formatBytes(rest)} that only load with rare characters` : ''}, ` +
            `${created} created, ${cached} from cache`,
        )
      } else lines.push('no fonts optimized')
      if (this.level === 'verbose') {
        for (const [file, { before, first, rest }] of entries) {
          const more = rest > 0 ? ` + ${formatBytes(rest)}` : ''
          lines.push(`  ${file}  ${formatBytes(before)} -> ${formatBytes(first)}${more}`)
        }
        for (const [where, reason] of this.reasons) lines.push(`  skipped ${where}: ${reason}`)
      }
      for (const note of this.#notes.values()) lines.push(`  ${note}`)
      if (entries.length > 0 || this.level === 'verbose') this.info(lines.join('\n'))
    }
    this.#fonts.clear()
    this.#notes.clear()
    this.clear()
  }
}
