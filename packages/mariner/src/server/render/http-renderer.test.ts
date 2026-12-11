import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EnvHttpProxyAgent, fetch as undiciFetch, getGlobalDispatcher, setGlobalDispatcher } from 'undici'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { RenderIslandsInput } from './call'
import { type EndpointDouble, startEndpointDouble } from './endpoint-double'
import {
  createHttpRenderer,
  FORWARD_HEADERS,
  HTTP_RENDER_TIMEOUT,
  httpRenderSettings,
  NoRenderUrl,
  rootBaseOfUrl,
} from './http-renderer'
import { socketFetch } from './socket-fetch'

let endpoint: EndpointDouble
beforeAll(async () => {
  endpoint = await startEndpointDouble({ secret: 's3cret' })
})
afterAll(() => endpoint.close())
afterEach(() => {
  endpoint.calls.length = 0
  vi.restoreAllMocks()
})

const input = (
  islands: RenderIslandsInput['islands'],
  extra: Partial<RenderIslandsInput> = {},
): RenderIslandsInput => ({
  islands,
  request: {
    url: 'https://shop.test/catalog',
    headers: {
      cookie: 'mariner_seed=abc; session=1',
      'user-agent': 'test',
      authorization: 'Basic visitor',
      'x-tenant': 'acme',
      'accept-language': ['en', 'de'],
    },
  },
  seed: 'abc',
  ...extra,
})

describe('httpRenderSettings', () => {
  it('takes the environment’s MARINER_RENDER_* variables, the options over them', () => {
    const env = {
      MARINER_RENDER_URL: ' https://mariner.test/mfe/_mariner/render ',
      MARINER_RENDER_SECRET: 'from-env',
      MARINER_RENDER_TIMEOUT: '2.5',
    }
    expect(httpRenderSettings({}, 'test', env)).toEqual({
      url: 'https://mariner.test/mfe/_mariner/render',
      secret: 'from-env',
      timeout: 2500,
      forwardHeaders: FORWARD_HEADERS,
    })
    expect(
      httpRenderSettings(
        { url: 'http://other.test/_mariner/render', secret: 'given', timeout: 300, forwardHeaders: [' X-Tenant '] },
        'test',
        env,
      ),
    ).toEqual({ url: 'http://other.test/_mariner/render', secret: 'given', timeout: 300, forwardHeaders: ['x-tenant'] })
  })

  it('falls back to 1.5 seconds for a timeout that is no positive number, and to no URL', () => {
    for (const value of ['', 'soon', '0', '-1']) {
      expect(httpRenderSettings({}, 'test', { MARINER_RENDER_TIMEOUT: value }).timeout).toBe(HTTP_RENDER_TIMEOUT)
    }
    expect(httpRenderSettings({}, 'test', {})).toEqual({ timeout: 1500, forwardHeaders: FORWARD_HEADERS })
  })

  it('refuses a URL that is no http(s) URL, naming where it came from', () => {
    expect(() => httpRenderSettings({ url: 'localhost:3000/render' }, 'next', {})).toThrow(
      /next: url is the http\(s\) URL of a render endpoint/,
    )
    expect(() => httpRenderSettings({}, 'nuxt', { MARINER_RENDER_URL: 'ftp://x/render' })).toThrow(
      /nuxt: MARINER_RENDER_URL is/,
    )
    expect(() => httpRenderSettings({ timeout: 0 }, 'next', {})).toThrow(TypeError)
  })

  it('reads the root base a render URL names', () => {
    expect(rootBaseOfUrl('https://m.test/mfe/_mariner/render')).toBe('mfe')
    expect(rootBaseOfUrl('https://m.test/a/b/_mariner/render/')).toBe('a/b')
    expect(rootBaseOfUrl('https://m.test/_mariner/render')).toBe('')
    expect(rootBaseOfUrl('https://m.test/render')).toBeUndefined()
    expect(rootBaseOfUrl(undefined)).toBeUndefined()
  })
})

describe('createHttpRenderer', () => {
  it('posts the call with its secret and the forwarded headers only, and gives the answer', async () => {
    const renderer = createHttpRenderer(httpRenderSettings({ url: endpoint.url, secret: 's3cret' }, 'test', {}), 'test')
    const result = await renderer.renderIslands(
      input([
        { app: 'shop', id: 'one', props: { a: 1 } },
        { app: 'cart', id: 'two' },
      ]),
    )
    expect(result.islands.map((island) => [island.app, island.html, island.attributes.src])).toEqual([
      ['shop', '<p>shop {"a":1}</p>', 'https://cdn.test/mfe/shop/navigator-a.js'],
      ['cart', '<p>cart {}</p>', 'https://cdn.test/mfe/cart/navigator-a.js'],
    ])
    expect(result.context).toBe('apps:shop,cart')
    expect(result.cookies).toEqual([])
    const [call] = endpoint.calls
    expect(call!.headers.authorization).toBe('Bearer s3cret')
    expect(call!.headers['content-type']).toBe('application/json')
    expect(call!.body.request).toEqual({
      url: 'https://shop.test/catalog',
      headers: { cookie: 'mariner_seed=abc; session=1', 'accept-language': 'en, de', 'user-agent': 'test' },
    })
    expect(call!.body.seed).toBe('abc')
  })

  it('forwards the headers it is told to', async () => {
    const renderer = createHttpRenderer(
      httpRenderSettings({ url: endpoint.url, secret: 's3cret', forwardHeaders: ['cookie', 'x-tenant'] }, 'test', {}),
      'test',
    )
    await renderer.renderIslands(input([{ app: 'shop' }]))
    expect(endpoint.calls[0]!.body.request!.headers).toEqual({
      cookie: 'mariner_seed=abc; session=1',
      'x-tenant': 'acme',
    })
  })

  it('rejects a call the endpoint did not answer as a render: its status, no JSON, no result, too late, no server', async () => {
    const renderer = createHttpRenderer(
      httpRenderSettings({ url: endpoint.url, secret: 's3cret', timeout: 200 }, 'test', {}),
      'test',
    )
    await expect(renderer.renderIslands(input([{ app: 'shop', props: { status: 503 } }]))).rejects.toThrow(
      `the render endpoint answered 503: status 503 asked (${endpoint.url})`,
    )
    await expect(renderer.renderIslands(input([{ app: 'shop', props: { answer: 'text' } }]))).rejects.toThrow(
      'answered with no JSON',
    )
    await expect(renderer.renderIslands(input([{ app: 'shop', props: { answer: 'shape' } }]))).rejects.toThrow(
      'answered with no render result',
    )
    await expect(renderer.renderIslands(input([{ app: 'shop', props: { delay: 1000 } }]))).rejects.toThrow(
      'did not answer within 200 ms',
    )
    const unauthorized = createHttpRenderer(httpRenderSettings({ url: endpoint.url }, 'test', {}), 'test')
    await expect(unauthorized.renderIslands(input([{ app: 'shop' }]))).rejects.toThrow(
      'answered 401: a secret is needed',
    )
    const gone = await startEndpointDouble()
    await gone.close()
    const nowhere = createHttpRenderer(httpRenderSettings({ url: gone.url }, 'test', {}), 'test')
    await expect(nowhere.renderIslands(input([{ app: 'shop' }]))).rejects.toThrow('could not be reached')
  })

  it('stops a call when the caller’s signal aborts', async () => {
    const renderer = createHttpRenderer(httpRenderSettings({ url: endpoint.url, secret: 's3cret' }, 'test', {}), 'test')
    const controller = new AbortController()
    const call = renderer.renderIslands(input([{ app: 'shop', props: { delay: 1000 } }]), { signal: controller.signal })
    setTimeout(() => controller.abort(), 20)
    await expect(call).rejects.toThrow('could not be reached')
  })

  it('without a URL renders nothing, warning once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const renderer = createHttpRenderer(httpRenderSettings({}, 'next', {}), 'next')
    await expect(renderer.renderIslands(input([{ app: 'shop' }]))).rejects.toBeInstanceOf(NoRenderUrl)
    await expect(renderer.renderIslands(input([{ app: 'cart' }]))).rejects.toMatchObject({ quiet: true })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toMatch(/next: no render endpoint \(url, MARINER_RENDER_URL\)/)
  })

  it('calls with the fetch it is given', async () => {
    const send = vi.fn((url: string, init: RequestInit) => fetch(url, init))
    const renderer = createHttpRenderer(
      httpRenderSettings({ url: endpoint.url, secret: 's3cret', fetch: send }, 'test', {}),
      'test',
    )
    await renderer.renderIslands(input([{ app: 'shop' }]))
    expect(send).toHaveBeenCalledWith(endpoint.url, expect.objectContaining({ method: 'POST' }))
  })
})

describe('over a Unix domain socket (socket, MARINER_RENDER_SOCKET)', () => {
  let dir: string
  let sock: string
  let onSocket: EndpointDouble
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhr-'))
    sock = path.join(dir, 'r.sock')
    onSocket = await startEndpointDouble({ secret: 's3cret', socket: sock })
  })
  afterAll(async () => {
    await onSocket.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  afterEach(() => {
    onSocket.calls.length = 0
  })

  it('takes the socket from the environment, the option over it', () => {
    expect(httpRenderSettings({}, 'next', { MARINER_RENDER_SOCKET: ' /run/m.sock ' }).socket).toBe('/run/m.sock')
    expect(httpRenderSettings({ socket: '/run/o.sock' }, 'next', { MARINER_RENDER_SOCKET: '/run/m.sock' }).socket).toBe(
      '/run/o.sock',
    )
    expect(httpRenderSettings({}, 'next', { MARINER_RENDER_SOCKET: '  ' })).not.toHaveProperty('socket')
  })

  it('takes the socket’s buffer size from the option, else the environment, else 128 KiB', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const at = (options: Parameters<typeof httpRenderSettings>[0], env: Record<string, string> = {}) =>
      httpRenderSettings({ socket: '/run/m.sock', ...options }, 'next', env).socketBuffer
    expect(at({})).toBe(131072)
    expect(at({}, { MARINER_RENDER_SOCKET_BUFFER: ' 256k ' })).toBe(262144)
    expect(at({}, { MARINER_RENDER_SOCKET_BUFFER: 'off' })).toBe(false)
    expect(at({ socketBuffer: 65536 }, { MARINER_RENDER_SOCKET_BUFFER: 'off' })).toBe(65536)
    expect(at({ socketBuffer: false }, { MARINER_RENDER_SOCKET_BUFFER: '1m' })).toBe(false)
    expect(warn).not.toHaveBeenCalled()
    // A value that is no size: the default, with a warning naming it
    expect(at({}, { MARINER_RENDER_SOCKET_BUFFER: 'lots' })).toBe(131072)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toMatch(/next: MARINER_RENDER_SOCKET_BUFFER="lots" is no size/)
    // The option is the code's own: a wrong one throws
    expect(() => at({ socketBuffer: 512 })).toThrow(TypeError)
    expect(() => at({ socketBuffer: 1500.5 })).toThrow(/socketBuffer is a whole number of bytes from 1024/)
    // No socket: no size
    expect(httpRenderSettings({}, 'next', { MARINER_RENDER_SOCKET_BUFFER: '1m' })).not.toHaveProperty('socketBuffer')
  })

  it('calls the endpoint on the socket, the URL’s host as Host, https as http, the connection kept', async () => {
    const settings = httpRenderSettings(
      { url: 'https://mariner.test/mfe/_mariner/render', secret: 's3cret', socket: sock },
      'next',
      {},
    )
    const renderer = createHttpRenderer(settings, 'next', socketFetch)
    const first = await renderer.renderIslands(input([{ app: 'shop', id: 'a' }]))
    expect(first.islands[0]!.html).toBe('<p>shop {}</p>')
    await renderer.renderIslands(input([{ app: 'cart', id: 'b' }]))
    expect(onSocket.calls.map((call) => call.headers.host)).toEqual(['mariner.test', 'mariner.test'])
    expect(onSocket.calls[0]!.headers.authorization).toBe('Bearer s3cret')
    // The socket's agent keeps its connections (a call right after another may open a second one, as fetch's pool
    // does over TCP), and another renderer of the process on the same socket shares them
    const opened = onSocket.connections()
    expect(opened).toBeLessThanOrEqual(2)
    await new Promise((resolve) => setTimeout(resolve, 10))
    const again = createHttpRenderer(settings, 'next', socketFetch)
    await again.renderIslands(input([{ app: 'shop' }]))
    await new Promise((resolve) => setTimeout(resolve, 10))
    await again.renderIslands(input([{ app: 'cart' }]))
    expect(onSocket.connections()).toBe(opened)
  })

  it('applies no proxy of the environment to a socket’s calls', async () => {
    const before = getGlobalDispatcher()
    // What NODE_USE_ENV_PROXY installs, toward a proxy that is not there
    setGlobalDispatcher(new EnvHttpProxyAgent({ httpProxy: 'http://127.0.0.1:9', httpsProxy: 'http://127.0.0.1:9' }))
    try {
      // A call over TCP goes through it, and fails
      await expect(undiciFetch(endpoint.url, { method: 'POST', body: '{}' })).rejects.toThrow()
      const renderer = createHttpRenderer(
        httpRenderSettings({ url: 'http://mariner.test/mfe/_mariner/render', secret: 's3cret', socket: sock }, 'n', {}),
        'n',
        socketFetch,
      )
      expect((await renderer.renderIslands(input([{ app: 'shop' }]))).islands[0]!.html).toBe('<p>shop {}</p>')
    } finally {
      setGlobalDispatcher(before)
    }
  })

  it('names the socket when nothing answers on it', async () => {
    const renderer = createHttpRenderer(
      httpRenderSettings(
        { url: 'http://mariner.test/mfe/_mariner/render', socket: path.join(dir, 'none.sock') },
        'next',
        {},
      ),
      'next',
      socketFetch,
    )
    await expect(renderer.renderIslands(input([{ app: 'shop' }]))).rejects.toThrow(
      /could not be reached: .* \(http:\/\/mariner\.test\/mfe\/_mariner\/render over .*none\.sock\)/,
    )
  })

  it('without a way to call a socket (an edge runtime) calls the URL, warning once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const renderer = createHttpRenderer(
      httpRenderSettings({ url: endpoint.url, secret: 's3cret' }, 'next', { MARINER_RENDER_SOCKET: sock }),
      'next',
    )
    await renderer.renderIslands(input([{ app: 'shop' }]))
    await renderer.renderIslands(input([{ app: 'cart' }]))
    expect(endpoint.calls).toHaveLength(2)
    expect(onSocket.calls).toHaveLength(0)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toMatch(/next: MARINER_RENDER_SOCKET \(socket\) needs Node's runtime/)
  })

  it('leaves the calls to a fetch it is given, the socket not used', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const send = vi.fn((url: string, init: RequestInit) => fetch(url, init))
    const renderer = createHttpRenderer(
      httpRenderSettings({ url: endpoint.url, secret: 's3cret', socket: sock, fetch: send }, 'next', {}),
      'next',
      socketFetch,
    )
    await renderer.renderIslands(input([{ app: 'shop' }]))
    expect(send).toHaveBeenCalledWith(endpoint.url, expect.objectContaining({ method: 'POST' }))
    expect(onSocket.calls).toHaveLength(0)
    expect(warn).not.toHaveBeenCalled()
  })

  it('calls the endpoint with the buffers raised, or the system’s', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const socketBuffer of [262144, false] as const) {
      const renderer = createHttpRenderer(
        httpRenderSettings(
          { url: 'http://mariner.test/mfe/_mariner/render', secret: 's3cret', socket: sock, socketBuffer },
          'next',
          {},
        ),
        'next',
        socketFetch,
      )
      expect((await renderer.renderIslands(input([{ app: 'shop' }]))).islands[0]!.html).toBe('<p>shop {}</p>')
    }
    // Where node:ffi cannot raise them (Node 22, 24), one warning in the process says so
    const ffi = process.getBuiltinModule('node:ffi') !== undefined
    if (ffi) expect(warn).not.toHaveBeenCalled()
    else expect(warn.mock.calls.length).toBeLessThanOrEqual(1)
  })
})
