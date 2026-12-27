import path from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { decode, scanProject } from '../src/scan.ts'
import { project, type Files } from './helpers.ts'

const scan = async (files: Files, content: string[] = [], folder = '.') =>
  scanProject({ root: path.join(await project(files), folder), content, skip: ['dist'] })

describe('decode', () => {
  it.each([
    ['a.html', '&ccedil;&#231;&#xE7; &amp;', 'ç'],
    ['a.vue', '&Scedil;', 'Ş'],
    ['a.js', String.raw`'\u015f \u{11f} \xfc'`, 'şğü'],
    ['a.json', String.raw`"\ud83d\ude00"`, '😀'],
    ['a.css', String.raw`content: "\2192"`, '→'],
    ['a.css', String.raw`content: "\f101 "`, '\uf101'],
  ])('reads the characters in %s: %s', (file, text, expected) => {
    const result = decode(text, file)
    for (const char of expected) expect(result).toContain(char)
  })

  it('does not take entities seriously in scripts', () => {
    expect(decode('a &ccedil; b', 'a.js')).not.toContain('ç')
  })

  it('survives numbers that are no characters', () => {
    expect(decode(String.raw`\u{ffffff}`, 'a.js')).toBe(String.raw`\u{ffffff}`)
    expect(decode(String.raw`\ffffff`, 'a.css')).toBe(String.raw`\ffffff`)
  })
})

describe('scanProject', () => {
  it('reads all kinds of files, and lists each character once', async () => {
    const found = await scan({
      'index.html': '<p>şş</p>',
      'src/App.vue': '<template>ğ</template>',
      'src/text/tr.json': '"ı"',
      'src/post.md': 'ü',
    })
    expect(found.text).toBe('üğış')
  })

  it('leaves out builds, packages, tests, hidden folders and other file types', async () => {
    const found = await scan({
      'dist/a.js': 'ą',
      'node_modules/a/index.js': 'ć',
      '.cache/a.js': 'ę',
      'src/a.test.ts': 'ł',
      'src/a.spec.tsx': 'ń',
      'package-lock.json': 'ó',
      'image.png': 'ś',
      'src/a.ts': 'ź',
    })
    expect(found.text).toBe('ź')
  })

  it('follows .gitignore files, also those above and below the root', async () => {
    const files = {
      '.git/HEAD': '',
      '.gitignore': 'generated/\n*.min.js\n',
      'site/index.html': 'a',
      'site/generated/a.js': 'ą',
      'site/a.min.js': 'ć',
      'site/src/.gitignore': 'x.js\n!keep.min.js\n',
      'site/src/x.js': 'ę',
      'site/src/keep.min.js': 'ł',
      'site/src/a.js': 'ń',
    }
    expect((await scan(files, [], 'site')).text).toBe('łń')
  })

  it('reads a site that is in an ignored folder', async () => {
    const files = { '.git/HEAD': '', '.gitignore': 'sites', 'sites/a/index.html': 'ą', 'sites/a/b.js': 'ć' }
    expect((await scan(files, [], 'sites/a')).text).toBe('ąć')
  })

  it('reads what "content" names, even when Git ignores it', async () => {
    const files = {
      'site/.gitignore': 'cms',
      'site/index.html': 'a',
      'site/cms/posts.json': '"ą"',
      'texts/a.md': 'ć',
      'texts/b.md': 'ę',
      'one.md': 'ł',
    }
    expect((await scan(files, ['cms', '../texts', '../one.md'], 'site')).text).toBe('ąćęł')
  })

  it('says when "content" does not exist', async () => {
    await expect(scan({ 'index.html': '' }, ['texts'])).rejects.toThrow('"content" names texts')
  })

  it('finds the languages of the site', async () => {
    const found = await scan({
      'index.html': '<!doctype html>\n<html class="a" lang="tr">',
      'en/index.html': "<html lang='en-US'>",
      'src/Layout.astro': '<html lang={lang}>',
      'src/layout.tsx': 'return <html lang="de">',
      'src/app.html': '<html lang="%lang%">',
      'src/a.html': '<a hreflang="fr" lang="es">',
    })
    expect(found.languages).toEqual(['de', 'en-US', 'tr'])
  })
})
