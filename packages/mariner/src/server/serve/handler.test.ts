import { describe, it, expect, vi, afterEach } from 'vitest'
import { CARGO_INLINE_LINE } from '../../constants'
import { contentTag } from '../utils/sha256'
import type { CargoModule } from './cargo-cache'
import { type BundledFile, bundledFiles, type MarinerFiles } from './files'
import {
  CACHE_IMMUTABLE,
  createHandler,
  type MarinerCacheKey,
  type MarinerHandler,
  type MarinerHandlerOptions,
} from './handler'
import type { ServerModule } from '../render/service'
import { createNamesOnlyImportMapScript } from '../import-map/scripts'
import { hasOverlay } from '../import-map/overlay'
import { renderScope } from '../render/scope'
import { SITE } from '../proxy/options'

// The fetch handler alone, over a bundled table (what the Nitro module gives it): no file system, no Node

const manifest = (app: string, cargo: 'runtime' | 'inline', extra: Record<string, unknown> = {}) => ({
  version: 1,
  name: app,
  entry: 'navigator.js',
  exports: ['navigator'],
  files: [],
  integrity: {},
  navigators: [],
  shared: {},
  cargo,
  links: 'pinned',
  ...extra,
})
const record = (app: string, id: string, at: string, cargo: 'runtime' | 'inline', entry: string) =>
  JSON.stringify({
    version: 1,
    app,
    id,
    at,
    cargo: true,
    manifest: manifest(app, cargo, { entry, files: [entry] }),
  })

/** app1: runtime cargo, live v2, v1 kept; app2: inline cargo, live v2, a 50% canary of v1 */
const DIST: Record<string, string | null> = {
  'app1/navigator.js': 'export const navigator = "app1 v2"\n',
  'app1/navigator-11111111.js': 'export const navigator = "app1 v1"\n',
  'app1/chunk-Ab12.js': 'export {}\n',
  'app1/mariner-manifest.json': JSON.stringify(
    manifest('app1', 'runtime', { files: ['chunk-Ab12.js'], release: { id: 'v2', at: '2026-12-02T00:00:00.000Z' } }),
  ),
  'app1/cargo.js': 'export const cargo = () => ({})\n',
  '_releases/app1/v1/release.json': record(
    'app1',
    'v1',
    '2026-12-01T00:00:00.000Z',
    'runtime',
    'navigator-11111111.js',
  ),
  // A release's cargo: known by its tag alone (it runs from the cargo modules), as the Nitro module bundles it
  '_releases/app1/v1/cargo.js': null,
  '_releases/app1/v2/release.json': record(
    'app1',
    'v2',
    '2026-12-02T00:00:00.000Z',
    'runtime',
    'navigator-1111aaaa.js',
  ),
  'app2/navigator.js': `${CARGO_INLINE_LINE}export const navigator = "app2 v2"\n`,
  'app2/navigator-22222222.js': `${CARGO_INLINE_LINE}export const navigator = "app2 v1"\n`,
  'app2/mariner-manifest.json': JSON.stringify(
    manifest('app2', 'inline', { release: { id: 'v2', at: '2026-12-02T00:00:00.000Z' } }),
  ),
  'app2/cargo.js': 'export const cargo = () => ({})\n',
  '_releases/app2/v1/release.json': record('app2', 'v1', '2026-12-01T00:00:00.000Z', 'inline', 'navigator-22222222.js'),
  '_releases/app2/v1/cargo.js': null,
  '_releases/app2/v2/release.json': record('app2', 'v2', '2026-12-02T00:00:00.000Z', 'inline', 'navigator-2222bbbb.js'),
  '_releases/app2/canary.json': JSON.stringify({ release: 'v1', share: 50 }),
}

const table = (files: Record<string, string | null>): Record<string, BundledFile> =>
  Object.fromEntries(
    Object.entries(files).map(([file, text]) => [
      file,
      text === null
        ? { size: 0, etag: 'cargo000' }
        : { size: text.length, etag: contentTag(text), load: async () => ({ default: text }) },
    ]),
  )

/** The bundled cargo modules, and every run they make */
const cargoTable = () => {
  const runs: string[] = []
  const module = (name: string, fail = false): CargoModule => ({
    cargo: async () => {
      runs.push(name)
      if (fail) throw new Error(`${name} failed`)
      return { from: name }
    },
  })
  const modules: Record<string, CargoModule> = {
    'app1/cargo.js': module('app1 live'),
    '_releases/app1/v1/cargo.js': module('app1 v1'),
    'app2/cargo.js': module('app2 live'),
    '_releases/app2/v1/cargo.js': module('app2 v1'),
    '_releases/app2/v0/cargo.js': module('app2 v0'),
  }
  return { runs, modules }
}

/** The render service's part, as `createMarinerHandler` gives it */
const RENDER_PART = { render: () => import('../render/handler-part') }

const handlerOf = (options: Partial<MarinerHandlerOptions> = {}, files: MarinerFiles = bundledFiles(table(DIST))) => {
  const { runs, modules } = cargoTable()
  const loads: string[] = []
  const handler = createHandler(
    {
      files,
      cargo: async (file) => {
        loads.push(file)
        if (!Object.hasOwn(modules, file)) throw new Error(`${file} is not bundled`)
        return modules[file]
      },
      releaseTtl: 0,
      // What the tests count is loaded on first use: warming (its own tests below) would load it at creation
      warm: 'none',
      ...options,
    },
    RENDER_PART,
  )
  const get = (url: string, headers: Record<string, string> = {}, init: RequestInit = {}) =>
    handler(new Request(`http://localhost${url}`, { headers, ...init }))
  return { handler, get, runs, loads }
}

const data = async (response: Response) => JSON.parse(/^export default (.*);\n$/.exec(await response.text())![1])
const inlineData = async (response: Response) =>
  JSON.parse(/^const __MARINER_CARGO__=(.*);\n/.exec(await response.text())![1])

afterEach(() => {
  vi.restoreAllMocks()
})

describe('createHandler over bundled files', () => {
  it("answers 404 for an ssr app's server module and its map, live or a release's; serves its CSS file", async () => {
    const ssr = { server: 'server-Ss11Ss11.mjs', css: ['style-Cc22Cc22.css'] }
    const files = bundledFiles(
      table({
        ...DIST,
        'app1/mariner-manifest.json': JSON.stringify(
          manifest('app1', 'runtime', { files: ['chunk-Ab12.js', 'style-Cc22Cc22.css', 'server-Ss11Ss11.mjs'], ssr }),
        ),
        'app1/server-Ss11Ss11.mjs': 'export const navigator = { render() {} }\n',
        'app1/server-Ss11Ss11.mjs.map': '{}',
        'app1/style-Cc22Cc22.css': '.a{}',
        // A release's server module, and one no manifest lists any more (an older build's)
        '_releases/app1/v0/release.json': JSON.stringify({
          version: 1,
          app: 'app1',
          id: 'v0',
          at: '2026-11-30T00:00:00.000Z',
          manifest: manifest('app1', 'runtime', {
            entry: 'navigator-00000000.js',
            files: ['server-Old0Old0.mjs'],
            ssr: { server: 'server-Old0Old0.mjs', css: [] },
          }),
        }),
        'app1/server-Old0Old0.mjs': 'export {}\n',
        'app1/server-Gone0000.mjs': 'export {}\n',
        // An app's chunk that happens to be named server-[hash].mjs, listed in its files
        'app2/server-Chunk000.mjs': 'export {}\n',
        'app2/mariner-manifest.json': JSON.stringify(manifest('app2', 'inline', { files: ['server-Chunk000.mjs'] })),
      }),
    )
    const { get } = handlerOf({}, files)

    for (const url of [
      '/app1/server-Ss11Ss11.mjs',
      '/app1/server-Ss11Ss11.mjs.map',
      '/app1/server-Old0Old0.mjs',
      '/app1/server-Gone0000.mjs',
      '/app1/x%2f..%2fserver-Ss11Ss11.mjs',
    ]) {
      expect((await get(url)).status, url).toBe(404)
    }
    const css = await get('/app1/style-Cc22Cc22.css')
    expect(css.status).toBe(200)
    expect(css.headers.get('cache-control')).toBe(CACHE_IMMUTABLE)
    expect(css.headers.get('content-type')).toContain('text/css')
    expect((await get('/app2/server-Chunk000.mjs')).status).toBe(200)
  })

  it('serves the files with their headers, and never the release records', async () => {
    const { get } = handlerOf()
    const navigator = await get('/app1/navigator.js', { Origin: 'https://host.test' })
    expect(navigator.status).toBe(200)
    expect(await navigator.text()).toBe('export const navigator = "app1 v2"\n')
    expect(Object.fromEntries(navigator.headers)).toMatchObject({
      'access-control-allow-origin': 'https://host.test',
      'access-control-allow-credentials': 'true',
      'cache-control': 'no-cache',
      'content-type': 'application/javascript; charset=utf-8',
      etag: `"${contentTag(DIST['app1/navigator.js']!)}"`,
      vary: 'Origin, Cookie, Mariner-Release',
    })
    const notModified = await get('/app1/navigator.js', { 'If-None-Match': navigator.headers.get('etag')! })
    expect(notModified.status).toBe(304)
    expect(notModified.headers.get('etag')).toBe(navigator.headers.get('etag'))
    expect(notModified.headers.get('cache-control')).toBe('no-cache')
    expect((await get('/app1/chunk-Ab12.js')).headers.get('cache-control')).toBe(CACHE_IMMUTABLE)
    const hidden = [
      '/_releases/app1/v1/release.json',
      '/_releases/app1/v1/cargo.js',
      '/_releases',
      '/app1/..%2f_releases/app1/v1/release.json',
      '/app1/x%2f..%2f..%2f_releases/app1/v1/cargo.js',
    ]
    for (const url of hidden) {
      expect((await get(url)).status, url).toBe(404)
    }
    expect((await get('/app1/../../etc/passwd')).status).toBe(404)
    const head = await get('/app1/navigator.js', {}, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect((await get('/app1/navigator.js', {}, { method: 'POST' })).status).toBe(405)
  })

  it('serves the island runtime: its content-hashed copies immutable, mariner-island.js revalidated; the map notes it', async () => {
    const island = '/*! mariner-island.js · mariner-fe 3.0.0 */\nexport{}\n'
    const files = {
      ...DIST,
      'mariner-island.js': island,
      'mariner-island-AbCd1234.js': island,
      'mariner-island-AbCd1234.js.map': '{}',
      'mariner-island-0ld0ld00.js': '/*! mariner-island.js · mariner-fe 2.9.0 */\n',
      'mariner-island.json': JSON.stringify({
        version: 1,
        mariner: '3.0.0',
        file: 'mariner-island-AbCd1234.js',
        integrity: 'sha384-island',
        map: 'mariner-island-AbCd1234.js.map',
      }),
      'importmap.js': createNamesOnlyImportMapScript({ apps: ['app1', 'app2'], fallback: '/' }),
    }
    const { get } = handlerOf({}, bundledFiles(table(files)))
    expect((await get('/mariner-island.js')).headers.get('cache-control')).toBe('no-cache')
    for (const url of [
      '/mariner-island-AbCd1234.js',
      '/mariner-island-AbCd1234.js.map',
      '/mariner-island-0ld0ld00.js',
    ]) {
      expect((await get(url)).headers.get('cache-control'), url).toBe(CACHE_IMMUTABLE)
    }
    expect((await get('/mariner-island-AbCd1234.js.map')).headers.get('content-type')).toBe(
      'application/json; charset=utf-8',
    )
    const map = await (await get('/importmap.js')).text()
    expect(map).toContain('"file":"mariner-island-AbCd1234.js","integrity":"sha384-island","version":"3.0.0"')
    expect(hasOverlay(map)).toBe(false)
  })

  it("keeps the overlay of the dir's map, with each app's releases as the dir has them now", async () => {
    const files = {
      ...DIST,
      'importmap.js': createNamesOnlyImportMapScript({
        apps: ['app1', 'app2'],
        fallback: '/',
        overlay: { app1: { live: 'v0', canary: null, recent: [] } },
      }),
    }
    const { get } = handlerOf({}, bundledFiles(table(files)))
    const map = await (await get('/importmap.js')).text()
    expect(hasOverlay(map)).toBe(true)
    const history = JSON.parse(/^\s*dev\.history = (.*)$/m.exec(map)![1]) as Record<string, unknown>
    expect(history).toEqual({
      app1: {
        live: 'v2',
        canary: null,
        recent: [
          { id: 'v2', at: '2026-12-02T00:00:00.000Z' },
          { id: 'v1', at: '2026-12-01T00:00:00.000Z' },
        ],
      },
      app2: {
        live: 'v2',
        canary: { release: 'v1', share: 50 },
        recent: [
          { id: 'v2', at: '2026-12-02T00:00:00.000Z' },
          { id: 'v1', at: '2026-12-01T00:00:00.000Z' },
        ],
      },
    })
  })

  it("maps Helm's core and notes the route tables of the releases the request runs", async () => {
    const routes = (name: string, pattern: string) => ({
      helm: { tables: [{ kind: 'defineRoutes', file: 'src/routes.ts', routes: { [name]: pattern } }] },
    })
    const withHelm = (file: string, extra: object) => {
      const release = JSON.parse(DIST[file]!) as { manifest: object }
      return JSON.stringify({ ...release, manifest: { ...release.manifest, ...extra } })
    }
    const files = {
      ...DIST,
      'app1/mariner-manifest.json': JSON.stringify(
        manifest('app1', 'runtime', {
          release: { id: 'v2', at: '2026-12-02T00:00:00.000Z' },
          ...routes('now', '/app1/now/:id'),
        }),
      ),
      // Each release's record has its manifest's routes, as the build recorded it
      '_releases/app1/v1/release.json': withHelm('_releases/app1/v1/release.json', routes('old', '/app1/old')),
      '_releases/app1/v2/release.json': withHelm('_releases/app1/v2/release.json', routes('now', '/app1/now/:id')),
      '_shared/mariner-shared.json': JSON.stringify({
        version: 1,
        packages: [
          {
            name: 'mariner-fe',
            version: '3.0.0',
            line: '3',
            entries: {
              'mariner-fe/lighthouse': 'mariner-fe@3/lighthouse-Lh000000.js',
              'mariner-fe/helm': 'mariner-fe@3/helm-Rt000000.js',
            },
            apps: ['app1'],
          },
        ],
        files: ['mariner-fe@3/lighthouse-Lh000000.js', 'mariner-fe@3/helm-Rt000000.js'],
        integrity: {},
      }),
      'importmap.js': createNamesOnlyImportMapScript({ apps: ['app1', 'app2'], fallback: '/' }),
    }
    const { get } = handlerOf({ overrides: true }, bundledFiles(table(files)))
    const routesOf = (map: string) => JSON.parse(/^\s*var routes = (.*)$/m.exec(map)![1]) as Record<string, unknown>
    const live = await (await get('/importmap.js')).text()
    expect(live).toContain(`imports["mariner-fe/helm"] = new URL("_shared/mariner-fe@3/helm-Rt000000.js", dir).href`)
    expect(routesOf(live)).toEqual({ app1: { now: '/app1/now/:id' } })
    const overridden = await (await get('/importmap.js', { 'Mariner-Release': 'app1@v1' })).text()
    expect(routesOf(overridden)).toEqual({ app1: { old: '/app1/old' } })
  })

  it('answers a revalidation from the stat alone: a 304 reads no bytes', async () => {
    const bundled = bundledFiles(table(DIST))
    const reads: string[] = []
    const files: MarinerFiles = { ...bundled, read: async (file) => (reads.push(file), bundled.read(file)) }
    const { get } = handlerOf({}, files)
    const chunk = () => reads.filter((file) => file === 'app1/chunk-Ab12.js')
    const first = await get('/app1/chunk-Ab12.js')
    expect(first.status).toBe(200)
    expect(chunk()).toEqual(['app1/chunk-Ab12.js'])
    reads.length = 0
    const again = await get('/app1/chunk-Ab12.js', { 'If-None-Match': first.headers.get('etag')! })
    expect(again.status).toBe(304)
    expect(again.headers.get('cache-control')).toBe(CACHE_IMMUTABLE)
    expect(chunk()).toEqual([])
  })

  it('makes each import map once per reading of the dir: one per set of releases the requests run', async () => {
    const files = {
      ...DIST,
      'importmap.js': createNamesOnlyImportMapScript({ apps: ['app1', 'app2'], fallback: '/' }),
    }
    // One reading for the whole test: the maps of the requests below come from it
    const { get } = handlerOf({ overrides: true, releaseTtl: 60_000 }, bundledFiles(table(files)))
    // One visitor (app2's inline canary draws a seed for a request without one: its URL then differs per request)
    const visitor = { Cookie: 'mariner_seed=AAAAAAAAAAAAAAAA' }
    const live = await get('/importmap.js', visitor)
    const overridden = await get('/importmap.js', { ...visitor, 'Mariner-Release': 'app1@v1' })
    const again = await get('/importmap.js', visitor)
    const liveText = await live.text()
    expect(await again.text()).toBe(liveText)
    expect(again.headers.get('etag')).toBe(live.headers.get('etag'))
    const overriddenText = await overridden.text()
    expect(overriddenText).not.toBe(liveText)
    expect(overridden.headers.get('etag')).toBe(`"${contentTag(overriddenText)}"`)
    expect(overridden.headers.get('etag')).not.toBe(live.headers.get('etag'))
    expect((await get('/importmap.js', { ...visitor, 'If-None-Match': live.headers.get('etag')! })).status).toBe(304)
    // Another visitor on the other side of the canary: another map
    const other = await get('/importmap.js', { Cookie: 'mariner_seed=BBBBBBBBBBBBBBBB' })
    expect(await other.text()).not.toBe(liveText)
  })

  it('notes the beacons the releases the request runs define (their literal initial, their actions; never persist)', async () => {
    const defining = (actions: string[]) => ({
      lighthouse: {
        defines: [{ key: 'cart', owners: ['app1'], actions, literal: true, initial: [], persist: true }],
        reads: [],
        calls: [],
        emits: [],
        listens: [],
      },
    })
    const withUsage = (file: string, extra: object) => {
      const release = JSON.parse(DIST[file]!) as { manifest: object }
      return JSON.stringify({ ...release, manifest: { ...release.manifest, ...extra } })
    }
    const files = {
      ...DIST,
      'app1/mariner-manifest.json': JSON.stringify(
        manifest('app1', 'runtime', {
          release: { id: 'v2', at: '2026-12-02T00:00:00.000Z' },
          ...defining(['add', 'clear']),
        }),
      ),
      '_releases/app1/v1/release.json': withUsage('_releases/app1/v1/release.json', defining(['add'])),
      '_releases/app1/v2/release.json': withUsage('_releases/app1/v2/release.json', defining(['add', 'clear'])),
      'importmap.js': createNamesOnlyImportMapScript({ apps: ['app1', 'app2'], fallback: '/' }),
    }
    const { get } = handlerOf({ overrides: true }, bundledFiles(table(files)))
    const beaconsOf = (map: string) => JSON.parse(/^\s*var beacons = (.*)$/m.exec(map)![1]) as Record<string, unknown>
    expect(beaconsOf(await (await get('/importmap.js')).text())).toEqual({
      initial: { cart: [] },
      actions: { cart: ['add', 'clear'] },
    })
    const overridden = await (await get('/importmap.js', { 'Mariner-Release': 'app1@v1' })).text()
    expect(beaconsOf(overridden)).toEqual({ initial: { cart: [] }, actions: { cart: ['add'] } })
  })

  it("runs a build's cargo.mjs, and a release an earlier mariner-fe recorded from its cargo.js; 404 for both", async () => {
    const { 'app1/cargo.js': live, ...earlier } = DIST
    const files = bundledFiles(table({ ...earlier, 'app1/cargo.mjs': live, '_releases/app1/v2/cargo.mjs': null }))
    const modules: Record<string, CargoModule> = {
      'app1/cargo.mjs': { cargo: () => ({ from: 'live, cargo.mjs' }) },
      '_releases/app1/v1/cargo.js': { cargo: () => ({ from: 'v1, cargo.js' }) },
    }
    const loads: string[] = []
    const handler = createHandler({
      files,
      cargo: async (file) => {
        loads.push(file)
        if (!Object.hasOwn(modules, file)) throw new Error(`${file} is not bundled`)
        return modules[file]
      },
      releaseTtl: 0,
      overrides: true,
      warm: 'none',
    })
    const get = (url: string, headers: Record<string, string> = {}) =>
      handler(new Request(`http://localhost${url}`, { headers }))

    expect(await data(await get('/app1/cargo-data.js'))).toEqual({ from: 'live, cargo.mjs' })
    expect(await data(await get('/app1/cargo-data.js', { 'Mariner-Release': 'app1@v1' }))).toEqual({
      from: 'v1, cargo.js',
    })
    expect(loads).toEqual(['app1/cargo.mjs', '_releases/app1/v1/cargo.js'])
    for (const url of [
      '/app1/cargo.mjs',
      '/app2/cargo.js',
      '/_releases/app1/v2/cargo.mjs',
      '/app1/x%2f..%2fcargo.mjs',
      '/app2/x%2f..%2fcargo.js',
    ]) {
      expect((await get(url)).status, url).toBe(404)
    }
  })

  it('runs the cargo per request from the cargo modules, a release`s from its own (known by its tag alone)', async () => {
    const { get, runs, loads } = handlerOf({ overrides: true })
    for (let i = 0; i < 3; i++) expect(await data(await get('/app1/cargo-data.js'))).toEqual({ from: 'app1 live' })
    expect(await data(await get('/app1/cargo-data.js', { 'Mariner-Release': 'app1@v1' }))).toEqual({ from: 'app1 v1' })
    expect(runs).toEqual(['app1 live', 'app1 live', 'app1 live', 'app1 v1'])
    // Each module loaded once
    expect(loads).toEqual(['app1/cargo.js', '_releases/app1/v1/cargo.js'])
    const response = await get('/app1/cargo-data.js')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('etag')).toBeNull()
  })

  it('answers an inline app`s navigator.js with the data of its canary side', async () => {
    const { get } = handlerOf()
    const sides = new Set<string>()
    for (const seed of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const response = await get('/app2/navigator.js', { Cookie: `mariner_seed=${seed}` })
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('set-cookie')).toBeNull()
      sides.add((await inlineData(response)).from)
    }
    expect(sides).toEqual(new Set(['app2 live', 'app2 v1']))
    // No seed yet: one is drawn and kept
    const drawn = await get('/app2/navigator.js')
    expect(drawn.headers.get('set-cookie')).toMatch(
      /^mariner_seed=[\w-]+; Max-Age=2592000; Path=\/; SameSite=Lax; HttpOnly$/,
    )
  })

  it("answers an inline release's copy with the data of a release that has it, made per request", async () => {
    // app2's releases: v2 live, v1 its canary, v0 neither; each copy is its own release's code
    const files = {
      ...DIST,
      'app2/navigator-2222bbbb.js': DIST['app2/navigator.js'],
      'app2/navigator-22220000.js': `${CARGO_INLINE_LINE}export const navigator = "app2 v0"\n`,
      '_releases/app2/v0/release.json': record(
        'app2',
        'v0',
        '2026-11-30T00:00:00.000Z',
        'inline',
        'navigator-22220000.js',
      ),
      '_releases/app2/v0/cargo.js': null,
    }
    const { get, handler, runs } = handlerOf({}, bundledFiles(table(files)))
    const live = await get('/app2/navigator-2222bbbb.js')
    expect(await inlineData(live)).toEqual({ from: 'app2 live' })
    expect(Object.fromEntries(live.headers)).toMatchObject({
      'cache-control': 'no-store',
      'content-type': 'application/javascript; charset=utf-8',
      vary: 'Origin, Cookie, Mariner-Release',
    })
    expect(live.headers.get('etag')).toBeNull()
    // The canary's copy: its data for anyone (the seed picks a side for navigator.js, not for a copy); no seed drawn
    const canary = await get('/app2/navigator-22222222.js')
    expect(await inlineData(canary)).toEqual({ from: 'app2 v1' })
    expect(canary.headers.get('set-cookie')).toBeNull()
    // A release neither live nor a canary: its code, with no data (overrides are off)
    const old = await get('/app2/navigator-22220000.js', { 'Mariner-Release': 'app2@v0' })
    expect(await old.text()).toBe('const __MARINER_CARGO__=null;\nexport const navigator = "app2 v0"\n')
    expect(old.headers.get('cache-control')).toBe('no-store')
    expect(runs).toEqual(['app2 live', 'app2 v1'])
    // HEAD runs no cargo
    expect((await get('/app2/navigator-2222bbbb.js', {}, { method: 'HEAD' })).status).toBe(200)
    expect(runs).toHaveLength(2)
    // Under a cache that keys what it reads (nothing, with overrides off), left to the cache
    const cached = await handler(new Request('http://localhost/app2/navigator-2222bbbb.js'), {
      cached: { cookies: [], headers: [], query: [] },
    })
    expect(cached.headers.get('cache-control')).toBeNull()

    // With overrides on, an override naming the release runs its cargo
    const overridden = handlerOf({ overrides: true }, bundledFiles(table(files)))
    const named = await overridden.get('/app2/navigator-22220000.js', { 'Mariner-Release': 'app2@v0' })
    expect(await inlineData(named)).toEqual({ from: 'app2 v0' })
    const byCookie = await overridden.get('/app2/navigator-22220000.js', { Cookie: 'mariner_release=app2@v0' })
    expect(await inlineData(byCookie)).toEqual({ from: 'app2 v0' })
    // An override naming another release: the copy's own live release runs
    const other = await overridden.get('/app2/navigator-2222bbbb.js', { 'Mariner-Release': 'app2@v1' })
    expect(await inlineData(other)).toEqual({ from: 'app2 live' })
  })

  it("answers an inline module with the page's cargo (?mariner_cargo=page) with null, running no cargo, never kept", async () => {
    const files = { ...DIST, 'app2/navigator-2222bbbb.js': DIST['app2/navigator.js'] }
    const { get, handler, runs } = handlerOf({}, bundledFiles(table(files)))
    // A release's copy (the render service's pinned src) and navigator.js
    for (const url of ['/app2/navigator-2222bbbb.js?mariner_cargo=page', '/app2/navigator.js?mariner_cargo=page']) {
      const response = await get(url, { Cookie: 'mariner_seed=a' })
      expect(await response.text(), url).toBe('const __MARINER_CARGO__=null;\nexport const navigator = "app2 v2"\n')
      expect(response.headers.get('cache-control'), url).toBe('no-store')
    }
    expect(runs).toEqual([])
    // Under a cache that keys everything it reads: still no-store, so a page without the cargo never gets null
    const cached = await handler(new Request('http://localhost/app2/navigator-2222bbbb.js?mariner_cargo=page'), {
      cached: { cookies: [], headers: [], query: [] },
    })
    expect(cached.headers.get('cache-control')).toBe('no-store')
    // Another value of the query, or none: the cargo runs as before
    expect(await inlineData(await get('/app2/navigator-2222bbbb.js?mariner_cargo=other'))).toEqual({
      from: 'app2 live',
    })
    expect(runs).toEqual(['app2 live'])
  })

  it('answers the release choice for a page without an import map: the apps another release could run, by entry', async () => {
    const { get } = handlerOf({ overrides: true })
    const choice = async (response: Response) =>
      (await response.json()) as { entries: Record<string, string>; releases: Record<string, string> }
    const inside = await get('/_mariner/choice', { Cookie: 'mariner_seed=a', Origin: 'https://host.test' })
    expect(Object.fromEntries(inside.headers)).toMatchObject({
      'access-control-allow-origin': 'https://host.test',
      'access-control-allow-credentials': 'true',
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8',
      vary: 'Origin, Cookie, Mariner-Release',
    })
    const body = (await inside.json()) as Record<string, unknown>
    // app1 runs its live release, nothing else can pick it: its navigator.js (not named); app2 has a canary
    expect(body).toEqual({
      version: 1,
      entries: { app2: 'app2/navigator.js?mariner_seed=a' },
      releases: { app1: 'v2', app2: expect.stringMatching(/^v[12]$/) },
      cargo: { app1: 'runtime', app2: 'inline' },
    })
    expect(inside.headers.get('set-cookie')).toBeNull()
    // An override: that release's entry
    const overridden = await choice(await get('/_mariner/choice', { 'Mariner-Release': 'app1@v1' }))
    expect(overridden.entries.app1).toBe('app1/navigator-11111111.js')
    expect(overridden.releases.app1).toBe('v1')
    // No seed yet: one is drawn and kept, and named in the inline app's URL
    const drawn = await get('/_mariner/choice')
    const seed = /^mariner_seed=([\w-]+);/.exec(drawn.headers.get('set-cookie') ?? '')?.[1]
    expect(seed).toBeDefined()
    expect((await choice(drawn)).entries.app2).toBe(`app2/navigator.js?mariner_seed=${seed}`)
  })

  describe('the route lookup (_mariner/route): which apps have a page at a URL', () => {
    const helm = (routes: Record<string, string>) => ({
      tables: [{ kind: 'defineRoutes', file: 'navigator.js', routes }],
    })
    const withHelm = (file: string, routes: Record<string, string>, extra: Record<string, unknown> = {}) => {
      const json = JSON.parse(DIST[file]!) as { manifest?: Record<string, unknown> } & Record<string, unknown>
      const target = json.manifest ?? json
      Object.assign(target, { helm: helm(routes) }, extra)
      return JSON.stringify(json)
    }
    /** app1's live v2 has /cart/:id, its v1 /basket/:id; app2 (inline cargo) /list in both, v1 a 50% canary */
    const ROUTED: Record<string, string | null> = {
      ...DIST,
      'app1/mariner-manifest.json': withHelm('app1/mariner-manifest.json', { cart: '/cart/:id' }),
      '_releases/app1/v1/release.json': withHelm('_releases/app1/v1/release.json', { cart: '/basket/:id' }),
      '_releases/app1/v2/release.json': withHelm(
        '_releases/app1/v2/release.json',
        { cart: '/cart/:id' },
        { ssr: { server: 'server-1111aaaa.mjs', css: ['style-1111aaaa.css', '../../../etc/passwd'] } },
      ),
      'app2/mariner-manifest.json': withHelm('app2/mariner-manifest.json', { list: '/list' }),
      '_releases/app2/v1/release.json': withHelm('_releases/app2/v1/release.json', { list: '/list' }),
      '_releases/app2/v2/release.json': withHelm('_releases/app2/v2/release.json', { list: '/list' }),
    }
    const routed = (options: Partial<MarinerHandlerOptions> = {}) =>
      handlerOf({ overrides: true, ...options }, bundledFiles(table(ROUTED)))
    type Lookup = {
      matches: { app: string; release?: string; src: string }[]
      unread: string[]
      head: string
      cookies: string[]
    }
    const lookup = async (response: Response) => (await response.json()) as Lookup

    it("answers the live release's route, its module and its head, kept by no cache", async () => {
      const { get, runs } = routed()
      const response = await get('/_mariner/route?url=/cart/7', { Origin: 'https://host.test' })
      expect(response.status).toBe(200)
      expect(Object.fromEntries(response.headers)).toMatchObject({
        'access-control-allow-origin': 'https://host.test',
        'cache-control': 'no-store',
        'content-type': 'application/json; charset=utf-8',
        vary: 'Origin, Cookie, Mariner-Release',
      })
      expect(await response.json()).toEqual({
        matches: [
          {
            app: 'app1',
            name: 'cart',
            pattern: '/cart/:id',
            params: { id: '7' },
            release: 'v2',
            src: '/app1/navigator-1111aaaa.js',
          },
        ],
        unread: [],
        // A stylesheet the manifest lists outside the dir is left out
        head: [
          '<link rel="stylesheet" href="/app1/style-1111aaaa.css" data-mariner-css="app1">',
          '<link rel="modulepreload" href="/app1/navigator-1111aaaa.js">',
        ].join('\n'),
        cookies: [expect.stringMatching(/^mariner_seed=[\w-]+; Max-Age=\d+; Path=\/; SameSite=Lax; HttpOnly$/)],
      })
      // The cookie is the page's to set, not this answer's: a backend asked
      expect(response.headers.get('set-cookie')).toBeNull()
      expect(runs).toEqual([])
      expect(await lookup(await get('/_mariner/route?url=/nowhere', { Cookie: 'mariner_seed=a' }))).toEqual({
        matches: [],
        unread: [],
        head: '',
        cookies: [],
      })
    })

    it("chooses the visitor's releases: an override's routes, a canary by the seed", async () => {
      const { get } = routed()
      const overridden = await lookup(await get('/_mariner/route?url=/basket/7', { 'Mariner-Release': 'app1@v1' }))
      expect(overridden.matches).toMatchObject([{ app: 'app1', release: 'v1', src: '/app1/navigator-11111111.js' }])
      expect(overridden.head).toBe('<link rel="modulepreload" href="/app1/navigator-11111111.js">')
      expect((await lookup(await get('/_mariner/route?url=/basket/7'))).matches).toEqual([])
      // Off: the header chooses nothing
      const off = routed({ overrides: false })
      expect(
        (await lookup(await off.get('/_mariner/route?url=/basket/7', { 'Mariner-Release': 'app1@v1' }))).matches,
      ).toEqual([])

      // An inline app's module names the side in its URL, as the import map and the release choice do
      const sides = new Set<string>()
      for (const seed of ['a', 'b', 'c', 'd', 'e', 'f']) {
        const cookie = await lookup(await get('/_mariner/route?url=/list', { Cookie: `mariner_seed=${seed}` }))
        const query = await lookup(await get(`/_mariner/route?url=/list&seed=${seed}`))
        expect(cookie.matches[0].src).toBe(`/app2/navigator.js?mariner_seed=${seed}`)
        expect(query.matches).toEqual(cookie.matches)
        // The visitor who has the cookie needs none; the backend's own seed goes back as the page's
        expect(cookie.cookies).toEqual([])
        expect(query.cookies).toEqual([expect.stringContaining(`mariner_seed=${seed}; `)])
        sides.add(cookie.matches[0].release!)
      }
      expect([...sides].sort()).toEqual(['v1', 'v2'])
    })

    it("under a root base, with the render option's origin, else the query's", async () => {
      const { get } = routed({
        rootBase: 'mfe',
        render: { origin: 'https://cdn.test' },
        serverModules: async () => ({ navigator: {} }) as unknown as ServerModule,
      })
      const src = async (query: string) =>
        (await lookup(await get(`/mfe/_mariner/route?${query}`, { Cookie: 'mariner_seed=a' }))).matches[0].src
      expect(await src('url=/docs/cart/7&base=/docs')).toBe('https://cdn.test/mfe/app1/navigator-1111aaaa.js')
      expect(await src('url=/cart/7&origin=https://other.test')).toBe(
        'https://other.test/mfe/app1/navigator-1111aaaa.js',
      )
      expect((await get('/_mariner/route?url=/cart/7')).status).toBe(404)
    })

    it('marks the seed cookie Secure for a page over https, and answers a bad URL with a 400, HEAD with no body', async () => {
      const { get } = routed()
      const secure = await lookup(await get('/_mariner/route?url=/list', { 'X-Forwarded-Proto': 'https' }))
      expect(secure.cookies[0]).toMatch(/; Secure$/)
      expect((await lookup(await get('/_mariner/route?url=https://shop.test/list'))).cookies[0]).toMatch(/; Secure$/)
      const bad = await get('/_mariner/route')
      expect(bad.status).toBe(400)
      expect(await bad.json()).toEqual({ error: 'url: the path to look up, as in ?url=/shop/42' })
      expect(bad.headers.get('cache-control')).toBe('no-store')
      const head = await get('/_mariner/route?url=/list', {}, { method: 'HEAD' })
      expect([head.status, await head.text()]).toEqual([200, ''])
      expect((await get('/_mariner/route?url=/list', {}, { method: 'POST' })).status).toBe(405)
    })
  })

  it('with an origin: reads the dir over fetch, never a built cargo; a cargo the server lacks is null, said once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const asked: string[] = []
    const loaded: string[] = []
    const fetch = async (input: URL) => {
      const file = input.pathname.slice(1)
      asked.push(file)
      const text = DIST[file]
      return typeof text === 'string' ? new Response(text) : new Response(null, { status: 404 })
    }
    const index = {
      version: 1,
      apps: { app1: { releases: [{ id: 'v1' }, { id: 'v2' }] }, app2: { releases: [{ id: 'v1' }, { id: 'v2' }] } },
    }
    const origin: Record<string, string | null> = { ...DIST, '_releases/mariner-releases.json': JSON.stringify(index) }
    const handler = createHandler({
      origin: {
        url: 'https://origin.test/',
        fetch: async (input) => {
          const text = origin[input.pathname.slice(1)]
          asked.push(input.pathname.slice(1))
          return typeof text === 'string' ? new Response(text) : fetch(input)
        },
      },
      // The server has app1's live cargo only, under the name an earlier mariner-fe built it with
      cargo: async (file) => {
        loaded.push(file)
        if (file !== 'app1/cargo.js') throw new Error(`${file} is not bundled`)
        return { cargo: () => ({ from: 'server' }) }
      },
      releaseTtl: 0,
      overrides: true,
      warm: 'none',
    })
    const get = (url: string, headers: Record<string, string> = {}) =>
      handler(new Request(`http://localhost${url}`, { headers }))
    expect(await data(await get('/app1/cargo-data.js'))).toEqual({ from: 'server' })
    // The loader is asked for cargo.mjs (what a build writes) first, then cargo.js
    expect(loaded.filter((file) => file.startsWith('app1/')).slice(0, 2)).toEqual(['app1/cargo.mjs', 'app1/cargo.js'])
    expect(await data(await get('/app1/cargo-data.js', { 'Mariner-Release': 'app1@v1' }))).toBeNull()
    const inline = await get('/app2/navigator.js', { Cookie: 'mariner_seed=a' })
    expect(await inlineData(inline)).toBeNull()
    expect(inline.headers.get('cache-control')).toBe('no-store')
    await get('/app2/navigator.js', { Cookie: 'mariner_seed=b' })
    expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
      expect.stringMatching(
        /^\[mariner\] app1 has runtime cargo, but this server has no _releases\/app1\/v1\/cargo\.mjs/,
      ),
      expect.stringMatching(/^\[mariner\] app2 has inline cargo, but this server has no /),
    ])
    expect((await get('/app1/chunk-Ab12.js')).headers.get('cache-control')).toBe(CACHE_IMMUTABLE)
    expect(asked.some((file) => /cargo\.m?js$/.test(file))).toBe(false)
    expect(() => createHandler({ dist: 'dist', origin: 'https://origin.test/' })).toThrow(
      'Give the handler one of dist, files and origin',
    )
  })

  it('takes canaries from its options in place of the dir`s canary.json', async () => {
    const none = handlerOf({ canary: { app2: null } })
    const response = await none.get('/app2/navigator.js')
    expect(response.headers.get('set-cookie')).toBeNull()
    expect((await inlineData(response)).from).toBe('app2 live')
    const all = handlerOf({ canary: { app1: { release: 'v1', share: 100 } } })
    const app1 = await all.get('/app1/navigator.js', { Cookie: 'mariner_seed=x' })
    expect(await app1.text()).toBe('export const navigator = "app1 v1"\n')
  })

  it('leaves CORS to something in front with cors: false', async () => {
    const { get } = handlerOf({ cors: false })
    const response = await get('/app1/navigator.js', { Origin: 'https://host.test' })
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(response.headers.get('vary')).toBe('Cookie, Mariner-Release')
    expect((await get('/app1/navigator.js', { Origin: 'https://host.test' }, { method: 'OPTIONS' })).status).toBe(405)
  })

  it('needs files, or the disk part, and answers no preview pages without the preview part', async () => {
    expect(() => createHandler({ dist: 'dist' })).toThrow(/createMarinerHandler/)
    const { get } = handlerOf({ preview: true })
    expect((await get('/_preview/')).status).toBe(404)
  })

  it('answers 500 when a file cannot be read, and goes on', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const files = bundledFiles(table(DIST))
    const failing: MarinerFiles = {
      ...files,
      read: async (file) => {
        if (file === 'app1/chunk-Ab12.js') throw new Error('storage down')
        return files.read(file)
      },
    }
    const { get } = handlerOf({}, failing)
    expect((await get('/app1/chunk-Ab12.js')).status).toBe(500)
    expect(error).toHaveBeenCalledOnce()
    expect((await get('/app1/navigator.js')).status).toBe(200)
    // A client that went away: the same 500 (to no one), no line
    const left = new AbortController()
    left.abort()
    expect((await get('/app1/chunk-Ab12.js', {}, { signal: left.signal })).status).toBe(500)
    expect(error).toHaveBeenCalledOnce()
  })
})

describe('createHandler under a cache in front (the cached context)', () => {
  const keyed: MarinerCacheKey = {
    cookies: ['mariner_release', 'mariner_seed'],
    headers: ['mariner-release'],
    query: ['mariner', 'mariner_seed'],
  }

  it('leaves Cache-Control and Vary to the cache when it keys all the choice reads', async () => {
    const { handler, runs } = handlerOf({ overrides: true })
    const response = await handler(new Request('http://localhost/app1/cargo-data.js'), { cached: keyed })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBeNull()
    expect(response.headers.get('vary')).toBeNull()
    expect(runs).toEqual(['app1 live'])
  })

  it('answers no-store (and says so once) when the cache leaves something the choice reads unkeyed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { handler } = handlerOf({ overrides: true })
    const cached: MarinerCacheKey = { cookies: ['session'], headers: [], query: [] }
    for (let i = 0; i < 2; i++) {
      const response = await handler(new Request('http://localhost/app1/cargo-data.js'), { cached })
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('vary')).toBe('Cookie, Mariner-Release')
    }
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0][0]).toContain('the mariner-release header, the mariner_release cookie')
  })

  it('needs nothing keyed for a choice nothing makes (overrides off, no canary)', async () => {
    const { handler } = handlerOf()
    const cached: MarinerCacheKey = { cookies: [], headers: [], query: [] }
    const response = await handler(new Request('http://localhost/app1/cargo-data.js'), { cached })
    expect(response.headers.get('cache-control')).toBeNull()
  })

  it('never lets a cache keep a failed run, or a response that draws a canary seed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const failing = createHandler({
      files: bundledFiles(table(DIST)),
      cargo: async () => ({
        cargo: () => {
          throw new Error('down')
        },
      }),
    })
    const failed = await failing(new Request('http://localhost/app1/cargo-data.js'), { cached: keyed })
    expect(await failed.text()).toBe('export default null;\n')
    expect(failed.headers.get('cache-control')).toBe('no-store')

    const { handler } = handlerOf()
    const drawn = await handler(new Request('http://localhost/app2/navigator.js'), { cached: keyed })
    expect(drawn.headers.get('set-cookie')).toMatch(/^mariner_seed=/)
    expect(drawn.headers.get('cache-control')).toBe('no-store')
    const seeded = await handler(
      new Request('http://localhost/app2/navigator.js', { headers: { Cookie: 'mariner_seed=a' } }),
      {
        cached: keyed,
      },
    )
    expect(seeded.headers.get('cache-control')).toBeNull()
    expect(seeded.headers.get('set-cookie')).toBeNull()
  })

  it('answers no 304 itself, sends `*` unless the cache keys Origin, and says a revalidated file is never cached', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { handler } = handlerOf()
    const first = await handler(new Request('http://localhost/app1/navigator.js'))
    const again = await handler(
      new Request('http://localhost/app1/navigator.js', {
        headers: { 'If-None-Match': first.headers.get('etag')!, Origin: 'https://host.test' },
      }),
      { cached: keyed },
    )
    expect(again.status).toBe(200)
    expect(again.headers.get('access-control-allow-origin')).toBe('*')
    expect(again.headers.get('vary')).toBe('Cookie, Mariner-Release')
    const byOrigin = await handler(
      new Request('http://localhost/app1/navigator.js', { headers: { Origin: 'https://host.test' } }),
      { cached: { ...keyed, headers: ['origin'] } },
    )
    expect(byOrigin.headers.get('access-control-allow-origin')).toBe('https://host.test')
    expect(byOrigin.headers.get('vary')).toBe('Origin, Cookie, Mariner-Release')
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0][0]).toBe(
      '[mariner] /app1/navigator.js: a cache rule applies, but every load revalidates it (no-cache): nothing is cached',
    )
  })
})

describe('createHandler: the render endpoint (server rendering, experimental)', () => {
  const ssr = { server: 'server-Ss11Ss11.mjs', css: ['style-Cc22Cc22.css'] }
  const v2 = manifest('app1', 'runtime', {
    entry: 'navigator-1111aaaa.js',
    files: ['navigator-1111aaaa.js', 'style-Cc22Cc22.css', 'server-Ss11Ss11.mjs'],
    ssr,
  })
  /** app1 v2 built with `ssr: true` (runtime cargo); app2 (inline cargo) without */
  const RENDER_DIST: Record<string, string | null> = {
    ...DIST,
    'app1/mariner-manifest.json': JSON.stringify({
      ...v2,
      entry: 'navigator.js',
      files: ['style-Cc22Cc22.css', 'server-Ss11Ss11.mjs'],
      release: { id: 'v2', at: '2026-12-02T00:00:00.000Z' },
    }),
    'app1/navigator-1111aaaa.js': 'export const navigator = "app1 v2"\n',
    'app1/server-Ss11Ss11.mjs': 'export const navigator = { render() {} }\n',
    'app1/style-Cc22Cc22.css': '.a{}',
    '_releases/app1/v2/release.json': JSON.stringify({
      version: 1,
      app: 'app1',
      id: 'v2',
      at: '2026-12-02T00:00:00.000Z',
      cargo: true,
      manifest: v2,
    }),
  }
  const imported: string[] = []
  const serverModules = async (file: string) => {
    imported.push(file)
    if (file !== 'app1/server-Ss11Ss11.mjs') throw new Error(`${file} is not bundled`)
    return {
      navigator: {
        render: async (props: Record<string, unknown>, context: { id?: string }) => ({
          html: `<p>${String(props.name)} ${JSON.stringify(renderScope()?.cargo?.app1 ?? null)} #${context.id}</p>`,
        }),
      },
    }
  }
  const renderHandler = (options: Partial<MarinerHandlerOptions> = {}) =>
    handlerOf({ render: true, serverModules, ...options }, bundledFiles(table(RENDER_DIST)))
  const post = (
    handler: ReturnType<typeof handlerOf>['handler'],
    body: unknown,
    headers: Record<string, string> = {},
    url = 'http://localhost/_mariner/render',
  ) =>
    handler(
      new Request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    )
  const two = {
    islands: [
      { app: 'app1', props: { name: 'a' }, id: 'i1' },
      { app: 'app1', props: { name: 'b' }, id: 'i2' },
    ],
  }

  afterEach(() => {
    imported.length = 0
  })

  it("renders a page view's islands: JSON in and out, one cargo run from the handler's own caches", async () => {
    const { handler, get, runs, loads } = renderHandler()
    const response = await post(handler, { ...two, request: { url: 'https://shop.test/p', headers: {} } })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    // Runtime cargo: the page is per request; the endpoint is server to server, no CORS
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    const result = await response.json()
    expect(result.islands).toEqual([
      {
        app: 'app1',
        id: 'i1',
        html: '<p>a {"from":"app1 live"} #i1</p>',
        attributes: { src: '/app1/navigator-1111aaaa.js', ssr: '' },
        release: 'v2',
        ms: expect.any(Number),
      },
      expect.objectContaining({ id: 'i2', html: '<p>b {"from":"app1 live"} #i2</p>' }),
    ])
    expect(result.head).toContain('<link rel="stylesheet" href="/app1/style-Cc22Cc22.css" data-mariner-css="app1">')
    expect(result.head).toContain('data-mariner="cargo" data-app="app1">{"from":"app1 live"}</script>')
    expect(result.cookies).toEqual([])
    expect(typeof result.context).toBe('string')
    expect(runs).toEqual(['app1 live'])
    expect(imported).toEqual(['app1/server-Ss11Ss11.mjs'])

    // The cargo module the render imported is the one cargo-data.js runs: imported once for both
    expect((await get('/app1/cargo-data.js')).status).toBe(200)
    expect(runs).toEqual(['app1 live', 'app1 live'])
    expect(loads).toEqual(['app1/cargo.js'])

    // The next call of the page view, with its context: no second run, no head part again
    const again = await (await post(handler, { islands: [two.islands[0]], context: result.context })).json()
    expect(again.islands[0].html).toBe('<p>a {"from":"app1 live"} #i1</p>')
    expect(again.head).toBe('')
    expect(runs).toEqual(['app1 live', 'app1 live'])
  })

  it('streams the call as NDJSON when asked: the start line, the app line with its markup, then the end line', async () => {
    const { handler, runs } = renderHandler()
    const response = await post(handler, two, { Accept: 'application/x-ndjson' })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('no-store')
    const lines = (await response.text())
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(lines.map((line) => line.type)).toEqual(['start', 'app', 'end'])
    expect(lines.shift()).toEqual({
      type: 'start',
      head: '<link rel="stylesheet" href="/app1/style-Cc22Cc22.css" data-mariner-css="app1">\n<link rel="modulepreload" href="/app1/navigator-1111aaaa.js">',
    })
    expect(lines[0].head).not.toContain('stylesheet')
    expect(lines[0]).toMatchObject({
      app: 'app1',
      islands: [{ id: 'i1', html: '<p>a {"from":"app1 live"} #i1</p>' }, { id: 'i2' }],
    })
    expect(lines[0].markup).toContain(
      '<template data-mariner-island="i1" src="/app1/navigator-1111aaaa.js" ssr><p>a {"from":"app1 live"} #i1</p></template>',
    )
    expect(lines[0].markup.endsWith('<mariner-swap hidden></mariner-swap>')).toBe(true)
    expect(lines[1]).toMatchObject({ cacheControl: 'no-store', cookies: [], context: expect.any(String) })
    expect(runs).toEqual(['app1 live'])
    // Every island needs its id: 400 before any render
    const refused = await post(handler, { islands: [{ app: 'app1' }] }, { Accept: 'application/x-ndjson' })
    expect(refused.status).toBe(400)
  })

  it('answers under the root base, and 404 when it is off (any method)', async () => {
    const { handler } = renderHandler({ rootBase: 'mfe' })
    expect((await post(handler, two, {}, 'http://localhost/mfe/_mariner/render')).status).toBe(200)
    // Outside the root base it is no endpoint: a POST the handler does not answer
    expect((await post(handler, two)).status).toBe(405)
    const off = handlerOf({ serverModules }, bundledFiles(table(RENDER_DIST)))
    const refused = await post(off.handler, two)
    expect(refused.status).toBe(404)
    expect(refused.headers.get('access-control-allow-origin')).toBeNull()
    expect((await off.get('/_mariner/render')).status).toBe(404)
  })

  it('answers 405 with Allow: POST for any other method, preflights included (no CORS: no page calls it)', async () => {
    const { get } = renderHandler()
    for (const method of ['GET', 'HEAD', 'PUT', 'OPTIONS']) {
      const response = await get('/_mariner/render', { Origin: 'https://page.test' }, { method })
      expect(response.status, method).toBe(405)
      expect(response.headers.get('allow'), method).toBe('POST')
      expect(response.headers.get('access-control-allow-origin'), method).toBeNull()
    }
  })

  it('with a secret: 401 unless the caller sends Authorization: Bearer <secret>', async () => {
    const { handler, runs } = renderHandler({ render: { secret: 's3cret' } })
    for (const authorization of [undefined, 'Bearer nope', 'Basic s3cret', 'Bearer s3cret2', 'Bearer ']) {
      const response = await post(handler, two, authorization ? { Authorization: authorization } : {})
      expect(response.status, authorization).toBe(401)
      expect(response.headers.get('www-authenticate')).toBe('Bearer realm="mariner"')
      expect((await response.json()).error).toMatch(/Authorization: Bearer/)
    }
    expect(runs).toEqual([])
    expect((await post(handler, two, { Authorization: 'Bearer s3cret' })).status).toBe(200)
    expect((await post(handler, two, { Authorization: 'bearer s3cret' })).status).toBe(200)
  })

  it('refuses a body over 2 MiB (413), more than 64 islands, JSON that is not, and input it cannot take (400)', async () => {
    const { handler, runs } = renderHandler()
    const large = JSON.stringify({ islands: [{ app: 'app1', props: { text: 'x'.repeat(2 * 1024 * 1024) } }] })
    const tooLarge = await post(handler, large)
    expect(tooLarge.status).toBe(413)
    expect((await tooLarge.json()).error).toBe('the body is larger than 2097152 bytes')
    // A Content-Length over the limit: refused before a byte is read
    const stream = new ReadableStream<Uint8Array>({
      pull: () => {
        throw new Error('read')
      },
    })
    const declared = await handler(
      new Request('http://localhost/_mariner/render', {
        method: 'POST',
        headers: { 'Content-Length': String(3 * 1024 * 1024) },
        body: stream,
        duplex: 'half',
      } as RequestInit),
    )
    expect(declared.status).toBe(413)

    const many = await post(handler, { islands: Array.from({ length: 65 }, () => ({ app: 'app1' })) })
    expect(many.status).toBe(400)
    expect((await many.json()).error).toBe('islands: at most 64 in one call (65 given)')
    expect((await post(handler, { islands: Array.from({ length: 64 }, () => ({ app: 'app1' })) })).status).toBe(200)

    const broken = await post(handler, '{"islands": [')
    expect(broken.status).toBe(400)
    expect((await broken.json()).error).toMatch(/^the body is not JSON/)
    const empty = await handler(new Request('http://localhost/_mariner/render', { method: 'POST' }))
    expect(empty.status).toBe(400)
    for (const [input, error] of [
      [{ islands: 'app1' }, 'islands: an array of { app, props?, id? }'],
      [{ islands: [{ props: {} }] }, "islands[0]: { app, props?, id? } with the app's name"],
      [{ islands: [{ app: 'app1', props: [] }] }, 'islands[0].props: an object'],
      [
        { islands: [], context: 1 },
        "context: a string, or an array of strings (the tokens of the page view's earlier calls)",
      ],
    ] as const) {
      const response = await post(handler, input)
      expect(response.status).toBe(400)
      expect((await response.json()).error).toBe(error)
    }
    expect(runs).toEqual(['app1 live'])
  })

  it('an island of an app it cannot render says why (and keeps its fallback); the others render', async () => {
    const { handler } = renderHandler()
    const result = await (
      await post(handler, { islands: [{ app: 'app2' }, { app: 'nope' }, { app: 'app1', props: { name: 'c' } }] })
    ).json()
    expect(result.islands.map((one: { app: string; error?: string; html?: string }) => one.error ?? one.html)).toEqual([
      'app2 has no server module: build it with ssr: true',
      'nope is not in the dist dir',
      '<p>c {"from":"app1 live"} #undefined</p>',
    ])
  })

  it('warms before /ready says ready: the live and canary cargo imported (not run), the server modules; render: each ssr app rendered once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { handler, get, runs, loads } = renderHandler({ warm: 'modules' })
      const report = await handler.warmed
      expect(report).toMatchObject({ level: 'modules', cargo: 3, modules: 1, rendered: 0, failures: [] })
      // app1's live cargo, app2's live one and its canary's (v1): imported, none run; the server module imported
      expect([...loads].sort()).toEqual(['_releases/app2/v1/cargo.js', 'app1/cargo.js', 'app2/cargo.js'])
      expect(runs).toEqual([])
      expect(imported).toEqual(['app1/server-Ss11Ss11.mjs'])
      expect((await get('/_mariner/ready')).status).toBe(200)
      // The first request imports nothing more
      expect(await data(await get('/app1/cargo-data.js'))).toEqual({ from: 'app1 live' })
      expect(loads).toHaveLength(3)

      imported.length = 0
      const rendering = renderHandler({ warm: 'render' })
      expect(await rendering.handler.warmed).toMatchObject({ level: 'render', modules: 1, rendered: 1, failures: [] })
      // The render ran app1's cargo once
      expect(rendering.runs).toEqual(['app1 live'])
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('a module or cargo that fails is logged and left cold; warming still ends, /ready says ready', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const failing = async (file: string): Promise<ServerModule> => {
        imported.push(file)
        throw new Error('no such module')
      }
      const { handler, get } = renderHandler({ warm: 'render', serverModules: failing })
      const report = await handler.warmed
      expect(report.modules).toBe(0)
      expect(report.rendered).toBe(0)
      expect(report.failures).toEqual([{ app: 'app1', what: 'module', error: 'no such module' }])
      expect(warn).toHaveBeenCalledWith("[mariner] warming app1's module: no such module (left cold)")
      expect((await get('/_mariner/ready')).status).toBe(200)
    } finally {
      warn.mockRestore()
    }
  })

  it('needs the render part (createMarinerHandler gives it, the Nitro module does not), a server module loader and an origin', () => {
    const files = bundledFiles(table(RENDER_DIST))
    expect(() => createHandler({ files, render: true, serverModules })).toThrow(
      '[mariner] The render endpoint needs createMarinerHandler (mariner-fe/server)',
    )
    expect(() => createHandler({ files, render: true }, RENDER_PART)).toThrow(
      '[mariner] The render endpoint needs serverModules with files or origin',
    )
    expect(() =>
      createHandler({ files, render: { origin: 'https://cdn.example.com/mfe' }, serverModules }, RENDER_PART),
    ).toThrow('origin: an origin has no path')
    // Without the endpoint, neither is needed (the preview pages render nothing on the server then)
    expect(() => createHandler({ files })).not.toThrow()
  })

  it("takes a store's spec only with createMarinerHandler's part (or threads), a store object not with threads", () => {
    const files = bundledFiles(table(RENDER_DIST))
    expect(() =>
      createHandler({ files, render: true, serverModules, renderCache: { store: 'redis://cache:6379' } }, RENDER_PART),
    ).toThrow('[mariner] renderCache.store: a spec (a string) is made into a store by createMarinerRenderer')
    const made: string[] = []
    const handler = createHandler(
      { files, render: true, serverModules, renderCache: { store: 'fs:kept' } },
      {
        ...RENDER_PART,
        specStore: (spec) => {
          made.push(spec)
          return { getItem: async () => null, setItem: async () => {}, dispose: async () => {} }
        },
      },
    )
    expect(made).toEqual(['fs:kept'])
    handler.close()
    // Each thread makes its own store: from a spec, never a store object
    const onDisk = {
      ...RENDER_PART,
      disk: () => ({ files, cargo: async () => ({}), serverModules }),
      renderPool: async () => ({}) as never,
    }
    expect(() =>
      createHandler(
        {
          dist: 'dist',
          render: true,
          renderThreads: 2,
          renderCache: { store: { getItem: async () => null, setItem: async () => {} } },
        },
        onDisk,
      ),
    ).toThrow('[mariner] renderThreads takes renderCache.store as a spec (redis://…, fs:<dir>), not a store')
  })
})

describe('createHandler: health and readiness (experimental)', () => {
  /** A cargo loader that waits for `release()`: warming holds until then */
  const held = () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { modules } = cargoTable()
    const cargo = async (file: string) => {
      await gate
      if (!Object.hasOwn(modules, file)) throw new Error(`${file} is not bundled`)
      return modules[file]
    }
    return { cargo, release }
  }
  const probe = (handler: MarinerHandler, path: string, method = 'GET') =>
    handler(new Request(`http://localhost${path}`, { method, headers: { Origin: 'https://shop.test' } }))

  it('health: 200 whenever the process answers; ready: 503 warming, then 200, then 503 stopping', async () => {
    const { cargo, release } = held()
    const handler = createHandler({ files: bundledFiles(table(DIST)), cargo, rootBase: 'cdn', releaseTtl: 0 })
    const health = await probe(handler, '/cdn/_mariner/health')
    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ status: 'ok' })
    expect(health.headers.get('cache-control')).toBe('no-store')
    expect(health.headers.get('content-type')).toBe('application/json; charset=utf-8')
    // No CORS: a probe is no browser's
    expect(health.headers.get('access-control-allow-origin')).toBeNull()

    const warming = await probe(handler, '/cdn/_mariner/ready')
    expect(warming.status).toBe(503)
    expect(await warming.json()).toEqual({ status: 'warming' })
    expect(warming.headers.get('retry-after')).toBe('1')
    expect(warming.headers.get('cache-control')).toBe('no-store')
    // Asking does no work: still warming, the cargo still held
    expect((await probe(handler, '/cdn/_mariner/ready')).status).toBe(503)

    release()
    expect((await handler.warmed).cargo).toBe(3)
    const ready = await probe(handler, '/cdn/_mariner/ready')
    expect(ready.status).toBe(200)
    expect(await ready.json()).toEqual({ status: 'ready' })
    expect(ready.headers.get('retry-after')).toBeNull()

    handler.stopping()
    const stopping = await probe(handler, '/cdn/_mariner/ready')
    expect(stopping.status).toBe(503)
    expect(await stopping.json()).toEqual({ status: 'stopping' })
    expect(stopping.headers.get('retry-after')).toBe('1')
    expect((await probe(handler, '/cdn/_mariner/health')).status).toBe(200)
  })

  it('HEAD has no body; another method is 405 with Allow: GET, HEAD; only the exact paths', async () => {
    const handler = createHandler({ files: bundledFiles(table(DIST)), cargo: held().cargo, warm: 'none' })
    const head = await probe(handler, '/_mariner/ready', 'HEAD')
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    for (const path of ['/_mariner/health', '/_mariner/ready']) {
      for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
        const refused = await probe(handler, path, method)
        expect(refused.status).toBe(405)
        expect(refused.headers.get('allow')).toBe('GET, HEAD')
        expect(refused.headers.get('cache-control')).toBe('no-store')
      }
    }
    expect((await probe(handler, '/_mariner/ready/')).status).toBe(404)
    expect((await probe(handler, '/_mariner/healthz')).status).toBe(404)
  })

  it('none: ready at once; a dist dir it cannot read: noted, ready anyway', async () => {
    const none = createHandler({ files: bundledFiles(table(DIST)), cargo: held().cargo, warm: 'none' })
    expect((await probe(none, '/_mariner/ready')).status).toBe(200)
    expect(await none.warmed).toEqual({ level: 'none', ms: 0, cargo: 0, modules: 0, rendered: 0, failures: [] })

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const broken: MarinerFiles = {
        read: () => Promise.reject(new Error('disk gone')),
        stat: () => Promise.reject(new Error('disk gone')),
        list: () => Promise.reject(new Error('disk gone')),
      }
      const handler = createHandler({ files: broken, cargo: held().cargo })
      expect((await handler.warmed).failures).toEqual([{ app: '', what: 'state', error: 'disk gone' }])
      expect((await probe(handler, '/_mariner/ready')).status).toBe(200)
      expect(warn).toHaveBeenCalledWith('[mariner] warming the dist dir: disk gone (left cold)')
    } finally {
      warn.mockRestore()
    }
    expect(() => createHandler({ files: bundledFiles(table(DIST)), warm: 'all' as 'none' })).toThrow(
      'warm is one of none, modules, render, not all',
    )
  })

  it('answers before the proxy: the site never sees a probe', async () => {
    const site = vi.fn(async () => new Response('site'))
    const handler = createHandler(
      {
        files: bundledFiles(table(DIST)),
        cargo: held().cargo,
        rootBase: 'mfe',
        warm: 'none',
        serverModules: () => Promise.reject(new Error('none')),
        proxy: { origin: 'http://site.test', fetch: site },
      },
      { ...RENDER_PART, proxy: () => import('../proxy/handler-part') },
    )
    expect(await (await probe(handler, '/mfe/_mariner/health')).json()).toEqual({ status: 'ok' })
    expect(await (await probe(handler, '/mfe/_mariner/ready')).json()).toEqual({ status: 'ready' })
    expect(site).not.toHaveBeenCalled()
    // The site's own /health is the site's
    expect(await (await probe(handler, '/health')).text()).toBe('site')
  })

  it("asks the site with the runtime's client unless the proxy's options name a fetch", async () => {
    const options = {
      files: bundledFiles(table(DIST)),
      cargo: held().cargo,
      rootBase: 'mfe',
      warm: 'none' as const,
      serverModules: () => Promise.reject(new Error('none')),
    }
    const client = vi.fn(async (request: Request) => new Response(`client ${new URL(request.url).pathname}`))
    const originFetch = vi.fn(async () => client)
    const parts = { ...RENDER_PART, proxy: () => import('../proxy/handler-part'), originFetch }
    const viaClient = createHandler({ ...options, proxy: 'http://site.test' }, parts)
    expect(await (await probe(viaClient, '/a')).text()).toBe('client /a')
    expect(await (await probe(viaClient, '/b')).text()).toBe('client /b')
    expect(originFetch).toHaveBeenCalledOnce()

    // The options' fetch wins: the client is never loaded
    const site = vi.fn(async () => new Response('site'))
    originFetch.mockClear()
    const viaOption = createHandler({ ...options, proxy: { origin: 'http://site.test', fetch: site } }, parts)
    expect(await (await probe(viaOption, '/a')).text()).toBe('site')
    expect(originFetch).not.toHaveBeenCalled()

    // None where the runtime has no client of its own: the global fetch
    const global = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('global'))
    try {
      const viaGlobal = createHandler(
        { ...options, proxy: 'http://site.test' },
        { ...parts, originFetch: async () => undefined },
      )
      expect(await (await probe(viaGlobal, '/a')).text()).toBe('global')
    } finally {
      global.mockRestore()
    }
  })

  it("names its site for a server's WebSockets (toNodeUpgrade): its origin, socket and paths", () => {
    const options = {
      files: bundledFiles(table(DIST)),
      cargo: held().cargo,
      rootBase: 'mfe',
      warm: 'none' as const,
      serverModules: () => Promise.reject(new Error('none')),
    }
    const parts = { ...RENDER_PART, proxy: () => import('../proxy/handler-part') }
    const site = createHandler({ ...options, proxy: 'http://site.test:8000' }, parts)[SITE]!
    expect(site.origin).toBe('http://site.test:8000')
    expect(site.socket).toBeUndefined()
    expect(site.forSite('http://mariner.test/live')).toBe(true)
    expect(site.forSite('http://mariner.test/mfe')).toBe(false)
    expect(site.forSite('http://mariner.test/mfe/app1/navigator.js')).toBe(false)
    expect(site.forSite('http://mariner.test/mfe%2Fapp1')).toBe(false)
    expect(site.forSite('http://mariner.test/mfe-other/live')).toBe(true)
    // A path that does not decode is the site's, as its requests are
    expect(site.forSite('http://mariner.test/%E0')).toBe(true)

    const onSocket = createHandler({ ...options, proxy: 'unix:/run/site.sock' }, parts)[SITE]!
    expect(onSocket).toMatchObject({ origin: 'unix:/run/site.sock', socket: '/run/site.sock' })
    // A handler in front of no site has none
    expect(createHandler(options, parts)[SITE]).toBeUndefined()
  })
})
