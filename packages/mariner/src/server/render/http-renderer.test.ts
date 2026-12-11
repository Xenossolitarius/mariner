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
