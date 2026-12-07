import { describe, it, expect, vi, afterEach } from 'vitest'
import { CARGO_INLINE_LINE } from '../../constants'
import { contentTag } from '../utils/sha256'
import type { CargoModule } from './cargo-cache'
import { type BundledFile, bundledFiles, type MarinerFiles } from './files'
import { CACHE_IMMUTABLE, createHandler, type MarinerCacheKey, type MarinerHandlerOptions } from './handler'
import { createNamesOnlyImportMapScript } from '../import-map/scripts'
import { hasOverlay } from '../import-map/overlay'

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

const handlerOf = (options: Partial<MarinerHandlerOptions> = {}, files: MarinerFiles = bundledFiles(table(DIST))) => {
  const { runs, modules } = cargoTable()
  const loads: string[] = []
  const handler = createHandler({
    files,
    cargo: async (file) => {
      loads.push(file)
      if (!Object.hasOwn(modules, file)) throw new Error(`${file} is not bundled`)
      return modules[file]
    },
    releaseTtl: 0,
    ...options,
  })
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

  it('notes the beacons the releases the request runs define (their literal initial, their actions)', async () => {
    const defining = (actions: string[]) => ({
      lighthouse: {
        defines: [{ key: 'cart', owners: ['app1'], actions, literal: true, initial: [] }],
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

  it('with an origin: reads the dir over fetch, never a cargo.js; a cargo the server lacks is null, said once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const asked: string[] = []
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
      // The server has app1's live cargo only
      cargo: async (file) => {
        if (file !== 'app1/cargo.js') throw new Error(`${file} is not bundled`)
        return { cargo: () => ({ from: 'server' }) }
      },
      releaseTtl: 0,
      overrides: true,
    })
    const get = (url: string, headers: Record<string, string> = {}) =>
      handler(new Request(`http://localhost${url}`, { headers }))
    expect(await data(await get('/app1/cargo-data.js'))).toEqual({ from: 'server' })
    expect(await data(await get('/app1/cargo-data.js', { 'Mariner-Release': 'app1@v1' }))).toBeNull()
    const inline = await get('/app2/navigator.js', { Cookie: 'mariner_seed=a' })
    expect(await inlineData(inline)).toBeNull()
    expect(inline.headers.get('cache-control')).toBe('no-store')
    await get('/app2/navigator.js', { Cookie: 'mariner_seed=b' })
    expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
      expect.stringMatching(
        /^\[mariner\] app1 has runtime cargo, but this server has no _releases\/app1\/v1\/cargo\.js/,
      ),
      expect.stringMatching(/^\[mariner\] app2 has inline cargo, but this server has no /),
    ])
    expect((await get('/app1/chunk-Ab12.js')).headers.get('cache-control')).toBe(CACHE_IMMUTABLE)
    expect(asked.some((file) => file.endsWith('cargo.js'))).toBe(false)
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
