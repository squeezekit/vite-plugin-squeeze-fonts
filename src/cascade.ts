import { declarations, type Declaration } from '@squeezekit/core'
import { attributeOf, keysOf, matches, parseSelectors, type HtmlElement, type Selector } from './selectors.ts'
import { SKIP, splitItems } from './syntax.ts'

/** What a visitor looks at. */
export interface Screen {
  width: number
  height: number
  touch: boolean
}

/** How an element shows its text. */
export interface TextStyle {
  /** The value of `font-family`. Empty for the font of the browser. */
  family: string
  weight: number
  italic: boolean
  visible: boolean
  /** The element and everything in it take no place on the page. */
  gone: boolean
  /** Custom properties, without `var()` in them. */
  variables: ReadonlyMap<string, string>
}

export const BROWSER_STYLE: TextStyle = {
  family: '',
  weight: 400,
  italic: false,
  visible: true,
  gone: false,
  variables: new Map(),
}

interface Setting {
  property: string
  value: string
  important: boolean
}

/** What a `@font-face` rule says. */
interface Face {
  declarations: Declaration[]
  media: string[]
}

interface Rule {
  selectors: Selector[]
  settings: Setting[]
  media: string[]
  layer: string
}

/** The styles that browsers have themselves, as far as they change a font or hide text. */
const BROWSER_CSS = `
head, [hidden], dialog:not([open]), [popover] { display: none }
h1, h2, h3, h4, h5, h6, th { font-weight: bold }
b, strong { font-weight: bolder }
i, em, cite, address, dfn, var { font-style: italic }
code, kbd, samp, pre, tt { font-family: monospace }
button, input, textarea { font: 13px system-ui }
math { font-family: math }`

const FONT = /^(?:font(?:-family|-weight|-style)?|display|visibility|all)$/

/** `&` in a nested rule is the selector around it. */
const nested = (parent: string | undefined, selector: string): string =>
  parent === undefined
    ? selector
    : splitItems(selector)
        .map(({ text }) => {
          const around = `:is(${parent})`
          const own = text.trim()
          return /(?<!\\)&/.test(own) ? own.replace(/(?<!\\)&/g, () => around) : `${around} ${own}`
        })
        .join(',')

function settingOf(property: string, text: string): Setting {
  const value = text.replace(/\s*!\s*important\s*$/i, '')
  const name = property.startsWith('--') ? property : property.toLowerCase()
  return { property: name, value: value.trim(), important: value !== text }
}

interface Block {
  selector: string | undefined
  media: string[]
  layer: string
  /** Rules that are not for the text of a page, such as `@font-face` or `@container`. */
  ignored: boolean
  settings: Setting[]
  /** Where the text of a `@font-face` rule starts. */
  face?: number | undefined
}

/** What a stylesheet says about fonts, for all screens. */
export interface Stylesheet {
  rules: Rule[]
  faces: Face[]
  /** The full names of its layers, in their order. Those without a name have a number in parentheses. */
  layers: { name: string; media: string[] }[]
}

/** A stylesheet of a page, with the `media` attribute of its element. */
export interface Sheet {
  styles: Stylesheet
  media: string
}

export function readStylesheet(css: string): Stylesheet {
  const rules: Rule[] = []
  const faces: Face[] = []
  const layers: Stylesheet['layers'] = []
  const addLayer = ({ layer, media, ignored }: Block, name: string): string => {
    const own = name || `(${layers.length})`
    const full = layer ? `${layer}.${own}` : own
    if (!ignored) layers.push({ name: full, media })
    return full
  }
  const blocks: Block[] = [{ selector: undefined, media: [], layer: '', ignored: false, settings: [] }]
  const token = new RegExp(String.raw`${SKIP}|\\[\s\S]|url\(\s*[^"'\s)][^)]*\)|[{};]`, 'gi')
  let start = 0
  const end = (): void => {
    const block = blocks.at(-1)!
    const { selector, settings, media, layer: name, ignored } = block
    if (ignored || selector === undefined || settings.length === 0) return
    rules.push({ selectors: parseSelectors(selector), settings, media, layer: name })
    block.settings = []
  }
  const open = (prelude: string): void => {
    // What stands in front of a nested rule loses against it.
    end()
    const parent = blocks.at(-1)!
    const block: Block = { ...parent, settings: [], face: undefined }
    const [, name, query = ''] = /^@([\w-]+)\s*([\s\S]*)$/.exec(prelude) ?? []
    switch (name?.toLowerCase()) {
      case undefined:
        block.selector = nested(parent.selector, prelude)
        break
      case 'media':
        block.media = [...parent.media, query]
        break
      case 'layer':
        block.layer = addLayer(parent, query)
        break
      case 'font-face':
        block.face = block.ignored ? undefined : token.lastIndex
        block.ignored = true
        break
      case 'supports':
        // Current browsers support almost everything that somebody asks for.
        block.ignored ||= /^not\b/i.test(query)
        break
      default:
        block.ignored = true
    }
    blocks.push(block)
  }
  for (let match = token.exec(css); match; match = token.exec(css)) {
    const [sign] = match
    if (sign.length > 1) continue
    const text = css
      .slice(start, match.index)
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .trim()
    start = token.lastIndex
    if (sign === '{') {
      open(text)
      continue
    }
    const block = blocks.at(-1)!
    const [, list] = /^@layer\s+([\s\S]+)$/i.exec(text) ?? []
    if (list) for (const name of list.split(',')) addLayer(block, name.trim())
    const colon = text.indexOf(':')
    if (colon > 0 && !text.startsWith('@')) {
      const setting = settingOf(text.slice(0, colon).trim(), text.slice(colon + 1))
      if (setting.property.startsWith('--') || FONT.test(setting.property)) block.settings.push(setting)
    }
    if (sign === '}') {
      end()
      if (block.face !== undefined) {
        const body = css.slice(block.face, match.index)
        faces.push({ declarations: [...declarations(body)], media: block.media })
      }
      if (blocks.length > 1) blocks.pop()
    }
  }
  return { rules, faces, layers }
}

const BROWSER_STYLES = readStylesheet(BROWSER_CSS)

/** Lengths in media queries. Others, such as `calc()`, have no answer. */
function pixels(length: string): number | undefined {
  const [, amount, unit = ''] = /^\s*(-?[\d.]+)(px|r?em)?\s*$/i.exec(length) ?? []
  if (amount === undefined || (!unit && Number(amount) !== 0)) return undefined
  return Number(amount) * (/em$/i.test(unit) ? 16 : 1)
}

function compare(a: number | undefined, sign: string, b: number | undefined): boolean {
  if (a === undefined || b === undefined) return false
  if (a === b || sign === '=') return a === b && sign.includes('=')
  return a < b === sign.startsWith('<')
}

function matchesFeature(text: string, screen: Screen): boolean {
  const size = (name: string): number => (/width/i.test(name) ? screen.width : screen.height)
  const [, limit, side = '', length = ''] = /^(min|max)-(width|height)\s*:([\s\S]+)$/i.exec(text) ?? []
  if (limit) return compare(size(side), /min/i.test(limit) ? '>=' : '<=', pixels(length))
  const [, before = '', first, name, second, after = ''] =
    /^(?:(.+?)\s*([<>]=?)\s*)?(width|height)(?:\s*([<>]=?|:)\s*(.+))?$/i.exec(text) ?? []
  if (name) {
    const left = !first || compare(pixels(before), first, size(name))
    return left && (!second || compare(size(name), second.replace(':', '='), pixels(after)))
  }
  const answers: Record<string, string> = {
    orientation: screen.width > screen.height ? 'landscape' : 'portrait',
    hover: screen.touch ? 'none' : 'hover',
    'any-hover': screen.touch ? 'none' : 'hover',
    pointer: screen.touch ? 'coarse' : 'fine',
    'any-pointer': screen.touch ? 'coarse' : 'fine',
    'prefers-color-scheme': 'light',
    'prefers-reduced-motion': 'no-preference',
    'prefers-reduced-data': 'no-preference',
    'prefers-contrast': 'no-preference',
    scripting: 'enabled',
  }
  const [feature = '', value] = text.toLowerCase().split(/\s*:\s*/)
  const answer = Object.hasOwn(answers, feature) ? answers[feature] : undefined
  return answer !== undefined && (value === undefined ? answer !== 'none' : value === answer)
}

/** Splits at `and` or `or`, but not inside of parentheses. */
function splitWords(text: string, word: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (const { 0: sign, index } of text.matchAll(new RegExp(String.raw`[()]|\b${word}\b`, 'gi'))) {
    if (sign === '(') depth++
    else if (sign === ')') depth--
    else if (depth === 0) {
      parts.push(text.slice(start, index))
      start = index + word.length
    }
  }
  return [...parts, text.slice(start)].map((part) => part.trim())
}

function matchesCondition(text: string, screen: Screen): boolean {
  const all = splitWords(text, 'and')
  if (all.length > 1) return all.every((part) => matchesCondition(part, screen))
  const some = splitWords(text, 'or')
  if (some.length > 1) return some.some((part) => matchesCondition(part, screen))
  const [, denied] = /^not\b\s*([\s\S]+)$/i.exec(text) ?? []
  if (denied) return !matchesCondition(denied, screen)
  const inside = /^\(([\s\S]*)\)$/.exec(text)?.[1]?.trim()
  if (inside === undefined) return /^(?:only\s+)?(?:screen|all)$/i.test(text)
  return /^(?:\(|not\b)/i.test(inside) ? matchesCondition(inside, screen) : matchesFeature(inside, screen)
}

/** Whether a media query fits a screen. Parts that this does not know do not fit. */
export const matchesMedia = (query: string, screen: Screen): boolean =>
  query.trim() === '' ||
  splitItems(query).some(({ text }) => {
    // `not` counts for everything behind it when a type follows, such as `not all and (…)`.
    const [, denied] = /^\s*not\s+(\w[\s\S]*)$/i.exec(text) ?? []
    return denied ? !matchesCondition(denied, screen) : matchesCondition(text.trim(), screen)
  })

/** Fills in custom properties. Returns nothing when one of them does not exist. */
function resolveVariables(
  value: string,
  find: (name: string) => string | undefined,
  depth = 0,
): string | undefined {
  const start = /\bvar\(/i.exec(value)
  if (!start) return value
  if (depth > 20) return undefined
  let end = start.index + 4
  for (let open = 1; open > 0; end++) {
    if (end >= value.length) return undefined
    if (value[end] === '(') open++
    else if (value[end] === ')') open--
  }
  const inside = value.slice(start.index + 4, end - 1)
  const comma = inside.indexOf(',')
  const name = (comma === -1 ? inside : inside.slice(0, comma)).trim()
  const known = find(name) ?? (comma === -1 ? undefined : inside.slice(comma + 1))
  if (known === undefined) return undefined
  return resolveVariables(value.slice(0, start.index) + known + value.slice(end), find, depth + 1)
}

const SIZE =
  /^(?:[\d.+-]|(?:calc|clamp|min|max)\(|(?:xx?-small|small|medium|large|x{1,3}-large|smaller|larger|math)(?![\w-]))/i

/** Reads `italic 700 1rem/1.5 "Open Sans", serif`. */
function parseFont(value: string): Setting[] | undefined {
  const words = value.match(/(?:"[^"]*"|'[^']*'|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|[^\s"'()])+/g) ?? []
  // A weight is a number without a unit, and a size is not.
  const size = words.findIndex((word) => SIZE.test(word) && !/^\d+$/.test(word))
  const one = (property: string, text: string): Setting => ({ property, value: text, important: false })
  if (size === -1) {
    // Names such as `caption` stand for a font of the system.
    if (words.length !== 1) return undefined
    return [one('font-family', ''), one('font-weight', '400'), one('font-style', 'normal')]
  }
  let next = size + 1
  if (words[next] === '/') next += 2
  else if (words[next]?.startsWith('/') || words[size]!.endsWith('/')) next++
  const before = words.slice(0, size)
  return [
    one('font-family', words.slice(next).join(' ')),
    one('font-weight', before.find((word) => /^(?:\d+|bold|bolder|lighter)$/i.test(word)) ?? '400'),
    one('font-style', before.find((word) => /^(?:italic|oblique)$/i.test(word)) ?? 'normal'),
  ]
}

const GLOBAL = /^(?:inherit|initial|unset|revert|revert-layer)$/i

function weightOf(value: string, parent: number): number | undefined {
  const text = value.toLowerCase()
  if (text === 'normal') return 400
  if (text === 'bold') return 700
  if (text === 'bolder') return parent < 350 ? 400 : parent < 550 ? 700 : Math.max(parent, 900)
  if (text === 'lighter') return parent < 100 ? parent : parent < 550 ? 100 : parent < 750 ? 400 : 700
  const weight = Number(text)
  return text !== '' && weight >= 1 && weight <= 1000 ? weight : undefined
}

interface Candidate extends Setting {
  inline: boolean
  layer: number[]
  specificity: number
}

interface IndexedRule {
  selector: Selector
  settings: Setting[]
  layer: number[]
  /** Its place between all rules. */
  index: number
}

/** Whether `a` wins over `b`, when `a` comes later. */
function wins(a: Candidate, b: Candidate): boolean {
  if (a.important !== b.important) return a.important
  if (a.inline !== b.inline) return a.inline
  for (let i = 0; i < Math.max(a.layer.length, b.layer.length); i++) {
    const [first = Infinity, second = Infinity] = [a.layer[i], b.layer[i]]
    // Layers count the other way around for `!important`.
    if (first !== second) return first > second !== a.important
  }
  return a.specificity >= b.specificity
}

/** Decides which font the elements of a page get, like a browser does. */
export class Cascade<T extends Sheet = Sheet> {
  /** The rules by the keys of their selectors, so that only a few of them have to be compared. */
  readonly #rules = new Map<string, IndexedRule[]>()
  /** The `@font-face` rules for this screen, with the stylesheets that contain them. */
  readonly faces: { sheet: T; declarations: Declaration[] }[]

  constructor(sheets: T[], screen: Screen) {
    const fits = ({ media }: { media: string[] }): boolean =>
      media.every((query) => matchesMedia(query, screen))
    const used = sheets.filter(({ media }) => matchesMedia(media, screen))
    this.faces = used.flatMap((sheet) => sheet.styles.faces.filter(fits).map((face) => ({ sheet, ...face })))

    /** Layers without a name are never the same in two stylesheets. */
    const unique = (name: string, sheet: number): string => name.replaceAll('(', `(${sheet}-`)
    /** Each layer, and the ones around it: `a` and `a.b` for `a.b`. */
    const partsOf = (name: string): string[] =>
      name === '' ? [] : name.split('.').map((_, i, parts) => parts.slice(0, i + 1).join('.'))
    const layers = new Map<string, number>()
    for (const [i, { styles }] of used.entries()) {
      for (const part of styles.layers.filter(fits).flatMap(({ name }) => partsOf(unique(name, i)))) {
        if (!layers.has(part)) layers.set(part, layers.size)
      }
    }
    const all = [
      ...BROWSER_STYLES.rules.map((rule) => ({ ...rule, order: [-1] })),
      ...used.flatMap(({ styles }, i) =>
        styles.rules.filter(fits).map((rule) => ({
          ...rule,
          // Rules without a layer win over those in one, so they have no number at the end.
          order: partsOf(unique(rule.layer, i)).map((part) => layers.get(part)!),
        })),
      ),
    ]
    for (const [index, { selectors, settings, order }] of all.entries()) {
      for (const selector of selectors) {
        const list = this.#rules.get(selector.key) ?? []
        this.#rules.set(selector.key, list)
        list.push({ selector, settings, layer: order, index })
      }
    }
  }

  styleOf(element: HtmlElement, parent: TextStyle): TextStyle {
    const winners = new Map<string, Candidate>()
    const candidates: Candidate[] = []
    const found = keysOf(element)
      .flatMap((key) => this.#rules.get(key) ?? [])
      .filter(({ selector }) => matches(element, selector))
      .toSorted((a, b) => a.index - b.index)
    for (const { selector, settings, layer } of found) {
      const { specificity } = selector
      for (const setting of settings) candidates.push({ ...setting, inline: false, layer, specificity })
    }
    for (const { property, value } of declarations(attributeOf(element, 'style') ?? '')) {
      candidates.push({ ...settingOf(property, value), inline: true, layer: [], specificity: 0 })
    }
    const consider = (candidate: Candidate): void => {
      const current = winners.get(candidate.property)
      if (!current || wins(candidate, current)) winners.set(candidate.property, candidate)
    }
    for (const candidate of candidates) if (candidate.property.startsWith('--')) consider(candidate)
    const variables = this.#variablesOf(winners, parent.variables)

    for (const candidate of candidates) {
      if (!FONT.test(candidate.property)) continue
      const value = resolveVariables(candidate.value, (name) => variables.get(name))?.trim() ?? 'unset'
      const names = ['font-family', 'font-weight', 'font-style']
      if (candidate.property === 'all') names.push('display', 'visibility')
      if (candidate.property !== 'font' && candidate.property !== 'all') consider({ ...candidate, value })
      else if (GLOBAL.test(value)) for (const property of names) consider({ ...candidate, property, value })
      else
        for (const one of parseFont(value) ?? [])
          consider({ ...candidate, ...one, important: candidate.important })
    }

    /** Nothing means that the element has the same as the one around it. */
    const get = (property: string): string | undefined => {
      const value = winners.get(property)?.value
      return value !== undefined && GLOBAL.test(value) && !/^initial$/i.test(value) ? undefined : value
    }
    const [family, weight, slant] = [get('font-family'), get('font-weight'), get('font-style')]
    const visibility = get('visibility')
    const isInitial = (value: string): boolean => /^initial$/i.test(value)
    return {
      family: family === undefined ? parent.family : isInitial(family) ? '' : family,
      weight:
        weight === undefined
          ? parent.weight
          : isInitial(weight)
            ? 400
            : (weightOf(weight, parent.weight) ?? parent.weight),
      italic: slant === undefined ? parent.italic : /^(?:italic|oblique)\b/i.test(slant),
      visible: visibility === undefined ? parent.visible : !/^(?:hidden|collapse)$/i.test(visibility),
      gone: /^none$/i.test(get('display') ?? ''),
      variables,
    }
  }

  #variablesOf(
    winners: ReadonlyMap<string, Candidate>,
    inherited: ReadonlyMap<string, string>,
  ): ReadonlyMap<string, string> {
    const own = [...winners].filter(([name]) => name.startsWith('--'))
    if (own.length === 0) return inherited
    const variables = new Map(inherited)
    const open = new Set<string>()
    const find = (name: string): string | undefined => {
      const value = winners.get(name)?.value
      if (value === undefined || /^(?:inherit|unset|revert|revert-layer)$/i.test(value))
        return inherited.get(name)
      // A property that needs itself has no value.
      if (open.has(name) || /^initial$/i.test(value)) return undefined
      open.add(name)
      const result = resolveVariables(value, find)
      open.delete(name)
      return result
    }
    for (const [name] of own) {
      const value = find(name)
      if (value === undefined) variables.delete(name)
      else variables.set(name, value)
    }
    return variables
  }
}
