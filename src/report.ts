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

function alsoCopied(files: Map<string, number>): string {
  const total = [...files.values()].reduce((sum, bytes) => sum + bytes, 0)
  return (
    `The app also contains the originals of fonts in the public folder (${formatBytes(total)}): ` +
    `${listOf([...files.keys()].toSorted())}. ` +
    'Vite copies that folder as it is. Move the fonts next to your code to leave the originals out.'
  )
}

/** Collects what happened during a build and prints it once at the end. */
export class Report extends Messages {
  readonly #fonts = new Map<string, Entry>()
  readonly #notes = new Map<string, string>()
  readonly #copied = new Map<string, number>()
  /** The fonts that pages load early, by page. */
  readonly #preloads = new Map<string, string[]>()
  /** Pages that load no font early, by the reason. */
  readonly #without = new Map<string, string[]>()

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

  /** What the option `preload` did for a page. */
  preloaded(page: string, fonts: string[], reason: string | undefined): void {
    if (fonts.length > 0) this.#preloads.set(page, fonts)
    if (reason) this.#without.set(reason, [...(this.#without.get(reason) ?? []), page])
  }

  withoutPages(): void {
    this.warn(
      '"preload" adds links to the HTML files of a build, but this build has none. ' +
        'If a framework writes the HTML, use its own way to preload fonts.',
    )
  }

  /** An original that is a part of an app, although no stylesheet uses it any more. */
  copied(file: string, bytes: number): void {
    this.#copied.set(this.relative(file), bytes)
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

  #preloadLines(): string[] {
    const lines: string[] = []
    const links = [...this.#preloads.values()].reduce((sum, fonts) => sum + fonts.length, 0)
    if (links > 0) lines.push(`  ${count(links, 'preload link')} in ${count(this.#preloads.size, 'page')}`)
    if (this.level === 'verbose') {
      for (const [page, fonts] of this.#preloads) lines.push(`  ${page} preloads ${fonts.join(', ')}`)
    }
    for (const [reason, pages] of this.#without) {
      lines.push(`  no preload link in ${listOf(pages)}: ${reason}`)
    }
    return lines
  }

  print(): void {
    const preloads = this.level === false ? [] : this.#preloadLines()
    if (this.level !== false && this.#copied.size > 0) this.warn(alsoCopied(this.#copied))
    if (this.level !== false && this.#fonts.size + this.reasons.size + preloads.length > 0) {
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
      lines.push(...preloads)
      if (entries.length + preloads.length > 0 || this.level === 'verbose') this.info(lines.join('\n'))
    }
    this.#fonts.clear()
    this.#notes.clear()
    this.#copied.clear()
    this.#preloads.clear()
    this.#without.clear()
    this.clear()
  }
}
