import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bundledFiles } from '../serve/files'
import { contentTag } from '../utils/sha256'
import { createMarinerRenderer } from './renderer'

// `createMarinerRenderer` over a dist dir on disk (Node's parts loaded on first use: the cargo and the server
// module imported from the files), and over `files` with the loaders

const manifest = (extra: Record<string, unknown>) => ({
  version: 1,
  name: 'shop',
  exports: ['navigator'],
  files: [],
  integrity: {},
  navigators: [],
  shared: {},
  links: 'pinned',
  cargo: 'runtime',
  ssr: { server: 'server-abcd1234.mjs', css: [] },
  ...extra,
})

/** A server module that renders its props and the page view's cargo, read from the render global */
const SERVER_MODULE = [
  'const scope = () => globalThis[Symbol.for("mariner.render")]?.scope?.()',
  'export const navigator = {',
  '  render: async (props) => ({ html: `<p>${props.name} ${JSON.stringify(scope()?.cargo?.shop ?? null)}</p>` }),',
  '}',
  '',
].join('\n')

describe('createMarinerRenderer', () => {
  let dist: string
  beforeAll(() => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-renderer-'))
    const app = path.join(dist, 'mfe', 'shop')
    const release = path.join(dist, 'mfe', '_releases', 'shop', 'v1')
    fs.mkdirSync(app, { recursive: true })
    fs.mkdirSync(release, { recursive: true })
    fs.writeFileSync(path.join(app, 'navigator.js'), 'export const navigator = {}\n')
    fs.writeFileSync(
      path.join(app, 'mariner-manifest.json'),
      JSON.stringify(manifest({ entry: 'navigator.js', release: { id: 'v1', at: '2026-12-01T00:00:00.000Z' } })),
    )
    fs.writeFileSync(path.join(app, 'navigator-ffff0000.js'), 'export const navigator = {}\n')
    fs.writeFileSync(path.join(app, 'cargo.js'), 'export const cargo = () => ({ on: "disk" })\n')
    fs.writeFileSync(path.join(app, 'server-abcd1234.mjs'), SERVER_MODULE)
    fs.writeFileSync(
      path.join(release, 'release.json'),
      JSON.stringify({
        version: 1,
        app: 'shop',
        id: 'v1',
        at: '2026-12-01T00:00:00.000Z',
        live: '2026-12-01T00:00:00.000Z',
        cargo: true,
        manifest: manifest({ entry: 'navigator-ffff0000.js', files: ['navigator-ffff0000.js'] }),
      }),
    )
  })
  afterAll(() => fs.rmSync(dist, { recursive: true, force: true }))

  it('renders from a dist dir on disk: the cargo and the server module imported from its files', async () => {
    const renderer = createMarinerRenderer({ dist, rootBase: 'mfe' })
    const result = await renderer.renderIslands({ islands: [{ app: 'shop', props: { name: 'Compass' } }] })
    expect(result.islands[0]).toMatchObject({
      app: 'shop',
      html: '<p>Compass {"on":"disk"}</p>',
      attributes: { src: '/mfe/shop/navigator-ffff0000.js', ssr: '' },
      release: 'v1',
    })
    expect(result.head).toBe(
      '<script type="application/json" data-mariner="cargo" data-app="shop">{"on":"disk"}</script>',
    )
    expect(result.cacheControl).toBe('no-store')
    renderer.close()
  })

  it("matchRoutes: which apps have a page at a URL, of the visitor's releases, without rendering", async () => {
    const helm = { tables: [{ kind: 'defineRoutes', file: 'navigator.js', routes: { product: '/shop/:id' } }] }
    const release = path.join(dist, 'mfe', '_releases', 'shop', 'v1', 'release.json')
    const record = JSON.parse(fs.readFileSync(release, 'utf8')) as { manifest: Record<string, unknown> }
    fs.writeFileSync(release, JSON.stringify({ ...record, manifest: { ...record.manifest, helm } }))
    const renderer = createMarinerRenderer({ dist, rootBase: 'mfe', origin: 'https://cdn.test' })
    const match = {
      app: 'shop',
      name: 'product',
      pattern: '/shop/:id',
      params: { id: '42' },
      release: 'v1',
      src: 'https://cdn.test/mfe/shop/navigator-ffff0000.js',
    }
    expect(await renderer.matchRoutes('/shop/42')).toEqual({
      matches: [match],
      unread: [],
      head: `<link rel="modulepreload" href="${match.src}">`,
      cookies: [],
    })
    expect(
      (
        await renderer.matchRoutes(new URL('https://shop.test/docs/shop/42'), {
          base: '/docs',
          origin: 'https://b.test',
        })
      ).matches,
    ).toEqual([{ ...match, src: 'https://b.test/mfe/shop/navigator-ffff0000.js' }])
    expect((await renderer.matchRoutes('/nowhere')).matches).toEqual([])
    await expect(renderer.matchRoutes('shop')).rejects.toThrow(TypeError)
    renderer.close()
    fs.writeFileSync(release, JSON.stringify(record))
  })

  it('renders over files with the loaders it is given, and needs a server module loader with them', async () => {
    const text = (value: string) => ({
      size: value.length,
      etag: contentTag(value),
      load: async () => ({ default: value }),
    })
    const files = bundledFiles({
      'shop/navigator.js': text('export {}'),
      'shop/mariner-manifest.json': text(JSON.stringify(manifest({ entry: 'navigator.js', cargo: 'build' }))),
      'shop/server-abcd1234.mjs': text('bundled'),
    })
    expect(() => createMarinerRenderer({ files })).toThrow(/serverModules/)
    const renderer = createMarinerRenderer({
      files,
      serverModules: async () => ({ navigator: { render: async () => ({ html: '<p>bundled</p>' }) } }),
    })
    const result = await renderer.renderIslands({ islands: [{ app: 'shop' }] })
    expect(result.islands[0]).toMatchObject({
      html: '<p>bundled</p>',
      attributes: { src: '/shop/navigator.js', ssr: '' },
    })
    expect(result.cacheControl).toBe('no-cache')
  })
})

describe('createMarinerRenderer with a store shared between processes', () => {
  let dist: string
  let storeDir: string
  /** A server module naming the renderer it ran in (`globalThis.rendererName`) */
  const NAMING = [
    'export const navigator = {',
    '  render: async (props) => ({ html: `<p>${props.name} by ${globalThis.rendererName}</p>` }),',
    '}',
    '',
  ].join('\n')
  beforeAll(() => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-renderer-store-'))
    storeDir = path.join(dist, 'store')
    const app = path.join(dist, 'mfe', 'kept')
    fs.mkdirSync(app, { recursive: true })
    fs.writeFileSync(path.join(app, 'navigator.js'), 'export const navigator = {}\n')
    fs.writeFileSync(
      path.join(app, 'mariner-manifest.json'),
      JSON.stringify(
        manifest({
          name: 'kept',
          entry: 'navigator.js',
          cargo: null,
          ssr: { server: 'server-abcd1234.mjs', css: [], cache: { maxAge: 60 } },
        }),
      ),
    )
    fs.writeFileSync(path.join(app, 'server-abcd1234.mjs'), NAMING)
  })
  afterAll(() => {
    delete (globalThis as { rendererName?: string }).rendererName
    fs.rmSync(dist, { recursive: true, force: true })
  })

  it("takes a store's spec, made on first use: another renderer finds what one rendered", async () => {
    const spec = `fs:${storeDir}`
    const one = createMarinerRenderer({ dist, rootBase: 'mfe', cache: { store: spec } })
    const two = createMarinerRenderer({ dist, rootBase: 'mfe', cache: { store: spec } })
    const globals = globalThis as { rendererName?: string }
    globals.rendererName = 'one'
    const first = await one.renderIslands({ islands: [{ app: 'kept', props: { name: 'Compass' } }] })
    expect(first.islands[0]).toMatchObject({ html: '<p>Compass by one</p>' })
    expect(first.islands[0]!.cached).toBeUndefined()
    // The store's write is not waited for
    for (let i = 0; i < 50 && !fs.existsSync(path.join(storeDir, 'mariner')); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    globals.rendererName = 'two'
    const second = await two.renderIslands({ islands: [{ app: 'kept', props: { name: 'Compass' } }] })
    expect(second.islands[0]).toMatchObject({ html: '<p>Compass by one</p>', cached: true })
    expect(two.cacheStats()).toMatchObject({ hits: 1, store: { hits: 1 } })
    one.close()
    two.close()
  })

  it('refuses a store object with threads (each thread makes its own from a spec), and an empty spec', () => {
    const store = { getItem: async () => null, setItem: async () => {} }
    expect(() => createMarinerRenderer({ dist, rootBase: 'mfe', threads: 2, cache: { store } })).toThrow(
      "with threads takes a store's spec, not a store",
    )
    expect(() => createMarinerRenderer({ dist, rootBase: 'mfe', cache: { store: ' ' } })).toThrow(
      "createMarinerRenderer's cache",
    )
  })
})
