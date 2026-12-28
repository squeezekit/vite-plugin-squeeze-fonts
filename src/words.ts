import { readFile } from 'node:fs/promises'
import { digest } from '@squeezekit/core'
import { decode } from './scan.ts'
import { SKIP } from './syntax.ts'

/** Stylesheets on their own. They say what an icon looks like, and not that a page shows it. */
const STYLESHEET = /\.(?:css|scss|sass|less|styl(?:us)?|pcss|postcss|sss)$/i
/** Files that can have stylesheets inside. */
const PAGE = /\.(?:html?|vue|svelte|astro)$/i
/** Files where a line, a cell or a value can stand without quotes. */
const LINES = /\.(?:ya?ml|toml|mdx?|markdown|txt|csv|tsv|po|ftl)$/i
/** Templates without angle brackets, such as `i.material-icons home`. */
const INDENTED = /\.(?:pug|haml|slim)$/i

/** Private characters that are written as a number, such as `content-['\f007']` or `0xf007`. */
const NUMBERS = /(?:\\|\b0x|&#x)(f[\da-f]{4}|10[\da-f]{4}|[ef][\da-f]{3})(?![\da-f])/gi

const CLASS = /[a-z_][\w-]*/gi
/** Longer ones are data, and no name of an icon. */
const LONGEST = 80
const WORD = /^[a-z\d][\w-]*$/i

/** What could name an icon in the files of a project. */
export interface Words {
  /** Everything that could be a class. */
  all: ReadonlySet<string>
  /** Words that are a whole text or value, such as `<span>home</span>`, `icon: 'home'` or `md:home`. */
  alone: ReadonlySet<string>
  /** Several words that are a text together, such as `star star star_half`. */
  groups: ReadonlySet<string>
  /** `fa-` in `fa-${name}`. */
  starts: ReadonlySet<string>
  /** `-fill` in `${name}-fill`. */
  ends: ReadonlySet<string>
  /** Characters that are not ASCII, also those that are written as a number. */
  characters: ReadonlySet<number>
  /** Characters in each stylesheet. Many can come from the place where a project defines its icons. */
  styles: ReadonlyMap<string, ReadonlySet<number>>
  /** Changes when a word is new or gone. */
  id: string
}

class Collector {
  readonly all = new Set<string>()
  readonly alone = new Set<string>()
  readonly groups = new Set<string>()
  readonly starts = new Set<string>()
  readonly ends = new Set<string>()

  /** A text or a value. `a, b` and `md:home` have several parts. */
  add(text: string): void {
    for (const part of text.split(/[,:;|=\t]/)) {
      const words = part.trim().split(/\s+/)
      if (words.length > 8 || !words.every((word) => word.length <= LONGEST && WORD.test(word))) continue
      if (words.length === 1) this.alone.add(words[0]!)
      else this.groups.add(words.join(' '))
    }
  }

  /** Reads everything but stylesheets. */
  read(text: string, file: string): void {
    for (const [word] of text.matchAll(CLASS)) {
      if (word.length > LONGEST) continue
      this.all.add(word)
      if (/[-_]$/.test(word)) this.starts.add(word)
    }
    for (const [, word] of text.matchAll(/[}"'`)]([-_][\w-]{1,80})/g)) this.ends.add(word!)
    // Quotes are not always pairs, as in `don't`. So this reads what is between any two of these signs.
    for (const [, part] of text.matchAll(/["'`>]([^"'`<>]{1,300})(?=["'`<])/g)) this.add(part!)
    for (const [, word] of text.matchAll(/=([\w-]{1,80})(?=[\s/>])/g)) this.add(word!)
    if (LINES.test(file)) {
      for (const line of text.split(/\r?\n/)) if (line.length < 300) this.add(line.replace(/^\s*[-*+]\s/, ''))
    }
    if (INDENTED.test(file)) for (const word of text.split(/\s+/)) this.add(word)
  }

  readStylesheet(text: string): void {
    // `content: 'home'` shows an icon, and `composes` gives an element another class.
    for (const [string] of text.matchAll(new RegExp(SKIP, 'g'))) this.add(string.slice(1, -1))
    for (const [, classes] of text.matchAll(/(?:\bcomposes\s*:|@extend\b)([^;}]*)/gi)) {
      for (const [word] of classes!.matchAll(CLASS)) this.all.add(word)
    }
  }
}

/** Takes stylesheets out of a page. One with a `<` stays, because it could be a text in a script. */
export function takeStyles(page: string): { text: string; css: string } {
  const styles: string[] = []
  const text = page.replace(/(<style\b[^>]*>)([^<]*)(?=<\/style)/gi, (_, tag: string, css: string) => {
    styles.push(css)
    return tag
  })
  return { text, css: styles.join('\n') }
}

/** Reads names of icons from text, for example from a finished script. */
export function wordsIn(texts: Iterable<string>): Pick<Words, 'all' | 'alone'> {
  const found = new Collector()
  for (const text of texts) found.read(text, '')
  return found
}

/** Reads the files of a project. They are already known, because the plugin has looked for characters in them. */
export async function readWords(files: readonly string[]): Promise<Words> {
  const found = new Collector()
  const characters = new Set<number>()
  const styles = new Map<string, Set<number>>()
  await Promise.all(
    files.map(async (file) => {
      const content = await readFile(file, 'utf8')
      const { text, css } = STYLESHEET.test(file)
        ? { text: '', css: content }
        : PAGE.test(file)
          ? takeStyles(content)
          : { text: content, css: '' }
      const inStyles = new Set<number>()
      for (const [part, target] of [
        [text, characters],
        [css, inStyles],
      ] as const) {
        for (const char of decode(part, file)) if (char > '\u007f') target.add(char.codePointAt(0)!)
        for (const [, hex] of part.matchAll(NUMBERS)) target.add(Number.parseInt(hex!, 16))
      }
      if (inStyles.size > 0) styles.set(file, inStyles)
      if (text) found.read(text, file)
      if (css) found.readStylesheet(css)
    }),
  )
  const { all, alone, groups, starts, ends } = found
  const id = digest(JSON.stringify([alone, groups, starts, ends].map((words) => [...words].toSorted())))
  return { all, alone, groups, starts, ends, characters, styles, id }
}
