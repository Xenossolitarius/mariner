import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { createRuntime as createHelmRuntime } from 'mariner-fe/helm'
import type { HelmServerData, Routes } from '../../helm/types'
import { createScopedHelm, type ScopedHelm } from './helm-runtime'
import { createScopedRuntime, pageState, prepareRoutes, renderRedirect, routesRan } from './runtimes'
import { renderIsland, runRender, type RenderScope } from './scope'

// The core's `createRuntime`, called through: how many Helms a page view makes
vi.mock('mariner-fe/helm', async (original) => {
  const core = await original<typeof import('mariner-fe/helm')>()
  return { ...core, createRuntime: vi.fn(core.createRuntime) }
})

const HELM = Symbol.for('mariner.helm')
const LIGHTHOUSE = Symbol.for('mariner.lighthouse')
const holder = globalThis as unknown as Record<symbol, unknown>
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let helm: ScopedHelm
let warn: MockInstance<typeof console.warn>
let error: MockInstance<typeof console.error>

beforeEach(() => {
  helm = createScopedHelm()
  holder[HELM] = helm
  holder[LIGHTHOUSE] = createScopedRuntime()
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  error = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  delete holder[HELM]
  delete holder[LIGHTHOUSE]
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

/** The help app's module: a table with a loader, as its server module defines it at module scope */
type Loader = (context: { params: { topic: string }; url: URL; signal: AbortSignal }) => Promise<unknown>
type HelpRoutes = Routes<{ home: '/help'; topic: '/help/:topic' }, { topic: unknown }>

const helpModule = (source?: string, loader = vi.fn<Loader>(async ({ params }) => params.topic)) => {
  const routes = helm
    .forApp('help', source === undefined ? undefined : { source })
    .defineRoutes({ home: '/help', topic: '/help/:topic' }, { load: { topic: loader } }) as unknown as HelpRoutes
  return { routes, loader }
}

/** One page view: its routes prepared for `apps`, then each island `[app, render]` in its own scope */
const page = async (
  scope: RenderScope,
  islands: [string, () => unknown][],
  apps = [...new Set(islands.map(([app]) => app))],
) => {
  const html = await runRender(scope, async () => {
    await prepareRoutes({ apps })
    return await Promise.all(
      islands.map(([app, render], index) =>
        renderIsland(scope, { index, app }, async () => ({ html: await render(), redirect: renderRedirect(app) })),
      ),
    )
  })
  return { html, state: pageState(scope), ran: routesRan(scope) }
}

const dataOf = (state: Awaited<ReturnType<typeof page>>['state'], app: string) =>
  state[app]?.state['mariner:helm:data'] as HelmServerData | undefined

describe('Helm on the server (server rendering, experimental)', () => {
  it("renders each page view at its URL under its base, with its app's loaders' data, concurrently", async () => {
    const { routes, loader } = helpModule()
    loader.mockImplementation(async ({ params }) => {
      await wait(params.topic === 'a' ? 20 : 0)
      return `data ${params.topic}`
    })
    const [a, b, outside] = await Promise.all([
      page({ url: 'https://example.com/help/a' }, [['help', () => routes.current()]]),
      page({ url: 'https://example.com/shop/help/b?x=1', base: '/shop/' }, [['help', () => routes.current()]]),
      page({ url: 'https://example.com/elsewhere/help/c', base: '/shop' }, [['help', () => routes.current()]]),
    ])
    expect(a.html[0].html).toEqual({ name: 'topic', params: { topic: 'a' }, search: '', data: 'data a' })
    expect(b.html[0].html).toEqual({ name: 'topic', params: { topic: 'b' }, search: '?x=1', data: 'data b' })
    // A URL outside the base: no route, no loader
    expect(outside.html[0].html).toBeNull()
    expect(loader).toHaveBeenCalledTimes(2)
    expect(loader.mock.calls[0][0]).toMatchObject({ params: { topic: 'a' }, signal: expect.any(AbortSignal) })
    expect(String(loader.mock.calls[0][0].url)).toBe('https://example.com/help/a')

    // The data in the app's state: for the next call (`state`) and the page (`seen`)
    expect(a.state.help).toEqual({
      state: { 'mariner:helm:data': { path: '/help/a', search: '', base: '', loaded: { topic: 'data a' } } },
      changed: {},
      seen: [['mariner:helm:data', { path: '/help/a', search: '', base: '', loaded: { topic: 'data a' } }]],
    })
    expect(dataOf(b.state, 'help')).toEqual({
      path: '/help/b',
      search: '?x=1',
      base: '/shop',
      loaded: { topic: 'data b' },
    })
    expect(dataOf(outside.state, 'help')).toEqual({ path: null, search: '', base: '/shop' })
    expect([a.ran, b.ran, outside.ran]).toEqual([true, true, false])
  })

  it("gives another app's route its match without data, and its page nothing of Helm's", async () => {
    const { routes } = helpModule()
    helm.noteRoutes({ help: { home: '/help', topic: '/help/:topic' }, orders: { order: '/orders/:id' } })
    const result = await page({ url: 'https://example.com/help/returns' }, [
      ['help', () => routes.current()?.data],
      [
        'header',
        () => {
          const header = helm.forApp('header')
          return {
            topic: header.helm('help:topic').get(),
            href: header.href('orders:order' as never, { id: '7' } as never),
            match: header.helm('orders:order').get(),
          }
        },
      ],
    ])
    expect(result.html[0].html).toBe('returns')
    expect(result.html[1].html).toEqual({
      topic: { params: { topic: 'returns' }, data: undefined },
      href: '/orders/7',
      match: null,
    })
    expect(Object.keys(result.state)).toEqual(['help'])
  })

  it('makes a Helm for an app only when it has routes, a router or carried data, or its code asks for one', async () => {
    const { routes } = helpModule()
    helm.noteRoutes({ help: { home: '/help', topic: '/help/:topic' } })
    const made = vi.mocked(createHelmRuntime)
    made.mockClear()
    const result = await page({ url: 'https://example.com/help/a' }, [
      ['help', () => routes.current()?.name],
      ['plain', () => 'no Helm'],
      ['header', () => helm.forApp('header').helm('help:topic').get()],
    ])
    // help's as the page view was prepared, header's when its island asked; none for plain
    expect(made).toHaveBeenCalledTimes(2)
    expect(result.html.map((one) => one.html)).toEqual([
      'topic',
      'no Helm',
      { params: { topic: 'a' }, data: undefined },
    ])
    expect(Object.keys(result.state)).toEqual(['help'])
  })

  it('runs no loader in a later call of the page view at the same URL, and embeds nothing again', async () => {
    const { routes, loader } = helpModule()
    const first = await page({ url: 'https://example.com/help/a' }, [['help', () => routes.current()?.data]])
    const carried = Object.fromEntries(Object.entries(first.state).map(([app, one]) => [app, one.state]))
    const second = await page({ url: 'https://example.com/help/a', state: carried }, [
      ['help', () => routes.current()?.data],
    ])
    expect(second.html[0].html).toBe('a')
    expect(loader).toHaveBeenCalledTimes(1)
    expect(second.state.help).toEqual({ state: carried.help, changed: {}, seen: [] })
    // Per request still: the data came from a loader
    expect(second.ran).toBe(true)
    // At another URL the carried data is not this one's: the loader runs
    const third = await page({ url: 'https://example.com/help/b', state: carried }, [
      ['help', () => routes.current()?.data],
    ])
    expect(third.html[0].html).toBe('b')
    expect(loader).toHaveBeenCalledTimes(2)
  })

  it('reports a failed loader and renders without its data; renders without data JSON would change', async () => {
    const failure = new Error('no topics')
    const { routes } = helpModule(
      undefined,
      vi.fn<Loader>(async () => Promise.reject(failure)),
    )
    const failed = await page({ url: 'https://example.com/help/a' }, [['help', () => routes.current()]])
    expect(failed.html[0].html).toEqual({ name: 'topic', params: { topic: 'a' }, search: '', data: undefined })
    expect(error).toHaveBeenCalledWith(
      '[mariner] helm: loader failed',
      { app: 'help', route: 'topic', url: 'https://example.com/help/a' },
      failure,
    )
    expect(dataOf(failed.state, 'help')).toEqual({ path: '/help/a', search: '', base: '' })
    expect(failed.ran).toBe(true)

    const other = createScopedHelm()
    holder[HELM] = helm = other
    const dated = helpModule(
      undefined,
      vi.fn<Loader>(async () => new Map([[1, 2]])),
    )
    const lossy = await page({ url: 'https://example.com/help/a' }, [['help', () => dated.routes.current()?.data]])
    // Rendered as the browser first renders it: without the data (its loader runs there again)
    expect(lossy.html[0].html).toBeUndefined()
    expect(dataOf(lossy.state, 'help')).toEqual({ path: '/help/a', search: '', base: '' })
    expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
      expect.stringContaining("help:topic's loader data is left out of the page: JSON does not keep"),
    ])
  })

  it("renders each release of an app with its own module's routes (two sources in one process)", async () => {
    const v1 = helm.forApp('help', { source: 'file:///v1/server.mjs' })
    const v2 = helm.forApp('help', { source: 'file:///v2/server.mjs' })
    const load1 = vi.fn(async () => 'v1')
    const load2 = vi.fn(async () => 'v2')
    const old = v1.defineRoutes({ topic: '/help/:topic' }, { load: { topic: load1 } })
    const next = v2.defineRoutes({ article: '/articles/:id' }, { load: { article: load2 } })
    // Each module's own code: its table, its app's matching
    const [one, two] = await Promise.all([
      page({ url: 'https://example.com/articles/1', sources: { help: 'file:///v1/server.mjs' } }, [
        ['help', () => ({ current: old.current(), match: v1.match('/articles/1'), topic: v1.match('/help/x') })],
      ]),
      page({ url: 'https://example.com/articles/1', sources: { help: 'file:///v2/server.mjs' } }, [
        ['help', () => ({ current: next.current(), match: v2.match('/articles/1'), topic: v2.match('/help/x') })],
      ]),
    ])
    expect(one.html[0].html).toEqual({ current: null, match: null, topic: { name: 'topic', params: { topic: 'x' } } })
    expect(two.html[0].html).toEqual({
      current: { name: 'article', params: { id: '1' }, search: '', data: 'v2' },
      match: { name: 'article', params: { id: '1' } },
      topic: null,
    })
    expect(load1).not.toHaveBeenCalled()
    expect(load2).toHaveBeenCalledTimes(1)
    expect(dataOf(one.state, 'help')).toEqual({ path: '/articles/1', search: '', base: '' })
    expect(dataOf(two.state, 'help')?.loaded).toEqual({ article: 'v2' })
  })

  it("makes a navigation while rendering the island's redirect; the same URL is none; outside a render, an error", async () => {
    const { routes } = helpModule()
    const result = await page({ url: 'https://example.com/help/old' }, [
      [
        'help',
        () => {
          const match = routes.current()
          return match?.name === 'topic' && match.params.topic === 'old'
            ? void helm.forApp('help').navigate('/help/new')
            : 'x'
        },
      ],
      ['help', () => void helm.forApp('help').navigate('/help/old#top')],
      ['help', () => void helm.forApp('help').navigate('help:topic', { params: { topic: 'other' } })],
    ])
    expect(result.html.map((one) => one.redirect)).toEqual([
      'https://example.com/help/new',
      undefined,
      'https://example.com/help/other',
    ])
    expect(() => helm.forApp('help').navigate('/help')).toThrow('no page to navigate')
  })

  it('has no guards, history or base to set on the server: they do nothing', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const { routes } = helpModule()
    const guard = vi.fn(() => false)
    const result = await page({ url: 'https://example.com/help/a' }, [
      [
        'help',
        () => {
          const api = helm.forApp('help')
          const stop = api.addGuard(guard)
          stop()
          api.setState({ x: 1 })
          api.setBase('/elsewhere')
          return { state: api.state(), base: api.base, data: routes.current()?.data }
        },
      ],
    ])
    expect(result.html[0].html).toEqual({ state: undefined, base: '', data: 'a' })
    expect(guard).not.toHaveBeenCalled()
    expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
      expect.stringContaining('setHelmBase() does nothing while rendering on the server'),
    ])
  })

  it("typed params: the app's own, and another app's from the notes; a value that does not fit is no match", async () => {
    const shop = helm
      .forApp('shop')
      .defineRoutes({ product: { path: '/shop/:id', params: { id: Number } }, home: '/shop' })
    helm.noteRoutes({ shop: { product: { path: '/shop/:id', params: { id: 'number' } }, home: '/shop' } })
    const at = (path: string) =>
      page({ url: `https://example.com${path}` }, [
        ['shop', () => shop.current()?.params],
        ['header', () => helm.forApp('header').helm('shop:product').get()?.params],
      ])
    expect((await at('/shop/42')).html.map((one) => one.html)).toEqual([{ id: 42 }, { id: 42 }])
    expect((await at('/shop/abc')).html.map((one) => one.html)).toEqual([undefined, undefined])
  })

  it('an app redefining a table with other types is another table; a bad type throws as the module is loaded', async () => {
    const api = helm.forApp('shop')
    const typed = api.defineRoutes({ product: { path: '/shop/:id', params: { id: Number } } })
    const listed = api.defineRoutes({ product: { path: '/shop/:id', params: { id: ['1', '2'] } } })
    const result = await page({ url: 'https://example.com/shop/2' }, [
      ['shop', () => [typed.match('/shop/2')?.params, listed.match('/shop/2')?.params, listed.match('/shop/3')]],
    ])
    expect(result.html[0].html).toEqual([{ id: 2 }, { id: '2' }, null])
    expect(() => api.defineRoutes({ rest: { path: '/:all*', params: { all: Number as never } } })).toThrow('all')
    expect(() => api.defineQuery({ day: (() => 1) as never })).toThrow('day')
  })

  it("an app's query keys: each page view's own values, nothing embedded; setting them is the island's redirect", async () => {
    const query = helm.forApp('shop').defineQuery({ page: Number, color: ['red', 'blue'] })
    const heard = vi.fn()
    const [one, two] = await Promise.all([
      page({ url: 'https://example.com/shop?page=2&color=green&utm=x' }, [
        ['shop', () => [query.get(), query.peek(), query.href({ page: 3 })]],
        ['shop', () => void query.subscribe(heard)],
        ['shop', () => void query.set({ color: 'red', page: undefined })],
        ['shop', () => void query.set({ page: 2 })],
      ]),
      page({ url: 'https://example.com/base/shop?color=blue', base: '/base' }, [
        ['shop', async () => (await wait(5), query.get())],
      ]),
    ])
    expect(one.html[0].html).toEqual([{ page: 2 }, { page: 2 }, '/shop?page=3&color=green&utm=x'])
    expect(heard.mock.calls).toEqual([[{ page: 2 }]])
    expect(one.html.map(({ redirect }) => redirect)).toEqual([
      undefined,
      undefined,
      'https://example.com/shop?color=red&utm=x',
      undefined,
    ])
    expect(two.html[0].html).toEqual({ color: 'blue' })
    expect(one.state).toEqual({})
    expect(() => query.href({ page: 'two' as never })).toThrow('page')
  })

  it("outside a page view: the process's Helm, at no URL", async () => {
    const { routes } = helpModule()
    expect(routes.current()).toBeNull()
    expect(helm.forApp('help').route().path).toBeNull()
    expect(routes.href('topic', { topic: 'x' })).toBe('/help/x')
    await expect(prepareRoutes({ apps: ['help'] })).rejects.toThrow('inside runRender')
  })
})
