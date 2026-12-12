// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type {
  AnyParams,
  HandleMatch,
  HelmRuntime,
  LinkParams,
  NavigationResult,
  ParamsOf,
  RouteHandle,
  RouteMatch,
  RouteParams,
  Routes,
} from './index'
import { installNavigation, uninstallNavigation } from './navigation-double'

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- what type generation writes
  interface MarinerRoutes {
    'typed:product': { id: string }
    'typed:home': {}
    'typed:reviews': { id: string; page?: string }
  }
}

const RUNTIME = Symbol.for('mariner.helm')
const holder = globalThis as { [RUNTIME]?: HelmRuntime & { close?(): void } }

/** A copy of the module, as an app bundling its own would load it */
const copy = async () => {
  vi.resetModules()
  return import('./index')
}

const tasks = async (count = 3) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  history.replaceState(null, '', '/')
  Reflect.deleteProperty(holder, RUNTIME)
  // The History fallback scrolls after a navigation: jsdom has no scrolling
  vi.stubGlobal('scrollTo', () => {})
})

afterEach(() => {
  holder[RUNTIME]?.close?.()
  Reflect.deleteProperty(holder, RUNTIME)
  uninstallNavigation()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('one Helm per page, whatever bundled each app', () => {
  it('importing installs nothing; the first call installs the runtime with its protocol and version', async () => {
    const core = await copy()
    expect(holder[RUNTIME]).toBeUndefined()
    core.defineRoutes({ home: '/' })
    expect(holder[RUNTIME]).toMatchObject({ protocol: 1, version: expect.any(String) })
    expect(core.inspect()).toBe(holder[RUNTIME]!.inspect())
  })

  it("two copies share one runtime: a table defined through one is live through the other's subscription", async () => {
    const first = await copy()
    const second = await copy()
    expect(second).not.toBe(first)
    const routes = first.registerRoutes('shop', { product: '/shop/:id' })
    const seen: unknown[] = []
    const stop = routes.subscribe((match) => void seen.push(match))
    await second.forApp('cart').navigate('/shop/1').finished
    expect(seen).toEqual([null, { name: 'product', params: { id: '1' }, search: '', data: undefined }])
    expect(second.href('shop:product', { id: '2' })).toBe('/shop/2')
    expect(second.helm('shop:product').href({ id: '2' })).toBe('/shop/2')
    expect(second.forApp('cart').helm('shop:product').get()).toEqual({ params: { id: '1' }, data: undefined })
    expect(second.currentRoute()).toMatchObject({ path: '/shop/1', type: 'push' })
    expect(first.forApp('shop')).toBe(second.forApp('shop'))
    expect(first.inspect().log()).toEqual([expect.objectContaining({ app: 'cart', status: 'committed' })])
    stop()
  })

  it('registerRoutes: a plain table at run time, or one defined unattributed made the app’s', async () => {
    const core = await copy()
    const routes = core.defineRoutes({ post: '/blog/:slug' })
    expect(routes.app).toBeNull()
    expect(core.registerRoutes('blog', routes)).toBe(routes)
    expect(routes.app).toBe('blog')
    const own = core.registerRoutes('docs', { page: '/docs/:path*' })
    expect(own.app).toBe('docs')
    expect(core.inspect().tables()).toEqual([
      { app: 'blog', live: false, routes: { post: '/blog/:slug' } },
      { app: 'docs', live: false, routes: { page: '/docs/:path*' } },
    ])
  })

  it("registerRoutes(router): the router's history registers its routes; a router on another history is refused", async () => {
    const core = await copy()
    const table = { table: { item: '/item/:id' }, issues: [] }
    const registerRouter = vi.fn(() => table)
    const link = { [Symbol.for('mariner.helm.history')]: { registerRouter } }
    // vue-router's: on its options' history; React Router's: on the router
    const vueRouter = { getRoutes: () => [], options: { history: link } }
    expect(core.registerRoutes(vueRouter)).toBe(table)
    expect(registerRouter).toHaveBeenCalledWith(vueRouter)
    const dataRouter = { routes: [], navigate() {}, ...link }
    expect(core.registerRoutes(dataRouter)).toBe(table)
    expect(() => core.registerRoutes({ getRoutes: () => [] })).toThrow(
      "registerRoutes(router) takes a router on Helm's history (createHelmHistory, createHelmRouter)",
    )
  })

  it('setHelmBase: every app’s routes move under it', async () => {
    const core = await copy()
    const routes = core.registerRoutes('shop', { product: '/shop/:id' })
    core.setHelmBase('/store/')
    expect(routes.href('product', { id: '1' })).toBe('/store/shop/1')
    expect(core.forApp('cart').base).toBe('/store')
  })

  it('the plain functions are the page’s (unattributed); a guard added through them refuses for the page', async () => {
    const core = await copy()
    core.registerRoutes('shop', { product: '/shop/:id' }).subscribe(() => {})
    const stop = core.addGuard(() => false)
    await expect(core.navigate('/shop/1').committed).rejects.toThrow('was refused')
    expect(core.inspect().log().at(-1)).toMatchObject({ status: 'refused', refusedBy: null, app: null })
    stop()
    const routes: string[] = []
    core.subscribe((route) => void routes.push(route.href))
    await core.navigate('/shop/1').finished
    expect(routes).toEqual(['http://localhost:3000/', 'http://localhost:3000/shop/1'])
  })

  it('a runtime of another protocol: warns once and keeps a Helm of its own that follows, handling nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const other = { protocol: 99, version: '9.0.0', forApp: vi.fn(), inspect: vi.fn() }
    Object.assign(holder, { [RUNTIME]: other })
    // The page has the Navigation API: what the other Helm does not intercept, the browser loads
    const double = installNavigation()
    const core = await copy()
    const routes = core.registerRoutes('shop', { product: '/shop/:id' })
    const seen: unknown[] = []
    routes.subscribe((match) => void seen.push(match))
    core.forApp('shop').navigate('/shop/1')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('protocol 99 on the page (mariner-fe 9.0.0), 1 here')
    expect(holder[RUNTIME]).toBe(other)
    expect(other.forApp).not.toHaveBeenCalled()
    // Its own navigate is a page load (it handles nothing)
    await tasks()
    expect(double.loads).toEqual([{ url: 'http://localhost:3000/shop/1', type: 'push' }])
    expect(seen).toEqual([null])
    // The page's Helm (the other protocol's) navigated: this one follows
    history.pushState(null, '', '/shop/2')
    document.dispatchEvent(
      new CustomEvent('mariner-helm:navigate', {
        detail: { from: 'http://localhost:3000/', to: 'http://localhost:3000/shop/2', type: 'push', app: null, ms: 1 },
      }),
    )
    expect(seen.at(-1)).toEqual({ name: 'product', params: { id: '2' }, search: '', data: undefined })
    expect(core.inspect().log()).toEqual([])
  })
})

describe('types', () => {
  it('the params of a pattern, from its text', () => {
    expectTypeOf<ParamsOf<'/shop/:id'>>().toEqualTypeOf<{ id: string }>()
    expectTypeOf<ParamsOf<'/shop/:id/reviews/:page?'>>().toEqualTypeOf<{ id: string; page?: string }>()
    expectTypeOf<ParamsOf<'/files/:path*'>>().toEqualTypeOf<{ path?: string }>()
    expectTypeOf<ParamsOf<'/docs/:slug+'>>().toEqualTypeOf<{ slug: string }>()
    expectTypeOf<ParamsOf<'/:lang?/about'>>().toEqualTypeOf<{ lang?: string }>()
    expectTypeOf<ParamsOf<'/'>>().toEqualTypeOf<{}>()
    expectTypeOf<ParamsOf<string>>().toEqualTypeOf<RouteParams>()
  })

  it("a table's href, match and loaders; navigate and href by the names MarinerRoutes declares", async () => {
    const { defineRoutes, forApp, href, navigate } = await copy()
    // Never called: the types are the test
    const types = () => {
      const routes = defineRoutes({ home: '/', product: '/shop/:id', reviews: '/shop/:id/reviews/:page?' })
      expectTypeOf(routes).toEqualTypeOf<
        Routes<{ readonly home: '/'; readonly product: '/shop/:id'; readonly reviews: '/shop/:id/reviews/:page?' }, {}>
      >()
      routes.href('home')
      routes.href('product', { id: '1' })
      routes.href('reviews', { id: '1' })
      // @ts-expect-error product needs its id
      routes.href('product')
      // @ts-expect-error not a param of product
      routes.href('product', { slug: 'x' })
      // @ts-expect-error not a route of the table
      routes.href('cart')
      const match = routes.current()
      if (match?.name === 'product') expectTypeOf(match.params).toEqualTypeOf<{ id: string }>()
      if (match?.name === 'reviews') expectTypeOf(match.params).toEqualTypeOf<{ id: string; page?: string }>()
      if (match?.name === 'home') expectTypeOf(match.params).toEqualTypeOf<{}>()
      expectTypeOf(routes.match('/shop/1')).toEqualTypeOf<typeof match>()

      const loaded = forApp('shop').defineRoutes(
        { product: '/shop/:id', home: '/shop' },
        {
          load: {
            product: async ({ params, signal }) => {
              expectTypeOf(params).toEqualTypeOf<{ id: string }>()
              expectTypeOf(signal).toEqualTypeOf<AbortSignal>()
              return { id: params.id, price: 1 }
            },
          },
        },
      )
      const current = loaded.current()
      if (current?.name === 'product')
        expectTypeOf(current.data).toEqualTypeOf<{ id: string; price: number } | undefined>()
      if (current?.name === 'home') expectTypeOf(current.data).toEqualTypeOf<undefined>()
      forApp('shop').defineRoutes(
        { product: '/shop/:id' },
        {
          // @ts-expect-error a loader for a route the table does not have
          load: { cart: () => 1 },
        },
      )
      expectTypeOf<RouteMatch<{ a: '/a' }>>().toEqualTypeOf<{
        readonly name: 'a'
        readonly params: {}
        readonly search: string
        readonly data: undefined
      }>()

      expectTypeOf(navigate('typed:product', { params: { id: '1' } })).toEqualTypeOf<NavigationResult>()
      navigate('typed:home')
      navigate('typed:reviews', { params: { id: '1' }, replace: true })
      // @ts-expect-error a declared route takes its declared params
      navigate('typed:product')
      // @ts-expect-error a declared route takes its declared params
      navigate('typed:product', { params: { slug: 'x' } })
      navigate('/any/url', { state: { from: 'here' } })
      navigate(new URL('https://example.com/'))
      navigate((url) => {
        url.searchParams.set('page', '2')
        return url
      })
      // A name nothing declares (a table registered at run time): any params
      navigate('undeclared:route', { params: { anything: 'x' } })
      const dynamic: string = '/somewhere'
      navigate(dynamic)

      expectTypeOf(href('typed:product', { id: '1' })).toEqualTypeOf<string>()
      href('typed:home')
      // @ts-expect-error product needs its id
      href('typed:product')
      href('undeclared:route', { x: '1' })
      forApp('cart').href('typed:reviews', { id: '1', page: '2' })
    }
    expect(types).toBeTypeOf('function')
  })

  it('a route handle: helm(key) typed by MarinerRoutes, its href, navigate and match; any other name takes explicit params', async () => {
    const { forApp, helm } = await copy()
    // Never called: the types are the test
    const types = () => {
      const product = helm('typed:product')
      expectTypeOf(product).toEqualTypeOf<RouteHandle<{ id: string }>>()
      expectTypeOf(product.href({ id: '1' })).toEqualTypeOf<string>()
      // @ts-expect-error product needs its id
      product.href()
      // @ts-expect-error not a param of product
      product.href({ slug: 'x' })
      expectTypeOf(product.navigate({ id: '1' })).toEqualTypeOf<NavigationResult>()
      product.navigate({ id: '1' }, { replace: true, state: { from: 'list' } })
      // @ts-expect-error product needs its id
      product.navigate()
      // @ts-expect-error navigate takes the params first, then the options
      product.navigate({ replace: true })
      expectTypeOf(product.get()).toEqualTypeOf<HandleMatch<{ id: string }> | null>()
      expectTypeOf(product.peek()).toEqualTypeOf<HandleMatch<{ id: string }> | null>()
      product.subscribe((match) => expectTypeOf(match).toEqualTypeOf<HandleMatch<{ id: string }> | null>())
      const id: string | undefined = product.get()?.params.id
      expectTypeOf(product.pattern).toEqualTypeOf<string | undefined>()

      // No params required: optional
      helm('typed:home').href()
      helm('typed:home').navigate()
      helm('typed:reviews').href({ id: '1' })
      forApp('cart').helm('typed:reviews').navigate({ id: '1', page: '2' }, { replace: true })
      // @ts-expect-error reviews needs its id
      forApp('cart').helm('typed:reviews').href({ page: '2' })

      // A name nothing declares: any params, or the ones given
      helm('undeclared:route').href({ anything: 'x' })
      expectTypeOf(helm('undeclared:route')).toEqualTypeOf<RouteHandle<RouteParams>>()
      const explicit = helm<{ id: string }>('undeclared:item')
      explicit.href({ id: '1' })
      // @ts-expect-error the params given: id required
      explicit.href()
      return id
    }
    expect(types).toBeTypeOf('function')
  })

  it("a link's params by its target", () => {
    type Table = { product: '/shop/:id'; home: '/shop' }
    expectTypeOf<LinkParams<Table, 'product'>>().toEqualTypeOf<{ params: { id: string } }>()
    expectTypeOf<LinkParams<Table, 'home'>>().toEqualTypeOf<{ params?: {} }>()
    expectTypeOf<LinkParams<Table, 'typed:product'>>().toEqualTypeOf<{ params: { id: string } }>()
    expectTypeOf<LinkParams<Table, 'typed:home'>>().toEqualTypeOf<{ params?: {} }>()
    expectTypeOf<LinkParams<Table, 'other:route'>>().toEqualTypeOf<{ params?: AnyParams }>()
    expectTypeOf<LinkParams<Table, '/a/url'>>().toEqualTypeOf<{ params?: AnyParams }>()
    expectTypeOf<LinkParams<Table, 'nothing'>>().toEqualTypeOf<{ to: never }>()
  })
})
