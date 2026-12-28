import { describe, expect, it } from 'vite-plus/test'
import { fontUses } from '../src/uses.ts'

const IMPORT = "import url from './a.ttf'\n"
/** The only font in a script. */
const useOf = (code: string, id = '/main.ts') => {
  const [use, ...others] = fontUses(code, id)
  expect(others).toEqual([])
  return use
}
const goalsOf = (code: string, id?: string) => useOf(IMPORT + code, id)?.goals
const inter = [{ family: 'Inter' }]

describe('a font goes to the browser', () => {
  it.each([
    ['new FontFace()', "new FontFace('Inter', `url(${url})`)"],
    [
      'a format and quotes',
      `new FontFace("Inter", \`url("\${url}") format('truetype')\`, { weight: '100 900' })`,
    ],
    ['texts with a plus', "new window.FontFace('Inter', 'url(' + url + ')')"],
    ['a part of the URL', "new FontFace('Inter', `url('${url}?v=1#a')`)"],
    ['CSS', "style.textContent = `@font-face { font-family: 'Inter'; src: url(${url}) format('truetype') }`"],
    ['a template of a library', 'createGlobalStyle`@font-face{font-family:Inter;src:url(${url})} ${other}`'],
    [
      'CSS as an object',
      "({ '@font-face': { fontFamily: \"'Inter'\", src: `url(${url}) format('truetype')` } })",
    ],
    [
      'a constant',
      "const src = `url(${url})`; const css = '@font-face{src:' + src; const a = url; new FontFace('Inter', `url(${a})`)",
    ],
    ['TypeScript', "new FontFace('Inter', `url(${(url as string)!})`)"],
    ['a choice', "new FontFace('Inter', `url(${isOld ? url : other})`)"],
  ])('with %s', (_, code) => {
    const goals = goalsOf(code)
    expect(goals?.map(({ family }) => family).filter(Boolean)).toEqual(['Inter'])
  })

  it('with a function of the same file', () => {
    const load =
      'async function load(name, url, more = {}) { const face = new FontFace(name, `url(${url})`, more) }\n'
    expect(goalsOf(`${load}load('Inter', url)`)).toEqual([{ family: undefined }])
    expect(
      goalsOf(
        'const load = ({ name, src }) => new FontFace(name, `url(${src})`); load({ name: "a", src: url })',
      ),
    ).toEqual([{ family: undefined }])
    expect(
      goalsOf('const load = ({ src: at = "" }) => new FontFace("Inter", `url(${at})`); load({ src: url })'),
    ).toEqual(inter)
  })

  it('although a function uses the same name for something else', () => {
    const face = "new FontFace('Inter', `url(${url})`); "
    for (const other of [
      '(url) => fetch(url)',
      '({ a: [url] }) => fetch(url)',
      'function (...url) { fetch(url) }',
    ])
      expect(goalsOf(`${face}const other = ${other}`), other).toEqual(inter)
    for (const other of ['(a = url) => fetch(a)', '({ url: a }) => fetch(url)', '({ a = url }) => fetch(a)'])
      expect(goalsOf(`${face}const other = ${other}`), other).toBeUndefined()
  })

  it('with several of these', () => {
    const code = "new FontFace('A', `url(${url})`); new FontFace('B', `url(${url})`)"
    expect(goalsOf(code)).toEqual([{ family: 'A' }, { family: 'B' }])
  })
})

describe('a font goes to a game engine', () => {
  it.each([
    ['Phaser', "this.load.font('Inter', url, 'truetype')"],
    ['Phaser', "scene.load.font({ key: 'Inter', url, format: 'truetype' })"],
    ['Phaser', "this.load.font([{ key: 'Inter', url: url }, { key: 'Other', url: other }])"],
    ['PixiJS', "import { Assets } from 'pixi.js'; Assets.load({ src: url, data: { family: 'Inter' } })"],
    [
      'PixiJS',
      "import * as PIXI from 'pixi.js'; PIXI.Assets.add([{ alias: 'a', src: [url], data: { family: 'Inter' } }])",
    ],
    [
      'PixiJS',
      "import { Assets } from 'pixi.js'; Assets.init({ manifest: { bundles: [{ name: 'a', assets: [{ src: url, data: { family: 'Inter' } }] }] } })",
    ],
    ['Excalibur', "import { FontSource } from 'excalibur'; new FontSource(url, 'Inter')"],
    ['Excalibur', "import * as ex from 'excalibur'; new ex.FontSource(url, 'Inter')"],
    ['Kaplay', "import kaplay from 'kaplay'; const k = kaplay(); k.loadFont('Inter', url)"],
  ])('with %s: %s', (_, code) => {
    expect(goalsOf(code)).toMatchObject(inter)
  })

  it('knows when PixiJS takes the name from the file', () => {
    const pixi = "import { Assets } from 'pixi.js'; "
    expect(goalsOf(`${pixi}Assets.load(url)`)).toEqual([{ family: undefined, namedByFile: true }])
    expect(goalsOf(`${pixi}Assets.addBundle('fonts', { Inter: url })`)).toMatchObject([{ namedByFile: true }])
    expect(goalsOf(`${pixi}Assets.load({ src: url, parser: 'text' })`)).toBeUndefined()
    expect(goalsOf(`${pixi}Assets.load({ src: 'a.json', data: { font: url } })`)).toBeUndefined()
  })
})

describe('nobody knows what reads a font', () => {
  it.each([
    ['nothing', ''],
    ['a request', 'fetch(url).then((response) => response.arrayBuffer())'],
    ['a library', "import opentype from 'opentype.js'; opentype.load(url)"],
    ['a property', 'const text = new Text(); text.font = url'],
    ['a component', 'const a = <Text font={url}>Hi</Text>', '/main.tsx'],
    ['another file', 'export { url }'],
    ['another file, as a constant', 'export const font = url'],
    ['another file, as a default', 'export default { url }'],
    ['a variable', 'let a = url; new FontFace("a", `url(${a})`)'],
    ['a list', "const all = [['Inter', url]]; for (const [a, b] of all) new FontFace(a, `url(${b})`)"],
    ['another function', "import { load } from './load'; load('Inter', url)"],
    [
      'two functions with one name',
      "{ function load(a) { new FontFace('a', `url(${a})`) } } { function load(a) { fetch(a) } } load(url)",
    ],
    [
      'a function that also reads it',
      "function load(a) { fetch(a); new FontFace('a', `url(${a})`) } load(url)",
    ],
    ['arguments of any number', "function load(a) { new FontFace('a', `url(${a})`) } load(...list, url)"],
    [
      'a parameter with the name of a function',
      "function load(a) { new FontFace('a', `url(${a})`) } const run = (load) => load(url)",
    ],
    [
      'a parameter around it',
      "function load(a) { new FontFace('a', `url(${a})`) } const run = ({ load }) => () => load(url)",
    ],
    [
      'an import with the name of an inner function',
      "import { load } from 'opentype.js'; { const load = (a) => new FontFace('a', `url(${a})`) } load(url)",
    ],
    [
      'a variable with the name of an inner function',
      "const load = opentype.load; { const load = (a) => new FontFace('a', `url(${a})`) } load(url)",
    ],
    [
      'a function that can change',
      "let load = (a) => new FontFace('a', `url(${a})`); load = fetch; load(url)",
    ],
    ['a text that is no url()', 'const text = `font: ${url}`'],
    ['a comparison', "new FontFace('a', `url(${url === 'x'})`)"],
    ['a comparison of a text', "'url(' + url + ')' === a; url === b"],
    [
      'Assets of the project',
      "import { Assets } from './assets'; import { Text } from 'pixi.js'; Assets.load(url)",
    ],
    ['a function like in Kaplay', "import p5 from 'p5'; p.loadFont('Inter', url)"],
    ['the wrong argument', "this.load.font(url, 'Inter')"],
    ['code with a mistake', 'new FontFace("a", `url(${url})`'],
  ])('with %s', (_, code, id = '/main.ts') => {
    expect(fontUses(IMPORT + code, id).filter(({ goals }) => goals)).toEqual([])
  })

  it('when only one use of several is clear', () => {
    expect(goalsOf("new FontFace('Inter', `url(${url})`); reader.load(url)")).toBeUndefined()
  })

  it('when a pattern loads the same files', () => {
    const face = "new FontFace('Inter', `url(${url})`); "
    expect(goalsOf(`${face}import.meta.glob('./*.ttf', { query: '?url' })`)).toBeUndefined()
    expect(goalsOf(`${face}import.meta.glob(['./fonts/*'])`)).toBeUndefined()
    expect(goalsOf(`${face}import.meta.glob('./*.png')`)).toEqual(inter)
  })

  it('when a script imports it in another way', () => {
    for (const code of [
      "import('./a.ttf')",
      "export { default } from './a.ttf'",
      "import * as all from './a.ttf'",
    ]) {
      expect(fontUses(code, '/main.ts')).toEqual([{ url: './a.ttf', goals: undefined }])
    }
  })
})

describe('new URL()', () => {
  it('is a font like an import', () => {
    const url = "new URL('./a.ttf', import.meta.url)"
    for (const code of [
      `new FontFace('Inter', \`url(\${${url}})\`)`,
      `const font = ${url}.href; new FontFace('Inter', \`url(\${font})\`)`,
      `new FontFace('Inter', 'url(' + String(${url}) + ')')`,
      `this.load.font('Inter', ${url}.toString())`,
    ])
      expect(useOf(code), code).toEqual({ url: './a.ttf', goals: inter })
    expect(useOf(`fetch(${url})`)!.goals).toBeUndefined()
    expect(useOf(`const { pathname } = ${url}`)!.goals).toBeUndefined()
  })

  it('needs the address of the file', () => {
    expect(fontUses("new FontFace('a', `url(${new URL('./a.ttf', location.href)})`)", '/main.js')).toEqual([])
  })
})

describe('kinds of files', () => {
  const face = "new FontFace('Inter', `url(${url})`)"

  it('reads scripts, also those in HTML files, with JSX or with types', () => {
    for (const id of [
      '/a.js',
      '/a.mjs',
      '/a.jsx',
      '/a.ts',
      '/a.mts',
      '/a.tsx',
      '/index.html?html-proxy&index=0.js',
    ])
      expect(goalsOf(face, id), id).toEqual(inter)
    expect(goalsOf(`${face}; const a = <b/>`, '/a.js')).toEqual(inter)
    expect(goalsOf(`const a = <T,>(b: T) => <string>b; ${face}`, '/a.ts')).toEqual(inter)
    expect(fontUses(IMPORT + face, '/a.astro')).toEqual([])
  })

  it.each(['/App.vue', '/App.svelte'])('reads the scripts of %s', (id) => {
    const component = (more = '') =>
      `<script>let a</script>\n<script setup lang="ts">${IMPORT}const b: string = ''; ${face}</script>\n<p>${more}</p>`
    expect(useOf(component(), id)!.goals).toEqual(inter)
    expect(useOf(component('{{ urls }}'), id)!.goals).toEqual(inter)
    expect(useOf(component('<Text :font="url" />'), id)!.goals).toBeUndefined()
  })
})
