import path from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { STYLES, divideEmoji, isEmojiFont, type EmojiPiece, type EmojiRequest } from '../src/emoji.ts'
import type { FontOptions } from '../src/index.ts'
import { inRanges } from '../src/ranges.ts'
import { readTables, writeTables } from '../src/tables.ts'
import { tryFont } from '../src/tools.ts'
import { KINDS, colorFont, painted, type ColorFont } from './colors.ts'
import {
  ASCII,
  POLISH,
  builtFaces,
  codes,
  face,
  fixture,
  page,
  testFont,
  textOf,
  type BuiltFace,
  u16,
  u32,
  type Files,
  type Output,
} from './helpers.ts'

const row = (first: number, amount: number): string[] =>
  Array.from({ length: amount }, (_, i) => String.fromCodePoint(first + i))
const KEYS = [...'0123456789#*']
const TONES = row(0x1f3fb, 5)
const FLAG_LETTERS = row(0x1f1e6, 26)
const [JOINER, COLORED, KEY] = ['\u200d', '\ufe0f', '\u20e3']
const SINGLE = [...'©®™❤🔥🩹👩👨💻🚀👍👋🎉🍕✂', ...row(0x1f600, 80), ...row(0x1f400, 64)]

/** Emoji of several characters, as fonts have them: one with `U+FE0F`, and one without. */
const JOINED = [
  ...['❤', `❤${COLORED}`].flatMap((heart) => ['🔥', '🩹'].map((other) => heart + JOINER + other)),
  ...['👩', '👨'].flatMap((person) =>
    ['', ...TONES].flatMap((tone) => ['💻', '🚀'].map((job) => person + tone + JOINER + job)),
  ),
  `👩${JOINER}❤${COLORED}${JOINER}👨`,
  ...['👩', '👨', '👍', '👋'].flatMap((base) => TONES.map((tone) => base + tone)),
  '🇹🇷',
  '🇩🇪',
  '🇵🇱',
  '🇯🇵',
  '🇷🇴',
  ...KEYS.flatMap((key) => [key + KEY, key + COLORED + KEY]),
]
const CHARACTERS = [...KEYS, JOINER, COLORED, KEY, ...TONES, ...FLAG_LETTERS, ...SINGLE]
const ALL = [...KEYS, ...SINGLE, ...JOINED]

const create = (options: Partial<ColorFont> = {}, characters = CHARACTERS): Buffer => {
  const drawings = row(0xf0000, JOINED.length)
  return colorFont(characters.join(''), {
    kind: 'COLR 0',
    shared: '\ue000',
    hidden: drawings.join(''),
    ligatures: Object.fromEntries(JOINED.map((text, i) => [text, drawings[i]!])),
    points: 200,
    ...options,
  })
}
const emoji = create()

const site = (body: string, font: Buffer = emoji, more: Files = {}): Files => ({
  'index.html': page(body),
  'app.css': face('Test Emoji', './emoji.ttf'),
  'emoji.ttf': font,
  ...more,
})
const facesOf = async (output: Output): Promise<BuiltFace[]> =>
  (await builtFaces(await output.read(/\.css$/), output.dir)).filter(({ family }) => family === 'Test Emoji')
async function built(body: string, options: FontOptions = {}, font?: Buffer) {
  const { build, messages } = await fixture(site(body, font), { report: 'verbose', ...options })
  const faces = await facesOf(await build())
  return { faces, first: faces.at(-1)!, others: faces.slice(0, -1), messages: messages.join('\n') }
}
const has = ({ ranges }: BuiltFace, character: number): boolean => !ranges || inRanges(ranges, character)

/** Safari takes the last rule for the first character, and that file has to know all others. */
function safari(faces: BuiltFace[], text: string): BuiltFace | undefined {
  const found = faces.findLast((one) => has(one, codes(text)[0]!))
  return found && codes(text).every((character) => found.font.characters.includes(character))
    ? found
    : undefined
}
/** Chrome takes the last rule for all characters, and loads each file whose range has one of them. */
function chrome(faces: BuiltFace[], text: string): BuiltFace | undefined {
  return faces.findLast((one) => codes(text).every((character) => has(one, character)))
}

function expectSame(font: Uint8Array, faces: BuiltFace[], texts: readonly string[] = ALL): void {
  const old = painted(font)
  const now = new Map(faces.map((one) => [one, painted(one.font.data)]))
  for (const text of texts) {
    for (const browser of [safari, chrome]) {
      const found = browser(faces, text)
      expect(found, `${browser.name} finds no file for ${text}`).toBeDefined()
      expect(now.get(found!)!(text) === old(text), `${browser.name} draws ${text}`).toBe(true)
    }
  }
}

describe('isEmojiFont', () => {
  it.each([
    [true, CHARACTERS.join('')],
    [true, '😀😁'],
    [true, '0123456789#*😀😁'],
    // Most fonts for text have some characters that count as emoji.
    [false, `${ASCII}©®™`],
    [false, `${ASCII}${POLISH}©®™❤✂☎⭐`],
    [false, ASCII],
    [false, '\ue000\ue001'],
    [false, ''],
  ])('is %s for %j', (expected, characters) => {
    expect(isEmojiFont(codes(characters))).toBe(expected)
  })
})

describe('divideEmoji', () => {
  /** A font without `U+FE0F` in its characters, as most of them are. */
  const FONT = codes([...CHARACTERS, ...'⛹♀♂😮💨😵💫🐻❄🏴'].join('')).filter((one) => !STYLES.includes(one))
  const TEXTS = [
    ...JOINED.filter((text) => !text.includes(COLORED)),
    `❤${JOINER}🔥`,
    `😮${JOINER}💨`,
    `😵${JOINER}💫`,
    `🐻${JOINER}❄`,
    ...['', ...TONES].flatMap((tone) => ['♀', '♂'].map((sign) => `⛹${tone}${JOINER}${sign}`)),
    ...['👩', '👨'].map((other) => `👩${JOINER}❤${JOINER}${other}`),
  ]
  const divided = (text: string, more: Partial<EmojiRequest> = {}): EmojiPiece[] => {
    const { first, others } = divideEmoji({
      characters: FONT,
      sequences: {
        all: TEXTS.map((one, i) => ({ characters: codes(one), glyphs: [i] })),
        neighbors: [],
        withVariants: (glyphs) => new Set(glyphs),
      },
      available: FONT,
      wanted: codes(text),
      styled: codes('#*©❤'),
      bytes: 2_000_000,
      ...more,
    })
    return [...others, first]
  }
  /** The place of the file that a browser takes for an emoji, and how many it loads to find it. */
  const inSafari = (pieces: EmojiPiece[], text: string): number => {
    const found = pieces.findLastIndex(({ characters }) => characters.includes(codes(text)[0]!))
    const { characters, hidden, sequences } = pieces[found]!
    const knows = codes(text).every((one) => characters.includes(one) || hidden.includes(one))
    return knows && (codes(text).length === 1 || sequences.some((one) => textOf(one) === text)) ? found : -1
  }
  const inChrome = (pieces: EmojiPiece[], text: string): [file: number, loaded: number] => {
    const all = codes(text)
    const found = pieces.findLastIndex(({ characters }) => all.every((one) => characters.includes(one)))
    const loaded = pieces.slice(found).filter(({ characters }) => all.some((one) => characters.includes(one)))
    const shows = all.length === 1 || pieces[found]?.sequences.some((one) => textOf(one) === text)
    return [shows ? found : -1, loaded.length]
  }

  it.each([
    ['text', 'Hello'],
    ['an emoji', '🎉'],
    ['a digit', '1🎉'],
    ['a person', '👩'],
    ['a heart', '❤'],
    ['a joined emoji', `👩${JOINER}💻`],
    ['a flag', '🇹🇷'],
    ['a skin color', '👍🏽'],
  ])('shows every emoji when the site has %s', (_, text) => {
    const pieces = divided(text)
    expect(pieces.length).toBeGreaterThan(5)
    for (const one of [...FONT.map((character) => textOf([character])), ...TEXTS]) {
      expect(inSafari(pieces, one), `Safari with ${one}`).toBeGreaterThan(-1)
      expect(inChrome(pieces, one)[0], `Chrome with ${one}`).toBeGreaterThan(-1)
    }
  })

  it('loads one file for nearly every emoji', () => {
    const pieces = divided('Hello')
    for (const one of ['😀', '🎉', '❤', '1', `1${KEY}`, `❤${JOINER}🔥`, '👍🏽', '🇹🇷', '👩'])
      expect(inChrome(pieces, one)[1], one).toBe(1)
    expect(Math.max(...TEXTS.map((one) => inChrome(pieces, one)[1]))).toBeLessThan(4)
  })

  it('only puts what the site needs into the first file', () => {
    const first = divided('🎉👩').at(-1)!
    expect(textOf(first.characters)).toBe('🎉👩')
    expect(first.isExact).toBe(true)
    // Safari takes this file for everything that begins with `👩`.
    expect(textOf(first.hidden)).toContain('💻')
    expect(first.sequences).toHaveLength(TEXTS.filter((text) => text.startsWith('👩')).length)
  })

  it('puts what the site has into no other file', () => {
    const [first, ...others] = divided('🎉').toReversed()
    expect(first!.characters).toEqual(codes('🎉'))
    expect(others.flatMap(({ characters }) => characters)).not.toContain(codes('🎉')[0])
  })

  it('has small families in the first file with a joiner, but no large ones', () => {
    const { characters } = divided(`🎉${JOINER}`).at(-1)!
    for (const one of codes('❤🔥🩹')) expect(characters).toContain(one)
    for (const one of codes('⛹👩😮')) expect(characters).not.toContain(one)
  })

  it('has keys for digits', () => {
    expect(divided('1').at(-1)!.characters).toEqual([0x31, 0x20e3])
    expect(divided('1', { available: codes('1🎉') }).at(-1)!.characters).toEqual([0x31])
  })

  it('has one character in every file that the font knows with U+FE0F', () => {
    for (const text of ['Hello', '🎉', '❤']) {
      for (const { characters, hidden } of divided(text)) {
        expect(hidden).toEqual(expect.arrayContaining([...STYLES]))
        for (const style of STYLES) expect(characters).not.toContain(style)
        expect([...characters, ...hidden].some((one) => codes('#*©❤').includes(one))).toBe(true)
      }
    }
  })

  it('does not take a list of all emoji for the text of the site', () => {
    const [first] = divided(`1${SINGLE.join('')}`).toReversed()
    expect(first!.characters).toEqual([0x31, 0x20e3])
  })

  it('has fewer files when the font is small, and never loses a character', () => {
    for (const bytes of [1000, 20_000, 100_000, 400_000, 5_000_000]) {
      const pieces = divided('🎉', { bytes })
      expect(new Set(pieces.flatMap(({ characters }) => characters))).toEqual(new Set(FONT))
      expect(pieces.length).toBeLessThan(3 + bytes / 16_000)
    }
    expect(divided('🎉', { bytes: 1000 })).toHaveLength(2)
  })

  it('stays within its unicode-range', () => {
    const available = codes(`❤🔥${JOINER}👩💻😀`)
    const pieces = divided('👩', { available })
    for (const { characters } of pieces) for (const one of characters) expect(available).toContain(one)
    expect(new Set(pieces.flatMap(({ characters }) => characters))).toEqual(new Set(available))
  })
})

describe('a font with emoji', () => {
  it.each(KINDS)('shows every emoji as before with colors in %s', async (kind) => {
    const font = create({ kind })
    for (const body of ['Hello', '1 🎉', `👩${JOINER}💻 ❤️`]) {
      const { faces } = await built(body, {}, font)
      expect(faces.length).toBeGreaterThan(1)
      expectSame(font, faces)
    }
  })

  it('shows every emoji as before without colors, too', async () => {
    const drawings = row(0xf0000, JOINED.length)
    const ligatures = Object.fromEntries(JOINED.map((text, i) => [text, drawings[i]!]))
    const font = testFont(CHARACTERS.join(''), { hidden: drawings.join(''), ligatures, points: 200 })
    const { faces } = await built('🎉', {}, font)
    expect(faces.length).toBeGreaterThan(2)
    expectSame(font, faces)
  })

  it('puts the emoji of the site into the first file', async () => {
    const { first, others, messages } = await built('Party 🎉 🍕')
    expect(first.shown).toContain('🎉')
    expect(first.shown).toContain('🍕')
    expect(first.shown).not.toContain('😀')
    expect(first.bytes).toBeLessThan(emoji.length / 10)
    expect(others.map(({ file }) => /-rest\d+/.exec(file)?.[0])).toEqual(
      others.map((_, i) => `-rest${others.length - i}`),
    )
    expect(messages).toMatch(/1 font, .+ that only load with rare characters or other emoji/)
  })

  it('has a space in the range of the first file, because browsers read the height of a line there', async () => {
    const { first, others } = await built('🎉')
    expect(first.font.characters).not.toContain(0x20)
    expect(inRanges(first.ranges!, 0x20)).toBe(true)
    for (const one of others) expect(inRanges(one.ranges!, 0x20)).toBe(false)
  })

  it('names no character in a range that the file does not have', async () => {
    const { faces } = await built('😀😂🎉')
    for (const { font, ranges } of faces) {
      const promised = codes(CHARACTERS.join('')).filter((character) => inRanges(ranges!, character))
      expect(promised.filter((character) => !font.characters.includes(character))).toEqual([])
    }
  })

  it('does not load an emoji for text', async () => {
    for (const body of ['Hello', '1 🎉']) {
      const { others } = await built(body)
      for (const one of others) {
        for (const character of codes(ASCII)) {
          expect(one.shown).not.toContain(textOf([character]))
          expect(one.ranges!.some(([from, to]) => from <= character && character <= to)).toBe(false)
        }
      }
    }
  })

  it('keeps the parts of large families out of the small files', async () => {
    const { faces } = await built('Hello')
    const filesFor = (text: string): BuiltFace[] =>
      faces.filter((one) => codes(text).some((character) => has(one, character)))
    // Chrome looks at each file from the last one on, until it finds the emoji.
    const loadedFor = (text: string): number => {
      const found = faces.indexOf(chrome(faces, text)!)
      return filesFor(text).filter((one) => faces.indexOf(one) >= found).length
    }
    expect(loadedFor('😀')).toBe(1)
    expect(loadedFor('❤')).toBe(1)
    expect(loadedFor(`❤${COLORED}`)).toBe(1)
    expect(loadedFor('👍🏽')).toBe(1)
    expect(loadedFor('🇹🇷')).toBe(1)
    expect(loadedFor(`1${COLORED}${KEY}`)).toBe(1)
    expect(loadedFor(`👩${JOINER}💻`)).toBeLessThan(4)
  })

  it('has the small joined emoji next to the joiner', async () => {
    // Without `U+FE0F`, Safari looks for each character on its own.
    const { first } = await built(`👩${JOINER}💻`)
    expect([...first.shown]).toEqual(expect.arrayContaining(['❤', '🔥', JOINER]))
    expect(painted(first.font.data)(`❤${JOINER}🔥`).match(/^glyph/gm)).toHaveLength(1)
  })

  it('knows U+FE0F in every file when the font does', async () => {
    const characters = CHARACTERS.filter((one) => one !== COLORED)
    const font = testFont(characters.join(''), { styled: '#*0123456789©❤', points: 200 })
    const { faces } = await built('🎉', {}, font)
    expect(faces.length).toBeGreaterThan(2)
    for (const { font } of faces) {
      const cmap = Buffer.from(font.data).subarray(0, 4000).toString('latin1')
      // The number of a table of this kind, and the only selector in it.
      const one = Buffer.concat([u32(1), Buffer.from([0]), u16(0xfe0f)]).toString('latin1')
      expect(cmap.split(one)[0]!.slice(-6, -4)).toBe(u16(14).toString('latin1'))
    }
  })

  it('does not count a list of all emoji as the text of the site', async () => {
    const { first, faces } = await built('Hello 1', {}, undefined)
    const picker = await fixture(site('Hello 1', emoji, { 'main.js': `console.log('${SINGLE.join('')}')` }))
    const output = await picker.build()
    expect((await facesOf(output)).map(({ file }) => file)).toEqual(faces.map(({ file }) => file))
    expect(first.shown).not.toContain('😀')
  })

  it('only has what its unicode-range allows', async () => {
    const css = face('Test Emoji', './emoji.ttf', 'unicode-range: U+1F600-1F64F, U+31')
    const { build } = await fixture(site('Hello 😀', emoji, { 'app.css': css }))
    const faces = await facesOf(await build())
    expect(textOf(codes(faces.map(({ shown }) => shown).join('')).toSorted((a, b) => a - b))).toBe(
      ['1', ...row(0x1f600, 80)].join(''),
    )
  })

  it('writes the same files every time, also when the plugin is there twice', async () => {
    const names = async (options: FontOptions | FontOptions[]): Promise<string[]> => {
      const { build } = await fixture(site('🎉 ❤️'), options)
      return (await build()).files.toSorted()
    }
    const once = await names({})
    expect(await names({})).toEqual(once)
    const fonts = (files: string[]): string[] => files.filter((file) => file.endsWith('.woff2'))
    expect(fonts(await names([{}, {}]))).toEqual(fonts(once))
  })

  it('leaves no marks in the stylesheet', async () => {
    const { build } = await fixture(site('🎉'))
    expect(await (await build()).read(/\.css$/)).not.toContain('sqk')
  })
})

describe('the options', () => {
  it('keep only the emoji of the site with characters: "used"', async () => {
    const text = `🎉 👩🏽${JOINER}💻 🇹🇷 1${COLORED}${KEY}`
    const { faces } = await built(text, { characters: 'used' })
    expect(faces).toHaveLength(1)
    expectSame(emoji, faces, ['🎉', `👩🏽${JOINER}💻`, '🇹🇷', `1${COLORED}${KEY}`, '👩🏽', '👩', '1'])
    expect(faces[0]!.shown).not.toContain('😀')
    expect(faces[0]!.bytes).toBeLessThan(emoji.length / 8)
  })

  it('keep everything together with characters: "all" and app', async () => {
    for (const options of [{ characters: 'all' }, { app: true }] satisfies FontOptions[]) {
      const { faces } = await built('🎉', options)
      expect(faces).toHaveLength(1)
      expectSame(emoji, faces)
    }
  })

  it('load the first file early with preload', async () => {
    const { build } = await fixture(
      site('<h1>🎉</h1>', emoji, {
        'app.css': `${face('Test Emoji', './emoji.ttf')} h1 { font-family: 'Test Emoji' }`,
      }),
      { preload: true },
    )
    const output = await build()
    expect(await output.read('index.html')).toContain(`href="/${(await facesOf(output)).at(-1)!.file}"`)
  })
})

describe('files for different browsers', () => {
  const css = (more = ''): string =>
    `@font-face { font-family: 'Test Emoji'; src: url(./one.ttf) format('truetype') tech(color-COLRv1),
      url(./two.ttf) format('truetype') tech(color-SVG)${more} }`
  const files = (more?: string, two = create({ kind: 'SVG' })): Files =>
    site('🎉', emoji, { 'app.css': css(more), 'one.ttf': create({ kind: 'COLR 1' }), 'two.ttf': two })
  const sourcesOf = ({ src }: BuiltFace): string[] =>
    Array.from(
      src.matchAll(/url\(\/?([^)]+)\) format\("woff2"\)( tech\([^)]+\))?/g),
      ([, file, tech]) => `${path.basename(file!).replace(/-[\w-]{8}\.woff2/, '')}${tech ?? ''}`,
    )

  it('are divided in the same way', async () => {
    const { build } = await fixture(files())
    const output = await build()
    const faces = await facesOf(output)
    expect(sourcesOf(faces.at(-1)!)).toEqual(['one tech(color-colrv1)', 'two tech(color-svg)'])
    expect(sourcesOf(faces[0]!)).toEqual([
      `one-rest${faces.length - 1} tech(color-colrv1)`,
      `two-rest${faces.length - 1} tech(color-svg)`,
    ])
    const others = await builtFaces(
      (await output.read(/\.css$/)).replaceAll(
        /url\([^)]+\) ?format\("woff2"\) ?tech\(color-colrv1\),/gi,
        '',
      ),
      output.dir,
    )
    expectSame(create({ kind: 'COLR 1' }), faces)
    expectSame(create({ kind: 'SVG' }), others)
  })

  it('end with the first one that every browser knows', async () => {
    const { build } = await fixture(files(`, url(./emoji.ttf) format('truetype'), url(./two.ttf)`))
    const [first] = (await facesOf(await build())).toReversed()
    expect(sourcesOf(first!)).toEqual(['one tech(color-colrv1)', 'two tech(color-svg)', 'emoji'])
  })

  it.each([
    ['other characters', create({ kind: 'SVG' }, CHARACTERS.slice(0, -1))],
    ['a license that forbids it', create({ kind: 'SVG', fsType: 0x100 })],
    ['a broken font', Buffer.alloc(9000, 'no font')],
  ])('stay as they are with %s', async (_, two) => {
    const { build, messages } = await fixture(files('', two), { report: 'verbose' })
    const output = await build()
    expect(await output.read(/\.css$/)).toMatch(
      /url\([^)]+\.ttf\)format\("truetype"\)tech\(color-colrv1\),url\((?:[^)]+\.ttf|data:[^)]+)\)/,
    )
    expect(messages.join('\n')).toContain('files for different browsers do not have the same characters')
  })
})

describe('emoji that are not understood', () => {
  const tables = readTables(emoji)
  const broken = Buffer.from(writeTables(tables.set('COLR', tables.get('COLR')!.subarray(0, 40)), emoji))

  it.each([
    ['joins them in an unknown way', create({ table: 'morx' }), 'does not know how it joins emoji'],
    ['has broken colors', broken, 'the plugin cannot read its colors'],
  ])('stay in one file when the font %s', async (_, font, reason) => {
    const { faces, messages } = await built('🎉', {}, font)
    expect(faces).toHaveLength(1)
    expect(faces[0]!.ranges).toBeUndefined()
    expect(messages).toContain(reason)
  })
})

describe('tryFont', () => {
  it('knows how small a font with emoji gets', async () => {
    const { bytes, reason } = await tryFont(emoji, 'Hello 🎉', ['en'])
    const { first } = await built('Hello 🎉')
    expect(reason).toBeUndefined()
    expect(bytes).toBe(first.bytes)
  })

  it('counts the whole font when it stays in one file', async () => {
    const { bytes } = await tryFont(create({ table: 'morx' }), '🎉', ['en'])
    expect(bytes).toBeGreaterThan(20_000)
  })
})
