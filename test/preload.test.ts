import path from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { toWoff2 } from '../src/font.ts'
import type { FontOptions } from '../src/index.ts'
import {
  ASCII,
  POLISH,
  TURKISH,
  builtFaces,
  face,
  fixture,
  page,
  testFont,
  textOf,
  type Files,
  type Output,
} from './helpers.ts'

const CYRILLIC = textOf(Array.from({ length: 64 }, (_, i) => 0x410 + i))
const ALL = `${ASCII}${TURKISH}${POLISH}${CYRILLIC}`
const TEXT = '<p>Merhaba, bugün hava çok güzel.</p>'
const body = `${face('Test', './test.ttf')}body { font-family: 'Test', Georgia, serif }`
const preload = { preload: true }

const site = (more: Files = {}): Files => ({
  'index.html': page(TEXT, 'tr'),
  'app.css': body,
  'test.ttf': testFont(ALL),
  ...more,
})

const hrefs = (html: string): string[] =>
  Array.from(html.matchAll(/<link rel="preload" as="font"[^>]* href="([^"]+)">/g), ([, href]) => href!)

/** The names of the fonts with a link, without their hashes. */
const fonts = async (output: Output, name = 'index.html'): Promise<string[]> =>
  hrefs(await output.read(name)).map((href) => path.basename(href).replace(/-[\w-]{8}(?=\.)/, ''))

async function run(files: Files, options: FontOptions = {}): Promise<{ names: string[]; log: string }> {
  const { build, messages } = await fixture(files, { ...preload, ...options })
  const names = await fonts(await build())
  return { names, log: messages.join('\n') }
}

describe('preload', () => {
  it('is off without the option, and changes no names of files', async () => {
    const off = await (await fixture(site())).build()
    const on = await (await fixture(site(), preload)).build()
    expect(hrefs(await off.read('index.html'))).toEqual([])
    expect(on.files.toSorted()).toEqual(off.files.toSorted())
    expect(await on.read(/\.css$/)).toBe(await off.read(/\.css$/))
  })

  it('loads the first file of a font, behind the CSS', async () => {
    const { build, messages } = await fixture(site(), preload)
    const output = await build()
    const [first] = (await builtFaces(await output.read(/\.css$/), output.dir)).filter(({ shown }) =>
      shown.includes('a'),
    )
    expect(await output.read('index.html')).toMatch(
      new RegExp(
        String.raw`<link rel="stylesheet"[^>]*>\n  <link rel="preload" as="font" type="font/woff2" crossorigin href="/${first!.file}">`,
      ),
    )
    expect(await fonts(output)).toEqual(['test.woff2'])
    expect(messages.join('\n')).toContain('1 preload link in 1 page')
  })

  it('works with <style>, and with the start of files from Windows', async () => {
    const html = `\ufeff<!doctype html>\r\n<html lang="tr">\r\n<head>\r\n<style>${body}</style>\r\n</head>\r\n<body>ğ😀${TEXT}</body>\r\n</html>`
    const { build } = await fixture(site({ 'index.html': html }), preload)
    const result = await (await build()).read('index.html')
    expect(result).toMatch(/<\/style>\r?\n  <link rel="preload" as="font" [^>]+>\r?\n<\/head>/)
  })

  it('does not add a second link', async () => {
    const own = '<link rel="preload" as="font" type="font/ttf" href="/test.ttf" crossorigin>'
    const { build } = await fixture(
      site({ 'index.html': page(TEXT, 'tr').replace('<link', `${own}<link`) }),
      preload,
    )
    const html = await (await build()).read('index.html')
    expect(html.match(/rel="preload"/g)).toHaveLength(1)
  })

  it('has no link for the second file, also when the text needs it', async () => {
    const { build } = await fixture(site(), preload, [
      { name: 'text', transformIndexHtml: (html) => html.replace('</p>', ` ${CYRILLIC.repeat(3)}</p>`) },
    ])
    const output = await build()
    expect(output.files.join()).toContain('test-rest')
    expect(await fonts(output)).toEqual(['test.woff2'])
  })
})

describe('the fonts of the first view', () => {
  const many = (css: string): Files => ({
    'app.css':
      ['Test', 'Two', 'Three'].map((name) => face(name, `./${name.toLowerCase()}.ttf`)).join('') +
      face('Test', './bold.ttf', 'font-weight: 700;') +
      css,
    'two.ttf': testFont(ALL, { width: 400 }),
    'three.ttf': testFont(ALL, { width: 300 }),
    'bold.ttf': testFont(ALL, { width: 600 }),
  })

  it.each([
    ['the weight of a heading', 'body { font-family: Test }', '<h1>Merhaba</h1>', ['bold']],
    [
      'what the text uses, and not all rules',
      'body { font-family: Test } .x { font-family: Two }',
      TEXT,
      ['test'],
    ],
    [
      'the most important ones first',
      'body { font-family: Test } h1 { font-family: Two; font-weight: 400 }',
      `${TEXT}<h1>Merhaba dünya</h1>`,
      ['two', 'test'],
    ],
    [
      'two at most',
      'body { font-family: Test } i { font-family: Two } b { font-family: Three }',
      `${TEXT}${TEXT}<i>Merhaba, bugün</i><b>Merhaba</b>`,
      ['test', 'two'],
    ],
    [
      'no fonts for a few letters',
      'body { font-family: Test } i { font-family: Two }',
      `<p>${'merhaba '.repeat(30)}</p><i>ab</i>`,
      ['test'],
    ],
    [
      'no fonts of hidden text',
      'body { font-family: Test } nav { font-family: Two; display: none } i { font-family: Three; visibility: hidden }',
      `<nav>${TEXT}</nav><i>${TEXT}</i>${TEXT}`,
      ['test'],
    ],
    [
      'no fonts of closed parts',
      'body { font-family: Test } details p { font-family: Two }',
      `<details><summary>Merhaba</summary>${TEXT}</details>`,
      ['test'],
    ],
    [
      'no fonts from further down',
      'body { font-family: Test } footer { font-family: Two }',
      `<p>${'merhaba '.repeat(200)}</p><footer>${TEXT.repeat(20)}</footer>`,
      ['test'],
    ],
    [
      'only what phones and laptops need',
      'body { font-family: Test } @media (min-width: 800px) { h1 { font-family: Two } }',
      `<h1>Merhaba</h1>${TEXT}`,
      ['test'],
    ],
  ])('has %s', async (_, css, html, expected) => {
    const { names } = await run(site({ ...many(css), 'index.html': page(html, 'tr') }))
    expect(names).toEqual(expected.map((name) => `${name}.woff2`))
  })

  it.each<[string, string, Files]>([
    [
      'its first text needs no font of this build',
      'fonts that nothing uses',
      { 'app.css': face('Test', './test.ttf') },
    ],
    [
      'visitors who have the font "Inter" do not load "Test"',
      'a font of the visitor in front',
      { 'app.css': body.replace("'Test', Georgia", 'Inter, Test') },
    ],
    [
      'visitors who have the font "Test" do not load a file for it',
      'local()',
      { 'app.css': body.replace('src: ', "src: local('Test'), ") },
    ],
    [
      'its font is a part of the CSS',
      'a small font that Vite puts into the CSS',
      { 'app.css': body.replace('test.ttf', 'small.ttf'), 'small.ttf': testFont('Merhab') },
    ],
    [
      'phones and laptops need different fonts',
      'other fonts on a phone',
      many(
        'body { font-family: Test } @media (min-width: 800px) { body { font-family: Two } } p { font-weight: 400 }',
      ),
    ],
    [
      'several fonts of "Test" fit the weight 400',
      'rules that overlap',
      {
        'app.css': face('Test', './two.ttf', 'font-weight: 300 600;') + body,
        'two.ttf': testFont(ALL, { width: 400 }),
      },
    ],
    [
      'cannot read its stylesheet https://example.com/a.css',
      'CSS from another server',
      {
        'index.html': page(TEXT).replace(
          '<link',
          '<link rel="stylesheet" href="https://example.com/a.css"><link',
        ),
      },
    ],
  ])('says "%s" for %s', async (reason, _, files) => {
    const { names, log } = await run(site(files))
    expect(names).toEqual([])
    expect(log).toContain(`no preload link in index.html: ${reason}`)
  })

  it('takes the last one of two rules for the same letters', async () => {
    const css = face('Test', './old.ttf') + body
    const { names } = await run(site({ 'app.css': css, 'old.ttf': testFont(ALL, { width: 300 }) }))
    expect(names).toEqual(['test.woff2'])
  })

  it('knows that font services only have fonts', async () => {
    const service = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">'
    const { names } = await run(site({ 'index.html': page(TEXT).replace('<link', `${service}<link`) }))
    expect(names).toEqual(['test.woff2'])
  })

  it('leaves out fonts that would hold up the page', async () => {
    const letters = textOf(Array.from({ length: 1500 }, (_, i) => 0x4e00 + i))
    const { names, log } = await run(site({ 'test.ttf': testFont(ASCII + letters) }), { characters: 'all' })
    expect(names).toEqual([])
    expect(log).toMatch(/test-[\w-]+\.woff2 is too large to load before the page/)
  })
})

describe('pages that scripts fill', () => {
  const empty = page('<div id="app"></div><script type="module" src="/main.js"></script>', 'tr')
  const files = site({ 'index.html': empty, 'main.js': 'document.body.append("Merhaba")' })

  it('gets the font of the element that they fill, in the letters of its language', async () => {
    const css =
      face('Test', './latin.ttf', 'unicode-range: U+0-FF, U+131;') +
      face('Test', './more.ttf', 'unicode-range: U+100-130, U+132-24F;') +
      face('Test', './cyrillic.ttf', 'unicode-range: U+400-4FF;') +
      face('Title', './title.ttf') +
      '#app { font-family: Test } h1 { font-family: Title }'
    const { names } = await run({
      ...files,
      'app.css': css,
      'latin.ttf': testFont(ALL),
      'more.ttf': testFont(ALL, { width: 400 }),
      'cyrillic.ttf': testFont(ALL, { width: 300 }),
      'title.ttf': testFont(ALL, { width: 600 }),
    })
    expect(names).toEqual(['latin.woff2', 'more.woff2'])
  })

  it('gets nothing when the page sets no font', async () => {
    const { names, log } = await run({ ...files, 'app.css': body.replace('body {', '.card {') })
    expect(names).toEqual([])
    expect(log).toContain('scripts write its text, and the page itself sets no font of this build')
  })
})

describe('URLs and other options', () => {
  const pages: Files = {
    'about/team/index.html': page(TEXT, 'tr'),
  }

  it.each<[string, Parameters<Awaited<ReturnType<typeof fixture>>['build']>[0], string]>([
    ['base ./', { base: './' }, '../../assets/'],
    ['base /shop/', { base: '/shop/' }, '/shop/assets/'],
    ['base on another server', { base: 'https://cdn.example.com/x/' }, 'https://cdn.example.com/x/assets/'],
    [
      'renderBuiltUrl, with other URLs in HTML and CSS',
      {
        experimental: {
          renderBuiltUrl: (name, { hostType }) =>
            hostType === 'html' ? `https://cdn.example.com/${name}?page` : { relative: true },
        },
      },
      'https://cdn.example.com/assets/',
    ],
  ])('works with %s, in each page', async (_, config, start) => {
    const { build, root } = await fixture(site(pages), preload)
    const input = ['index.html', 'about/team/index.html'].map((name) => path.join(root, name))
    const output = await build({ ...config, build: { rolldownOptions: { input } } })
    const [href, ...others] = hrefs(await output.read('about/team/index.html'))
    expect(others).toEqual([])
    expect(href).toMatch(new RegExp(`^${start.replaceAll('.', String.raw`\.`)}test-[\\w-]{8}\\.woff2$`))
    expect(output.files).toContain(`assets/${path.basename(href!)}`)
    expect(await fonts(output)).toEqual(['test.woff2'])
  })

  it('keeps the query that a URL has in the CSS', async () => {
    const { build } = await fixture(site(), preload)
    const output = await build({ experimental: { renderBuiltUrl: (name) => `/${name}?a=1&b=2` } })
    expect(hrefs(await output.read('index.html'))[0]).toMatch(/^\/assets\/test-[\w-]{8}\.woff2\?a=1&amp;b=2$/)
    expect(await output.read(/\.css$/)).toMatch(/test-[\w-]{8}\.woff2\?a=1&b=2/)
  })

  it('works with public files, which stay as they are', async () => {
    const woff2 = Buffer.from(await toWoff2(testFont(ASCII)))
    const { build } = await fixture(
      site({
        'index.html': page(TEXT).replace('/app.css', '/old.css'),
        'public/old.css': face('Test', 'fonts/a.woff2') + 'p { font-family: Test }',
        'public/fonts/a.woff2': woff2,
        'main.css': body,
        'index.js': "import './main.css'",
      }),
      preload,
    )
    const output = await build({ build: { rolldownOptions: { input: ['index.html', 'index.js'] } } })
    expect(hrefs(await output.read('index.html'))).toEqual(['/fonts/a.woff2'])
  })

  it('works with app', async () => {
    const { build } = await fixture(site(), { ...preload, app: true })
    const output = await build({ base: './' })
    const [href] = hrefs(await output.read('index.html'))
    expect(output.files.filter((name) => /\.(?:woff2|ttf)$/.test(name))).toEqual([href!.slice(2)])
  })

  it('can be used twice', async () => {
    const files = site({
      'app.css': `${face('Two', './two.ttf')}${body} h1 { font-family: Two }`,
      'two.ttf': testFont(ALL, { width: 400 }),
      'index.html': page(`<h1>Merhaba</h1>${TEXT}`, 'tr'),
    })
    const one = { exclude: '**/two.ttf' }
    const other = { include: '**/two.ttf' }
    for (const options of [
      [
        { ...one, ...preload },
        { ...other, ...preload },
      ],
      [{ ...one, ...preload }, other],
      [one, { ...other, ...preload }],
    ]) {
      const { build } = await fixture(files, options)
      const output = await build()
      const css = await output.read(/\.css$/)
      const links = hrefs(await output.read('index.html'))
      expect((await fonts(output)).toSorted()).toEqual(['test.woff2', 'two.woff2'])
      for (const href of links) expect(css).toContain(`url(${href})`)
    }
  })

  it('says when a build has no HTML files', async () => {
    const { build, messages } = await fixture(site({ 'main.js': "import './app.css'" }), preload)
    await build({ build: { rolldownOptions: { input: 'main.js' } } })
    expect(messages.join('\n')).toContain('this build has none')
  })
})
