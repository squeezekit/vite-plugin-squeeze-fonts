import { describe, expect, it } from 'vite-plus/test'
import { addToLists, fallbackFace, readChoices, type Choice } from '../src/fallback.ts'
import { familyName, fontFaces, splitItems } from '../src/syntax.ts'
import { ASCII, face, fixture, page, testFont } from './helpers.ts'

const add = (css: string, name = 'Open Sans'): string =>
  addToLists(css, new Map([[name.toLowerCase(), name]]))
const choose = (css: string): Choice | undefined => {
  const choices = new Map<string, Choice>()
  readChoices(css, new Set(['open sans']), choices)
  return choices.get('open sans')
}

describe('syntax', () => {
  it('finds @font-face rules, but not in comments and texts', () => {
    const css = `/* @font-face { } */ a { content: "@font-face { }" } @media print { @FONT-FACE{src:url(a}b.woff2)} }
      @font-face { font-family: "}"; }`
    expect(fontFaces(css).map(({ body }) => body.trim())).toEqual(['src:url(a}b.woff2)', 'font-family: "}";'])
  })

  it('splits lists', () => {
    expect(splitItems(`"a,b", c\\,d, e(f, g)`).map(({ text }) => text.trim())).toEqual([
      '"a,b"',
      'c\\,d',
      'e(f, g)',
    ])
  })

  it.each([
    [`"Open Sans"`, 'Open Sans'],
    [`'Open Sans'`, 'Open Sans'],
    ['Open   Sans ', 'Open Sans'],
    [String.raw`\31 23`, '123'],
  ])('reads the name %s', (text, name) => {
    expect(familyName(text)).toBe(name)
  })
})

describe('addToLists', () => {
  it.each([
    [`a{font-family:'Open Sans',serif}`, `a{font-family:'Open Sans',"Open Sans Fallback",serif}`],
    [`a{font-family:Open Sans}`, `a{font-family:Open Sans,"Open Sans Fallback"}`],
    [`a{font-family:x,open sans,y}`, `a{font-family:x,open sans,"Open Sans Fallback",y}`],
    [`a{font-family:"Open Sans" !important}`, `a{font-family:"Open Sans","Open Sans Fallback" !important}`],
    [`a{font:700 1rem/1.5 "Open Sans",serif}`, `a{font:700 1rem/1.5 "Open Sans","Open Sans Fallback",serif}`],
    [`a{font:1rem Open Sans}`, `a{font:1rem Open Sans,"Open Sans Fallback"}`],
    [`:root{--x:"Open Sans",serif}`, `:root{--x:"Open Sans","Open Sans Fallback",serif}`],
    [`:root{--font:"Open Sans"}`, `:root{--font:"Open Sans","Open Sans Fallback"}`],
  ])('changes %s', (css, expected) => {
    expect(add(css)).toBe(expected)
  })

  it.each([
    `a{font-family:My Open Sans,serif}`,
    `a{font-family:"Open Sans Condensed",serif}`,
    `a{content:"Open Sans",serif}`,
    `:root{--label:"Open Sans"}`,
    `a{font-family:"Open Sans","My Fallback",serif}`,
    `@font-face{font-family:"Open Sans";src:url(a.woff2)}`,
  ])('leaves %s', (css) => {
    expect(add(css)).toBe(css)
  })
})

describe('readChoices', () => {
  it.each([
    [`a{font-family:"Open Sans",Georgia,serif}`, 'Georgia'],
    [`a{font-family:"Open Sans",serif}`, 'Times New Roman'],
    [`a{font-family:"Open Sans",Unknown,ui-monospace}`, 'Courier New'],
    [`a{font:1rem "Open Sans",system-ui}`, 'Arial'],
    [`:root{--a:"Open Sans",sans-serif}`, 'Arial'],
    [`a{font-family:"Open Sans",cursive}`, false],
    [`a{font-family:"Open Sans"}b{font-family:"Open Sans",serif}`, 'Times New Roman'],
    [`a{font-family:serif,"Open Sans"}`, undefined],
  ])('reads %s', (css, expected) => {
    expect(choose(css)).toBe(expected)
  })
})

describe('fallback fonts in a build', () => {
  const files = (css: string) => ({
    'index.html': page(),
    'app.css': css,
    'test.ttf': testFont(ASCII, { width: 600 }),
    'bold.ttf': testFont(ASCII, { width: 700 }),
  })
  const build = async (css: string, options = {}): Promise<string> =>
    (await (await fixture(files(css), options)).build()).read(/\.css$/)

  it('takes up as much room as the web font', async () => {
    const css = await build(`${face('Test', './test.ttf')}a { font-family: Test, 'Courier New', monospace }`)
    // Letters of the web font have 600 of 1000 units, and those of Courier New have 0.6001.
    expect(css).toContain('font-family:"Test Fallback";src:local("Courier New");size-adjust:99.98%')
    expect(css).toContain('ascent-override:90.02%;descent-override:20%;line-gap-override:0%')
    expect(css).toMatch(/font-family:Test,"Test Fallback",\s*Courier New/)
  })

  it('has its own rule for bold text', async () => {
    const css = await build(
      `${face('Test', './test.ttf')}${face('Test', './bold.ttf', 'font-weight: 700')}a { font-family: Test, serif }`,
    )
    expect(css).toMatch(/"Test Fallback";src:local\("Times New Roman"\);size-adjust:147\.49%/)
    expect(css).toMatch(
      /"Test Fallback";font-weight:700;src:local\("Times New Roman Bold"\);size-adjust:161\.74%/,
    )
  })

  it('can use another font, or none', async () => {
    const css = `${face('Test', './test.ttf')}a { font-family: Test, serif }`
    expect(await build(css, { fallback: 'Georgia' })).toContain('local("Georgia")')
    expect(await build(css, { fallback: false })).not.toContain('Fallback')
    expect(await build(css.replace('serif', 'cursive'))).not.toContain('Fallback')
  })

  it('does not replace a fallback of the author', async () => {
    const css = await build(
      `${face('Test', './test.ttf')}@font-face { font-family: 'Test Fallback'; src: local('Verdana') } a { font-family: Test, 'Test Fallback', serif }`,
    )
    expect(css.match(/@font-face/g)).toHaveLength(2)
    expect(css).not.toContain('size-adjust')
  })

  it('only shows characters that the web font has', async () => {
    const css = await build(`${face('Test', './test.ttf')}a { font-family: Test }`)
    expect(css).toMatch(/local\("Arial"\),local\("Roboto"\);.*;unicode-range:U\+20-7E\}/)
  })

  it('writes names with quotes correctly', () => {
    const metrics = { width: 0.5, ascent: 1, descent: 0.2, lineGap: 0 }
    expect(fallbackFace('A "B"', 'Arial', metrics, false, 'U+20')).toContain(
      String.raw`font-family:"A \"B\" Fallback"`,
    )
  })
})
