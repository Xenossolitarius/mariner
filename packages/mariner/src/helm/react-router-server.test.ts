// React Router on the server (server rendering, experimental): `mariner-fe/helm/react-router/server`'s
// `createHelmRouter` and the browser's `createHelmHistory` in page views of the scoped runtimes (`installServerRuntimes`),
// rendered with `react-dom/server` as the React adapter's server entry renders them. The core caches the runtime it
// finds: one install for the file, app names of each test's own
import { createElement as h } from 'react'
import { renderToString } from 'react-dom/server'
import {
  data,
  type DataRouter,
  type DataStrategyFunction,
  redirect,
  Route,
  RouterProvider,
  Routes,
  unstable_HistoryRouter as HistoryRouter,
  useParams,
} from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import type { HelmServerData } from './types'
import type { Submission } from '../server/render/call'
import {
  installServerRuntimes,
  pageState,
  prepareRoutes,
  renderRedirect,
  routesRan,
  submissions,
} from '../server/render/runtimes'
import { renderIsland, runRender, type RenderScope } from '../server/render/scope'
import { createHelmHistory, createHelmRouter, elsewhereRoute, pageGuardsFirst } from './react-router-server'
import {
  boundaryRoutes,
  FORM_DATA,
  FORM_HTML,
  formRoutes,
  lazyRoutes,
  ORDER_404_DATA,
  ORDER_404_HTML,
  ORDER_DATA,
  ORDER_HTML,
  type Order,
  orderRoutes,
} from './react-router-ssr.fixture'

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
const page = async (
  scope: RenderScope,
  islands: [string, () => string][],
  form: { request?: Request; submission?: Submission; signal?: AbortSignal } = {},
) => {
  const results = await runRender(scope, async () => {
    await prepareRoutes({ apps: [...new Set(islands.map(([app]) => app))], ...form })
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
  return { results, state, ran: routesRan(scope), submitted: submissions(scope) }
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

  it("fails the render for a loader's error no route above has an error boundary for, naming the route", async () => {
    const failing = ordersModule('rr-error', {
      load: async () => {
        throw new Error('no such order')
      },
    })
    const { results, state } = await page({ url: 'https://example.com/orders/1' }, [['rr-error', failing.render]])
    expect(results[0]).toEqual({
      error:
        "rr-error: React Router's route order failed on the server (no such order), and no route above it has an error boundary (the island renders in the browser)",
    })
    expect(dataOf(state, 'rr-error')?.router).toBeUndefined()
  })

  it("renders the route's error boundary for a response its loader threw, carries it, and replays it", async () => {
    const load = vi.fn(async (): Promise<Order> => {
      throw data('no order', { status: 404 })
    })
    const router = createHelmRouter(boundaryRoutes(load, 'order'), { app: 'rr-404' })
    const first = await page({ url: 'https://example.com/shop/orders/7', base: '/shop' }, [
      ['rr-404', provider(router)],
    ])
    // The browser hydrates this very HTML from this data (react-router.test.ts)
    expect(first.results[0]).toEqual({ html: ORDER_404_HTML, redirect: undefined })
    expect(dataOf(first.state, 'rr-404')?.router).toEqual(ORDER_404_DATA)
    expect(first.ran).toBe(true)
    // The app's answer, not a failure: no line
    expect(error).not.toHaveBeenCalled()
    // A later call of the page view: the boundary from the carried error, no loader run
    const second = await page(
      { url: 'https://example.com/shop/orders/7', base: '/shop', state: carriedOf(first.state) },
      [['rr-404', provider(router)]],
    )
    expect(second.results[0]?.html).toBe(ORDER_404_HTML)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it("renders an Error's boundary above the route, with its message in development and none in production", async () => {
    const load = vi.fn(async (): Promise<Order> => {
      throw new TypeError('no such order')
    })
    const router = createHelmRouter(boundaryRoutes(load, 'layout'), { app: 'rr-caught' })
    const render = provider(router)
    const dev = await page({ url: 'https://example.com/orders/1' }, [['rr-caught', render]])
    expect(dev.results[0]?.html).toBe('<p>error no such order</p>')
    // Keyed by the boundary that caught it (the layout), the type by name
    expect(dataOf(dev.state, 'rr-caught')?.router).toEqual({
      loaderData: {},
      errors: { layout: { message: 'no such order', __type: 'Error', __subType: 'TypeError' } },
    })
    expect(error).toHaveBeenCalledExactlyOnceWith(
      "[mariner] rr-caught: React Router's route order failed on the server; its error boundary (layout) renders it:",
      expect.objectContaining({ message: 'no such order' }),
    )
    // Carried: the order route (no data, its boundary's error) answered with it, its loader not run again
    const again = await page({ url: 'https://example.com/orders/1', state: carriedOf(dev.state) }, [
      ['rr-caught', render],
    ])
    expect(again.results[0]?.html).toBe('<p>error no such order</p>')
    expect(load).toHaveBeenCalledTimes(1)

    vi.stubEnv('NODE_ENV', 'production')
    try {
      const prod = await page({ url: 'https://example.com/orders/2' }, [['rr-caught', render]])
      expect(prod.results[0]?.html).toBe('<p>error Unexpected Server Error</p>')
      expect(dataOf(prod.state, 'rr-caught')?.router).toEqual({
        loaderData: {},
        errors: { layout: { message: 'Unexpected Server Error', __type: 'Error' } },
      })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('loads a lazy route the URL matches, runs its loader once per page view, and carries its data', async () => {
    const load = vi.fn(async (id: string): Promise<Order> => ({ id, total: 42 }))
    const router = createHelmRouter(lazyRoutes(load), { app: 'rr-lazy' })
    const first = await page({ url: 'https://example.com/shop/orders/7', base: '/shop' }, [
      ['rr-lazy', provider(router)],
      ['rr-lazy', provider(router)],
    ])
    expect(first.results).toEqual([
      { html: ORDER_HTML, redirect: undefined },
      { html: ORDER_HTML, redirect: undefined },
    ])
    expect(dataOf(first.state, 'rr-lazy')?.router).toEqual(ORDER_DATA)
    expect(load).toHaveBeenCalledExactlyOnceWith('7')
    const second = await page(
      { url: 'https://example.com/shop/orders/7', base: '/shop', state: carriedOf(first.state) },
      [['rr-lazy', provider(router)]],
    )
    expect(second.results[0]?.html).toBe(ORDER_HTML)
    expect(second.ran).toBe(true)
    expect(load).toHaveBeenCalledTimes(1)
    // The list (no loader, no lazy route): nothing to carry
    const list = await page({ url: 'https://example.com/orders' }, [['rr-lazy', provider(router)]])
    expect(list.results[0]?.html).toContain('<p>list</p>')
    expect(dataOf(list.state, 'rr-lazy')?.router).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
  })

  it("runs the app's own dataStrategy around the loaders, and around the carried data", async () => {
    const seen: string[][] = []
    const dataStrategy: DataStrategyFunction = async ({ matches }) => {
      const loading = matches.filter((match) => match.shouldLoad)
      seen.push(loading.map((match) => match.route.id))
      const results = await Promise.all(loading.map((match) => match.resolve()))
      return Object.fromEntries(loading.map((match, index) => [match.route.id, results[index]!]))
    }
    const load = vi.fn(async (id: string): Promise<Order> => ({ id, total: 42 }))
    const router = createHelmRouter(orderRoutes(load), { app: 'rr-strategy', dataStrategy })
    const first = await page({ url: 'https://example.com/shop/orders/7', base: '/shop' }, [
      ['rr-strategy', provider(router)],
    ])
    const second = await page(
      { url: 'https://example.com/shop/orders/7', base: '/shop', state: carriedOf(first.state) },
      [['rr-strategy', provider(router)]],
    )
    expect([first.results[0]?.html, second.results[0]?.html]).toEqual([ORDER_HTML, ORDER_HTML])
    expect(seen).toEqual([['order'], ['order']])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('leaves loader data JSON would change out of the page, with a warning (the browser runs that loader)', async () => {
    const { render } = ordersModule('rr-json', { load: async (id) => ({ id, total: 1, at: new Date(0) }) })
    const { results, state } = await page({ url: 'https://example.com/orders/1' }, [['rr-json', render]])
    expect(results[0]?.html).toContain('order 1 total 1')
    expect(dataOf(state, 'rr-json')?.router).toEqual({ loaderData: {} })
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("rr-json's route order: its loader data"))
  })

  it("sends a caught response's data JSON would change as null, with a warning", async () => {
    const load = vi.fn(async (): Promise<Order> => {
      throw data(new Date(0), { status: 404 })
    })
    const router = createHelmRouter(boundaryRoutes(load, 'order'), { app: 'rr-404-json' })
    const { results, state } = await page({ url: 'https://example.com/orders/7' }, [['rr-404-json', provider(router)]])
    expect(results[0]?.html).toContain('<p>404 ')
    expect(dataOf(state, 'rr-404-json')?.router).toEqual({
      loaderData: {},
      errors: { ...ORDER_404_DATA.errors, order: { ...ORDER_404_DATA.errors.order, data: null } },
    })
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("rr-404-json's route order: the error its boundary caught is sent without its data"),
    )
  })

  it('pageGuardsFirst does nothing on the server', () => {
    const { router } = ordersModule('rr-guards')
    const stop = pageGuardsFirst(router)
    expect(stop).toBeTypeOf('function')
    stop()
  })
})

describe("React Router's actions on the server: the form a page answers (server rendering, experimental)", () => {
  const formApp = (
    app: string,
    act: (fields: FormData) => unknown = (fields) => ({ text: `got ${fields.get('message') as string}` }),
    options: { dataStrategy?: DataStrategyFunction; basename?: string } = {},
  ) => {
    const action = vi.fn(act)
    const load = vi.fn(() => 'guest')
    const router = createHelmRouter(formRoutes(action, load), { app, ...options })
    const render = provider(router)
    const send = (path: string, body: string | Uint8Array, more: Partial<RenderScope> = {}) => {
      const url = `https://example.com${path}`
      return page({ url, ...more }, [[app, render]], {
        request: new Request(url, { headers: { 'content-type': 'application/x-www-form-urlencoded' } }),
        submission: { body },
      })
    }
    return { action, load, render, send }
  }

  it("runs the matched route's action once, then its loaders, and renders its data, which the browser gets", async () => {
    const { action, load, render } = formApp('rr-form')
    const url = 'https://example.com/contact'
    const { results, state, ran, submitted } = await page(
      { url },
      [
        ['rr-form', render],
        ['rr-form', render],
      ],
      {
        request: new Request(url, { headers: { 'content-type': 'application/x-www-form-urlencoded' } }),
        submission: { body: new TextEncoder().encode('message=hi') },
      },
    )
    // The browser hydrates this very HTML (react-router.test.ts)
    expect(results).toEqual([
      { html: FORM_HTML, redirect: undefined },
      { html: FORM_HTML, redirect: undefined },
    ])
    expect(action).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledTimes(1)
    expect(dataOf(state, 'rr-form')?.router).toEqual(FORM_DATA)
    expect(ran).toBe(true)
    expect([...submitted!.apps]).toEqual(['rr-form'])
    expect(submitted!.cookies).toEqual([])
    expect(warn).not.toHaveBeenCalled()
  })

  it('never runs it again in a later call of the page view: its data carried, its redirect too', async () => {
    const { action, send } = formApp('rr-form-again', (fields) =>
      fields.get('message') === 'go' ? redirect('/contact/1') : { text: 'once' },
    )
    const first = await send('/contact', 'message=hi')
    const second = await send('/contact', 'message=hi', { state: carriedOf(first.state) })
    expect(second.results[0]?.html).toContain('guest: once')
    expect(second.results).toEqual(first.results)
    expect(action).toHaveBeenCalledTimes(1)

    const gone = await send('/contact', 'message=go')
    const after = await send('/contact', 'message=go', { state: carriedOf(gone.state) })
    expect(gone.results).toEqual([{ redirect: 'https://example.com/contact/1' }])
    expect(after.results).toEqual(gone.results)
    expect([...after.submitted!.apps]).toEqual(['rr-form-again'])
    expect(action).toHaveBeenCalledTimes(2)
  })

  it('never runs it again after a call whose timeout cut it off', async () => {
    const { action, send, render } = formApp('rr-form-slow', async () => {
      await wait(30)
      return { text: 'late' }
    })
    const url = 'https://example.com/contact'
    const cut = await page({ url }, [['rr-form-slow', render]], {
      request: new Request(url, { headers: { 'content-type': 'application/x-www-form-urlencoded' } }),
      submission: { body: 'message=hi' },
      signal: AbortSignal.timeout(10),
    })
    const later = await send('/contact', 'message=hi', { state: carriedOf(cut.state) })
    expect(later.results[0]?.html).toContain('guest: nothing sent')
    expect(action).toHaveBeenCalledTimes(1)
  })

  it("gives the cookies its response sets, with data, a redirect and an error; a loader's never", async () => {
    const headers = { 'Set-Cookie': 'session=1; Path=/' }
    const { send } = formApp('rr-form-cookies', (fields) => {
      if (fields.get('message') === 'go') return redirect('/contact/1', { headers })
      if (fields.get('message') === 'no') throw data('not you', { status: 403, headers })
      return data({ text: 'in' }, { headers })
    })
    for (const message of ['hi', 'go', 'no']) {
      const { submitted } = await send('/contact', `message=${message}`)
      expect(submitted!.cookies, message).toEqual(['session=1; Path=/'])
    }
    expect((await page({ url: 'https://example.com/contact' }, [])).submitted?.cookies ?? []).toEqual([])
  })

  it("renders its error boundary for what it throws, the error carried; the log names the route's action", async () => {
    const { send } = formApp('rr-form-error', (fields) => {
      if (fields.get('message') === 'no') throw data('not you', { status: 403 })
      throw new Error('the mail server is down')
    })
    const refused = await send('/contact', 'message=no')
    expect(refused.results[0]?.html).toBe('<p>403 not you</p>')
    expect(error).not.toHaveBeenCalled()
    const down = await send('/contact', 'message=hi')
    expect(down.results[0]?.html).toBe('<p>error the mail server is down</p>')
    expect(dataOf(down.state, 'rr-form-error')?.router).toEqual({
      loaderData: {},
      errors: { contact: { message: 'the mail server is down', __type: 'Error' } },
    })
    expect(error.mock.calls[0]?.[0]).toContain("React Router's route contact (its action) failed on the server")
  })

  it('renders as for a GET where the route has no action, and where the URL is not the app’s', async () => {
    const { action, load, send } = formApp('rr-form-none')
    const { results, submitted } = await send('/contact/1', 'message=hi')
    expect(results[0]?.html).toBe('<p>sent</p>')
    expect(submitted!.apps.size).toBe(0)
    expect(load).toHaveBeenCalledTimes(1)
    expect((await send('/elsewhere', 'message=hi')).results[0]?.html).toBe('')
    expect(action).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  it("writes the form's action with the app's basename; React Router leaves the page base out of it", async () => {
    const based = formApp('rr-form-basename', undefined, { basename: '/shop' })
    const { results } = await based.send('/shop/contact', 'message=hi')
    expect(results[0]?.html).toContain('action="/shop/contact"')
    expect(results[0]?.html).toContain('guest: got hi')
    // Its `useFormAction` knows its own basename only (a link asks the history): a form sent before the app runs in
    // the browser would go to `/contact`. Documented: `basename`, not a page base, for an app with forms
    const under = formApp('rr-form-base')
    const page = await under.send('/shop/contact', 'message=hi', { base: '/shop' })
    expect(page.results[0]?.html).toContain('action="/contact"')
    expect(page.results[0]?.html).toContain('guest: got hi')
  })

  it("runs a lazy route's action, through the app's own data strategy too", async () => {
    const asked: string[] = []
    const { action, send } = formApp('rr-form-lazy', undefined, {
      dataStrategy: async ({ request, matches }) => {
        asked.push(request.method)
        const load = matches.filter((match) => match.shouldLoad)
        const results = await Promise.all(load.map((match) => match.resolve()))
        return Object.fromEntries(load.map((match, index) => [match.route.id, results[index]!]))
      },
    })
    const { results } = await send('/lazy', 'message=hi')
    expect(results[0]?.html).toContain('guest: got hi')
    expect(action).toHaveBeenCalledTimes(1)
    expect(asked).toEqual(['POST', 'GET'])
  })

  it('says when the page cannot carry what it gave (no JSON), and sends nothing for an action that gave nothing', async () => {
    const { send } = formApp('rr-form-json', (fields) =>
      fields.get('message') === 'map' ? { text: 'a map', map: new Map() } : undefined,
    )
    const lossy = await send('/contact', 'message=map')
    expect(lossy.results[0]?.html).toContain('guest: a map')
    expect(dataOf(lossy.state, 'rr-form-json')?.router).toEqual({ loaderData: { contact: 'guest' }, actionData: {} })
    expect(warn.mock.calls[0]?.[0]).toContain("rr-form-json's route contact: its action data is left out of the page")
    const nothing = await send('/contact', 'message=hi')
    expect(dataOf(nothing.state, 'rr-form-json')?.router).toEqual({ loaderData: { contact: 'guest' } })
    expect(warn).toHaveBeenCalledTimes(1)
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
