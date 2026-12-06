import { describe, it, expect } from 'vitest'
import { SourceMap } from 'node:module'
import { rolldown } from 'rolldown'
import {
  type Edit,
  editedColumns,
  inlineSourceMap,
  mapGeneratedColumns,
  type RawSourceMap,
  relinkSourceMap,
  withInlineSourceMap,
} from './sourcemap'

const SHARED = '/_shared/vue@3/index.js'
const PINNED = '/_shared/vue@3/index-Bx9_Qk3a.js'
const SOURCE = [
  `import { ref } from '${SHARED}'`,
  `import { h } from '${SHARED}'`,
  '',
  'export const counter = ref(41)',
  'export function increment() {',
  '  counter.value += 1',
  "  return h('p', counter.value)",
  '}',
  '',
].join('\n')

/** The module as Rolldown writes it (minified: one line), with its map */
const bundle = async (minify: boolean) => {
  const build = await rolldown({
    input: 'counter.js',
    external: [SHARED],
    plugins: [
      {
        name: 'source',
        resolveId: (id) => (id === 'counter.js' ? id : undefined),
        load: (id) => (id === 'counter.js' ? SOURCE : undefined),
      },
    ],
  })
  const { output } = await build.generate({ sourcemap: true, minify })
  await build.close()
  const [chunk] = output
  return { code: chunk.code, map: JSON.parse(chunk.map!.toString()) as RawSourceMap }
}

/** The link step's edits: every occurrence of the stable URL between quotes, replaced by the pinned one */
const pinEdits = (code: string) => {
  const edits: Edit[] = []
  for (let i = code.indexOf(SHARED); i !== -1; i = code.indexOf(SHARED, i + 1)) {
    edits.push({ start: i, end: i + SHARED.length, text: PINNED })
  }
  return edits
}

const applyEdits = (code: string, edits: Edit[]) =>
  [...edits]
    .sort((a, b) => b.start - a.start)
    .reduce((text, e) => text.slice(0, e.start) + e.text + text.slice(e.end), code)

/** Where a token of the generated code comes from, by the map */
const origin = (code: string, map: RawSourceMap, token: string) => {
  const offset = code.indexOf(token)
  expect(offset).toBeGreaterThan(-1)
  const before = code.slice(0, offset)
  const line = before.split('\n').length - 1
  const column = offset - (before.lastIndexOf('\n') + 1)
  const entry = new SourceMap(map as never).findEntry(line, column)
  return 'originalLine' in entry ? { line: entry.originalLine, column: entry.originalColumn } : undefined
}

/** Where a token is in the source */
const inSource = (token: string) => {
  const lines = SOURCE.split('\n')
  const line = lines.findIndex((text) => text.includes(token))
  return { line, column: lines[line]!.indexOf(token) }
}

describe('relinkSourceMap', () => {
  it('maps a position after a rewritten import (minified: on its line) back to its source', async () => {
    const { code, map } = await bundle(true)
    // Minified, the imports and the code after them share a line
    expect(code.split('\n')[0]).toContain(SHARED)
    expect(code.split('\n')[0]).toContain('41')
    const edits = pinEdits(code)
    expect(edits.length).toBeGreaterThan(0)
    const linked = applyEdits(code, edits)

    // Before the link, the map points 41 at its source
    expect(origin(code, map, '41')).toEqual(inSource('41'))
    // The old map on the new code lands elsewhere (the columns moved by the longer URL)
    expect(origin(linked, map, '41')).not.toEqual(inSource('41'))
    // The relinked map points it at its source again
    const relinked = relinkSourceMap(map, code, edits, 'counter-x.js')
    expect(origin(linked, relinked, '41')).toEqual(inSource('41'))
    expect(relinked.file).toBe('counter-x.js')
    expect(relinked.sources).toEqual(map.sources)
    expect(relinked.names).toEqual(map.names)
  })

  it('keeps every mapping on lines without an edit (unminified)', async () => {
    const { code, map } = await bundle(false)
    const edits = pinEdits(code)
    const linked = applyEdits(code, edits)
    const relinked = relinkSourceMap(map, code, edits)

    expect(origin(linked, relinked, 'counter.value += 1')).toEqual(inSource('counter.value += 1'))
    expect(origin(linked, relinked, '41')).toEqual(inSource('41'))
    // Only the import lines changed
    const lines = (mappings: string) => mappings.split(';')
    lines(relinked.mappings).forEach((line, i) => {
      if (!code.split('\n')[i]!.includes(SHARED)) expect(line).toBe(lines(map.mappings)[i])
    })
  })

  it('keeps the map when there is nothing to follow', () => {
    const map: RawSourceMap = { version: 3, mappings: 'AAAA,CAAC;AACA', sources: ['a.js'], names: [] }
    expect(relinkSourceMap(map, 'a\nb', [])).toEqual(map)
    // An edit across lines (a specifier never is) leaves the mappings as they were
    expect(relinkSourceMap(map, 'a\nb', [{ start: 0, end: 3, text: 'x' }]).mappings).toBe(map.mappings)
  })
})

describe('editedColumns', () => {
  it('moves columns after an edit by its length change, a column inside it to its start', () => {
    // `import "/a.js";x` → `import "/abc.js";x`: 2 longer, from column 8 to 13
    const columnOf = editedColumns('import "/a.js";x\nnext', [{ start: 8, end: 13, text: '/abc.js' }])!
    expect(columnOf(0, 0)).toBe(0)
    expect(columnOf(0, 7)).toBe(7)
    expect(columnOf(0, 8)).toBe(8)
    expect(columnOf(0, 10)).toBe(8)
    expect(columnOf(0, 13)).toBe(15)
    expect(columnOf(0, 15)).toBe(17)
    expect(columnOf(1, 3)).toBe(3)
  })

  it('adds up the edits before a column on its line, shorter ones too', () => {
    const code = 'a("/long/one.js");b("/two.js");c'
    const columnOf = editedColumns(code, [
      { start: 3, end: 15, text: '/x.js' },
      { start: 20, end: 27, text: '/y-hashed.js' },
    ])!
    const linked = 'a("/x.js");b("/y-hashed.js");c'
    expect(linked[columnOf(0, code.indexOf('b'))!]).toBe('b')
    expect(linked[columnOf(0, code.indexOf(';c') + 1)!]).toBe('c')
  })
})

describe('mapGeneratedColumns', () => {
  it('re-encodes only the generated columns, the other fields as they were', () => {
    // Segments [0,0,0,0], [5,0,0,5], [3,0,0,2,1] on line 0; [2,0,1,0] on line 1
    const mappings = 'AAAA,KAAK,GAAEC;EACA'
    expect(mapGeneratedColumns(mappings, (_line, column) => column)).toBe(mappings)
    const moved = mapGeneratedColumns(mappings, (line, column) => (line === 0 && column >= 5 ? column + 100 : column))
    expect(moved.split(';')[1]).toBe('EACA')
    expect(moved.split(';')[0]!.split(',')[2]).toBe('GAAEC')
    expect(moved).not.toBe(mappings)
  })
})

describe('inline sourcemaps', () => {
  it('reads a data: URL map and writes it back, the comment staying inline', () => {
    const map: RawSourceMap = { version: 3, mappings: 'AAAA', sources: ['a.js'], names: [] }
    const code = `export {}\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}\n`
    expect(inlineSourceMap(code)).toEqual(map)
    expect(inlineSourceMap('export {}\n//# sourceMappingURL=a.js.map\n')).toBeUndefined()

    const updated = withInlineSourceMap(code, { ...map, mappings: 'CAAC' })
    expect(updated.startsWith('export {}\n//# sourceMappingURL=data:application/json;base64,')).toBe(true)
    expect(inlineSourceMap(updated)?.mappings).toBe('CAAC')
  })
})
