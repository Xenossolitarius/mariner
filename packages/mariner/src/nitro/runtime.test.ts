import { describe, it, expect, afterEach, vi } from 'vitest'
import { signOverride } from '../server/releases/signing'
import type { BundledFile } from '../server/serve/files'
import { contentTag } from '../server/utils/sha256'
import { cacheKeyOf, createMarinerMiddleware, createMarinerRoute, type NitroEventLike } from './runtime'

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

describe('createMarinerMiddleware', () => {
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
