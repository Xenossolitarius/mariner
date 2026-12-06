import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  appsNewerThanIsland,
  HASHED_ISLAND,
  islandBanner,
  islandBuildFile,
  islandFile,
  islandRuntimeFile,
  islandVersionOf,
  readIslandRecord,
  writeIslandRuntime,
} from './island'

const packageRoot = fileURLToPath(new URL('../..', import.meta.url))

let work: string
let distRoot: string

beforeEach(() => {
  work = fs.mkdtempSync(path.join(tmpdir(), 'mariner-island-'))
  distRoot = path.join(work, 'dist', 'mfe')
})

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true })
})

/** A minified runtime as the package build writes it, with its sourcemap */
const runtime = (name: string, code: string, mappings = 'AAAA') => {
  const source = path.join(work, name)
  fs.writeFileSync(source, `${code}\n`)
  fs.writeFileSync(`${source}.map`, JSON.stringify({ version: 3, sources: ['index.mjs'], names: [], mappings }))
  return source
}

const read = (file: string) => fs.readFileSync(path.join(distRoot, file), 'utf8')
const hashedFiles = () =>
  fs
    .readdirSync(distRoot)
    .filter((name) => HASHED_ISLAND.test(name))
    .sort()

describe('island runtime files', () => {
  it("are mariner-fe's built island entry: readable (dev) and minified (builds)", () => {
    expect(islandRuntimeFile()).toBe(path.join(packageRoot, 'dist', 'island', 'index.mjs'))
    expect(islandBuildFile()).toBe(path.join(packageRoot, 'dist', 'island', 'mariner-island.js'))
    expect(islandFile('/dist/mfe')).toBe(path.join('/dist/mfe', 'mariner-island.js'))
  })

  it('reads the version from the banner', () => {
    expect(islandBanner('3.0.0')).toBe('/*! mariner-island.js · mariner-fe 3.0.0 */')
    expect(islandVersionOf(`${islandBanner('3.1.0-beta.2')}\nconst e=1`)).toBe('3.1.0-beta.2')
    expect(islandVersionOf('const e=`mariner-island`')).toBeNull()
  })

  it('lists the apps built by a newer mariner-fe than the runtime, by semver', () => {
    expect(
      appsNewerThanIsland('3.0.0', [
        { name: 'b', mariner: '3.0.1' },
        { name: 'a', mariner: '3.1.0-rc.1' },
        { name: 'same', mariner: '3.0.0' },
        { name: 'pre', mariner: '3.0.0-rc.9' },
        { name: 'older', mariner: '2.9.9' },
        { name: 'none' },
      ]),
    ).toEqual([
      { app: 'a', mariner: '3.1.0-rc.1' },
      { app: 'b', mariner: '3.0.1' },
    ])
  })
})

describe('writeIslandRuntime', () => {
  it('writes the stable file, a content-hashed copy, its sourcemap (a line down) and the record', async () => {
    const source = runtime('own.js', 'const e=1;export{e as x};', 'AAAA,CAAC')
    const result = await writeIslandRuntime(distRoot, { source, version: '3.0.0' })

    const [hashed, map] = hashedFiles()
    expect(hashed).toMatch(/^mariner-island-[\w-]{8}\.js$/)
    expect(map).toBe(`${hashed}.map`)
    const expected = `${islandBanner('3.0.0')}\nconst e=1;export{e as x};\n//# sourceMappingURL=${hashed}.map\n`
    expect(read('mariner-island.js')).toBe(expected)
    expect(read(hashed)).toBe(expected)
    // The hash is over the banner and the code (the comment names the file it is in)
    const code = expected.slice(0, expected.indexOf('//# sourceMappingURL'))
    expect(hashed).toBe(`mariner-island-${crypto.createHash('sha256').update(code).digest('base64url').slice(0, 8)}.js`)
    expect(JSON.parse(read(map))).toMatchObject({ mappings: ';AAAA,CAAC', sources: ['index.mjs'] })

    const record = {
      version: 1,
      mariner: '3.0.0',
      file: hashed,
      integrity: `sha384-${crypto.createHash('sha384').update(expected).digest('base64')}`,
      map,
    }
    expect(JSON.parse(read('mariner-island.json'))).toEqual(record)
    expect(readIslandRecord(distRoot)).toEqual(record)
    expect(result).toEqual({
      record,
      own: true,
      written: ['mariner-island.js', hashed, map, 'mariner-island.json'],
      previous: null,
    })

    // Again: nothing to write
    expect((await writeIslandRuntime(distRoot, { source, version: '3.0.0' })).written).toEqual([])
  })

  it('keeps the newest runtime of a merged dir and its own by version; a tie is its own', async () => {
    const v30 = runtime('v30.js', 'const v=30;')
    const v31 = runtime('v31.js', 'const v=31;')
    // Two builds copied into one dir: each brought its hashed copy, the last copy its stable file
    const other = path.join(work, 'other')
    await writeIslandRuntime(other, { source: v31, version: '3.1.0' })
    await writeIslandRuntime(distRoot, { source: v30, version: '3.0.0' })
    for (const name of fs.readdirSync(other)) {
      if (HASHED_ISLAND.test(name)) fs.copyFileSync(path.join(other, name), path.join(distRoot, name))
    }

    // sail link with mariner-fe 3.0.0: the dir's 3.1.0 stays the runtime
    const kept = await writeIslandRuntime(distRoot, { source: v30, version: '3.0.0' })
    expect(kept).toMatchObject({ own: false, previous: '3.0.0', record: { mariner: '3.1.0' } })
    expect(read('mariner-island.js')).toContain('const v=31;')
    expect(read('mariner-island.js')).toBe(read(kept.record.file))
    expect(kept.written).toEqual(['mariner-island.js', 'mariner-island.json'])

    // mariner-fe 3.1.0 with other code: its own wins the tie
    const v31b = runtime('v31b.js', 'const v=310;')
    const tie = await writeIslandRuntime(distRoot, { source: v31b, version: '3.1.0' })
    expect(tie).toMatchObject({ own: true, previous: '3.1.0', record: { mariner: '3.1.0' } })
    expect(read('mariner-island.js')).toContain('const v=310;')

    // A newer one
    const newer = await writeIslandRuntime(distRoot, { source: v30, version: '3.2.0' })
    expect(newer).toMatchObject({ own: true, previous: '3.1.0', record: { mariner: '3.2.0' } })
    // Every copy stays (pages may hold their URL): sail link --prune deletes them after the grace period
    expect(hashedFiles().filter((name) => name.endsWith('.js'))).toHaveLength(4)
  })

  it('takes a runtime without a banner (before 3.0) as the oldest', async () => {
    fs.mkdirSync(distRoot, { recursive: true })
    fs.writeFileSync(islandFile(distRoot), 'export const old = 1\n')
    const result = await writeIslandRuntime(distRoot, { source: runtime('own.js', 'const n=1;'), version: '2.0.0' })
    expect(result).toMatchObject({ own: true, previous: null, record: { mariner: '2.0.0' } })
    expect(read('mariner-island.js')).toContain('const n=1;')
  })

  it("marks the copy that stops being current, so a prune's grace period starts", async () => {
    const first = await writeIslandRuntime(distRoot, { source: runtime('a.js', 'const a=1;'), version: '3.0.0' })
    const old = new Date('2026-01-01T00:00:00Z')
    fs.utimesSync(path.join(distRoot, first.record.file), old, old)
    const now = new Date('2026-06-01T00:00:00Z')
    await writeIslandRuntime(distRoot, { source: runtime('b.js', 'const b=1;'), version: '3.0.1', now })
    expect(fs.statSync(path.join(distRoot, first.record.file)).mtime).toEqual(now)
    expect(fs.statSync(path.join(distRoot, `${first.record.file}.map`)).mtime).toEqual(now)
  })

  it('goes without a sourcemap when the runtime has none', async () => {
    const source = path.join(work, 'bare.js')
    fs.writeFileSync(source, 'const b=1;\n')
    const { record } = await writeIslandRuntime(distRoot, { source, version: '3.0.0' })
    expect(record.map).toBeNull()
    expect(read('mariner-island.js')).toBe(`${islandBanner('3.0.0')}\nconst b=1;\n`)
    expect(hashedFiles()).toEqual([record.file])
  })

  it('reads no record it does not know', () => {
    fs.mkdirSync(distRoot, { recursive: true })
    expect(readIslandRecord(distRoot)).toBeNull()
    fs.writeFileSync(path.join(distRoot, 'mariner-island.json'), '{"version":2}')
    expect(readIslandRecord(distRoot)).toBeNull()
    fs.writeFileSync(
      path.join(distRoot, 'mariner-island.json'),
      JSON.stringify({ version: 1, mariner: '3.0.0', file: '../x.js', integrity: 'sha384-x' }),
    )
    expect(readIslandRecord(distRoot)).toBeNull()
  })

  it('fails when the runtime is not built', async () => {
    await expect(writeIslandRuntime(distRoot, { source: path.join(work, 'missing.js') })).rejects.toThrow(/ENOENT/)
  })
})
