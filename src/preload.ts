import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { findOutput, textOf, urlsIn, withoutMarkers } from '@squeezekit/core'
import { importsOf, readPage } from '@squeezekit/core/pages'
import { parse } from 'parse5'
import type { Rolldown } from 'vite'
import {
  BROWSER_STYLE,
  Cascade,
  readStylesheet,
  type Screen,
  type Sheet,
  type Stylesheet,
  type TextStyle,
} from './cascade.ts'
import { findLanguage } from './characters.ts'
import { LANGUAGES } from './data/languages.ts'
import { inRanges, parseRanges, type Range } from './ranges.ts'
import { attributeOf, isElement, type HtmlElement, type HtmlNode } from './selectors.ts'
import { descriptor, familyName, splitItems, weightsOf } from './syntax.ts'

/** A page needs the same fonts on both of them, or it gets no link. */
const SCREENS: readonly Screen[] = [
  { width: 390, height: 844, touch: true },
  { width: 1440, height: 900, touch: false },
]
/** How many characters count as the first view of a page. A phone shows fewer, and a laptop a few more. */
const FIRST_VIEW = 1000
/** Letters in headings are larger, so they take more of the first view. */
const HEADINGS: Record<string, number> = { h1: 4, h2: 2 }
/** Fonts and files with a smaller part of the first view can wait. */
const SMALL_PART = 0.02
const MAX_FONTS = 2
const MAX_FILES = 4
/** Fonts share the line with the CSS. With 1.6 Mbit/s, this many bytes hold up the page by half a second. */
const MAX_BYTES = 100_000

/** Stylesheets of these servers only define fonts. */
const FONT_SERVERS = /^(?:https?:)?\/\/(?:fonts\.googleapis\.com|fonts\.bunny\.net|use\.typekit\.net)\//i

/** Elements whose text is not on the page, or that show it in their own way. */
const WITHOUT_TEXT =
  /^(?:script|style|template|noscript|title|select|datalist|canvas|video|audio|iframe|object|desc|defs|symbol|metadata|rp)$/i

const TYPES: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
}

/** What the plugin knows about the finished build. */
export interface Build {
  /** The text of a stylesheet in the output, or in the folder with public files. */
  css(name: string): string | undefined
  /** Reads a stylesheet. Most pages have the same ones. */
  read(css: string): Stylesheet
  /** The size of a file, or nothing when it is not a part of the build. */
  sizeOf(name: string): number | undefined
  /** Files that browsers only load for rare characters. */
  rest: ReadonlySet<string>
}

export const isInside = (file: string, folder: string): boolean =>
  folder !== '' && path.normalize(file).startsWith(path.normalize(folder) + path.sep)

/** Looks for files in the output and in the folder with public files, which Vite copies into it. */
export function finishedBuild(
  bundle: Rolldown.OutputBundle,
  publicDir: string,
  { sizes, rest }: { sizes: ReadonlyMap<string, number>; rest: ReadonlySet<string> },
): Build {
  const publicFile = (name: string): string | undefined => {
    const file = path.join(publicDir, name)
    const found = isInside(file, publicDir) && statSync(file, { throwIfNoEntry: false })?.isFile()
    return found ? file : undefined
  }
  const known = new Map<string, Stylesheet>()
  return {
    rest,
    read(css) {
      const styles = known.get(css) ?? readStylesheet(css)
      known.set(css, styles)
      return styles
    },
    css(name) {
      if (!name.endsWith('.css')) return undefined
      const file = bundle[name]
      if (file) return file.type === 'asset' ? textOf(file.source) : undefined
      const copied = publicFile(name)
      return copied === undefined ? undefined : readFileSync(copied, 'utf8')
    },
    sizeOf(name) {
      const file = bundle[name]
      if (file) return file.type === 'asset' ? Buffer.byteLength(file.source) : undefined
      const copied = publicFile(name)
      // Files that this hook created are not in the bundle yet.
      return sizes.get(name) ?? (copied === undefined ? undefined : statSync(copied).size)
    },
  }
}

interface FontFile {
  name: string
  /** The URL from the page. */
  url: string
  bytes: number
}

interface Face {
  weights: [min: number, max: number]
  style: 'normal' | 'italic' | 'oblique'
  /** Whether it has the normal width. */
  regular: boolean
  ranges: Range[] | undefined
  /** The file, or why no link can load it. */
  file: FontFile | string
}

export interface Preloaded {
  html: string
  /** The names of the fonts with a new link. */
  added: string[]
  /** Why the page has no link. */
  reason?: string
}

/** Joins URLs without making them absolute: `../assets/a.css` and `./b.woff2` are `../assets/b.woff2`. */
function resolveUrl(url: string, from: string | undefined): string {
  if (from === undefined || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url)) return url
  const [, server = '', file = ''] = /^((?:[a-z][a-z\d+.-]*:)?\/\/[^/?#]*)?([^?#]*)/i.exec(from)!
  if (url.startsWith('/')) return server + url
  const [, name = '', query = ''] = /^([^?#]*)([\s\S]*)$/.exec(url)!
  const joined = path.posix.join(path.posix.dirname(file), name)
  // Vite starts relative URLs with a dot, and `join` removes it.
  return server + (file.startsWith('./') && !joined.startsWith('.') ? './' : '') + joined + query
}

interface PageSheet extends Sheet {
  css: string
  /** Undefined for `<style>`. */
  href: string | undefined
  /** The file that contains the CSS. */
  fileName: string
}

/** The file that all browsers load for a rule, or why there is none. */
function fileOf(src: string, { href, fileName }: PageSheet, build: Build): FontFile | string {
  for (const { text } of splitItems(src)) {
    const [, local] = /^\s*local\(\s*["']?([^"')]*)/i.exec(text) ?? []
    if (local) return `visitors who have the font "${local.trim()}" do not load a file for it`
    const [marked] = urlsIn(text)
    if (marked === undefined || /format\(\s*["']?(?:embedded-opentype|svg)/i.test(text)) continue
    if (/^data:/i.test(marked)) return 'its font is a part of the CSS'
    if (/\btech\(/i.test(text)) return 'browsers choose between several files for its font'
    const url = withoutMarkers(marked)
    if (/\.(?:eot|svg)(?:$|[?#])/i.test(url)) continue
    const name = findOutput(url, fileName, (one) => (build.sizeOf(one) === undefined ? undefined : one))?.name
    if (name === undefined) return `${url} is not a file of this build`
    return { name, url: resolveUrl(url, href), bytes: build.sizeOf(name)! }
  }
  return 'its font has no file that browsers know'
}

function readFaces({ faces }: Cascade<PageSheet>, build: Build): Map<string, Face[]> {
  const families = new Map<string, Face[]>()
  for (const { sheet, ...rule } of faces) {
    const name = familyName(descriptor(rule, 'font-family') ?? '').toLowerCase()
    const range = descriptor(rule, 'unicode-range')
    const style = descriptor(rule, 'font-style') ?? ''
    const [narrow = 100, wide = narrow] = Array.from(
      (descriptor(rule, 'font-stretch') ?? '').matchAll(/([\d.]+)%/g),
      ([, width]) => Number(width),
    )
    const face: Face = {
      weights: weightsOf(rule),
      style: /italic/i.test(style) ? 'italic' : /oblique/i.test(style) ? 'oblique' : 'normal',
      regular: narrow <= 100 && wide >= 100,
      ranges: range === undefined ? undefined : parseRanges(range),
      file: fileOf(descriptor(rule, 'src') ?? '', sheet, build),
    }
    families.set(name, [...(families.get(name) ?? []), face])
  }
  return families
}

/** How far a font is from a weight. Browsers look in one direction first, and then in the other one. */
function distanceTo([low, high]: [number, number], wanted: number): number {
  if (wanted >= low && wanted <= high) return 0
  const [up, down] = [low - wanted, wanted - high]
  if (wanted >= 400 && wanted <= 500) return up > 0 ? (low <= 500 ? up : 2000 + up) : 1000 + down
  if (wanted < 400) return down > 0 ? down : 1000 + up
  return up > 0 ? up : 1000 + down
}

/**
 * The rules of a family that browsers use for a style. They only differ in their characters.
 * Returns nothing when several fonts fit equally well, because browsers do not agree on one then.
 */
function closest(faces: Face[], { weight, italic }: TextStyle): Face[] | undefined {
  const regular = faces.some((face) => face.regular) ? faces.filter((face) => face.regular) : faces
  const slanted = regular.filter((face) => (face.style !== 'normal') === italic)
  const same = slanted.length > 0 ? slanted : regular
  const best = Math.min(...same.map(({ weights }) => distanceTo(weights, weight)))
  const found = same.filter(({ weights }) => distanceTo(weights, weight) === best)
  const [first, ...others] = found
  const isClear =
    same.every(({ style }) => style === first!.style) &&
    others.every(({ weights }) => weights.join() === first!.weights.join())
  return isClear ? found : undefined
}

/** The text of a page, and how each part of it looks. */
interface Text {
  text: string
  style: TextStyle
  /** How much space a character takes, compared with normal text. */
  size: number
}

const hasText = (node: HtmlNode): boolean => 'value' in node && node.value.trim() !== ''

/** The place that a script fills: the first element with nothing in it. */
function emptyElement(parent: HtmlElement): HtmlElement | undefined {
  for (const child of parent.childNodes) {
    if (!isElement(child) || WITHOUT_TEXT.test(child.tagName) || child.tagName === 'link') continue
    if (!child.childNodes.some((node) => isElement(node) || hasText(node))) return child
    const found = emptyElement(child)
    if (found) return found
  }
  return undefined
}

/** Nobody knows what a script will write, but it will use letters of the language. */
function lettersOf(language: string | undefined): string {
  const known = language && findLanguage(language)
  const letters = known ? (LANGUAGES[known]!.match(/[\p{Ll}\p{Lo}]/gu) ?? []) : []
  return `abcdefghijklmnopqrstuvwxyz0123456789${letters.join('')}`
}

const styleIn = (element: HtmlElement, cascade: Cascade): TextStyle => {
  const parent = isElement(element.parentNode) ? styleIn(element.parentNode, cascade) : BROWSER_STYLE
  return cascade.styleOf(element, parent)
}

/** The visible text at the start of a page. */
function firstView(root: HtmlElement, cascade: Cascade): Text[] {
  const texts: Text[] = []
  let left = FIRST_VIEW
  const visit = (element: HtmlElement, around: TextStyle, outside: number): void => {
    if (WITHOUT_TEXT.test(element.tagName) || left <= 0) return
    const style = cascade.styleOf(element, around)
    if (style.gone) return
    const size = HEADINGS[element.tagName] ?? outside
    const isClosed = element.tagName === 'details' && attributeOf(element, 'open') === undefined
    const summary = element.childNodes.find((node) => isElement(node) && node.tagName === 'summary')
    for (const node of isClosed ? (summary ? [summary] : []) : element.childNodes) {
      if (isElement(node)) visit(node, style, size)
      else if (style.visible && node.nodeName === '#text' && 'value' in node) {
        const characters = [...node.value.replace(/\s+/g, '')].slice(0, Math.max(left, 0))
        left -= characters.length
        if (characters.length > 0) texts.push({ text: characters.join(''), style, size })
      }
    }
  }
  visit(root, BROWSER_STYLE, 1)
  return texts
}

interface Shares {
  /** How much of the text each file shows, by the font that it belongs to. */
  fonts: Map<string, Map<string, { file: FontFile; share: number }>>
  /** Why fonts of the text have no file that a link can load. */
  reasons: Set<string>
}

function sharesOf(texts: Text[], families: Map<string, Face[]>): Shares {
  const fonts: Shares['fonts'] = new Map()
  const reasons = new Set<string>()
  const total = texts.reduce((sum, { text, size }) => sum + [...text].length * size, 0)
  for (const { text, style, size } of texts) {
    const chain: { key: string; faces: Face[] }[] = []
    const names = splitItems(style.family).map((item) => familyName(item.text))
    for (const [i, name] of names.entries()) {
      const key = name.toLowerCase()
      const faces = families.get(key)
      if (!faces) {
        // Some visitors have this font, and the others do not. Nobody knows who needs the next one.
        const next = names.slice(i + 1).find((one) => families.has(one.toLowerCase()))
        if (next && i === 0) reasons.add(`visitors who have the font "${name}" do not load "${next}"`)
        break
      }
      const own = closest(faces, style)
      if (!own) {
        reasons.add(`several fonts of "${name}" fit the weight ${style.weight}`)
        break
      }
      const [{ weights, style: slant }] = own as [Face, ...Face[]]
      // Later rules win.
      chain.push({ key: `${key} ${weights.join('-')} ${slant}`, faces: own.toReversed() })
    }
    for (const char of text) {
      const character = char.codePointAt(0)!
      for (const { key, faces } of chain) {
        const face = faces.find(({ ranges }) => !ranges || inRanges(ranges, character))
        if (!face) continue
        const { file } = face
        if (typeof file === 'string') reasons.add(file)
        else {
          const files = fonts.get(key) ?? new Map<string, { file: FontFile; share: number }>()
          fonts.set(key, files)
          files.set(file.name, { file, share: (files.get(file.name)?.share ?? 0) + size / total })
        }
        break
      }
    }
  }
  return { fonts, reasons }
}

const sum = (numbers: Iterable<number>): number => [...numbers].reduce((total, one) => total + one, 0)

/** The files that are worth a link, the most important ones first. */
function choose(screens: Shares[], maxFonts: number): FontFile[] {
  const [first, ...others] = screens as [Shares, ...Shares[]]
  const fonts = [...first.fonts].flatMap(([key, files]) => {
    const everywhere = [...files.values()].filter(({ file }) =>
      others.every((shares) => shares.fonts.get(key)?.has(file.name)),
    )
    const share = sum(everywhere.map((one) => one.share))
    const useful = everywhere
      .filter((one) => one.share >= share * SMALL_PART)
      .toSorted((a, b) => b.share - a.share)
    return share >= SMALL_PART ? [{ share, files: useful }] : []
  })
  const chosen = fonts.toSorted((a, b) => b.share - a.share).slice(0, maxFonts)
  // Two fonts with their most important file are better than one with all of its files.
  return [
    ...chosen.flatMap(({ files }) => files.slice(0, 1)),
    ...chosen.flatMap(({ files }) => files.slice(1)).toSorted((a, b) => b.share - a.share),
  ].map(({ file }) => file)
}

const escapeHtml = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;')

const has = (value: string | undefined, word: string): boolean =>
  value?.toLowerCase().split(/\s+/).includes(word) ?? false

function* elementsIn(node: HtmlNode): Generator<HtmlElement> {
  if (isElement(node)) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* elementsIn(child)
}

/** Adds preload links to a page for the fonts that its first view needs. */
export function addPreloads(html: string, fileName: string, build: Build): Preloaded {
  const nothing = (reason: string): Preloaded => ({ html, added: [], reason })
  const start = html.startsWith('\ufeff') ? 1 : 0
  const elements = [...elementsIn(parse(html.slice(start), { sourceCodeLocationInfo: true }))]

  const sheets: PageSheet[] = []
  const present = new Set<string>()
  let place: { offset: number; inHead: boolean } | undefined
  for (const element of elements) {
    const { tagName, sourceCodeLocation: location } = element
    const [rel, href] = [attributeOf(element, 'rel'), attributeOf(element, 'href')]
    const media = attributeOf(element, 'media') ?? ''
    if (tagName === 'style') {
      const css = element.childNodes.map((node) => ('value' in node ? node.value : '')).join('')
      sheets.push({ css, styles: build.read(css), media, href: undefined, fileName })
    } else if (tagName !== 'link' || !href) continue
    else if (has(rel, 'preload') && attributeOf(element, 'as')?.toLowerCase() === 'font') {
      const known = findOutput(href, fileName, (one) => (build.sizeOf(one) === undefined ? undefined : one))
      present.add(known?.name ?? href)
      continue
    } else if (has(rel, 'stylesheet')) {
      if (has(rel, 'alternate') || attributeOf(element, 'disabled') !== undefined) continue
      const known = findOutput(href, fileName, (one) => (build.css(one) === undefined ? undefined : one))
      if (known) {
        const css = build.css(known.name)!
        sheets.push({ css, styles: build.read(css), media, href, fileName: known.name })
      } else if (!FONT_SERVERS.test(href)) return nothing(`cannot read its stylesheet ${href}`)
    } else continue
    const inHead = isElement(element.parentNode) && element.parentNode.tagName === 'head'
    if (location && (inHead || !place)) {
      // Behind the CSS, which has to stay the first thing that loads.
      place = { offset: start + (inHead ? location.endOffset : location.startOffset), inHead }
    }
  }
  for (const { css } of sheets) {
    const other = importsOf(css).find((url) => !FONT_SERVERS.test(url))
    if (other) return nothing(`cannot read the stylesheet ${other}`)
  }

  const root = elements.find(({ tagName }) => tagName === 'html')
  const body = elements.find(({ tagName }) => tagName === 'body')
  const cascades = SCREENS.map((screen) => new Cascade(sheets, screen))
  if (!place || !root || !body || cascades.every(({ faces }) => faces.length === 0)) {
    return nothing('it has no web font')
  }

  const { empty, language } = readPage(html)
  const target = emptyElement(body) ?? body
  const screens = cascades.map((cascade) => {
    const texts = empty
      ? [{ text: lettersOf(language), style: styleIn(target, cascade), size: 1 }]
      : firstView(root, cascade)
    return sharesOf(texts, readFaces(cascade, build))
  })
  // Without its text, only the font that a page gives to everything is safe.
  const wanted = choose(screens, empty ? 1 : MAX_FONTS).filter(({ name }) => !build.rest.has(name))
  if (wanted.length === 0) {
    const [phone, laptop] = screens.map(
      ({ fonts }) => new Set([...fonts.values()].flatMap((files) => [...files.keys()])),
    )
    const [known] = screens.flatMap(({ reasons }) => [...reasons])
    if (phone!.size > 0 && laptop!.size > 0) {
      return nothing(
        [...phone!].some((name) => laptop!.has(name))
          ? 'only a small part of its first text needs a font of this build'
          : 'phones and laptops need different fonts',
      )
    }
    return nothing(
      known ??
        (empty
          ? 'scripts write its text, and the page itself sets no font of this build'
          : 'its first text needs no font of this build'),
    )
  }

  let bytes = sum([...present].map((name) => build.sizeOf(name) ?? 0))
  let files = present.size
  const added: FontFile[] = []
  for (const file of wanted) {
    if (present.has(file.name) || files >= MAX_FILES || bytes + file.bytes > MAX_BYTES) continue
    bytes += file.bytes
    files++
    added.push(file)
  }
  if (added.length === 0) {
    if (wanted.every(({ name }) => present.has(name)) || files >= MAX_FILES) return { html, added: [] }
    return nothing(`${path.posix.basename(wanted[0]!.name)} is too large to load before the page`)
  }
  const links = added.map(({ name, url }) => {
    const type = TYPES[path.posix.extname(name).toLowerCase()]
    return `<link rel="preload" as="font"${type ? ` type="${type}"` : ''} crossorigin href="${escapeHtml(url)}">`
  })
  // Vite writes its own links like this too.
  const text = place.inHead ? links.map((link) => `\n  ${link}`).join('') : links.join('')
  return {
    html: html.slice(0, place.offset) + text + html.slice(place.offset),
    added: added.map(({ name }) => name),
  }
}
