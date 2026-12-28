import { splitItems, unescapeCss } from './syntax.ts'
import type { DefaultTreeAdapterTypes } from 'parse5'

export type HtmlNode = DefaultTreeAdapterTypes.Node
export type HtmlElement = DefaultTreeAdapterTypes.Element

type Test = (element: HtmlElement) => boolean

/** What a selector says about one element, such as `a.big:first-child`. */
interface Compound {
  tests: Test[]
  /** How the element is related to the one before it. A space means that it is anywhere inside. */
  relation: string
}

export interface Selector {
  compounds: Compound[]
  /** What an element needs at least: `.class`, `#id`, a name such as `p`, or `*` for nothing. */
  key: string
  /** Larger numbers win. IDs count a million, classes a thousand, and names of elements one. */
  specificity: number
}

const NAME = String.raw`(?:\\[\da-f]{1,6}\s?|\\[^\n]|[\w-]|[^\0-\x7f])+`

export const isElement = (node: HtmlNode | null): node is HtmlElement => node !== null && 'tagName' in node

export const attributeOf = (element: HtmlElement, name: string): string | undefined =>
  element.attrs.find((one) => one.name === name)?.value

const parentOf = ({ parentNode }: HtmlElement): HtmlElement | undefined =>
  isElement(parentNode) ? parentNode : undefined

const siblingsOf = ({ parentNode }: HtmlElement): HtmlElement[] =>
  parentNode ? parentNode.childNodes.filter(isElement) : []

const classes = new WeakMap<HtmlElement, Set<string>>()
function classesOf(element: HtmlElement): Set<string> {
  let names = classes.get(element)
  if (!names) {
    names = new Set((attributeOf(element, 'class') ?? '').split(/\s+/))
    classes.set(element, names)
  }
  return names
}

function attributeTest(name: string, sign = '', wanted = '', ignoreCase = false): Test {
  const lower = name.toLowerCase()
  const change = (text: string): string => (ignoreCase ? text.toLowerCase() : text)
  const value = change(wanted)
  return (element) => {
    const found = attributeOf(element, lower)
    if (found === undefined || !sign) return found !== undefined
    const real = change(found)
    if (sign === '=') return real === value
    if (sign === '~=') return value !== '' && real.split(/\s+/).includes(value)
    if (sign === '|=') return real === value || real.startsWith(`${value}-`)
    if (value === '') return false
    if (sign === '^=') return real.startsWith(value)
    return sign === '$=' ? real.endsWith(value) : real.includes(value)
  }
}

/** `2n+1`, `odd` or `3`, as a test for positions that start with 1. */
function positionTest(text: string): ((position: number) => boolean) | undefined {
  const value = text.trim().toLowerCase()
  if (value === 'odd') return (position) => position % 2 === 1
  if (value === 'even') return (position) => position % 2 === 0
  const [, step, offset = '0'] = /^(?:([+-]?\d*)n)?\s*([+-]?\s*\d+)?$/.exec(value) ?? []
  if (value === '' || (step === undefined && offset === '0' && value !== '0')) return undefined
  const b = Number(offset.replace(/\s/g, ''))
  if (step === undefined) return (position) => position === b
  const a = step === '' || step === '+' ? 1 : step === '-' ? -1 : Number(step)
  return (position) => (a === 0 ? position === b : (position - b) / a >= 0 && (position - b) % a === 0)
}

/** Where an element is between its siblings, counted from the start or the end. */
function placeTest(fits: (position: number) => boolean, fromEnd: boolean, sameName: boolean): Test {
  return (element) => {
    const all = siblingsOf(element).filter((one) => !sameName || one.tagName === element.tagName)
    const index = all.indexOf(element)
    return fits(fromEnd ? all.length - index : index + 1)
  }
}

const isFirst = (position: number): boolean => position === 1

const isLink: Test = (element) =>
  /^(?:a|area)$/.test(element.tagName) && attributeOf(element, 'href') !== undefined

const isEmpty: Test = ({ childNodes }) =>
  childNodes.every((node) => node.nodeName === '#comment' || ('value' in node && node.value === ''))

const never: Test = () => false

/** Pseudo-classes without parentheses. The page was just opened, so nobody touched it yet. */
const SIMPLE: Record<string, Test> = {
  root: ({ parentNode }) => parentNode !== null && !isElement(parentNode),
  'first-child': placeTest(isFirst, false, false),
  'last-child': placeTest(isFirst, true, false),
  'first-of-type': placeTest(isFirst, false, true),
  'last-of-type': placeTest(isFirst, true, true),
  'only-child': (element) => siblingsOf(element).length === 1,
  'only-of-type': (element) =>
    siblingsOf(element).filter(({ tagName }) => tagName === element.tagName).length === 1,
  empty: isEmpty,
  link: isLink,
  'any-link': isLink,
  open: (element) => attributeOf(element, 'open') !== undefined,
  checked: (element) => attributeOf(element, 'checked') !== undefined,
  hover: never,
  active: never,
  focus: never,
  'focus-within': never,
  'focus-visible': never,
  visited: never,
  target: never,
  'popover-open': never,
  modal: never,
  fullscreen: never,
  host: never,
}

const PLACES: Record<string, [fromEnd: boolean, sameName: boolean]> = {
  'nth-child': [false, false],
  'nth-last-child': [true, false],
  'nth-of-type': [false, true],
  'nth-last-of-type': [true, true],
}

function languageTest(text: string): Test {
  const wanted = splitItems(text).map((item) => item.text.trim().replace(/["']/g, '').toLowerCase())
  return (element) => {
    let current: HtmlElement | undefined = element
    while (current && attributeOf(current, 'lang') === undefined) current = parentOf(current)
    const language = current && attributeOf(current, 'lang')!.toLowerCase()
    return wanted.some((one) => language === one || language?.startsWith(`${one}-`))
  }
}

/** A pseudo-class with its specificity, or nothing when this file does not know it. */
function pseudoClass(name: string, content: string | undefined): [Test, number] | undefined {
  if (content === undefined) {
    const test = Object.hasOwn(SIMPLE, name) ? SIMPLE[name] : undefined
    return test && [test, 1000]
  }
  if (Object.hasOwn(PLACES, name)) {
    const fits = positionTest(content)
    return fits && [placeTest(fits, ...PLACES[name]!), 1000]
  }
  if (name === 'lang') return [languageTest(content), 1000]
  if (!/^(?:is|where|not|matches|-webkit-any)$/.test(name)) return undefined
  const list = parseSelectors(content)
  // Without one of its parts, `:not()` would match too much. The others only match too little.
  if (name === 'not' && list.length < splitItems(content).length) return undefined
  const some: Test = (element) => list.some((one) => matches(element, one))
  const specificity = name === 'where' ? 0 : Math.max(0, ...list.map((one) => one.specificity))
  return [name === 'not' ? (element) => !some(element) : some, specificity]
}

/** Finds the end of the parentheses that start at `from`. */
function closing(text: string, from: number): number {
  let depth = 0
  for (let i = from; i < text.length; i++) {
    const char = text[i]
    if (char === '\\') i++
    else if (char === '"' || char === "'") {
      for (i++; i < text.length && text[i] !== char; i++) if (text[i] === '\\') i++
    } else if (char === '(') depth++
    else if (char === ')' && --depth === 0) return i
  }
  return -1
}

function parseSelector(text: string): Selector | undefined {
  const compounds: Compound[] = [{ tests: [], relation: '' }]
  const token = new RegExp(
    [
      String.raw`\s*([>+~])\s*|(\s+)`,
      String.raw`(\*)`,
      `([.#]?)(${NAME})`,
      String.raw`\[\s*(${NAME})\s*(?:([~|^$*]?=)\s*("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[^\s"'\]]+)\s*([is])?\s*)?\]`,
      String.raw`:([a-z-]+)(\()?`,
    ].join('|'),
    'iy',
  )
  let specificity = 0
  let key = '*'
  while (token.lastIndex < text.length) {
    const match = token.exec(text)
    if (!match) return undefined
    const [, sign, space, all, kind, name, attribute, compare, value = '', flag, pseudo, open] = match
    const { tests } = compounds.at(-1)!
    if (sign || space) {
      if (tests.length === 0) return undefined
      key = '*'
      compounds.push({ tests: [], relation: sign ?? ' ' })
    } else if (all) tests.push(() => true)
    else if (name) {
      const wanted = unescapeCss(name)
      if (kind === '.') tests.push((element) => classesOf(element).has(wanted))
      else if (kind === '#') tests.push((element) => attributeOf(element, 'id') === wanted)
      else tests.push(({ tagName }) => tagName.toLowerCase() === wanted.toLowerCase())
      if (key === '*' || kind) key = kind ? kind + wanted : wanted.toLowerCase()
      specificity += kind === '#' ? 1e6 : kind === '.' ? 1000 : 1
    } else if (attribute) {
      const wanted = unescapeCss(/^["']/.test(value) ? value.slice(1, -1) : value)
      tests.push(attributeTest(unescapeCss(attribute), compare, wanted, flag?.toLowerCase() === 'i'))
      specificity += 1000
    } else {
      const end = open ? closing(text, token.lastIndex - 1) : token.lastIndex
      if (end === -1) return undefined
      const found = pseudoClass(pseudo!.toLowerCase(), open && text.slice(token.lastIndex, end))
      if (!found) return undefined
      if (open) token.lastIndex = end + 1
      tests.push(found[0])
      specificity += found[1]
    }
  }
  return compounds.at(-1)!.tests.length > 0 ? { compounds, key, specificity } : undefined
}

/** The keys of all selectors that can match an element. */
export const keysOf = (element: HtmlElement): string[] => [
  '*',
  element.tagName.toLowerCase(),
  `#${attributeOf(element, 'id') ?? ''}`,
  ...[...classesOf(element)].map((name) => `.${name}`),
]

/** Reads a list of selectors. Those for `::before` and others that this file does not know are left out. */
export const parseSelectors = (text: string): Selector[] =>
  splitItems(text).flatMap((item) => parseSelector(item.text.trim()) ?? [])

function matchesFrom(element: HtmlElement, compounds: Compound[], index: number): boolean {
  const { tests, relation } = compounds[index]!
  if (!tests.every((test) => test(element))) return false
  if (index === 0) return true
  const fits = (one: HtmlElement | undefined): boolean =>
    one !== undefined && matchesFrom(one, compounds, index - 1)
  if (relation === '>') return fits(parentOf(element))
  if (relation === ' ') {
    for (let one = parentOf(element); one; one = parentOf(one)) if (fits(one)) return true
    return false
  }
  const siblings = siblingsOf(element)
  const before = siblings.slice(0, siblings.indexOf(element))
  return relation === '+' ? fits(before.at(-1)) : before.some(fits)
}

export const matches = (element: HtmlElement, { compounds }: Selector): boolean =>
  matchesFrom(element, compounds, compounds.length - 1)
