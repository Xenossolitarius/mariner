/**
 * Sourcemaps of the modules the link step rewrites. A rewrite replaces import specifiers (the text
 * between the quotes) with longer or shorter ones, so everything after one on its line moves: the map's
 * generated columns there move by as much, and it maps to the same original positions as before. The
 * original map is shifted rather than composed with a second one, which is exact for these edits (none
 * crosses a line), and needs no dependency: only the generated columns are decoded and encoded again.
 */

/** One rewritten specifier: offsets in the module's code before the link, and the text put there */
export type Edit = { start: number; end: number; text: string }

/** A sourcemap's JSON (the fields the link step reads; the rest is kept as it is) */
export type RawSourceMap = { version: number; file?: string; mappings: string; [key: string]: unknown }

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_VALUE = new Map(Array.from({ length: BASE64.length }, (_, i) => [BASE64[i]!, i]))

/** The first field of a segment (its generated column, relative to the previous segment of the line) and its length */
const firstField = (segment: string) => {
  let value = 0
  let shift = 0
  for (let i = 0; i < segment.length; i++) {
    const digit = BASE64_VALUE.get(segment[i]!)
    if (digit === undefined) break
    value += (digit & 31) * 2 ** shift
    if (digit & 32) {
      shift += 5
      continue
    }
    return { value: value % 2 === 1 ? -Math.floor(value / 2) : value / 2, length: i + 1 }
  }
  throw new Error(`invalid sourcemap segment: ${segment}`)
}

const encodeValue = (value: number) => {
  let vlq = value < 0 ? -value * 2 + 1 : value * 2
  let text = ''
  do {
    let digit = vlq % 32
    vlq = Math.floor(vlq / 32)
    if (vlq > 0) digit += 32
    text += BASE64[digit]
  } while (vlq > 0)
  return text
}

/**
 * The mappings with each generated column moved to `columnOf(line, column)` (which must keep their
 * order). A segment's other fields are kept as they are: they are relative to the previous segment, not
 * to its generated column
 */
export const mapGeneratedColumns = (mappings: string, columnOf: (line: number, column: number) => number) =>
  mappings
    .split(';')
    .map((line, index) => {
      if (line === '') return line
      let column = 0
      let moved = 0
      return line
        .split(',')
        .map((segment) => {
          const first = firstField(segment)
          column += first.value
          const next = columnOf(index, column)
          const text = encodeValue(next - moved) + segment.slice(first.length)
          moved = next
          return text
        })
        .join(',')
    })
    .join(';')

/** The line and column of each offset of `code` (0-based, columns in UTF-16 units as in a sourcemap) */
const lineIndex = (code: string) => {
  const starts = [0]
  for (let i = code.indexOf('\n'); i !== -1; i = code.indexOf('\n', i + 1)) starts.push(i + 1)
  return (offset: number) => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (starts[middle]! <= offset) low = middle
      else high = middle - 1
    }
    return { line: low, column: offset - starts[low]! }
  }
}

/**
 * Where each generated column of the code before the edits is after them: moved by every edit that
 * ends before it on its line; a column inside a replaced specifier goes to its start. `undefined` when an
 * edit spans lines (a specifier never does), so the caller keeps the map as it is
 */
export const editedColumns = (code: string, edits: Edit[]) => {
  const at = lineIndex(code)
  const byLine = new Map<number, { column: number; length: number; delta: number }[]>()
  for (const edit of edits) {
    if (code.slice(edit.start, edit.end).includes('\n') || edit.text.includes('\n')) return undefined
    const { line, column } = at(edit.start)
    const length = edit.end - edit.start
    if (!byLine.has(line)) byLine.set(line, [])
    byLine.get(line)!.push({ column, length, delta: edit.text.length - length })
  }
  for (const list of byLine.values()) list.sort((a, b) => a.column - b.column)

  return (line: number, column: number) => {
    let moved = column
    for (const edit of byLine.get(line) ?? []) {
      if (column >= edit.column + edit.length) moved += edit.delta
      else if (column > edit.column) return edit.column + (moved - column)
      else break
    }
    return moved
  }
}

/**
 * The map of a module after its specifiers were rewritten: same sources and names, its mappings moved
 * with the code, `file` naming the module (renamed or not). The map as it was when the edits cannot be
 * followed
 */
export const relinkSourceMap = (map: RawSourceMap, code: string, edits: Edit[], file?: string): RawSourceMap => {
  const columnOf = editedColumns(code, edits)
  const mappings = columnOf && edits.length > 0 ? mapGeneratedColumns(map.mappings, columnOf) : map.mappings
  return { ...map, ...(file !== undefined && { file }), mappings }
}

/** `//# sourceMappingURL=…` at the end of a module (a file next to it, or an inline `data:` URL) */
export const SOURCEMAP_COMMENT = /\n?\/\/# sourceMappingURL=([^\n]*)\s*$/

const INLINE_MAP = /^data:application\/json;(?:charset=utf-?8;)?base64,([A-Za-z0-9+/=]+)$/i

/** The map of a module's inline `data:` sourcemap URL, if it has one */
export const inlineSourceMap = (code: string) => {
  const url = SOURCEMAP_COMMENT.exec(code)?.[1]?.trim()
  const base64 = url ? INLINE_MAP.exec(url)?.[1] : undefined
  if (!base64) return undefined
  try {
    return JSON.parse(Buffer.from(base64, 'base64').toString('utf8')) as RawSourceMap
  } catch {
    return undefined
  }
}

/** The code with its inline sourcemap replaced by `map` */
export const withInlineSourceMap = (code: string, map: RawSourceMap) =>
  code.replace(
    SOURCEMAP_COMMENT,
    `\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}\n`,
  )
