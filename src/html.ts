import type { Output } from './stylesheets.ts'
import { findOutput } from '@squeezekit/core'

const STYLE = /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi

/** The stylesheets that are written into a page. */
export const stylesIn = (html: string): string[] =>
  Array.from(html.matchAll(STYLE), ([, , css]) => css!).filter((css) => /font/i.test(css))

export const replaceStyles = (html: string, replace: (css: string) => string): string =>
  html.replace(STYLE, (_, open: string, css: string, close: string) => open + replace(css) + close)

const attribute = (tag: string, name: string): string | undefined => {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag)
  return match?.[1] ?? match?.[2] ?? match?.[3]
}

/**
 * Lets `<link rel="preload">` load the new file. Without this, visitors would load
 * the original first, and never use it. `newName` returns `undefined` for other files.
 */
export function replacePreloads(
  html: string,
  { fileName, sourceOf }: Pick<Output, 'fileName' | 'sourceOf'>,
  newName: (name: string) => string | undefined | false,
): string {
  return html.replace(/<link\b[^>]*>/gi, (tag) => {
    const href = attribute(tag, 'href')
    if (!href || !/\bpreload\b/i.test(attribute(tag, 'rel') ?? '')) return tag
    if (attribute(tag, 'as')?.toLowerCase() !== 'font') return tag
    const found = findOutput(href, fileName, sourceOf)
    const name = found && newName(found.name)
    if (!found || name === undefined) return tag
    // The page does not use the font at all.
    if (name === false) return ''
    const path = href.replace(/[?#].*$/, '')
    const encoded = [found.name, encodeURI(found.name)].find((end) => path.endsWith(end))
    // A relative URL such as `../assets/a.woff2` may only contain a part of the name.
    if (!encoded) return tag
    return tag
      .replace(href, path.slice(0, path.length - encoded.length) + encodeURI(name))
      .replace(/(\stype\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s"'>]+)/i, '$1"font/woff2"')
  })
}
