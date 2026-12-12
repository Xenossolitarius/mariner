// TanStack Router on the server (server rendering, experimental): `mariner-fe/helm/tanstack-router/server`'s
// `createHelmRouter` in page views of the scoped runtimes (`installServerRuntimes`), rendered with `react-dom/server`
// as the React adapter's server entry renders them. The core caches the runtime it finds: one install for the file,
// app names of each test's own
import { RouterProvider } from '@tanstack/react-router'
import { createElement as h } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { inspect } from './index'
import type { HelmServerData } from './types'
import { installServerRuntimes, pageState, prepareRoutes, renderRedirect, routesRan } from '../server/render/runtimes'
import { renderIsland, runRender, type RenderScope } from '../server/render/scope'
import { createHelmRouter, pageGuardsFirst, type ServerData } from './tanstack-router-server'
import {
  ORDER_ERROR_HTML,
  ORDER_HTML,
  type Order,
  orderErrorMatches,
  orderMatches,
  orderTree,
} from './tanstack-router-ssr.fixture'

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

const matchesOf = (state: Awaited<ReturnType<typeof page>>['state'], app: string) =>
  (dataOf(state, app)?.router as ServerData | undefined)?.matches

const carriedOf = (state: Awaited<ReturnType<typeof page>>['state']) =>
  Object.fromEntries(Object.entries(state).map(([app, one]) => [app, one.state]))

/** An orders app's module: its router made at module scope, its loader counted, rendered by `<RouterProvider>` */
const ordersModule = (
  app: string,
  options: { basepath?: string; source?: string; load?: (id: string) => unknown } = {},
) => {
  const load = vi.fn(options.load ?? (async (id: string): Promise<Order> => ({ id, total: 42 })))
  const router = createHelmRouter({
    routeTree: orderTree(load),
    app,
    ...(options.basepath && { basepath: options.basepath }),
    ...(options.source && { source: options.source }),
  })
  return { router, load, render: () => renderToString(h(RouterProvider, { router })) }
}

describe('TanStack Router on the server (server rendering, experimental)', () => {
  it('runs the loaders once per page view, renders their data with links under the page base, and carries it', async () => {
    const { load, render } = ordersModule('ts-once')
    const { results, state, ran } = await page({ url: 'https://example.com/shop/orders/7', base: '/shop' }, [
      ['ts-once', render],
      ['ts-once', render],
    ])
    // The browser hydrates this very HTML from these matches (tanstack-router.test.ts): links under the page base, no
    // Suspense boundary around the root (a child match has one), as TanStack renders once it hydrated
    expect(results).toEqual([
      { html: ORDER_HTML, redirect: undefined },
      { html: ORDER_HTML, redirect: undefined },
    ])
    expect(load).toHaveBeenCalledExactlyOnceWith('7')
    expect(dataOf(state, 'ts-once')).toMatchObject({ path: '/orders/7', search: '', base: '/shop' })
    expect(matchesOf(state, 'ts-once')).toEqual(orderMatches(expect.any(Number) as number))
    expect(state['ts-once']?.seen).toEqual([['mariner:helm:data', dataOf(state, 'ts-once')]])
    expect(ran).toBe(true)
    expect(error).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('registers its routes with Helm, named as flat-file routing names their files', () => {
    ordersModule('ts-table')
    const tables = inspect()
      .tables()
      .filter((one) => one.app === 'ts-table')
    expect(tables.map((one) => one.routes)).toEqual([
      { 'orders.$orderId': '/orders/:orderId', about: '/about', gone: '/gone', index: '/' },
    ])
  })

  it('renders two concurrent page views at other URLs each with its own route and data', async () => {
    const { render } = ordersModule('ts-two', {
      load: async (id) => {
        await wait(id === '1' ? 20 : 0)
        return { id, total: Number(id) * 10 }
      },
    })
    const [one, two] = await Promise.all([
      page({ url: 'https://example.com/orders/1?x=1' }, [['ts-two', render]]),
      page({ url: 'https://example.com/orders/2' }, [['ts-two', render]]),
    ])
    expect(one.results[0]?.html).toContain('<p>order 1 total 10</p>')
    expect(two.results[0]?.html).toContain('<p>order 2 total 20</p>')
    expect(dataOf(one.state, 'ts-two')).toMatchObject({ path: '/orders/1', search: '?x=1' })
    expect(matchesOf(two.state, 'ts-two')?.[1]).toMatchObject({ l: { id: '2', total: 20 } })
  })

  it('runs no loader in a later call of the page view with its data', async () => {
    const { load, render } = ordersModule('ts-carried')
    const first = await page({ url: 'https://example.com/orders/7' }, [['ts-carried', render]])
    const carried = carriedOf(first.state)
    const second = await page({ url: 'https://example.com/orders/7', state: carried }, [['ts-carried', render]])
    expect(second.results[0]?.html).toBe(first.results[0]?.html)
    expect(load).toHaveBeenCalledTimes(1)
    expect(second.ran).toBe(true)
    // At another URL the carried data is not this one's
    const third = await page({ url: 'https://example.com/orders/9', state: carried }, [['ts-carried', render]])
    expect(third.results[0]?.html).toContain('order 9')
    expect(load).toHaveBeenCalledTimes(2)
  })

  it("sends every match, but runs nothing a page is a request's for at a route without a loader", async () => {
    const { load, render } = ordersModule('ts-static')
    const { results, state, ran } = await page({ url: 'https://example.com/about' }, [['ts-static', render]])
    expect(results[0]?.html).toContain('<p>about</p>')
    expect(matchesOf(state, 'ts-static')?.map((match) => match.r)).toEqual(['__root__', '/about'])
    expect(load).not.toHaveBeenCalled()
    expect(ran).toBe(false)
  })

  it("makes a beforeLoad's redirect the app's redirect, under the page base: its islands fall back", async () => {
    const { load, render } = ordersModule('ts-redirect')
    const { results } = await page({ url: 'https://example.com/shop/gone', base: '/shop' }, [['ts-redirect', render]])
    expect(results).toEqual([{ redirect: 'https://example.com/shop/orders/1' }])
    expect(load).not.toHaveBeenCalled()
  })

  it("renders nothing at a URL that is not the app's, outside the base, and outside a page view; no loader", async () => {
    const { load, render, router } = ordersModule('ts-elsewhere')
    const { results, ran } = await page({ url: 'https://example.com/help/a/b' }, [['ts-elsewhere', render]])
    const outside = await page({ url: 'https://example.com/orders/7', base: '/shop' }, [['ts-elsewhere', render]])
    // A path TanStack matches only in part (its not-found) is not the app's either
    const deeper = await page({ url: 'https://example.com/orders/7/lines' }, [['ts-elsewhere', render]])
    // Not even the root's layout
    expect(results[0]?.html).toBe('')
    expect(outside.results[0]?.html).toBe('')
    expect(deeper.results[0]?.html).toBe('')
    expect(render()).toBe('')
    expect(router.state.location.pathname).toBe('/@mariner-elsewhere')
    expect(load).not.toHaveBeenCalled()
    expect(ran).toBe(false)
    expect(error).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('keeps the basepath in its location, and its links under the page base and the basepath', async () => {
    const { render, router } = ordersModule('ts-basepath', { basepath: '/ts' })
    const { results } = await page({ url: 'https://example.com/site/ts/orders/3', base: '/site' }, [
      ['ts-basepath', () => `${render()} ${router.state.location.pathname}`],
    ])
    expect(results[0]?.html).toContain('<p>order 3 total 42</p>')
    expect(results[0]?.html).toContain('href="/site/ts/orders/3"')
    expect(results[0]?.html).toMatch(/ \/orders\/3$/)
  })

  it("renders each release of an app with its own module's routes (two sources in one process)", async () => {
    const v1 = ordersModule('ts-sources', { source: 'file:///v1/server.mjs' })
    const v2 = ordersModule('ts-sources', { source: 'file:///v2/server.mjs', load: async (id) => ({ id, total: 2 }) })
    const at = (release: string, render: () => string) =>
      page({ url: 'https://example.com/orders/1', sources: { 'ts-sources': `file:///${release}/server.mjs` } }, [
        ['ts-sources', render],
      ])
    const [one, two] = await Promise.all([at('v1', v1.render), at('v2', v2.render)])
    expect(one.results[0]?.html).toContain('<p>order 1 total 42</p>')
    expect(two.results[0]?.html).toContain('<p>order 1 total 2</p>')
    expect(v1.load).toHaveBeenCalledTimes(1)
    expect(v2.load).toHaveBeenCalledTimes(1)
  })

  it("renders the route's error component for its loader's error, logs it, carries it, and replays it", async () => {
    const { load, render } = ordersModule('ts-error', {
      load: async () => {
        throw new TypeError('no such order')
      },
    })
    const first = await page({ url: 'https://example.com/shop/orders/8', base: '/shop' }, [['ts-error', render]])
    expect(first.results[0]?.html).toBe(ORDER_ERROR_HTML)
    expect(matchesOf(first.state, 'ts-error')).toEqual(orderErrorMatches(expect.any(Number) as number))
    expect(first.ran).toBe(true)
    expect(error).toHaveBeenCalledExactlyOnceWith(
      "[mariner] ts-error: TanStack Router's route /orders/$orderId failed on the server; its error component renders it:",
      expect.objectContaining({ message: 'no such order' }),
    )
    const second = await page(
      { url: 'https://example.com/shop/orders/8', base: '/shop', state: carriedOf(first.state) },
      [['ts-error', render]],
    )
    expect(second.results[0]?.html).toBe(first.results[0]?.html)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('leaves loader data JSON would change out of the page, with a warning (the browser loads the route)', async () => {
    const { render } = ordersModule('ts-json', { load: async (id) => ({ id, total: 1, at: new Date(0) }) })
    const { results, state } = await page({ url: 'https://example.com/orders/1' }, [['ts-json', render]])
    expect(results[0]?.html).toContain('order 1 total 1')
    const order = matchesOf(state, 'ts-json')?.[1]
    expect(order).toMatchObject({ s: 'pending' })
    expect(order).not.toHaveProperty('l')
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("ts-json's route /orders/$orderId: its loader data is left out of the page"),
    )
  })

  it('reads and writes through to the page view’s router, and outside one to a router rendering nothing', async () => {
    const { router, render } = ordersModule('ts-proxy')
    expect(router.state.location.pathname).toBe('/@mariner-elsewhere')
    const { results } = await page({ url: 'https://example.com/orders/4' }, [
      ['ts-proxy', () => `${router.state.location.pathname} ${'routesById' in router} ${render().length > 0}`],
    ])
    expect(results[0]?.html).toBe('/orders/4 true true')
  })

  it('pageGuardsFirst does nothing on the server', () => {
    const { router } = ordersModule('ts-guards')
    const stop = pageGuardsFirst(router)
    expect(stop).toBeTypeOf('function')
    stop()
  })
})
