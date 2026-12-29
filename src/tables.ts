/** The tables of a TrueType or OpenType font, by their names. */
export type Tables = Map<string, Uint8Array>

export const viewOf = (data: Uint8Array): DataView =>
  new DataView(data.buffer, data.byteOffset, data.byteLength)

export function readTables(font: Uint8Array): Tables {
  const view = viewOf(font)
  // `slice()` of a `Buffer` does not copy anything, and a change would end up in the original font.
  const data = new Uint8Array(font.buffer, font.byteOffset, font.byteLength)
  return new Map(
    Array.from({ length: view.getUint16(4) }, (_, i) => {
      const entry = 12 + i * 16
      const offset = view.getUint32(entry + 8)
      const name = String.fromCharCode(...font.subarray(entry, entry + 4))
      return [name, data.subarray(offset, offset + view.getUint32(entry + 12))]
    }),
  )
}

function checksum(data: Uint8Array): number {
  const view = viewOf(data)
  let sum = 0
  for (let i = 0; i < data.length; i += 4) sum = (sum + view.getUint32(i)) >>> 0
  return sum
}

/** Writes a font. `like` is a font of the same kind, because the first bytes say how letters are drawn. */
export function writeTables(tables: Tables, like: Uint8Array): Uint8Array {
  const entries = [...tables].toSorted(([a], [b]) => (a < b ? -1 : 1))
  const power = 2 ** Math.floor(Math.log2(entries.length))
  const start = 12 + entries.length * 16
  const sizes = entries.map(([, data]) => Math.ceil(data.length / 4) * 4)
  const font = new Uint8Array(sizes.reduce((sum, size) => sum + size, start))
  const view = viewOf(font)
  font.set(like.subarray(0, 4))
  view.setUint16(4, entries.length)
  view.setUint16(6, power * 16)
  view.setUint16(8, Math.log2(power))
  view.setUint16(10, (entries.length - power) * 16)
  let offset = start
  for (const [i, [name, data]] of entries.entries()) {
    const entry = 12 + i * 16
    font.set(data, offset)
    for (let letter = 0; letter < 4; letter++) font[entry + letter] = name.charCodeAt(letter)
    view.setUint32(entry + 4, checksum(font.subarray(offset, offset + sizes[i]!)))
    view.setUint32(entry + 8, offset)
    view.setUint32(entry + 12, data.length)
    offset += sizes[i]!
  }
  return font
}
