import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import squeezeImages from '@squeezekit/vite-plugin-squeeze-images'
import tailwindcss from '@tailwindcss/vite'
import type { Plugin } from 'vite'
import { describe, expect, it } from 'vite-plus/test'
import { COLOR_ID } from '../src/context.ts'
import { toWoff2 } from '../src/font.ts'
import { inRanges } from '../src/ranges.ts'
import { colorFont, painted } from './colors.ts'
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
  type BuiltFace,
  type Files,
  type Output,
} from './helpers.ts'

/** Enough letters that nobody needs, so that a second file is worth it. */
const CYRILLIC = textOf(Array.from({ length: 64 }, (_, i) => 0x410 + i))
const LATIN = textOf(Array.from({ length: 63 }, (_, i) => 0xc0 + i))
const ALL = `${ASCII}${TURKISH}${POLISH}${CYRILLIC}α`
const sorted = (text: string): string => textOf(codes(text).toSorted((a, b) => a - b))
const facesOf = async (output: Output, match: string | RegExp = /\.css$/): Promise<BuiltFace[]> =>
  builtFaces(await output.read(match), output.dir)
const byShown = (faces: BuiltFace[], char: string): BuiltFace[] =>
  faces.filter(({ shown }) => shown.includes(char))

const site = (more: Files = {}, lang = 'tr'): Files => ({
  'index.html': page('<h1>Merhaba</h1>', lang),
  'app.css': `${face('Test', './test.ttf')}h1 { font-family: 'Test', Georgia, serif }`,
  'test.ttf': testFont(ALL),
  ...more,
})

describe("characters: 'split'", () => {
  it('has every character in exactly one of two files', async () => {
    const { build } = await fixture(site())
    const faces = await facesOf(await build())
    expect(faces).toHaveLength(2)
    expect(sorted(faces.map(({ shown }) => shown).join(''))).toBe(sorted(ALL))
    for (const char of ALL) expect(byShown(faces, char)).toHaveLength(1)
    // `unicode-range` promises what the file has, and the accents that can stand for its letters.
    for (const { font, ranges } of faces) {
      const promised = ranges!.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i))
      expect(textOf(promised.filter((character) => !/\p{M}/u.test(textOf([character]))))).toBe(
        textOf(font.characters),
      )
    }
    expect(inRanges(byShown(faces, 'ń')[0]!.ranges!, 0x301)).toBe(true)
  })

  it('has the letters of the language in the first file', async () => {
    const { build } = await fixture(site())
    const faces = await facesOf(await build())
    const first = byShown(faces, 'a')[0]!
    for (const char of TURKISH) expect(first.shown).toContain(char)
    for (const char of `${POLISH.replace(/[óÓ]/g, '')}жα`) expect(first.shown).not.toContain(char)
    expect(first.src).toContain('format("woff2")')
  })

  it('has everything that the files of the site contain', async () => {
    const { build } = await fixture(site({ 'text.json': '"Łódź я"' }))
    const first = byShown(await facesOf(await build()), 'a')[0]!
    for (const char of 'ŁłódźЯя') expect(first.shown).toContain(char)
    expect(first.shown).not.toContain('ж')
  })

  it('prefers the languages of the options to those of the page', async () => {
    const { build } = await fixture(site(), { languages: ['pl'] })
    const first = byShown(await facesOf(await build()), 'a')[0]!
    for (const char of POLISH) expect(first.shown).toContain(char)
    expect(first.shown).not.toContain('ş')
  })

  it('only converts a font that has nothing to split', async () => {
    const { build } = await fixture(site({ 'test.ttf': testFont(ASCII + TURKISH) }))
    const output = await build()
    const [only, ...others] = await facesOf(output)
    expect(others).toEqual([])
    expect(only!.file).toMatch(/\.woff2$/)
    expect(only!.ranges).toBeUndefined()
    expect(sorted(only!.shown)).toBe(sorted(ASCII + TURKISH))
  })

  it('leaves a WOFF2 file alone when splitting does not help', async () => {
    const font = Buffer.from(await toWoff2(testFont(`${ASCII}${TURKISH}ж`)))
    const { build, messages } = await fixture(
      site({ 'test.woff2': font, 'app.css': face('Test', './test.woff2') }),
      { report: 'verbose' },
    )
    const [only, ...others] = await facesOf(await build())
    expect(others).toEqual([])
    expect(only!.bytes).toBe(font.length)
    expect(messages.join('\n')).toContain('a smaller file would not help')
  })

  it('stays within the unicode-range of the author', async () => {
    const css = face('Test', './test.ttf', 'unicode-range: U+0-FF, U+11E-131;')
    const { build } = await fixture(site({ 'app.css': css }), { languages: ['en'] })
    const faces = await facesOf(await build())
    const allowed = [...ALL].filter((char) => char <= 'ÿ' || (char >= '\u011e' && char <= '\u0131'))
    expect(sorted(faces.map(({ shown }) => shown).join(''))).toBe(sorted(allowed.join('')))
    expect(faces.flatMap(({ font }) => font.characters)).not.toContain('ж'.codePointAt(0))
  })

  it('finds letters whose accent is a character of its own', async () => {
    // The font has the accent, but its author did not add it to the range. Fontsource does this.
    const css = face('Test', './test.ttf', 'unicode-range: U+0-2FF;')
    const { build } = await fixture(
      site({ 'app.css': css, 'test.ttf': testFont(`${ALL}${LATIN}ţ\u0301\u0303`) }),
    )
    const faces = await facesOf(await build())
    const rest = byShown(faces, 'ñ')[0]!
    expect(rest.shown).not.toContain('n')
    // `n` and a loose tilde have to lead to `ñ`.
    expect(inRanges(rest.ranges!, 0x303)).toBe(true)
    // Safari looks for the tilde in the file of `n`, and Chrome must not see it there.
    const first = byShown(faces, 'n')[0]!
    expect(first.font.characters).toContain(0x303)
    expect(inRanges(first.ranges!, 0x303)).toBe(false)
  })

  it('keeps the other descriptors in both rules', async () => {
    const css = face('Test', './test.ttf', 'font-display: swap; font-weight: 700; font-style: italic;')
    const { build } = await fixture(site({ 'app.css': css }), { fallback: false })
    const text = await (await build()).read(/\.css$/)
    expect(text.match(/font-display:swap/g)).toHaveLength(2)
    expect(text.match(/font-weight:700/g)).toHaveLength(2)
    expect(text.match(/font-style:italic/g)).toHaveLength(2)
  })
})

describe("characters: 'all'", () => {
  it('loses nothing and uses one file', async () => {
    const { build } = await fixture(site(), { characters: 'all' })
    const [only, ...others] = await facesOf(await build())
    expect(others).toEqual([])
    expect(only!.ranges).toBeUndefined()
    expect(sorted(only!.shown)).toBe(sorted(ALL))
    expect(only!.src).toContain('.woff2')
  })

  it('can be set for one family', async () => {
    const { build } = await fixture(
      site({
        'app.css': face('Test', './test.ttf') + face('Names', './names.ttf'),
        'names.ttf': testFont(ALL, { width: 400 }),
      }),
      { families: { names: { characters: 'all' } } },
    )
    const faces = await facesOf(await build())
    expect(faces.map(({ family }) => family)).toEqual(['Test', 'Test', 'Names'])
  })
})

describe("characters: 'used'", () => {
  it('removes what the site does not need', async () => {
    const { build } = await fixture(site({ 'text.json': '"я"' }), { characters: 'used', keep: 'U+3B1' })
    const [only, ...others] = await facesOf(await build())
    expect(others).toEqual([])
    for (const char of `${ASCII}${TURKISH}яα`) expect(only!.shown).toContain(char)
    for (const char of 'łж') expect(only!.shown).not.toContain(char)
  })

  it('removes rules that the site does not need at all', async () => {
    const css =
      face('Test', './test.ttf', 'unicode-range: U+0-3FF;') +
      face('Test', './cyrillic.ttf', 'unicode-range: U+400-4FF;')
    const { build } = await fixture(site({ 'app.css': css, 'cyrillic.ttf': testFont(CYRILLIC) }), {
      characters: 'used',
    })
    const output = await build()
    const faces = await facesOf(output)
    expect(faces).toHaveLength(1)
    expect(byShown(faces, 'а')).toEqual([])
  })

  it('warns when the output still contains removed characters', async () => {
    const files = site({
      'index.html': page('<script type="module" src="/main.js"></script>', 'tr'),
      'main.js': "import { name } from 'names'\ndocument.title = name",
      'node_modules/names/package.json': '{ "name": "names", "main": "index.js", "type": "module" }',
      'node_modules/names/index.js': "export const name = 'Łukasz'",
    })
    const { build, messages } = await fixture(files, { characters: 'used' })
    await build()
    expect(messages.join('\n')).toContain('not in the fonts any more: Ł (Test)')
  })
})

describe('fonts for text with colors', () => {
  const colored = colorFont(`${ALL}\ue001`, { kind: 'COLR 1', shared: '\ue000' })
  const files = (more: Files = {}): Files => site({ 'test.ttf': colored, ...more })

  it('are divided like all others', async () => {
    const { build, messages } = await fixture(files())
    const faces = await facesOf(await build())
    expect(faces).toHaveLength(2)
    expect(sorted(faces.map(({ shown }) => shown).join(''))).toBe(sorted(`${ALL}\ue001`))
    const old = painted(colored)
    for (const { font, shown } of faces) {
      const now = painted(font.data)
      expect(font.colored).toBe(true)
      for (const char of shown) expect(now(char)).toBe(old(char))
    }
    expect(messages.join()).toContain('that only load with rare characters,')
  })

  it("only keep what the site needs with characters: 'used'", async () => {
    const { build } = await fixture(files(), { characters: 'used' })
    const [only, ...others] = await facesOf(await build())
    expect(others).toEqual([])
    expect(only!.shown).not.toContain('ж')
    expect(painted(only!.font.data)('ş')).toBe(painted(colored)('ş'))
  })

  it.each([
    [
      'a stylesheet',
      { 'app.css': `@import './more/fonts.css';`, 'more/fonts.css': face('Test', '../test.ttf') },
    ],
    [
      'a package',
      {
        'app.css': `@import url('test-font') layer(base);`,
        'node_modules/test-font/package.json': '{ "name": "test-font", "exports": "./index.css" }',
        'node_modules/test-font/index.css': face('Test', './files/test.ttf'),
        'node_modules/test-font/files/test.ttf': colored,
      },
    ],
    ['an address from the root', { 'app.css': face('Test', '/public.ttf'), 'public/public.ttf': colored }],
    [
      'a script',
      {
        'index.html': page('<script type="module" src="/main.js"></script>', 'tr'),
        'main.js': "import './app.css'",
        'app.css': face('Test', 'test.ttf?v=1'),
      },
    ],
  ])('are found in %s', async (_, more) => {
    const { build } = await fixture(files(more))
    expect(await facesOf(await build())).toHaveLength(2)
  })

  it('are found with a whole path', async () => {
    const { build, root } = await fixture(files())
    // In CSS, `\\` starts an escape.
    const file = path.join(root, 'test.ttf').replaceAll(path.sep, '/')
    await writeFile(path.join(root, 'app.css'), face('Test', file))
    expect(await facesOf(await build())).toHaveLength(2)
  })

  it('never stop a build while the plugin looks for them', async () => {
    const { build } = await fixture(
      files({ 'app.css': `@import '/broken.css';\n${files()['app.css']}`, 'broken.css': '' }),
    )
    const broken: Plugin = {
      name: 'broken',
      enforce: 'pre',
      resolveId(id) {
        if (id === '/broken.css') throw new Error('no such file')
      },
    }
    expect(await facesOf(await build({ plugins: [broken] }))).toHaveLength(1)
  })

  it('stay in one file when another plugin adds them later', async () => {
    const { build, messages } = await fixture(files({ 'app.css': 'h1 { font-family: Test }' }), {
      report: 'verbose',
    })
    const add: Plugin = {
      name: 'add-fonts',
      enforce: 'pre',
      transform: (code, id) => (id.endsWith('.css') ? face('Test', './test.ttf') + code : undefined),
    }
    expect(await facesOf(await build({ plugins: [add] }))).toHaveLength(1)
    expect(messages.join('\n')).toContain('its colors were not found before Vite read the stylesheet')
  })

  it('give their stylesheet another name, because it has other files than before', async () => {
    // Browsers keep a stylesheet with the same name, and would ask for fonts that are gone.
    const marksWith = async (font: Buffer): Promise<string> => {
      const found: string[] = []
      const spy: Plugin = {
        name: 'spy',
        transform: (code, id) => void (id.endsWith('.css') && found.push(code)),
      }
      const { build } = await fixture(site({ 'test.ttf': font }))
      await build({ plugins: [spy] })
      return found.join()
    }
    expect(await marksWith(colored)).toContain(`_${COLOR_ID}`)
    expect(await marksWith(testFont(ALL))).toMatch(/#sqk-[\da-f]+"/)
  })
})

describe('fonts that have to stay', () => {
  it('does not change a font whose license forbids it', async () => {
    const { build, messages } = await fixture(site({ 'test.ttf': testFont(ALL, { fsType: 0x100 }) }), {
      report: 'verbose',
    })
    const [only, ...others] = await facesOf(await build())
    expect(others).toEqual([])
    expect(only!.file).toMatch(/\.ttf$/)
    expect(messages.join('\n')).toContain('does not allow subsetting')
  })

  it('follows include and exclude', async () => {
    const { build } = await fixture(site(), { exclude: '**/*.ttf' })
    expect((await facesOf(await build())).map(({ file }) => path.extname(file))).toEqual(['.ttf'])
  })

  it('stops at a broken font, or warns', async () => {
    const files = site({ 'test.ttf': Buffer.from('this is not a font'.repeat(300)) })
    await expect((await fixture(files)).build()).rejects.toThrow('Cannot change the font test.ttf')
    const { build, messages } = await fixture(files, { onError: 'warn' })
    expect((await build()).files.join()).toContain('.ttf')
    expect(messages.join('\n')).toContain('Cannot change the font test.ttf')
  })

  it('leaves fonts from other servers alone', async () => {
    const css = `@font-face { font-family: Test; src: url(https://example.com/a.woff2), url(./test.ttf) }`
    const { build, messages } = await fixture(site({ 'app.css': css }), { report: 'verbose' })
    expect(await (await build()).read(/\.css$/)).toContain('https://example.com/a.woff2')
    expect(messages.join('\n')).toContain('browsers load another file first')
  })
})

describe('the ways to write CSS', () => {
  it('picks one of several formats, and keeps local()', async () => {
    const css = `@font-face { font-family: Test; src: url(./test.eot);
      src: local('Test'), url('./test.eot?#iefix') format('embedded-opentype'), url(./test.woff2) format('woff2'),
        url("./test.ttf") format("truetype"), url(./test.svg#test) format('svg') }`
    const woff2 = Buffer.from(await toWoff2(testFont(ALL)))
    const { build } = await fixture(
      site({ 'app.css': css, 'test.woff2': woff2, 'test.eot': 'eot', 'test.svg': '<svg/>' }),
    )
    const faces = await facesOf(await build())
    expect(faces).toHaveLength(2)
    for (const { src } of faces) {
      expect(src).toMatch(/^local\(["']?Test["']?\),\s*url\([^)]+\.woff2["']?\) format\("woff2"\)$/)
    }
  })

  it('works with a version number behind the file name', async () => {
    const css = `@font-face { font-family: Test; src: url('./test.ttf?v=4.7.0') format('truetype') }`
    const { build } = await fixture(site({ 'app.css': css }))
    const faces = await facesOf(await build())
    expect(faces).toHaveLength(2)
    expect(faces.every(({ file }) => file.endsWith('.woff2'))).toBe(true)
  })

  it('works with @import, Sass and nested folders', async () => {
    const { build } = await fixture({
      'index.html': page('', 'tr').replace('/app.css', '/styles/app.scss'),
      'styles/app.scss':
        "@use './fonts/fonts';\n@import url('../plain.css');\n$font: 'Test';\nh1 { font-family: $font, serif }",
      'styles/fonts/_fonts.scss': "@font-face { font-family: 'Test'; src: url('/styles/fonts/test.ttf') }",
      'plain.css': face('Plain', './plain.ttf'),
      'styles/fonts/test.ttf': testFont(ALL),
      'plain.ttf': testFont(ALL, { width: 300 }),
    })
    const faces = await facesOf(await build())
    expect(faces.map(({ family }) => family).toSorted()).toEqual(['Plain', 'Plain', 'Test', 'Test'])
  })

  it('works with Tailwind and its theme variables', async () => {
    const css = `@import 'tailwindcss';\n${face('Test', './test.ttf')}@theme { --font-display: 'Test', Georgia, serif; }`
    const { build } = await fixture(
      site({ 'app.css': css, 'index.html': page('<h1 class="font-display">Merhaba</h1>', 'tr') }),
      {},
      [tailwindcss()],
    )
    const output = await build()
    expect(await facesOf(output)).toHaveLength(2)
    expect(await output.read(/\.css$/)).toMatch(/--font-display:\s*"Test","Test Fallback",\s*Georgia/)
  })

  it('works with fonts from packages', async () => {
    const { build, messages } = await fixture(
      site({ 'app.css': "@import '@fontsource-variable/besley';\nh1 { font-family: 'Besley Variable' }" }),
      { report: 'verbose' },
    )
    const faces = await facesOf(await build())
    expect(faces).toHaveLength(4)
    expect(byShown(faces, 'ş')[0]!.bytes).toBeLessThan(5000)
    expect(messages.join('\n')).toMatch(/\n {2}@fontsource-variable\/besley\/files\/besley-latin-wght/)
  })

  it('works with <style> in HTML', async () => {
    const html = page('', 'tr').replace(/<link[^>]*>/, `<style>${face('Test', './test.ttf')}</style>`)
    const { build } = await fixture(site({ 'index.html': html }))
    const output = await build()
    const result = await output.read('index.html')
    expect(result).not.toContain('#sqk-')
    expect(await builtFaces(/<style>([\s\S]*)<\/style>/.exec(result)![1]!, output.dir)).toHaveLength(2)
  })

  it('works with fonts in the public folder', async () => {
    const { 'test.ttf': font, ...files } = site({ 'app.css': face('Test', '/fonts/test.ttf') })
    const { build } = await fixture({ ...files, 'public/fonts/test.ttf': font! })
    const output = await build()
    expect(await facesOf(output)).toHaveLength(2)
    // Vite copies the public folder as it is.
    expect(output.files).toContain('fonts/test.ttf')
  })

  it.each([
    ['./', (url: string) => path.posix.join('assets', url)],
    ['/shop/', (url: string) => url.replace('/shop/', '')],
    ['https://cdn.example.com/x/', (url: string) => url.replace('https://cdn.example.com/x/', '')],
  ])('writes URLs for base %s', async (base, locate) => {
    const { build } = await fixture(site())
    const output = await build({ base })
    expect(await builtFaces(await output.read(/\.css$/), output.dir, locate)).toHaveLength(2)
  })

  it('asks renderBuiltUrl for URLs', async () => {
    const { build } = await fixture(site())
    const output = await build({
      experimental: { renderBuiltUrl: (name) => `https://cdn.example.com/${name}?v=1` },
    })
    const locate = (url: string) => url.replace('https://cdn.example.com/', '').replace('?v=1', '')
    expect(await builtFaces(await output.read(/\.css$/), output.dir, locate)).toHaveLength(2)
  })

  it('works without minification, and leaves no markers', async () => {
    const { build } = await fixture(site())
    const output = await build({ build: { minify: false, cssMinify: false } })
    expect(await facesOf(output)).toHaveLength(2)
    expect(await output.read(/\.css$/)).not.toContain('#sqk-')
  })
})

describe('names of files', () => {
  const cssName = ({ files }: Output): string => files.find((name) => name.endsWith('.css'))!

  it('changes the name of the CSS file when the text needs other characters', async () => {
    const before = await (await fixture(site({ 'text.json': '"a"' }))).build()
    const same = await (await fixture(site({ 'text.json': '"b"' }))).build()
    const after = await (await fixture(site({ 'text.json': '"я"' }))).build()
    expect(cssName(same)).toBe(cssName(before))
    expect(cssName(after)).not.toBe(cssName(before))
  })

  it('writes the same files again, with and without a cache', async () => {
    const { build, messages } = await fixture(site())
    const first = await build()
    const second = await build()
    expect(second.files.toSorted()).toEqual(first.files.toSorted())
    expect(messages.join('\n')).toContain('0 created')
    // The name of the CSS file does not depend on the bytes of the fonts, so they must never differ.
    for (let i = 0; i < 5; i++) {
      const again = await (await fixture(site())).build()
      expect(again.files.toSorted()).toEqual(first.files.toSorted())
    }
  })

  it('writes the same manifest, no matter which font is ready first', async () => {
    const large = testFont(textOf(Array.from({ length: 3000 }, (_, i) => 0x20 + i)))
    const { build } = await fixture({
      'index.html': page('<script type="module" src="/main.js"></script>'),
      'main.js': "import './app.css'\nconsole.log(1)",
      'app.css': face('Large', './a.ttf') + face('Small', './b.ttf'),
      'a.ttf': large,
      'b.ttf': testFont(ASCII),
    })
    const output = await build({ build: { manifest: true, assetsInlineLimit: 0 } })
    const manifest = await output.read('.vite/manifest.json')
    const entry = Object.values(JSON.parse(manifest) as Record<string, { assets?: string[] }>)
    const names = entry.flatMap(({ assets = [] }) => assets.map((name) => name.replace(/-[\w-]{8}\./, '.')))
    expect(names).toEqual(['assets/a.woff2', 'assets/a-rest.woff2', 'assets/b.woff2'])
  })
})

describe('together with others', () => {
  it('can be used twice with different settings', async () => {
    const files = site({
      'app.css': face('Test', './test.ttf') + face('Names', './names.ttf'),
      'names.ttf': testFont(ALL, { width: 400 }),
    })
    const { build } = await fixture(files, [
      { exclude: '**/names.ttf' },
      { include: '**/names.ttf', characters: 'all' },
    ])
    const output = await build()
    const faces = await facesOf(output)
    expect(faces.map(({ family }) => family)).toEqual(['Test', 'Test', 'Names'])
    expect(faces.every(({ file }) => file.endsWith('.woff2'))).toBe(true)
    expect(await output.read(/\.css$/)).not.toContain('#sqk-')
  })

  it('works next to squeezeImages', async () => {
    const files = site({
      'app.css': `${face('Test', './test.ttf')}h1 { font-family: Test, serif; background: url(./dot.svg) }`,
      'dot.svg': `<svg xmlns="http://www.w3.org/2000/svg">${'<path d="M0 0h1v1z"/>'.repeat(300)}</svg>`,
    })
    for (const plugins of [[squeezeImages()], []]) {
      const { build } = await fixture(files, {}, plugins)
      const output = await build(plugins.length > 0 ? {} : { plugins: [squeezeImages()] })
      expect(await facesOf(output)).toHaveLength(2)
      expect(await output.read(/\.css$/)).not.toContain('#sqk-')
    }
  })

  it('does nothing in server builds', async () => {
    const { build } = await fixture(site({ 'server.js': "import './app.css'\nexport default 1" }))
    const output = await build({ build: { ssr: 'server.js' } })
    expect(output.files.filter((name) => name.endsWith('.woff2'))).toEqual([])
  })
})

describe('preloads', () => {
  const preload = '<link rel="preload" href="/test.ttf" as="font" type="font/ttf" crossorigin>'

  it('loads the first file instead of the original', async () => {
    const files = site({ 'index.html': page('', 'tr').replace('<link', `${preload}<link`) })
    const { build } = await fixture(files)
    const output = await build()
    const first = byShown(await facesOf(output), 'a')[0]!
    const html = await output.read('index.html')
    expect(html).toContain(`href="/${first.file}"`)
    expect(html).toContain('type="font/woff2"')
    expect(html).not.toContain('.ttf')
  })

  it('says when a script loads the original', async () => {
    const files = site({
      'index.html': page('<script type="module" src="/main.js"></script>', 'tr'),
      'main.js': "import url from './test.ttf?url'\ndocument.title = url",
    })
    const { build, messages } = await fixture(files, { scripts: false })
    await build()
    expect(messages.join('\n')).toMatch(/test\.ttf is also used by assets\/index-[\w-]+\.js/)
  })
})
