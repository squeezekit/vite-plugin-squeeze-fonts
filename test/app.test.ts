import { stat } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { toWoff2 } from '../src/font.ts'
import type { FontOptions } from '../src/index.ts'
import { resolveOptions } from '../src/options.ts'
import {
  ASCII,
  POLISH,
  TURKISH,
  builtFaces,
  codes,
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
const sorted = (text: string): string => textOf(codes(text).toSorted((a, b) => a - b))
const ttf = testFont(ALL)
const woff2 = Buffer.from(await toWoff2(ttf))
/** So large that Vite does not put it into the CSS. */
const old = (text: string): string => text + ' '.repeat(5000)

const app = { app: true }
const script = page('<script type="module" src="/main.js"></script>', 'tr')
const site = (more: Files = {}): Files => ({
  'index.html': page('<h1>Merhaba</h1>', 'tr'),
  'app.css': `${face('Test', './test.ttf')}h1 { font-family: 'Test', Georgia, serif }`,
  'test.ttf': ttf,
  ...more,
})

/** The fonts in the output, without their hashes. */
const fonts = ({ files }: Output): string[] =>
  files
    .filter((name) => /\.(?:woff2?|ttf|eot|svg)$/.test(name))
    .map((name) => path.basename(name).replace(/-[\w-]{8}(?=\.)/, ''))
    .toSorted()

describe('app', () => {
  it('makes one file of each font, with every character, and leaves the original out', async () => {
    const { build } = await fixture(site(), app)
    const output = await build()
    expect(fonts(output)).toEqual(['test.woff2'])
    const css = await output.read(/\.css$/)
    const [only, ...others] = await builtFaces(css, output.dir)
    expect(others).toEqual([])
    expect(only!.ranges).toBeUndefined()
    expect(sorted(only!.shown)).toBe(sorted(ALL))
    expect(css).toContain('font-family:"Test Fallback"')
  })

  it('keeps the originals of a website', async () => {
    const { build } = await fixture(site(), { characters: 'all' })
    expect(fonts(await build())).toEqual(['test.ttf', 'test.woff2'])
  })

  it('divides a font when the author wants it', async () => {
    const files = site({
      'app.css': face('Test', './test.ttf') + face('Names', './names.ttf'),
      'names.ttf': testFont(ALL, { width: 400 }),
    })
    const { build } = await fixture(files, { ...app, families: { Test: { characters: 'split' } } })
    expect(fonts(await build())).toEqual(['names.woff2', 'test-rest.woff2', 'test.woff2'])
  })

  it('leaves out fonts that the site does not need at all', async () => {
    const css = face('Test', './test.ttf') + face('Test', './arrows.ttf', 'unicode-range: U+2190-21FF;')
    const files = site({ 'app.css': css, 'arrows.ttf': testFont('←↑→↓', { width: 400 }) })
    const { build } = await fixture(files, { ...app, characters: 'used' })
    expect(fonts(await build())).toEqual(['test.woff2'])
  })

  it('removes the originals from the manifest too', async () => {
    const files = site({ 'index.html': script, 'main.js': "import './app.css'\nconsole.log(1)" })
    const { build } = await fixture(files, app)
    const output = await build({ build: { manifest: true } })
    const manifest = JSON.parse(await output.read('.vite/manifest.json')) as Record<
      string,
      { file: string; assets?: string[] }
    >
    const named = Object.values(manifest).flatMap(({ file, assets = [] }) => [file, ...assets])
    expect(named.some((name) => name.endsWith('.woff2'))).toBe(true)
    for (const name of named) expect(output.files, name).toContain(name)
  })

  it.each<[string, Files]>([
    ['a script', { 'index.html': script, 'main.js': "import url from './test.ttf?url'\nconsole.log(url)" }],
    ['a link', { 'index.html': page('<link rel="prefetch" href="/test.ttf" as="font">', 'tr') }],
    [
      'a stylesheet inside of a script',
      {
        'index.html': script,
        'main.js': "import css from './other.css?inline'\nconsole.log(css)",
        'other.css': face('Other', './test.ttf'),
      },
    ],
    [
      'a font that stayed as it was',
      {
        'app.css': `${face('Test', './test.ttf')}@font-face { font-family: Other; src: url(https://example.com/a.woff2), url(./test.ttf) }`,
      },
    ],
  ])('keeps an original that %s uses', async (_, more) => {
    const { build } = await fixture(site(more), app)
    const output = await build({ build: { manifest: true, cssMinify: false } })
    expect(fonts(output)).toEqual(['test.ttf', 'test.woff2'])
    expect(await output.read('.vite/manifest.json')).toMatch(/assets\/test-[\w-]{8}\.ttf/)
  })

  it('keeps a font whose license forbids changes', async () => {
    const { build } = await fixture(site({ 'test.ttf': testFont(ALL, { fsType: 0x100 }) }), app)
    expect(fonts(await build())).toEqual(['test.ttf'])
  })
})

describe('other formats of a font in an app', () => {
  const formats = (first: string): string => `@font-face { font-family: Test; src: url(./test.eot);
    src: url('./test.eot?#iefix') format('embedded-opentype'), ${first} url(./test.woff) format('woff'),
      url(./test.ttf) format('truetype'), url('./test.svg#test') format('svg') }`
  const files = (first: string): Files =>
    site({
      'app.css': formats(first),
      'test.eot': old('eot'),
      'test.svg': old('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      'test.woff': testFont(ALL, { width: 501 }),
      'test.woff2': woff2,
    })
  const first = "url(./test.woff2) format('woff2'),"

  it('go with the original', async () => {
    const { build } = await fixture(files(''), app)
    expect(fonts(await build())).toEqual(['test.woff2'])
  })

  it('go when the WOFF2 file stays as it is', async () => {
    const { build } = await fixture(files(first), app)
    const output = await build()
    expect(fonts(output)).toEqual(['test.woff2'])
    const [only, ...others] = await builtFaces(await output.read(/\.css$/), output.dir)
    expect(others).toEqual([])
    expect(only!.src).toMatch(/^url\([^)]+\.woff2["']?\)\s*format\("woff2"\)$/)
    expect(only!.bytes).toBe(woff2.length)
  })

  it('stay on a website, whose CSS file has another name', async () => {
    const website = await (await fixture(files(first), { characters: 'all' })).build()
    expect(fonts(website)).toEqual(['test.eot', 'test.svg', 'test.ttf', 'test.woff', 'test.woff2'])
    const inApp = await (await fixture(files(first), app)).build()
    const cssName = ({ files: names }: Output) => names.find((name) => name.endsWith('.css'))
    expect(cssName(inApp)).not.toBe(cssName(website))
  })

  it('stay when some web views need them', async () => {
    const css = `@font-face { font-family: Test; src: url(./test.woff2) format('woff2') tech(color-COLRv1), url(./test.ttf) }`
    const { build } = await fixture(site({ 'app.css': css, 'test.woff2': woff2 }), app)
    expect(fonts(await build())).toEqual(['test.ttf', 'test.woff2'])
  })

  it('are not preloaded any more', async () => {
    const preload = '<link rel="preload" href="/test.ttf" as="font" type="font/ttf" crossorigin>'
    const html = page('', 'tr').replace('<link', `${preload}<link`)
    const { build } = await fixture({ ...files(first), 'index.html': html }, app)
    const output = await build()
    expect(fonts(output)).toEqual(['test.woff2'])
    expect(await output.read('index.html')).toMatch(/href="\/assets\/test-[\w-]{8}\.woff2" as="font"/)
  })
})

describe('fonts of an app in the public folder', () => {
  const warning = 'also contains the originals'
  const { 'test.ttf': _, ...rest } = site({ 'app.css': face('Test', '/fonts/test.ttf') })
  const files: Files = { ...rest, 'public/fonts/test.ttf': ttf }

  it('are listed with their size', async () => {
    const { root, build, messages } = await fixture(files, app)
    expect(fonts(await build())).toEqual(['test.ttf', 'test.woff2'])
    const { size } = await stat(path.join(root, 'public/fonts/test.ttf'))
    const [message] = messages.filter((text) => text.includes(warning))
    expect(message).toContain(`(${(size / 1000).toFixed(1)} kB): public/fonts/test.ttf.`)
  })

  it('are not mentioned when they are not a problem', async () => {
    const website = await fixture(files)
    await website.build()
    const notCopied = await fixture(files, app)
    await notCopied.build({ build: { copyPublicDir: false } })
    const woff2Only = { 'app.css': face('Test', '/fonts/test.woff2'), 'public/fonts/test.woff2': woff2 }
    const used = await fixture({ ...rest, ...woff2Only }, app)
    await used.build()
    for (const { messages } of [website, notCopied, used]) expect(messages.join()).not.toContain(warning)
  })
})

describe('the defaults of an app', () => {
  const resolve = (options: unknown, env = {}) => resolveOptions(options as FontOptions, env)

  it('change only what the user did not set', () => {
    expect(resolve({})).toMatchObject({ app: false, characters: 'split' })
    expect(resolve(app)).toMatchObject({ app: true, characters: 'all', fallback: true })
    expect(resolve({ ...app, characters: undefined }).characters).toBe('all')
    expect(resolve({ ...app, characters: 'split' }).characters).toBe('split')
    expect(resolve(app, { SQUEEZEKIT_FONT_CHARACTERS: 'used' }).characters).toBe('used')
    const { families } = resolve({ ...app, families: { Inter: { keep: '₺' }, Lora: { characters: 'used' } } })
    expect(families.get('inter')!.characters).toBe('all')
    expect(families.get('lora')!.characters).toBe('used')
  })

  it('come with an environment variable too', () => {
    const on = resolve({}, { SQUEEZEKIT_FONT_APP: '1' })
    expect(on).toMatchObject({ app: true, characters: 'all' })
    const off = resolve(app, { SQUEEZEKIT_FONT_APP: '0' })
    expect(off).toMatchObject({ app: false, characters: 'split' })
    expect(() => resolve({ app: 'yes' })).toThrow('"app" must be true or false')
  })
})
