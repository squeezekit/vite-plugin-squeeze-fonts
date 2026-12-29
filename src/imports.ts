import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { resolveFile, urlsIn, type ResolveId } from '@squeezekit/core'
import type { ResolvedConfig } from 'vite'
import { descriptor, fontFaces } from './syntax.ts'

export const FONT_FILE = /\.(?:woff2?|ttf|otf)$/i
const FONTS = { pattern: FONT_FILE, name: 'fonts' }

const withoutQuery = (url: string): string => url.replace(/[?#].*$/s, '')

/** The files that a stylesheet loads with `@import`. */
const importsIn = (css: string): string[] =>
  Array.from(
    css
      .replace(/\/\*.*?\*\//gs, '')
      .matchAll(/@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^\s"'();]+))/gi),
    ([, double, single, plain]) => withoutQuery((double ?? single ?? plain)!),
  )

/**
 * Finds the font files of a stylesheet before Vite has read it, also in what it loads with `@import`. Vite does
 * not tell plugins about these. What cannot be found is left out, such as the files of a preprocessor.
 */
export async function fontFilesOf(
  css: string,
  file: string,
  config: ResolvedConfig,
  resolveId: (url: string, from: string) => ReturnType<ResolveId>,
): Promise<string[]> {
  const files = new Set<string>()
  const seen = new Set([file])
  const visit = async (code: string, importer: string): Promise<void> => {
    const from = path.dirname(importer)
    const urls = fontFaces(code).flatMap((face) => urlsIn(descriptor(face, 'src') ?? ''))
    for (const url of new Set(urls.map(withoutQuery))) {
      const found = await resolveFile({
        url,
        from,
        config,
        types: FONTS,
        html: true,
        resolveId: (id) => resolveId(id, importer),
      })
      if ('file' in found) files.add(found.file)
      // Plugins that create CSS also write whole paths, and Vite accepts them.
      else if (path.isAbsolute(url) && FONT_FILE.test(url) && existsSync(url)) files.add(url)
    }
    for (const name of importsIn(code)) {
      if (/^(?:[a-z]+:|\/\/)/i.test(name)) continue
      const near = path.resolve(from, name)
      const id = existsSync(near) ? near : await resolveId(name, importer)
      const next = id && withoutQuery(id)
      if (!next || !/\.css$/i.test(next) || seen.has(next)) continue
      seen.add(next)
      await visit(await readFile(next, 'utf8').catch(() => ''), next)
    }
  }
  await visit(css, file)
  return [...files]
}
