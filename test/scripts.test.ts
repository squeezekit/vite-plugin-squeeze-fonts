import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Plugin } from 'vite'
import { describe, expect, it } from 'vite-plus/test'
import { openFont, toWoff2 } from '../src/font.ts'
import type { FontOptions } from '../src/index.ts'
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

const ICONS = '\ue000\uf007\u{f0001}'
const CYRILLIC = textOf(Array.from({ length: 64 }, (_, i) => 0x410 + i))
const ALL = `${ASCII}${TURKISH}${POLISH}${CYRILLIC}${ICONS}`
const sorted = (text: string): string => textOf(codes(text).toSorted((a, b) => a - b))
const ttf = testFont(ALL)

const script = (body = ''): string =>
  page(body, 'tr').replace('</body>', '<script type="module" src="/main.js"></script></body>')
const FACE = "new FontFace('Test', `url(${url}) format('truetype')`)"
const main = (code = FACE, from = './test.ttf'): string => `import url from '${from}'\nconsole.log(${code})`
const site = (more: Files = {}): Files => ({
  'index.html': script(),
  'app.css': 'h1 { color: red }',
  'main.js': main(),
  'test.ttf': ttf,
  ...more,
})
/** The fonts in the output, without their hashes. */
const fonts = ({ files }: Output): string[] =>
  files
    .filter((name) => /\.(?:woff2?|ttf|otf)$/.test(name))
    .map((name) => path.basename(name).replace(/-[\w-]{8}(?=\.)/, ''))
    .toSorted()
const nameOf = ({ files }: Output, pattern = /\.woff2$/): string => files.find((name) => pattern.test(name))!
const charactersOf = async (output: Output, pattern?: RegExp): Promise<string> =>
  textOf((await openFont(await readFile(path.join(output.dir, nameOf(output, pattern))))).characters)

describe('a font that a script gives to the browser', () => {
  it('becomes a WOFF2 file with every character', async () => {
    const { build, messages } = await fixture(site(), { report: 'verbose' })
    const output = await build()
    expect(fonts(output)).toEqual(['test.woff2'])
    expect(await output.read(/\.js$/)).toContain(`/${nameOf(output)}`)
    expect(await charactersOf(output)).toBe(sorted(ALL))
    const bytes = await readFile(path.join(output.dir, nameOf(output)))
    expect(bytes.equals(await toWoff2(ttf))).toBe(true)
    expect(messages.join('\n')).toMatch(/1 font, .+ 1 created, 0 from cache\n {2}test\.ttf .+, for a script/)
  })

  it.each([
    ['an import with ?url', { 'main.js': main(FACE, './test.ttf?url') }],
    ['an alias', { 'main.js': main(FACE, '@/test.ttf') }],
    ['a script in the page', { 'index.html': page(`<script type="module">${main()}</script>`) }],
    [
      'TypeScript',
      { 'index.html': script().replace('.js', '.ts'), 'main.ts': `const a: number = 1;${main()}` },
    ],
    ['new URL()', { 'main.js': FACE.replace('${url}', "${new URL('./test.ttf', import.meta.url)}") }],
    ['WOFF', { 'main.js': main(FACE, './test.otf'), 'test.otf': testFont(ALL, { width: 501 }) }],
  ] satisfies [string, Files][])('works with %s', async (_, files) => {
    const { root, build } = await fixture(site(files))
    const output = await build({ resolve: { alias: { '@': root } } })
    expect(fonts(output)).toEqual(['test.woff2'])
    expect(await output.read(/\.js$/)).toContain(`/${nameOf(output)}`)
  })

  it('becomes a smaller part of the script with ?inline, and in a library', async () => {
    const dataUrl = async (output: Output, name: RegExp): Promise<Buffer> => {
      const [, type, data] = /data:([\w/]+);base64,([\w+/=]+)/.exec(await output.read(name))!
      expect(type).toBe('font/woff2')
      return Buffer.from(data!, 'base64')
    }
    const inline = await fixture(site({ 'main.js': main(FACE, './test.ttf?inline') }), { report: 'verbose' })
    expect((await dataUrl(await inline.build(), /\.js$/)).equals(await toWoff2(ttf))).toBe(true)
    expect(inline.messages.join('\n')).toContain('1 font, ')
    const library = await fixture(site())
    const lib = { entry: path.join(library.root, 'main.js'), formats: ['es' as const], fileName: 'lib' }
    expect(
      (await dataUrl(await library.build({ build: { lib } }), /lib\.js$/)).equals(await toWoff2(ttf)),
    ).toBe(true)
  })

  it('stays a part of the script when Vite puts it there', async () => {
    const { build } = await fixture(site({ 'test.ttf': testFont('abc') }))
    const output = await build()
    expect(fonts(output)).toEqual([])
    expect(await output.read(/\.js$/)).toContain('data:font/ttf;base64')
  })

  it('has the same name for browsers and servers', async () => {
    const { build } = await fixture(
      site({ 'main.js': `export { font }\n${main('font')}`.replace('font)', `''); const font = ${FACE}`) }),
    )
    const browser = await build()
    const server = await build({ build: { ssr: 'main.js', outDir: 'server' } })
    expect(fonts(server)).toEqual([])
    expect(await server.read(/main\.js$/)).toContain(`/${nameOf(browser)}`)
  })

  it('is the same when the plugin is used twice', async () => {
    const once = await (await fixture(site())).build()
    const twice = await (await fixture(site(), [{}, {}])).build()
    expect(twice.files.toSorted()).toEqual(once.files.toSorted())
    const reduced: FontOptions = { characters: 'used' }
    const both = await (await fixture(site(), [reduced, reduced])).build()
    expect(both.files.toSorted()).toEqual((await (await fixture(site(), reduced)).build()).files.toSorted())
  })

  it('is one file for several outputs, and counts once', async () => {
    const { root, build, messages } = await fixture(site(), { report: 'verbose' })
    const output = ['a', 'b'].map((name) => ({ dir: path.join(root, 'dist', name) }))
    const { files } = await build({ build: { rolldownOptions: { output } } })
    const names = files.filter((name) => name.endsWith('.woff2'))
    expect(names.map((name) => name.slice(0, 2))).toEqual(['a/', 'b/'])
    expect(new Set(names.map((name) => path.basename(name))).size).toBe(1)
    expect(messages.join('\n')).toContain('1 font, ')
  })

  it('is not changed again by a second plugin with other settings', async () => {
    const used: FontOptions = { characters: 'used', scripts: true }
    const inUrl = FACE.replace('${url}', "${new URL('./test.ttf', import.meta.url)}")
    for (const [code, options] of [
      [main(), [used, {}]],
      [inUrl, [{}, used]],
    ] as [string, FontOptions[]][]) {
      const output = await (await fixture(site({ 'main.js': code }), options)).build()
      expect(fonts(output)).toEqual(['test.woff2'])
      expect(await charactersOf(output)).toBe(sorted(ALL))
    }
  })

  it('is not in the report when no script needs it in the end', async () => {
    const unused = `${main("'nothing'")}\nconst later = () => ${FACE}`
    const { build, messages } = await fixture(site({ 'main.js': unused.replace('.ttf', '.ttf?inline') }), {
      report: 'verbose',
    })
    expect(fonts(await build())).toEqual([])
    expect(messages.join('\n')).not.toMatch(/test\.ttf|1 font/)
  })

  it('does not change what stylesheets get', async () => {
    const files = site({ 'app.css': face('Test', './test.ttf') })
    const [before, after] = [await fixture(files, { scripts: false }), await fixture(files)]
    const [old, now] = [await before.build(), await after.build()]
    expect(fonts(old)).toEqual(['test-rest.woff2', 'test.ttf', 'test.woff2'])
    expect(fonts(now)).toEqual(['test-rest.woff2', 'test.ttf', 'test.woff2', 'test.woff2'])
    expect(nameOf(now, /\.css$/)).toBe(nameOf(old, /\.css$/))
    expect(await now.read(/\.css$/)).toBe(await old.read(/\.css$/))
    expect(before.messages.join('\n')).toContain('test.ttf is also used by')
    expect(after.messages.join('\n')).not.toContain('is also used by')
  })

  it('is one file together with a stylesheet when characters stay in one piece', async () => {
    const files = site({ 'app.css': face('Test', './test.ttf') })
    const { build, messages } = await fixture(files, { characters: 'all', report: 'verbose' })
    const output = await build()
    expect(fonts(output)).toEqual(['test.ttf', 'test.woff2'])
    const [only] = await builtFaces(await output.read(/\.css$/), output.dir)
    expect(only!.file).toBe(nameOf(output))
    const { size } = await stat(path.join(output.dir, nameOf(output)))
    const kilobytes = `${(size / 1000).toFixed(1)} kB`
    expect(messages.join('\n')).toContain(`-> ${kilobytes} (`)
    expect(messages.join('\n')).toContain(`-> ${kilobytes}, also for a script`)
  })
})

describe('a font that another plugin draws as a texture', () => {
  const texture: Plugin = {
    name: 'texture',
    enforce: 'pre',
    load: { filter: { id: /[?&]msdf/ }, handler: () => 'export default { texture: true }' },
  }
  const both = (query: string): string =>
    `import letters from './test.ttf${query}'\nconsole.log(letters)\n${main()}`

  it.each(['?msdf', '?size=64&msdf', '?characters=ascii&msdf=4'])(
    'becomes WOFF2 for the script that also imports it with %s',
    async (query) => {
      for (const isFirst of [true, false]) {
        const { build, messages } = await fixture(
          site({ 'main.js': both(query) }),
          { report: 'verbose' },
          isFirst ? [texture] : [],
        )
        const output = await build(isFirst ? {} : { plugins: [texture] })
        expect(fonts(output)).toEqual(['test.woff2'])
        expect(await output.read(/\.js$/)).toContain('texture')
        expect(messages.join('\n')).not.toContain('stays as it is')
      }
    },
  )

  it('stays as it is for an import that nobody knows', async () => {
    const other: Plugin = { ...texture, load: () => undefined }
    const { build, messages } = await fixture(site({ 'main.js': both('?url&msdfs') }), {}, [other])
    await build()
    expect(messages.join('\n')).toContain('test.ttf stays as it is')
  })
})

describe('a font that something else could read', () => {
  const files = site({ 'main.js': main('url') })

  it('stays as it is, and the report says how to change that', async () => {
    const { build, messages } = await fixture(files)
    const output = await build()
    expect(fonts(output)).toEqual(['test.ttf'])
    expect(messages.join('\n')).toMatch(
      /test\.ttf stays as it is for assets\/index-[\w-]{8}\.js.+"scripts: true"/,
    )
  })

  it('is the same as without the option', async () => {
    const off = await fixture(files, { scripts: false })
    const [output, auto] = [await off.build(), await (await fixture(files)).build()]
    expect(auto.files.toSorted()).toEqual(output.files.toSorted())
    expect(off.messages.join('\n')).not.toContain('test.ttf')
  })

  it('changes with scripts: true, also with a pattern', async () => {
    for (const code of [
      main('url'),
      "console.log(import.meta.glob('./*.ttf', { query: '?url', eager: true }))",
    ]) {
      const { build } = await fixture(site({ 'main.js': code }), { scripts: true })
      const output = await build()
      expect(fonts(output)).toEqual(['test.woff2'])
      expect(await charactersOf(output)).toBe(sorted(ALL))
    }
  })

  it('stays when a second import of the same script is not clear', async () => {
    const code = `import a from './test.ttf'\nimport b from './test.ttf?url'\nconsole.log(new FontFace('Test', \`url(\${a})\`), fetch(b))`
    expect(fonts(await (await fixture(site({ 'main.js': code }))).build())).toEqual(['test.ttf'])
  })

  it('has its own file next to the one for the browser', async () => {
    const more = { 'main.js': `import './other.js'\n${main()}`, 'other.js': main('fetch(url)') }
    expect(fonts(await (await fixture(site(more))).build())).toEqual(['test.ttf', 'test.woff2'])
  })

  const library: Files = {
    'node_modules/opentype.js/package.json': '{"name":"opentype.js","type":"module","main":"index.js"}',
    'node_modules/opentype.js/index.js': 'export const load = (url) => console.log(url)',
    'main.js': `import { load } from 'opentype.js'\n${main('load(url)')}`,
  }

  it('is not worth a note when a library needs it', async () => {
    const quiet = await fixture(site(library))
    expect(fonts(await quiet.build())).toEqual(['test.ttf'])
    expect(quiet.messages.join('\n')).not.toContain('test.ttf')
    const loud = await fixture(site(library), { report: 'verbose' })
    await loud.build()
    expect(loud.messages.join('\n')).toContain('opentype.js could load it, and cannot read WOFF2')
  })

  it('leads to a warning when scripts: true changes it anyway', async () => {
    const { build, messages } = await fixture(site(library), { scripts: true })
    await build()
    expect(messages.join('\n')).toMatch(
      /made test\.ttf WOFF2, and opentype\.js cannot read that\..+"exclude"/,
    )
    const clear = await fixture(
      site({ ...library, 'main.js': `import { load } from 'opentype.js'\nload('/a.json')\n${main()}` }),
      {
        scripts: true,
      },
    )
    await clear.build()
    expect(clear.messages.join('\n')).not.toContain('cannot read')
  })
})

describe('characters of fonts in scripts', () => {
  const small = sorted(`${ASCII}${TURKISH}${ICONS}`)
  const used: FontOptions = { characters: 'used' }
  const result = async (options: FontOptions, files: Files = {}): Promise<string> =>
    charactersOf(await (await fixture(site(files), options)).build())

  it("only get lost with characters: 'used', and icons never", async () => {
    expect(await result({})).toBe(sorted(ALL))
    expect(await result({ characters: 'all' })).toBe(sorted(ALL))
    expect(await result({ icons: 'used', keepIcons: 'home' })).toBe(sorted(ALL))
    expect(await result(used)).toBe(small)
    expect(await result({ ...used, icons: 'used' })).toBe(small)
    expect(await result({ ...used, keep: 'ж' })).toBe(sorted(`${small}ж`))
  })

  it('also make a WOFF2 file smaller', async () => {
    const files = { 'main.js': main(FACE, './test.woff2'), 'test.woff2': Buffer.from(await toWoff2(ttf)) }
    expect(await result(used, files)).toBe(small)
    const { root, build } = await fixture(site(files))
    const output = await build()
    const { size } = await stat(path.join(root, 'test.woff2'))
    expect((await stat(path.join(output.dir, nameOf(output)))).size).toBe(size)
  })

  it('can lose axes, in one file with all characters', async () => {
    const source = 'node_modules/@fontsource-variable/besley/files/besley-latin-wght-normal.woff2'
    const besley = await readFile(path.join(import.meta.dirname, '..', source))
    const files = site({ 'main.js': main(FACE, './test.woff2'), 'test.woff2': besley })
    const output = await (await fixture(files, { axes: { wght: 400 } })).build()
    expect(fonts(output)).toEqual(['test.woff2'])
    const [before, after] = [
      await openFont(besley),
      await openFont(await readFile(path.join(output.dir, nameOf(output)))),
    ]
    expect(Object.keys(before.axes)).toEqual(['wght'])
    expect(after.axes).toEqual({})
    expect(after.characters).toEqual(before.characters)
  })

  it('follow the settings of the family that the script names', async () => {
    const families = { test: { characters: 'used' as const } }
    expect(await result({ families })).toBe(small)
    expect(await result({ families: { Other: { characters: 'used' } } })).toBe(sorted(ALL))
    expect(await result({ ...used, families: { Test: { characters: 'all' } } })).toBe(sorted(ALL))
    expect(await result({ ...used, families: { Other: { characters: 'all' } } })).toBe(small)
  })

  it('all stay when nobody knows which family counts', async () => {
    const options: FontOptions = { ...used, families: { Names: { characters: 'all' } } }
    expect(await result(options, { 'main.js': main('new FontFace(name, `url(${url})`)') })).toBe(sorted(ALL))
    expect(await result(used, { 'main.js': main('new FontFace(name, `url(${url})`)') })).toBe(small)
    const twice = main("new FontFace('Test', `url(${url})`), new FontFace('Names', `url(${url})`)")
    expect(await result(options, { 'main.js': twice })).toBe(sorted(ALL))
    expect(await result({ ...options, scripts: true }, { 'main.js': main('url') })).toBe(sorted(ALL))
  })

  it('lead to a warning when the output needs them', async () => {
    const { build, messages } = await fixture(
      site({ 'main.js': `${main()}\nconsole.log(String.raw\`ж\`)` }),
      {
        ...used,
        exclude: [],
      },
    )
    await build()
    expect(messages.join('\n')).not.toContain('not in the fonts any more')
    const other = await fixture(
      site({ 'node_modules/a/index.js': "console.log('ж')", 'main.js': `import 'a'\n${main()}` }),
      used,
    )
    await other.build()
    expect(other.messages.join('\n')).toContain('not in the fonts any more: ж (Test)')
  })

  it('knows the names of families in scripts', async () => {
    const { build, messages } = await fixture(site(), { families: { Test: { characters: 'all' }, Tset: {} } })
    await build()
    expect(messages.join('\n')).not.toContain('settings for "Test"')
    expect(messages.join('\n')).toContain(
      'settings for "Tset", but no font has this name. Did you mean "Test"?',
    )
  })
})

describe('a font in a script that has to stay', () => {
  it.each<[string, FontOptions, Files, string]>([
    [
      'its license forbids changes',
      {},
      { 'test.ttf': testFont(ALL, { fsType: 0x100 }) },
      'does not allow subsetting',
    ],
    ['it is excluded', { exclude: '*.ttf' }, {}, 'excluded by include/exclude'],
    [
      'an engine needs the name of the file',
      {},
      {
        'main.js': main('Assets.load(url)', './Özel yazı.ttf').replace(
          'import',
          "import { Assets } from 'pixi.js'\nimport",
        ),
        'node_modules/pixi.js/package.json': '{"name":"pixi.js","type":"module","main":"index.js"}',
        'node_modules/pixi.js/index.js': 'export const Assets = { load: (url) => url }',
        'Özel yazı.ttf': ttf,
      },
      'takes the name of the font from its file',
    ],
  ])('because %s', async (_, options, files, reason) => {
    const { build, messages } = await fixture(site(files), { ...options, report: 'verbose' })
    expect(fonts(await build()).map((name) => path.extname(name))).toEqual(['.ttf'])
    expect(messages.join('\n')).toContain(reason)
  })

  it('does not stop the build when it is broken, unless somebody asked for a change', async () => {
    const files = site({ 'test.ttf': Buffer.alloc(9000, 'no font') })
    const { build, messages } = await fixture(files)
    expect(fonts(await build())).toEqual(['test.ttf'])
    expect(messages.join('\n')).toContain('Cannot change the font test.ttf: it is not a WOFF2, WOFF')
    await expect((await fixture(files, { scripts: true })).build()).rejects.toThrow('Cannot change the font')
    const warned = await fixture(files, { scripts: true, onError: 'warn' })
    expect(fonts(await warned.build())).toEqual(['test.ttf'])
  })
})

describe('a preload link for a font in a script', () => {
  const link = '<link rel="preload" href="/test.ttf" as="font" type="font/ttf" crossorigin>'
  const files = (code?: string): Files =>
    site({ 'index.html': script().replace('<link', `${link}<link`), 'main.js': main(code) })

  it('leads to the new file', async () => {
    const output = await (await fixture(files())).build()
    expect(await output.read('index.html')).toContain(`href="/${nameOf(output)}" as="font" type="font/woff2"`)
    expect(fonts(output)).toEqual(['test.ttf', 'test.woff2'])
    expect(fonts(await (await fixture(files(), { app: true })).build())).toEqual(['test.woff2'])
  })

  it('stays when another script still needs the original', async () => {
    // The package.json above says that no file has side effects, so the script has to use something.
    const code = `(await import('./other.js')).other, ${FACE}`
    const other = main('0').replace('console.log(0)', 'export const other = fetch(url)')
    const more = { ...files(code), 'other.js': other }
    const { build } = await fixture(more, { app: true })
    const output = await build()
    expect(fonts(output)).toEqual(['test.ttf', 'test.woff2'])
    expect(await output.read('index.html')).toMatch(/href="\/assets\/test-[\w-]{8}\.ttf"/)
  })

  it('stays when a script still needs the original', async () => {
    const output = await (await fixture(files(`${FACE}, fetch(url)`))).build()
    expect(await output.read('index.html')).toMatch(/href="\/assets\/test-[\w-]{8}\.ttf"/)
  })
})
