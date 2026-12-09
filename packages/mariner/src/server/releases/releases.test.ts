import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type AppManifest, contentHash, subresourceIntegrity } from '../build/navigator-output'
import { listedFiles, releaseMissingFiles, touchUnlisted } from './files'
import { adoptLiveReleases, recordReleases } from './record'
import {
  currentRelease,
  defaultReleaseId,
  indexReleases,
  isReleaseId,
  previousRelease,
  readCanary,
  readIndexFile,
  readRecord,
  readRecords,
  releaseIdProblem,
  releaseIndex,
} from './records'
import { OVERRIDES_MARKER, writeNamesOnlyImportMap } from '../import-map/names-only'
import { OVERLAY_MARKER } from '../import-map/overlay'
import { liveManifest, promoteRelease, refreshAfterReleases, ReleaseError, setCanary } from './restore'
import type { ReleaseRecord } from './types'

// A synthetic dist dir, as `sail build` leaves it: app1's navigator.js is its code (linked), with a chunk

let dist: string
const at = (file: string) => path.join(dist, file)
const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true })
  fs.writeFileSync(at(file), typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n')
}
const read = (file: string) => fs.readFileSync(at(file), 'utf8')
const json = <T>(file: string) => JSON.parse(read(file)) as T
const exists = (file: string) => fs.existsSync(at(file))
const time = (minutes: number) => new Date(Date.UTC(2026, 11, 6, 10, minutes))

/** The release live before the last `build` (what `adoptLiveReleases` hands `recordReleases` in a real build) */
let liveBefore: string | null = null

/** What a linked build of app1 writes: navigator.js (the code, importing `chunk`) and the manifest */
const build = (code: string, chunk = 'chunk-Cccccccc.js', extra: Partial<AppManifest> = {}) => {
  liveBefore = currentRelease(dist, 'app1')
  const navigator = `import "./${chunk}"\nexport const navigator = ${JSON.stringify(code)}\n`
  write(`app1/${chunk}`, `export const chunk = ${JSON.stringify(chunk)}\n`)
  write('app1/navigator.js', navigator)
  write('app1/mariner-manifest.json', {
    version: 1,
    name: 'app1',
    entry: 'navigator.js',
    exports: ['navigator'],
    files: [chunk],
    integrity: {
      'navigator.js': subresourceIntegrity(navigator),
      [chunk]: subresourceIntegrity(read(`app1/${chunk}`)),
    },
    navigators: [],
    shared: {},
    cargo: null,
    links: 'pinned',
    pins: {},
    ...extra,
  } satisfies AppManifest)
  return navigator
}

const record = (id: string, options: { promote?: boolean } = {}, minutes = 0) =>
  recordReleases(
    { distRoot: dist, id, promote: options.promote !== false, now: time(minutes) },
    ['app1'],
    new Map([['app1', liveBefore]]),
  )

beforeEach(() => {
  dist = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-releases-')))
})
afterEach(() => {
  fs.rmSync(dist, { recursive: true, force: true })
})

describe('release ids', () => {
  it('are letters, digits, ".", "_" and "-", from a letter or digit, at most 64, and never "current"', () => {
    for (const id of ['v1.4.0', 'pr-123', '3fa94c1e', 'release_2', 'a'.repeat(64)]) expect(isReleaseId(id)).toBe(true)
    for (const id of ['', '-x', '.x', 'a b', 'a/b', 'a@b', 'a'.repeat(65)]) expect(isReleaseId(id)).toBe(false)
    expect(releaseIdProblem('current')).toContain('not "current"')
    expect(releaseIdProblem('v1')).toBeUndefined()
  })

  it("default to the build's time (UTC) and a hash of the code", () => {
    expect(defaultReleaseId(new Date('2026-12-06T10:15:00.123Z'), 'code')).toMatch(/^20261206-101500-[0-9a-f]{8}$/)
    expect(defaultReleaseId(time(0), 'a')).not.toBe(defaultReleaseId(time(0), 'b'))
  })
})

describe('recordReleases', () => {
  it("records each app built: its entry module copied by content hash, the record, the manifest's release", async () => {
    const code = build('one')
    const [recorded] = await record('v1')

    const entry = `navigator-${contentHash(code)}.js`
    expect(recorded).toEqual({ name: 'app1', id: 'v1', recorded: true, live: true, previous: null })
    expect(read(`app1/${entry}`)).toBe(code)
    const kept = readRecord(dist, 'app1', 'v1')!
    expect(kept).toMatchObject({
      version: 1,
      app: 'app1',
      id: 'v1',
      at: time(0).toISOString(),
      live: time(0).toISOString(),
    })
    // The release's manifest names the entry by its hash, among its files; no pointer, no release
    expect(kept.manifest).toMatchObject({ entry, files: [entry, 'chunk-Cccccccc.js'] })
    expect(kept.manifest.integrity[entry]).toBe(subresourceIntegrity(code))
    expect(kept.manifest.integrity['navigator.js']).toBeUndefined()
    expect(json<AppManifest>('app1/mariner-manifest.json').release).toEqual({ id: 'v1', at: time(0).toISOString() })
    expect(liveManifest(kept)).toEqual({ ...json<AppManifest>('app1/mariner-manifest.json') })
  })

  it('records nothing new for a build that changed nothing, unless --release names one', async () => {
    build('one')
    await record('v1')
    build('one')
    const again = await recordReleases(
      { distRoot: dist, promote: true, now: time(5) },
      ['app1'],
      new Map([['app1', 'v1']]),
    )
    expect(again).toEqual([{ name: 'app1', id: 'v1', recorded: false, live: true, previous: 'v1' }])
    expect([...readRecords(dist).get('app1')!].map((one) => one.id)).toEqual(['v1'])
    // The build rewrote the manifest: it names the live release again
    expect(currentRelease(dist, 'app1')).toBe('v1')
  })

  it('makes the new release live and marks the one it replaces; --no-promote keeps the live one', async () => {
    const one = build('one')
    await record('v1', {}, 0)
    build('two', 'chunk-Dddddddd.js')
    await record('v2', {}, 10)
    expect(readRecord(dist, 'app1', 'v1')!.replaced).toBe(time(10).toISOString())
    const two = read('app1/navigator.js')

    // --no-promote: recorded, but navigator.js and the manifest are v2's again
    build('three', 'chunk-Eeeeeeee.js')
    const [three] = await record('v3', { promote: false }, 20)
    expect(three).toMatchObject({ id: 'v3', recorded: true, live: false, previous: 'v2' })
    expect(read('app1/navigator.js')).toBe(two)
    expect(currentRelease(dist, 'app1')).toBe('v2')
    expect(readRecord(dist, 'app1', 'v3')!.live).toBeUndefined()
    // Its modules stay in the dir for an override
    expect(exists('app1/chunk-Eeeeeeee.js')).toBe(true)
    expect(read(`app1/${readRecord(dist, 'app1', 'v3')!.manifest.entry}`)).toContain('"three"')
    expect(one).not.toBe(two)
  })

  it('--no-promote into a dir without a live release leaves navigator.js and the manifest out', async () => {
    build('one')
    const [first] = await record('pr-1', { promote: false })
    expect(first.live).toBe(false)
    expect(exists('app1/navigator.js')).toBe(false)
    expect(exists('app1/mariner-manifest.json')).toBe(false)
    expect(exists(`app1/${readRecord(dist, 'app1', 'pr-1')!.manifest.entry}`)).toBe(true)
  })

  it('an --import-map build keeps the hashed module the pointer names as the entry', async () => {
    write('app1/navigator-Hhhhhhhh.js', 'export const navigator = 1\n')
    write('app1/navigator.js', 'export * from "./navigator-Hhhhhhhh.js"\n')
    write('app1/mariner-manifest.json', {
      version: 1,
      name: 'app1',
      entry: 'navigator-Hhhhhhhh.js',
      pointer: 'navigator.js',
      exports: ['navigator'],
      files: ['navigator-Hhhhhhhh.js'],
      integrity: { 'navigator-Hhhhhhhh.js': 'sha384-x' },
      navigators: [],
      shared: {},
      cargo: null,
      links: 'pointer',
    })
    await record('v1')
    const kept = readRecord(dist, 'app1', 'v1')!
    expect(kept.manifest.entry).toBe('navigator-Hhhhhhhh.js')
    expect(kept.manifest.pointer).toBeUndefined()
    expect(liveManifest(kept)).toMatchObject({
      entry: 'navigator-Hhhhhhhh.js',
      pointer: 'navigator.js',
      release: { id: 'v1' },
    })
  })

  it("keeps the cargo of a runtime or inline release next to its record; a build release's has none", async () => {
    build('one', undefined, { cargo: 'runtime' })
    write('app1/cargo.js', 'export const cargo = () => 1\n')
    await record('v1')
    expect(readRecord(dist, 'app1', 'v1')!.cargo).toBe(true)
    expect(read('_releases/app1/v1/cargo.js')).toBe('export const cargo = () => 1\n')

    build('two', undefined, { cargo: 'inline' })
    write('app1/cargo.js', 'export const cargo = () => 2\n')
    await record('v2')
    expect(readRecord(dist, 'app1', 'v2')!.cargo).toBe(true)
    expect(read('_releases/app1/v2/cargo.js')).toBe('export const cargo = () => 2\n')

    build('three', undefined, { cargo: 'build' })
    await record('v3')
    expect(readRecord(dist, 'app1', 'v3')!.cargo).toBeUndefined()
    expect(exists('_releases/app1/v3/cargo.js')).toBe(false)
  })

  it("keeps a build's cargo.mjs as it is named, and one built cargo live across a rollback and a promote", async () => {
    // v1 built by an earlier mariner-fe (cargo.js), v2 by this one (cargo.mjs: the build removes cargo.js first)
    build('one', undefined, { cargo: 'runtime' })
    write('app1/cargo.js', 'export const cargo = () => 1\n')
    await record('v1', {}, 0)
    expect(read('_releases/app1/v1/cargo.js')).toBe('export const cargo = () => 1\n')
    build('two', 'chunk-Dddddddd.js', { cargo: 'runtime' })
    fs.rmSync(at('app1/cargo.js'))
    write('app1/cargo.mjs', 'export const cargo = () => 2\n')
    await record('v2', {}, 10)
    expect(readRecord(dist, 'app1', 'v2')!.cargo).toBe(true)
    expect(read('_releases/app1/v2/cargo.mjs')).toBe('export const cargo = () => 2\n')
    expect(exists('_releases/app1/v2/cargo.js')).toBe(false)

    // Back to v1: its cargo.js alone in the app's dir, never v2's cargo.mjs next to it (which would run first)
    await promoteRelease({ distRoot: dist, app: 'app1', id: 'v1', now: time(20) })
    expect(read('app1/cargo.js')).toBe('export const cargo = () => 1\n')
    expect(exists('app1/cargo.mjs')).toBe(false)
    // And v2 again: its cargo.mjs alone
    await promoteRelease({ distRoot: dist, app: 'app1', id: 'v2', now: time(30) })
    expect(read('app1/cargo.mjs')).toBe('export const cargo = () => 2\n')
    expect(exists('app1/cargo.js')).toBe(false)
  })

  it("keeps an inline release's entry copy without integrity, and puts it back at navigator.js the same", async () => {
    const one = build('one', undefined, { cargo: 'inline' })
    write('app1/cargo.js', 'export const cargo = () => 1\n')
    await record('v1', {}, 0)
    const kept = readRecord(dist, 'app1', 'v1')!.manifest
    expect(kept.entry).toMatch(/^navigator-[\w-]{8}\.js$/)
    expect(kept.integrity).not.toHaveProperty(kept.entry)
    expect(kept.integrity).toHaveProperty('chunk-Cccccccc.js')

    build('two', 'chunk-Dddddddd.js')
    await record('v2', {}, 10)
    await promoteRelease({ distRoot: dist, app: 'app1', id: 'v1', now: time(20) })
    expect(read('app1/navigator.js')).toBe(one)
    expect(read('app1/cargo.js')).toBe('export const cargo = () => 1\n')
    const live = json<AppManifest>('app1/mariner-manifest.json')
    expect(live).toMatchObject({ entry: 'navigator.js', cargo: 'inline', release: { id: 'v1' } })
    expect(live.integrity).not.toHaveProperty('navigator.js')
    // A --overrides map picks an inline release by navigator.js (sail serve answers it), never the copy
    await writeNamesOnlyImportMap(dist, undefined, { overrides: true })
    expect(read('importmap.js')).toContain('"v1":"navigator.js?mariner=app1@v1"')
    expect(read('importmap.js')).toContain('var cargo = {"app1":"inline"}')
  })
})

describe('adoptLiveReleases', () => {
  it('records an app live without a record (built before releases) under its time, so it can come back', async () => {
    const code = build('old')
    const built = new Date('2026-11-01T08:00:00.000Z')
    fs.utimesSync(at('app1/mariner-manifest.json'), built, built)
    const live = await adoptLiveReleases(dist, ['app1', 'app2'])
    const id = defaultReleaseId(built, code)
    expect(live).toEqual(
      new Map([
        ['app1', id],
        ['app2', null],
      ]),
    )
    expect(readRecord(dist, 'app1', id)).toMatchObject({ at: built.toISOString(), live: built.toISOString() })
    expect(currentRelease(dist, 'app1')).toBe(id)
    // Recorded already: nothing changes
    expect(await adoptLiveReleases(dist, ['app1'])).toEqual(new Map([['app1', id]]))
    expect(readRecords(dist).get('app1')).toHaveLength(1)
  })
})

describe('the index', () => {
  it('is rebuilt from the records and the manifests (a merged dir), newest first, and removed without releases', async () => {
    expect(await indexReleases(dist)).toBeNull()
    build('one')
    await record('v1', {}, 0)
    build('two', 'chunk-Dddddddd.js')
    await record('v2', {}, 10)
    await setCanary({ distRoot: dist, app: 'app1', id: 'v1', share: 25 })
    const index = await indexReleases(dist)
    expect(readIndexFile(dist)).toEqual(index)
    expect(index!.apps.app1).toMatchObject({
      current: 'v2',
      canary: { release: 'v1', share: 25 },
      releases: [
        { id: 'v2', links: 'pinned' },
        { id: 'v1', replaced: time(10).toISOString() },
      ],
    })
    // Another job's records copied in: indexing again shows them
    fs.cpSync(at('_releases/app1'), at('_releases/app2'), { recursive: true })
    for (const id of ['v1', 'v2']) {
      const file = `_releases/app2/${id}/release.json`
      write(file, { ...json<ReleaseRecord>(file), app: 'app2' })
    }
    expect(Object.keys(releaseIndex(dist).apps)).toEqual(['app1', 'app2'])
  })
})

describe('previousRelease', () => {
  const at = (id: string, minutes: number, live?: number): ReleaseRecord =>
    ({
      id,
      at: time(minutes).toISOString(),
      ...(live !== undefined && { live: time(live).toISOString() }),
    }) as ReleaseRecord

  it('is the release that went live before the live one: twice goes back two; never-live ones are skipped', () => {
    const records = [at('v1', 0, 0), at('v2', 10, 10), at('pr', 15), at('v3', 20, 20)]
    expect(previousRelease(records, 'v3')?.id).toBe('v2')
    expect(previousRelease(records, 'v2')?.id).toBe('v1')
    expect(previousRelease(records, 'v1')).toBeUndefined()
    // No live release: the newest built
    expect(previousRelease(records, null)?.id).toBe('v3')
  })
})

describe('promoteRelease', () => {
  it("rewrites the app's own files from the release, stops its canary, and marks what stopped being listed", async () => {
    const one = build('one')
    await record('v1', {}, 0)
    build('two', 'chunk-Dddddddd.js')
    await record('v2', {}, 10)
    await setCanary({ distRoot: dist, app: 'app1', id: 'v1', share: 10 })
    write('app1/stray-Ssssssss.js', 'x')
    // A map built with --overrides (its releases for ?mariner=): written again, it keeps them
    await writeNamesOnlyImportMap(dist, undefined, { overrides: true })

    const result = await promoteRelease({ distRoot: dist, app: 'app1', id: 'v1', now: time(30) })
    expect(result).toMatchObject({ app: 'app1', id: 'v1', previous: 'v2', canaryStopped: 'v1' })
    expect(read('app1/navigator.js')).toBe(one)
    expect(json<AppManifest>('app1/mariner-manifest.json')).toMatchObject({
      entry: 'navigator.js',
      files: ['chunk-Cccccccc.js'],
      release: { id: 'v1' },
    })
    expect(readRecord(dist, 'app1', 'v2')!.replaced).toBe(time(30).toISOString())
    expect(readCanary(dist, 'app1')).toBeNull()
    // The linked dir's names-only map is written again
    expect(read('importmap.js')).toContain('"v2":"navigator-')
    expect(read('importmap.js')).toContain(OVERRIDES_MARKER)
    expect(readIndexFile(dist)!.apps.app1.current).toBe('v1')
    // A map without them stays without them
    await writeNamesOnlyImportMap(dist)
    await promoteRelease({ distRoot: dist, app: 'app1', id: 'v2', now: time(40) })
    expect(read('importmap.js')).not.toContain('var releases')
  })

  it("keeps the overlay of the map (--overlay), its releases as they are now, and notes the dir's island runtime", async () => {
    build('one')
    await record('v1', {}, 0)
    build('two', 'chunk-Dddddddd.js')
    await record('v2', {}, 10)
    await setCanary({ distRoot: dist, app: 'app1', id: 'v1', share: 10 })
    write('mariner-island.json', {
      version: 1,
      mariner: '3.0.0',
      file: 'mariner-island-AbCd1234.js',
      integrity: 'sha384-island',
      map: null,
    })
    await writeNamesOnlyImportMap(dist, undefined, { overlay: true })
    expect(read('importmap.js')).toContain(OVERLAY_MARKER)
    expect(read('importmap.js')).toContain('"file":"mariner-island-AbCd1234.js"')
    const history = () =>
      JSON.parse(/^\s*dev\.history = (.*)$/m.exec(read('importmap.js'))![1]) as Record<string, unknown>
    expect(history()).toEqual({
      app1: {
        live: 'v2',
        canary: { release: 'v1', share: 10 },
        recent: [
          { id: 'v2', at: time(10).toISOString() },
          { id: 'v1', at: time(0).toISOString() },
        ],
      },
    })

    await promoteRelease({ distRoot: dist, app: 'app1', id: 'v1', now: time(30) })
    expect(read('importmap.js')).toContain(OVERLAY_MARKER)
    expect(history()).toMatchObject({ app1: { live: 'v1', canary: null } })
    // Off: written again without it
    await refreshAfterReleases(dist, undefined, { overlay: false })
    expect(read('importmap.js')).not.toContain(OVERLAY_MARKER)
    expect(read('importmap.js')).not.toContain('mariner-overlay')
  })

  it('refuses a release whose files are missing, or that the dir does not have, and changes nothing', async () => {
    build('one')
    await record('v1', {}, 0)
    build('two', 'chunk-Dddddddd.js')
    await record('v2', {}, 10)
    fs.rmSync(at('app1/chunk-Cccccccc.js'))
    const before = read('app1/navigator.js')

    const refused = promoteRelease({ distRoot: dist, app: 'app1', id: 'v1' })
    await expect(refused).rejects.toBeInstanceOf(ReleaseError)
    await expect(refused).rejects.toMatchObject({ missing: ['app1/chunk-Cccccccc.js'] })
    await expect(promoteRelease({ distRoot: dist, app: 'app1', id: 'nope' })).rejects.toThrow(
      'app1 has no release "nope"',
    )
    expect(read('app1/navigator.js')).toBe(before)
    expect(currentRelease(dist, 'app1')).toBe('v2')
  })
})

describe('setCanary', () => {
  it('starts, changes and stops a canary of a release the dir has (not the live one)', async () => {
    build('one')
    await record('v1', {}, 0)
    build('two', 'chunk-Dddddddd.js')
    await record('v2', {}, 10)
    await setCanary({ distRoot: dist, app: 'app1', id: 'v1', share: 10 })
    expect(json('_releases/app1/canary.json')).toEqual({ release: 'v1', share: 10 })
    await setCanary({ distRoot: dist, app: 'app1', id: 'v1', share: 50 })
    expect(readCanary(dist, 'app1')).toEqual({ release: 'v1', share: 50 })
    await expect(setCanary({ distRoot: dist, app: 'app1', id: 'v2', share: 5 })).rejects.toThrow('is live already')
    await expect(setCanary({ distRoot: dist, app: 'app1', id: 'v1', share: 101 })).rejects.toThrow('0 to 100')
    await setCanary({ distRoot: dist, app: 'app1', id: 'v1', share: 0 })
    expect(exists('_releases/app1/canary.json')).toBe(false)
  })
})

describe('files', () => {
  it('lists what the manifests and records list, and marks what stopped being listed with the time', async () => {
    build('one')
    await record('v1')
    expect([...listedFiles(dist)].sort()).toEqual([
      'app1/chunk-Cccccccc.js',
      `app1/${readRecord(dist, 'app1', 'v1')!.manifest.entry}`,
      'app1/navigator.js',
    ])
    const before = new Set([...listedFiles(dist), 'app1/old-Oooooooo.js'])
    write('app1/old-Oooooooo.js', 'old')
    write('app1/old-Oooooooo.js.map', '{}')
    const long = new Date('2026-01-01T00:00:00Z')
    fs.utimesSync(at('app1/old-Oooooooo.js'), long, long)
    expect(await touchUnlisted(dist, before, time(40))).toEqual(['app1/old-Oooooooo.js', 'app1/old-Oooooooo.js.map'])
    expect(fs.statSync(at('app1/old-Oooooooo.js')).mtime).toEqual(time(40))
  })

  it("names what a release needs that the dir lacks: its files, the shared modules it pins, a runtime release's cargo", async () => {
    build('one', undefined, {
      pins: { '/cdn/_shared/vue@3/index.js': '/cdn/_shared/vue@3/index-Vvvvvvvv.js' },
      shared: { 'vue@3': { name: 'vue', range: '^3', version: '3.5.0', line: '3', specifiers: ['vue'] } },
      cargo: 'runtime',
    })
    write('app1/cargo.js', 'export const cargo = () => 1\n')
    await record('v1')
    const kept = readRecord(dist, 'app1', 'v1')!
    fs.rmSync(at('_releases/app1/v1/cargo.js'))
    // Neither name: the one a build writes
    expect(releaseMissingFiles(dist, kept, 'cdn')).toEqual([
      '_releases/app1/v1/cargo.mjs',
      '_shared/vue@3/index-Vvvvvvvv.js',
      '_shared/vue@3/mariner-package.json',
    ])
  })
})
