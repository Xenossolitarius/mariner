import { createStorage } from 'unstorage'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { forApp as helmForApp } from '../../helm/index'
import { formModule } from '../../helm/react-router-form.fixture'
import { forApp } from '../../lighthouse/index'
import type { AnyProps, RenderContext } from '../../navigator/types'
import { canaryBucket, SEED_COOKIE } from '../releases/choice'
import { signOverride } from '../releases/signing'
import type { CanaryConfig } from '../releases/types'
import { cacheStoreSpec, openCacheStore, type OpenedStore } from '../serve/cache-store'
import type { CargoModule } from '../serve/cargo-cache'
import { type BundledFile, bundledFiles } from '../serve/files'
import { redisServerBinary, startRedis, type RedisDouble } from '../serve/redis-double'
import { createStateCache, loadServeState } from '../serve/state'
import { base64url, contentTag } from '../utils/sha256'
import { decodeContext, decodeContexts } from './call'
import { cssLink, modulePreload, REDIRECTED, RENDER_TIMED_OUT, streamedMarkup } from './page'
import { renderScope, setRenderOrigin, type RenderGlobal } from './scope'
import {
  checkRenderInput,
  createRenderService,
  type RenderedIsland,
  type RenderIslandsInput,
  type RenderServiceOptions,
  type ServerModule,
} from './service'
import type { CacheStore } from './store'
import type { RenderStreamPart } from './stream'

// The render service alone (server rendering, experimental): a dist dir as a bundled table, its cargo and server
// modules from tables too. No file system, no Node

const manifest = (app: string, extra: Record<string, unknown> = {}) => ({
  version: 1,
  name: app,
  entry: 'navigator.js',
  exports: ['navigator'],
  files: [],
  integrity: {},
  navigators: [],
  shared: {},
  cargo: null,
  links: 'pinned',
  ...extra,
})
const record = (app: string, id: string, at: string, extra: Record<string, unknown>, cargo = true) =>
  JSON.stringify({ version: 1, app, id, at, live: at, ...(cargo && { cargo: true }), manifest: manifest(app, extra) })

const AT1 = '2026-12-01T00:00:00.000Z'
const AT2 = '2026-12-02T00:00:00.000Z'
const ssr = (server: string, css: string[] = []) => ({ ssr: { server, css } })

/**
 * shop: runtime cargo, live v2, v1 kept (each its own server module and CSS file); cart: inline cargo, live v1;
 * plain: no `ssr`; gone: `ssr`, its server module not in the dir; bare: `--no-release` (no records), build cargo.
 * shop's built cargo is `cargo.mjs` (what a build writes), cart's and gone's `cargo.js` (a dir mariner-fe 3.0.x built)
 */
const DIST: Record<string, string | null> = {
  'shop/navigator.js': 'export const navigator = "shop v2"\n',
  'shop/mariner-manifest.json': JSON.stringify(
    manifest('shop', { cargo: 'runtime', ...ssr('server-v2.mjs', ['style-v2.css']), release: { id: 'v2', at: AT2 } }),
  ),
  'shop/cargo.mjs': 'export const cargo = () => ({})\n',
  'shop/server-v1.mjs': 'server v1',
  'shop/server-v2.mjs': 'server v2',
  'shop/style-v1.css': 'p{}',
  'shop/style-v2.css': 'p{}',
  '_releases/shop/v1/release.json': record('shop', 'v1', AT1, {
    entry: 'navigator-aaaa1111.js',
    cargo: 'runtime',
    ...ssr('server-v1.mjs', ['style-v1.css']),
  }),
  '_releases/shop/v1/cargo.mjs': null,
  '_releases/shop/v2/release.json': record('shop', 'v2', AT2, {
    entry: 'navigator-bbbb2222.js',
    cargo: 'runtime',
    ...ssr('server-v2.mjs', ['style-v2.css']),
  }),
  'cart/navigator.js': 'export const navigator = "cart"\n',
  'cart/mariner-manifest.json': JSON.stringify(
    manifest('cart', { cargo: 'inline', ...ssr('server-c1.mjs'), release: { id: 'c1', at: AT1 } }),
  ),
  'cart/cargo.js': 'export const cargo = () => ({})\n',
  'cart/server-c1.mjs': 'server c1',
  '_releases/cart/c1/release.json': record('cart', 'c1', AT1, {
    entry: 'navigator-cccc3333.js',
    cargo: 'inline',
    ...ssr('server-c1.mjs'),
  }),
  'plain/navigator.js': 'export const navigator = "plain"\n',
  'plain/mariner-manifest.json': JSON.stringify(manifest('plain', { release: { id: 'p1', at: AT1 } })),
  '_releases/plain/p1/release.json': record('plain', 'p1', AT1, { entry: 'navigator-dddd4444.js' }, false),
  'gone/navigator.js': 'export const navigator = "gone"\n',
  'gone/mariner-manifest.json': JSON.stringify(
    manifest('gone', { cargo: 'runtime', ...ssr('server-g1.mjs'), release: { id: 'g1', at: AT1 } }),
  ),
  'gone/cargo.js': 'export const cargo = () => ({})\n',
  '_releases/gone/g1/release.json': record('gone', 'g1', AT1, {
    entry: 'navigator-eeee5555.js',
    cargo: 'runtime',
    ...ssr('server-g1.mjs'),
  }),
  'bare/navigator.js': 'export const navigator = "bare"\n',
  'bare/mariner-manifest.json': JSON.stringify(manifest('bare', { cargo: 'build', ...ssr('server-b1.mjs') })),
  'bare/server-b1.mjs': 'server b1',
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

/** A server module whose render says what it rendered with: its props, the page view's cargo, its release */
const serverModule = (app: string, release: string, render?: ServerModule['navigator']): ServerModule => ({
  navigator: render ?? {
    render: async (props: AnyProps, context: RenderContext) => ({
      html: `<p>${app} ${release} ${String(props.name)} ${JSON.stringify(renderScope()?.cargo?.[app] ?? null)}${context.id ? ` #${context.id}` : ''}</p>`,
    }),
  },
})

type Setup = {
  dist?: Record<string, string | null>
  modules?: Record<string, ServerModule | (() => Promise<ServerModule>)>
  canary?: Record<string, CanaryConfig | null>
  /** Cargo modules in place of the default ones */
  cargoModules?: Record<string, CargoModule>
} & Partial<Omit<RenderServiceOptions, 'files' | 'state' | 'cargo' | 'serverModules'>>

const serviceOf = ({
  dist = DIST,
  modules: extra = {},
  canary,
  cargoModules: ownCargo = {},
  ...options
}: Setup = {}) => {
  const runs: string[] = []
  const imports: string[] = []
  const cargo = (name: string): CargoModule => ({
    cargo: async () => {
      runs.push(name)
      return { from: name }
    },
  })
  const cargoModules: Record<string, CargoModule> = {
    'shop/cargo.mjs': cargo('shop live'),
    '_releases/shop/v1/cargo.mjs': cargo('shop v1'),
    'cart/cargo.js': cargo('cart live'),
    'gone/cargo.js': cargo('gone live'),
    ...ownCargo,
  }
  const modules: Record<string, ServerModule | (() => Promise<ServerModule>)> = {
    'shop/server-v1.mjs': serverModule('shop', 'v1'),
    'shop/server-v2.mjs': serverModule('shop', 'v2'),
    'cart/server-c1.mjs': serverModule('cart', 'c1'),
    'bare/server-b1.mjs': serverModule('bare', 'b1'),
    ...extra,
  }
  const files = bundledFiles(table(dist))
  const state = createStateCache(() => loadServeState(files, canary), 0)
  const service = createRenderService({
    files,
    state: state.get,
    cargo: async (file) => {
      if (!Object.hasOwn(cargoModules, file)) throw new Error(`${file} is not bundled`)
      return cargoModules[file]
    },
    serverModules: async (file) => {
      imports.push(file)
      const module = modules[file]
      if (!module) throw new Error(`${file} is not bundled`)
      return typeof module === 'function' ? module() : module
    },
    ...options,
  })
  return { service, runs, imports }
}

const islands = (...apps: string[]): RenderIslandsInput['islands'] =>
  apps.map((app, i) => ({ app, props: { name: `n${i}` }, id: `i${i}` }))

/** A seed on each side of a 50% canary of the app */
const seedFor = (app: string, side: 'canary' | 'live') => {
  for (let i = 0; ; i++) {
    const seed = `seed-${i}`
    if (canaryBucket(seed, app) < 50 === (side === 'canary')) return seed
  }
}

afterEach(() => setRenderOrigin(undefined))

describe('the render service (server rendering, experimental)', () => {
  it("renders an app's islands with its live release: the HTML, the pinned src, the head part, once per app", async () => {
    const { service, runs } = serviceOf()
    const result = await service.renderIslands({ islands: islands('shop', 'shop') })
    expect(result.islands).toEqual([
      {
        app: 'shop',
        id: 'i0',
        html: '<p>shop v2 n0 {"from":"shop live"} #i0</p>',
        attributes: { src: '/shop/navigator-bbbb2222.js', ssr: '' },
        release: 'v2',
        ms: expect.any(Number),
      },
      {
        app: 'shop',
        id: 'i1',
        html: '<p>shop v2 n1 {"from":"shop live"} #i1</p>',
        attributes: { src: '/shop/navigator-bbbb2222.js', ssr: '' },
        release: 'v2',
        ms: expect.any(Number),
      },
    ])
    // One cargo run for the page view, embedded once with the app's CSS file
    expect(runs).toEqual(['shop live'])
    expect(result.head).toBe(
      [
        '<link rel="stylesheet" href="/shop/style-v2.css" data-mariner-css="shop">',
        '<script type="application/json" data-mariner="cargo" data-app="shop">{"from":"shop live"}</script>',
      ].join('\n'),
    )
    // Runtime cargo: the page is the request's
    expect(result.cacheControl).toBe('no-store')
    expect(result.cookies).toEqual([])
  })

  it("pins an inline app's src with ?mariner_cargo=page (its module runs no cargo), never a runtime app's", async () => {
    const { service, runs } = serviceOf()
    const result = await service.renderIslands({ islands: islands('cart', 'shop') })
    expect(result.islands.map((island) => island.attributes.src)).toEqual([
      '/cart/navigator-cccc3333.js?mariner_cargo=page',
      '/shop/navigator-bbbb2222.js',
    ])
    expect(runs.toSorted()).toEqual(['cart live', 'shop live'])
    expect(result.head).toContain('data-app="cart">{"from":"cart live"}</script>')
  })

  it('renders an app with no release records (--no-release) from its live manifest, no-cache with build cargo', async () => {
    const { service, runs } = serviceOf()
    const result = await service.renderIslands({ islands: islands('bare') })
    expect(result.islands[0]).toMatchObject({
      html: '<p>bare b1 n0 null #i0</p>',
      attributes: { src: '/bare/navigator.js', ssr: '' },
    })
    expect(result.islands[0].release).toBeUndefined()
    expect(runs).toEqual([])
    expect(result.head).toBe('')
    expect(result.cacheControl).toBe('no-cache')
    // The context keeps it for the next call
    const next = await service.renderIslands({ islands: islands('bare'), context: result.context })
    expect(next.islands[0].attributes.src).toBe('/bare/navigator.js')
  })

  it('chooses a canary by the seed cookie, draws a seed when there is none and returns its cookie', async () => {
    const canary = { shop: { release: 'v1', share: 50 } }
    const { service, runs } = serviceOf({ canary })
    const onCanary = await service.renderIslands({
      islands: islands('shop'),
      request: { headers: { cookie: `${SEED_COOKIE}=${seedFor('shop', 'canary')}` } },
    })
    expect(onCanary.islands[0]).toMatchObject({
      release: 'v1',
      html: '<p>shop v1 n0 {"from":"shop v1"} #i0</p>',
      attributes: { src: '/shop/navigator-aaaa1111.js', ssr: '' },
    })
    expect(onCanary.head).toContain('href="/shop/style-v1.css"')
    expect(onCanary.cookies).toEqual([])
    const onLive = await service.renderIslands({
      islands: islands('shop'),
      request: { headers: { cookie: [`a=1`, `${SEED_COOKIE}=${seedFor('shop', 'live')}`] } },
    })
    expect(onLive.islands[0].release).toBe('v2')
    expect(runs).toEqual(['shop v1', 'shop live'])

    const drawn = await service.renderIslands({
      islands: islands('shop'),
      request: { url: 'https://shop.example.com/', headers: {} },
    })
    expect(drawn.cookies).toHaveLength(1)
    expect(drawn.cookies[0]).toMatch(
      new RegExp(`^${SEED_COOKIE}=[\\w-]+; Max-Age=2592000; Path=/; SameSite=Lax; HttpOnly; Secure$`),
    )
    expect(drawn.cacheControl).toBe('no-store')
    // The drawn seed decided the side
    const seed = /=([\w-]+);/.exec(drawn.cookies[0])![1]
    expect(drawn.islands[0].release).toBe(canaryBucket(seed, 'shop') < 50 ? 'v1' : 'v2')
  })

  it('takes an override (header, cookie) only with overrides on, and only signed values with a secret', async () => {
    const header = { 'mariner-release': 'shop@v1' }
    const off = serviceOf()
    expect(
      (await off.service.renderIslands({ islands: islands('shop'), request: { headers: header } })).islands[0],
    ).toMatchObject({ release: 'v2' })

    const on = serviceOf({ overrides: true })
    const byHeader = await on.service.renderIslands({ islands: islands('shop'), request: { headers: header } })
    expect(byHeader.islands[0]).toMatchObject({ release: 'v1', html: '<p>shop v1 n0 {"from":"shop v1"} #i0</p>' })
    expect(byHeader.cacheControl).toBe('no-store')
    const byCookie = await on.service.renderIslands({
      islands: islands('shop'),
      request: { headers: { Cookie: 'mariner_release=shop@v1' } },
    })
    expect(byCookie.islands[0].release).toBe('v1')

    const signed = serviceOf({ overrides: true, overrideSecret: 'secret' })
    const plain = await signed.service.renderIslands({ islands: islands('shop'), request: { headers: header } })
    expect(plain.islands[0].release).toBe('v2')
    const value = signOverride('secret', 'shop', 'v1', Math.floor(Date.now() / 1000) + 3600)
    const good = await signed.service.renderIslands({
      islands: islands('shop'),
      request: { headers: { 'mariner-release': `shop@${value}` } },
    })
    expect(good.islands[0].release).toBe('v1')
  })

  it("carries a page view's releases and cargo in its context: no second run, the head part once per app", async () => {
    const canary = { shop: { release: 'v1', share: 50 } }
    const { service, runs } = serviceOf({ canary })
    const first = await service.renderIslands({
      islands: islands('shop'),
      request: { headers: { cookie: `${SEED_COOKIE}=${seedFor('shop', 'canary')}` } },
    })
    expect(first.islands[0].release).toBe('v1')
    // The next call of the page view: another seed (or none) changes nothing for shop; cart is new
    const second = await service.renderIslands({
      islands: islands('shop', 'cart'),
      request: { headers: { cookie: `${SEED_COOKIE}=${seedFor('shop', 'live')}` } },
      context: first.context,
    })
    expect(second.islands.map((island) => island.release)).toEqual(['v1', 'c1'])
    expect(second.islands[0].html).toBe('<p>shop v1 n0 {"from":"shop v1"} #i0</p>')
    expect(runs).toEqual(['shop v1', 'cart live'])
    expect(second.head).not.toContain('data-app="shop"')
    expect(second.head).not.toContain('style-v1.css')
    expect(second.head).toContain('data-app="cart"')
    expect(second.cacheControl).toBe('no-store')

    // A seed the first call drew goes with the context: no second cookie, the same side
    const drawn = await service.renderIslands({ islands: islands('shop') })
    expect(drawn.cookies).toHaveLength(1)
    const again = await service.renderIslands({ islands: islands('cart'), context: drawn.context })
    expect(again.cookies).toEqual([])
    const third = await service.renderIslands({ islands: islands('shop'), context: again.context })
    expect(third.islands[0].release).toBe(drawn.islands[0].release)
    expect(third.head).toBe('')
  })

  it('makes no context token for a call no other call follows (context: false), the rest the same', async () => {
    const { service } = serviceOf()
    const input = { islands: islands('shop', 'cart') }
    const usual = await service.renderIslands(input)
    const alone = await service.renderIslands(input, { context: false })
    expect(decodeContext(usual.context)?.apps).toEqual(['shop', 'cart'])
    expect(alone.context).toBe('')
    expect({ ...alone, context: usual.context }).toEqual(usual)
    // A plain property, as JSON.stringify's fast path takes it
    expect(Object.getOwnPropertyDescriptor(usual, 'context')).toHaveProperty('value')
  })

  it('chooses again for a release the context names that the dir no longer has, and ignores a bad token', async () => {
    const { service } = serviceOf()
    const stale = base64url(
      new TextEncoder().encode(JSON.stringify({ v: 1, releases: { shop: 'v0' }, cargo: { shop: 1 }, apps: ['shop'] })),
    )
    const result = await service.renderIslands({ islands: islands('shop'), context: stale })
    expect(result.islands[0]).toMatchObject({ release: 'v2', html: '<p>shop v2 n0 {"from":"shop live"} #i0</p>' })
    expect(result.head).toContain('data-app="shop"')
    for (const context of ['not a token', base64url(new TextEncoder().encode('{"v":2}')), '']) {
      const fresh = await service.renderIslands({ islands: islands('shop'), context })
      expect(fresh.islands[0].release).toBe('v2')
    }
  })

  it('keeps the src pinned and the cargo embedded for an island whose render fails; the others render', async () => {
    const failing = serverModule('shop', 'v2', {
      render: async (props: AnyProps) => {
        if (props.name === 'n0') throw new Error('shop broke')
        return { html: '<p>fine</p>', head: '<meta name="shop">' }
      },
    })
    const { service } = serviceOf({ modules: { 'shop/server-v2.mjs': failing } })
    const result = await service.renderIslands({ islands: islands('shop', 'shop') })
    expect(result.islands[0]).toEqual({
      app: 'shop',
      id: 'i0',
      attributes: { src: '/shop/navigator-bbbb2222.js' },
      release: 'v2',
      ms: expect.any(Number),
      error: 'shop broke',
    })
    expect(result.islands[1]).toMatchObject({ html: '<p>fine</p>', attributes: { ssr: '' } })
    expect(result.head).toContain('data-app="shop">{"from":"shop live"}')
    expect(result.head.endsWith('<meta name="shop">')).toBe(true)
  })

  it('ends a slow page view at its timeout: the islands not rendered say why, the call resolves', async () => {
    const slow = serverModule('shop', 'v2', { render: () => new Promise(() => {}) })
    const { service } = serviceOf({ modules: { 'shop/server-v2.mjs': slow }, timeout: 30 })
    const result = await service.renderIslands({ islands: islands('shop', 'bare') })
    expect(result.islands[0]).toMatchObject({ error: RENDER_TIMED_OUT(30), attributes: { src: expect.any(String) } })
    expect(result.islands[0].html).toBeUndefined()
    expect(result.islands[1].html).toBe('<p>bare b1 n1 null #i1</p>')
  })

  it('renders nothing for an app it cannot (unknown, no ssr, its server module not there): no attributes, no run', async () => {
    const { service, runs, imports } = serviceOf()
    const result = await service.renderIslands({ islands: islands('nope', 'plain', 'gone') })
    expect(result.islands.map(({ attributes, error, html }) => ({ attributes, error, html }))).toEqual([
      { attributes: {}, error: 'nope is not in the dist dir', html: undefined },
      { attributes: {}, error: 'plain has no server module: build it with ssr: true', html: undefined },
      { attributes: {}, error: "gone's server module server-g1.mjs is not in the dist dir", html: undefined },
    ])
    expect(runs).toEqual([])
    expect(imports).toEqual([])
    expect(result.head).toBe('')
    expect(result.cacheControl).toBe('no-cache')
  })

  it('imports each server module once, tries a failed import again, and says when a navigator has no render', async () => {
    let fail = true
    const { service, imports } = serviceOf({
      modules: {
        'shop/server-v2.mjs': async () => {
          if (fail) throw new Error('import failed')
          return serverModule('shop', 'v2')
        },
        'bare/server-b1.mjs': { navigator: {} },
      },
    })
    const first = await service.renderIslands({ islands: islands('shop', 'bare', 'cart') })
    expect(first.islands.map((island) => island.error)).toEqual([
      'import failed',
      expect.stringContaining("bare's navigator has no render()"),
      undefined,
    ])
    fail = false
    const second = await service.renderIslands({ islands: islands('shop', 'cart') })
    expect(second.islands.map((island) => island.error)).toEqual([undefined, undefined])
    expect(imports.filter((file) => file === 'shop/server-v2.mjs')).toHaveLength(2)
    expect(imports.filter((file) => file === 'cart/server-c1.mjs')).toHaveLength(1)
  })

  it("puts the nonce on the head part's tags, the origin on its URLs, and sets the render origin before importing", async () => {
    const seen: (string | undefined)[] = []
    const KEY = Symbol.for('mariner.render')
    const { service } = serviceOf({
      origin: 'https://cdn.example.com',
      rootBase: 'mfe',
      modules: {
        'shop/server-v2.mjs': async () => {
          seen.push((globalThis as unknown as Record<symbol, RenderGlobal | undefined>)[KEY]?.origin)
          return serverModule('shop', 'v2')
        },
      },
    })
    const result = await service.renderIslands({ islands: islands('shop'), nonce: 'n"1' })
    expect(seen).toEqual(['https://cdn.example.com'])
    expect(result.islands[0].attributes.src).toBe('https://cdn.example.com/mfe/shop/navigator-bbbb2222.js')
    expect(result.head).toBe(
      [
        '<link rel="stylesheet" href="https://cdn.example.com/mfe/shop/style-v2.css" data-mariner-css="shop" nonce="n&#34;1">',
        '<script type="application/json" data-mariner="cargo" data-app="shop" nonce="n&#34;1">{"from":"shop live"}</script>',
      ].join('\n'),
    )
    expect(() => serviceOf({ origin: 'https://cdn.example.com/mfe' })).toThrow(TypeError)
  })

  it("gives each render the page's request (its URL and the forwarded headers), the island's id and the signal", async () => {
    const contexts: RenderContext[] = []
    const { service } = serviceOf({
      modules: {
        'shop/server-v2.mjs': serverModule('shop', 'v2', {
          render: async (_props: AnyProps, context: RenderContext) => {
            contexts.push(context)
            return { html: '' }
          },
        }),
      },
    })
    await service.renderIslands({
      islands: [{ app: 'shop', id: 'cart-1' }],
      request: { url: 'https://shop.example.com/p?x=1', headers: { 'Accept-Language': 'hr', 'user-agent': 'test' } },
    })
    expect(contexts).toHaveLength(1)
    expect(contexts[0].id).toBe('cart-1')
    expect(contexts[0].signal).toBeInstanceOf(AbortSignal)
    expect(contexts[0].request?.url).toBe('https://shop.example.com/p?x=1')
    expect(contexts[0].request?.headers.get('accept-language')).toBe('hr')
    // No URL: no request
    await service.renderIslands({ islands: [{ app: 'shop' }] })
    expect(contexts[1].request).toBeUndefined()
    expect(contexts[1].id).toBeUndefined()
  })
})

/**
 * page: cargo mode page (no cargo.mjs: the page gives it); leaf: no cargo at all (manifest `cargo: null`). Both `ssr`
 */
const PAGE_DIST: Record<string, string | null> = {
  ...DIST,
  'page/navigator.js': 'export const navigator = "page"\n',
  'page/mariner-manifest.json': JSON.stringify(
    manifest('page', { cargo: 'page', ...ssr('server-pg1.mjs', ['style-pg1.css']), release: { id: 'pg1', at: AT1 } }),
  ),
  'page/server-pg1.mjs': 'server pg1',
  'page/style-pg1.css': 'p{}',
  '_releases/page/pg1/release.json': record(
    'page',
    'pg1',
    AT1,
    { entry: 'navigator-ffff6666.js', cargo: 'page', ...ssr('server-pg1.mjs', ['style-pg1.css']) },
    false,
  ),
  'leaf/navigator.js': 'export const navigator = "leaf"\n',
  'leaf/mariner-manifest.json': JSON.stringify(manifest('leaf', { ...ssr('server-l1.mjs') })),
  'leaf/server-l1.mjs': 'server l1',
}
const pageModules = {
  'page/server-pg1.mjs': serverModule('page', 'pg1'),
  'leaf/server-l1.mjs': serverModule('leaf', 'l1'),
}

describe("a call's cargo (server rendering, experimental)", () => {
  it('replaces the run of a runtime or inline app: rendered with it, embedded, carried, no-store, no run', async () => {
    const ran: string[] = []
    const { service, runs } = serviceOf({ onCargoRun: (app) => ran.push(app) })
    const result = await service.renderIslands({
      islands: islands('shop', 'cart'),
      cargo: { shop: { user: 'ada' }, cart: null },
    })
    expect(result.islands.map((island) => island.html)).toEqual([
      '<p>shop v2 n0 {"user":"ada"} #i0</p>',
      '<p>cart c1 n1 null #i1</p>',
    ])
    expect(runs).toEqual([])
    expect(ran).toEqual([])
    expect(result.head).toContain(
      '<script type="application/json" data-mariner="cargo" data-app="shop">{"user":"ada"}</script>',
    )
    expect(result.head).toContain('<script type="application/json" data-mariner="cargo" data-app="cart">null</script>')
    expect(result.cacheControl).toBe('no-store')
    expect(decodeContext(result.context)?.cargo).toEqual({ shop: { user: 'ada' }, cart: null })
  })

  it("wins over the context's value, which wins over a run; the head part embeds an app's cargo once", async () => {
    const { service, runs } = serviceOf()
    const first = await service.renderIslands({ islands: islands('shop') })
    expect(runs).toEqual(['shop live'])
    const second = await service.renderIslands({
      islands: islands('shop'),
      context: first.context,
      cargo: { shop: { user: 'grace' } },
    })
    expect(second.islands[0].html).toBe('<p>shop v2 n0 {"user":"grace"} #i0</p>')
    expect(runs).toEqual(['shop live'])
    expect(second.head).toBe('')
    expect(decodeContext(second.context)?.cargo).toEqual({ shop: { user: 'grace' } })
    // Without the call's: the context's
    const third = await service.renderIslands({ islands: islands('shop'), context: second.context })
    expect(third.islands[0].html).toBe('<p>shop v2 n0 {"user":"grace"} #i0</p>')
    expect(runs).toEqual(['shop live'])
  })

  it("gives a page app the call's cargo, else the context's, else null: never a run, no-cache without one", async () => {
    const { service, runs } = serviceOf({ dist: PAGE_DIST, modules: pageModules })
    const none = await service.renderIslands({ islands: islands('page') })
    expect(none.islands[0]).toMatchObject({
      html: '<p>page pg1 n0 null #i0</p>',
      attributes: { src: '/page/navigator-ffff6666.js', ssr: '' },
      release: 'pg1',
    })
    expect(none.head).toBe('<link rel="stylesheet" href="/page/style-pg1.css" data-mariner-css="page">')
    expect(none.cacheControl).toBe('no-cache')
    expect(decodeContext(none.context)?.cargo).toEqual({})

    const given = await service.renderIslands({ islands: islands('page'), cargo: { page: { user: 'ada' } } })
    expect(given.islands[0].html).toBe('<p>page pg1 n0 {"user":"ada"} #i0</p>')
    expect(given.head).toContain('data-app="page">{"user":"ada"}</script>')
    expect(given.cacheControl).toBe('no-store')
    const carried = await service.renderIslands({ islands: islands('page'), context: given.context })
    expect(carried.islands[0].html).toBe('<p>page pg1 n0 {"user":"ada"} #i0</p>')
    expect(carried.head).toBe('')
    expect(carried.cacheControl).toBe('no-store')
    expect(runs).toEqual([])
  })

  it('refuses it for a build app or one without cargo: no HTML, the src kept, no import; the others render', async () => {
    const { service, runs, imports } = serviceOf({ dist: PAGE_DIST, modules: pageModules })
    const result = await service.renderIslands({
      islands: islands('bare', 'leaf', 'page'),
      cargo: { bare: 1, leaf: 2, page: 3 },
    })
    expect(result.islands[0]).toEqual({
      app: 'bare',
      id: 'i0',
      attributes: { src: '/bare/navigator.js' },
      ms: expect.any(Number),
      error:
        "bare cannot take the call's cargo: its cargo is built into its code (cargo mode build); a call's cargo needs cargo mode page, runtime or inline",
    })
    expect(result.islands[1]).toMatchObject({
      attributes: { src: '/leaf/navigator.js' },
      error:
        "leaf cannot take the call's cargo: it has no cargo; a call's cargo needs cargo mode page, runtime or inline",
    })
    expect(result.islands[1].html).toBeUndefined()
    expect(result.islands[2].html).toBe('<p>page pg1 n2 3 #i2</p>')
    expect(imports).toEqual(['page/server-pg1.mjs'])
    expect(runs).toEqual([])
    expect(result.head).not.toContain('data-app="bare"')
    expect(result.head).not.toContain('data-app="leaf"')
    expect(decodeContext(result.context)?.cargo).toEqual({ page: 3 })
  })

  it('leaves out the cargo of an app with no island in the call: not embedded, not carried', async () => {
    const { service, runs } = serviceOf()
    const result = await service.renderIslands({ islands: islands('shop'), cargo: { cart: { x: 1 } } })
    expect(runs).toEqual(['shop live'])
    expect(result.head).not.toContain('data-app="cart"')
    expect(decodeContext(result.context)?.cargo).toEqual({ shop: { from: 'shop live' } })
  })

  it("streams the same: an app's part embeds the call's cargo, the start part runs nothing", async () => {
    const { service, runs } = serviceOf()
    const parts = []
    for await (const part of service.renderIslandsStream({ islands: islands('shop'), cargo: { shop: 'mine' } })) {
      parts.push(part)
    }
    expect(parts.map((part) => part.type)).toEqual(['start', 'app', 'end'])
    expect(parts[1]).toMatchObject({ type: 'app', head: expect.stringContaining('data-app="shop">"mine"</script>') })
    expect(runs).toEqual([])
  })
})

describe('checkRenderInput', () => {
  it('takes islands with an app, an object of props and a string id, a request, a context and a nonce', () => {
    const input = {
      islands: [{ app: 'shop', props: { a: 1 }, id: 'x' }, { app: 'cart' }],
      request: { url: 'https://a.example/', headers: { cookie: 'a=1', accept: ['a', 'b'] } },
      context: 'abc',
      nonce: 'n',
      base: '/store',
    }
    expect(checkRenderInput(input)).toBe(input)
    expect(checkRenderInput({ islands: [], base: '' })).toEqual({ islands: [], base: '' })
    // Each app's cargo, JSON (undefined: none)
    const cargo = { islands: [], cargo: { shop: { user: 'ada', at: [1, null] }, cart: null, none: undefined } }
    expect(checkRenderInput(cargo)).toBe(cargo)
  })

  it('throws a TypeError naming what is wrong', () => {
    for (const [input, message] of [
      [null, /an object/],
      [{}, /islands: an array/],
      [{ islands: [{}] }, /islands\[0\]/],
      [{ islands: [{ app: 'a', props: [1] }] }, /islands\[0\]\.props/],
      [{ islands: [{ app: 'a', id: 1 }] }, /islands\[0\]\.id/],
      [{ islands: [], request: { headers: { a: 1 } } }, /request\.headers/],
      [{ islands: [], request: { url: 1 } }, /request\.url/],
      [{ islands: [], context: 1 }, /context/],
      [{ islands: [], nonce: 1 }, /nonce/],
      [{ islands: [], cargo: [1] }, /cargo: an object/],
      [{ islands: [], cargo: 'x' }, /cargo: an object/],
      [{ islands: [], cargo: { 'a/b': 1 } }, /cargo: "a\/b" is no app's name/],
      [{ islands: [], cargo: { shop: new Date(0) } }, /cargo\.shop: JSON only \(the value is not\)/],
      [{ islands: [], cargo: { shop: { at: [1, Infinity] } } }, /cargo\.shop: JSON only \(at\[1\] is not\)/],
      [{ islands: [], cargo: { shop: () => 1 } }, /cargo\.shop: JSON only/],
      [{ islands: [], base: 'store' }, /base: a path starting with \//],
      [{ islands: [], base: '/store?x' }, /base/],
      [{ islands: [], base: 1 }, /base/],
    ] as const) {
      expect(() => checkRenderInput(input)).toThrow(message)
    }
  })

  it('makes renderIslands reject a bad input', async () => {
    const { service } = serviceOf()
    await expect(service.renderIslands({ islands: 'shop' } as unknown as RenderIslandsInput)).rejects.toThrow(TypeError)
  })
})

describe('the render service streamed (server rendering, experimental)', () => {
  const later = (ms: number): ServerModule =>
    serverModule('shop', 'v2', {
      render: async (props: AnyProps, context: RenderContext) => {
        await new Promise((resolve) => setTimeout(resolve, ms))
        return { html: `<p>shop late ${String(props.name)} #${context.id}</p>` }
      },
    })
  const collect = async (parts: AsyncIterable<RenderStreamPart>) => {
    const seen: RenderStreamPart[] = []
    for await (const part of parts) seen.push(part)
    return seen
  }

  it("gives each app's part as it finishes, then the end part: the buffered call's answer, piece by piece", async () => {
    const input = { islands: islands('shop', 'bare', 'shop'), seed: 'seed-1', request: { url: 'https://shop.test/' } }
    const modules = { 'shop/server-v2.mjs': later(40) }
    const streamed = await collect(serviceOf({ modules }).service.renderIslandsStream(input))
    const buffered = await serviceOf({ modules }).service.renderIslands(input)
    const timeless = (islands: RenderedIsland[]) => islands.map(({ ms: _, ...island }) => island)
    // The start part, then the fast app; the slow one's islands together, in their order
    expect(streamed.map((part) => (part.type === 'app' ? part.app : part.type))).toEqual([
      'start',
      'bare',
      'shop',
      'end',
    ])
    const [start, bare, shop, end] = streamed
    if (bare?.type !== 'app' || shop?.type !== 'app') throw new Error('no app parts')
    expect(timeless(bare.islands)).toEqual(timeless([buffered.islands[1]!]))
    expect(timeless(shop.islands)).toEqual(timeless([buffered.islands[0]!, buffered.islands[2]!]))
    // The stylesheets in the start part, before the modules, per app in first-island order; the app parts without them
    const stylesheet = cssLink('shop', '/shop/style-v2.css')
    expect(start).toEqual({
      type: 'start',
      head: [stylesheet, modulePreload('/shop/navigator-bbbb2222.js'), modulePreload('/bare/navigator.js')].join('\n'),
    })
    expect(buffered.head.startsWith(`${stylesheet}\n`)).toBe(true)
    expect(bare.head).toBe('')
    expect(shop.head).toBe(buffered.head.slice(stylesheet.length + 1))
    expect(shop.markup).toBe(streamedMarkup(shop))
    expect(bare.markup).toBe(streamedMarkup(bare))
    expect(end).toEqual({
      type: 'end',
      context: buffered.context,
      cacheControl: buffered.cacheControl,
      cookies: buffered.cookies,
    })
  })

  it('streams an app past the timeout as its part, its islands without ssr (they mount), then the end', async () => {
    const stuck = serverModule('shop', 'v2', { render: () => new Promise(() => {}) })
    const { service } = serviceOf({ modules: { 'shop/server-v2.mjs': stuck }, timeout: 30 })
    const parts = await collect(service.renderIslandsStream({ islands: islands('bare', 'shop') }))
    expect(parts.map((part) => (part.type === 'app' ? part.app : part.type))).toEqual(['start', 'bare', 'shop', 'end'])
    const shop = parts[2]
    if (shop?.type !== 'app') throw new Error('no shop part')
    expect(shop.islands[0]).toMatchObject({
      error: RENDER_TIMED_OUT(30),
      attributes: { src: '/shop/navigator-bbbb2222.js' },
    })
    expect(shop.islands[0]!.attributes).not.toHaveProperty('ssr')
    expect(shop.markup).toContain('<template data-mariner-island="i1" src="/shop/navigator-bbbb2222.js"></template>')
  })

  it('cancels the renders still running when the caller leaves early or its signal aborts', async () => {
    const signals: AbortSignal[] = []
    const waiting = serverModule('shop', 'v2', {
      render: (_props: AnyProps, context: RenderContext) => {
        signals.push(context.signal!)
        return new Promise(() => {})
      },
    })
    const { service } = serviceOf({ modules: { 'shop/server-v2.mjs': waiting } })
    for await (const part of service.renderIslandsStream({ islands: islands('bare', 'shop') })) {
      if (part.type === 'start') continue
      expect(part).toMatchObject({ app: 'bare' })
      break
    }
    expect(signals).toHaveLength(1)
    expect(signals[0]!.aborted).toBe(true)

    const client = new AbortController()
    const parts = service.renderIslandsStream({ islands: islands('shop') }, { signal: client.signal })
    expect((await parts.next()).value).toMatchObject({ type: 'start' })
    const first = parts.next()
    await new Promise((resolve) => setTimeout(resolve, 10))
    client.abort(new Error('client gone'))
    expect(signals[1]!.aborted).toBe(true)
    expect((await first).value).toMatchObject({ type: 'app', app: 'shop', islands: [{ error: 'client gone' }] })
  })

  it('gives the start part from the releases alone: before the cargo ran or any render; nothing for what cannot render', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const rendered: string[] = []
    const { service } = serviceOf({
      cargoModules: {
        'shop/cargo.mjs': {
          cargo: async () => {
            await gate
            return { slow: true }
          },
        },
      },
      modules: {
        'shop/server-v2.mjs': serverModule('shop', 'v2', {
          render: async () => {
            rendered.push('shop')
            return { html: '<p>shop</p>' }
          },
        }),
      },
    })
    const input = { islands: islands('cart', 'shop', 'plain', 'gone', 'nope', 'shop'), nonce: 'n1' }
    const parts = service.renderIslandsStream(input)
    const started = performance.now()
    // cart (inline cargo): its module with the page's flag, no stylesheet; shop: its stylesheet and module; plain (no
    // ssr), gone (no server module) and nope (not in the dir): nothing
    expect((await parts.next()).value).toEqual({
      type: 'start',
      head: [
        modulePreload('/cart/navigator-cccc3333.js?mariner_cargo=page', 'n1'),
        cssLink('shop', '/shop/style-v2.css', 'n1'),
        modulePreload('/shop/navigator-bbbb2222.js', 'n1'),
      ].join('\n'),
    })
    expect(performance.now() - started).toBeLessThan(50)
    expect(rendered).toEqual([])
    release()
    const rest = await collect(parts)
    const shop = rest.find((part) => part.type === 'app' && part.app === 'shop')
    if (shop?.type !== 'app') throw new Error('no shop part')
    expect(shop.head).not.toContain('stylesheet')
    expect(shop.head).toContain('data-mariner="cargo" data-app="shop" nonce="n1">{"slow":true}')
    expect(rendered).toEqual(['shop', 'shop'])

    // The page view's next call: the apps it gave are in no start part again
    const end = rest.at(-1)
    if (end?.type !== 'end') throw new Error('no end part')
    const next = await collect(service.renderIslandsStream({ islands: islands('shop', 'bare'), context: end.context }))
    expect(next[0]).toEqual({ type: 'start', head: modulePreload('/bare/navigator.js') })
  })

  describe('in order (inOrder): an island’s HTML in parts', () => {
    /** shop's module giving its first part, then the pieces `pieces` gives, as the context asked (or whole) */
    const parted = (pieces: () => AsyncIterable<string>, contexts: RenderContext[] = []) =>
      serverModule('shop', 'v2', {
        render: async (props: AnyProps, context: RenderContext) => {
          contexts.push(context)
          const html = `<p>shell ${String(props.name)}</p>`
          return context.stream ? { html, rest: pieces() } : { html: `${html}<p>whole</p>` }
        },
      })
    async function* two() {
      yield '<div hidden id="S:0">one</div>'
      await new Promise((resolve) => setTimeout(resolve, 5))
      yield '<script nonce="n1">swap()</script>'
    }

    it('gives the first part in the app part (rest: true), each piece as a rest part, the last marked, then the end', async () => {
      const contexts: RenderContext[] = []
      const { service } = serviceOf({ modules: { 'shop/server-v2.mjs': parted(two, contexts) } })
      const parts = await collect(
        service.renderIslandsStream({ islands: islands('bare', 'shop'), inOrder: true, nonce: 'n1' }),
      )
      expect(parts.map((part) => (part.type === 'app' ? part.app : part.type))).toEqual([
        'start',
        'bare',
        'shop',
        'rest',
        'rest',
        'rest',
        'end',
      ])
      expect(contexts[0]).toMatchObject({ stream: true, nonce: 'n1', id: 'i1' })
      const shop = parts[2]
      if (shop?.type !== 'app') throw new Error('no shop part')
      expect(shop.islands[0]).toMatchObject({ html: '<p>shell n1</p>', rest: true, attributes: { ssr: '' } })
      // bare's island had no rest
      const bare = parts[1]
      if (bare?.type !== 'app') throw new Error('no bare part')
      expect(bare.islands[0]).not.toHaveProperty('rest')
      expect(parts.slice(3, 6)).toEqual([
        { type: 'rest', app: 'shop', id: 'i1', html: '<div hidden id="S:0">one</div>' },
        { type: 'rest', app: 'shop', id: 'i1', html: '<script nonce="n1">swap()</script>' },
        { type: 'rest', app: 'shop', id: 'i1', html: '', last: true },
      ])
    })

    it('whole without inOrder, in a buffered call, and for an app keeping its renders', async () => {
      const contexts: RenderContext[] = []
      const { service } = serviceOf({ modules: { 'shop/server-v2.mjs': parted(two, contexts) } })
      const streamed = await collect(service.renderIslandsStream({ islands: islands('shop') }))
      expect(streamed.map((part) => part.type)).toEqual(['start', 'app', 'end'])
      const buffered = await service.renderIslands({ islands: islands('shop'), inOrder: true })
      expect(buffered.islands[0]).toMatchObject({ html: '<p>shell n0</p><p>whole</p>' })
      expect(buffered.islands[0]).not.toHaveProperty('rest')
      expect(contexts.map((context) => context.stream)).toEqual([undefined, undefined])
    })

    it('a rest that fails or outlasts the timeout ends with its error in the last piece; the end part still comes', async () => {
      async function* failing() {
        yield '<i>one</i>'
        throw new Error('no harbour')
      }
      const failed = await collect(
        serviceOf({ modules: { 'shop/server-v2.mjs': parted(failing) } }).service.renderIslandsStream({
          islands: islands('shop'),
          inOrder: true,
        }),
      )
      expect(failed.slice(2)).toEqual([
        { type: 'rest', app: 'shop', id: 'i0', html: '<i>one</i>' },
        { type: 'rest', app: 'shop', id: 'i0', html: '', last: true, error: 'no harbour' },
        expect.objectContaining({ type: 'end' }),
      ])
      async function* stuck() {
        yield '<i>one</i>'
        await new Promise(() => {})
      }
      const started = performance.now()
      const timed = await collect(
        serviceOf({ modules: { 'shop/server-v2.mjs': parted(stuck) }, timeout: 40 }).service.renderIslandsStream({
          islands: islands('shop'),
          inOrder: true,
        }),
      )
      expect(performance.now() - started).toBeLessThan(1000)
      expect(timed.slice(2)).toEqual([
        { type: 'rest', app: 'shop', id: 'i0', html: '<i>one</i>' },
        { type: 'rest', app: 'shop', id: 'i0', html: '', last: true, error: RENDER_TIMED_OUT(40) },
        expect.objectContaining({ type: 'end' }),
      ])
    })

    it('checks inOrder: a boolean', () => {
      expect(() => checkRenderInput({ islands: [], inOrder: 'yes' })).toThrow('inOrder: a boolean')
    })
  })

  it('throws a TypeError before any render for an island without its id', () => {
    const { service, imports } = serviceOf()
    expect(() => service.renderIslandsStream({ islands: [{ app: 'shop' }] })).toThrow(
      "islands[0].id: a streamed call needs each island's id (the page's <mariner-island id stream>)",
    )
    expect(imports).toEqual([])
  })
})

describe('Lighthouse in the render service (server rendering, experimental)', () => {
  // shop defines its cart (owned by shop, an action whose v1 marks the item) and a persisted theme, and renders them;
  // cart (another app) renders shop's cart and Helm's route. shop's live manifest notes the cart's literal initial
  const source = (release: string) => `file:///dist/shop/server-${release}.mjs`
  const shopModule = (release: string, ms = 0): ServerModule => {
    const lighthouse = forApp('shop', { source: source(release) })
    const cart = lighthouse.defineBeacon('shop:cart', {
      initial: [] as string[],
      owner: 'shop',
      actions: { add: (items: string[], item: string) => [...items, release === 'v1' ? `${item}!` : item] },
    })
    const theme = lighthouse.defineBeacon('shop:theme', { initial: 'light', owner: 'shop', persist: 'local' })
    return {
      __mariner_source__: source(release),
      navigator: {
        render: async (props: AnyProps) => {
          cart.add(String(props.name))
          await new Promise((resolve) => setTimeout(resolve, ms))
          return { html: `<p>shop ${release} ${cart.get().join(',')} ${String(theme.get())}</p>` }
        },
      },
    }
  }
  const cartModule = (): ServerModule => {
    const lighthouse = forApp('cart', { source: 'file:///dist/cart/server-c1.mjs' })
    return {
      navigator: {
        render: async () => {
          const route = lighthouse.lighthouse('mariner:helm').get()
          return { html: `<p>cart ${JSON.stringify(lighthouse.lighthouse('shop:cart').get())} ${String(route)}</p>` }
        },
      },
    }
  }
  const defines = { defines: [{ key: 'shop:cart', owners: ['shop'], actions: ['add'], literal: true, initial: [] }] }
  const dist = {
    ...DIST,
    'shop/mariner-manifest.json': JSON.stringify(
      manifest('shop', {
        cargo: 'runtime',
        ...ssr('server-v2.mjs'),
        release: { id: 'v2', at: AT2 },
        lighthouse: { ...defines, reads: [], calls: [], emits: [], listens: [] },
      }),
    ),
  }
  const lighthouseService = (canary?: Setup['canary'], ms?: number) =>
    serviceOf({
      dist,
      canary,
      modules: {
        'shop/server-v1.mjs': async () => shopModule('v1', ms),
        'shop/server-v2.mjs': async () => shopModule('v2', ms),
        'cart/server-c1.mjs': async () => cartModule(),
      },
    })
  const scripts = (head: string) => head.split('\n').filter((line) => line.includes('data-mariner="lighthouse"'))

  it("renders each app with its own state, each island from its app's snapshot, and embeds one state script per app", async () => {
    const { service } = lighthouseService()
    const result = await service.renderIslands({ islands: islands('shop', 'shop', 'cart'), nonce: 'n1' })
    expect(result.islands.map((island) => island.html)).toEqual([
      '<p>shop v2 n0 undefined</p>',
      '<p>shop v2 n1 undefined</p>',
      '<p>cart [] undefined</p>',
    ])
    expect(scripts(result.head)).toEqual([
      '<script type="application/json" data-mariner="lighthouse" data-app="shop" nonce="n1">{"state":{"shop:cart":["n1"]},"seen":[["shop:theme"]]}</script>',
      '<script type="application/json" data-mariner="lighthouse" data-app="cart" nonce="n1">{"seen":[["shop:cart",[]]]}</script>',
    ])
    expect(result.head).not.toContain('mariner:helm')
    expect(decodeContext(result.context)?.state).toEqual({ shop: { 'shop:cart': ['n1'] } })
  })

  it("seeds a page view's next call with each app's state, embeds only what it changes, and carries the rest", async () => {
    const { service } = lighthouseService()
    const first = await service.renderIslands({ islands: islands('shop') })
    const second = await service.renderIslands({
      islands: [{ app: 'shop', props: { name: 'x' } }],
      context: first.context,
    })
    expect(second.islands[0]!.html).toBe('<p>shop v2 n0,x undefined</p>')
    expect(scripts(second.head)).toEqual([
      '<script type="application/json" data-mariner="lighthouse" data-app="shop">{"state":{"shop:cart":["n0","x"]},"seen":[["shop:theme"]]}</script>',
    ])
    // cart alone: shop's state carried, no script for it; cart still reads the noted initial
    const third = await service.renderIslands({ islands: islands('cart'), context: second.context })
    expect(third.islands[0]!.html).toBe('<p>cart [] undefined</p>')
    expect(scripts(third.head)).toEqual([expect.stringContaining('data-app="cart">{"seen":[["shop:cart",[]]]}')])
    expect(decodeContext(third.context)?.state).toEqual({ shop: { 'shop:cart': ['n0', 'x'] } })
  })

  it('renders the same HTML in one call for the page as in a first call and parallel calls carrying its context', async () => {
    const { service } = lighthouseService(undefined, 5)
    const page = [
      { app: 'shop', props: { name: 'a' }, id: 's1' },
      { app: 'cart', id: 'c1' },
      { app: 'shop', props: { name: 'b' }, id: 's2' },
    ]
    const one = await service.renderIslands({ islands: page })
    const first = await service.renderIslands({ islands: [] })
    const parts = await Promise.all(
      page.map((island) => service.renderIslands({ islands: [island], context: first.context })),
    )
    expect(parts.map((part) => part.islands[0]!.html)).toEqual(one.islands.map((island) => island.html))
    expect(one.islands.map((island) => island.html)).toEqual([
      '<p>shop v2 a undefined</p>',
      '<p>cart [] undefined</p>',
      '<p>shop v2 b undefined</p>',
    ])
  })

  it('renders one call per app as one call for the page: the same HTML, the heads joined, one seed and cookie', async () => {
    const canary = { shop: { release: 'v1', share: 50 } }
    const seed = seedFor('shop', 'canary')
    const page = [
      { app: 'shop', props: { name: 'a' }, id: 's1' },
      { app: 'cart', id: 'c1' },
      { app: 'shop', props: { name: 'b' }, id: 's2' },
    ]
    const call = { request: { url: 'https://shop.test/x' }, nonce: 'n1', seed }
    const one = await lighthouseService(canary, 5).service.renderIslands({ islands: page, ...call })
    const { service, runs } = lighthouseService(canary, 5)
    const [shop, cart] = await Promise.all([
      service.renderIslands({ islands: [page[0]!, page[2]!], ...call }),
      service.renderIslands({ islands: [page[1]!], ...call }),
    ])
    expect([...shop!.islands, ...cart!.islands].map(({ ms: _, ...island }) => island)).toEqual(
      [one.islands[0], one.islands[2], one.islands[1]].map(({ ms: _, ...island }) => island),
    )
    expect(one.islands.map((island) => island.release)).toEqual(['v1', 'c1', 'v1'])
    // Each app's head part in the page's app order: shop's CSS file (v1's), cargo and state, then cart's
    expect(one.head).toBe([shop!.head, cart!.head].join('\n'))
    const kinds = one.head
      .split('\n')
      .map(
        (tag) =>
          /data-mariner-css="(\w+)"/.exec(tag)?.[1]?.replace(/^/, 'css ') ??
          /data-mariner="(\w+)" data-app="(\w+)"/.exec(tag)?.slice(1).join(' '),
      )
    expect(kinds).toEqual(['css shop', 'cargo shop', 'lighthouse shop', 'cargo cart', 'lighthouse cart'])
    // The backend's seed: the canary took it, so the cookie names it, the same from every call that used it
    const cookie = `${SEED_COOKIE}=${seed}; Max-Age=2592000; Path=/; SameSite=Lax; HttpOnly; Secure`
    expect([one.cookies, shop!.cookies, cart!.cookies]).toEqual([[cookie], [cookie], []])
    expect([one.cacheControl, shop!.cacheControl, cart!.cacheControl]).toEqual(['no-store', 'no-store', 'no-store'])

    // The next call carries both tokens: the releases and cargo kept, nothing run again, no head part twice
    const next = await service.renderIslands({ islands: page, context: [shop!.context, cart!.context] })
    expect(next.islands.map((island) => island.release)).toEqual(['v1', 'c1', 'v1'])
    expect(runs).toEqual(['shop v1', 'cart live'])
    expect(next.head).not.toContain('data-mariner="cargo"')
    expect(next.cookies).toEqual([])
    expect(decodeContexts(next.context)).toMatchObject({ apps: ['shop', 'cart'], seed, varies: true })
  })

  it("keeps a visitor its own seed over the backend's, and takes none when no canary is on", async () => {
    const canary = { shop: { release: 'v1', share: 50 } }
    const { service } = lighthouseService(canary)
    const own = await service.renderIslands({
      islands: islands('shop'),
      request: { headers: { cookie: `${SEED_COOKIE}=${seedFor('shop', 'live')}` } },
      seed: seedFor('shop', 'canary'),
    })
    expect([own.islands[0]!.release, own.cookies]).toEqual(['v2', []])
    const none = await service.renderIslands({ islands: islands('cart'), seed: 'unused' })
    expect(none.cookies).toEqual([])
    expect(decodeContext(none.context)?.seed).toBeUndefined()
    await expect(service.renderIslands({ islands: [], seed: 'not a seed' })).rejects.toThrow(TypeError)
  })

  it("renders each side of a canary with its own release's definitions, concurrently", async () => {
    const { service } = lighthouseService({ shop: { release: 'v1', share: 50 } }, 5)
    const sides = await Promise.all(
      (['canary', 'live', 'canary'] as const).map((side) =>
        service.renderIslands({
          islands: islands('shop'),
          request: { headers: { cookie: `${SEED_COOKIE}=${seedFor('shop', side)}` } },
        }),
      ),
    )
    expect(sides.map((side) => side.islands[0]!.html)).toEqual([
      '<p>shop v1 n0! undefined</p>',
      '<p>shop v2 n0 undefined</p>',
      '<p>shop v1 n0! undefined</p>',
    ])
    expect(decodeContext(sides[0]!.context)?.state).toEqual({ shop: { 'shop:cart': ['n0!'] } })
  })
})

describe('Helm in the render service (server rendering, experimental)', () => {
  // help: a defineRoutes table with a loader (a topic that moved navigates elsewhere while rendering); header: another
  // app following help's route by name. Built cargo, no release records
  const loads: string[] = []
  const helpModule = (): ServerModule => {
    const help = helmForApp('help', { source: 'file:///dist/help/server-h1.mjs' })
    const routes = help.defineRoutes(
      { topic: '/help/:topic' },
      {
        load: {
          topic: async ({ params }: { params: { topic: string } }) => {
            loads.push(params.topic)
            return `about ${params.topic}`
          },
        },
      },
    )
    return {
      __mariner_source__: 'file:///dist/help/server-h1.mjs',
      navigator: {
        render: async () => {
          const match = routes.current()
          if (match?.params.topic === 'moved') void help.navigate('/help/new')
          return { html: `<p>${JSON.stringify(match)}</p>` }
        },
      },
    }
  }
  const headerModule = (): ServerModule => {
    const header = helmForApp('header')
    return {
      navigator: {
        render: async () => {
          const topic = header.helm('help:topic')
          return { html: `<p>${JSON.stringify(topic.get())} ${topic.href({ topic: 'faq' })}</p>` }
        },
      },
    }
  }
  const table = { tables: [{ kind: 'defineRoutes', file: 'src/routes.ts', routes: { topic: '/help/:topic' } }] }
  const helmService = () =>
    serviceOf({
      dist: {
        ...DIST,
        'help/navigator.js': 'export const navigator = "help"\n',
        'help/mariner-manifest.json': JSON.stringify(
          manifest('help', { cargo: 'build', ...ssr('server-h1.mjs'), helm: table }),
        ),
        'help/server-h1.mjs': 'server h1',
        'header/navigator.js': 'export const navigator = "header"\n',
        'header/mariner-manifest.json': JSON.stringify(manifest('header', { cargo: 'build', ...ssr('server-r1.mjs') })),
        'header/server-r1.mjs': 'server r1',
      },
      modules: { 'help/server-h1.mjs': async () => helpModule(), 'header/server-r1.mjs': async () => headerModule() },
    })
  const scripts = (head: string) => head.split('\n').filter((line) => line.includes('data-mariner="lighthouse"'))
  const url = (path: string) => ({ url: `https://shop.example${path}` })

  it("renders each app at the request's URL under the base: its loaders' data in its state, another app's route without", async () => {
    loads.length = 0
    const { service } = helmService()
    const result = await service.renderIslands({
      islands: [{ app: 'help' }, { app: 'header' }],
      request: url('/store/help/returns?from=cart'),
      base: '/store',
    })
    expect(result.islands.map((island) => island.html)).toEqual([
      '<p>{"name":"topic","params":{"topic":"returns"},"search":"?from=cart","data":"about returns"}</p>',
      '<p>{"params":{"topic":"returns"}} /store/help/faq</p>',
    ])
    const data = { path: '/help/returns', search: '?from=cart', base: '/store', loaded: { topic: 'about returns' } }
    expect(scripts(result.head)).toEqual([
      `<script type="application/json" data-mariner="lighthouse" data-app="help">${JSON.stringify({ seen: [['mariner:helm:data', data]] })}</script>`,
    ])
    expect(decodeContext(result.context)?.state).toEqual({ help: { 'mariner:helm:data': data } })
    // A loader ran: the page is this request's
    expect(result.cacheControl).toBe('no-store')
    expect(loads).toEqual(['returns'])

    // The page view's next call: no loader again, nothing embedded again
    const next = await service.renderIslands({
      islands: [{ app: 'help' }],
      request: url('/store/help/returns?from=cart'),
      base: '/store',
      context: result.context,
    })
    expect(next.islands[0]!.html).toBe(result.islands[0]!.html)
    expect(scripts(next.head)).toEqual([])
    expect(next.cacheControl).toBe('no-store')
    expect(loads).toEqual(['returns'])
  })

  it('renders no route without a URL, or outside the base: no loader, no-cache', async () => {
    loads.length = 0
    const { service } = helmService()
    for (const input of [{}, { request: url('/help/returns'), base: '/store' }]) {
      const result = await service.renderIslands({ islands: [{ app: 'help' }], ...input })
      expect(result.islands[0]!.html).toBe('<p>null</p>')
      expect(result.cacheControl).toBe('no-cache')
    }
    expect(loads).toEqual([])
  })

  it('leaves an island that navigated elsewhere while rendering to the browser, naming the URL', async () => {
    const { service } = helmService()
    const result = await service.renderIslands({
      islands: [{ app: 'help', id: 'h' }, { app: 'header' }],
      request: url('/help/moved'),
    })
    expect(result.islands[0]).toEqual({
      app: 'help',
      id: 'h',
      attributes: { src: '/help/navigator.js' },
      ms: expect.any(Number),
      error: REDIRECTED('https://shop.example/help/new'),
      redirect: 'https://shop.example/help/new',
    })
    expect(result.islands[1]!.html).toBe('<p>{"params":{"topic":"moved"}} /help/faq</p>')
  })
})

describe('the render cache (server rendering, experimental)', () => {
  // keep: runtime cargo, its renders kept (`ssr: { cache }`, the policy in its release's manifest). Its render writes a
  // beacon of its own, reads shop's cart (another app's: the noted initial) and a persisted theme, gives a head part,
  // and is noted with the request it saw. shop's manifest notes its cart's literal initial
  const source = 'file:///dist/keep/server-k1.mjs'
  let renders: { name: string; request?: Request }[] = []
  let cargo: unknown = { region: 'eu' }
  let keepRender: ((props: AnyProps) => Promise<void>) | undefined
  const keepModule = (): ServerModule => {
    const lighthouse = forApp('keep', { source })
    const seen = lighthouse.defineBeacon('keep:seen', { initial: [] as string[], owner: 'keep' })
    const theme = lighthouse.defineBeacon('keep:theme', { initial: 'light', owner: 'keep', persist: 'local' })
    return {
      __mariner_source__: source,
      navigator: {
        render: async (props: AnyProps, context: RenderContext) => {
          const name = String(props.name)
          renders.push({ name, ...(context.request && { request: context.request }) })
          await keepRender?.(props)
          seen.update((list) => [...list, name])
          const cart = JSON.stringify(lighthouse.lighthouse('shop:cart').get())
          const data = JSON.stringify(renderScope()?.cargo?.keep ?? null)
          return {
            html: `<p>keep ${name} ${data} ${cart} ${String(theme.get())}${context.id ? ` #${context.id}` : ''}</p>`,
            head: `<meta name="keep" content="${name}">`,
          }
        },
      },
    }
  }
  const keepSsr = (cache: unknown) => ({ ssr: { server: 'server-k1.mjs', css: ['style-k1.css'], cache } })
  const keepDist = (cache: unknown = { maxAge: 60 }) => ({
    ...DIST,
    'shop/mariner-manifest.json': JSON.stringify(
      manifest('shop', {
        cargo: 'runtime',
        ...ssr('server-v2.mjs', ['style-v2.css']),
        release: { id: 'v2', at: AT2 },
        lighthouse: {
          defines: [{ key: 'shop:cart', owners: ['shop'], actions: ['add'], literal: true, initial: [] }],
          reads: [],
          calls: [],
          emits: [],
          listens: [],
        },
      }),
    ),
    'keep/navigator.js': 'export const navigator = "keep"\n',
    'keep/mariner-manifest.json': JSON.stringify(
      manifest('keep', { cargo: 'runtime', ...keepSsr(cache), release: { id: 'k1', at: AT1 } }),
    ),
    'keep/cargo.mjs': 'export const cargo = () => ({})\n',
    'keep/server-k1.mjs': 'server k1',
    'keep/style-k1.css': 'p{}',
    '_releases/keep/k1/release.json': record('keep', 'k1', AT1, {
      entry: 'navigator-kkkk1111.js',
      cargo: 'runtime',
      ...keepSsr(cache),
    }),
  })
  const keepService = (cache?: unknown, options: Setup = {}) =>
    serviceOf({
      dist: keepDist(cache),
      ...options,
      modules: { 'keep/server-k1.mjs': async () => keepModule(), ...options.modules },
      cargoModules: { 'keep/cargo.mjs': { cargo: async () => cargo } },
    })
  const scripts = (head: string) => head.split('\n').filter((line) => line.includes('data-mariner="lighthouse"'))
  /** An island as the answer gives it, without its time and whether it was kept */
  const plain = ({ ms: _, cached: __, ...island }: RenderedIsland) => island
  const VARY = { maxAge: 60, vary: { headers: ['accept-language'], cookies: ['region'] } }

  beforeEach(() => {
    renders = []
    cargo = { region: 'eu' }
    keepRender = undefined
    // Two islands of an app writing other values: a development warning, which these tests do on purpose
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  it('an app keeping its renders renders whole in a call in order (a kept render has no parts)', async () => {
    const contexts: RenderContext[] = []
    const { service } = keepService(undefined, {
      modules: {
        'keep/server-k1.mjs': {
          navigator: {
            render: async (_props: AnyProps, context: RenderContext) => {
              contexts.push(context)
              return { html: '<p>keep</p>' }
            },
          },
        },
      },
    })
    for await (const _part of service.renderIslandsStream({
      islands: [{ app: 'keep', id: 'k1' }],
      inOrder: true,
      nonce: 'n1',
    })) {
      // drained
    }
    expect(contexts).toHaveLength(1)
    expect(contexts[0]).not.toHaveProperty('stream')
    expect(contexts[0]).not.toHaveProperty('nonce')
  })

  it('replays a kept render for the same inputs: the same answer as its render, the island marked cached', async () => {
    const { service } = keepService()
    const input: RenderIslandsInput = {
      islands: [
        { app: 'keep', props: { name: 'a' }, id: 'k1' },
        { app: 'shop', props: { name: 's' }, id: 's1' },
        { app: 'keep', props: { name: 'b' }, id: 'k2' },
      ],
      request: { url: 'https://shop.test/p' },
      nonce: 'n1',
    }
    const first = await service.renderIslands(input)
    const second = await service.renderIslands(input)
    expect(first.islands.map((island) => island.html)).toEqual([
      '<p>keep a {"region":"eu"} [] undefined #k1</p>',
      '<p>shop v2 s {"from":"shop live"} #s1</p>',
      '<p>keep b {"region":"eu"} [] undefined #k2</p>',
    ])
    expect(renders.map((render) => render.name)).toEqual(['a', 'b'])
    expect(second.islands.map(plain)).toEqual(first.islands.map(plain))
    expect(first.islands.map((island) => island.cached)).toEqual([undefined, undefined, undefined])
    expect(second.islands.map((island) => island.cached)).toEqual([true, undefined, true])
    // The head part (its CSS, its cargo, its state with what each island wrote and read, the islands' heads), the
    // context and the cache header: as the render gave them
    expect(second.head).toBe(first.head)
    expect(scripts(first.head)).toContain(
      '<script type="application/json" data-mariner="lighthouse" data-app="keep" nonce="n1">{"state":{"keep:seen":["b"]},"seen":[["keep:theme"],["shop:cart",[]]]}</script>',
    )
    expect(first.head).toContain('<meta name="keep" content="a">\n<meta name="keep" content="b">')
    expect(decodeContext(second.context)).toEqual(decodeContext(first.context))
    expect(second.cacheControl).toBe(first.cacheControl)
    expect(service.cacheStats()).toMatchObject({ hits: 2, misses: 2, entries: 2 })

    // Streamed: the same islands replayed
    const parts: RenderStreamPart[] = []
    for await (const part of service.renderIslandsStream(input)) parts.push(part)
    const keep = parts.find((part) => part.type === 'app' && part.app === 'keep')
    expect(keep?.type === 'app' && keep.islands.map((island) => [island.html, island.cached])).toEqual([
      [first.islands[0]!.html, true],
      [first.islands[2]!.html, true],
    ])
    expect(renders).toHaveLength(2)
  })

  it('renders islands with the same inputs once: in one page view, and in page views at the same time', async () => {
    const { service } = keepService()
    keepRender = () => new Promise((resolve) => setTimeout(resolve, 10))
    const island = { app: 'keep', props: { name: 'a' } }
    const [one, two] = await Promise.all([
      service.renderIslands({ islands: [island, island] }),
      service.renderIslands({ islands: [island] }),
    ])
    expect(renders).toHaveLength(1)
    expect([...one.islands, ...two.islands].map((island) => island.html)).toEqual(
      Array(3).fill('<p>keep a {"region":"eu"} [] undefined</p>'),
    )
    expect([...one.islands, ...two.islands].filter((island) => island.cached)).toHaveLength(2)
    expect(scripts(one.head)).toEqual(scripts(two.head))
  })

  it('renders again for other inputs: props, id, origin, cargo, a varied header or cookie; not for others', async () => {
    const { service } = keepService(VARY)
    const headers = { 'accept-language': 'hr', cookie: 'region=eu; session=1' }
    const call = async (props: AnyProps, id: string, request: RenderIslandsInput['request']) => {
      const result = await service.renderIslands({ islands: [{ app: 'keep', props, id }], request })
      return result.islands[0]!.cached === true
    }
    const page = { url: 'https://shop.test/p', headers }
    const steps = [
      await call({ name: 'a' }, 'x', page),
      await call({ name: 'a' }, 'x', page),
      await call({ name: 'b' }, 'x', page),
      await call({ name: 'a' }, 'y', page),
      await call({ name: 'a' }, 'x', { ...page, headers: { ...headers, 'accept-language': 'de' } }),
      await call({ name: 'a' }, 'x', { ...page, headers: { ...headers, cookie: 'region=us; session=1' } }),
      // Neither in its vary: the same render
      await call({ name: 'a' }, 'x', {
        ...page,
        headers: { ...headers, cookie: 'session=2; region=eu', 'user-agent': 'x' },
      }),
      // No routes: the path and query are not its inputs, the origin is
      await call({ name: 'a' }, 'x', { url: 'https://shop.test/other?q=1', headers }),
      await call({ name: 'a' }, 'x', { url: 'https://other.test/p', headers }),
    ]
    cargo = { region: 'us' }
    steps.push(await call({ name: 'a' }, 'x', page))
    expect(steps).toEqual([false, true, false, false, false, false, true, true, false, false])
    expect(renders).toHaveLength(7)
  })

  it('narrows the request its renders see to what its key holds; a call with cache: false sees it all, keeps nothing', async () => {
    const { service } = keepService(VARY)
    const request = {
      url: 'https://shop.test/p/q?x=1',
      headers: { 'Accept-Language': 'hr', authorization: 'Bearer t', cookie: 'session=s1; region=eu%20west' },
    }
    const island = { app: 'keep', props: { name: 'a' } }
    await service.renderIslands({ islands: [island], request })
    const seen = renders[0]!.request!
    expect(seen.url).toBe('https://shop.test/')
    expect([...seen.headers]).toEqual([
      ['accept-language', 'hr'],
      ['cookie', 'region=eu%20west'],
    ])
    // Not taken from the cache nor kept: rendered with the whole request, twice
    for (const _ of [1, 2]) {
      const result = await service.renderIslands({ islands: [island], request, cache: false })
      expect(result.islands[0]!.cached).toBeUndefined()
    }
    expect(renders.map((render) => [render.request?.url, render.request?.headers.get('authorization')])).toEqual([
      ['https://shop.test/', null],
      ['https://shop.test/p/q?x=1', 'Bearer t'],
      ['https://shop.test/p/q?x=1', 'Bearer t'],
    ])
    expect(service.cacheStats()).toMatchObject({ hits: 0, misses: 1, entries: 1 })
  })

  it("narrows the request with the service's cache off too, and keeps nothing; an app without a policy sees it all", async () => {
    const { service } = keepService(VARY, { cache: false })
    const request = { url: 'https://shop.test/p?x=1', headers: { authorization: 'Bearer t' } }
    for (const _ of [1, 2]) {
      const result = await service.renderIslands({ islands: [{ app: 'keep', props: { name: 'a' } }], request })
      expect(result.islands[0]!.cached).toBeUndefined()
    }
    expect(renders.map((render) => render.request?.url)).toEqual(['https://shop.test/', 'https://shop.test/'])
    expect(service.cacheStats()).toBeUndefined()
  })

  it('never keeps a failed render, one past the timeout, or one an app without a policy made', async () => {
    const { service } = keepService(undefined, { timeout: 30 })
    let fail = true
    keepRender = async (props) => {
      if (props.name === 'fails' && fail) throw new Error('down')
      if (props.name === 'slow' && fail) await new Promise((resolve) => setTimeout(resolve, 60))
    }
    const call = async (name: string) =>
      (await service.renderIslands({ islands: [{ app: 'keep', props: { name } }] })).islands[0]!
    expect((await call('fails')).error).toBe('down')
    expect((await call('slow')).error).toBe(RENDER_TIMED_OUT(30))
    fail = false
    for (const name of ['fails', 'slow']) {
      const rendered = await call(name)
      expect([rendered.html, rendered.cached]).toEqual([`<p>keep ${name} {"region":"eu"} [] undefined</p>`, undefined])
      expect((await call(name)).cached).toBe(true)
    }
    const shop = async () => (await service.renderIslands({ islands: [{ app: 'shop' }] })).islands[0]!.cached
    expect([await shop(), await shop()]).toEqual([undefined, undefined])
  })

  it('renders again once a render is older than its maxAge', async () => {
    const { service } = keepService({ maxAge: 0.02 })
    const island = { app: 'keep', props: { name: 'a' } }
    await service.renderIslands({ islands: [island] })
    expect((await service.renderIslands({ islands: [island] })).islands[0]!.cached).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect((await service.renderIslands({ islands: [island] })).islands[0]!.cached).toBeUndefined()
    expect(renders).toHaveLength(2)
  })

  it('replays the pinias a render made for itself; never keeps an island of an app whose islands share one', async () => {
    let shared = false
    const piniaModule = (): ServerModule => ({
      __mariner_source__: source,
      navigator: {
        render: async (props: AnyProps) => {
          renders.push({ name: String(props.name) })
          const scope = renderScope()!
          const notes = ((scope.parent!.pinias ??= {}).keep ??= [])
          const state = () => ({ counter: { name: String(props.name) } })
          // A module-scope pinia: one per page view and app, noted once, shared by its islands
          if (!shared) notes.push({ index: scope.island!.index, state })
          else if (notes.length === 0) notes.push({ index: scope.island!.index, state, shared: true })
          return { html: `<p>${String(props.name)}</p>` }
        },
      },
    })
    const { service } = keepService(undefined, { modules: { 'keep/server-k1.mjs': async () => piniaModule() } })
    const input = {
      islands: [
        { app: 'keep', props: { name: 'a' } },
        { app: 'keep', props: { name: 'b' } },
      ],
    }
    const pinia = (head: string) => head.split('\n').filter((line) => line.includes('data-mariner="pinia"'))
    const first = await service.renderIslands(input)
    const second = await service.renderIslands(input)
    expect(second.islands.map((island) => island.cached)).toEqual([true, true])
    expect(pinia(second.head)).toEqual(pinia(first.head))
    expect(pinia(first.head)).toEqual([
      '<script type="application/json" data-mariner="pinia" data-app="keep">{"counter":{"name":"b"}}</script>',
    ])
    expect(decodeContext(second.context)?.state).toEqual(decodeContext(first.context)?.state)

    shared = true
    const other = { islands: [{ app: 'keep', props: { name: 'c' } }] }
    await service.renderIslands(other)
    expect((await service.renderIslands(other)).islands[0]!.cached).toBeUndefined()
    expect(renders.map((render) => render.name)).toEqual(['a', 'b', 'c', 'c'])
  })
  describe('with a store shared between processes', () => {
    /**
     * keep's module as a process of its own sees it: its source its own (the process's Lighthouse keeps definitions
     * by app and module), its beacons defined while it renders, so a process that never rendered it has none
     */
    const processModule = (process: string): ServerModule => {
      const own = `file:///${process}/dist/keep/server-k1.mjs`
      return {
        __mariner_source__: own,
        navigator: {
          render: async (props: AnyProps, context: RenderContext) => {
            const name = String(props.name)
            renders.push({ name, ...(context.request && { request: context.request }) })
            await keepRender?.(props)
            const lighthouse = forApp('keep', { source: own })
            const seen = lighthouse.defineBeacon('keep:seen', { initial: [] as string[], owner: 'keep' })
            const theme = lighthouse.defineBeacon('keep:theme', { initial: 'light', owner: 'keep', persist: 'local' })
            seen.update((list) => [...list, name])
            const cart = JSON.stringify(lighthouse.lighthouse('shop:cart').get())
            const data = JSON.stringify(renderScope()?.cargo?.keep ?? null)
            return {
              html: `<p>keep ${name} ${data} ${cart} ${String(theme.get())}${context.id ? ` #${context.id}` : ''}</p>`,
              head: `<meta name="keep" content="${name}">`,
            }
          },
        },
      }
    }
    /** A service as a process of its own sees it (its own module), over the store */
    const processService = (process: string, store: CacheStore, policy?: unknown, options: Setup = {}) =>
      keepService(policy, {
        cache: { store },
        ...options,
        modules: { 'keep/server-k1.mjs': async () => processModule(process), ...options.modules },
      })

    /** A store over a map: what it was asked, the ttl each write gave; `answer` stands in for its reads */
    const mapStore = (answer?: (key: string) => Promise<unknown>) => {
      const items = new Map<string, string>()
      const writes: { key: string; ttl?: number }[] = []
      let reads = 0
      const store: CacheStore = {
        getItem: async (key) => {
          reads++
          return answer ? answer(key) : (items.get(key) ?? null)
        },
        setItem: async (key, value, options) => {
          writes.push({ key, ...(options?.ttl !== undefined && { ttl: options.ttl }) })
          items.set(key, value)
        },
      }
      return { store, items, writes, reads: () => reads }
    }
    const input: RenderIslandsInput = {
      islands: [
        { app: 'keep', props: { name: 'a' }, id: 'k1' },
        { app: 'shop', props: { name: 's' }, id: 's1' },
        { app: 'keep', props: { name: 'b' }, id: 'k2' },
      ],
      request: { url: 'https://shop.test/p' },
      nonce: 'n1',
    }
    /** Until the writes no one waits for are done */
    const written = () => new Promise((resolve) => setTimeout(resolve, 5))

    it('replays a render of another process from the store: the page of a kept render, byte for byte, its Lighthouse state too, though this process never rendered the app', async () => {
      const storage = createStorage()
      const one = processService('one', storage)
      const first = await one.service.renderIslands(input)
      const kept = await one.service.renderIslands(input)
      await written()
      expect(renders.map((render) => render.name)).toEqual(['a', 'b'])

      const two = processService('two', storage)
      const replayed = await two.service.renderIslands(input)
      // Not rendered in the second process: both islands from the store
      expect(renders.map((render) => render.name)).toEqual(['a', 'b'])
      expect(replayed.islands.map((island) => island.cached)).toEqual([true, undefined, true])
      expect(replayed.islands.map(plain)).toEqual(kept.islands.map(plain))
      expect(replayed.head).toBe(kept.head)
      expect(replayed.context).toBe(kept.context)
      expect(replayed.cacheControl).toBe(kept.cacheControl)
      // What the render gave (its state: keep:seen as its islands wrote it, though no definition of it was made here)
      expect(kept.head).toBe(first.head)
      expect(scripts(replayed.head)).toContain(
        '<script type="application/json" data-mariner="lighthouse" data-app="keep" nonce="n1">{"state":{"keep:seen":["b"]},"seen":[["keep:theme"],["shop:cart",[]]]}</script>',
      )
      expect(decodeContext(replayed.context)?.state).toEqual({ keep: { 'keep:seen': ['b'] } })
      expect(two.service.cacheStats()).toMatchObject({
        hits: 2,
        misses: 0,
        entries: 2,
        store: { hits: 2, misses: 0, failures: 0 },
      })
      // Kept in the second process too: its next page view asks the store nothing
      await two.service.renderIslands(input)
      expect(two.service.cacheStats()?.store).toMatchObject({ hits: 2, misses: 0 })
    })

    it('writes each record once, under a key that is a digest (no input in it), kept its maxAge in whole seconds', async () => {
      const { store, items, writes } = mapStore()
      const { service } = processService('one', store, { ...VARY, maxAge: 1.5 })
      await service.renderIslands({
        islands: [{ app: 'keep', props: { name: 'a' }, id: 'k1' }],
        request: { url: 'https://shop.test/p', headers: { cookie: 'region=secret-eu' } },
      })
      await written()
      expect(writes).toEqual([{ key: expect.stringMatching(/^mariner:render:v1:[0-9a-f]{2}:[0-9a-f]{62}$/), ttl: 2 }])
      const [text] = [...items.values()]
      expect(text).not.toContain('secret-eu')
      expect(JSON.parse(text!)).toMatchObject({ v: 1, h: '<p>keep a {"region":"eu"} [] undefined #k1</p>' })
    })

    it('asks the store once per island when the process has nothing, never when it has the render', async () => {
      const { store, reads } = mapStore()
      const { service } = processService('one', store)
      await service.renderIslands(input)
      expect(reads()).toBe(2)
      await service.renderIslands(input)
      expect(reads()).toBe(2)
      // In flight: the page views asking for an island meanwhile wait for the one lookup (and its render)
      keepRender = () => new Promise((resolve) => setTimeout(resolve, 10))
      const other = { islands: [{ app: 'keep', props: { name: 'c' } }] }
      await Promise.all([service.renderIslands(other), service.renderIslands(other)])
      expect(reads()).toBe(3)
    })

    it('renders again once the record is past its expiry, though the store still gives it', async () => {
      const { store } = mapStore()
      const one = processService('one', store, { maxAge: 0.02 })
      const island = { islands: [{ app: 'keep', props: { name: 'a' } }] }
      await one.service.renderIslands(island)
      await written()
      expect(
        (await processService('two', store, { maxAge: 0.02 }).service.renderIslands(island)).islands[0]!.cached,
      ).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 40))
      const three = processService('three', store, { maxAge: 0.02 })
      expect((await three.service.renderIslands(island)).islands[0]!.cached).toBeUndefined()
      expect(three.service.cacheStats()?.store).toMatchObject({ hits: 0, misses: 1 })
      expect(renders).toHaveLength(2)
    })

    it("takes what is not a record of this version as a miss: another version's, not JSON, not a record", async () => {
      for (const value of ['{"v":2,"e":9e15,"h":"<p>old</p>"}', 'not json', '{"v":1,"e":9e15}', 42, { v: 1 }]) {
        const { store } = mapStore(async () => value)
        const { service } = processService('one', store)
        const result = await service.renderIslands({ islands: [{ app: 'keep', props: { name: 'a' } }] })
        expect(result.islands[0], JSON.stringify(value)).toMatchObject({
          html: '<p>keep a {"region":"eu"} [] undefined</p>',
        })
        expect(result.islands[0]!.cached).toBeUndefined()
        expect(service.cacheStats()?.store).toMatchObject({ hits: 0, misses: 1, failures: 0 })
      }
    })

    it('renders when the store fails or answers late: a warning once per problem, the page on time', async () => {
      const warn = vi.mocked(console.warn)
      const failing = mapStore(async () => {
        throw new Error('ECONNREFUSED 127.0.0.1:6379\nat stack')
      })
      const one = processService('one', failing.store)
      for (const name of ['a', 'b']) {
        const result = await one.service.renderIslands({ islands: [{ app: 'keep', props: { name } }] })
        expect(result.islands[0]!.html).toBe(`<p>keep ${name} {"region":"eu"} [] undefined</p>`)
      }
      const said = () => warn.mock.calls.map(([message]) => String(message)).filter((line) => line.includes('store'))
      expect(said()).toEqual([
        '[mariner] render cache store: a read failed: ECONNREFUSED 127.0.0.1:6379 (the page goes on without it)',
      ])
      expect(one.service.cacheStats()?.store).toMatchObject({ failures: 2 })

      // An answer that never comes: the island renders after the store's timeout
      const late = mapStore(() => new Promise(() => {}))
      const two = processService('two', late.store, undefined, { cache: { store: late.store, storeTimeout: 20 } })
      const begin = performance.now()
      const result = await two.service.renderIslands({ islands: [{ app: 'keep', props: { name: 'c' } }] })
      expect(performance.now() - begin).toBeLessThan(500)
      expect(result.islands[0]!.html).toBe('<p>keep c {"region":"eu"} [] undefined</p>')
      expect(said()).toContain(
        '[mariner] render cache store: a read took longer than 20 ms (the page goes on without it)',
      )
    })

    it('leaves a store alone after 5 failures in a row, asks it again 10 s later', async () => {
      const failing = mapStore(async () => {
        throw new Error('down')
      })
      const now = vi.spyOn(Date, 'now')
      now.mockReturnValue(1_000_000)
      const { service } = processService('one', failing.store)
      for (let i = 0; i < 7; i++) await service.renderIslands({ islands: [{ app: 'keep', props: { name: `n${i}` } }] })
      expect(failing.reads()).toBe(5)
      // Skipped: the last two islands' reads, and the writes of the renders once it was left alone
      expect(service.cacheStats()?.store).toMatchObject({ failures: 5, skipped: 5, writes: 4 })
      now.mockReturnValue(1_010_001)
      await service.renderIslands({ islands: [{ app: 'keep', props: { name: 'n8' } }] })
      expect(failing.reads()).toBe(6)
      // It failed again: left alone at once
      await service.renderIslands({ islands: [{ app: 'keep', props: { name: 'n9' } }] })
      expect(failing.reads()).toBe(6)
    })

    it('takes a store only with getItem and setItem, a storeTimeout from 1 to 60000 ms', () => {
      expect(() => keepService(undefined, { cache: { store: {} as CacheStore } })).toThrow(
        'renderCache.store: an unstorage storage (getItem, setItem), got an object without them',
      )
      expect(() => keepService(undefined, { cache: { store: createStorage(), storeTimeout: 0 } })).toThrow(
        'renderCache.storeTimeout: a number of ms from 1 to 60000, got 0',
      )
    })

    describe.skipIf(!redisServerBinary())('over Redis (a redis-server of the test’s own)', () => {
      let redis: RedisDouble
      const stores: OpenedStore[] = []
      beforeAll(async () => {
        redis = await startRedis()
      })
      afterAll(async () => {
        await Promise.all(stores.map((store) => store.dispose()))
        await redis?.stop()
      })
      /** A store as `sail serve --cache-store redis://…` makes it in each process */
      const opened = async () => {
        const store = await openCacheStore(cacheStoreSpec(redis.url))
        stores.push(store)
        return store
      }

      it('replays the render of another process byte for byte, each record kept its maxAge in Redis', async () => {
        const { Redis } = await import('ioredis')
        const client = new Redis(redis.url)
        try {
          const one = processService('one', await opened(), VARY)
          const rendered = await one.service.renderIslands(input)
          await vi.waitFor(async () => expect(await client.keys('mariner:render:v1:*')).toHaveLength(2))
          for (const key of await client.keys('mariner:render:v1:*')) expect(await client.ttl(key)).toBe(60)
          renders = []
          const two = processService('two', await opened(), VARY)
          const replayed = await two.service.renderIslands(input)
          expect(renders).toEqual([])
          expect(replayed.islands.map((island) => island.cached)).toEqual([true, undefined, true])
          expect(replayed.islands.map(plain)).toEqual(rendered.islands.map(plain))
          expect(replayed.head).toBe(rendered.head)
          expect(replayed.context).toBe(rendered.context)
          expect(two.service.cacheStats()?.store).toMatchObject({ hits: 2, misses: 0, failures: 0 })
        } finally {
          client.disconnect()
        }
      })
    })
  })
})

describe('the render cache and Helm (server rendering, experimental)', () => {
  // routed: a defineRoutes table with a loader, its renders kept; reader: no route of its own in its manifest, reads
  // routed's by name, its renders kept too. Built cargo, no release records
  const routedSource = 'file:///dist/routed/server-r1.mjs'
  const loads: string[] = []
  const rendered: string[] = []
  const routedModule = (): ServerModule => {
    const helm = helmForApp('routed', { source: routedSource })
    const routes = helm.defineRoutes(
      { item: '/item/:id' },
      {
        load: {
          item: async ({ params }: { params: { id: string } }) => {
            loads.push(params.id)
            return `about ${params.id}`
          },
        },
      },
    )
    return {
      __mariner_source__: routedSource,
      navigator: {
        render: async () => {
          rendered.push('routed')
          return { html: `<p>${JSON.stringify(routes.current())}</p>` }
        },
      },
    }
  }
  const readerModule = (): ServerModule => {
    const helm = helmForApp('reader')
    return {
      navigator: {
        render: async () => {
          rendered.push('reader')
          return { html: `<p>${JSON.stringify(helm.helm('routed:item').get())}</p>` }
        },
      },
    }
  }
  const cached = { ssr: { server: 'server-r1.mjs', css: [], cache: { maxAge: 60 } } }
  const table = { tables: [{ kind: 'defineRoutes', file: 'src/routes.ts', routes: { item: '/item/:id' } }] }
  const helmService = () =>
    serviceOf({
      dist: {
        ...DIST,
        'routed/navigator.js': 'export const navigator = "routed"\n',
        'routed/mariner-manifest.json': JSON.stringify(manifest('routed', { cargo: 'build', ...cached, helm: table })),
        'routed/server-r1.mjs': 'server r1',
        'reader/navigator.js': 'export const navigator = "reader"\n',
        'reader/mariner-manifest.json': JSON.stringify(manifest('reader', { cargo: 'build', ...cached })),
        'reader/server-r1.mjs': 'server r1',
      },
      modules: {
        'routed/server-r1.mjs': async () => routedModule(),
        'reader/server-r1.mjs': async () => readerModule(),
      },
    })

  it("keeps an app's renders per route (its path, query, base and loaders' data), an app reading a route never", async () => {
    loads.length = 0
    rendered.length = 0
    const { service } = helmService()
    const call = (path: string) =>
      service.renderIslands({
        islands: [{ app: 'routed' }, { app: 'reader' }],
        request: { url: `https://shop.test${path}` },
      })
    const first = await call('/item/1')
    const second = await call('/item/1')
    expect(first.islands.map((island) => island.html)).toEqual([
      '<p>{"name":"item","params":{"id":"1"},"search":"","data":"about 1"}</p>',
      '<p>{"params":{"id":"1"}}</p>',
    ])
    expect(second.islands.map((island) => [island.html, island.cached])).toEqual(
      first.islands.map((island, index) => [island.html, index === 0 ? true : undefined]),
    )
    // Its loaders run for each page view (their data is in the key), its state script the same
    expect(second.head).toBe(first.head)
    expect(loads).toEqual(['1', '1'])
    for (const path of ['/item/2', '/item/1?x=1']) {
      const other = await call(path)
      expect(other.islands.map((island) => island.cached)).toEqual([undefined, undefined])
    }
    // The apps render in parallel: counted, not ordered
    expect([rendered.filter((app) => app === 'routed'), rendered.filter((app) => app === 'reader')]).toEqual([
      Array(3).fill('routed'),
      Array(4).fill('reader'),
    ])
  })

  it("never keeps a render whose router's error boundary caught an error (React Router's, on the server)", async () => {
    // A router's preparation as React Router's server entry gives it: its hydration data, with `errors` at /missing
    const source = 'file:///dist/caught/server-c1.mjs'
    const renders: string[] = []
    const caughtModule = (): ServerModule => {
      const helm = helmForApp('caught', { source })
      helm.serverRouter!(async ({ url }) => ({
        value: {},
        data:
          url?.pathname === '/missing'
            ? {
                loaderData: {},
                errors: { order: { status: 404, statusText: 'Not Found', data: 'gone', __type: 'RouteErrorResponse' } },
              }
            : { loaderData: { order: 'about 1' } },
      }))
      return {
        __mariner_source__: source,
        navigator: {
          render: async () => {
            renders.push(new URL(renderScope()!.url!).pathname)
            return { html: '<p>order</p>' }
          },
        },
      }
    }
    const { service } = serviceOf({
      dist: {
        ...DIST,
        'caught/navigator.js': 'export const navigator = "caught"\n',
        'caught/mariner-manifest.json': JSON.stringify(
          manifest('caught', {
            cargo: 'build',
            ssr: { server: 'server-c1.mjs', css: [], cache: { maxAge: 60 } },
            helm: { tables: [{ kind: 'react-router', file: 'src/App.tsx', routes: { order: '/:id' } }] },
          }),
        ),
        'caught/server-c1.mjs': 'server c1',
      },
      modules: { 'caught/server-c1.mjs': async () => caughtModule() },
    })
    const call = (path: string) =>
      service.renderIslands({ islands: [{ app: 'caught' }], request: { url: `https://shop.test${path}` } })
    const kept = [await call('/1'), await call('/1')].map((result) => result.islands[0]!.cached)
    const caught = [await call('/missing'), await call('/missing')].map((result) => result.islands[0]!)
    expect(kept).toEqual([undefined, true])
    expect(caught.map((island) => [island.html, island.cached])).toEqual([
      ['<p>order</p>', undefined],
      ['<p>order</p>', undefined],
    ])
    expect(renders).toEqual(['/1', '/missing', '/missing'])
  })
})

describe('a form the page answers in the render service (server rendering, experimental)', () => {
  const formService = () => {
    const ran: string[] = []
    const made = serviceOf({
      dist: {
        ...DIST,
        'form/navigator.js': 'export const navigator = "form"\n',
        'form/mariner-manifest.json': JSON.stringify(
          manifest('form', {
            cargo: 'build',
            ssr: { server: 'server-f1.mjs', css: [], cache: { maxAge: 60 } },
            helm: { tables: [{ kind: 'react-router', file: 'src/App.tsx', routes: { contact: '/contact' } }] },
          }),
        ),
        'form/server-f1.mjs': 'server f1',
      },
      modules: { 'form/server-f1.mjs': async () => formModule('form', ran) as unknown as ServerModule },
    })
    return { ...made, ran }
  }
  const request = (body: string, headers: Record<string, string> = {}) => ({
    url: 'https://shop.test/contact',
    method: 'POST',
    body,
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://shop.test', ...headers },
  })

  it("runs the route's action once for the page view: its data, its cookies, no-store; nothing kept", async () => {
    const { service, ran } = formService()
    const islands = [{ app: 'form' }, { app: 'form' }]
    // Kept for a GET (the app's policy)
    const get = () => service.renderIslands({ islands, request: { url: 'https://shop.test/contact' } })
    await get()
    const kept = await get()
    expect(kept.islands.map((island) => [island.cached, island.submitted])).toEqual([
      [true, undefined],
      [true, undefined],
    ])
    const result = await service.renderIslands({ islands, request: request('message=hi') })
    for (const island of result.islands) {
      expect(island.html).toContain('guest: got hi')
      expect(island).toMatchObject({ submitted: true })
      expect(island.cached).toBeUndefined()
    }
    expect(result.cookies).toEqual(['flash=sent; Path=/'])
    expect(result.cacheControl).toBe('no-store')
    expect(result.head).toContain('"actionData":{"contact":{"text":"got hi"}}')
    // The page view's next call takes it from the context
    const next = await service.renderIslands({ islands, request: request('message=hi'), context: result.context })
    expect(next.islands[0]!.html).toContain('guest: got hi')
    expect(next.cookies).toEqual([])
    expect(ran).toEqual(['hi'])
    expect((await get()).islands[0]!.html).toContain('guest: nothing sent')
  })

  it("names the action's redirect, its cookies with it; another site's form runs nothing", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { service, ran } = formService()
    const call = (body: string, headers?: Record<string, string>) =>
      service.renderIslands({ islands: [{ app: 'form' }], request: request(body, headers) })
    const gone = await call('go=/contact/1')
    expect(gone.islands[0]).toMatchObject({ submitted: true, redirect: 'https://shop.test/contact/1' })
    expect(gone.islands[0]!.html).toBeUndefined()
    expect(gone.cookies).toEqual(['flash=sent; Path=/'])
    const other = await call('message=hi', { origin: 'https://evil.test' })
    expect(other.islands[0]!.html).toContain('guest: nothing sent')
    expect(other.islands[0]!.submitted).toBeUndefined()
    expect(other.cookies).toEqual([])
    expect(ran).toEqual(['go /contact/1'])
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})

describe('apps importing other apps in the render service (server rendering, experimental)', () => {
  const lookup = (app: string) =>
    (globalThis as unknown as Record<symbol, RenderGlobal>)[Symbol.for('mariner.render')]!.navigator!(app) as
      | ServerModule
      | undefined
  /** nav's module: what it reads of cart's module and cargo while it renders (the cart module's own render's HTML) */
  const navModule: ServerModule = {
    navigator: {
      render: async (props: AnyProps, context: RenderContext) => {
        const cart = await lookup('cart')!.navigator!.render!({ name: 'from nav' }, context)
        return { html: `<nav>${String(props.name)} ${cart.html}</nav>` }
      },
    },
  }
  /**
   * nav: build cargo, its module imports cart (inline cargo, live c1) and bundles bundle (runtime cargo, no `ssr`).
   * hub imports plain (no server module); lost imports an app the dir lacks; stack imports nav (and so cart)
   */
  const dist: Record<string, string | null> = {
    ...DIST,
    'cart/style-c1.css': 'p{}',
    'cart/mariner-manifest.json': JSON.stringify(
      manifest('cart', { cargo: 'inline', ...ssr('server-c1.mjs', ['style-c1.css']), release: { id: 'c1', at: AT1 } }),
    ),
    '_releases/cart/c1/release.json': record('cart', 'c1', AT1, {
      entry: 'navigator-cccc3333.js',
      cargo: 'inline',
      ...ssr('server-c1.mjs', ['style-c1.css']),
    }),
    'nav/navigator.js': 'export const navigator = "nav"\n',
    'nav/mariner-manifest.json': JSON.stringify(
      manifest('nav', {
        cargo: 'build',
        ssr: { server: 'server-n1.mjs', css: [], imports: ['cart'], bundles: ['bundle'] },
      }),
    ),
    'nav/server-n1.mjs': 'server n1',
    'bundle/navigator.js': 'export const navigator = "bundle"\n',
    'bundle/mariner-manifest.json': JSON.stringify(manifest('bundle', { cargo: 'runtime' })),
    'bundle/cargo.mjs': 'export const cargo = () => ({})\n',
    'hub/navigator.js': 'export const navigator = "hub"\n',
    'hub/mariner-manifest.json': JSON.stringify(
      manifest('hub', { ssr: { server: 'server-h1.mjs', css: [], imports: ['plain'] } }),
    ),
    'hub/server-h1.mjs': 'server h1',
    'lost/navigator.js': 'export const navigator = "lost"\n',
    'lost/mariner-manifest.json': JSON.stringify(
      manifest('lost', { ssr: { server: 'server-l1.mjs', css: [], imports: ['nowhere'] } }),
    ),
    'lost/server-l1.mjs': 'server l1',
    'stack/navigator.js': 'export const navigator = "stack"\n',
    'stack/mariner-manifest.json': JSON.stringify(
      manifest('stack', { ssr: { server: 'server-s1.mjs', css: [], imports: ['nav'] } }),
    ),
    'stack/server-s1.mjs': 'server s1',
  }
  const setup = (more: Setup = {}) =>
    serviceOf({
      dist,
      modules: {
        'nav/server-n1.mjs': navModule,
        'hub/server-h1.mjs': serverModule('hub', 'h1'),
        'lost/server-l1.mjs': serverModule('lost', 'l1'),
        'stack/server-s1.mjs': serverModule('stack', 's1'),
      },
      cargoModules: { 'bundle/cargo.mjs': { cargo: () => ({ from: 'bundle live' }) } },
      ...more,
    })

  it("loads the imported app's module of the page view's release, runs its cargo and the bundled app's, embeds both", async () => {
    const { service, runs, imports } = setup()
    const result = await service.renderIslands({ islands: islands('nav'), nonce: 'n0nce' })
    // nav's render read cart's module, whose render read cart's cargo of the page view
    expect(result.islands).toEqual([
      {
        app: 'nav',
        id: 'i0',
        html: '<nav>n0 <p>cart c1 from nav {"from":"cart live"} #i0</p></nav>',
        attributes: { src: '/nav/navigator.js', ssr: '' },
        ms: expect.any(Number),
      },
    ])
    // cart's module first (code at nav's module scope may read it), once
    expect(imports).toEqual(['cart/server-c1.mjs', 'nav/server-n1.mjs'])
    expect(runs).toEqual(['cart live'])
    // cart's stylesheet (nav's HTML holds cart's) and both cargo scripts, for their code in the browser
    expect(result.head).toBe(
      [
        cssLink('cart', '/cart/style-c1.css', 'n0nce'),
        '<script type="application/json" data-mariner="cargo" data-app="cart" nonce="n0nce">{"from":"cart live"}</script>',
        '<script type="application/json" data-mariner="cargo" data-app="bundle" nonce="n0nce">{"from":"bundle live"}</script>',
      ].join('\n'),
    )
    expect(result.cacheControl).toBe('no-store')
    // The next call of the page view: the same releases and cargo, their head part given
    const context = decodeContext(result.context)!
    expect(context.releases).toEqual({ nav: null, cart: 'c1', bundle: null })
    expect(context.cargo).toEqual({ cart: { from: 'cart live' }, bundle: { from: 'bundle live' } })
    expect(context.apps).toEqual(['nav', 'cart', 'bundle'])
    const next = await service.renderIslands({ islands: islands('cart', 'nav'), context: result.context })
    expect(next.head).toBe('')
    expect(next.islands.map((island) => island.html)).toEqual([
      '<p>cart c1 n0 {"from":"cart live"} #i0</p>',
      '<nav>n1 <p>cart c1 from nav {"from":"cart live"} #i1</p></nav>',
    ])
    expect(runs).toEqual(['cart live'])
  })

  it('gives an imported app that is also an app of the call its own head part, once', async () => {
    const { service, runs } = setup()
    const result = await service.renderIslands({ islands: islands('nav', 'cart') })
    expect(runs).toEqual(['cart live'])
    expect(result.head.match(/data-app="cart"/g)).toHaveLength(1)
    expect(result.head.match(/data-mariner-css="cart"/g)).toHaveLength(1)
    expect(result.islands.map((island) => island.error)).toEqual([undefined, undefined])
  })

  it('follows what an imported app imports, and keeps a page that already has a cargo script from a second one', async () => {
    const { service, imports } = setup()
    const result = await service.renderIslands({ islands: islands('stack'), embedded: ['bundle'] })
    expect(result.islands[0]!.html).toBe('<p>stack s1 n0 null #i0</p>')
    expect(imports).toEqual(['cart/server-c1.mjs', 'nav/server-n1.mjs', 'stack/server-s1.mjs'])
    expect(result.head).toContain('data-app="cart"')
    expect(result.head).not.toContain('data-app="bundle"')
    expect(decodeContext(result.context)!.apps).toEqual(['stack', 'nav', 'cart', 'bundle'])
  })

  it('falls back, naming why, when an imported app cannot load: no server module, not in the dir, a failed import', async () => {
    const { service } = setup()
    const result = await service.renderIslands({ islands: islands('hub', 'lost', 'shop') })
    expect(result.islands.map(({ html, error, attributes }) => ({ html, error, attributes }))).toEqual([
      {
        html: undefined,
        error:
          'hub imports navigator:plain, which the server cannot load for this page view: plain has no server module: build it with ssr: true',
        attributes: { src: '/hub/navigator.js' },
      },
      {
        html: undefined,
        error:
          'lost imports navigator:nowhere, which the server cannot load for this page view: nowhere is not in the dist dir',
        attributes: { src: '/lost/navigator.js' },
      },
      { html: '<p>shop v2 n2 {"from":"shop live"} #i2</p>', error: undefined, attributes: expect.any(Object) },
    ])
    const failing = setup({
      modules: { 'nav/server-n1.mjs': navModule, 'cart/server-c1.mjs': () => Promise.reject(new Error('boom')) },
    })
    const broken = await failing.service.renderIslands({ islands: islands('nav') })
    expect(broken.islands[0]!.error).toBe(
      'nav imports navigator:cart, which the server cannot load for this page view: boom',
    )
  })

  it("takes the imported app's release by the request's choice: a canary's side, its own module", async () => {
    const canaryDist: Record<string, string | null> = {
      ...dist,
      'nav/mariner-manifest.json': JSON.stringify(
        manifest('nav', { cargo: 'build', ssr: { server: 'server-n1.mjs', css: [], imports: ['shop'] } }),
      ),
    }
    const shopV1 = serverModule('shop', 'v1')
    const shopV2 = serverModule('shop', 'v2')
    const { service } = serviceOf({
      dist: canaryDist,
      canary: { shop: { release: 'v1', share: 50 } },
      modules: {
        'nav/server-n1.mjs': {
          navigator: {
            render: async () => ({
              html: lookup('shop') === shopV1 ? 'shop v1' : lookup('shop') === shopV2 ? 'shop v2' : '?',
            }),
          },
        },
        'shop/server-v1.mjs': shopV1,
        'shop/server-v2.mjs': shopV2,
      },
    })
    const side = async (which: 'canary' | 'live') =>
      service.renderIslands({
        islands: islands('nav'),
        request: { headers: { cookie: `${SEED_COOKIE}=${seedFor('shop', which)}` } },
      })
    const onCanary = await side('canary')
    expect(onCanary.islands[0]!.html).toBe('shop v1')
    expect(onCanary.head).toContain('/shop/style-v1.css')
    expect(decodeContext(onCanary.context)!.releases.shop).toBe('v1')
    expect(onCanary.cacheControl).toBe('no-store')
    expect((await side('live')).islands[0]!.html).toBe('shop v2')
  })

  it("links the imported app's stylesheets in a streamed call's start part", async () => {
    const { service } = setup()
    const parts: RenderStreamPart[] = []
    for await (const part of service.renderIslandsStream({ islands: islands('nav') })) parts.push(part)
    expect(parts[0]).toEqual({
      type: 'start',
      head: [modulePreload('/nav/navigator.js'), cssLink('cart', '/cart/style-c1.css')].join('\n'),
    })
    const app = parts[1]
    if (app?.type !== 'app') throw new Error('no app part')
    expect(app.head).not.toContain('stylesheet')
    expect(app.head).toContain('data-app="cart"')
  })

  it('warms the imported modules before the modules importing them', async () => {
    const { service, imports } = setup()
    await service.warm()
    expect(imports.indexOf('cart/server-c1.mjs')).toBeLessThan(imports.indexOf('nav/server-n1.mjs'))
    expect(imports.indexOf('nav/server-n1.mjs')).toBeLessThan(imports.indexOf('stack/server-s1.mjs'))
  })
})

describe("a page's key for the proxy's cache of whole pages (server rendering, experimental)", () => {
  // tile: two releases (t1 live), its renders kept for 60 s by accept-language and the region cookie, importing part
  // (p1, no policy of its own: it renders inside tile's islands); side: no records, kept 20 s; shop: no policy
  const tileSsr = {
    ssr: {
      server: 'server-t1.mjs',
      css: [],
      imports: ['part'],
      cache: { maxAge: 60, vary: { headers: ['accept-language'], cookies: ['region'] } },
    },
  }
  const KEY_DIST: Record<string, string | null> = {
    ...DIST,
    'tile/navigator.js': 'export const navigator = "tile"\n',
    'tile/mariner-manifest.json': JSON.stringify(manifest('tile', { ...tileSsr, release: { id: 't1', at: AT2 } })),
    'tile/server-t1.mjs': 'server t1',
    'tile/server-t0.mjs': 'server t0',
    '_releases/tile/t1/release.json': record('tile', 't1', AT2, { entry: 'navigator-tttt1111.js', ...tileSsr }, false),
    '_releases/tile/t0/release.json': record(
      'tile',
      't0',
      AT1,
      { entry: 'navigator-tttt0000.js', ...tileSsr, ssr: { ...tileSsr.ssr, server: 'server-t0.mjs' } },
      false,
    ),
    'part/navigator.js': 'export const navigator = "part"\n',
    'part/mariner-manifest.json': JSON.stringify(
      manifest('part', { ...ssr('server-p1.mjs'), release: { id: 'p1', at: AT1 } }),
    ),
    'part/server-p1.mjs': 'server p1',
    '_releases/part/p1/release.json': record(
      'part',
      'p1',
      AT1,
      { entry: 'navigator-pppp1111.js', ...ssr('server-p1.mjs') },
      false,
    ),
    '_releases/part/p0/release.json': record(
      'part',
      'p0',
      AT1,
      { entry: 'navigator-pppp0000.js', ...ssr('server-p1.mjs') },
      false,
    ),
    'side/navigator.js': 'export const navigator = "side"\n',
    'side/mariner-manifest.json': JSON.stringify(
      manifest('side', { ssr: { server: 'server-s1.mjs', css: [], cache: { maxAge: 20 } } }),
    ),
    'side/server-s1.mjs': 'server s1',
  }
  const request = (headers: Record<string, string> = {}) => ({
    url: 'https://shop.test/page?x=1',
    headers: { 'accept-language': 'de', cookie: 'region=eu; session=a', ...headers },
  })

  it('names each app’s release and server module, the request parts its vary names, the apps it imports', async () => {
    const { service } = serviceOf({ dist: KEY_DIST })
    const keyed = await service.pageKey(['tile', 'side', 'tile'], request())
    expect(keyed).toMatchObject({ maxAge: 20, releases: { tile: 't1', side: null } })
    expect(Object.keys(keyed!.releases)).toEqual(['tile', 'side'])
    expect(JSON.parse(keyed!.key)).toEqual([
      // The notes' digest: the same in every process noting the same (a store shared between processes)
      expect.stringMatching(/^[0-9a-f]{64}$/),
      ['tile', 't1', 'server-t1.mjs', ['de'], ['eu']],
      ['side', null, 'server-s1.mjs', [], []],
      ['part', 'p1', 'server-p1.mjs'],
    ])
    // Another session cookie, the same page; another language or region, another
    expect((await service.pageKey(['tile', 'side'], request({ cookie: 'region=eu; session=b' })))!.key).toBe(keyed!.key)
    expect((await service.pageKey(['tile', 'side'], request({ 'accept-language': 'fr' })))!.key).not.toBe(keyed!.key)
    expect((await service.pageKey(['tile', 'side'], request({ cookie: 'region=us' })))!.key).not.toBe(keyed!.key)
  })

  it('none for an app without a policy or not in the dir, an override that chose, a canary on', async () => {
    const { service } = serviceOf({ dist: KEY_DIST })
    expect(await service.pageKey(['tile', 'shop'], request())).toBeUndefined()
    expect(await service.pageKey(['tile', 'nowhere'], request())).toBeUndefined()
    expect(await service.pageKey([], request())).toBeUndefined()
    // Overrides off: the header chooses nothing, the live release renders
    expect(await service.pageKey(['tile'], request({ 'mariner-release': 'tile@t0' }))).toMatchObject({
      releases: { tile: 't1' },
    })
    const overrides = serviceOf({ dist: KEY_DIST, overrides: true }).service
    expect(await overrides.pageKey(['tile'], request({ 'mariner-release': 'tile@t0' }))).toBeUndefined()
    expect(await overrides.pageKey(['tile'], request())).toMatchObject({ releases: { tile: 't1' } })
    const canary = serviceOf({ dist: KEY_DIST, canary: { tile: { release: 't0', share: 50 } } }).service
    expect(await canary.pageKey(['tile'], request())).toBeUndefined()
    // A canary of an app the page's apps import; one at the live release is none
    const imported = serviceOf({ dist: KEY_DIST, canary: { part: { release: 'p0', share: 50 } } }).service
    expect(await imported.pageKey(['tile'], request())).toBeUndefined()
    const none = serviceOf({ dist: KEY_DIST, canary: { part: { release: 'p1', share: 50 } } }).service
    expect(await none.pageKey(['tile'], request())).toMatchObject({ releases: { tile: 't1' } })
  })
})
