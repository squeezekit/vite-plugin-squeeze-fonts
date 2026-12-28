import { describe, expect, it } from 'vite-plus/test'
import squeezeFonts, { type FontOptions } from '../src/index.ts'
import { resolveOptions } from '../src/options.ts'
import { ASCII, face, fixture, page, testFont } from './helpers.ts'

const resolve = (options: unknown, env = {}) => resolveOptions(options as FontOptions, env)

describe('options', () => {
  it('has defaults', () => {
    expect(resolve({})).toMatchObject({
      characters: 'split',
      languages: undefined,
      keep: [],
      icons: undefined,
      keepIcons: [],
      axes: {},
      fallback: true,
      preload: false,
      scripts: 'auto',
      onError: 'fail',
      report: 'summary',
      disabled: false,
    })
    expect(resolve({ characters: undefined, onError: undefined })).toEqual(resolve({}))
  })

  it.each([
    [null, 'must be an object'],
    [{ character: 'all' }, 'Did you mean "characters"?'],
    [{ characters: 'none' }, '"characters" must be one of "split", "all", "used"'],
    [{ languages: 'tr' }, '"languages" must be an array'],
    [{ languages: ['xy'] }, 'unknown language "xy"'],
    [{ languages: ['turkish'] }, 'Use a code such as "tr"'],
    [{ keep: '' }, 'not empty'],
    [{ keep: 'U+20-10' }, 'ranges look like "U+0400-04FF"'],
    [{ icons: 'none' }, '"icons" must be one of "split", "all", "used"'],
    [{ keepIcons: 'fa-user fa-home' }, 'one name for each icon'],
    [{ keepIcons: ['.fa-user'] }, 'one name for each icon'],
    [{ axes: { weight: 400 } }, 'four characters'],
    [{ axes: { wght: [700, 400] } }, '[smallest, largest]'],
    [{ axes: { wght: '400' } }, '[smallest, largest]'],
    [{ fallback: 'Verdana' }, '"fallback" must be one of'],
    [{ families: { Inter: { include: 'a' } } }, 'Unknown option for the family "Inter" "include"'],
    [{ families: { Inter: { characters: 'x' } } }, '"characters" of the family "Inter" must be one of'],
    [{ preload: 'yes' }, '"preload" must be true or false'],
    [{ scripts: 'all' }, '"scripts" must be one of "auto", true, false'],
    [{ onError: 'ignore' }, '"onError" must be one of'],
    [{ report: true }, '"report" must be one of'],
    [{ concurrency: 0 }, '"concurrency" must be a positive whole number'],
    [{ content: [''] }, '"content" must contain texts'],
  ])('rejects %j', (options, message) => {
    expect(() => resolve(options)).toThrow(message)
  })

  it('passes the general settings on to families', () => {
    const { families } = resolve({
      keep: '₺',
      axes: { wght: 400 },
      families: { Inter: { characters: 'all' }, Lora: { keep: ['a'] } },
    })
    expect(families.get('inter')).toMatchObject({ characters: 'all', keep: ['₺'], axes: { wght: 400 } })
    expect(families.get('lora')).toMatchObject({ characters: 'split', keep: ['a'] })
  })

  it('reads environment variables', () => {
    expect(resolve({}, { SQUEEZEKIT_FONT_CHARACTERS: 'all' }).characters).toBe('all')
    expect(resolve({ icons: 'used' }, { SQUEEZEKIT_FONT_ICONS: 'all' }).icons).toBe('all')
    expect(() => resolve({}, { SQUEEZEKIT_FONT_ICONS: 'x' })).toThrow('SQUEEZEKIT_FONT_ICONS')
    expect(resolve({}, { SQUEEZEKIT_FONT_CACHE_DIR: 'x', SQUEEZEKIT_FONT_CONCURRENCY: '2' })).toMatchObject({
      cacheDir: 'x',
      concurrency: 2,
    })
    expect(resolve({}, { SQUEEZEKIT_FONT_DISABLE: '1' }).disabled).toBe(true)
    expect(() => resolve({}, { SQUEEZEKIT_FONT_CHARACTERS: 'x' })).toThrow('SQUEEZEKIT_FONT_CHARACTERS')
  })

  it('can be turned off', () => {
    process.env.SQUEEZEKIT_FONT_DISABLE = '1'
    try {
      expect(squeezeFonts()).toEqual([])
    } finally {
      delete process.env.SQUEEZEKIT_FONT_DISABLE
    }
  })
})

describe('messages', () => {
  const files = { 'index.html': page(), 'app.css': face('Test', './test.ttf'), 'test.ttf': testFont(ASCII) }

  it('warns about settings for a family that does not exist', async () => {
    const { build, messages } = await fixture(files, { families: { Tset: { characters: 'all' } } })
    await build()
    expect(messages.join('\n')).toContain('no font has this name. Did you mean "Test"?')
  })

  it('prints a summary, or nothing', async () => {
    const loud = await fixture(files)
    await loud.build()
    expect(loud.messages.join('\n')).toMatch(
      /1 font, [\d.]+ kB -> [\d.]+ kB \(-\d+%\), 1 created, 0 from cache/,
    )
    const quiet = await fixture(files, { report: false })
    await quiet.build()
    expect(quiet.messages.join('\n')).not.toContain('squeeze-fonts')
  })
})
