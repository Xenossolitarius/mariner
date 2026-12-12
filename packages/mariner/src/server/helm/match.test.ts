import { describe, expect, it } from 'vitest'
import { askedUrl, matchApps } from './match'
import type { HelmUsage } from './types'

// Which apps' routes match a URL, for a server: the manifests' tables through Helm's own pattern code

const usage = (routes: Record<string, string>, extra: Partial<HelmUsage['tables'][number]> = {}): HelmUsage => ({
  tables: [{ kind: 'defineRoutes', file: 'navigator.ts', routes, ...extra }],
})
const at = (path: string) => askedUrl(path)

describe('askedUrl', () => {
  it('takes a path, an http(s) URL as text or as a URL', () => {
    expect(at('/shop/42?color=red#top').pathname).toBe('/shop/42')
    expect(at('https://shop.test/a/b').pathname).toBe('/a/b')
    expect(askedUrl(new URL('https://shop.test/a')).href).toBe('https://shop.test/a')
    // A path of this site, not the host `shop`
    expect(at('//shop/42').pathname).toBe('//shop/42')
    // As a browser's address bar would have it
    expect(at('/shop/../cart').pathname).toBe('/cart')
  })

  it('refuses anything else, saying what it takes', () => {
    for (const url of ['', 'shop/42', 'ftp://shop.test/', 'javascript:1', 'http://', undefined, 42, null])
      expect(() => askedUrl(url), String(url)).toThrow(
        new TypeError(`url: a path such as /shop/42, or an http(s) URL, got ${JSON.stringify(url)}`),
      )
  })
})

describe('matchApps', () => {
  it("gives each app's most specific route, the most specific app first, with its params", () => {
    const apps = [
      { name: 'frame', helm: usage({ anything: '/:path*' }) },
      { name: 'reviews', helm: usage({ all: '/shop/:rest*', reviews: '/shop/:id' }) },
      { name: 'shop', helm: usage({ product: '/shop/:id', new: '/shop/new' }) },
      { name: 'plain' },
    ]
    expect(matchApps(apps, at('/shop/new'))).toEqual({
      matches: [
        { app: 'shop', name: 'new', pattern: '/shop/new', params: {} },
        { app: 'reviews', name: 'reviews', pattern: '/shop/:id', params: { id: 'new' } },
        { app: 'frame', name: 'anything', pattern: '/:path*', params: { path: 'shop/new' } },
      ],
      unread: [],
    })
    // Two apps' routes as specific as each other: by name
    expect(matchApps(apps, at('/shop/42')).matches.map(({ app }) => app)).toEqual(['reviews', 'shop', 'frame'])
    expect(matchApps(apps.slice(1), at('/cart'))).toEqual({ matches: [], unread: [] })
  })

  it("matches as the page does: decoded params, typed ones, an optional one left out, a router's base", () => {
    const shop = usage(
      { product: '/item/:id', list: '/list/:view/:page?', 'by-name': '/by/:name' },
      { base: '/shop/', params: { product: { id: 'number' }, list: { view: ['grid', 'rows'] } } },
    )
    const match = (path: string) => matchApps([{ name: 'shop', helm: shop }], at(path)).matches[0]
    expect(match('/shop/item/42')).toEqual({
      app: 'shop',
      name: 'product',
      pattern: '/shop/item/:id',
      params: { id: 42 },
    })
    // A value its type does not take: not that route's page
    expect(match('/shop/item/compass')).toBeUndefined()
    expect(match('/shop/list/grid')).toMatchObject({ name: 'list', params: { view: 'grid' } })
    expect(match('/shop/list/grid')!.params).not.toHaveProperty('page')
    expect(match('/shop/list/columns')).toBeUndefined()
    expect(match('/shop/by/a%20b')).toMatchObject({ params: { name: 'a b' } })
    expect(match('/item/42')).toBeUndefined()
    // A path no page can have: no match, no throw
    expect(match('/shop/by/%E0%A4%A')).toBeUndefined()
  })

  it('takes the page base off the path: outside it nothing matches', () => {
    const apps = [{ name: 'shop', helm: usage({ home: '/', product: '/shop/:id' }) }]
    for (const base of ['/docs', '/docs/'])
      expect(matchApps(apps, at('/docs/shop/42'), base).matches).toEqual([
        { app: 'shop', name: 'product', pattern: '/shop/:id', params: { id: '42' } },
      ])
    expect(matchApps(apps, at('/docs'), '/docs').matches).toEqual([
      { app: 'shop', name: 'home', pattern: '/', params: {} },
    ])
    expect(matchApps(apps, at('/shop/42'), '/docs').matches).toEqual([])
    expect(matchApps(apps, at('/docsy/shop/42'), '/docs').matches).toEqual([])
  })

  it('names a route without a name null, and the apps part of whose routes it does not know', () => {
    const apps = [
      { name: 'orders', helm: usage({ '/orders/:id': '/orders/:id' }) },
      {
        name: 'late',
        helm: { ...usage({ home: '/late' }), unread: [{ file: 'router.ts', message: 'adds routes at run time' }] },
      },
      // A later mariner-fe's pattern, which this one cannot read: its other routes still match
      { name: 'ahead', helm: usage({ odd: '/ahead/{a,b}', home: '/ahead' }) },
      { name: 'links-only', helm: { tables: [], links: { targets: [{ to: 'shop:home', params: [] }] } } },
    ]
    expect(matchApps(apps, at('/orders/7'))).toEqual({
      matches: [{ app: 'orders', name: null, pattern: '/orders/:id', params: { id: '7' } }],
      unread: ['ahead', 'late'],
    })
    expect(matchApps(apps, at('/ahead')).matches).toEqual([
      { app: 'ahead', name: 'home', pattern: '/ahead', params: {} },
    ])
  })
})
