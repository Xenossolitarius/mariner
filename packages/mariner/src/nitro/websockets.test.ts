import { describe, it, expect, afterEach, vi } from 'vitest'
import { type CreateWebSocketProxy, handshakeAnswer, isHandshake, siteWebSockets } from './websockets'

// The hooks the Nitro module answers a site's WebSocket with, each way to the site on its own; the servers themselves
// run in `nitro-render.integration.test.ts`

const request = (headers: Record<string, string> = {}, url = 'https://shop.test/live?room=1') =>
  new Request(url, { headers: { Upgrade: 'websocket', ...headers } })

/** A visitor's handshake, with the headers each connection has of its own */
const visitor = () =>
  request({
    Connection: 'Upgrade',
    Cookie: 'session=s',
    Origin: 'https://shop.test',
    'X-Forwarded-For': '198.51.100.7',
    'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Extensions': 'permessage-deflate',
    'Sec-WebSocket-Protocol': 'chat.v2, chat.v1',
  })

const site = { origin: 'http://site.test:8080' } as Parameters<typeof siteWebSockets>[0]['site']

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('isHandshake', () => {
  it('is a GET with Upgrade: websocket, in any case', () => {
    expect(isHandshake(request())).toBe(true)
    expect(isHandshake(request({ Upgrade: ' WebSocket ' }))).toBe(true)
    expect(isHandshake(request({ Upgrade: 'h2c' }))).toBe(false)
    expect(isHandshake(new Request('http://localhost/'))).toBe(false)
    expect(isHandshake(new Request('http://localhost/', { method: 'POST', headers: { Upgrade: 'websocket' } }))).toBe(
      false,
    )
  })
})

describe('handshakeAnswer', () => {
  it('carries the hooks on the response, the request and its context', () => {
    const hooks = { upgrade: () => undefined }
    const asked = Object.assign(request(), { context: {} })
    const answer = handshakeAnswer(asked, hooks) as Response & { crossws?: unknown }
    expect(answer.status).toBe(426)
    expect(answer.crossws).toBe(hooks)
    const key = Symbol.for('crossws.hooks')
    expect((asked as unknown as Record<symbol, unknown>)[key]).toBe(hooks)
    expect((asked.context as Record<symbol, unknown>)[key]).toBe(hooks)
    // A request nothing can be set on: the response alone
    expect((handshakeAnswer(Object.freeze(request()), hooks) as typeof answer).crossws).toBe(hooks)
  })
})

describe('siteWebSockets', () => {
  it("on Workers: the site's own answer, asked with the visitor's handshake less what is each connection's own", async () => {
    vi.stubGlobal('WebSocketPair', class {})
    const answer = new Response(null, { status: 200 })
    const fetch = vi.fn(async (_url: URL, _init: RequestInit) => answer)
    vi.stubGlobal('fetch', fetch)
    const { hooks } = siteWebSockets({ site })
    expect(await hooks.upgrade(Object.assign(visitor(), { ip: '203.0.113.9' }))).toBe(answer)
    const [url, init] = fetch.mock.calls[0]!
    expect(String(url)).toBe('http://site.test:8080/live?room=1')
    expect(init.redirect).toBe('manual')
    expect(Object.fromEntries(init.headers as Headers)).toEqual({
      upgrade: 'websocket',
      cookie: 'session=s',
      origin: 'https://shop.test',
      'sec-websocket-protocol': 'chat.v2, chat.v1',
      'x-forwarded-host': 'shop.test',
      'x-forwarded-proto': 'https',
      'x-forwarded-for': '198.51.100.7, 203.0.113.9',
      'mariner-proxy': '1',
    })
  })

  it('on Workers: a site that does not answer is a 502, with a line in the log', async () => {
    vi.stubGlobal('WebSocketPair', class {})
    vi.stubGlobal('fetch', async () => {
      throw new Error('refused')
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const answer = (await siteWebSockets({ site }).hooks.upgrade(visitor())) as Response
    expect(answer.status).toBe(502)
    expect(error.mock.calls[0]![0]).toBe(
      '[mariner] proxy GET /live: http://site.test:8080 did not answer the WebSocket:',
    )
  })

  it("frame by frame: crossws's proxy to the site's ws URL, the subprotocols left to it", async () => {
    let options: Parameters<CreateWebSocketProxy>[0] | undefined
    const upgrade = vi.fn(() => ({ headers: {} }))
    const message = vi.fn()
    const { hooks } = siteWebSockets({
      site,
      createWebSocketProxy: (given) => {
        options = given
        return { upgrade, message }
      },
    })
    expect(hooks.message).toBe(message)
    const asked = visitor()
    expect(await hooks.upgrade(asked)).toEqual({ headers: {} })
    expect(upgrade).toHaveBeenCalledWith(asked)
    const peer = { request: asked, remoteAddress: '203.0.113.9' }
    expect(options!.target(peer).href).toBe('ws://site.test:8080/live?room=1')
    expect(options!.headers(peer)).toEqual({
      cookie: 'session=s',
      origin: 'https://shop.test',
      'x-forwarded-host': 'shop.test',
      'x-forwarded-proto': 'https',
      'x-forwarded-for': '198.51.100.7, 203.0.113.9',
      'mariner-proxy': '1',
    })
    const secure = siteWebSockets({
      site: { origin: 'https://site.test' } as typeof site,
      createWebSocketProxy: (given) => {
        options = given
        return {}
      },
    })
    expect(options!.target(peer).href).toBe('wss://site.test/live?room=1')
    expect(await secure.hooks.upgrade(asked)).toBeUndefined()
  })

  it('frame by frame: a server that stops ends the WebSockets open, with 1001, and one that opens after', () => {
    const open = vi.fn()
    const close = vi.fn()
    const error = vi.fn()
    const sockets = siteWebSockets({ site, createWebSocketProxy: () => ({ open, close, error }) })
    const call = (hook: 'open' | 'close' | 'error', ...args: unknown[]) =>
      (sockets.hooks[hook] as unknown as (...all: unknown[]) => unknown)(...args)
    const peer = () => ({ request: visitor(), close: vi.fn() })
    const [left, failed, stays, late] = [peer(), peer(), peer(), peer()]
    for (const one of [left, failed, stays]) call('open', one)
    call('close', left, { code: 1000 })
    call('error', failed, 'reset')
    expect(open).toHaveBeenCalledTimes(3)
    expect(close).toHaveBeenCalledExactlyOnceWith(left, { code: 1000 })
    expect(error).toHaveBeenCalledExactlyOnceWith(failed, 'reset')
    sockets.close()
    expect(stays.close).toHaveBeenCalledExactlyOnceWith(1001, 'The server is stopping')
    expect(left.close).not.toHaveBeenCalled()
    expect(failed.close).not.toHaveBeenCalled()
    // Its handshake was under way: never joined to the site
    call('open', late)
    expect(late.close).toHaveBeenCalledOnce()
    expect(open).toHaveBeenCalledTimes(3)
  })

  it('a raw connection goes to the tunnel, its module loaded once; one that opens as the server stops ends', async () => {
    const close = vi.fn()
    const listener = Object.assign(vi.fn(), { close })
    const createUpgradeListener = vi.fn(() => listener)
    let loaded = () => {}
    const loading = new Promise<void>((resolve) => (loaded = resolve))
    const sockets = siteWebSockets({
      site,
      loadUpgrade: async () => {
        await loading
        return { createUpgradeListener }
      },
    })
    const raw = () => {
      const socket = { on: vi.fn(), destroy: vi.fn() }
      const node = { req: {}, upgrade: { socket, head: Buffer.from('first') } }
      return { socket, node, request: Object.assign(visitor(), { runtime: { node } }) }
    }
    const one = raw()
    const answered = sockets.hooks.upgrade(one.request)
    // The visitor gone while the module loads: the socket has its error listener already
    const [event, onError] = one.socket.on.mock.calls[0]! as [string, () => void]
    expect(event).toBe('error')
    onError()
    expect(one.socket.destroy).toHaveBeenCalledOnce()
    sockets.close()
    loaded()
    expect(await answered).toEqual({ handled: true })
    expect(close).toHaveBeenCalledOnce()
    const two = raw()
    await sockets.hooks.upgrade(two.request)
    expect(createUpgradeListener).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenLastCalledWith(two.node.req, two.socket, two.node.upgrade.head)
  })

  it('a server that gives none of them answers 501', async () => {
    expect(((await siteWebSockets({ site }).hooks.upgrade(visitor())) as Response).status).toBe(501)
  })
})
