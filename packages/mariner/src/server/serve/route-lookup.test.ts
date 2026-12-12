import { describe, expect, it } from 'vitest'
import type { HelmUsage } from '../helm/types'
import { lookupRoutes, type LookupApp, type MatchRoutesOptions, routeAnswer } from './route-lookup'

// A route lookup's answer over the apps it is given; over a dist dir with releases in `handler.test.ts` (the endpoint)
// and `renderer.test.ts` (`matchRoutes`)

const helm = (routes: Record<string, string>): HelmUsage => ({
  tables: [{ kind: 'defineRoutes', file: 'navigator.ts', routes }],
})
const APPS: LookupApp[] = [
  {
    name: 'shop',
    helm: helm({ list: '/shop', product: '/shop/:id' }),
    release: 'v2',
    src: '/mfe/shop/navigator-aaaa1111.js',
    css: ['/mfe/shop/style-bbbb2222.css'],
  },
  { name: 'trail', helm: helm({ trail: '/:path*' }), src: '/mfe/trail/navigator.js?a=1&b="' },
  { name: 'header', src: '/mfe/header/navigator.js', css: ['/mfe/header/style.css'] },
]

describe('lookupRoutes', () => {
  it("names each matching app's module and gives the page's head: its stylesheets, its module preloaded", () => {
    expect(lookupRoutes(APPS, '/shop/42', {})).toEqual({
      matches: [
        {
          app: 'shop',
          name: 'product',
          pattern: '/shop/:id',
          params: { id: '42' },
          release: 'v2',
          src: '/mfe/shop/navigator-aaaa1111.js',
        },
        {
          app: 'trail',
          name: 'trail',
          pattern: '/:path*',
          params: { path: 'shop/42' },
          src: '/mfe/trail/navigator.js?a=1&b="',
        },
      ],
      unread: [],
      head: [
        '<link rel="stylesheet" href="/mfe/shop/style-bbbb2222.css" data-mariner-css="shop">',
        '<link rel="modulepreload" href="/mfe/shop/navigator-aaaa1111.js">',
        '<link rel="modulepreload" href="/mfe/trail/navigator.js?a=1&#38;b=&#34;">',
      ].join('\n'),
      cookies: [],
    })
  })

  it('puts the origin before the URLs and the nonce on the tags', () => {
    const { matches, head } = lookupRoutes(APPS.slice(0, 1), 'https://shop.test/shop', {
      origin: 'https://cdn.test/',
      nonce: 'n-1',
    })
    expect(matches[0].src).toBe('https://cdn.test/mfe/shop/navigator-aaaa1111.js')
    expect(head).toBe(
      [
        '<link rel="stylesheet" href="https://cdn.test/mfe/shop/style-bbbb2222.css" data-mariner-css="shop" nonce="n-1">',
        '<link rel="modulepreload" href="https://cdn.test/mfe/shop/navigator-aaaa1111.js" nonce="n-1">',
      ].join('\n'),
    )
  })

  it('answers a URL no app has a page at with nothing', () => {
    expect(lookupRoutes(APPS.slice(0, 1), '/nowhere', {})).toEqual({ matches: [], unread: [], head: '', cookies: [] })
  })

  it('throws a TypeError that names a bad option', () => {
    const asked = (options: Record<string, unknown>) => () =>
      lookupRoutes(APPS, '/shop', options as unknown as MatchRoutesOptions)
    expect(asked({ base: 'docs' })).toThrow(TypeError)
    expect(asked({ base: 'docs' })).toThrow(/^base: /)
    expect(asked({ base: '/docs?x' })).toThrow(/^base: /)
    expect(asked({ seed: 'a b' })).toThrow(/^seed: /)
    expect(asked({ nonce: 1 })).toThrow(/^nonce: /)
    expect(asked({ origin: 'cdn.test' })).toThrow(TypeError)
    expect(asked({ origin: 'https://cdn.test/sub' })).toThrow(/origin/)
  })
})

describe('routeAnswer: the query as the lookup takes it', () => {
  const answer = (query: string) => {
    const calls: [string, MatchRoutesOptions][] = []
    return routeAnswer(new URLSearchParams(query), (url, options) => {
      calls.push([url, options])
      return lookupRoutes(APPS, url, options)
    }).then(({ status, body }) => ({ status, body: JSON.parse(body) as Record<string, unknown>, calls }))
  }

  it("gives the query's url and options on, and the lookup's answer back as JSON", async () => {
    const { status, body, calls } = await answer(
      'url=%2Fdocs%2Fshop%2F42%3Fa%3D1&base=/docs&seed=s-1&nonce=n&origin=https://cdn.test',
    )
    expect(status).toBe(200)
    expect(body).toMatchObject({ matches: [{ app: 'shop', params: { id: '42' } }, { app: 'trail' }] })
    expect(calls).toEqual([
      ['/docs/shop/42?a=1', { base: '/docs', seed: 's-1', nonce: 'n', origin: 'https://cdn.test' }],
    ])
    expect((await answer('url=/shop')).calls).toEqual([['/shop', {}]])
  })

  it('answers what it cannot take with a 400 saying why', async () => {
    expect(await answer('')).toMatchObject({
      status: 400,
      body: { error: 'url: the path to look up, as in ?url=/shop/42' },
      calls: [],
    })
    expect(await answer('url=shop')).toMatchObject({
      status: 400,
      body: { error: 'url: a path such as /shop/42, or an http(s) URL, got "shop"' },
    })
    expect(await answer('url=/shop&seed=no%20seed')).toMatchObject({ status: 400 })
  })

  it('leaves any other failure to its caller', async () => {
    const broken = new Error('the dir is gone')
    await expect(
      routeAnswer(new URLSearchParams('url=/shop'), () => {
        throw broken
      }),
    ).rejects.toBe(broken)
  })
})
