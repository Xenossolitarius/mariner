import { describe, it, expect, afterEach, vi } from 'vitest'
import { createStorage } from 'unstorage'
import { signOverride } from '../server/releases/signing'
import type { BundledFile } from '../server/serve/files'
import { contentTag } from '../server/utils/sha256'
import {
  bundledServerModules,
  cacheKeyOf,
  createMarinerMiddleware,
  createMarinerPlugin,
  createMarinerRoute,
  type MarinerRouteOptions,
  type NitroEventLike,
} from './runtime'

// What the Nitro module mounts, with h3's event faked: the route handler and the middleware in front

const text = (content: string): BundledFile => ({
  size: content.length,
  etag: contentTag(content),
  load: async () => ({ default: content }),
})
const manifest = (release: string) =>
  JSON.stringify({
    name: 'app1',
    entry: 'navigator.js',
    exports: ['navigator'],
    files: [],
    cargo: 'runtime',
    release: { id: release, at: '2026-12-02T00:00:00.000Z' },
  })
const FILES: Record<string, BundledFile> = {
  'app1/navigator.js': text('export const navigator = {}\n'),
  'app1/mariner-manifest.json': text(manifest('v2')),
  'app1/cargo.js': text('export const cargo = () => ({})\n'),
  '_releases/app1/v1/release.json': text(
    JSON.stringify({
      version: 1,
      app: 'app1',
      id: 'v1',
      at: '2026-12-01T00:00:00.000Z',
      cargo: true,
      manifest: { ...JSON.parse(manifest('v1')), entry: 'navigator-11111111.js' },
    }),
  ),
  '_releases/app1/v1/cargo.js': { size: 1, etag: 'cargo001' },
}
const CARGO = {
  'app1/cargo.js': { cargo: () => ({ from: 'live' }) },
  '_releases/app1/v1/cargo.js': { cargo: () => ({ from: 'v1' }) },
}

const eventOf = (request: Request, context: NitroEventLike['context'] = {}): NitroEventLike => ({
  req: request,
  context,
  res: { headers: new Headers(), errHeaders: new Headers() },
})
const body = async (response: Response) => response.text()

describe('cacheKeyOf', () => {
  it('reads what a cache rule keys, as ocache keys it', () => {
    expect(cacheKeyOf({})).toEqual({ cookies: [], headers: [], query: [] })
    expect(
      cacheKeyOf({
        varies: ['Mariner-Release', 'Origin'],
        allowCookies: ['session', 'mariner_release'],
        allowQuery: ['mariner'],
      }),
    ).toEqual({ cookies: ['session', 'mariner_release'], headers: ['mariner-release', 'origin'], query: ['mariner'] })
    // `varies: ['cookie']` keys the whole Cookie header; allowCookies wins over it
    expect(cacheKeyOf({ varies: ['cookie'] })).toEqual({ cookies: true, headers: [], query: [] })
    expect(cacheKeyOf({ varies: ['cookie'], allowCookies: ['a'] }).cookies).toEqual(['a'])
    expect(cacheKeyOf({ allowQuery: true, allowAuthorization: true })).toEqual({
      cookies: [],
      headers: ['authorization', 'proxy-authorization'],
      query: true,
    })
  })
})

describe('createMarinerRoute', () => {
  afterEach(() => {
    delete process.env.SAIL_OVERRIDE_SECRET
    delete process.env.SAIL_ORIGIN_AUTHORIZATION
    vi.unstubAllGlobals()
  })

  it('with an origin: reads the files over fetch (with the Authorization of the environment), runs only the bundled cargo', async () => {
    process.env.SAIL_ORIGIN_AUTHORIZATION = 'Bearer origin-token'
    const asked: { url: string; authorization: string | null; extra: string | null }[] = []
    const texts: Record<string, string> = {
      'app1/navigator.js': 'export const navigator = {}\n',
      'app1/mariner-manifest.json': manifest('v2'),
      // On the origin, never fetched: the server runs its own
      'app1/cargo.js': 'export const cargo = () => ({ from: "the origin" })\n',
      '_releases/mariner-releases.json': JSON.stringify({
        version: 1,
        apps: { app1: { current: 'v2', canary: null, releases: [{ id: 'v1' }] } },
      }),
    }
    vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
      const headers = new Headers(init.headers)
      const file = input.pathname.replace(/^\/static\//, '')
      asked.push({ url: input.href, authorization: headers.get('authorization'), extra: headers.get('x-extra') })
      return Object.hasOwn(texts, file) ? new Response(texts[file]) : new Response(null, { status: 404 })
    })
    const route = createMarinerRoute({
      origin: 'https://origin.test/static/',
      originHeaders: { 'X-Extra': 'yes' },
      releaseTtl: 0,
      files: {},
      cargo: { 'app1/cargo.js': CARGO['app1/cargo.js'] },
    })
    const response = await route(eventOf(new Request('http://localhost/app1/cargo-data.js')))
    expect(await body(response)).toBe('export default {"from":"live"};\n')
    expect(await body(await route(eventOf(new Request('http://localhost/app1/navigator.js'))))).toBe(
      'export const navigator = {}\n',
    )
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.every((one) => one.authorization === 'Bearer origin-token' && one.extra === 'yes')).toBe(true)
    expect(asked.some((one) => one.url.endsWith('/cargo.js'))).toBe(false)
    expect(asked.every((one) => one.url.startsWith('https://origin.test/static/'))).toBe(true)
  })

  it('answers from the bundled files and cargo, with the request as it came in', async () => {
    const route = createMarinerRoute({ files: FILES, cargo: CARGO, overrides: true })
    // A cache rule narrows event.req to what it keys: the middleware kept the request as it came in
    const original = new Request('http://localhost/app1/cargo-data.js', { headers: { 'Mariner-Release': 'app1@v1' } })
    const narrowed = new Request('http://localhost/app1/cargo-data.js')
    const response = await route(eventOf(narrowed, { marinerRequest: original }))
    expect(await body(response)).toBe('export default {"from":"v1"};\n')
    // CORS is the middleware's
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect((await route(eventOf(new Request('http://localhost/_releases/app1/v1/release.json')))).status).toBe(404)
    // No release index unless asked for
    expect((await route(eventOf(new Request('http://localhost/_mariner/releases')))).status).toBe(404)
    const indexed = createMarinerRoute({ files: FILES, cargo: CARGO, releaseIndex: true })
    const index = await indexed(eventOf(new Request('http://localhost/_mariner/releases')))
    expect(index.status).toBe(200)
    expect(JSON.parse(await body(index)).version).toBe(1)
  })

  it('takes what the matched cache rule keys (with the config`s cache defaults)', async () => {
    const route = createMarinerRoute({
      files: FILES,
      cargo: CARGO,
      overrides: true,
      cacheDefaults: { varies: ['mariner-release'] },
    })
    const request = () => new Request('http://localhost/app1/cargo-data.js')
    const keyed = await route(
      eventOf(request(), { routeRules: { cache: { maxAge: 60, allowCookies: ['mariner_release'] } } }),
    )
    expect(keyed.headers.get('cache-control')).toBeNull()
    const unkeyed = await route(eventOf(request(), { routeRules: { cache: { maxAge: 60, varies: [] } } }))
    expect(unkeyed.headers.get('cache-control')).toBe('no-store')
    const none = await route(eventOf(request()))
    expect(none.headers.get('cache-control')).toBe('no-store')
  })

  it('reads SAIL_OVERRIDE_SECRET when it runs: then only signed overrides count', async () => {
    process.env.SAIL_OVERRIDE_SECRET = 'route-secret'
    const route = createMarinerRoute({ files: FILES, cargo: CARGO, overrides: true })
    const ask = (value: string) =>
      route(
        eventOf(
          new Request('http://localhost/app1/cargo-data.js', { headers: { 'Mariner-Release': `app1@${value}` } }),
        ),
      )
    expect(await body(await ask('v1'))).toBe('export default {"from":"live"};\n')
    const signed = signOverride('route-secret', 'app1', 'v1', Math.floor(Date.now() / 1000) + 600)
    expect(await body(await ask(signed))).toBe('export default {"from":"v1"};\n')
  })
})

/** An ssr app (`shop`) the route renders with a server module of the test's: the props' name and the page base */
const SSR_MANIFEST = JSON.stringify({
  version: 1,
  name: 'shop',
  entry: 'navigator.js',
  exports: ['navigator'],
  files: ['server-Ss00Ss00.mjs'],
  integrity: {},
  navigators: [],
  shared: {},
  cargo: null,
  links: 'pinned',
  ssr: { server: 'server-Ss00Ss00.mjs', css: [] },
})
const SSR_FILES: Record<string, BundledFile> = {
  'shop/navigator.js': text('export const navigator = {}\n'),
  'shop/mariner-manifest.json': text(SSR_MANIFEST),
  // Listed by its tag, no content: the bundled module is imported
  'shop/server-Ss00Ss00.mjs': { size: 10, etag: 'server01' },
}
const imported: string[] = []
const SERVER_MODULES = {
  'shop/server-Ss00Ss00.mjs': async () => {
    imported.push('shop')
    return {
      navigator: {
        render: async (props: { name?: string }) => ({ html: `<p>${props.name ?? 'nobody'}</p>` }),
      },
    }
  },
}
const rendering = (options: Partial<MarinerRouteOptions> = {}) =>
  createMarinerRoute({
    rootBase: 'cdn',
    files: SSR_FILES,
    cargo: {},
    serverModules: SERVER_MODULES,
    loadRender: () => import('../server/render/handler-part'),
    ...options,
  })
const renderCall = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('http://localhost/cdn/_mariner/render', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })

describe('createMarinerPlugin (Node presets)', () => {
  it('starts the handler when the server starts: warming, then ready; stopping from the stop signal and the close hook', async () => {
    const route = createMarinerRoute({ files: FILES, cargo: CARGO, warm: 'modules' })
    const hooks: (() => void)[] = []
    const before = { SIGTERM: process.listeners('SIGTERM'), SIGINT: process.listeners('SIGINT') }
    // Another listener answers the signal (srvx's graceful shutdown): the plugin's only says stopping
    const graceful = () => {}
    process.on('SIGTERM', graceful)
    try {
      createMarinerPlugin(route)({ hooks: { hook: (_name, fn) => hooks.push(fn) } })
      const handler = route.start()
      expect(route.start()).toBe(handler)
      expect((await handler.warmed).cargo).toBe(1)
      const ready = () => route(eventOf(new Request('http://localhost/_mariner/ready')))
      expect(await (await ready()).json()).toEqual({ status: 'ready' })
      process.emit('SIGTERM')
      const stopping = await ready()
      expect(stopping.status).toBe(503)
      expect(await stopping.json()).toEqual({ status: 'stopping' })
      expect(hooks).toHaveLength(1)
    } finally {
      for (const signal of ['SIGTERM', 'SIGINT'] as const) {
        for (const listener of process.listeners(signal)) {
          if (!before[signal].includes(listener)) process.removeListener(signal, listener)
        }
      }
    }
  })

  it('a route without the plugin makes its handler on the first request and warms nothing unless told', async () => {
    const route = createMarinerRoute({ files: FILES, cargo: CARGO })
    expect(await (await route(eventOf(new Request('http://localhost/_mariner/ready')))).json()).toEqual({
      status: 'ready',
    })
    expect(await route.start().warmed).toMatchObject({ level: 'none', cargo: 0 })
  })
})

describe('bundledServerModules', () => {
  it('imports a bundled server module; one the build left out is an error naming why', async () => {
    const load = bundledServerModules(SERVER_MODULES)
    expect(await (await load('shop/server-Ss00Ss00.mjs', { size: 1, etag: 'x' })).navigator?.render?.({}, {})).toEqual({
      html: '<p>nobody</p>',
    })
    await expect(load('shop/server-Other000.mjs', { size: 1, etag: 'x' })).rejects.toThrow(
      'shop/server-Other000.mjs is not in the server build (build the server again)',
    )
    await expect(bundledServerModules({}, 'live')('a/server-A.mjs', { size: 1, etag: 'x' })).rejects.toThrow(
      "serverModules: 'live' bundles the live and canary releases' only",
    )
  })
})

describe('createMarinerRoute, rendering', () => {
  afterEach(() => {
    delete process.env.SAIL_RENDER_SECRET
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('answers the render endpoint with the bundled server modules, the secret from the environment', async () => {
    process.env.SAIL_RENDER_SECRET = 'nitro-secret'
    const route = rendering({ render: true })
    const call = { islands: [{ app: 'shop', props: { name: 'Ada' } }] }
    expect((await route(eventOf(renderCall(call)))).status).toBe(401)
    const answer = await route(eventOf(renderCall(call, { Authorization: 'Bearer nitro-secret' })))
    expect(answer.status).toBe(200)
    const result = (await answer.json()) as { islands: { html?: string; attributes: Record<string, string> }[] }
    expect(result.islands[0]).toMatchObject({
      html: '<p>Ada</p>',
      attributes: { src: '/cdn/shop/navigator.js', ssr: '' },
    })
    // Never served: the server module is the server's
    expect((await route(eventOf(new Request('http://localhost/cdn/shop/server-Ss00Ss00.mjs')))).status).toBe(404)
  })

  it("gives a cache's store from Nitro's storage by the mount's name: another server's render is replayed", async () => {
    process.env.SAIL_RENDER_SECRET = 'nitro-secret'
    // The shop keeping its renders: a minute, nothing varied
    const kept = JSON.stringify({
      ...JSON.parse(SSR_MANIFEST),
      ssr: { server: 'server-Ss00Ss00.mjs', css: [], cache: { maxAge: 60 } },
    })
    const files = { ...SSR_FILES, 'shop/mariner-manifest.json': text(kept) }
    const storage = createStorage()
    const asked: string[] = []
    const useKV = (name: string) => {
      asked.push(name)
      return storage
    }
    const call = renderCall(
      { islands: [{ app: 'shop', props: { name: 'Kai' } }] },
      { Authorization: 'Bearer nitro-secret' },
    )
    const first = rendering({ files, render: true, renderCache: { store: 'renders' }, storage: useKV })
    const one = (await (await first(eventOf(call.clone()))).json()) as { islands: { html?: string; cached?: true }[] }
    expect(one.islands[0]).toMatchObject({ html: '<p>Kai</p>' })
    expect(one.islands[0]!.cached).toBeUndefined()
    // Another server (another process, another isolate): its own memory empty, the store's record replayed
    const second = rendering({ files, render: true, renderCache: { store: 'renders' }, storage: useKV })
    const two = (await (await second(eventOf(call.clone()))).json()) as { islands: { html?: string; cached?: true }[] }
    expect(two.islands[0]).toMatchObject({ html: '<p>Kai</p>', cached: true })
    expect(asked).toEqual(['renders', 'renders'])
    expect((await storage.getKeys()).some((key) => key.startsWith('mariner:render:v1:'))).toBe(true)
    // Without Nitro's storage (a handler built before the store was named): said when the handler is made
    const unbuilt = rendering({ files, render: true, renderCache: { store: 'renders' } })
    await expect(async () => unbuilt(eventOf(call.clone()))).rejects.toThrow(
      `the cache store "renders" needs Nitro's storage (build the server again)`,
    )
  })

  it('says once when the render endpoint has no secret; the option`s secret is used before the environment`s', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const route = rendering({ render: { secret: 'baked' } })
    expect((await route(eventOf(renderCall({ islands: [] }, { Authorization: 'Bearer baked' })))).status).toBe(200)
    expect(warn).not.toHaveBeenCalled()
    const open = rendering({ render: true })
    expect((await open(eventOf(renderCall({ islands: [{ app: 'shop' }] })))).status).toBe(200)
    expect(warn.mock.calls.flat().join('\n')).toContain('SAIL_RENDER_SECRET is not set')
  })

  it("proxies the site's paths with the request h3 gives it (a cache rule's, narrowed), Mariner's with the one kept", async () => {
    const asked: Request[] = []
    vi.stubGlobal('fetch', async (request: Request) => {
      asked.push(request)
      return new Response(
        '<html><head></head><body><mariner-island ssr name="shop" props=\'{"name":"Bo"}\'>…</mariner-island></body></html>',
        {
          headers: { 'Content-Type': 'text/html' },
        },
      )
    })
    const route = rendering({ proxy: 'http://site.test', loadProxy: () => import('../server/proxy/handler-part') })
    // As a cache rule hands it over: only what it keys (no session cookie)
    const original = new Request('http://localhost/shop/1', { headers: { Cookie: 'session=s; mariner_seed=abc' } })
    const narrowed = Object.assign(
      new Request('http://localhost/shop/1', { headers: { Cookie: 'mariner_seed=abc' } }),
      {
        ip: '203.0.113.9',
      },
    )
    const page = await route(eventOf(narrowed, { marinerRequest: original }))
    expect(await page.text()).toContain('<p>Bo</p>')
    expect(asked).toHaveLength(1)
    expect(asked[0]!.url).toBe('http://site.test/shop/1')
    expect(asked[0]!.headers.get('cookie')).toBe('mariner_seed=abc')
    expect(asked[0]!.headers.get('x-forwarded-for')).toBe('203.0.113.9')
    expect(asked[0]!.headers.get('mariner-proxy')).toBe('1')
    // Mariner's own URLs: the request as it came in, never the site
    const own = await route(
      eventOf(new Request('http://localhost/cdn/shop/navigator.js'), {
        marinerRequest: new Request('http://localhost/cdn/shop/navigator.js'),
      }),
    )
    expect(await own.text()).toBe('export const navigator = {}\n')
    expect(asked).toHaveLength(1)
    expect(imported).toContain('shop')
  })
})

describe('createMarinerRoute, the site`s WebSockets', () => {
  const handshake = (path: string, headers: Record<string, string> = { Upgrade: 'websocket' }) =>
    new Request(`http://localhost${path}`, { headers })
  const proxying = (options: Partial<MarinerRouteOptions> = {}) =>
    rendering({
      proxy: 'http://site.test',
      loadProxy: () => import('../server/proxy/handler-part'),
      webSockets: true,
      ...options,
    })
  const hooksOf = (response: Response) => (response as Response & { crossws?: { upgrade: unknown } }).crossws

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('answers a handshake to a path of the site`s with the hooks, the same ones each time; the site is not asked', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const route = proxying()
    const answer = await route(eventOf(handshake('/live')))
    expect(answer.status).toBe(426)
    expect(answer.headers.get('upgrade')).toBe('websocket')
    expect(hooksOf(answer)?.upgrade).toBeTypeOf('function')
    expect(hooksOf(await route(eventOf(handshake('/other'))))).toBe(hooksOf(answer))
    expect(fetch).not.toHaveBeenCalled()
  })

  it('leaves the rest as requests: Mariner`s paths, another protocol, a server that takes no WebSockets', async () => {
    const asked: string[] = []
    vi.stubGlobal('fetch', async (request: Request) => {
      asked.push(new URL(request.url).pathname)
      return new Response('from the site', { headers: { 'Content-Type': 'text/plain' } })
    })
    const route = proxying()
    const own = await route(eventOf(handshake('/cdn/shop/navigator.js')))
    expect(hooksOf(own)).toBeUndefined()
    expect(await own.text()).toBe('export const navigator = {}\n')
    const h2c = await route(eventOf(handshake('/page', { Upgrade: 'h2c' })))
    expect(hooksOf(h2c)).toBeUndefined()
    expect(await h2c.text()).toBe('from the site')
    const off = await proxying({ webSockets: false })(eventOf(handshake('/live')))
    expect(hooksOf(off)).toBeUndefined()
    expect(await off.text()).toBe('from the site')
    expect(asked).toEqual(['/page', '/live'])
  })

  it('stopping() ends the tunnels', async () => {
    const close = vi.fn()
    const listener = Object.assign(vi.fn(), { close })
    const route = proxying({ loadUpgrade: async () => ({ createUpgradeListener: () => listener }) })
    const request = handshake('/live')
    const node = { req: {}, upgrade: { socket: { on: vi.fn() }, head: Buffer.alloc(0) } }
    Object.assign(request, { runtime: { node } })
    const answer = await route(eventOf(request))
    const hooks = hooksOf(answer) as { upgrade: (request: Request) => Promise<unknown> }
    expect(await hooks.upgrade(request)).toEqual({ handled: true })
    expect(listener).toHaveBeenCalledWith(node.req, node.upgrade.socket, node.upgrade.head)
    expect(close).not.toHaveBeenCalled()
    route.stopping()
    expect(close).toHaveBeenCalledOnce()
  })
})

describe('createMarinerMiddleware', () => {
  it('leaves the render endpoint and the probes alone: no preflight, no CORS, nothing kept', async () => {
    const middleware = createMarinerMiddleware({ plainPaths: ['/cdn/_mariner/render', '/cdn/_mariner/ready'] })
    const probe = eventOf(new Request('http://localhost/cdn/_mariner/ready', { headers: { Origin: 'https://a.test' } }))
    const ready = (await middleware(probe, () => new Response('{"status":"ready"}'))) as Response
    expect(ready.headers.get('access-control-allow-origin')).toBeNull()
    expect(probe.context.marinerRequest).toBeUndefined()
    const preflight = new Request('http://localhost/cdn/_mariner/render', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.test', 'Access-Control-Request-Method': 'POST' },
    })
    const event = eventOf(preflight)
    const answer = (await middleware(event, () => new Response(null, { status: 405 }))) as Response
    expect(answer.status).toBe(405)
    expect(answer.headers.get('access-control-allow-origin')).toBeNull()
    expect(event.context.marinerRequest).toBeUndefined()
    expect(event.res.errHeaders.get('access-control-allow-origin')).toBeNull()
    // Every other path of Mariner's as before
    const other = (await middleware(
      eventOf(new Request('http://localhost/cdn/shop/navigator.js', { headers: { Origin: 'https://host.test' } })),
      () => new Response('x'),
    )) as Response
    expect(other.headers.get('access-control-allow-origin')).toBe('https://host.test')
  })

  it('answers a preflight', async () => {
    const middleware = createMarinerMiddleware()
    const request = new Request('http://localhost/app1/navigator.js', {
      method: 'OPTIONS',
      headers: { Origin: 'https://host.test', 'Access-Control-Request-Headers': 'mariner-release' },
    })
    const response = (await middleware(eventOf(request), () => {
      throw new Error('not reached')
    })) as Response
    expect(response.status).toBe(204)
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'access-control-allow-origin': 'https://host.test',
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET, HEAD',
      'access-control-allow-headers': 'mariner-release',
      'access-control-max-age': '600',
      vary: 'Origin',
    })
  })

  it('keeps the request, and adds CORS to what comes back: a Response, a cache`s 304, an error h3 answers', async () => {
    const middleware = createMarinerMiddleware()
    const request = new Request('http://localhost/app1/navigator.js', { headers: { Origin: 'https://host.test' } })
    const event = eventOf(request)
    const response = (await middleware(
      event,
      () => new Response('x', { headers: { Vary: 'Cookie, Mariner-Release' } }),
    )) as Response
    expect(event.context.marinerRequest).toBe(request)
    expect(response.headers.get('access-control-allow-origin')).toBe('https://host.test')
    expect(response.headers.get('access-control-allow-credentials')).toBe('true')
    expect(response.headers.get('vary')).toBe('Cookie, Mariner-Release, Origin')
    expect(event.res.errHeaders.get('access-control-allow-origin')).toBe('https://host.test')

    const notModified = { status: 304, headers: new Headers({ Vary: 'Origin' }) }
    expect(await middleware(eventOf(request), () => notModified)).toBe(notModified)
    expect(notModified.headers.get('access-control-allow-origin')).toBe('https://host.test')
    expect(notModified.headers.get('vary')).toBe('Origin')

    const anyOrigin = (await middleware(
      eventOf(new Request('http://localhost/a.js')),
      () => new Response('x'),
    )) as Response
    expect(anyOrigin.headers.get('access-control-allow-origin')).toBe('*')
    expect(anyOrigin.headers.get('access-control-allow-credentials')).toBeNull()
  })

  it('answers no CORS with cors: false', async () => {
    const middleware = createMarinerMiddleware({ cors: false })
    const request = new Request('http://localhost/app1/navigator.js', {
      method: 'OPTIONS',
      headers: { Origin: 'https://host.test' },
    })
    const event = eventOf(request)
    const response = (await middleware(event, () => new Response(null, { status: 405 }))) as Response
    expect(response.status).toBe(405)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(event.context.marinerRequest).toBe(request)
    expect(event.res.errHeaders.get('access-control-allow-origin')).toBeNull()
  })

  it('keeps Mariner`s Cache-Control and Vary over what route rules leave for h3 to put in their place', async () => {
    const middleware = createMarinerMiddleware()
    const event = eventOf(new Request('http://localhost/app1/navigator.js'))
    // A cache rule's max-age, a cors rule's Vary
    event.res.headers.set('Cache-Control', 'public, max-age=60, s-maxage=60')
    event.res.headers.set('Vary', 'origin')
    const own = (await middleware(
      event,
      () => new Response('x', { headers: { 'Cache-Control': 'no-cache', Vary: 'Cookie, Mariner-Release' } }),
    )) as Response
    expect(own.headers.get('cache-control')).toBe('no-cache')
    expect(own.headers.get('vary')).toBe('Cookie, Mariner-Release, Origin')
    expect(event.res.headers.has('cache-control')).toBe(false)
    expect(event.res.headers.has('vary')).toBe(false)
    // Left to the cache rule (a per-request response it keys): its Cache-Control goes through
    const left = eventOf(new Request('http://localhost/app1/cargo-data.js'))
    left.res.headers.set('Cache-Control', 'public, max-age=60, s-maxage=60')
    await middleware(left, () => new Response('x'))
    expect(left.res.headers.get('cache-control')).toBe('public, max-age=60, s-maxage=60')
  })
})
