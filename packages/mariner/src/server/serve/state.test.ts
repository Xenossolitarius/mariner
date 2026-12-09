import { describe, it, expect } from 'vitest'
import type { AppManifest } from '../build/manifest'
import type { ReleaseRecord } from '../releases/types'
import { type BundledFile, bundledFiles } from './files'
import { liveCargoFile, loadServeState, releaseCargoFile, servedCargoFiles } from './state'

// What the handler reads of a dist dir, from a table of files: the releases each app runs, the immutable files

const table = (files: Record<string, unknown>) =>
  bundledFiles(
    Object.fromEntries(
      Object.entries(files).map(([file, content]): [string, BundledFile] => {
        const text = typeof content === 'string' ? content : JSON.stringify(content)
        return [file, { size: text.length, etag: file, load: async () => text }]
      }),
    ),
  )

const manifest = (extra: Partial<AppManifest> = {}): AppManifest => ({
  version: 1,
  name: 'app1',
  entry: 'navigator.js',
  exports: ['navigator'],
  files: ['chunk-Cccccccc.js'],
  integrity: {},
  navigators: [],
  shared: {},
  cargo: null,
  links: 'pinned',
  pins: { '/_shared/vue@3/index.js': '/_shared/vue@3/index-Vvvvvvv2.js' },
  ...extra,
})

/** v1, relinked to the dir's vue (`Vvvvvvv2`), and as its build linked it (`own`: `Vvvvvvv1`) */
const v1: ReleaseRecord = {
  version: 1,
  app: 'app1',
  id: 'v1',
  at: '2026-12-01T00:00:00.000Z',
  manifest: manifest({ entry: 'navigator-Llllllll.js', files: ['navigator-Llllllll.js', 'chunk-Cccccccc.js'] }),
  own: {
    entry: 'navigator-Oooooooo.js',
    files: ['navigator-Oooooooo.js', 'chunk-Cccccccc.js'],
    integrity: {},
    pins: { '/_shared/vue@3/index.js': '/_shared/vue@3/index-Vvvvvvv1.js' },
    shared: { 'vue@3': 's1' },
  },
}

const sharedRelease = (id: string, file: string) => ({
  version: 1,
  package: id === 's3' ? '@vue/shared@3' : 'vue@3',
  id,
  at: '2026-12-01T00:00:00.000Z',
  manifest: { name: 'vue', version: '3.5.0', line: '3', entries: { vue: file }, files: [file] },
})

const dir = (live: Partial<AppManifest>) =>
  table({
    'app1/navigator.js': 'export const navigator = 1',
    'app1/mariner-manifest.json': manifest({ release: { id: 'v1', at: v1.at }, ...live }),
    '_releases/app1/v1/release.json': v1,
    '_shared/mariner-shared.json': { version: 1, packages: [], files: ['vue@3/index-Vvvvvvv2.js'], integrity: {} },
    '_releases/_shared/vue@3/s1/release.json': sharedRelease('s1', 'vue@3/index-Vvvvvvv1.js'),
    '_releases/_shared/@vue/shared@3/s3/release.json': sharedRelease('s3', '@vue/shared@3/index-Ssssssss.js'),
    'importmap.js': '// mariner-import-map: names-only\n',
  })

describe('loadServeState', () => {
  it('runs a release live with its own shared modules (--with-shared) as its build linked it; else as relinked', async () => {
    const own = await loadServeState(dir({ ownPins: true }))
    expect(own.apps.get('app1')!.records.get('v1')!.manifest).toMatchObject({
      entry: 'navigator-Oooooooo.js',
      pins: { '/_shared/vue@3/index.js': '/_shared/vue@3/index-Vvvvvvv1.js' },
    })
    expect(own.entries).toEqual({ app1: { v1: 'navigator-Oooooooo.js' } })
    const relinked = await loadServeState(dir({}))
    expect(relinked.apps.get('app1')!.records.get('v1')!.manifest.entry).toBe('navigator-Llllllll.js')
    expect(relinked.entries).toEqual({ app1: { v1: 'navigator-Llllllll.js' } })
  })

  it("keeps immutable both a release's modules and its own, and every shared release's files (scoped ones too)", async () => {
    const state = await loadServeState(dir({}))
    expect([...state.immutable].sort()).toEqual([
      '_shared/@vue/shared@3/index-Ssssssss.js',
      '_shared/vue@3/index-Vvvvvvv1.js',
      '_shared/vue@3/index-Vvvvvvv2.js',
      'app1/chunk-Cccccccc.js',
      'app1/navigator-Llllllll.js',
      'app1/navigator-Oooooooo.js',
    ])
    // The shared releases are not an app's
    expect([...state.apps.keys()]).toEqual(['app1'])
  })

  it("marks an ssr app's server modules (and maps) server-only, its release's too, never immutable", async () => {
    const ssr = { server: 'server-Ssssssss.mjs', css: ['style-Yyyyyyyy.css'] }
    const state = await loadServeState(
      dir({ files: ['chunk-Cccccccc.js', 'style-Yyyyyyyy.css', 'server-Ssssssss.mjs'], ssr }),
    )

    expect([...state.serverOnly].sort()).toEqual(['app1/server-Ssssssss.mjs', 'app1/server-Ssssssss.mjs.map'])
    expect(state.immutable.has('app1/style-Yyyyyyyy.css')).toBe(true)
    expect(state.immutable.has('app1/server-Ssssssss.mjs')).toBe(false)
  })

  it("finds each built cargo by its name: a build's cargo.mjs, an earlier mariner-fe's cargo.js", async () => {
    const release = (id: string, at: string): ReleaseRecord => ({
      version: 1,
      app: 'app1',
      id,
      at,
      cargo: true,
      manifest: manifest({ cargo: 'runtime' }),
    })
    const state = await loadServeState(
      table({
        'app1/mariner-manifest.json': manifest({
          cargo: 'runtime',
          release: { id: 'v3', at: '2026-12-03T00:00:00.000Z' },
        }),
        'app1/navigator.js': 'export const navigator = 3',
        // Both in the live dir (a dir changed by hand): cargo.mjs, what a build writes, runs
        'app1/cargo.mjs': 'export const cargo = () => 3',
        'app1/cargo.js': 'export const cargo = () => 0',
        // v1 recorded by an earlier mariner-fe, v2 by this one, v3 lost its file
        '_releases/app1/v1/release.json': release('v1', '2026-12-01T00:00:00.000Z'),
        '_releases/app1/v1/cargo.js': 'export const cargo = () => 1',
        '_releases/app1/v2/release.json': release('v2', '2026-12-02T00:00:00.000Z'),
        '_releases/app1/v2/cargo.mjs': 'export const cargo = () => 2',
        '_releases/app1/v3/release.json': release('v3', '2026-12-03T00:00:00.000Z'),
        'app2/mariner-manifest.json': manifest({ name: 'app2', cargo: 'runtime' }),
        'app2/navigator.js': 'export const navigator = 2',
        'app2/cargo.js': 'export const cargo = () => 2',
      }),
    )

    expect(state.cargo).toEqual(
      new Map([
        ['app1', 'app1/cargo.mjs'],
        ['app2', 'app2/cargo.js'],
      ]),
    )
    const served = state.apps.get('app1')!
    expect(served.cargo).toEqual(
      new Map([
        ['v1', '_releases/app1/v1/cargo.js'],
        ['v2', '_releases/app1/v2/cargo.mjs'],
      ]),
    )
    expect(servedCargoFiles(state)).toEqual({
      live: new Set(['app1/cargo.mjs', 'app2/cargo.js']),
      releases: new Set(['_releases/app1/v1/cargo.js', '_releases/app1/v2/cargo.mjs']),
    })
    expect(liveCargoFile(state, 'app2')).toBe('app2/cargo.js')
    expect(releaseCargoFile(served, 'app1', 'v1')).toBe('_releases/app1/v1/cargo.js')
    // None found: where a build writes it (its run fails: the data is null)
    expect(liveCargoFile(state, 'app3')).toBe('app3/cargo.mjs')
    expect(releaseCargoFile(served, 'app1', 'v3')).toBe('_releases/app1/v3/cargo.mjs')
  })
})
