import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DevServerNote } from '../server/dev/registry'
import type { RenderIslandsInput, RenderIslandsResult } from '../server/render/call'
import { type EndpointDouble, startEndpointDouble } from '../server/render/endpoint-double'
import { cssLink, embeddedCargo } from '../server/render/page'
import { NUXT_CONTEXT } from './context'
import { createNuxtServerWith, marinerNitroPluginWith } from './create-server'
import { createNuxtServer, marinerNitroPlugin, marinerServeHandler } from './server'

const SRC = 'https://cdn.test/mfe'

/** A renderer answering each island with its app's HTML; `result` changes an answer */
const fakeRenderer = (
  result: (input: RenderIslandsInput, call: number) => Partial<RenderIslandsResult> = () => ({}),
) => {
  const calls: RenderIslandsInput[] = []
  return {
    calls,
    renderIslands: vi.fn(async (input: RenderIslandsInput): Promise<RenderIslandsResult> => {
      const call = calls.push(input)
      const apps = [...new Set(input.islands.map((island) => island.app))]
      return {
        islands: input.islands.map(({ app, id, props }) => ({
          app,
          ...(id !== undefined && { id }),
          html: `<p>${app} ${JSON.stringify(props ?? {})}</p>`,
          attributes: { src: `${SRC}/${app}/navigator-a.js`, ssr: '' },
          ms: 1,
        })),
        head: input.context
          ? ''
          : apps.map((app) => cssLink(app, `${SRC}/${app}/style.css`, input.nonce)).join('') +
            (input.cargo && !input.embedded
              ? Object.entries(input.cargo)
                  .map(([app, data]) => embeddedCargo(app, data))
                  .join('')
              : ''),
        context: `${apps.join('+')}#${call}`,
        cacheControl: 'no-cache',
        cookies: [],
        ...result(input, call),
      }
    }),
  }
}

/** An h3 event of Nuxt 4 (Node's request and response) */
const nodeEvent = (
  headers: Record<string, string>,
  url = '/shop/7?x=1',
  set: Record<string, string | string[]> = {},
) => {
  const out = new Map<string, string | string[]>(Object.entries(set))
  const res = {
    getHeader: (name: string) => out.get(name.toLowerCase()),
    setHeader: (name: string, value: string | string[]) => out.set(name.toLowerCase(), value),
  }
  const req = { headers: { host: 'shop.test', ...headers }, url, socket: {} }
  return { event: { node: { req, res }, path: url, context: {} as Record<PropertyKey, unknown> }, out }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('createNuxtServer', () => {
  it('renders the islands Vue meets in one pass in one call per app, with the request’s URL, seed and nonce', async () => {
    const renderer = fakeRenderer()
    const server = createNuxtServer({ base: '/shop' }, renderer)
    const { event } = nodeEvent({
      cookie: 'mariner_seed=visitorseed; other=1',
      'x-forwarded-proto': 'https',
      'content-security-policy': "script-src 'nonce-abc'",
    })
    const [first, second, cart] = await Promise.all([
      server.island(event, { name: 'shop', id: 'one', props: { a: 1 } }),
      server.island(event, { name: 'shop', id: 'two' }),
      server.island(event, { name: 'cart', id: 'cart', base: '/cart' }),
    ])
    expect(renderer.calls).toHaveLength(2)
    expect(renderer.calls[0]).toMatchObject({
      islands: [
        { app: 'shop', id: 'one', props: { a: 1 } },
        { app: 'shop', id: 'two' },
      ],
      request: { url: 'https://shop.test/shop/7?x=1' },
      seed: 'visitorseed',
      nonce: 'abc',
      base: '/shop',
    })
    expect(renderer.calls[1]).toMatchObject({ islands: [{ app: 'cart', id: 'cart' }], base: '/cart' })
    expect(renderer.calls[0]!.request!.headers).toMatchObject({ cookie: 'mariner_seed=visitorseed; other=1' })
    // The call's head part with its first island
    expect(first).toEqual({
      attributes: { src: `${SRC}/shop/navigator-a.js`, ssr: '' },
      html: '<p>shop {"a":1}</p>',
      head: [
        {
          tag: 'link',
          attributes: { rel: 'stylesheet', href: `${SRC}/shop/style.css`, 'data-mariner-css': 'shop', nonce: 'abc' },
        },
      ],
    })
    expect(second).toEqual({
      attributes: { src: `${SRC}/shop/navigator-a.js`, ssr: '' },
      html: '<p>shop {}</p>',
      head: [],
    })
    expect(cart.head).toHaveLength(1)
  })

  it('chains an app’s later islands (another pass) to its earlier call’s context; another request is another page view', async () => {
    const renderer = fakeRenderer()
    const server = createNuxtServer({}, renderer)
    const { event } = nodeEvent({})
    await server.island(event, { name: 'shop', id: 'one' })
    const late = await server.island(event, { name: 'shop', id: 'late' })
    expect(renderer.calls.map((call) => call.context)).toEqual([undefined, 'shop#1'])
    expect(late.head).toEqual([])
    // A drawn seed, the same for both calls
    expect(renderer.calls[1]!.seed).toBe(renderer.calls[0]!.seed)

    await server.island(nodeEvent({}).event, { name: 'shop', id: 'one' })
    expect(renderer.calls[2]!.context).toBeUndefined()
    expect(renderer.calls[2]!.seed).not.toBe(renderer.calls[0]!.seed)
  })

  it('sets the drawn seed’s cookie once per page view, after the page’s own cookies', async () => {
    const renderer = fakeRenderer((input) => ({ cookies: [`mariner_seed=${input.seed}; Path=/`] }))
    const server = createNuxtServer({}, renderer)
    const { event, out } = nodeEvent({}, '/', { 'set-cookie': 'session=1' })
    await Promise.all([
      server.island(event, { name: 'shop', id: 'a' }),
      server.island(event, { name: 'cart', id: 'b' }),
    ])
    expect(out.get('set-cookie')).toEqual(['session=1', `mariner_seed=${renderer.calls[0]!.seed}; Path=/`])
  })

  it('makes the page’s Cache-Control the strictest of its own and the renders’, with Vary: Cookie unless no-store', async () => {
    const server = createNuxtServer({}, fakeRenderer())
    const cached = nodeEvent({}, '/', { 'cache-control': 'public, max-age=60', vary: 'Accept-Encoding' })
    await server.island(cached.event, { name: 'shop', id: 'a' })
    expect(cached.out.get('cache-control')).toBe('no-cache')
    expect(cached.out.get('vary')).toBe('Accept-Encoding, Cookie')

    const stored = createNuxtServer(
      {},
      fakeRenderer(() => ({ cacheControl: 'no-store' })),
    )
    const page = nodeEvent({}, '/', { 'cache-control': 'private, max-age=60' })
    await stored.island(page.event, { name: 'shop', id: 'a' })
    expect(page.out.get('cache-control')).toBe('no-store, private')
    expect(page.out.has('vary')).toBe(false)

    // Overrides: the release header too
    const overrides = createNuxtServer({ overrides: true }, fakeRenderer())
    const other = nodeEvent({})
    await overrides.island(other.event, { name: 'shop', id: 'a' })
    expect(other.out.get('vary')).toBe('Cookie, Mariner-Release')
  })

  it('gives an island’s redirect with islandRedirects, the first of the page view’s, the response never stored', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const going = () =>
      fakeRenderer((input) => ({
        islands: input.islands.map(({ app, props }) => ({
          app,
          attributes: { src: `${SRC}/${app}/navigator-a.js` },
          error: 'redirected',
          redirect: String(props?.to),
          ms: 1,
        })),
      }))
    const ask = (islandRedirects: boolean, ...targets: string[]) => {
      const server = createNuxtServer({ islandRedirects }, going())
      const { event, out } = nodeEvent({}, '/shop/7?x=1', { 'cache-control': 'public, max-age=60' })
      return Promise.all(
        targets.map((to, n) => server.island(event, { name: 'shop', id: `i${n}`, props: { to } })),
      ).then((answers) => ({ redirects: answers.map((answer) => answer.redirect), out }))
    }
    const { redirects, out } = await ask(true, 'http://shop.test/shop/7?x=1#top', 'http://shop.test/login', '/later')
    // The page itself is nowhere to go
    expect(redirects).toEqual([undefined, '/login', undefined])
    expect(out.get('cache-control')).toBe('no-store')
    expect((await ask(true, 'https://id.test/in')).redirects).toEqual(['https://id.test/in'])
    const off = await ask(false, 'http://shop.test/login')
    expect(off.redirects).toEqual([undefined])
    expect(off.out.get('cache-control')).toBe('no-cache')
    // A redirect is no failure
    expect(warn).not.toHaveBeenCalled()
  })

  it('renders at the URL the visitor asked under an app.baseURL, which h3 1 takes off the event’s path', async () => {
    const renderer = fakeRenderer()
    const { event } = nodeEvent({}, '/shop/7?x=1')
    Object.assign(event.node.req, { originalUrl: '/app/shop/7?x=1' })
    await createNuxtServer({ base: '/app/shop' }, renderer).island(event, { name: 'shop', id: 'a' })
    expect(renderer.calls[0]).toMatchObject({ request: { url: 'http://shop.test/app/shop/7?x=1' }, base: '/app/shop' })
  })

  it('works with a fetch request and response (an h3 event of another runtime)', async () => {
    const renderer = fakeRenderer((input) => ({ cookies: [`mariner_seed=${input.seed}`] }))
    const server = createNuxtServer({}, renderer)
    const headers = new Headers()
    const event = {
      req: new Request('https://shop.test/a?b=1', { headers: { 'x-nonce': 'n1' } }),
      res: { headers },
      context: {},
    }
    const answer = await server.island(event, { name: 'shop', id: 'a' })
    expect(answer.html).toBe('<p>shop {}</p>')
    expect(renderer.calls[0]).toMatchObject({ request: { url: 'https://shop.test/a?b=1' }, nonce: 'n1' })
    expect(headers.get('cache-control')).toBe('no-cache')
    expect(headers.getSetCookie()).toEqual([`mariner_seed=${renderer.calls[0]!.seed}`])
  })

  it('takes a node:http response that has a headers object of its own (h3 1 on Bun) for Node’s', async () => {
    const server = createNuxtServer({}, fakeRenderer())
    const { event, out } = nodeEvent({})
    const answer = await server.island(Object.assign(event, { res: { headers: {} as Headers } }), {
      name: 'shop',
      id: 'a',
    })
    expect(answer.html).toBe('<p>shop {}</p>')
    expect(out.get('cache-control')).toBe('no-cache')
  })

  it('gives a client-only island’s cargo once per app: a later call of the app sends it as embedded', async () => {
    const renderer = fakeRenderer()
    const server = createNuxtServer({}, renderer)
    const { event } = nodeEvent({})
    const client = await server.island(event, { name: 'shop', id: 'a', ssr: false, cargo: { n: 1 } })
    expect(client).toEqual({
      attributes: {},
      head: [
        {
          tag: 'script',
          attributes: { type: 'application/json', 'data-mariner': 'cargo', 'data-app': 'shop' },
          text: '{"n":1}',
        },
      ],
    })
    expect(await server.island(event, { name: 'shop', id: 'b', ssr: false, cargo: { n: 2 } })).toEqual({
      attributes: {},
      head: [],
    })
    expect(await server.island(event, { name: 'cart', id: 'c', ssr: false })).toEqual({ attributes: {}, head: [] })
    expect(renderer.calls).toEqual([])

    await server.island(event, { name: 'shop', id: 'd' })
    expect(renderer.calls[0]).toMatchObject({ cargo: { shop: { n: 1 } }, embedded: ['shop'] })
  })

  it('leaves the islands of a call that failed to the browser, with a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const server = createNuxtServer(
      {},
      {
        renderIslands: () => Promise.reject(new Error('down')),
      },
    )
    const { event } = nodeEvent({}, '/page')
    expect(await server.island(event, { name: 'shop', id: 'a' })).toEqual({ attributes: {}, head: [] })
    expect(warn.mock.calls[0]![0]).toBe("[mariner] nuxt /page: shop's islands left to the browser:")
  })

  it('refuses a base that is no path', () => {
    expect(() => createNuxtServer({ base: 'shop' })).toThrow(TypeError)
    const server = createNuxtServer({}, fakeRenderer())
    return expect(server.island(nodeEvent({}).event, { name: 'shop', id: 'a', base: '?x' })).rejects.toThrow(TypeError)
  })
})

describe('over HTTP (url, MARINER_RENDER_URL)', () => {
  let endpoint: EndpointDouble
  beforeAll(async () => {
    endpoint = await startEndpointDouble({ secret: 's3cret' })
  })
  afterAll(() => endpoint.close())
  afterEach(() => {
    endpoint.calls.length = 0
  })

  it('renders a page view’s islands through the endpoint: one call per app and pass, chained, the headers set', async () => {
    const server = createNuxtServer({}, undefined, {
      MARINER_RENDER_URL: endpoint.url,
      MARINER_RENDER_SECRET: 's3cret',
    })
    const { event, out } = nodeEvent({ 'x-forwarded-proto': 'https', authorization: 'Basic visitor' }, '/shop/7', {
      'cache-control': 'private, max-age=60',
    })
    const [first, second] = await Promise.all([
      server.island(event, { name: 'shop', id: 'one', props: { a: 1 } }),
      server.island(event, { name: 'shop', id: 'two' }),
    ])
    expect(endpoint.calls).toHaveLength(1)
    const [call] = endpoint.calls
    expect(call!.headers.authorization).toBe('Bearer s3cret')
    expect(call!.body.request).toEqual({ url: 'https://shop.test/shop/7', headers: {} })
    expect(first).toEqual({
      attributes: { src: 'https://cdn.test/mfe/shop/navigator-a.js', ssr: '' },
      html: '<p>shop {"a":1}</p>',
      head: [
        {
          tag: 'link',
          attributes: { rel: 'stylesheet', href: 'https://cdn.test/mfe/shop/style.css', 'data-mariner-css': 'shop' },
        },
      ],
    })
    expect(second.head).toEqual([])
    // The seed the endpoint drew, the answer's no-store; the server decides overrides: no Vary with no-store
    expect(out.get('set-cookie')).toEqual([`mariner_seed=${call!.body.seed}; Path=/; SameSite=Lax`])
    expect(out.get('cache-control')).toBe('no-store, private')
    // A later island: the app's context carried
    await server.island(event, { name: 'shop', id: 'three' })
    expect(endpoint.calls[1]!.body.context).toBe('apps:shop')
  })

  it('leaves the islands to the browser when the endpoint fails: no ssr, their fallbacks, one warning per page view', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const server = createNuxtServer({ url: endpoint.url, secret: 's3cret', timeout: 100 }, undefined, {})
    const { event } = nodeEvent({}, '/page')
    const answers = await Promise.all([
      server.island(event, { name: 'shop', id: 'a', props: { delay: 400 } }),
      server.island(event, { name: 'cart', id: 'b', props: { status: 502 } }),
    ])
    expect(answers).toEqual([
      { attributes: {}, head: [] },
      { attributes: {}, head: [] },
    ])
    expect(warn).toHaveBeenCalledTimes(1)
    // Without any endpoint: one warning in the process, none per page view
    const none = createNuxtServer({}, undefined, {})
    await none.island(nodeEvent({}).event, { name: 'shop', id: 'a' })
    await none.island(nodeEvent({}).event, { name: 'shop', id: 'a' })
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls[1]![0]).toMatch(/nuxt: no render endpoint/)
  })

  it('refuses dist and url together', () => {
    expect(() => createNuxtServer({ dist: 'dist', url: endpoint.url })).toThrow(/dist and url are both given/)
  })

  it('stays over HTTP when the server has SAIL_DIST: a build without dist never renders in process', async () => {
    vi.stubEnv('SAIL_DIST', '/srv/dist')
    vi.stubEnv('MARINER_RENDER_URL', endpoint.url)
    vi.stubEnv('MARINER_RENDER_SECRET', 's3cret')
    const hooks = new Map<string, (...args: never[]) => unknown>()
    marinerNitroPlugin({ rootBase: 'mfe' })({ hooks: { hook: (name, run) => hooks.set(name, run) } })
    const { event } = nodeEvent({})
    ;(hooks.get('request') as (event: unknown) => void)(event)
    const server = event.context[NUXT_CONTEXT] as ReturnType<typeof createNuxtServer>
    expect((await server.island(event, { name: 'shop', id: 'a' })).html).toBe('<p>shop {}</p>')
    expect(endpoint.calls).toHaveLength(1)
  })
})

describe('on an edge preset (server-edge.ts: the workerd and edge-light conditions)', () => {
  it('renders over HTTP; dist leaves the islands to the browser with one warning; serve answers that it needs Node', async () => {
    const edge = await import('./server-edge')
    const endpoint = await startEndpointDouble()
    try {
      const server = edge.createNuxtServer({ url: endpoint.url }, undefined, {})
      const { event } = nodeEvent({})
      expect((await server.island(event, { name: 'shop', id: 'a' })).html).toBe('<p>shop {}</p>')
      expect(endpoint.calls).toHaveLength(1)
    } finally {
      await endpoint.close()
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const hooks = new Map<string, (...args: never[]) => unknown>()
    edge.marinerNitroPlugin({ dist: '/nowhere/dist' })({ hooks: { hook: (name, run) => hooks.set(name, run) } })
    for (const path of ['/one', '/two']) {
      const { event } = nodeEvent({}, path)
      ;(hooks.get('request') as (event: unknown) => void)(event)
      const server = event.context[NUXT_CONTEXT] as ReturnType<typeof createNuxtServer>
      expect(await server.island(event, { name: 'shop', id: 'a' })).toEqual({ attributes: {}, head: [] })
    }
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toMatch(/nuxt: dist renders in Node’s runtime only \(this preset/)
    expect(() => edge.marinerServeHandler({})()).toThrow(/serve needs a Node preset/)
  })
})

describe('over a Unix domain socket (socket, MARINER_RENDER_SOCKET)', () => {
  it('calls the endpoint on the socket on a Node preset; an edge preset calls the URL with one warning', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mnu-'))
    const socket = path.join(dir, 'r.sock')
    const onSocket = await startEndpointDouble({ secret: 's3cret', socket })
    const overTcp = await startEndpointDouble({ secret: 's3cret' })
    try {
      // The option, then the server's environment (the plugin's, read at run time)
      const server = createNuxtServer({ url: onSocket.url, socket }, undefined, { MARINER_RENDER_SECRET: 's3cret' })
      expect((await server.island(nodeEvent({}).event, { name: 'shop', id: 'a' })).html).toBe('<p>shop {}</p>')
      vi.stubEnv('MARINER_RENDER_URL', 'https://mariner.test/mfe/_mariner/render')
      vi.stubEnv('MARINER_RENDER_SECRET', 's3cret')
      vi.stubEnv('MARINER_RENDER_SOCKET', socket)
      const hooks = new Map<string, (...args: never[]) => unknown>()
      marinerNitroPlugin({ rootBase: 'mfe' })({ hooks: { hook: (name, run) => hooks.set(name, run) } })
      const { event } = nodeEvent({})
      ;(hooks.get('request') as (event: unknown) => void)(event)
      const plugged = event.context[NUXT_CONTEXT] as ReturnType<typeof createNuxtServer>
      expect((await plugged.island(event, { name: 'cart', id: 'b' })).html).toBe('<p>cart {}</p>')
      expect(onSocket.calls.map((call) => [call.body.islands[0]!.app, call.headers.host])).toEqual([
        ['shop', 'mariner.test'],
        ['cart', 'mariner.test'],
      ])

      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const edge = await import('./server-edge')
      const onEdge = edge.createNuxtServer({ url: overTcp.url }, undefined, {
        MARINER_RENDER_SECRET: 's3cret',
        MARINER_RENDER_SOCKET: socket,
      })
      for (const page of ['/one', '/two']) {
        expect((await onEdge.island(nodeEvent({}, page).event, { name: 'shop', id: 'a' })).html).toBe('<p>shop {}</p>')
      }
      expect(overTcp.calls).toHaveLength(2)
      expect(onSocket.calls).toHaveLength(2)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0]![0]).toMatch(/nuxt: MARINER_RENDER_SOCKET \(socket\) needs Node's runtime/)
    } finally {
      vi.unstubAllEnvs()
      await onSocket.close()
      await overTcp.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('marinerNitroPlugin', () => {
  it('puts the Mariner server on every request’s context, closed with Nitro', () => {
    const hooks = new Map<string, (...args: never[]) => unknown>()
    marinerNitroPlugin({ dist: 'nowhere' })({ hooks: { hook: (name, run) => hooks.set(name, run) } })
    const event = { context: {} as Record<PropertyKey, unknown> }
    ;(hooks.get('request') as (event: unknown) => void)(event)
    const server = event.context[NUXT_CONTEXT] as { island: unknown; close: () => void }
    expect(typeof server.island).toBe('function')
    // Closing a server that never rendered makes no renderer
    expect(() => (hooks.get('close') as () => void)()).not.toThrow()
  })
})

describe('marinerServeHandler', () => {
  it('answers the dist dir’s files on Nuxt’s Node request, as sail serve does', async () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-nuxt-serve-'))
    fs.mkdirSync(path.join(dist, 'mfe'))
    fs.writeFileSync(path.join(dist, 'mfe/hello.js'), 'export const hello = 1\n')
    // The server's SAIL_DIST over the dir the module resolved as Nuxt built
    vi.stubEnv('SAIL_DIST', dist)
    const handler = marinerServeHandler({ dist: '/built/elsewhere', rootBase: '/mfe/' })
    expect(handler.__is_handler__).toBe(true)
    const server = http.createServer((req, res) => void handler({ node: { req, res }, context: {} }))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as AddressInfo
      const answer = await fetch(`http://127.0.0.1:${port}/mfe/hello.js`)
      expect(answer.status).toBe(200)
      expect(answer.headers.get('cache-control')).toBe('no-cache')
      expect(await answer.text()).toBe('export const hello = 1\n')
      expect((await fetch(`http://127.0.0.1:${port}/mfe/missing.js`)).status).toBe(404)
    } finally {
      server.close()
      fs.rmSync(dist, { recursive: true, force: true })
    }
    await expect(handler({ context: {} })).rejects.toThrow(/needs a Node server/)
  })

  it('answers with a fetch response where Nuxt 4’s server is not Node’s (Nitro 2’s bun and Deno presets)', async () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-nuxt-serve-'))
    fs.mkdirSync(path.join(dist, 'mfe'))
    fs.writeFileSync(path.join(dist, 'mfe/hello.js'), 'export const hello = 1\n')
    vi.stubEnv('SAIL_DIST', dist)
    try {
      const handler = marinerServeHandler({ dist: '/built/elsewhere', rootBase: 'mfe' })
      // unenv's stand-ins: their writeHead takes no array, which is what the Node listener writes
      const writeHead = vi.fn()
      const ask = (method: string, headers: Record<string, string | string[]> = {}) => {
        const req = { url: '/mfe/hello.js', method, headers: { host: 'nuxt.test', ...headers }, socket: {} }
        const node = { req, res: { writeHead } } as unknown as NonNullable<Parameters<typeof handler>[0]['node']>
        return handler({ node, context: {} }) as Promise<Response>
      }
      const answer = await ask('GET')
      expect(answer).toBeInstanceOf(Response)
      expect(answer.headers.get('content-type')).toMatch(/^(text|application)\/javascript/)
      expect(answer.headers.get('cache-control')).toBe('no-cache')
      expect(await answer.text()).toBe('export const hello = 1\n')
      const etag = answer.headers.get('etag')!
      expect((await ask('GET', { 'if-none-match': etag, 'x-list': ['a', 'b'] })).status).toBe(304)
      expect(await (await ask('HEAD')).text()).toBe('')
      expect(writeHead).not.toHaveBeenCalled()
    } finally {
      fs.rmSync(dist, { recursive: true, force: true })
    }
  })

  it('answers Nuxt 5’s fetch request (h3 2: event.req) with the handler’s response', async () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-nuxt-serve-'))
    fs.mkdirSync(path.join(dist, 'mfe'))
    fs.writeFileSync(path.join(dist, 'mfe/hello.js'), 'export const hello = 1\n')
    vi.stubEnv('SAIL_DIST', dist)
    try {
      const handler = marinerServeHandler({ dist: '/built/elsewhere', rootBase: 'mfe' })
      const answer = (await handler({ req: new Request('http://nuxt.test/mfe/hello.js'), context: {} }))!
      expect(answer).toBeInstanceOf(Response)
      expect(answer.status).toBe(200)
      expect(answer.headers.get('cache-control')).toBe('no-cache')
      expect(await answer.text()).toBe('export const hello = 1\n')
      const head = (await handler({
        req: new Request('http://nuxt.test/mfe/hello.js', { method: 'HEAD' }),
        context: {},
      }))!
      expect([head.status, await head.text()]).toEqual([200, ''])
      expect((await handler({ req: new Request('http://nuxt.test/mfe/missing.js'), context: {} }))!.status).toBe(404)
    } finally {
      fs.rmSync(dist, { recursive: true, force: true })
    }
  })
})

describe('in development (nuxt dev): a running sail dev', () => {
  let endpoint: EndpointDouble
  beforeAll(async () => {
    endpoint = await startEndpointDouble({ rootBase: 'mfe', origin: 'http://localhost:3000' })
  })
  afterAll(() => endpoint.close())
  beforeEach(() => {
    endpoint.calls.length = 0
  })

  /** The double as a noted sail dev: its origin and root base */
  const noted = (): DevServerNote => ({
    v: 1,
    pid: process.pid,
    url: new URL(endpoint.url).origin,
    rootBase: 'mfe',
    cwd: process.cwd(),
    started: 1,
  })

  it('renders through it (no secret); the runtime’s script is its importmap.js, first in the page’s head', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const found = vi.fn((_rootBase?: string) => noted())
    const server = createNuxtServerWith(
      undefined,
      { rootBase: '/mfe/', dev: true, runtime: '/mfe/mariner-island.js' },
      undefined,
      { MARINER_RENDER_SECRET: 'not for sail dev' },
      undefined,
      found,
    )
    const { event } = nodeEvent({})
    expect(await server.island(event, { name: 'shop', id: 'a', props: { a: 1 } })).toMatchObject({
      attributes: { src: 'http://localhost:3000/mfe/shop/navigator-a.js', ssr: '' },
      html: '<p>shop {"a":1}</p>',
    })
    expect(endpoint.calls).toHaveLength(1)
    expect(endpoint.calls[0]!.headers.authorization).toBeUndefined()
    expect(found).toHaveBeenCalledWith('mfe')
    const origin = new URL(endpoint.url).origin
    expect(log.mock.calls).toEqual([
      [`[mariner] nuxt: the islands render with sail dev at ${origin}/mfe (its sources)`],
    ])
    // A classic script: the map and React's preamble before the page's modules, then the runtime it loads
    expect(server.runtimeScript()).toBe(`<script src="${origin}/mfe/importmap.js?island"></script>`)

    // The plugin: Nitro's render:html puts it first in each page's <head>
    const hooks = new Map<string, (...args: never[]) => unknown>()
    marinerNitroPluginWith(undefined, { rootBase: 'mfe', dev: true }, undefined, () => noted())({
      hooks: { hook: (name, run) => hooks.set(name, run) },
    })
    const html = { head: ['<meta charset="utf-8">'] }
    ;(hooks.get('render:html') as (html: { head: string[] }) => void)(html)
    expect(html.head).toEqual([`<script src="${origin}/mfe/importmap.js?island"></script>`, '<meta charset="utf-8">'])
  })

  it('with none running: dist in process, else nothing with one warning; the runtime’s own script; found later, used', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const running: { note?: DevServerNote } = {}
    const find = (rootBase?: string) => (rootBase === 'mfe' ? running.note : undefined)
    const inProcess = fakeRenderer()
    const withDist = createNuxtServerWith(
      () => Promise.resolve({ createMarinerRenderer: () => inProcess as never }),
      { dist: '/work/mfe/dist', rootBase: 'mfe', dev: true, runtime: '/mfe/mariner-island.js' },
      undefined,
      {},
      undefined,
      find,
    )
    expect((await withDist.island(nodeEvent({}).event, { name: 'shop', id: 'a' })).html).toBe('<p>shop {}</p>')
    expect(inProcess.calls).toHaveLength(1)
    expect(withDist.runtimeScript()).toBe('<script type="module" async src="/mfe/mariner-island.js"></script>')
    expect(warn).not.toHaveBeenCalled()

    const without = createNuxtServerWith(undefined, { rootBase: 'mfe', dev: true }, undefined, {}, undefined, find)
    for (const page of ['/one', '/two']) {
      expect(await without.island(nodeEvent({}, page).event, { name: 'shop', id: 'a' })).toEqual({
        attributes: {},
        head: [],
      })
    }
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toMatch(/nuxt: no sail dev runs on this machine/)
    // runtime: false (none given): no script
    expect(without.runtimeScript()).toBe('')
    const hooks = new Map<string, (...args: never[]) => unknown>()
    marinerNitroPluginWith(
      undefined,
      { rootBase: 'mfe', dev: true },
      undefined,
      find,
    )({
      hooks: { hook: (name, run) => hooks.set(name, run) },
    })
    const html = { head: ['<meta charset="utf-8">'] }
    ;(hooks.get('render:html') as (html: { head: string[] }) => void)(html)
    expect(html.head).toEqual(['<meta charset="utf-8">'])

    // Started now: the next request renders through it
    running.note = noted()
    expect((await without.island(nodeEvent({}, '/three').event, { name: 'shop', id: 'a' })).html).toBe('<p>shop {}</p>')
    expect(endpoint.calls).toHaveLength(1)
  })

  it('not with an endpoint of its own (url, MARINER_RENDER_URL), a renderer, or outside development', async () => {
    const find = vi.fn(() => noted())
    const elsewhere = await startEndpointDouble({ rootBase: 'other' })
    try {
      const own = (options: Parameters<typeof createNuxtServerWith>[1], env: Record<string, string> = {}) =>
        createNuxtServerWith(undefined, options, undefined, env, undefined, find).island(nodeEvent({}).event, {
          name: 'shop',
          id: 'a',
        })
      await own({ url: elsewhere.url, dev: true })
      await own({ dev: true }, { MARINER_RENDER_URL: elsewhere.url })
      await own({ url: elsewhere.url })
      expect(elsewhere.calls).toHaveLength(3)
      const renderer = fakeRenderer()
      await createNuxtServerWith(undefined, { dev: true }, renderer, {}, undefined, find).island(nodeEvent({}).event, {
        name: 'shop',
        id: 'a',
      })
      expect(renderer.calls).toHaveLength(1)
      // No dev: no render:html hook
      const hooks = new Map<string, unknown>()
      marinerNitroPluginWith(
        undefined,
        { url: elsewhere.url },
        undefined,
        find,
      )({
        hooks: { hook: (name, run) => hooks.set(name, run) },
      })
      expect([...hooks.keys()]).toEqual(['request', 'close'])
    } finally {
      await elsewhere.close()
    }
    expect(find).not.toHaveBeenCalled()
    expect(endpoint.calls).toHaveLength(0)
  })

  it('finds it by its note (createNuxtServer, Node’s entry)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-nuxt-dev-'))
    vi.stubEnv('TMPDIR', tmp)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { noteDevServer } = await import('../server/dev/registry')
    const remove = noteDevServer({ url: new URL(endpoint.url).origin, rootBase: 'mfe', cwd: process.cwd() })
    try {
      const server = createNuxtServer({ rootBase: 'mfe', dev: true }, undefined, {})
      expect((await server.island(nodeEvent({}).event, { name: 'shop', id: 'a' })).html).toBe('<p>shop {}</p>')
      expect(endpoint.calls).toHaveLength(1)
    } finally {
      remove()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
