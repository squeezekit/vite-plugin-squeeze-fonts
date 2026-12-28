import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { describe, expect, it } from 'vite-plus/test'
import {
  BROWSER_STYLE,
  Cascade,
  matchesMedia,
  readStylesheet,
  type Screen,
  type TextStyle,
} from '../src/cascade.ts'
import {
  attributeOf,
  isElement,
  keysOf,
  matches,
  parseSelectors,
  type HtmlElement,
} from '../src/selectors.ts'

const PHONE: Screen = { width: 390, height: 844, touch: true }
const LAPTOP: Screen = { width: 1440, height: 900, touch: false }

function elements(node: DefaultTreeAdapterTypes.Node): HtmlElement[] {
  const inside = 'childNodes' in node ? node.childNodes.flatMap(elements) : []
  return isElement(node) ? [node, ...inside] : inside
}

const byId = (html: string, id: string): HtmlElement =>
  elements(parse(html)).find((element) => attributeOf(element, 'id') === id)!

/** The style of `#x`. */
function styleOf(css: string | string[], html: string, screen = LAPTOP): TextStyle {
  const sheets = [css].flat().map((text) => ({ styles: readStylesheet(text), media: '' }))
  const cascade = new Cascade(sheets, screen)
  const from = (element: HtmlElement): TextStyle =>
    cascade.styleOf(element, isElement(element.parentNode) ? from(element.parentNode) : BROWSER_STYLE)
  return from(byId(html, 'x'))
}

describe('selectors', () => {
  const html = `<main class="a md:b" data-v-1f="Q r"><p>1</p><p id="x" class="c" lang="tr-TR">2</p><p></p><a href="/">3</a></main>`

  it.each([
    'p',
    '*',
    '#x',
    '.a .c',
    '.a > .c',
    'body .c',
    'p + p',
    'p ~ p',
    String.raw`.md\:b > p`,
    '[data-v-1f] .c',
    '[data-v-1f="q R" i] > .c',
    '[data-v-1f~=r] .c',
    ':root p',
    'p:nth-child(2)',
    'p:nth-child(even)',
    'p:nth-child(-n+2)',
    'p:nth-last-of-type(2)',
    ':is(h1, p).c',
    ':not(.a, h1).c',
    'p:not(:hover)',
    'p:not(:first-child):not(:empty)',
    ':lang(tr)',
  ])('%s matches', (selector) => {
    const [parsed] = parseSelectors(selector)
    // The cascade only compares selectors with a key of the element.
    expect(keysOf(byId(html, 'x'))).toContain(parsed!.key)
    expect(matches(byId(html, 'x'), parsed!)).toBe(true)
  })

  it.each([
    'h1',
    '.a.c',
    'main > main p',
    'p:first-child',
    'p:last-of-type',
    'p:hover',
    '.b',
    ':not(p)',
    '[data-v-1f] > a',
    ':empty',
    'p:nth-child(3n+1)',
    ':lang(t)',
  ])('%s does not match', (selector) => {
    const [parsed] = parseSelectors(selector)
    expect(matches(byId(html, 'x'), parsed!)).toBe(false)
  })

  it('leaves out what it does not know', () => {
    expect(parseSelectors('p::before, p:unknown, p:not(:unknown), p:nth-child(2 of .a), > p')).toEqual([])
    expect(parseSelectors('p:before, p')).toHaveLength(1)
  })
})

describe('media queries', () => {
  it.each([
    ['', true, true],
    ['screen', true, true],
    ['print', false, false],
    ['(min-width: 640px)', false, true],
    ['(width >= 40rem)', false, true],
    ['(400px <= width < 1000px)', false, false],
    ['only screen and (max-width: 600px)', true, false],
    ['not all and (min-width: 640px)', true, false],
    ['not (min-width: 640px)', true, false],
    ['print, (hover: hover)', false, true],
    ['((min-width: 640px) or (pointer: coarse))', true, true],
    ['(prefers-color-scheme: dark)', false, false],
    ['(something: new)', false, false],
  ])('%s', (query, phone, laptop) => {
    expect([matchesMedia(query, PHONE), matchesMedia(query, LAPTOP)]).toEqual([phone, laptop])
  })
})

describe('the cascade', () => {
  it('knows the styles of browsers', () => {
    expect(styleOf('', '<h1><em id="x">')).toMatchObject({ weight: 700, italic: true, family: '' })
    expect(styleOf('body { font-family: A }', '<button id="x">').family).toBe('system-ui')
    expect(styleOf('body { font-family: A } button { font: inherit }', '<button id="x">').family).toBe('A')
    expect(styleOf('', '<p hidden id="x">').gone).toBe(true)
    expect(styleOf('[hidden] { display: block }', '<p hidden id="x">').gone).toBe(false)
    expect(styleOf('@layer one { h1 { font-weight: 300 } }', '<h1 id="x">').weight).toBe(300)
  })

  it.each([
    ['the more exact selector', 'p.c { font-family: B } p { font-family: A }'],
    ['the later rule', 'p { font-family: A } p { font-family: B }'],
    ['the later rule, not the later class', '.d { font-family: A } .c { font-family: B }'],
    ['!important', 'p { font-family: B !important } #x { font-family: A }'],
    ['a rule without a layer', '@layer one { #x { font-family: A } } p { font-family: B }'],
    [
      'the layer that was named last',
      '@layer one, two; @layer two { p { font-family: B } } @layer one { #x { font-family: A } }',
    ],
    [
      'the first layer with !important',
      '@layer one { p { font-family: B !important } } p { font-family: A !important }',
    ],
    [
      'a layer over the layers in it',
      '@layer one { p { font-family: B } @layer sub { #x { font-family: A } } }',
    ],
    ['a nested rule', 'p { font-family: A; &.c { font-family: B } }'],
    ['a nested media query', 'p { font-family: A; @media screen { font-family: B } }'],
    ['the end of a rule over nested ones', 'p { @media screen { font-family: A } font-family: B }'],
    ['the short form', 'p { font-family: A; font: italic 700 1rem/1.5 B }'],
    ['the value of a variable', ':root { --f: B } p { font-family: var(--f) }'],
    ['the other value of a variable', 'p { font-family: var(--f, B) }'],
    ['a variable that needs another one', 'body { --g: B; --f: var(--g) } p { font-family: var(--f) }'],
    [
      'what is not in a comment or string',
      'p { font-family: B } p::after { content: "} p { font-family: A }" } /* p { font-family: A } */',
    ],
    [
      'what is not for other browsers',
      'p { font-family: B } @supports not (display: grid) { p { font-family: A } }',
    ],
    ['what is not in a container', 'p { font-family: B } @container (width > 1px) { p { font-family: A } }'],
  ])('prefers %s', (_, css) => {
    expect(styleOf(css, '<p class="c d" id="x">').family).toBe('B')
  })

  it('knows the order of layers in several stylesheets', () => {
    const sheets = [
      '@layer one, two;',
      '@layer two { p { font-family: B } }',
      '@layer one { #x { font-family: A } }',
    ]
    expect(styleOf(sheets, '<p id="x">').family).toBe('B')
    const unnamed = ['@layer { #x { font-family: A } }', '@layer { p { font-family: B } }']
    expect(styleOf(unnamed, '<p id="x">').family).toBe('B')
  })

  it('counts style attributes', () => {
    expect(styleOf('#x { font-weight: 300 }', '<p id="x" style="font-weight: 600">').weight).toBe(600)
  })

  it('inherits, and starts again with initial', () => {
    const css = 'body { font: italic 600 1rem A; visibility: hidden }'
    expect(styleOf(css, '<p id="x">')).toMatchObject({
      family: 'A',
      weight: 600,
      italic: true,
      visible: false,
    })
    expect(styleOf(`${css} p { all: initial }`, '<p id="x">')).toMatchObject({
      family: '',
      weight: 400,
      italic: false,
      visible: true,
    })
    expect(styleOf(`${css} p { font-family: var(--missing) }`, '<p id="x">').family).toBe('A')
    expect(styleOf('b { font-weight: bolder }', '<h1><b id="x">').weight).toBe(900)
  })

  it('reads all forms of the short form', () => {
    const family = (font: string): string => styleOf(`p { font: ${font} }`, '<p id="x">').family
    for (const font of [
      '1rem A, serif',
      '12px/1.5 A, serif',
      '12px / 1.5 A, serif',
      'small-caps bold large A, serif',
    ]) {
      expect(family(font), font).toBe('A, serif')
    }
    expect(family('clamp(1rem, 2vw, 3rem)/1.2 "A B", serif')).toBe('"A B", serif')
    expect(family('caption')).toBe('')
  })

  it('only has the fonts for a screen', () => {
    const face = '@font-face { font-family: A; src: url(a.woff2) }'
    const css = `@media print { ${face} } @media (min-width: 640px) { ${face} }`
    const count = (text: string, media: string, screen: Screen): number =>
      new Cascade([{ styles: readStylesheet(text), media }], screen).faces.length
    expect(count(css, '', LAPTOP)).toBe(1)
    expect(count(css, '', PHONE)).toBe(0)
    expect(count(face, 'print', LAPTOP)).toBe(0)
  })
})
