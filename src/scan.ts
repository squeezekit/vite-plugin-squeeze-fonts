import { readFile, readdir, stat } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { decodeHTML } from 'entities'
import ignore, { type Ignore } from 'ignore'

/** Files that can contain text for visitors. */
const TEXT =
  /\.(?:html?|[cm]?[jt]sx?|vue|svelte|astro|mdx?|markdown|json[c5]?|ya?ml|toml|txt|csv|tsv|xml|po|ftl|graphql|gql|css|scss|sass|less|styl(?:us)?|pcss|postcss|sss|php|twig|liquid|njk|hbs|handlebars|mustache|ejs|pug|erb|haml|slim|cshtml|razor)$/i
/** Programs on a server. They can name icons, but their characters are not text for visitors. */
const PROGRAM =
  /\.(?:py|rb|java|kt|go|cs|fs|vb|rs|exs?|h?eex|leex|clj|scala|swift|dart|lua|p[lm]|jsp|vm|mako|jinja2?|j2|tmpl|gohtml|templ|mjml)$/i
const MARKUP =
  /\.(?:html?|[jt]sx|vue|svelte|astro|mdx?|markdown|xml|php|twig|liquid|njk|hbs|handlebars|mustache|ejs|pug|erb|haml|slim|cshtml|razor)$/i
const STYLE = /\.(?:css|scss|sass|less|styl(?:us)?|pcss|postcss|sss|vue|svelte|astro|html?)$/i

/** These never reach a visitor. */
const NOT_SHOWN =
  /(?:^|[\\/])(?:node_modules|__tests__|__mocks__|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|composer\.lock|tsconfig[^\\/]*\.json)$|\.(?:test|spec)\.[^.\\/]+$|\.d\.[cm]?ts$/i

const character = (hex: string): string => {
  const code = Number.parseInt(hex, 16)
  return code <= 0x10ffff ? String.fromCodePoint(code) : ''
}

/** Resolves the ways to write a character without typing it, and adds them to the text. */
export function decode(text: string, file: string): string {
  const parts = [text]
  if (text.includes('&') && MARKUP.test(file)) {
    for (const [entity] of text.matchAll(/&(?:#x[\da-f]+|#\d+|[a-z][a-z\d]*);/gi))
      parts.push(decodeHTML(entity))
  }
  if (text.includes('\\')) {
    // `\ud83d\ude00` are two halves of one character, so neighbors have to stay together.
    for (const [run] of text.matchAll(/(?:\\u[\da-f]{4})+|\\u\{[\da-f]{1,6}\}|\\x[\da-f]{2}/gi)) {
      parts.push(
        run.replace(/\\u\{([\da-f]+)\}|\\[ux]([\da-f]{2,4})/gi, (_, long?: string, short?: string) =>
          character(long ?? short!),
        ),
      )
    }
    if (STYLE.test(file)) {
      for (const [, hex] of text.matchAll(/\\([\da-f]{1,6})/gi)) parts.push(character(hex!))
    }
  }
  return parts.join('')
}

export interface Found {
  /** Every character once. ASCII is left out, because it is always in the first file. */
  text: string
  /** Values of `<html lang="…">`. */
  languages: string[]
  /** All files that can name icons, in a fixed order. */
  files: string[]
}

export interface ScanRequest {
  root: string
  /** More files and folders to read, also when Git ignores them. */
  content: readonly string[]
  /** Folders with the results of builds. */
  skip: readonly string[]
}

interface Rules {
  folder: string
  rules: Ignore
}

function rulesOf(folder: string): Rules[] {
  const file = path.join(folder, '.gitignore')
  return existsSync(file) ? [{ folder, rules: ignore().add(readFileSync(file, 'utf8')) }] : []
}

/** The `.gitignore` files above a folder, up to the root of its repository. */
function rulesAbove(folder: string): Rules[] {
  const found: Rules[] = []
  for (let current = folder; !existsSync(path.join(current, '.git'));) {
    const parent = path.dirname(current)
    // Without a repository, files above the project have nothing to do with it.
    if (parent === current) return []
    current = parent
    found.unshift(...rulesOf(current))
  }
  return found
}

function isIgnored(file: string, folder: boolean, rules: readonly Rules[]): boolean {
  for (const { folder: base, rules: own } of rules.toReversed()) {
    const relative = path.relative(base, file).replaceAll(path.sep, '/') + (folder ? '/' : '')
    const { ignored, unignored } = own.test(relative)
    if (ignored || unignored) return ignored
  }
  return false
}

/** Reads the files of a project and collects the characters in them. */
export async function scanProject({ root, content, skip }: ScanRequest): Promise<Found> {
  const characters = new Set<string>()
  const languages = new Set<string>()
  const skipped = new Set(skip.map((folder) => path.resolve(root, folder)))
  const seen = new Set<string>()
  const programs = new Set<string>()

  const read = async (file: string): Promise<void> => {
    if (seen.has(file)) return
    seen.add(file)
    const text = await readFile(file, 'utf8')
    for (const char of decode(text, file)) if (char > '\u007f') characters.add(char)
    for (const [, language] of text.matchAll(/<html\b[^>]*?\slang\s*=\s*["']?([a-z]{2,3}(?:-[a-z\d]+)*)/gi))
      languages.add(language!)
  }

  const visit = async (folder: string, rules: readonly Rules[] | undefined): Promise<void> => {
    const known = rules && [...rules, ...rulesOf(folder)]
    const entries = await readdir(folder, { withFileTypes: true })
    await Promise.all(
      entries.map(async (entry) => {
        const file = path.join(folder, entry.name)
        if (entry.name.startsWith('.') || NOT_SHOWN.test(file) || skipped.has(file)) return
        const isFolder = entry.isDirectory()
        if (known && isIgnored(file, isFolder, known)) return
        if (isFolder) await visit(file, known)
        else if (entry.isFile() && TEXT.test(entry.name)) await read(file)
        else if (entry.isFile() && PROGRAM.test(entry.name)) programs.add(file)
      }),
    )
  }

  const above = rulesAbove(root)
  // Somebody can build a site in an ignored folder. Its files still belong to the site.
  await visit(root, isIgnored(root, true, above) ? [] : above)
  for (const name of content) {
    const file = path.resolve(root, name)
    const found = await stat(file).catch(() => undefined)
    if (!found) throw new Error(`"content" names ${name}, but there is no such file or folder.`)
    if (found.isDirectory()) await visit(file, undefined)
    else await read(file)
  }
  return {
    text: [...characters].toSorted().join(''),
    languages: [...languages].toSorted(),
    files: [...seen, ...programs].toSorted(),
  }
}
