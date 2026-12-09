// React Router on the server (server rendering, experimental): `mariner-fe/helm/react-router/server`'s
// `createHelmRouter` and the browser's `createHelmHistory` in page views of the scoped runtimes (`installServerRuntimes`),
// rendered with `react-dom/server` as the React adapter's server entry renders them. The core caches the runtime it
// finds: one install for the file, app names of each test's own
import { createElement as h } from 'react'
import { renderToString } from 'react-dom/server'
import {
  type DataRouter,
  redirect,
  Route,
  RouterProvider,
  Routes,
  unstable_HistoryRouter as HistoryRouter,
  useParams,
} from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import type { HelmServerData } from './types'
import { installServerRuntimes, pageState, prepareRoutes, renderRedirect, routesRan } from '../server/render/runtimes'
import { renderIsland, runRender, type RenderScope } from '../server/render/scope'
import { createHelmHistory, createHelmRouter, elsewhereRoute, pageGuardsFirst } from './react-router-server'
import { ORDER_DATA, ORDER_HTML, type Order, orderRoutes } from './react-router-ssr.fixture'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let error: MockInstance<typeof console.error>
let warn: MockInstance<typeof console.warn>

beforeAll(() => installServerRuntimes())

beforeEach(() => {
  error = vi.spyOn(console, 'error').mockImplementation(() => {})
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => vi.restoreAllMocks())

/** One page view as the render service runs it: the apps prepared, then each island in its own scope */
const page = async (scope: RenderScope, islands: [string, () => string][]) => {
  const results = await runRender(scope, async () => {
    await prepareRoutes({ apps: [...new Set(islands.map(([app]) => app))] })
    return await Promise.all(
      islands.map(([app, render], index) =>
        renderIsland(scope, { index, app }, async () => {
          const before = renderRedirect(app)
          if (before) return { redirect: before }
          try {
            return { html: render(), redirect: renderRedirect(app) }
          } catch (failed) {
            return { error: (failed as Error).message }
          }
        }),
      ),
    )
  })
  const state = pageState(scope)
  return { results, state, ran: routesRan(scope) }
}

const dataOf = (state: Awaited<ReturnType<typeof page>>['state'], app: string) =>
  state[app]?.state['mariner:helm:data'] as HelmServerData | undefined

const carriedOf = (state: Awaited<ReturnType<typeof page>>['state']) =>
  Object.fromEntries(Object.entries(state).map(([app, one]) => [app, one.state]))

/** The app's `<RouterProvider>`, unchanged */
const provider = (router: DataRouter) => () => renderToString(h(RouterProvider, { router }))

/** An orders app's module: its router made at module scope, its loader counted */
const ordersModule = (
  app: string,
  options: { basename?: string; source?: string; prefix?: string; load?: (id: string) => unknown } = {},
) => {
  const load = vi.fn(options.load ?? (async (id: string): Promise<Order> => ({ id, total: 42 })))
  const router = createHelmRouter(orderRoutes(load, options.prefix), {
    app,
    ...(options.basename && { basename: options.basename }),
    ...(options.source && { source: options.source }),
  })
  return { router, load, render: provider(router) }
}

describe('React Router on the server (server rendering, experimental)', () => {
  it('runs the loaders once per page view, renders their data under the page base, and carries it', async () => {
    const { load, render } = ordersModule('rr-once', { prefix: '/orders' })
    const { results, state, ran } = await page({ url: 'https://example.com/shop/orders/7', base: '/shop' }, [
      ['rr-once', render],
      ['rr-once', render],
    ])
    // The browser hydrates this very HTML (react-router.test.ts): its link's href is the browser's
    expect(results).toEqual([
      { html: ORDER_HTML, redirect: undefined },
      { html: ORDER_HTML, redirect: undefined },
    ])
    expect(load).toHaveBeenCalledExactlyOnceWith('7')
    expect(dataOf(state, 'rr-once')).toEqual({ path: '/orders/7', search: '', base: '/shop', router: ORDER_DATA })
    expect(state['rr-once']?.seen).toEqual([['mariner:helm:data', dataOf(state, 'rr-once')]])
    expect(ran).toBe(true)
    expect(error).not.toHaveBeenCalled()
  })

  it('renders two concurrent page views at other URLs each with its own route and data', async () => {
    const { render } = ordersModule('rr-two', {
      load: async (id) => {
        await wait(id === '1' ? 20 : 0)
        return { id, total: Number(id) * 10 }
      },
    })
    const [one, two] = await Promise.all([
      page({ url: 'https://example.com/orders/1?x=1' }, [['rr-two', render]]),
      page({ url: 'https://example.com/orders/2' }, [['rr-two', render]]),
    ])
    expect(one.results[0]?.html).toContain('<p>order 1 total 10</p>')
    expect(two.results[0]?.html).toContain('<p>order 2 total 20</p>')
    expect(dataOf(one.state, 'rr-two')).toMatchObject({ path: '/orders/1', search: '?x=1' })
    expect(dataOf(two.state, 'rr-two')?.router).toEqual({ loaderData: { order: { id: '2', total: 20 } } })
  })

  it('runs no loader in a later call of the page view with its data, and embeds nothing again', async () => {
    const { load, render } = ordersModule('rr-carried')
    const first = await page({ url: 'https://example.com/orders/7' }, [['rr-carried', render]])
    const carried = carriedOf(first.state)
    const second = await page({ url: 'https://example.com/orders/7', state: carried }, [['rr-carried', render]])
    expect(second.results[0]?.html).toBe(first.results[0]?.html)
    expect(load).toHaveBeenCalledTimes(1)
    expect(second.state['rr-carried']).toEqual({ state: carried['rr-carried'], changed: {}, seen: [] })
    expect(second.ran).toBe(true)
    // At another URL the carried data is not this one's
    const third = await page({ url: 'https://example.com/orders/9', state: carried }, [['rr-carried', render]])
    expect(third.results[0]?.html).toContain('order 9')
    expect(load).toHaveBeenCalledTimes(2)
  })

  it("makes a loader's redirect() the app's redirect: its islands fall back", async () => {
    const { render } = ordersModule('rr-redirect', {
      load: async () => {
        throw redirect('/orders')
      },
    })
    const { results, state } = await page({ url: 'https://example.com/shop/orders/gone', base: '/shop' }, [
      ['rr-redirect', render],
    ])
    expect(results).toEqual([{ redirect: 'https://example.com/shop/orders' }])
    expect(dataOf(state, 'rr-redirect')?.router).toBeUndefined()
  })

  it("renders nothing at a URL that is not the app's, outside the base, and outside a page view; no loader", async () => {
    const { load, render, router } = ordersModule('rr-elsewhere')
    const { results, state, ran } = await page({ url: 'https://example.com/help/a' }, [['rr-elsewhere', render]])
    const outside = await page({ url: 'https://example.com/orders/7', base: '/shop' }, [['rr-elsewhere', render]])
    expect(results[0]?.html).toBe('')
    expect(outside.results[0]?.html).toBe('')
    expect(render()).toBe('')
    expect(router.state.location.pathname).toBe('/@mariner-elsewhere')
    expect(load).not.toHaveBeenCalled()
    // No loader's data: where it rendered only, not per request
    expect(dataOf(state, 'rr-elsewhere')).toEqual({ path: '/help/a', search: '', base: '' })
    expect(ran).toBe(false)
    expect(error).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('keeps the basename in its location, and its links under the page base and the basename', async () => {
    const { render, router } = ordersModule('rr-basename', { basename: '/rr' })
    const { results } = await page({ url: 'https://example.com/site/rr/orders/3', base: '/site' }, [
      [
        'rr-basename',
        () =>
          `${render()} ${router.state.location.pathname} ${router.createHref(new URL('https://example.com/rr/orders/5'))}`,
      ],
    ])
    expect(results[0]?.html).toBe(
      '<section><a href="/site/rr/orders/8" data-discover="true">next</a><p>order 3 total 42</p></section> /rr/orders/3 /site/rr/orders/5',
    )
  })

  it("renders each release of an app with its own module's routes (two sources in one process)", async () => {
    const v1 = ordersModule('rr-sources', { source: 'file:///v1/server.mjs', prefix: '/orders' })
    const v2 = ordersModule('rr-sources', {
      source: 'file:///v2/server.mjs',
      prefix: '/purchases',
      load: async (id) => ({ id, total: 2 }),
    })
    const at = (url: string, release: string, render: () => string) =>
      page({ url, sources: { 'rr-sources': `file:///${release}/server.mjs` } }, [['rr-sources', render]])
    const [one, two, other] = await Promise.all([
      at('https://example.com/orders/1', 'v1', v1.render),
      at('https://example.com/purchases/1', 'v2', v2.render),
      at('https://example.com/orders/1', 'v2', v2.render),
    ])
    expect(one.results[0]?.html).toContain('<p>order 1 total 42</p>')
    expect(two.results[0]?.html).toContain('<p>order 1 total 2</p>')
    // v2 has no /orders: nothing there
    expect(other.results[0]?.html).toBe('')
    expect(v1.load).toHaveBeenCalledTimes(1)
    expect(v2.load).toHaveBeenCalledTimes(1)
  })

  it("fails the render for a loader's error and for a lazy route, naming them", async () => {
    const failing = ordersModule('rr-error', {
      load: async () => {
        throw new Error('no such order')
      },
    })
    const lazy = createHelmRouter(
      [{ id: 'later', path: '/later', lazy: async () => ({ Component: () => h('p', null, 'later') }) }],
      { app: 'rr-lazy' },
    )
    const { results, state } = await page({ url: 'https://example.com/orders/1' }, [['rr-error', failing.render]])
    const later = await page({ url: 'https://example.com/later' }, [['rr-lazy', provider(lazy)]])
    expect(results[0]).toEqual({
      error:
        "rr-error: React Router's route order failed on the server (no such order); error boundaries are not rendered on the server yet",
    })
    expect(dataOf(state, 'rr-error')?.router).toBeUndefined()
    expect(later.results[0]).toEqual({
      error:
        "rr-lazy: React Router's route later is lazy, which server rendering does not support yet (the island renders in the browser)",
    })
  })

  it('leaves loader data JSON would change out of the page, with a warning (the browser runs that loader)', async () => {
    const { render } = ordersModule('rr-json', { load: async (id) => ({ id, total: 1, at: new Date(0) }) })
    const { results, state } = await page({ url: 'https://example.com/orders/1' }, [['rr-json', render]])
    expect(results[0]?.html).toContain('order 1 total 1')
    expect(dataOf(state, 'rr-json')?.router).toEqual({ loaderData: {} })
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("rr-json's route order: its loader data"))
  })

  it('pageGuardsFirst does nothing on the server', () => {
    const { router } = ordersModule('rr-guards')
    const stop = pageGuardsFirst(router)
    expect(stop).toBeTypeOf('function')
    stop()
  })
})

describe('declarative React Router on the server', () => {
  it("unstable_HistoryRouter on createHelmHistory renders each page view's route", async () => {
    const history = createHelmHistory({ app: 'rr-decl', routes: { item: '/decl/:id' } })
    const Item = () => h('p', null, `item ${useParams().id}`)
    const render = () =>
      renderToString(
        h(
          HistoryRouter,
          { history } as never,
          h(Routes, null, h(Route, { path: '/decl/:id', element: h(Item) }), h(Route, elsewhereRoute())),
        ),
      )
    const [one, two, elsewhere] = await Promise.all([
      page({ url: 'https://example.com/decl/1' }, [['rr-decl', render]]),
      page({ url: 'https://example.com/shop/decl/2', base: '/shop' }, [['rr-decl', render]]),
      page({ url: 'https://example.com/other' }, [['rr-decl', render]]),
    ])
    expect(one.results[0]?.html).toBe('<p>item 1</p>')
    expect(two.results[0]?.html).toBe('<p>item 2</p>')
    expect(elsewhere.results[0]?.html).toBe('')
    expect(warn).not.toHaveBeenCalled()
  })
})
