import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { build, type Rolldown } from 'vite'
import { describe, expect, it } from 'vite-plus/test'
import { openFont, subset } from '../src/font.ts'
import { iconPattern, iconRules, isShown, readIcons } from '../src/icons.ts'
import squeezeFonts, { type FontOptions } from '../src/index.ts'
import { ligaturesOf, lostNames, namedShare } from '../src/ligatures.ts'
import { inRanges } from '../src/ranges.ts'
import { readTables, writeTables } from '../src/tables.ts'
import { readWords } from '../src/words.ts'
import { colorFont, painted } from './colors.ts'
import {
  ASCII,
  builtFaces,
  codes,
  face,
  fixture,
  page,
  project,
  testFont,
  textOf,
  type BuiltFace,
  type Files,
  type Output,
} from './helpers.ts'

const NAMES = [
  'user',
  'home',
  'star',
  'star-fill',
  'heart',
  'heart-fill',
  'gear',
  'trash',
  'arrow-up',
  'arrow-down',
  'arrow-left',
  'arrow-right',
  ...Array.from({ length: 60 }, (_, i) => `other${i}`),
]
const charOf = (name: string): string => String.fromCodePoint(0xe000 + NAMES.indexOf(name))
const ICONS = NAMES.map(charOf).join('')
const escaped = (name: string): string => `\\${charOf(name).codePointAt(0)!.toString(16)}`
const RULES = NAMES.map((name) => `.ic-${name}::before { content: "${escaped(name)}" }`).join('\n')
const ICON_FONT = testFont(ICONS)

/** A site with an icon font whose icons have classes, as in a package. */
const site = (body: string, more: Files = {}): Files => ({
  'index.html': page(body),
  'app.css': `@import './vendor/icons.css';`,
  'vendor/icons.css': `${face('Icons', './icons.ttf')}.ic { font-family: Icons }\n${RULES}`,
  'vendor/icons.ttf': ICON_FONT,
  ...more,
})
const icon = (...names: string[]): string => names.map((name) => `<i class="ic ic-${name}"></i>`).join('')

const facesOf = async (output: Output): Promise<BuiltFace[]> =>
  builtFaces(await output.read(/\.css$/), output.dir)
const namesIn = ({ shown }: BuiltFace): string[] => NAMES.filter((name) => shown.includes(charOf(name)))
const firstNames = async (files: Files, options: FontOptions = {}): Promise<string[]> => {
  const { build } = await fixture(files, options)
  return namesIn((await facesOf(await build())).at(-1)!)
}

describe('iconRules', () => {
  const shown = (css: string, classes: string[]): string =>
    iconRules(css)
      .filter((rule) => isShown(rule, (name) => classes.includes(name)))
      .map(({ characters }) => textOf(characters))
      .join('')

  it('reads content and custom properties', () => {
    const css =
      '.a:before{content:"\\e001"}.b{--fa:"\\e002";--fa--fa:"\\e002\\e002"}.c::before{content:"New"}'
    expect(iconRules(css).map(({ characters }) => characters)).toEqual([[0xe001], [0xe002], [0xe002, 0xe002]])
    expect(shown(css, ['b'])).toBe('\ue002\ue002\ue002')
  })

  it('needs all classes of one selector', () => {
    const css = '.a.b::before, .c:not(.d)::before { content: "\\e001" }'
    expect(shown(css, ['a'])).toBe('')
    expect(shown(css, ['a', 'b'])).toBe('\ue001')
    expect(shown(css, ['c'])).toBe('\ue001')
  })

  it('understands nested rules, media queries and escaped names', () => {
    const css =
      '@media print { .a { &.b::before { content: "\\e001" } } } .\\31 0::before { content: "\\e002" }'
    expect(shown(css, ['b'])).toBe('')
    expect(shown(css, ['a', 'b', '10'])).toBe('\ue001\ue002')
  })

  it('is not confused by comments and strings', () => {
    expect(
      shown('/* .x{ */ .a::before { content: /* } */ "\\e001"; } .b { background: url("}") }', ['a']),
    ).toBe('\ue001')
  })
})

describe('icon fonts with classes', () => {
  it('has the icons of the site in the first file, and loses none', async () => {
    const { build, messages } = await fixture(site(icon('user', 'arrow-up')), { report: 'verbose' })
    const faces = await facesOf(await build())
    expect(faces).toHaveLength(2)
    // Browsers prefer the last rule, and it has to be the small file.
    expect(faces.map(namesIn)).toEqual([
      NAMES.filter((name) => !['user', 'arrow-up'].includes(name)),
      ['user', 'arrow-up'],
    ])
    expect(faces[1]!.bytes).toBeLessThan(ICON_FONT.length / 10)
    expect(messages.join('\n')).toContain('2 of 72 icons')
    // Browsers measure lines with the font that is for the space, even when it has none.
    expect(inRanges(faces[1]!.ranges!, 0x20)).toBe(true)
  })

  it.each([
    ['app.jsx', "export const A = ({ on }) => <i className={on ? 'ic ic-gear' : `ic ic-trash`} />"],
    ['App.vue', '<template><i :class="{ \'ic-gear\': on }" class="ic ic-trash" /></template>'],
    ['App.svelte', '<i class="ic" class:ic-gear={on} class:ic-trash />'],
    ['page.php', '<?php echo "<i class=\\"ic ic-gear ic-trash\\"></i>"; ?>'],
    ['views.py', "ICONS = {'settings': 'ic-gear', 'delete': 'ic-trash'}"],
    ['page.pug', 'i.ic.ic-gear\ni.ic.ic-trash'],
    ['menu.yml', 'settings: ic-gear\ndelete: ic-trash'],
    ['own.css', '.x { composes: ic-gear ic-trash from global }'],
    ['own.scss', '.x { @extend .ic-gear; @extend .ic-trash }'],
    ['characters.js', "export default ['\\ue006', '\\u{e007}']"],
    ['entities.html', '<b>&#xe006;&#57351;</b>'],
    ['more.css', '.x::before { font-family: Icons; content: "\\e006" } .y::before { content: "\\e007" }'],
  ])('finds the icons in %s', async (file, content) => {
    expect(await firstNames(site(icon('user'), { [`src/${file}`]: content }))).toEqual([
      'user',
      'gear',
      'trash',
    ])
  })

  it('finds names that a script puts together', async () => {
    const script = (code: string): Files => site('', { 'src/a.js': code })
    // Few icons begin like this, so all of them can be meant.
    expect(await firstNames(script('i.className = `ic ic-arrow-${side}`'))).toEqual(
      NAMES.filter((name) => name.startsWith('arrow-')),
    )
    // All icons begin like this, so the other half has to be somewhere.
    expect(
      await firstNames(script("i.className = 'ic-' + name; show('gear'); say('take the trash')")),
    ).toEqual(['gear'])
    expect(await firstNames(script("i.className = `ic-${name}-fill`; show('star')"))).toEqual([
      'star',
      'star-fill',
    ])
    expect(await firstNames(script("i.className = `${name}-fill`; show('ic-star')"))).toEqual([
      'star',
      'star-fill',
    ])
  })

  it('does not count the place where icons are defined', async () => {
    // Without a class in the project, nothing is certain. So this needs one.
    const map = `$icons: (${NAMES.map((name) => `${name}: "${escaped(name)}"`).join(', ')});`
    expect(await firstNames(site(icon('user'), { 'src/icons.scss': map }))).toEqual(['user'])
  })

  it('leaves CSS modules alone, because their classes get other names', async () => {
    const files = site(icon('user'), {
      'app.css': 'p { color: red }',
      'index.html': `${page(icon('user'))}<script type="module" src="./main.js"></script>`,
      'main.js': "import styles from './vendor/icons.module.css'\ndocument.body.className = styles.ic",
      // This icon is known, but nobody knows whether the site shows the others.
      'other.html': '&#xe007;',
      'vendor/icons.module.css': `${face('Icons', './icons.ttf')}.ic { font-family: Icons }\n${RULES}`,
    })
    const { build } = await fixture(files, { icons: 'used' })
    const output = await build()
    const css = await Promise.all(
      output.files.filter((name) => name.endsWith('.css')).map((name) => output.read(name)),
    )
    const faces = await builtFaces(css.join('\n'), output.dir)
    expect(faces.flatMap(namesIn).toSorted()).toEqual(NAMES.toSorted())
  })

  it('does not mix up two icon fonts in one folder', async () => {
    const root = await project({
      'a.css': face('Text', './a.ttf'),
      'icons.css': face('Icons', 'i.ttf') + RULES,
    })
    const words = readWords([])
    const request = {
      css: face('Text', './a.ttf'),
      file: path.join(root, 'a.css'),
      removes: false,
      hasRanges: false,
      keep: [],
      readWords: () => words,
    }
    expect(await readIcons(request)).toBeUndefined()
    await writeFile(path.join(root, 'icons.css'), RULES)
    expect((await readIcons(request))!.rules).toHaveLength(NAMES.length)
  })

  it('reads the icons from a stylesheet next to the one with the font', async () => {
    const files = site(icon('user'), {
      'app.css': `@import './vendor/icons.css'; @import './vendor/solid.css';`,
      'vendor/icons.css': RULES,
      'vendor/solid.css': `${face('Icons', './icons.ttf')}.ic { font-family: Icons }`,
    })
    expect(await firstNames(files)).toEqual(['user'])
  })

  it('works with <style> in HTML', async () => {
    const css = `${face('Icons', './vendor/icons.ttf')}\n${RULES}`
    const html = page(icon('user')).replace('<link', `<style>${css}</style><link`)
    const files = site('', { 'index.html': html, 'app.css': 'p { color: red }' })
    const { build, messages } = await fixture(files, { icons: 'used' })
    const output = await build()
    const [, styles] = /<style>([\s\S]*)<\/style>/.exec(await output.read('index.html'))!
    expect((await builtFaces(styles!, output.dir)).map(namesIn)).toEqual([['user']])
    expect(messages.join('\n')).not.toContain('keepIcons')
  })

  it('works with stylesheets inside of a script', async () => {
    const files = site(icon('user'), { 'lib.js': "import './app.css'\nexport const a = 1" })
    const { build, messages } = await fixture(files, { icons: 'used' })
    const output = await build({
      build: { cssCodeSplit: true, lib: { entry: 'lib.js', formats: ['iife'], name: 'x', fileName: 'x' } },
    })
    const script = await output.read(/\.js$/)
    expect(script).not.toContain('#sqk-')
    expect(messages.join('\n')).not.toContain('keepIcons')
  })

  it("keeps all icons with characters: 'used'", async () => {
    const { build } = await fixture(site(icon('user')), { characters: 'used' })
    const faces = await facesOf(await build())
    expect(faces.flatMap(namesIn).toSorted()).toEqual(NAMES.toSorted())
  })

  it("has one file with icons: 'all', and with characters: 'all'", async () => {
    for (const options of [
      { icons: 'all' },
      { characters: 'all' },
      { families: { icons: { icons: 'all' } } },
    ]) {
      const { build } = await fixture(site(icon('user')), options as FontOptions)
      const faces = await facesOf(await build())
      expect(faces.map(({ shown }) => shown)).toEqual([ICONS])
    }
  })

  it('has one file when no icon is used, or when all are', async () => {
    for (const body of ['', icon(...NAMES)]) {
      const { build } = await fixture(site(body))
      expect((await facesOf(await build())).map(({ shown }) => shown)).toEqual([ICONS])
    }
  })

  it('gives the stylesheet another name when it needs other icons', async () => {
    const nameFor = async (body: string, options?: FontOptions): Promise<string> => {
      const { build } = await fixture(site(body), options)
      return (await build()).files.find((name) => name.endsWith('.css'))!
    }
    const name = await nameFor(icon('user'))
    expect(await nameFor(`<p>More text</p>${icon('user')}`)).toBe(name)
    expect(await nameFor(icon('user', 'home'))).not.toBe(name)
    expect(await nameFor(icon('user'), { icons: 'used' })).not.toBe(name)
  })

  it('tells about icons that load later, because only a package names them', async () => {
    const { build, messages } = await fixture(
      site(`${icon('user')}<script type="module" src="./main.js"></script>`, {
        'main.js': "import 'menu'",
        'node_modules/menu/package.json': '{ "name": "menu", "main": "menu.js", "type": "module" }',
        'node_modules/menu/menu.js': 'document.body.innerHTML += \'<i class="ic ic-gear"></i>\'',
      }),
    )
    const faces = await facesOf(await build())
    expect(namesIn(faces.at(-1)!)).toEqual(['user'])
    expect(messages.join('\n')).toMatch(/ic-gear.*keepIcons/)
  })
})

describe("icons: 'used'", () => {
  it('removes the other icons, and says how many stay', async () => {
    const { build, messages } = await fixture(site(icon('user', 'gear')), {
      icons: 'used',
      report: 'summary',
    })
    const output = await build()
    const faces = await facesOf(output)
    expect(faces.map(namesIn)).toEqual([['user', 'gear']])
    expect(faces[0]!.font.characters).toHaveLength(2)
    expect(messages.join('\n')).toMatch(/vendor\/icons\.ttf {2}[\d.]+ kB -> [\d.]+ k?B, 2 of 72 icons/)
  })

  it('keeps the icons in keepIcons', async () => {
    const options: FontOptions = { icons: 'used', keepIcons: ['ic-home', 'ic-arrow-*'] }
    expect(await firstNames(site(icon('user')), options)).toEqual([
      'user',
      'home',
      ...NAMES.filter((name) => name.startsWith('arrow-')),
    ])
  })

  it('says when keepIcons has a name that no font has', async () => {
    const { build, messages } = await fixture(site(icon('user')), { icons: 'used', keepIcons: 'ic-hme' })
    await build()
    expect(messages.join('\n')).toMatch(/"ic-hme".*ic-home/)
  })

  it('warns when the finished site names an icon that is gone', async () => {
    const files = site(`${icon('user')}<script type="module" src="./main.js"></script>`, {
      'main.js': "import 'menu'",
      'node_modules/menu/package.json': '{ "name": "menu", "main": "menu.js", "type": "module" }',
      'node_modules/menu/menu.js': 'document.body.innerHTML += \'<i class="ic ic-gear"></i>\'',
    })
    const warned = async (options: FontOptions): Promise<string> => {
      const { build, messages } = await fixture(files, { icons: 'used', report: false, ...options })
      await build()
      return messages.join('\n')
    }
    expect(await warned({})).toMatch(/names .*"Icons" \(ic-gear\).*keepIcons/)
    expect(await warned({ keepIcons: 'ic-gear' })).not.toContain('ic-gear')
    expect(await warned({ content: 'node_modules/menu' })).not.toContain('ic-gear')
  })

  it('tells when scripts put names together', async () => {
    const { build, messages } = await fixture(
      site('', { 'src/a.js': "i.className = `ic ic-${name}`; show('gear')" }),
      { icons: 'used' },
    )
    expect((await facesOf(await build())).map(namesIn)).toEqual([['gear']])
    expect(messages.join('\n')).toContain('"ic-…"')
  })

  it('keeps the whole font when it finds no icon at all', async () => {
    const { build, messages } = await fixture(site('<p>Hello</p>'), { icons: 'used' })
    expect((await facesOf(await build())).map(({ shown }) => shown)).toEqual([ICONS])
    expect(messages.join('\n')).toContain('none of its icons is in your files')
  })

  it('only counts for the family that asks for it', async () => {
    const files = site(icon('user'), {
      'app.css': `@import './vendor/icons.css'; ${face('Test', './test.ttf')} p { font-family: Test }`,
      'test.ttf': testFont(ASCII + ICONS),
    })
    const { build } = await fixture(files, { families: { Icons: { icons: 'used' } } })
    const faces = await facesOf(await build())
    const of = (name: string): BuiltFace[] => faces.filter(({ family }) => family === name)
    expect(of('Icons').map(namesIn)).toEqual([['user']])
    expect(of('Test').flatMap(namesIn)).toHaveLength(NAMES.length)
  })

  it('does not touch fonts for text', async () => {
    const files: Files = {
      'index.html': page('<p>Hello</p>'),
      'app.css': `${face('Test', './test.ttf')} p { font-family: Test } .x::before { content: "→" }`,
      'test.ttf': testFont(`${ASCII}→←`),
    }
    const names = await Promise.all(
      [{}, { icons: 'used' }].map(async (options) => {
        const output = await (await fixture(files, options as FontOptions)).build()
        return (await facesOf(output)).map(({ shown }) => shown)
      }),
    )
    expect(names[1]).toEqual(names[0])
  })

  it('works in an app, on a server, and when it is there twice', async () => {
    const files = site(icon('user'))
    for (const options of [{ app: true, icons: 'used' }, [{ icons: 'used' }, { icons: 'used' }]]) {
      const { build } = await fixture(files, options as FontOptions)
      const faces = await facesOf(await build())
      expect(faces.map(namesIn)).toEqual([['user']])
    }
    const { build } = await fixture(
      { ...files, 'server.js': "import './app.css'\nexport default 1" },
      { icons: 'used' },
    )
    const output = await build({ build: { ssr: 'server.js' } })
    expect(output.files.filter((name) => name.endsWith('.css'))).toEqual([])
  })

  it('finds new icons in watch mode', async () => {
    const { root } = await fixture(site(icon('user')))
    const dir = path.join(root, 'dist')
    const watcher = (await build({
      root,
      configFile: false,
      logLevel: 'silent',
      cacheDir: path.join(root, 'node_modules/.vite'),
      plugins: squeezeFonts({ icons: 'used', report: false }),
      build: { watch: {}, outDir: dir },
    })) as Rolldown.RolldownWatcher
    const built = async (): Promise<string[][]> => {
      const html = await readFile(path.join(dir, 'index.html'), 'utf8')
      const css = await readFile(path.join(dir, /href="\/([^"]+\.css)"/.exec(html)![1]!), 'utf8')
      return (await builtFaces(css, dir)).map(namesIn)
    }
    const next = (): Promise<void> =>
      new Promise((resolve) => {
        const listen = ({ code }: { code: string }): void => {
          if (code !== 'END') return
          watcher.off('event', listen)
          resolve()
        }
        watcher.on('event', listen)
      })
    try {
      await next()
      expect(await built()).toEqual([['user']])
      const again = next()
      await writeFile(path.join(root, 'index.html'), page(icon('user', 'gear')))
      await again
      expect(await built()).toEqual([['user', 'gear']])
    } finally {
      await watcher.close()
    }
  })

  it('has the same fonts in every output', async () => {
    const { root } = await fixture(site(icon('user')))
    const dirs = ['one', 'two'].map((name) => path.join(root, name))
    const run = async (): Promise<string[]> => {
      await build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [
          squeezeFonts({ icons: 'used', report: false }),
          {
            name: 'more',
            // Some tools write files into the project while a build runs.
            writeBundle: () => writeFile(path.join(root, 'more.html'), icon('gear')),
          },
        ],
        build: { emptyOutDir: true, rolldownOptions: { output: dirs.map((dir) => ({ dir })) } },
      })
      const names = await Promise.all(
        dirs.map(async (dir) => {
          const html = await readFile(path.join(dir, 'index.html'), 'utf8')
          const css = await readFile(path.join(dir, /href="\/(assets\/[^"]+\.css)"/.exec(html)![1]!), 'utf8')
          return (await builtFaces(css, dir)).map((face) => namesIn(face).join())
        }),
      )
      return names.flat()
    }
    expect(await run()).toEqual(['user', 'user'])
    // The files of the last build name the old icons.
    await writeFile(path.join(root, 'index.html'), page(icon('home')))
    expect(await run()).toEqual(['home,gear', 'home,gear'])
  })

  it('reads the project again when a script uses the same plugin for another build', async () => {
    const { root } = await fixture(site(icon('user')))
    const plugin = squeezeFonts({ icons: 'used', report: false })
    const dir = path.join(root, 'dist')
    const run = async (): Promise<string[]> => {
      await build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [plugin],
        build: { emptyOutDir: true, outDir: dir },
      })
      const html = await readFile(path.join(dir, 'index.html'), 'utf8')
      const css = await readFile(path.join(dir, /href="\/(assets\/[^"]+\.css)"/.exec(html)![1]!), 'utf8')
      return (await builtFaces(css, dir)).map((face) => namesIn(face).join())
    }
    expect(await run()).toEqual(['user'])
    await writeFile(path.join(root, 'index.html'), page(icon('home')))
    expect(await run()).toEqual(['home'])
  })
})

/** Many names from few letters, so that nearly all glyphs of the font are icons. */
const WORDS = ['home', 'star', 'star_half', 'menu', 'settings', 'arrow_drop_down'].concat(
  Array.from({ length: 500 }, (_, i) =>
    `icon_${i.toString(5).padStart(4, '0')}`.replace(/\d/g, (digit) => 'aeost'[Number(digit)]!),
  ),
)
const LETTERS = textOf([...new Set(codes(WORDS.join('')))].toSorted((a, b) => a - b))
const wordChar = (word: string): string => String.fromCodePoint(0xe000 + WORDS.indexOf(word))
const FILLED = '\uf000'
const NAMED_CHARACTERS = `${LETTERS}${WORDS.map(wordChar).join('')}${FILLED}`
const NAMED = {
  ligatures: Object.fromEntries(WORDS.map((word) => [word, wordChar(word)])),
  variants: { [wordChar('home')]: FILLED },
}
const NAMED_FONT = testFont(NAMED_CHARACTERS, NAMED)
const named = (body: string, more: Files = {}): Files => ({
  'index.html': page(body),
  'app.css': `${face('Symbols', './symbols.ttf')}.symbols { font-family: Symbols }`,
  'symbols.ttf': NAMED_FONT,
  ...more,
})
const symbol = (...names: string[]): string => names.map((name) => `<i class="symbols">${name}</i>`).join('')

describe('icon fonts with words', () => {
  const wordsOf = async (files: Files, options: FontOptions = {}): Promise<string[]> => {
    const { build } = await fixture(files, { icons: 'used', ...options })
    const [only, ...others] = await facesOf(await build())
    expect(others).toEqual([])
    return [...ligaturesOf(only!.font).names.keys()].toSorted()
  }

  it('reads the names and the other drawings of a font', async () => {
    const ligatures = ligaturesOf(await openFont(NAMED_FONT))
    expect([...ligatures.names.keys()].toSorted()).toEqual(WORDS.toSorted())
    expect(namedShare(ligatures)).toBeGreaterThan(0.9)
    const home = ligatures.names.get('home')!
    expect(ligatures.withVariants([home])).toEqual(
      new Set([home, codes(LETTERS + FILLED).length + WORDS.length]),
    )
    expect(ligaturesOf(await openFont(testFont(ASCII))).names.size).toBe(0)
  })

  it('stays as it is without the option, and the report says what helps', async () => {
    const { build, messages } = await fixture(named(symbol('home')), { report: 'summary' })
    const faces = await facesOf(await build())
    expect(faces).toHaveLength(1)
    expect(lostNames(await openFont(NAMED_FONT), faces[0]!.font.data, WORDS)).toEqual([])
    expect(messages.join('\n')).toMatch(/symbols\.ttf has 506 icons.*icons: 'used'/)
  })

  it("keeps the icons of the site with icons: 'used'", async () => {
    const { build, messages } = await fixture(named(symbol('home', 'star_half')), {
      icons: 'used',
      report: 'summary',
    })
    const [only, ...others] = await facesOf(await build())
    expect(others).toEqual([])
    const before = await openFont(NAMED_FONT)
    expect(lostNames(before, only!.font.data, WORDS)).toEqual(
      WORDS.filter((word) => !['home', 'star_half'].includes(word)),
    )
    // The words still need all letters, and scripts can use the character as well.
    expect(only!.shown).toContain(wordChar('home'))
    expect(only!.bytes).toBeLessThan(NAMED_FONT.length / 10)
    // `font-feature-settings` and `font-variation-settings` can show the other drawing.
    const ligatures = ligaturesOf(only!.font)
    expect(ligatures.withVariants([ligatures.names.get('home')!]).size).toBe(2)
    expect(ligatures.withVariants([ligatures.names.get('star_half')!]).size).toBe(1)
    expect(only!.font.characters.length).toBeLessThan(LETTERS.length + 5)
    expect(messages.join('\n')).toMatch(/symbols\.ttf {2}[\d.]+ kB -> [\d.]+ k?B, 2 of 506 icons/)
  })

  it.each([
    ['a.js', "show('home'); const item = { icon: 'menu' }"],
    ['A.jsx', '<><Icon name="home" /><i className="symbols">\n  menu\n</i></>'],
    ['a.html', '<b>home menu</b>'],
    ['A.vue', '<template><v-icon icon="md:home" /><q-icon name="o_menu" /></template>'],
    ['a.css', '.a::before { content: "home" } .b::before { content: "menu" }'],
    ['a.yml', 'first: home\nsecond: menu'],
    ['a.pug', 'i.symbols home\ni.symbols menu'],
  ])('finds the names in %s', async (file, content) => {
    expect(await wordsOf(named('', { [`src/${file}`]: content }))).toEqual(['home', 'menu'])
  })

  it('does not count words in a sentence, or names of variables', async () => {
    const files = named(`<p>Go home, or open the menu</p>${symbol('star')}`, {
      'src/a.js': 'const settings = home.menu(star)',
    })
    expect(await wordsOf(files)).toEqual(['star'])
  })

  it('keeps the icons in keepIcons, and warns about others in the output', async () => {
    const files = named(`${symbol('home')}<script type="module" src="./main.js"></script>`, {
      'main.js': "import 'popup'",
      'node_modules/popup/package.json': '{ "name": "popup", "main": "popup.js", "type": "module" }',
      'node_modules/popup/popup.js': "document.body.append('arrow_drop_down')",
    })
    const { build, messages } = await fixture(files, { icons: 'used' })
    await build()
    expect(messages.join('\n')).toMatch(/"Symbols" \(arrow_drop_down\)/)
    expect(await wordsOf(files, { keepIcons: ['arrow_*', 'settings'] })).toEqual([
      'arrow_drop_down',
      'home',
      'settings',
    ])
  })

  it('loads the small file early with preload', async () => {
    const { build } = await fixture(named(symbol('home')), { icons: 'used', preload: true })
    const output = await build()
    const html = await output.read('index.html')
    expect(Array.from(html.matchAll(/as="font"[^>]*href="\/([^"]+)"/g), ([, href]) => href)).toEqual([
      (await facesOf(output))[0]!.file,
    ])
  })

  it('gives the stylesheet another name when it needs other icons', async () => {
    const nameFor = async (body: string): Promise<string> => {
      const { build } = await fixture(named(body), { icons: 'used' })
      return (await build()).files.find((name) => name.endsWith('.css'))!
    }
    expect(await nameFor(symbol('home'))).not.toBe(await nameFor(symbol('menu')))
  })
})

describe('icons with two colors', () => {
  const font = colorFont(ICONS, { kind: 'COLR 0', shared: '\uf8ff' })
  const files = site(icon('user', 'home'), { 'vendor/icons.ttf': font })

  it('are divided like all others', async () => {
    const faces = await facesOf(await (await fixture(files)).build())
    expect(faces.map(namesIn).map(({ length }) => length)).toEqual([NAMES.length - 2, 2])
    const old = painted(font)
    for (const { font, shown } of faces) {
      const now = painted(font.data)
      for (const char of shown) expect(now(char)).toBe(old(char))
    }
  })

  it("lose what nobody uses with icons: 'used', but not what keepIcons names", async () => {
    const { build } = await fixture(files, { icons: 'used', keepIcons: ['ic-star*'] })
    const faces = await facesOf(await build())
    expect(faces.map(namesIn)).toEqual([['user', 'home', 'star', 'star-fill']])
    expect(painted(faces[0]!.font.data)(charOf('star'))).toBe(painted(font)(charOf('star')))
  })

  it('also when words name them', async () => {
    const words = colorFont(NAMED_CHARACTERS, { kind: 'COLR 0', shared: '\uf8ff', ...NAMED })
    const { build } = await fixture(named(symbol('home', 'menu'), { 'symbols.ttf': words }), {
      icons: 'used',
    })
    const [only, ...others] = await facesOf(await build())
    expect(others).toEqual([])
    expect(only!.bytes).toBeLessThan(words.length / 3)
    for (const name of ['home', 'menu']) expect(painted(only!.font.data)(name)).toBe(painted(words)(name))
  })
})

describe('fonts that are not understood', () => {
  it('keeps a font whose colors are not known, and says why', async () => {
    const font = testFont(ICONS)
    const tables = readTables(font).set('COLR', Buffer.from([0, 9]))
    const files = site(icon('user'), { 'vendor/icons.ttf': Buffer.from(writeTables(tables, font)) })
    const { build, messages } = await fixture(files, { icons: 'used' })
    expect((await facesOf(await build())).map(({ shown }) => shown)).toEqual([ICONS])
    expect(messages.join('\n')).toContain('it has a COLR table of version 9')
  })

  it('makes a font smaller although its table of ligatures is broken', async () => {
    const font = await openFont(testFont(ICONS, { table: 'GSUB' }))
    const smaller = await openFont(Buffer.from(subset(font, codes(charOf('user')))))
    expect(smaller.characters).toEqual(codes(charOf('user')))
    const files = site(icon('user'), { 'vendor/icons.ttf': testFont(ICONS, { table: 'GSUB' }) })
    expect(await firstNames(files)).toEqual(['user'])
  })

  it('does not stop when the table of ligatures is wrong', async () => {
    const create = (broken: 'address' | 'amount'): Buffer =>
      testFont(`${LETTERS}${ICONS}`, { ligatures: { home: charOf('home') }, broken })
    expect(ligaturesOf(await openFont(create('address'))).names.size).toBe(0)
    expect([...ligaturesOf(await openFont(create('amount'))).names.keys()]).toEqual(['home'])
    for (const broken of ['address', 'amount'] as const) {
      const files = site(icon('user'), { 'vendor/icons.ttf': create(broken) })
      expect(await firstNames(files)).toEqual(['user'])
    }
  })
})

describe('keepIcons', () => {
  it('knows * as any text, and takes all other signs as they are', () => {
    expect(iconPattern('fa-*').test('fa-user')).toBe(true)
    expect(iconPattern('fa-*').test('xfa-user')).toBe(false)
    expect(iconPattern('a+').test('aa')).toBe(false)
  })
})
