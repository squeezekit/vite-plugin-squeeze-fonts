import { gunzipSync } from 'node:zlib'
import { viewOf, type Tables } from './tables.ts'

/** The glyphs of a new font. */
export interface NewGlyphs {
  /** By the numbers that they have in the old font. The order is the one of the new font. */
  glyphs: ReadonlySet<number>
  /** The numbers in the new font. */
  numberOf(glyph: number): number
}

/**
 * Tables with the colors of glyphs. HarfBuzz for JavaScript removes them without a word, so this file writes
 * them again with fewer glyphs.
 */
export interface Colors {
  /** Adds the glyphs that these ones are made of. */
  complete(glyphs: Set<number>): void
  only(kept: NewGlyphs): Tables
}

const NAMES = ['COLR', 'CBDT', 'sbix', 'SVG ']

export const hasColors = (tables: Tables): boolean =>
  NAMES.some((name) => (tables.get(name)?.length ?? 0) > 0)

/** COLR version 1 can have a list of how colors change with the axes of a font. */
export function hasVariableColors(tables: Tables): boolean {
  const colr = tables.get('COLR')
  if (!colr || colr.length < 34) return false
  const view = viewOf(colr)
  return view.getUint16(0) > 0 && view.getUint32(30) > 0
}

const byNumber = (a: number, b: number): number => a - b

/** Collects numbers and writes them one after the other. */
class Writer {
  #data = new Uint8Array(1024)
  #view = viewOf(this.#data)
  length = 0

  #grow(size: number): number {
    const at = this.length
    this.length += size
    if (this.length > this.#data.length) {
      const larger = new Uint8Array(Math.max(this.length, this.#data.length * 2))
      larger.set(this.#data)
      this.#data = larger
      this.#view = viewOf(larger)
    }
    return at
  }

  u8(...values: number[]): this {
    for (const value of values) {
      const at = this.#grow(1)
      this.#view.setUint8(at, value)
    }
    return this
  }

  u16(...values: number[]): this {
    for (const value of values) {
      const at = this.#grow(2)
      this.#view.setUint16(at, value)
    }
    return this
  }

  u32(...values: number[]): this {
    for (const value of values) {
      const at = this.#grow(4)
      this.#view.setUint32(at, value)
    }
    return this
  }

  bytes(data: Uint8Array): this {
    const at = this.#grow(data.length)
    this.#data.set(data, at)
    return this
  }

  done(): Uint8Array {
    return this.#data.slice(0, this.length)
  }
}

const u24 = (view: DataView, offset: number): number =>
  (view.getUint8(offset) << 16) | view.getUint16(offset + 1)

/** Neighbors in a sorted list, as `[first, last]`. */
function runsOf(numbers: Iterable<number>): [first: number, last: number][] {
  const runs: [number, number][] = []
  for (const number of numbers) {
    const run = runs.at(-1)
    if (run && number === run[1] + 1) run[1] = number
    else runs.push([number, number])
  }
  return runs
}

/** Keeps some parts of a table in their order, and knows where they are then. */
class Parts {
  readonly #data: Uint8Array
  readonly #ranges = new Map<number, number>()
  #places: { from: number; to: number; at: number }[] = []

  constructor(data: Uint8Array) {
    this.#data = data
  }

  has(offset: number): boolean {
    return this.#ranges.has(offset)
  }

  add(offset: number, length: number): void {
    if (offset + length > this.#data.length) throw new Error('a color table ends too early')
    this.#ranges.set(offset, Math.max(length, this.#ranges.get(offset) ?? 0))
  }

  /** The parts without what is between them. `start` is where they begin in the new table. */
  join(start: number): Uint8Array {
    this.#places = []
    let at = start
    for (const [from, length] of [...this.#ranges].toSorted(([a], [b]) => a - b)) {
      const last = this.#places.at(-1)
      const to = from + length
      if (last && from <= last.to) {
        at += Math.max(0, to - last.to)
        last.to = Math.max(last.to, to)
      } else {
        this.#places.push({ from, to, at })
        at += length
      }
    }
    const result = new Uint8Array(at - start)
    for (const place of this.#places) result.set(this.#data.subarray(place.from, place.to), place.at - start)
    return result
  }

  /** The new place of something. */
  placeOf(offset: number): number {
    let [low, high] = [0, this.#places.length - 1]
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (this.#places[middle]!.from <= offset) low = middle
      else high = middle - 1
    }
    const { from, at } = this.#places[low]!
    return at + offset - from
  }
}

/** The bytes of each kind of paint in COLR version 1, without what it refers to. The first one is number 1. */
const PAINT_SIZES = [
  6, 5, 9, 16, 20, 16, 20, 12, 16, 6, 3, 7, 7, 8, 12, 8, 12, 12, 16, 6, 10, 10, 14, 6, 10, 10, 14, 8, 12, 12,
  16, 8,
]
const PAINT = { layers: 1, solid: 2, variableSolid: 3, glyph: 10, colorGlyph: 11, composite: 32 }
const NO_COLOR = 0xffff

/** What some glyphs of a COLR table need. */
interface Paints {
  parts: Parts
  /** Where an address with three bytes is, and what it counts from. */
  addresses: { at: number; from: number }[]
  /** Where the number of a glyph is. */
  numbers: number[]
  /** Paints that name a number of layers, and the first one. */
  layerPaints: { at: number; first: number }[]
  layers: Set<number>
  glyphs: Set<number>
  palette: Set<number>
}

/** COLR, with layers that are glyphs in one color, or with gradients and everything else. */
class LayeredColors implements Colors {
  readonly #colr: Uint8Array
  readonly #cpal: Uint8Array | undefined
  readonly #view: DataView
  /** Version 0: the first layer of a glyph, and how many it has. */
  readonly #flat = new Map<number, [first: number, amount: number]>()
  readonly #flatLayers: number
  /** Version 1: where the paint of a glyph is. */
  readonly #painted = new Map<number, number>()
  readonly #layerList: number
  readonly #layerAmount: number

  constructor(colr: Uint8Array, cpal: Uint8Array | undefined) {
    this.#colr = colr
    this.#cpal = cpal
    this.#view = viewOf(colr)
    const view = this.#view
    const version = view.getUint16(0)
    if (version > 1) throw new Error(`it has a COLR table of version ${version}`)
    const records = view.getUint32(4)
    this.#flatLayers = view.getUint32(8)
    for (let i = 0; i < view.getUint16(2); i++) {
      const record = records + i * 6
      this.#flat.set(view.getUint16(record), [view.getUint16(record + 2), view.getUint16(record + 4)])
    }
    const glyphs = version > 0 ? view.getUint32(14) : 0
    for (let i = 0; i < (glyphs ? view.getUint32(glyphs) : 0); i++) {
      const record = glyphs + 4 + i * 6
      this.#painted.set(view.getUint16(record), glyphs + view.getUint32(record + 2))
    }
    this.#layerList = version > 0 ? view.getUint32(18) : 0
    this.#layerAmount = this.#layerList ? view.getUint32(this.#layerList) : 0
  }

  complete(glyphs: Set<number>): void {
    const paints = this.#start()
    // The set grows while the loop runs, so this also finds the parts of parts.
    for (const glyph of glyphs) {
      const [first, amount] = this.#flat.get(glyph) ?? [0, 0]
      for (let i = 0; i < amount; i++) glyphs.add(this.#view.getUint16(this.#flatLayers + (first + i) * 4))
      this.#visitGlyph(glyph, paints)
      for (const part of paints.glyphs) glyphs.add(part)
      paints.glyphs.clear()
    }
  }

  only({ glyphs, numberOf }: NewGlyphs): Tables {
    const view = this.#view
    const paints = this.#start()
    const flat = [...this.#flat].filter(([glyph]) => glyphs.has(glyph)).toSorted(([a], [b]) => a - b)
    const painted = [...this.#painted].filter(([glyph]) => glyphs.has(glyph)).toSorted(([a], [b]) => a - b)
    for (const [glyph] of painted) this.#visitGlyph(glyph, paints)

    const records = new Writer()
    const flatLayers = new Writer()
    for (const [glyph, [first, amount]] of flat) {
      records.u16(numberOf(glyph), flatLayers.length / 4, amount)
      for (let i = 0; i < amount; i++) {
        const layer = this.#flatLayers + (first + i) * 4
        const color = view.getUint16(layer + 2)
        paints.palette.add(color)
        flatLayers.u16(numberOf(view.getUint16(layer)), color)
      }
    }
    const tables: Tables = new Map()
    const version = view.getUint16(0)
    const head = version === 0 ? 14 : 34
    const start = head + records.length + flatLayers.length
    const table = new Writer()
      .u16(version, flat.length)
      .u32(flat.length > 0 ? head : 0, flat.length > 0 ? head + records.length : 0)
      .u16(flatLayers.length / 4)
    if (version === 0) table.bytes(records.done()).bytes(flatLayers.done())
    else this.#writePaints(table, start, [records, flatLayers], painted, paints, numberOf)
    tables.set('COLR', table.done())
    if (this.#cpal) tables.set('CPAL', this.#onlyColors(paints.palette))
    return tables
  }

  #writePaints(
    table: Writer,
    start: number,
    flat: Writer[],
    painted: [glyph: number, paint: number][],
    { parts, addresses, numbers, layerPaints, layers }: Paints,
    numberOf: (glyph: number) => number,
  ): void {
    const view = this.#view
    const layerOrder = [...layers].toSorted(byNumber)
    const clips = this.#clipsOf(new Set(painted.map(([glyph]) => glyph)), numberOf)
    const layerList = start + 4 + painted.length * 6
    const clipList = layerList + (layerOrder.length > 0 ? 4 + layerOrder.length * 4 : 0)
    const rest = clipList + clips.length
    const data = parts.join(rest)
    const paint = viewOf(data)
    for (const { at, from } of addresses) {
      const place = parts.placeOf(at) - rest
      const address = parts.placeOf(from + u24(view, at)) - parts.placeOf(from)
      if (address < 0 || address > 0xffffff) throw new Error('its colors are in an unusual order')
      paint.setUint8(place, address >> 16)
      paint.setUint16(place + 1, address & 0xffff)
    }
    for (const at of numbers) paint.setUint16(parts.placeOf(at) - rest, numberOf(view.getUint16(at)))
    const newLayer = new Map(layerOrder.map((layer, i) => [layer, i]))
    for (const { at, first } of layerPaints)
      paint.setUint32(parts.placeOf(at) - rest, newLayer.get(first) ?? 0)

    const variable = this.#variableParts()
    let end = rest + data.length
    table.u32(start, layerOrder.length > 0 ? layerList : 0, clips.length > 0 ? clipList : 0)
    for (const part of variable) {
      table.u32(part ? end : 0)
      end += part?.length ?? 0
    }
    for (const writer of flat) table.bytes(writer.done())
    table.u32(painted.length)
    for (const [glyph, offset] of painted) table.u16(numberOf(glyph)).u32(parts.placeOf(offset) - start)
    if (layerOrder.length > 0) {
      table.u32(layerOrder.length)
      for (const layer of layerOrder) table.u32(parts.placeOf(this.#layerPaint(layer)) - layerList)
    }
    table.bytes(clips).bytes(data)
    for (const part of variable) if (part) table.bytes(part)
  }

  #start(): Paints {
    return {
      parts: new Parts(this.#colr),
      addresses: [],
      numbers: [],
      layerPaints: [],
      layers: new Set(),
      glyphs: new Set(),
      palette: new Set(),
    }
  }

  #layerPaint(layer: number): number {
    if (layer >= this.#layerAmount) throw new Error('a glyph names a layer that does not exist')
    return this.#layerList + this.#view.getUint32(this.#layerList + 4 + layer * 4)
  }

  #visitGlyph(glyph: number, paints: Paints): void {
    const offset = this.#painted.get(glyph)
    const waiting = offset === undefined ? [] : [offset]
    // A list instead of a function that calls itself, because fonts can have very deep trees.
    for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
      if (!paints.parts.has(next)) waiting.push(...this.#visit(next, paints))
    }
  }

  /** Notes what a paint needs, and returns the paints that it refers to. */
  #visit(offset: number, paints: Paints): number[] {
    const { parts, addresses, numbers, layerPaints, layers, glyphs, palette } = paints
    const view = this.#view
    const format = view.getUint8(offset)
    const size = PAINT_SIZES[format - 1]
    if (size === undefined) throw new Error(`it has colors of an unknown kind (${format})`)
    parts.add(offset, size)
    const follow = (at: number): number => {
      addresses.push({ at, from: offset })
      return offset + u24(view, at)
    }
    switch (format) {
      case PAINT.layers: {
        const first = view.getUint32(offset + 2)
        const list = Array.from({ length: view.getUint8(offset + 1) }, (_, i) => first + i)
        for (const layer of list) layers.add(layer)
        layerPaints.push({ at: offset + 2, first })
        return list.map((layer) => this.#layerPaint(layer))
      }
      case PAINT.solid:
      case PAINT.variableSolid:
        palette.add(view.getUint16(offset + 1))
        return []
      case PAINT.glyph:
        glyphs.add(view.getUint16(offset + 4))
        numbers.push(offset + 4)
        return [follow(offset + 1)]
      case PAINT.colorGlyph:
        glyphs.add(view.getUint16(offset + 1))
        numbers.push(offset + 1)
        return []
      case PAINT.composite:
        return [follow(offset + 1), follow(offset + 5)]
      default: {
        const target = follow(offset + 1)
        if (format >= 12) {
          // A matrix, or one that changes with the axes.
          if (format <= 13) parts.add(follow(offset + 4), format === 12 ? 24 : 28)
          return [target]
        }
        // The colors of a gradient. Odd kinds change with the axes.
        const stop = format % 2 === 0 ? 6 : 10
        const amount = view.getUint16(target + 1)
        parts.add(target, 3 + amount * stop)
        for (let i = 0; i < amount; i++) palette.add(view.getUint16(target + 3 + i * stop + 2))
        return []
      }
    }
  }

  /** The boxes around glyphs. */
  #clipsOf(glyphs: ReadonlySet<number>, numberOf: (glyph: number) => number): Uint8Array {
    const view = this.#view
    const list = view.getUint32(22)
    if (!list) return new Uint8Array()
    const found: { first: number; last: number; box: number }[] = []
    for (let i = 0; i < view.getUint32(list + 1); i++) {
      const record = list + 5 + i * 7
      const [from, to] = [view.getUint16(record), view.getUint16(record + 2)]
      const inside = Array.from({ length: to - from + 1 }, (_, n) => from + n)
        .filter((glyph) => glyphs.has(glyph))
        .map(numberOf)
      for (const [first, last] of runsOf(inside))
        found.push({ first, last, box: list + u24(view, record + 4) })
    }
    if (found.length === 0) return new Uint8Array()
    const boxes = new Parts(this.#colr)
    for (const { box } of found) boxes.add(box, view.getUint8(box) === 1 ? 9 : 13)
    const table = new Writer().u8(1).u32(found.length)
    const data = boxes.join(5 + found.length * 7)
    for (const { first, last, box } of found) {
      const place = boxes.placeOf(box)
      table.u16(first, last).u8(place >> 16)
      table.u16(place & 0xffff)
    }
    return table.bytes(data).done()
  }

  /** What tells how colors change with the axes. Nothing in it belongs to a single glyph. */
  #variableParts(): (Uint8Array | undefined)[] {
    const [map, store] = [this.#view.getUint32(26), this.#view.getUint32(30)]
    // Both are small, and copying a few bytes too many does no harm.
    return [map, store].map((offset) => (offset ? this.#colr.slice(offset) : undefined))
  }

  /** Colors that no glyph uses become transparent black. The others keep their numbers, because CSS can name them. */
  #onlyColors(used: ReadonlySet<number>): Uint8Array {
    const cpal = this.#cpal!.slice()
    const view = viewOf(cpal)
    const [entries, palettes] = [view.getUint16(2), view.getUint16(4)]
    const records = view.getUint32(8)
    const keep = new Set<number>()
    for (let palette = 0; palette < palettes; palette++) {
      const first = view.getUint16(12 + palette * 2)
      for (const color of used) if (color !== NO_COLOR && color < entries) keep.add(first + color)
    }
    for (let record = 0; record < view.getUint16(6); record++) {
      if (!keep.has(record)) view.setUint32(records + record * 4, 0)
    }
    return cpal
  }
}

/** Shows the picture of another glyph. */
const isReference = (picture: Uint8Array): boolean =>
  picture.length >= 10 && ['dupe', 'flip'].includes(String.fromCharCode(...picture.subarray(4, 8)))

/** Pictures in several sizes, as Apple writes them. */
class AppleBitmaps implements Colors {
  readonly #table: Uint8Array
  readonly #view: DataView
  readonly #sizes: number[]
  readonly #amount: number

  constructor(table: Uint8Array, amount: number) {
    this.#table = table
    this.#view = viewOf(table)
    this.#amount = amount
    this.#sizes = Array.from({ length: this.#view.getUint32(4) }, (_, i) => this.#view.getUint32(8 + i * 4))
  }

  /** Where the picture of a glyph begins and ends. */
  #find(size: number, glyph: number): [start: number, end: number] {
    if (glyph >= this.#amount) return [0, 0]
    const entry = size + 4 + glyph * 4
    return [size + this.#view.getUint32(entry), size + this.#view.getUint32(entry + 4)]
  }

  complete(glyphs: Set<number>): void {
    for (const glyph of glyphs) {
      for (const size of this.#sizes) {
        const picture = this.#table.subarray(...this.#find(size, glyph))
        if (isReference(picture)) glyphs.add(viewOf(picture).getUint16(8))
      }
    }
  }

  only({ glyphs, numberOf }: NewGlyphs): Tables {
    const table = new Writer().bytes(this.#table.subarray(0, 8))
    const head = 8 + this.#sizes.length * 4
    const sizes = this.#sizes.map((size) => {
      const offsets = new Writer()
      const data = new Writer()
      const first = 4 + (glyphs.size + 1) * 4
      for (const glyph of glyphs) {
        offsets.u32(first + data.length)
        const picture = this.#table.slice(...this.#find(size, glyph))
        if (isReference(picture)) viewOf(picture).setUint16(8, numberOf(viewOf(picture).getUint16(8)))
        data.bytes(picture)
      }
      offsets.u32(first + data.length)
      return new Writer()
        .bytes(this.#table.subarray(size, size + 4))
        .bytes(offsets.done())
        .bytes(data.done())
        .done()
    })
    let offset = head
    for (const size of sizes) {
      table.u32(offset)
      offset += size.length
    }
    for (const size of sizes) table.bytes(size)
    return new Map([['sbix', table.done()]])
  }
}

/** A row of neighbors in CBLC, and where their pictures are in CBDT. */
interface Strip {
  first: number
  last: number
  /** The kind of picture. */
  image: number
  pictures: Uint8Array[]
  /** Size of a picture and its place, when all of them share these. */
  shared?: Uint8Array
}

const SIZE_LENGTH = 48

/** Pictures in several sizes, as Google writes them. */
class GoogleBitmaps implements Colors {
  readonly #places: Uint8Array
  readonly #data: Uint8Array
  readonly #view: DataView

  constructor(places: Uint8Array, data: Uint8Array) {
    this.#places = places
    this.#data = data
    this.#view = viewOf(places)
  }

  /** Every picture is on its own. */
  complete(): void {}

  only({ glyphs, numberOf }: NewGlyphs): Tables {
    const view = this.#view
    const amount = view.getUint32(4)
    const data = new Writer().bytes(this.#data.subarray(0, 4))
    const sizes = Array.from({ length: amount }, (_, i) => 8 + i * SIZE_LENGTH)
      .map((size) => ({ size, strips: this.#stripsOf(size, glyphs, numberOf) }))
      .filter(({ strips }) => strips.length > 0)
    const heads = new Writer()
    const lists = new Writer()
    const start = 8 + sizes.length * SIZE_LENGTH
    for (const { size, strips } of sizes) {
      const list = this.#writeStrips(strips, data)
      const [first, last] = [strips[0]!.first, strips.at(-1)!.last]
      heads
        .u32(start + lists.length, list.length, strips.length)
        .bytes(this.#places.subarray(size + 12, size + 40))
        .u16(first, last)
        .bytes(this.#places.subarray(size + 44, size + SIZE_LENGTH))
      lists.bytes(list)
    }
    const places = new Writer()
      .bytes(this.#places.subarray(0, 4))
      .u32(sizes.length)
      .bytes(heads.done())
      .bytes(lists.done())
    return new Map([
      ['CBDT', data.done()],
      ['CBLC', places.done()],
    ])
  }

  #writeStrips(strips: readonly Strip[], data: Writer): Uint8Array {
    const entries = new Writer()
    const tables = new Writer()
    for (const { first, last, image, pictures, shared } of strips) {
      entries.u16(first, last).u32(strips.length * 8 + tables.length)
      tables.u16(shared ? 2 : 1, image).u32(data.length)
      let offset = 0
      if (shared) tables.bytes(shared)
      else tables.u32(...pictures.map((picture) => (offset += picture.length) - picture.length), offset)
      for (const picture of pictures) data.bytes(picture)
    }
    return entries.bytes(tables.done()).done()
  }

  #stripsOf(size: number, glyphs: ReadonlySet<number>, numberOf: (glyph: number) => number): Strip[] {
    const view = this.#view
    const list = view.getUint32(size)
    const strips: Strip[] = []
    for (let i = 0; i < view.getUint32(size + 8); i++) {
      const entry = list + i * 8
      const table = list + view.getUint32(entry + 4)
      const image = view.getUint16(table + 2)
      if (image === 8 || image === 9) throw new Error('it has pictures that consist of others')
      const pictures = new Map(
        [...this.#picturesOf(view.getUint16(entry), view.getUint16(entry + 2), table)]
          .filter(([glyph]) => glyphs.has(glyph))
          .map(([glyph, picture]) => [numberOf(glyph), picture]),
      )
      const kind = view.getUint16(table)
      const shared = kind === 2 || kind === 5 ? this.#places.slice(table + 8, table + 20) : undefined
      for (const [first, last] of runsOf([...pictures.keys()].toSorted(byNumber))) {
        strips.push({
          first,
          last,
          image,
          pictures: Array.from({ length: last - first + 1 }, (_, n) => pictures.get(first + n)!),
          ...(shared && { shared }),
        })
      }
    }
    return strips.toSorted((a, b) => a.first - b.first)
  }

  #picturesOf(first: number, last: number, table: number): Map<number, Uint8Array> {
    const view = this.#view
    const start = view.getUint32(table + 4)
    const pictures = new Map<number, Uint8Array>()
    const add = (glyph: number, from: number, to: number): void => {
      if (to > from) pictures.set(glyph, this.#data.subarray(start + from, start + to))
    }
    const amount = last - first + 1
    const kind = view.getUint16(table)
    switch (kind) {
      case 1:
      case 3: {
        const at = (i: number): number =>
          kind === 1 ? view.getUint32(table + 8 + i * 4) : view.getUint16(table + 8 + i * 2)
        for (let i = 0; i < amount; i++) add(first + i, at(i), at(i + 1))
        break
      }
      case 2: {
        const bytes = view.getUint32(table + 8)
        for (let i = 0; i < amount; i++) add(first + i, i * bytes, (i + 1) * bytes)
        break
      }
      case 4:
        for (let i = 0; i < view.getUint32(table + 8); i++) {
          const pair = table + 12 + i * 4
          add(view.getUint16(pair), view.getUint16(pair + 2), view.getUint16(pair + 6))
        }
        break
      case 5: {
        const bytes = view.getUint32(table + 8)
        for (let i = 0; i < view.getUint32(table + 20); i++)
          add(view.getUint16(table + 24 + i * 2), i * bytes, (i + 1) * bytes)
        break
      }
      default:
        throw new Error(`it has a list of pictures of an unknown kind (${kind})`)
    }
    return pictures
  }
}

/** SVG pictures. One of them can contain several glyphs that share shapes. */
class Drawings implements Colors {
  readonly #table: Uint8Array
  readonly #entries: { first: number; last: number; offset: number; length: number }[]
  /** Fonts can have a single one with thousands of glyphs, so each one is only read once. */
  readonly #pictures = new Map<string, ReturnType<typeof readPicture>>()

  constructor(table: Uint8Array) {
    this.#table = table
    const view = viewOf(table)
    const list = view.getUint32(2)
    this.#entries = Array.from({ length: view.getUint16(list) }, (_, i) => {
      const entry = list + 2 + i * 12
      return {
        first: view.getUint16(entry),
        last: view.getUint16(entry + 2),
        offset: list + view.getUint32(entry + 4),
        length: view.getUint32(entry + 8),
      }
    })
  }

  /** Every glyph is complete in its own file. */
  complete(): void {}

  only({ glyphs, numberOf }: NewGlyphs): Tables {
    const entries: { first: number; last: number; file: string }[] = []
    const files = new Map<string, { offset: number; length: number; glyphs: Set<number> }>()
    for (const { first, last, offset, length } of this.#entries) {
      const inside = Array.from({ length: last - first + 1 }, (_, i) => first + i).filter((glyph) =>
        glyphs.has(glyph),
      )
      const file = `${offset} ${length}`
      if (inside.length === 0) continue
      const known = files.get(file) ?? { offset, length, glyphs: new Set() }
      files.set(file, known)
      for (const glyph of inside) known.glyphs.add(glyph)
      for (const [from, to] of runsOf(inside.map(numberOf))) entries.push({ first: from, last: to, file })
    }
    const data = new Writer()
    const start = 2 + entries.length * 12
    const places = new Map<string, [offset: number, length: number]>()
    for (const [file, { offset, length, glyphs: inside }] of files) {
      let only = this.#pictures.get(file)
      if (!only) this.#pictures.set(file, (only = readPicture(this.#table.subarray(offset, offset + length))))
      const picture = rename(only(inside), inside, numberOf)
      places.set(file, [start + data.length, picture.length])
      data.bytes(picture)
    }
    entries.sort((a, b) => a.first - b.first)
    const table = new Writer().u16(0).u32(10, 0).u16(entries.length)
    for (const { first, last, file } of entries) table.u16(first, last).u32(...places.get(file)!)
    return new Map([['SVG ', table.bytes(data.done()).done()]])
  }
}

interface Element {
  start: number
  end: number
  /** Where the content is. Empty for elements without one. */
  inside: [start: number, end: number]
  name: string
  id: string | undefined
}

const SVG_TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<(\/?)([\w:.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g

/** The elements at the top of a piece of SVG. Returns nothing when it is not complete. */
function elementsOf(svg: string, start: number, end: number): Element[] | undefined {
  const found: Element[] = []
  const open: { name: string; start: number; inside: number; id: string | undefined }[] = []
  SVG_TOKEN.lastIndex = start
  for (let match = SVG_TOKEN.exec(svg); match && match.index < end; match = SVG_TOKEN.exec(svg)) {
    const [text, closing, name, attributes = '', empty] = match
    if (!name) continue
    const after = match.index + text.length
    if (closing) {
      const element = open.pop()
      if (element?.name !== name) return undefined
      if (open.length === 0) found.push({ ...element, end: after, inside: [element.inside, match.index] })
      continue
    }
    const id = /(?:^|\s)id\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attributes)
    const element = { name, start: match.index, inside: after, id: id?.[1] ?? id?.[2] }
    if (!empty) open.push(element)
    else if (open.length === 0) found.push({ ...element, end: after, inside: [after, after] })
  }
  return open.length === 0 ? found : undefined
}

/** Everything that a piece of SVG could refer to. */
const namesIn = (svg: string): string[] => Array.from(svg.matchAll(/#([^"')\s;<>]+)/g), ([, name]) => name!)

/**
 * Finds the parts of an SVG file, and returns a function that removes other glyphs and shapes that only they
 * use. A file that is built in another way than expected stays as it is, and is only larger than necessary.
 */
function readPicture(data: Uint8Array): (glyphs: ReadonlySet<number>) => string {
  const svg = Buffer.from(data[0] === 0x1f && data[1] === 0x8b ? gunzipSync(data) : data).toString()
  const [root, ...others] = elementsOf(svg, 0, svg.length) ?? []
  const content = root?.name === 'svg' && others.length === 0 && elementsOf(svg, ...root.inside)
  if (!content) return () => svg

  const drawings = content.flatMap((element) => {
    const [, glyph] = /^glyph(\d+)$/.exec(element.id ?? '') ?? []
    return glyph === undefined ? [] : [{ element, glyph: Number(glyph) }]
  })
  // Only elements with a name can go. Without one, such as `<style>`, they can change all others.
  const shapes = content
    .filter(({ name }) => name === 'defs')
    .flatMap(({ inside }) => (elementsOf(svg, ...inside) ?? []).filter(({ id }) => id))
  const names = new Set([...drawings.map(({ element }) => element), ...shapes].map(({ id }) => id))
  if (names.size < drawings.length + shapes.length) return () => svg

  return (glyphs) => {
    const parts = [
      ...drawings.flatMap(({ element, glyph }) => (glyphs.has(glyph) ? [] : [element])),
      ...shapes,
    ].toSorted((a, b) => a.start - b.start)
    const byName = new Map(parts.map((part) => [part.id!, part]))
    const needed = new Set<Element>()
    const waiting = namesIn(without(svg, parts))
    for (let name = waiting.pop(); name !== undefined; name = waiting.pop()) {
      const part = byName.get(name)
      if (!part || needed.has(part)) continue
      needed.add(part)
      waiting.push(...namesIn(svg.slice(part.start, part.end)))
    }
    return without(
      svg,
      parts.filter((part) => !needed.has(part)),
    )
  }
}

/** Browsers find the drawing of glyph 5 by the name `glyph5`. */
function rename(svg: string, glyphs: ReadonlySet<number>, numberOf: (glyph: number) => number): Uint8Array {
  const found = new Set<number>()
  const nameOf = (glyph: number): string => (glyphs.has(glyph) ? `glyph${numberOf(glyph)}` : `other${glyph}`)
  const result = svg
    .replace(/(\sid\s*=\s*)(["'])glyph(\d+)\2/g, (_, start: string, quote: string, glyph: string) => {
      found.add(Number(glyph))
      return start + quote + nameOf(Number(glyph)) + quote
    })
    .replace(/#glyph(\d+)(?![\w.:-])/g, (_, glyph: string) => `#${nameOf(Number(glyph))}`)
  for (const glyph of glyphs) if (!found.has(glyph)) throw new Error('it has drawings without a name')
  return Buffer.from(result)
}

function without(svg: string, parts: readonly Element[]): string {
  let result = ''
  let position = 0
  for (const { start, end } of parts) {
    result += svg.slice(position, start)
    position = end
  }
  return result + svg.slice(position)
}

/** Reads the colors of a font. Throws when something about them is not known. */
export function openColors(tables: Tables, amount: number): Colors {
  const found: Colors[] = []
  const table = (name: string): Uint8Array | undefined => {
    const data = tables.get(name)
    return data && data.length > 0 ? data : undefined
  }
  const [colr, cbdt, cblc, sbix, svg] = ['COLR', 'CBDT', 'CBLC', 'sbix', 'SVG '].map(table)
  if (colr) found.push(new LayeredColors(colr, table('CPAL')))
  if (cbdt && cblc) found.push(new GoogleBitmaps(cblc, cbdt))
  if (sbix) found.push(new AppleBitmaps(sbix, amount))
  if (svg) found.push(new Drawings(svg))
  return {
    complete(glyphs) {
      for (let before = 0; before < glyphs.size;) {
        before = glyphs.size
        for (const colors of found) colors.complete(glyphs)
      }
    },
    only(kept) {
      const result: Tables = new Map()
      for (const colors of found) for (const [name, data] of colors.only(kept)) result.set(name, data)
      // SVG files can name colors too, and nobody has looked for them. So all colors stay.
      if (svg && table('CPAL')) result.set('CPAL', table('CPAL')!)
      return result
    },
  }
}
