import { walk, type Node } from '@squeezekit/core'
import { parseSync } from 'vite'
import { descriptor, familyName, fontFaces } from './syntax.ts'

/** Something that a browser or an engine does with a font. */
export interface Goal {
  /** The name that the font gets, when the script says it. */
  family?: string | undefined
  /** The engine makes the name from the name of the file. */
  namedByFile?: boolean
}

/** A font in a script: `import url from './a.ttf'` or `new URL('./a.ttf', import.meta.url)`. */
export interface FontUse {
  url: string
  /** Undefined when something else could read the file, for example a library that knows only TrueType. */
  goals: Goal[] | undefined
}

/** An argument of a call, also inside of objects and lists, as in `load([{ src: url }])`. */
interface Argument {
  args: Node[]
  index: number
  /** The keys that lead to the value, the innermost first. */
  keys: string[]
  /** The innermost object. */
  object: Node | undefined
}

interface Loader {
  /** The function, as scripts write it. */
  name: RegExp
  /** The package with the function, when others could have one with the same name. */
  from?: RegExp
  /** Returns nothing when the argument is no URL of a font. */
  goal(argument: Argument): Goal | undefined
}

const URL_OF_FONT = /\.(?:woff2?|ttf|otf)(?:$|[?#])/i
/** The bundle of all SqueezeKit plugins draws a texture from the font then, and nothing loads the font itself. */
const TEXTURE = /[?&]msdf(?:$|[=&#])/
/** Stands for the font in a text, and the other one for everything else that is not known. */
const FONT = '\u0000'
const UNKNOWN = '\u0001'
const IN_CSS = new RegExp(`\\burl\\(\\s*(["']?)${FONT}(?:[?#][^"'()\\s]*)?\\1\\s*\\)`, 'i')

const stringOf = (node: Node): string | undefined => {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
  return node?.type === 'TemplateLiteral' && node.quasis.length === 1
    ? (node.quasis[0].value.cooked as string)
    : undefined
}

const keyOf = ({ key, computed }: Node): string | undefined =>
  computed ? undefined : (key.name ?? stringOf(key))

const valueIn = (object: Node, name: string): Node =>
  object?.type === 'ObjectExpression' || object?.type === 'ObjectPattern'
    ? object.properties.find((property: Node) => property.type === 'Property' && keyOf(property) === name)
        ?.value
    : undefined

/** Engines that give the URL to `new FontFace()`. It reads the file, and does not care about the extension. */
const LOADERS: readonly Loader[] = [
  {
    // Phaser: `this.load.font('inter', url, 'truetype')`, or an object, or a list of objects.
    name: /(?:^|\.)load\.font$/,
    goal({ args, index, keys, object }) {
      if (keys.length === 0) return index === 1 ? { family: stringOf(args[0]) } : undefined
      return index === 0 && keys.join() === 'url' ? { family: stringOf(valueIn(object, 'key')) } : undefined
    },
  },
  {
    // PixiJS: `Assets.load(url)`, `Assets.load({ src: url, data: { family: 'Inter' } })`, bundles and manifests.
    name: /(?:^|\.)Assets\.(?:add|addBundle|backgroundLoad|init|load)$/,
    from: /^(?:pixi\.js|@pixi\/assets)$/,
    goal({ keys, object }) {
      if (keys.includes('data') || ['parser', 'loadParser'].some((name) => valueIn(object, name)))
        return undefined
      const family = stringOf(valueIn(valueIn(object, 'data'), 'family'))
      return { family, namedByFile: family === undefined }
    },
  },
  {
    // Excalibur: `new FontSource(url, 'Inter')`
    name: /(?:^|\.)FontSource$/,
    from: /^excalibur$/,
    goal: ({ args, index, keys }) =>
      index === 0 && keys.length === 0 ? { family: stringOf(args[1]) } : undefined,
  },
  {
    // Kaplay: `k.loadFont('inter', url)`
    name: /(?:^|\.)loadFont$/,
    from: /^(?:kaplay|kaboom)$/,
    goal: ({ args, index, keys }) =>
      index === 1 && keys.length === 0 ? { family: stringOf(args[0]) } : undefined,
  },
]

interface Script {
  program: Node
  /** What is around the scripts of a component, such as its template. */
  rest: string
}

function parse(code: string, id: string): Script | undefined {
  // Scripts inside of HTML files are modules such as `index.html?html-proxy&index=0.js`.
  const [, extension = ''] = /\.(\w+)$/.exec(id) ?? []
  let text = code
  let rest = ''
  let language = extension.replace(/^[cm]/, '')
  if (/^(?:vue|svelte)$/.test(extension)) {
    const scripts: string[] = []
    language = 'ts'
    rest = code.replace(
      /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi,
      (_, attributes: string, script: string) => {
        if (/\blang\s*=\s*["']?[jt]sx/.test(attributes)) language = 'tsx'
        scripts.push(script)
        return ' '
      },
    )
    text = scripts.join('\n;')
  } else if (!/^[jt]sx?$/.test(language)) return undefined
  // Many projects have JSX in files that end with `.js`.
  const { program, errors } = parseSync(`script.${language === 'js' ? 'jsx' : language}`, text)
  return errors.length > 0 ? undefined : { program, rest }
}

const isText = (node: Node): boolean =>
  node?.type === 'TemplateLiteral' || (node?.type === 'BinaryExpression' && node.operator === '+')

/** The text that a script puts together, with a sign in place of the font. */
function textAround(node: Node, font: Node): string {
  if (node === font) return FONT
  switch (node.type) {
    case 'ParenthesizedExpression':
      return textAround(node.expression, font)
    case 'BinaryExpression':
      return node.operator === '+' ? textAround(node.left, font) + textAround(node.right, font) : UNKNOWN
    case 'TemplateLiteral':
      return node.quasis
        .map(({ value }: Node, i: number) => {
          const next = node.expressions[i]
          return (value.cooked ?? value.raw) + (next ? textAround(next, font) : '')
        })
        .join('')
    default:
      return stringOf(node) ?? UNKNOWN
  }
}

/** `this.load.font` */
function nameOf(node: Node): string {
  if (node.type === 'Identifier') return node.name as string
  if (node.type === 'ThisExpression') return 'this'
  if (node.type !== 'MemberExpression' || node.computed) return ''
  return `${nameOf(node.object)}.${node.property.name}`
}

/** `./a.ttf` in `new URL('./a.ttf', import.meta.url)` */
function assetUrl({ callee, arguments: args }: Node): string | undefined {
  const base = args[1]
  const isAsset =
    callee.type === 'Identifier' &&
    callee.name === 'URL' &&
    base?.type === 'MemberExpression' &&
    base.object.type === 'MetaProperty' &&
    base.property.name === 'url'
  return isAsset ? stringOf(args[0]) : undefined
}

const isFunction = (node: Node): boolean =>
  /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node?.type)
const withoutDefault = (node: Node): Node => (node?.type === 'AssignmentPattern' ? node.left : node)

/** The names that a parameter or a variable has, as in `{ url, size = 1 }`. */
function namesIn(pattern: Node): string[] {
  const node = withoutDefault(pattern)
  switch (node?.type) {
    case 'Identifier':
      return [node.name]
    case 'RestElement':
      return namesIn(node.argument)
    case 'ArrayPattern':
      return node.elements.flatMap(namesIn)
    case 'ObjectPattern':
      return node.properties.flatMap((property: Node) => namesIn(property.value ?? property))
    default:
      return []
  }
}

const hasParameter = (node: Node, name: string): boolean =>
  isFunction(node) && node.params.some((parameter: Node) => namesIn(parameter).includes(name))

/**
 * Finds the fonts of a script, and what it does with them. A URL can go everywhere, so this follows it only as
 * long as every step is clear: through constants, and into functions of the same file. In a text such as
 * `url(${url})`, only a browser can use it.
 */
export function fontUses(code: string, id: string): FontUse[] {
  const script = parse(code, id)
  if (!script) return []
  const { program, rest } = script
  const parents = new Map<Node, Node>()
  /** Where names come from, by the name in this file. */
  const imports = new Map<string, string>()
  /** The functions and variables of the whole file. Variables that can change have no definition here. */
  const definitions = new Map<string, (Node | undefined)[]>()
  /** `import.meta.glob` can load the same files for another purpose, and nobody could tell them apart. */
  let hasGlob = false
  walk(program, (node) => {
    for (const key in node) {
      for (const child of [node[key]].flat()) if (typeof child?.type === 'string') parents.set(child, node)
    }
    const define = (name: string, definition?: Node): void =>
      void definitions.set(name, [...(definitions.get(name) ?? []), definition])
    if (node.type === 'ImportDeclaration') {
      for (const { local } of node.specifiers) imports.set(local.name, node.source.value)
    } else if (node.type === 'FunctionDeclaration' && node.id) define(node.id.name, node)
    else if (node.type === 'VariableDeclarator') {
      const isFixed = isFunction(node.init) && parents.get(node)?.kind === 'const'
      for (const name of namesIn(node.id)) define(name, isFixed ? node.init : undefined)
    } else if (node.type === 'CallExpression' && node.callee.property?.name === 'glob') {
      const patterns = JSON.stringify(node.arguments[0] ?? '')
      hasGlob ||= /\*"|\b(?:woff2?|ttf|otf)\b/i.test(patterns)
    }
  })

  /** Names that are being followed, for functions that call themselves. */
  const active = new Set<Node>()

  /** Follows every use of a name. */
  function references(declared: Node, scope: Node): Goal[] | undefined {
    if (declared?.type !== 'Identifier') return undefined
    if (active.has(declared)) return []
    const name = declared.name as string
    if (new RegExp(`(?<![\\w$])${name.replaceAll('$', '\\$')}(?![\\w$])`).test(rest)) return undefined
    active.add(declared)
    const goals: Goal[] = []
    let isClear = true
    walk(scope, (node) => {
      if (!isClear) return false
      // Inside of such a function, the name is something else.
      if (node !== scope && hasParameter(node, name)) return false
      if (node.type !== 'Identifier' || node.name !== name || node === declared) return undefined
      const parent = parents.get(node)
      if (/^Import\w*Specifier$/.test(parent?.type)) return undefined
      // Names of properties, as in `fonts.inter` and `{ inter: 1 }`.
      if ((parent?.property === node || parent?.key === node) && !parent.computed) return undefined
      const found = follow(node)
      if (found) goals.push(...found)
      else isClear = false
      return undefined
    })
    active.delete(declared)
    return isClear ? goals : undefined
  }

  /** Finds out what becomes of a value. */
  function follow(node: Node): Goal[] | undefined {
    const parent = parents.get(node)
    switch (parent?.type) {
      case 'LogicalExpression':
      case 'ParenthesizedExpression':
      case 'TSAsExpression':
      case 'TSNonNullExpression':
      case 'TSSatisfiesExpression':
        return follow(parent)
      case 'ConditionalExpression':
        return parent.test === node ? undefined : follow(parent)
      case 'MemberExpression': {
        // `new URL(…).href` and `new URL(…).toString()`
        if (parent.object !== node || parent.computed) return undefined
        if (parent.property.name === 'href') return follow(parent)
        const call = parents.get(parent)
        return parent.property.name === 'toString' &&
          call?.type === 'CallExpression' &&
          call.callee === parent
          ? follow(call)
          : undefined
      }
      case 'VariableDeclarator': {
        const declaration = parents.get(parent)
        const outside = parents.get(declaration)
        if (declaration?.kind !== 'const' || outside?.type === 'ExportNamedDeclaration') return undefined
        let scope = outside
        while (!/^(?:Program|BlockStatement|StaticBlock)$/.test(scope.type)) scope = parents.get(scope)
        return references(parent.id, scope)
      }
      case 'BinaryExpression':
      case 'TemplateLiteral':
        return isText(parent) ? inText(node, parent) : undefined
      default:
        return inCall(node)
    }
  }

  function inText(font: Node, parent: Node): Goal[] | undefined {
    let top = parent
    while (isText(parents.get(top))) top = parents.get(top)
    const text = textAround(top, font)
    if (!IN_CSS.test(text)) return undefined
    const face = fontFaces(text).find(({ body }) => body.includes(FONT))
    const around = parents.get(top)
    const name = face
      ? descriptor(face, 'font-family')
      : around.type === 'NewExpression' && nameOf(around.callee).endsWith('FontFace')
        ? stringOf(around.arguments[0])
        : // `{ fontFamily: 'Inter', src: `url(${url})` }`, as libraries for CSS in scripts want it.
          stringOf(valueIn(parents.get(around), 'fontFamily'))
    return [{ family: name === undefined || name.includes(UNKNOWN) ? undefined : familyName(name) }]
  }

  function inCall(node: Node): Goal[] | undefined {
    const keys: string[] = []
    let object: Node
    let value = node
    let parent = parents.get(node)
    for (; parent?.type === 'Property' || parent?.type === 'ArrayExpression'; parent = parents.get(value)) {
      if (parent.type === 'Property') {
        const key = keyOf(parent)
        if (key === undefined || parent.value !== value) return undefined
        keys.push(key)
        value = parents.get(parent)
        object ??= value
      } else value = parent
    }
    if (parent?.type !== 'CallExpression' && parent?.type !== 'NewExpression') return undefined
    const { callee, arguments: args } = parent
    const index = args.indexOf(value)
    if (index < 0 || args.some(({ type }: Node) => type === 'SpreadElement')) return undefined
    const name = nameOf(callee)
    if (name === 'String' && keys.length === 0) return follow(parent)

    const known = definitions.get(name) ?? []
    if (known.some(Boolean)) {
      // Several things can have this name, and it is not worth it to find out which one is meant.
      let isOnly = known.length === 1 && !imports.has(name)
      for (let around = parent; around && isOnly; around = parents.get(around))
        isOnly = !hasParameter(around, name)
      if (!isOnly) return undefined
      const own = known[0]!
      const parameter = withoutDefault(own.params[index])
      if (keys.length === 0) return references(parameter, own)
      if (keys.length > 1 || value !== object) return undefined
      return references(withoutDefault(valueIn(parameter, keys[0]!)), own)
    }
    const source = imports.get(name.split('.')[0]!)
    const loader = LOADERS.find(
      ({ name: pattern, from }) =>
        pattern.test(name) &&
        (!from || (source === undefined ? [...imports.values()] : [source]).some((one) => from.test(one))),
    )
    const goal = loader?.goal({ args, index, keys, object })
    return goal && [goal]
  }

  const uses: FontUse[] = []
  const add = (url: string | undefined, goals: () => Goal[] | undefined): void => {
    if (url === undefined || !URL_OF_FONT.test(url) || TEXTURE.test(url)) return
    const found = hasGlob ? undefined : goals()
    uses.push({ url, goals: found && found.length > 0 ? found : undefined })
  }
  walk(program, (node) => {
    switch (node.type) {
      case 'ImportDeclaration': {
        const [first, ...others] = node.specifiers
        const isUrl = first?.type === 'ImportDefaultSpecifier' || first?.imported?.name === 'default'
        add(node.source.value, () =>
          isUrl && others.length === 0 ? references(first.local, program) : undefined,
        )
        break
      }
      case 'NewExpression':
        add(assetUrl(node), () => follow(node))
        break
      case 'ImportExpression':
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration':
        add(stringOf(node.source), () => undefined)
        break
      default:
    }
  })
  return uses
}
