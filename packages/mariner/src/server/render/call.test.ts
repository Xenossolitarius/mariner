import { describe, expect, it, vi } from 'vitest'
import { base64url } from '../utils/sha256'
import {
  checkRenderInput,
  decodeContext,
  decodeContexts,
  encodeContext,
  narrowedRequest,
  sentCargo,
  submissionOf,
  varyCookies,
} from './call'

const token = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)))
const context = { v: 1, releases: {}, cargo: {}, apps: [] }

describe("a page view's context (server rendering, experimental)", () => {
  it("carries each app's Lighthouse state", () => {
    const state = { shop: { cart: ['a'] }, help: {} }
    expect(decodeContext(encodeContext({ v: 1, releases: {}, cargo: {}, apps: ['shop'], state }))).toEqual({
      v: 1,
      releases: {},
      cargo: {},
      apps: ['shop'],
      state,
    })
    expect(decodeContext(token(context))).toEqual(context)
  })

  it('is no context with a state that is not a record of records', () => {
    expect(decodeContext(token({ ...context, state: [] }))).toBeNull()
    expect(decodeContext(token({ ...context, state: { shop: ['a'] } }))).toBeNull()
    expect(decodeContext(token({ ...context, state: { shop: 1 } }))).toBeNull()
  })
})

describe("calls per microfrontend: the context's tokens merged, the backend's seed", () => {
  const shop = encodeContext({
    v: 1,
    releases: { shop: 'v1' },
    cargo: { shop: { n: 1 } },
    apps: ['shop'],
    seed: 'seed-1',
    varies: true,
    state: { shop: { 'shop:cart': ['a'] } },
  })
  const cart = encodeContext({ v: 1, releases: { cart: 'c1' }, cargo: { cart: 2 }, apps: ['cart'], seed: 'seed-1' })
  const help = encodeContext({ v: 1, releases: { help: null }, cargo: {}, apps: ['help'], state: { help: { x: 1 } } })

  it("merges the tokens of a page view's parallel calls: their apps are disjoint", () => {
    expect(decodeContexts([shop, cart, help])).toEqual({
      v: 1,
      releases: { shop: 'v1', cart: 'c1', help: null },
      cargo: { shop: { n: 1 }, cart: 2 },
      apps: ['shop', 'cart', 'help'],
      seed: 'seed-1',
      varies: true,
      state: { shop: { 'shop:cart': ['a'] }, help: { x: 1 } },
    })
    // One token, as a string or alone in an array: as it is
    expect(decodeContexts(cart)).toEqual(decodeContext(cart))
    expect(decodeContexts([cart])).toEqual(decodeContext(cart))
  })

  it('leaves out a token that is not one, a later token winning for an app two name', () => {
    expect(decodeContexts(['not a token', cart])).toEqual(decodeContext(cart))
    expect(decodeContexts(['', 'x'])).toBeNull()
    expect(decodeContexts([])).toBeNull()
    expect(decodeContexts(undefined)).toBeNull()
    const again = encodeContext({ v: 1, releases: { cart: 'c2' }, cargo: { cart: 3 }, apps: ['cart'] })
    expect(decodeContexts([cart, again])).toMatchObject({
      releases: { cart: 'c2' },
      cargo: { cart: 3 },
      seed: 'seed-1',
    })
  })

  it('takes a context array and a seed, and refuses what they are not', () => {
    expect(checkRenderInput({ islands: [], context: [shop, cart], seed: 'AbC_-9' })).toMatchObject({ seed: 'AbC_-9' })
    expect(() => checkRenderInput({ islands: [], context: [shop, 1] })).toThrow(/context: a string, or an array/)
    expect(() => checkRenderInput({ islands: [], context: {} })).toThrow(TypeError)
    expect(() => checkRenderInput({ islands: [], seed: 'a b' })).toThrow(/seed:/)
    expect(() => checkRenderInput({ islands: [], seed: 'x'.repeat(65) })).toThrow(/seed:/)
    expect(() => checkRenderInput({ islands: [], seed: 12 })).toThrow(/seed:/)
  })
})

describe("a call's cargo (server rendering, experimental)", () => {
  it("gives an app's value, null included; undefined, or no key, is none", () => {
    const input = { cargo: { shop: { user: 'ada' }, cart: null, none: undefined } }
    expect(sentCargo(input, 'shop')).toEqual({ value: { user: 'ada' } })
    expect(sentCargo(input, 'cart')).toEqual({ value: null })
    expect(sentCargo(input, 'none')).toBeUndefined()
    expect(sentCargo(input, 'other')).toBeUndefined()
    expect(sentCargo({}, 'shop')).toBeUndefined()
    expect(sentCargo({ cargo: { toString: 1 } }, 'valueOf')).toBeUndefined()
  })
})

describe('the request of an app whose renders are kept (server rendering, experimental)', () => {
  const headers = new Map([
    ['accept-language', 'hr'],
    ['authorization', 'Bearer t'],
    ['cookie', 'session=s1; region=eu%20west; theme=dark'],
  ])
  const vary = { headers: ['accept-language', 'x-device'], cookies: ['region', 'missing'] }

  it('keeps the origin, the path and query only for an app with routes, and the headers and cookies it varies on', () => {
    const plain = narrowedRequest('https://shop.test/p/q?x=1#h', headers, vary, false)!
    expect(plain.url).toBe('https://shop.test/')
    expect([...plain.headers]).toEqual([
      ['accept-language', 'hr'],
      ['cookie', 'region=eu%20west'],
    ])
    expect(narrowedRequest('https://shop.test/p/q?x=1#h', headers, vary, true)!.url).toBe('https://shop.test/p/q?x=1')
    expect([...narrowedRequest('https://shop.test/', headers, undefined, false)!.headers]).toEqual([])
  })

  it('gives none without an absolute URL', () => {
    expect(narrowedRequest(undefined, headers, vary, false)).toBeUndefined()
    expect(narrowedRequest('/p', headers, vary, false)).toBeUndefined()
  })

  it('reads the cookies it varies on as they were sent, null for one not sent', () => {
    expect({ ...varyCookies(headers.get('cookie'), ['region', 'missing']) }).toEqual({
      region: 'eu%20west',
      missing: null,
    })
    expect({ ...varyCookies(undefined, ['region']) }).toEqual({ region: null })
    expect({ ...varyCookies('region=eu', undefined) }).toEqual({})
    // No prototype: a cookie named like an object's member is a cookie
    expect(varyCookies('constructor=x', ['constructor', 'toString'])).toMatchObject({
      constructor: 'x',
      toString: null,
    })
  })

  it("checks the call's cache as a boolean", () => {
    expect(checkRenderInput({ islands: [], cache: false }).cache).toBe(false)
    expect(() => checkRenderInput({ islands: [], cache: 'no' })).toThrow('cache: a boolean')
  })
})

describe('submissionOf: the form a page answers', () => {
  const of = (headers: Record<string, string>, more: { url?: string; method?: string; body?: string } = {}) => {
    const request = { url: 'https://shop.test/contact', method: 'POST', body: 'a=1', ...more }
    return submissionOf(request, new Map(Object.entries(headers)))
  }

  it('is a POST with its body, from the page’s own site or from what is no browser', () => {
    expect(of({ origin: 'https://shop.test', 'sec-fetch-site': 'same-origin' })).toEqual({ body: 'a=1' })
    expect(of({})).toEqual({ body: 'a=1' })
    expect(submissionOf({ url: 'https://shop.test/', method: 'post' }, new Map())).toEqual({})
    // What is in front speaks plain HTTP to this server, or under another host it names
    expect(of({ origin: 'https://shop.test' }, { url: 'http://shop.test/contact' })).toEqual({ body: 'a=1' })
    expect(
      of({ origin: 'https://shop.test', 'x-forwarded-host': 'shop.test, inner' }, { url: 'http://10.0.0.1:8080/' }),
    ).toEqual({ body: 'a=1' })
    for (const method of [undefined, 'GET', 'HEAD', 'PUT', 'DELETE']) {
      expect(
        submissionOf({ url: 'https://shop.test/', body: 'a=1', ...(method && { method }) }, new Map()),
      ).toBeUndefined()
    }
    expect(submissionOf(undefined, new Map())).toBeUndefined()
  })

  it("is none from another site, the visitor's cookies with it: said in the log", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const others: Record<string, string>[] = [
      { origin: 'https://evil.test' },
      { origin: 'https://evil.shop.test' },
      { origin: 'https://shop.test:8443' },
      { origin: 'null' },
      { origin: 'https://shop.test', 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
    ]
    for (const headers of others) expect(of(headers), JSON.stringify(headers)).toBeUndefined()
    expect(of({ origin: 'https://shop.test' }, { url: 'not a URL' })).toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(others.length + 1)
    expect(warn.mock.calls[0]?.[0]).toBe(
      '[mariner] a form another site sent (https://evil.test) runs no action: https://shop.test/contact renders as for a GET',
    )
    warn.mockRestore()
  })

  it('checkRenderInput: the method a string, the body a string or bytes', () => {
    const input = (request: unknown) => () => checkRenderInput({ islands: [], request })
    expect(input({ method: 'POST', body: 'a=1' })).not.toThrow()
    expect(input({ method: 'POST', body: new Uint8Array(2) })).not.toThrow()
    expect(input({ method: 1 })).toThrow('request.method: a string')
    expect(input({ method: 'POST', body: { a: 1 } })).toThrow("request.body: the form's text")
  })
})
