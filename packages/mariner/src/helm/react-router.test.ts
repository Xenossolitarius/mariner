// @vitest-environment jsdom
// React Router 8 on Helm's history: `createHelmRouter` (a data router, `<RouterProvider>`) and
// `createHelmHistory` (`unstable_HistoryRouter`), the real router and React mounted through
// `createReactNavigator`, on the Helm runtime `mariner-fe/helm` installs (jsdom: the History fallback; two routers'
// entries on the Navigation API: histories.test.ts). Each test uses app names and paths of its own
import { satisfies } from 'semver'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createElement, type ReactNode } from 'react'
import {
  createBrowserRouter,
  type DataRouter,
  Link,
  type NavigateFunction,
  isRouteErrorResponse,
  Outlet,
  redirect,
  Route,
  RouterProvider,
  type RouteObject,
  Routes,
  UNSAFE_createRouter,
  unstable_HistoryRouter as HistoryRouter,
  useLoaderData,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router'
import routerPackage from 'react-router/package.json'
import packageJson from '../../package.json'
import { createReactNavigator } from '../navigator/react'
import { forApp, inspect, registerRoutes, setHelmBase } from './index'
import { useHelm } from './react'
import {
  createHelmHistory,
  createHelmRouter,
  elsewhereRoute,
  type HelmRouterOptions,
  pageGuardsFirst,
} from './react-router'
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
import type { NavigateDetail, PendingNavigation, Routes as TableRoutes, RouteTable } from './types'

// A pass-through spy: what `createHelmRouter` gives React Router's `createRouter`
vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>()
  return { ...actual, UNSAFE_createRouter: vi.fn(actual.UNSAFE_createRouter) }
})

const host = () => {
  const element = document.createElement('div')
  document.body.append(element)
  return element
}

const tasks = async (count = 3) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const navigated = () =>
  new Promise<NavigateDetail>((resolve) =>
    document.addEventListener('mariner-helm:navigate', (event) => resolve(event.detail), { once: true }),
  )

const popped = () =>
  new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }))

/** The page at `path` before the apps start (the route follows the URL as the base is set again) */
const at = (path: string, base = '') => {
  history.replaceState(null, '', path)
  setHelmBase(base)
}

/** Until `check` passes: React Router loads and renders in transitions */
const until = (check: () => void) => vi.waitFor(check, { timeout: 1000, interval: 5 })

let navigateOf: Record<string, NavigateFunction> = {}

/** The layout: links, the app's `useNavigate` kept for the test, the outlet in a main */
const layout = (app: string, links: string[] = []) =>
  function Layout() {
    navigateOf[app] = useNavigate()
    return createElement(
      'div',
      null,
      createElement(
        'nav',
        null,
        links.map((to) => createElement(Link, { key: to, to }, to)),
      ),
      createElement('main', null, createElement(Outlet)),
    )
  }

function List() {
  return createElement('p', null, 'list')
}

function Item() {
  const { id } = useParams()
  const data = useLoaderData<string | undefined>()
  const { state } = useLocation()
  const from = (state as { from?: string } | null)?.from
  return createElement('p', null, ['item', id, data, from && `from ${from}`].filter(Boolean).join(' '))
}

/** The app's routes under `/{prefix}`: a layout with `list` (index) and `item` (`:id`, a loader) */
const routesOf = (app: string, prefix: string, links?: string[]): RouteObject[] => [
  {
    id: 'layout',
    path: prefix,
    Component: layout(app, links),
    children: [
      { id: 'list', index: true, Component: List },
      { id: 'item', path: ':id', Component: Item, loader: ({ params }) => `loaded ${params.id}` },
    ],
  },
]

/** A data router app: `createHelmRouter` under `<RouterProvider>` */
const reactRouterApp = async (app: string, routes: RouteObject[], options: Omit<HelmRouterOptions, 'app'> = {}) => {
  const router = createHelmRouter(routes, { app, ...options })
  const element = host()
  const mounted = createReactNavigator(() => createElement(RouterProvider, { router }), { name: app }).mount(element)
  await mounted.ready
  await tasks()
  const view = () => element.querySelector('main')?.textContent ?? element.textContent
  return { router, element, mounted, view }
}

/** A `helm` app (the React binding): `name id` of its match, nothing off its routes */
const tableApp = async <T extends RouteTable>(app: string, table: T) => {
  const routes = forApp(app).defineRoutes(table) as TableRoutes<T>
  function Page() {
    const match = useHelm(routes) as { name: string; params: Record<string, string> } | null
    return match ? createElement('p', null, `${match.name} ${match.params.id ?? ''}`.trim()) : null
  }
  const element = host()
  const mounted = createReactNavigator(Page, { name: app }).mount(element)
  await mounted.ready
  await tasks()
  return { routes, element }
}

const tableOf = (app: string) =>
  inspect()
    .tables()
    .find((table) => table.app === app)

beforeEach(() => {
  vi.stubGlobal('scrollTo', () => {})
  navigateOf = {}
})

afterEach(async () => {
  document.body.replaceChildren()
  at('/')
  await tasks()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("React Router's navigations are the page's", () => {
  it('<Link> and useNavigate navigate the page as the app, after the loaders; a helm app follows', async () => {
    at('/rr1b')
    const other = await tableApp('rr1b', { about: '/rr1b' })
    const { router, element, view } = await reactRouterApp('rr1', routesOf('rr1', '/rr1', ['/rr1/7']))
    expect(other.element.textContent).toBe('about')
    expect(element.textContent).toBe('')
    let done = navigated()
    await forApp(null).navigate('/rr1').finished
    await until(() => expect(view()).toBe('list'))
    done = navigated()
    const anchor = element.querySelector('nav a') as HTMLAnchorElement
    expect(anchor.getAttribute('href')).toBe('/rr1/7')
    anchor.click()
    expect(await done).toMatchObject({ to: 'http://localhost:3000/rr1/7', type: 'push', app: 'rr1' })
    await until(() => expect(view()).toBe('item 7 loaded 7'))
    expect(other.element.textContent).toBe('')
    done = navigated()
    void navigateOf.rr1('/rr1/8', { replace: true })
    expect(await done).toMatchObject({ to: 'http://localhost:3000/rr1/8', type: 'replace', app: 'rr1' })
    await until(() => expect(view()).toBe('item 8 loaded 8'))
    expect(router.state.location.pathname).toBe('/rr1/8')
  })

  it("another app's navigation, back and forward: React Router follows (POP, its delta), its loaders run", async () => {
    await tableApp('rr2b', { about: '/rr2b' })
    const { router, view } = await reactRouterApp('rr2', routesOf('rr2', '/rr2'))
    const heard: unknown[] = []
    router.subscribe((state) => heard.push([state.historyAction, state.location.pathname]))
    await forApp('rr2b').navigate('/rr2/3').finished
    await until(() => expect(view()).toBe('item 3 loaded 3'))
    await forApp(null).navigate('/rr2b').finished
    await until(() => expect(view()).toBe(''))
    let back = popped()
    history.back()
    await back
    await until(() => expect(view()).toBe('item 3 loaded 3'))
    expect(heard.at(-1)).toEqual(['POP', '/rr2/3'])
    back = popped()
    void router.navigate(-1)
    await back
    await until(() => expect(view()).toBe(''))
    expect(router.state.location.pathname).toBe('/@mariner-elsewhere')
    expect(heard.at(-1)).toEqual(['POP', '/@mariner-elsewhere'])
  })

  it('lazy routes on Helm’s history: loaded on the navigation, then rendered', async () => {
    const lazy = vi.fn(async () => ({ Component: () => createElement('p', null, 'lazy page') }))
    const { view } = await reactRouterApp('rr3', [
      { id: 'layout', path: '/rr3', Component: layout('rr3'), children: [{ id: 'lazy', path: 'later', lazy }] },
    ])
    expect(tableOf('rr3')?.routes).toEqual({ layout: '/rr3', lazy: '/rr3/later' })
    await forApp(null).navigate('/rr3/later').finished
    await until(() => expect(view()).toBe('lazy page'))
    expect(lazy).toHaveBeenCalledTimes(1)
  })
})

describe('a URL that is not the app’s', () => {
  it('renders nothing: no 404 error boundary, no "No routes matched" warning, no error', async () => {
    const warn = vi.spyOn(console, 'warn')
    const error = vi.spyOn(console, 'error')
    at('/rr4b')
    await tableApp('rr4b', { about: '/rr4b', other: '/rr4b/:id' })
    const { router, element, view } = await reactRouterApp('rr4', routesOf('rr4', '/rr4'))
    expect(element.textContent).toBe('')
    expect(router.state.errors).toBeNull()
    expect(router.state.matches.map((match) => match.route.id)).toEqual(['mariner:elsewhere'])
    await forApp(null).navigate('/rr4/1').finished
    await until(() => expect(view()).toBe('item 1 loaded 1'))
    await forApp(null).navigate('/rr4b/2').finished
    await until(() => expect(element.textContent).toBe(''))
    expect(router.state.errors).toBeNull()
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    // The sentinel is never the page's
    expect(tableOf('rr4')?.routes).toEqual({ layout: '/rr4', list: '/rr4', item: '/rr4/:id' })
  })
})

describe('guards', () => {
  it("a page guard refusing after React Router's loaders: the router is rolled back where the page is", async () => {
    at('/rr5/1')
    const { router, view } = await reactRouterApp('rr5', routesOf('rr5', '/rr5'))
    await until(() => expect(view()).toBe('item 1 loaded 1'))
    const guard = vi.fn(() => false)
    onTestFinished(forApp('rr5g').addGuard(guard))
    void navigateOf.rr5('/rr5/2')
    await until(() => expect(guard).toHaveBeenCalledTimes(1))
    await until(() => expect(router.state.location.pathname).toBe('/rr5/1'))
    await until(() => expect(view()).toBe('item 1 loaded 1'))
    expect(location.pathname).toBe('/rr5/1')
    expect(inspect().log().at(-1)).toMatchObject({ status: 'refused', refusedBy: 'rr5g', app: 'rr5' })
  })

  it("pageGuardsFirst (a blocker): the page's guards before the loaders; refused, React Router never moves", async () => {
    at('/rr6/1')
    const loads: string[] = []
    const routes = routesOf('rr6', '/rr6')
    routes[0].children![1].loader = ({ params }) => {
      loads.push(params.id!)
      return `loaded ${params.id}`
    }
    const { router, view } = await reactRouterApp('rr6', routes)
    await until(() => expect(view()).toBe('item 1 loaded 1'))
    loads.length = 0
    let allow = false
    const guard = vi.fn((_navigation: PendingNavigation) => allow)
    onTestFinished(forApp('rr6g').addGuard(guard))
    const remove = pageGuardsFirst(router)
    void navigateOf.rr6('/rr6/2')
    await until(() => expect(router.state.blockers.get('mariner:page-guards')?.state).toBe('unblocked'))
    expect(guard).toHaveBeenCalledTimes(1)
    expect(guard.mock.calls[0][0]).toMatchObject({ to: new URL('http://localhost:3000/rr6/2'), app: 'rr6' })
    expect(loads).toEqual([])
    expect(router.state.location.pathname).toBe('/rr6/1')
    expect(location.pathname).toBe('/rr6/1')
    // Approved: the loaders run, the page navigates without asking again
    allow = true
    const done = navigated()
    void navigateOf.rr6('/rr6/3')
    await done
    await until(() => expect(view()).toBe('item 3 loaded 3'))
    expect(guard).toHaveBeenCalledTimes(2)
    expect(loads).toEqual(['3'])
    // Another app's navigation: the page asks, the blocker does not
    await forApp(null).navigate('/rr6/4').finished
    await until(() => expect(view()).toBe('item 4 loaded 4'))
    expect(guard).toHaveBeenCalledTimes(3)
    remove()
    expect(router.state.blockers.size).toBe(0)
  })
})

describe('the basename', () => {
  it('under the page base: React Router strips it, its hrefs carry both, the table is under it', async () => {
    at('/site/rr7/3', '/site')
    const { router, element, view } = await reactRouterApp('rr7', routesOf('rr7', '/', ['/4']), {
      basename: '/rr7',
    })
    await until(() => expect(view()).toBe('item 3 loaded 3'))
    // A data router's state keeps the basename (useLocation() strips it)
    expect(router.state.location.pathname).toBe('/rr7/3')
    expect(router.createHref({ pathname: '/rr7/5', search: '', hash: '', state: null, key: 'k' })).toBe('/site/rr7/5')
    expect((element.querySelector('nav a') as HTMLAnchorElement).getAttribute('href')).toBe('/site/rr7/4')
    expect(tableOf('rr7')?.routes).toEqual({ layout: '/rr7', list: '/rr7', item: '/rr7/:id' })
    const done = navigated()
    ;(element.querySelector('nav a') as HTMLAnchorElement).click()
    expect(await done).toMatchObject({ to: 'http://localhost:3000/site/rr7/4', app: 'rr7' })
    await until(() => expect(view()).toBe('item 4 loaded 4'))
  })
})

describe('registration and liveness', () => {
  it('live while a <RouterProvider> renders the router; unmounted, not; dispose lets go', async () => {
    const { router, mounted } = await reactRouterApp('rr8', routesOf('rr8', '/rr8'))
    expect(tableOf('rr8')).toMatchObject({ live: true })
    mounted.unmount()
    await tasks(1)
    expect(tableOf('rr8')).toMatchObject({ live: false })
    const stop = router.subscribe(() => {})
    await tasks(1)
    expect(tableOf('rr8')).toMatchObject({ live: true })
    router.dispose()
    await tasks(1)
    expect(tableOf('rr8')).toMatchObject({ live: false })
    stop()
  })

  it('registerRoutes(router): the route tree, ids as names (made-up ones not); patchRoutes registers what it adds', async () => {
    const router = createHelmRouter(
      [{ path: '/rr9', children: [{ index: true }, { id: 'item', path: ':id' }, { path: 'about' }] }],
      { app: 'rr9' },
    )
    expect(tableOf('rr9')?.routes).toEqual({ '/rr9': '/rr9', item: '/rr9/:id', '/rr9/about': '/rr9/about' })
    expect(registerRoutes(router)).toEqual({
      table: { '/rr9': '/rr9', item: '/rr9/:id', '/rr9/about': '/rr9/about' },
      issues: [],
    })
    // Nothing new: nothing registered again
    expect(
      inspect()
        .tables()
        .filter((table) => table.app === 'rr9'),
    ).toHaveLength(1)
    router.patchRoutes(router.routes[0].id, [{ id: 'deals', path: 'deals' }])
    expect(tableOf('rr9')?.routes).toEqual({ deals: '/rr9/deals' })
    const plain = createBrowserRouter([{ path: '/' }])
    expect(() => registerRoutes(plain)).toThrow("registerRoutes(router) takes a router on Helm's history")
    plain.dispose()
    router.dispose()
  })
})

describe('state', () => {
  it("the app's location state is its own in each entry, its key kept", async () => {
    await tableApp('rr10b', { about: '/rr10b' })
    const { router, view } = await reactRouterApp('rr10', routesOf('rr10', '/rr10'))
    await forApp(null).navigate('/rr10/1').finished
    await until(() => expect(view()).toBe('item 1 loaded 1'))
    const done = navigated()
    void navigateOf.rr10('/rr10/2', { state: { from: 'list' } })
    await until(() => expect(view()).toBe('item 2 loaded 2 from list'))
    // React Router renders its own navigation before the page commits it
    await done
    const key = router.state.location.key
    expect(forApp('rr10').state()).toEqual({ usr: { from: 'list' }, key })
    await forApp('rr10b').navigate('/rr10b', { state: { mine: true } }).finished
    await until(() => expect(view()).toBe(''))
    expect(forApp('rr10').state()).toBeUndefined()
    const back = popped()
    history.back()
    await back
    await until(() => expect(view()).toBe('item 2 loaded 2 from list'))
    expect(router.state.location.key).toBe(key)
  })
})

describe('declarative mode: unstable_HistoryRouter on createHelmHistory', () => {
  it('<Routes> on the page: its routes given as a table, its own navigations heard once committed', async () => {
    const helmHistory = createHelmHistory({ app: 'rr11', routes: { list: '/', item: '/:id' }, basename: '/rr11' })
    expect(tableOf('rr11')?.routes).toEqual({ list: '/rr11', item: '/rr11/:id' })
    function Declared() {
      navigateOf.rr11 = useNavigate()
      return createElement(Routes, null, [
        createElement(Route, { key: 'list', path: '/', element: createElement('p', null, 'list') }),
        createElement(Route, {
          key: 'item',
          path: ':id',
          Component: () => createElement('p', null, `item ${useParams().id}`),
        }),
        createElement(Route, { key: 'elsewhere', ...elsewhereRoute() }),
      ])
    }
    const element = host()
    const App = (): ReactNode =>
      createElement(HistoryRouter, { history: helmHistory, basename: '/rr11' }, createElement(Declared))
    const mounted = createReactNavigator(App, { name: 'rr11' }).mount(element)
    await mounted.ready
    await tasks()
    expect(element.textContent).toBe('')
    expect(tableOf('rr11')?.live).toBe(true)
    await forApp(null).navigate('/rr11/5').finished
    await until(() => expect(element.textContent).toBe('item 5'))
    const done = navigated()
    void navigateOf.rr11('/')
    expect(await done).toMatchObject({ to: 'http://localhost:3000/rr11', app: 'rr11', type: 'push' })
    await until(() => expect(element.textContent).toBe('list'))
    expect(helmHistory.action).toBe('PUSH')
    mounted.unmount()
    await tasks(1)
    expect(tableOf('rr11')?.live).toBe(false)
  })
})

describe('server rendering (experimental): the hydration data the server rendered with', () => {
  /** The page's Lighthouse answering for the app's state script (`mariner:helm:data`), as after a server render */
  const rendered = (app: string, data: object) => {
    const runtime = (globalThis as unknown as Record<symbol, { serverValue: (app: string, key: string) => unknown }>)[
      Symbol.for('mariner.lighthouse')
    ]!
    vi.spyOn(runtime, 'serverValue').mockImplementation((one, key) =>
      one === app && key === 'mariner:helm:data' ? { value: data } : undefined,
    )
  }

  it("hydrates the server's HTML from its loader data: initialized at once, no HydrateFallback, no loader run", async () => {
    at('/shop/orders/7', '/shop')
    rendered('rr-ssr', { path: '/orders/7', search: '', base: '/shop', router: ORDER_DATA })
    const load = vi.fn(async (id: string): Promise<Order> => ({ id, total: 0 }))
    const router = createHelmRouter(orderRoutes(load), { app: 'rr-ssr' })
    expect(router.state).toMatchObject({ initialized: true, loaderData: ORDER_DATA.loaderData })
    // The server's HTML (react-router-server.test.ts renders exactly this), hydrated
    const element = host()
    element.innerHTML = ORDER_HTML
    const errors = vi.fn()
    element.addEventListener('mariner:error', errors)
    const consoleError = vi.spyOn(console, 'error')
    const app = createReactNavigator(() => createElement(RouterProvider, { router }), { name: 'rr-ssr' })
    const mounted = app.hydrate!(element, {})
    await mounted.ready
    await tasks()
    expect(element.innerHTML).toBe(ORDER_HTML)
    expect(load).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    mounted.unmount()
    router.dispose()
  })

  it('takes it at the path with a trailing slash too (a static host adds one)', () => {
    at('/shop/orders/7/', '/shop')
    rendered('rr-ssr3', { path: '/orders/7', search: '', base: '/shop', router: ORDER_DATA })
    const load = vi.fn(async (id: string): Promise<Order> => ({ id, total: 0 }))
    const router = createHelmRouter(orderRoutes(load), { app: 'rr-ssr3' })
    expect(router.state).toMatchObject({ initialized: true, loaderData: ORDER_DATA.loaderData })
    expect(load).not.toHaveBeenCalled()
    router.dispose()
  })

  it("takes none where the page is not where the server rendered; the app's own hydrationData wins", async () => {
    at('/shop/orders/9', '/shop')
    rendered('rr-ssr2', { path: '/orders/7', search: '', base: '/shop', router: ORDER_DATA })
    const load = vi.fn(async (id: string): Promise<Order> => ({ id, total: 9 }))
    const elsewhere = createHelmRouter(orderRoutes(load), { app: 'rr-ssr2' })
    expect(elsewhere.state.initialized).toBe(false)
    await until(() => expect(elsewhere.state.loaderData).toEqual({ order: { id: '9', total: 9 } }))
    expect(load).toHaveBeenCalledExactlyOnceWith('9')
    elsewhere.dispose()

    at('/shop/orders/7?x=1', '/shop')
    const search = createHelmRouter(orderRoutes(load), { app: 'rr-ssr2' })
    expect(search.state.initialized).toBe(false)
    search.dispose()

    at('/shop/orders/7', '/shop')
    const own = { loaderData: { order: { id: 'own', total: 1 } } }
    const given = createHelmRouter(orderRoutes(load), { app: 'rr-ssr2', hydrationData: own })
    expect(given.state).toMatchObject({ initialized: true, loaderData: own.loaderData })
    given.dispose()
  })
})

describe('server rendering (experimental): what the server caught, lazy routes, the first redirect', () => {
  const rendered = (app: string, data: object) => {
    const runtime = (globalThis as unknown as Record<symbol, { serverValue: (app: string, key: string) => unknown }>)[
      Symbol.for('mariner.lighthouse')
    ]!
    vi.spyOn(runtime, 'serverValue').mockImplementation((one, key) =>
      one === app && key === 'mariner:helm:data' ? { value: data } : undefined,
    )
  }

  /** The server's HTML in a target, hydrated by the app's `<RouterProvider>`: its errors and console errors */
  const hydrated = async (app: string, router: DataRouter, html: string) => {
    const element = host()
    element.innerHTML = html
    const errors = vi.fn()
    element.addEventListener('mariner:error', errors)
    const consoleError = vi.spyOn(console, 'error')
    const navigator = createReactNavigator(() => createElement(RouterProvider, { router }), { name: app })
    const mounted = navigator.hydrate!(element, {})
    return { element, errors, consoleError, mounted }
  }

  it("hydrates the error boundary the server rendered for a thrown response: React Router's error again", async () => {
    at('/shop/orders/7', '/shop')
    rendered('rr-ssr-404', { path: '/orders/7', search: '', base: '/shop', router: ORDER_404_DATA })
    const load = vi.fn(async (id: string): Promise<Order> => ({ id, total: 0 }))
    const router = createHelmRouter(boundaryRoutes(load, 'order'), { app: 'rr-ssr-404' })
    expect(router.state.initialized).toBe(true)
    const caught = router.state.errors?.order
    expect(isRouteErrorResponse(caught) && [caught.status, caught.data]).toEqual([404, 'no order'])
    const { element, errors, consoleError, mounted } = await hydrated('rr-ssr-404', router, ORDER_404_HTML)
    await mounted.ready
    await tasks()
    expect(element.innerHTML).toBe(ORDER_404_HTML)
    expect(load).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    mounted.unmount()
    router.dispose()
  })

  it("hydrates what the form's action gave on the server: useActionData from the first render, no action run", async () => {
    at('/contact')
    rendered('rr-ssr-form', { path: '/contact', search: '', base: '', router: FORM_DATA })
    const act = vi.fn()
    const load = vi.fn()
    const router = createHelmRouter(formRoutes(act, load), { app: 'rr-ssr-form' })
    expect(router.state.initialized).toBe(true)
    expect(router.state.actionData).toEqual(FORM_DATA.actionData)
    const { element, errors, consoleError, mounted } = await hydrated('rr-ssr-form', router, FORM_HTML)
    await mounted.ready
    await tasks()
    expect(element.innerHTML).toBe(FORM_HTML.replace('/>', '>'))
    expect(act).not.toHaveBeenCalled()
    expect(load).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    mounted.unmount()
    router.dispose()
  })

  it("hydrates a boundary above the route that failed with the server's Error, its type made again", async () => {
    at('/orders/1')
    const sent = { layout: { message: 'no such order', __type: 'Error', __subType: 'TypeError' } }
    rendered('rr-ssr-caught', { path: '/orders/1', search: '', base: '', router: { loaderData: {}, errors: sent } })
    const load = vi.fn(async (id: string): Promise<Order> => ({ id, total: 0 }))
    const router = createHelmRouter(boundaryRoutes(load, 'layout'), { app: 'rr-ssr-caught' })
    expect(router.state.errors?.layout).toBeInstanceOf(TypeError)
    const { element, errors, consoleError, mounted } = await hydrated(
      'rr-ssr-caught',
      router,
      '<p>error no such order</p>',
    )
    await mounted.ready
    await tasks()
    expect(element.innerHTML).toBe('<p>error no such order</p>')
    expect(load).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    mounted.unmount()
    router.dispose()
  })

  it('a lazy route: the hydration held until it loaded, its loader answered by the server data, no mismatch', async () => {
    at('/shop/orders/7', '/shop')
    rendered('rr-ssr-lazy', { path: '/orders/7', search: '', base: '/shop', router: ORDER_DATA })
    const load = vi.fn(async (id: string): Promise<Order> => ({ id, total: 0 }))
    const router = createHelmRouter(lazyRoutes(load), { app: 'rr-ssr-lazy' })
    // React Router loads a lazy route before it renders: a hydration now would render its HydrateFallback
    expect(router.state.initialized).toBe(false)
    const { element, errors, consoleError, mounted } = await hydrated('rr-ssr-lazy', router, ORDER_HTML)
    // Held: the server's HTML as it was meanwhile
    expect(element.innerHTML).toBe(ORDER_HTML)
    await mounted.ready
    await tasks()
    expect(router.state).toMatchObject({ initialized: true, loaderData: ORDER_DATA.loaderData })
    expect(element.innerHTML).toBe(ORDER_HTML)
    expect(load).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    // A navigation after the start runs the route's loader (the server's data is the first URL's)
    navigateOf = {}
    await router.navigate('/orders/8')
    await until(() => expect(element.textContent).toContain('order 8 total 0'))
    expect(load).toHaveBeenCalledExactlyOnceWith('8')
    mounted.unmount()
    router.dispose()
  })

  it('an update or an unmount while the hydration is held: the props given once hydrated, nothing mounted', async () => {
    at('/orders/7')
    rendered('rr-ssr-held', { path: '/orders/7', search: '', base: '', router: ORDER_DATA })
    const router = createHelmRouter(
      lazyRoutes(async (id) => ({ id, total: 42 })),
      { app: 'rr-ssr-held' },
    )
    const App = ({ title }: { title?: string }) =>
      createElement('div', null, createElement('h1', null, `title ${title}`), createElement(RouterProvider, { router }))
    const order = '<section><a href="/orders/8" data-discover="true">next</a><p>order 7 total 42</p></section>'
    const { element, errors, consoleError, mounted } = await (async () => {
      const element = host()
      element.innerHTML = `<div><h1>title one</h1>${order}</div>`
      const errors = vi.fn()
      element.addEventListener('mariner:error', errors)
      const consoleError = vi.spyOn(console, 'error')
      const mounted = createReactNavigator(App, { name: 'rr-ssr-held' }).hydrate!(element, { title: 'one' })
      return { element, errors, consoleError, mounted }
    })()
    mounted.update({ title: 'two' })
    await mounted.ready
    await until(() => expect(element.innerHTML).toBe(`<div><h1>title two</h1>${order}</div>`))
    expect(errors).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    mounted.unmount()

    // Unmounted before it hydrated: React never takes the target
    const other = createHelmRouter(
      lazyRoutes(async (id) => ({ id, total: 42 })),
      { app: 'rr-ssr-held' },
    )
    const target = host()
    target.innerHTML = ORDER_HTML
    const gone = createReactNavigator(() => createElement(RouterProvider, { router: other }), {
      name: 'rr-ssr-held',
    }).hydrate!(target, {})
    gone.unmount()
    await gone.ready
    await tasks()
    expect(target.innerHTML).toBe(ORDER_HTML)
    router.dispose()
    other.dispose()
  })

  it("a redirect of the router's first loaders is a navigation of the page, before any <RouterProvider>", async () => {
    at('/orders/gone')
    const routes: RouteObject[] = [
      {
        id: 'layout',
        path: '/orders',
        Component: Outlet,
        children: [
          { id: 'list', index: true, Component: List },
          {
            id: 'gone',
            path: 'gone',
            loader: () => {
              throw redirect('/orders')
            },
          },
        ],
      },
    ]
    const consoleError = vi.spyOn(console, 'error')
    const router = createHelmRouter(routes, { app: 'rr-first' })
    // Live while it starts (no <RouterProvider> yet)
    expect(tableOf('rr-first')?.live).toBe(true)
    await until(() => expect(location.pathname).toBe('/orders'))
    await until(() => expect(router.state).toMatchObject({ initialized: true, location: { pathname: '/orders' } }))
    // Once the page has it, no longer held: nothing renders the router
    await until(() => expect(tableOf('rr-first')?.live).toBe(false))
    // No page load (jsdom: "Not implemented: navigation")
    expect(consoleError).not.toHaveBeenCalled()
    router.dispose()
  })
})

describe('the React Router this is built on', () => {
  it('the installed version is in the peer range', () => {
    expect(satisfies(routerPackage.version, packageJson.peerDependencies['react-router'])).toBe(true)
  })

  it("createHelmRouter gives createRouter what createBrowserRouter does (UNSAFE_createRouter's options)", () => {
    // What createBrowserRouter passes, read from its code: a change here means checking react-router.ts again
    const source = createBrowserRouter.toString().replace(/\s+/g, '')
    const call = /createRouter\(\{(.*)\}\)\.initialize\(\)/.exec(source)?.[1]
    expect(call, 'createBrowserRouter no longer calls createRouter({ … }).initialize()').toBeDefined()
    const theirs = new Set([...`,${call}`.matchAll(/,(\w+)(?=[:,]|$)/g)].map((match) => match[1]))
    vi.mocked(UNSAFE_createRouter).mockClear()
    createHelmRouter([], { app: 'rr12' }).dispose()
    const ours = Object.keys(vi.mocked(UNSAFE_createRouter).mock.calls[0][0])
    expect(new Set(ours)).toEqual(theirs)
  })

  it('the data router members it wraps and uses: own, writable functions; the blocker API', () => {
    const router = createHelmRouter([], { app: 'rr13' })
    for (const name of ['subscribe', 'patchRoutes', 'dispose'] as const)
      expect(Object.getOwnPropertyDescriptor(router, name), name).toMatchObject({ writable: true })
    for (const name of ['getBlocker', 'deleteBlocker', 'createHref', 'initialize', 'navigate'] as const)
      expect(typeof router[name], name).toBe('function')
    expect(router.state.blockers).toBeInstanceOf(Map)
    expect(router.routes.at(-1)).toMatchObject({ id: 'mariner:elsewhere', path: '/@mariner-elsewhere' })
    router.dispose()
  })
})
