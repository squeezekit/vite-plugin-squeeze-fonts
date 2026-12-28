import { Messages, count, formatBytes, suggest, type ReportLevel } from '@squeezekit/core'
import type { Logger } from 'vite'
import type { IconCount } from './context.ts'
import { isPrivate } from './icons.ts'
import { NAME } from './options.ts'

interface Entry {
  before: number
  first: number
  rest: number
}

const listOf = (names: string[]): string =>
  names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '')

const iconCount = ({ kept, total }: IconCount): string =>
  `${kept.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} icons`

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
  /** The icons in the first file of each icon font. */
  readonly #icons = new Map<string, IconCount & { before: number; first: number }>()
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

  /** One file can have several rules, and some only use a part of it. The largest part counts. */
  icons(file: string, icons: IconCount, before: number, first: number): void {
    for (const start of icons.removed ? icons.open : []) {
      this.note(
        `open ${start}`,
        `Your files put names of icons together, such as "${start}…". The build keeps those whose other half ` +
          'it finds, and all in "keepIcons".',
      )
    }
    const name = this.relative(file)
    const known = this.#icons.get(name)
    if (!known || known.kept < icons.kept) this.#icons.set(name, { ...icons, before, first })
  }

  /** A font whose icons browsers can only load together. Small ones are not worth a line. */
  canRemoveIcons(file: string, icons: number, bytes: number): void {
    if (bytes < 50_000) return
    this.note(
      `icons ${file}`,
      `${this.relative(file)} has ${icons.toLocaleString('en-US')} icons, and pages load all of them ` +
        `(${formatBytes(bytes)}). With icons: 'used', only those stay whose names are in your files.`,
    )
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
    const nameOf = (character: string): string => {
      const code = character.codePointAt(0)!
      return isPrivate(code) ? `U+${code.toString(16).toUpperCase()}` : character
    }
    const shown = characters.slice(0, 20).map(nameOf).join(' ')
    const more = characters.length > 20 ? ` and ${characters.length - 20} more` : ''
    this.warn(
      `The output contains characters that are not in the fonts any more: ${shown}${more} (${listOf(families)}). ` +
        'If visitors can see them, add them to "keep" or use characters: "split".',
    )
  }

  /** Icons that the finished site names, but that are not in the first file. */
  missingIcons(family: string, names: string[], removed: boolean): void {
    const icons = `${count(names.length, 'icon')} of "${family}" (${listOf(names)})`
    if (removed) {
      this.warn(
        `The output names ${icons}, but the font does not have ${names.length === 1 ? 'it' : 'them'} any more. ` +
          'Add the names to "keepIcons", or the folder of the package that uses them to "content".',
      )
    } else {
      this.note(
        `icons ${family}`,
        `The output names ${icons} from outside of your files, so pages load the second file for ` +
          `${names.length === 1 ? 'it' : 'them'}. "keepIcons" puts icons into the first one.`,
      )
    }
  }

  unknownIcon(name: string, known: string[]): void {
    const hint = suggest(name, known)
    this.warn(
      `"keepIcons" has "${name}", but no font has an icon with this name.${hint.includes('Did you mean') ? hint : ''}`,
    )
  }

  unknownFamily(name: string, known: string[]): void {
    this.warn(
      `"families" has settings for "${name}", but no font has this name.${known.length > 0 ? suggest(name, known) : ''}`,
    )
  }

  /** Removed icons are always worth a line, so that nobody wonders where they are. */
  #iconLines(): string[] {
    return [...this.#icons]
      .filter(([, { removed }]) => removed)
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([file, icons]) => {
        const { before, first } = icons
        return `  ${file}  ${formatBytes(before)} -> ${formatBytes(first)}, ${iconCount(icons)}`
      })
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
    if (
      this.level !== false &&
      this.#fonts.size + this.reasons.size + preloads.length + this.#notes.size > 0
    ) {
      const entries = [...this.#fonts].toSorted(([a], [b]) => (a < b ? -1 : 1))
      const lines: string[] = []
      const sum = (key: keyof Entry): number => entries.reduce((total, [, entry]) => total + entry[key], 0)
      if (entries.length > 0) {
        const [before, first, rest] = [sum('before'), sum('first'), sum('rest')]
        const saved = Math.round((1 - first / before) * 100)
        const { created, cached } = this.counts
        lines.push(
          `${count(entries.length, 'font')}, ${formatBytes(before)} -> ${formatBytes(first)} (-${saved}%)` +
            `${rest > 0 ? `, and ${formatBytes(rest)} that only load with rare characters${this.#icons.size > 0 ? ' or icons' : ''}` : ''}, ` +
            `${created} created, ${cached} from cache`,
        )
      } else lines.push('no fonts optimized')
      if (this.level === 'verbose') {
        for (const [file, { before, first, rest }] of entries) {
          const icons = this.#icons.get(file)
          const more = (rest > 0 ? ` + ${formatBytes(rest)}` : '') + (icons ? `, ${iconCount(icons)}` : '')
          lines.push(`  ${file}  ${formatBytes(before)} -> ${formatBytes(first)}${more}`)
          if (icons?.names.length) lines.push(`    ${icons.names.join(', ')}`)
        }
        for (const [where, reason] of this.reasons) lines.push(`  skipped ${where}: ${reason}`)
      }
      if (this.level === 'summary') lines.push(...this.#iconLines())
      for (const note of this.#notes.values()) lines.push(`  ${note}`)
      lines.push(...preloads)
      if (entries.length + preloads.length + this.#notes.size > 0 || this.level === 'verbose')
        this.info(lines.join('\n'))
    }
    this.#fonts.clear()
    this.#notes.clear()
    this.#icons.clear()
    this.#copied.clear()
    this.#preloads.clear()
    this.#without.clear()
    this.clear()
  }
}
