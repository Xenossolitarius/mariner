// @vitest-environment jsdom
// TanStack Router (React) on Helm's history: `createHelmRouter` under `<RouterProvider>`, the real router and React
// mounted through `createReactNavigator`, on the Helm runtime `mariner-fe/helm` installs (jsdom: the History
// fallback). Each test uses app names and paths of its own
import {
  createRootRoute,
  createRoute,
  Link,
  Outlet,
  RouterProvider,
  useLocation,
  useParams,
} from '@tanstack/react-router'
import { satisfies } from 'semver'
import { createElement as h } from 'react'
import routerPackage from '@tanstack/react-router/package.json'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import packageJson from '../../package.json'
import { createReactNavigator } from '../navigator/react'
import { forApp, inspect, setHelmBase } from './index'
import { useHelm } from './react'
import { createHelmRouter, pageGuardsFirst } from './tanstack-router'
import {
  ORDER_ERROR_HTML,
  ORDER_HTML,
  type Order,
  orderErrorMatches,
  orderMatches,
  orderTree,
} from './tanstack-router-ssr.fixture'
import type { NavigateDetail, PendingNavigation, Routes as TableRoutes, RouteTable } from './types'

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

/** Until `check` passes: TanStack loads and renders in transitions */
const until = (check: () => void) => vi.waitFor(check, { timeout: 1000, interval: 5 })

/** The app's tree under `/{prefix}`: a layout with links and the outlet in a main, `list` (index), `item` (a loader) */
const treeOf = (prefix: string, links: string[] = []) => {
  const root = createRootRoute({
    component: () =>
      h(
        'div',
        null,
        h(
          'nav',
          null,
          links.map((to) => h(Link, { key: to, to }, to)),
        ),
        h('main', null, h(Outlet)),
      ),
  })
  const list = createRoute({ getParentRoute: () => root, path: `${prefix}/`, component: () => h('p', null, 'list') })
  const item = createRoute({
    getParentRoute: () => root,
    path: `${prefix}/$id`,
    loader: ({ params }) => `loaded ${params.id}`,
    component: function Item() {
      const { id } = useParams({ strict: false })
      const data = item.useLoaderData() as string
      const { state } = useLocation()
      const from = (state as { from?: string }).from
      return h('p', null, ['item', id, data, from && `from ${from}`].filter(Boolean).join(' '))
    },
  })
  return root.addChildren([list, item])
}

/** A TanStack app: `createHelmRouter` under `<RouterProvider>` */
const tanstackApp = async (app: string, tree: ReturnType<typeof treeOf>, options: { basepath?: string } = {}) => {
  const router = createHelmRouter({ routeTree: tree, app, ...options })
  const element = host()
  const mounted = createReactNavigator(() => h(RouterProvider, { router }), { name: app }).mount(element)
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
    return match ? h('p', null, `${match.name} ${match.params.id ?? ''}`.trim()) : null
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
    .find((table) => table.app === app && !table.fromMap)

beforeEach(() => {
  vi.stubGlobal('scrollTo', () => {})
})

afterEach(async () => {
  document.body.replaceChildren()
  at('/')
  await tasks()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("TanStack Router's navigations are the page's", () => {
  it('<Link> and router.navigate navigate the page as the app, after the loaders; a helm app follows', async () => {
    at('/ts1b')
    const other = await tableApp('ts1b', { about: '/ts1b' })
    const { router, element, view } = await tanstackApp('ts1', treeOf('/ts1', ['/ts1/7']))
    expect(other.element.textContent).toBe('about')
    // Not the app's URL: not even its layout
    expect(element.textContent).toBe('')
    await forApp(null).navigate('/ts1').finished
    await until(() => expect(view()).toBe('list'))
    const done = navigated()
    const anchor = element.querySelector('nav a') as HTMLAnchorElement
    expect(anchor.getAttribute('href')).toBe('/ts1/7')
    anchor.click()
    expect(await done).toMatchObject({ to: 'http://localhost:3000/ts1/7', type: 'push', app: 'ts1' })
    await until(() => expect(view()).toBe('item 7 loaded 7'))
    expect(other.element.textContent).toBe('')
    const replaced = navigated()
    void router.navigate({ to: '/ts1/$id', params: { id: '8' }, replace: true })
    expect(await replaced).toMatchObject({ to: 'http://localhost:3000/ts1/8', type: 'replace', app: 'ts1' })
    await until(() => expect(view()).toBe('item 8 loaded 8'))
    expect(router.state.location.pathname).toBe('/ts1/8')
  })

  it("another app's navigation, back and forward: TanStack follows, its loaders run", async () => {
    await tableApp('ts2b', { about: '/ts2b' })
    const { router, element, view } = await tanstackApp('ts2', treeOf('/ts2'))
    await forApp('ts2b').navigate('/ts2/3').finished
    await until(() => expect(view()).toBe('item 3 loaded 3'))
    await forApp(null).navigate('/ts2b').finished
    await until(() => expect(element.textContent).toBe(''))
    let back = popped()
    history.back()
    await back
    await until(() => expect(view()).toBe('item 3 loaded 3'))
    back = popped()
    router.history.back()
    await back
    await until(() => expect(element.textContent).toBe(''))
    expect(router.state.location.pathname).toBe('/@mariner-elsewhere')
  })

  it("the app's location state is its own in each entry", async () => {
    at('/ts3/1')
    const { router, view } = await tanstackApp('ts3', treeOf('/ts3'))
    await until(() => expect(view()).toBe('item 1 loaded 1'))
    // TanStack renders its own location at once; the page commits it after its guards
    const done = navigated()
    await router.navigate({ to: '/ts3/$id', params: { id: '2' }, state: { from: 'one' } as never })
    await done
    await until(() => expect(view()).toBe('item 2 loaded 2 from one'))
    expect(forApp('ts3').state()).toMatchObject({ from: 'one' })
    await forApp(null).navigate('/ts3/4').finished
    await until(() => expect(view()).toBe('item 4 loaded 4'))
    const back = popped()
    history.back()
    await back
    await until(() => expect(view()).toBe('item 2 loaded 2 from one'))
  })
})

describe('a URL that is not the app’s', () => {
  it('renders nothing, its root layout neither: no not-found component, no warning, no error', async () => {
    const warn = vi.spyOn(console, 'warn')
    const error = vi.spyOn(console, 'error')
    at('/ts4b')
    await tableApp('ts4b', { about: '/ts4b', other: '/ts4b/:id' })
    const { router, element, view } = await tanstackApp('ts4', treeOf('/ts4'))
    expect(element.textContent).toBe('')
    expect(router.state.matches.at(-1)?.routeId).toBe('/@mariner-elsewhere')
    await forApp(null).navigate('/ts4/1').finished
    await until(() => expect(view()).toBe('item 1 loaded 1'))
    await forApp(null).navigate('/ts4b/2').finished
    await until(() => expect(element.textContent).toBe(''))
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    // The sentinel is never the page's; the routes named as flat-file routing names their files
    expect(tableOf('ts4')?.routes).toEqual({ 'ts4.$id': '/ts4/:id', 'ts4.index': '/ts4' })
  })
})

describe('guards', () => {
  it("a page guard refusing after TanStack's loaders: the router is rolled back where the page is", async () => {
    at('/ts5/1')
    const { router, view } = await tanstackApp('ts5', treeOf('/ts5'))
    await until(() => expect(view()).toBe('item 1 loaded 1'))
    const guard = vi.fn(() => false)
    onTestFinished(forApp('ts5g').addGuard(guard))
    void router.navigate({ to: '/ts5/$id', params: { id: '2' } })
    await until(() => expect(guard).toHaveBeenCalledTimes(1))
    await until(() => expect(router.state.location.pathname).toBe('/ts5/1'))
    await until(() => expect(view()).toBe('item 1 loaded 1'))
    expect(location.pathname).toBe('/ts5/1')
    expect(inspect().log().at(-1)).toMatchObject({ status: 'refused', refusedBy: 'ts5g', app: 'ts5' })
  })

  it("pageGuardsFirst (a blocker): the page's guards before the loaders; refused, TanStack never moves", async () => {
    at('/ts6/1')
    const { router, view } = await tanstackApp('ts6', treeOf('/ts6'))
    await until(() => expect(view()).toBe('item 1 loaded 1'))
    let allow = false
    const guard = vi.fn((_navigation: PendingNavigation) => allow)
    onTestFinished(forApp('ts6g').addGuard(guard))
    const remove = pageGuardsFirst(router)
    // Blocked: TanStack's navigation waits on its blocker, which answers once the page's guards did
    void router.navigate({ to: '/ts6/$id', params: { id: '2' } })
    await until(() => expect(guard).toHaveBeenCalledTimes(1))
    await tasks()
    expect(guard.mock.calls[0]![0]).toMatchObject({ to: new URL('http://localhost:3000/ts6/2'), app: 'ts6' })
    expect(router.state.location.pathname).toBe('/ts6/1')
    expect(location.pathname).toBe('/ts6/1')
    // Approved: the page navigates without asking again
    allow = true
    const done = navigated()
    void router.navigate({ to: '/ts6/$id', params: { id: '3' } })
    await done
    await until(() => expect(view()).toBe('item 3 loaded 3'))
    expect(guard).toHaveBeenCalledTimes(2)
    // Another app's navigation: the page asks, the blocker does not
    await forApp(null).navigate('/ts6/4').finished
    await until(() => expect(view()).toBe('item 4 loaded 4'))
    expect(guard).toHaveBeenCalledTimes(3)
    remove()
  })
})

describe('the basepath', () => {
  it('under the page base: TanStack strips it, its hrefs carry both, the table is under it', async () => {
    at('/site/ts7/3', '/site')
    const { router, element, view } = await tanstackApp('ts7', treeOf('', ['/4']), { basepath: '/ts7' })
    await until(() => expect(view()).toBe('item 3 loaded 3'))
    expect(router.state.location.pathname).toBe('/3')
    expect((element.querySelector('nav a') as HTMLAnchorElement).getAttribute('href')).toBe('/site/ts7/4')
    expect(tableOf('ts7')?.routes).toEqual({ $id: '/ts7/:id', index: '/ts7' })
    const done = navigated()
    ;(element.querySelector('nav a') as HTMLAnchorElement).click()
    expect(await done).toMatchObject({ to: 'http://localhost:3000/site/ts7/4', app: 'ts7' })
    await until(() => expect(view()).toBe('item 4 loaded 4'))
  })
})

describe('liveness', () => {
  it('live while a <RouterProvider> renders the router; unmounted, not', async () => {
    const { mounted } = await tanstackApp('ts8', treeOf('/ts8'))
    expect(tableOf('ts8')).toMatchObject({ live: true })
    mounted.unmount()
    await tasks(1)
    expect(tableOf('ts8')).toMatchObject({ live: false })
  })
})

describe('server rendering (experimental): the matches the server rendered with', () => {
  /** The page's Lighthouse answering for the app's state script (`mariner:helm:data`), as after a server render */
  const rendered = (app: string, data: object) => {
    const runtime = (globalThis as unknown as Record<symbol, { serverValue: (app: string, key: string) => unknown }>)[
      Symbol.for('mariner.lighthouse')
    ]!
    vi.spyOn(runtime, 'serverValue').mockImplementation((one, key) =>
      one === app && key === 'mariner:helm:data' ? { value: data } : undefined,
    )
  }

  /** The server's HTML in a target, hydrated by the app's `<RouterProvider>`: its errors and console errors */
  const hydrated = (app: string, router: object, html: string) => {
    const element = host()
    element.innerHTML = html
    const errors = vi.fn()
    element.addEventListener('mariner:error', errors)
    const consoleError = vi.spyOn(console, 'error')
    const navigator = createReactNavigator(() => h(RouterProvider, { router } as never), { name: app })
    const mounted = navigator.hydrate!(element, {})
    return { element, errors, consoleError, mounted }
  }

  it("hydrates the server's HTML from its matches: no loader run, no mismatch, its nodes kept", async () => {
    at('/shop/orders/7', '/shop')
    rendered('ts-ssr', { path: '/orders/7', search: '', base: '/shop', router: { matches: orderMatches() } })
    const load = vi.fn(async (id: string): Promise<Order> => ({ id, total: 0 }))
    const router = createHelmRouter({ routeTree: orderTree(load), app: 'ts-ssr' })
    const { element, errors, consoleError, mounted } = hydrated('ts-ssr', router, ORDER_HTML)
    const first = element.querySelector('p')
    await mounted.ready
    await tasks()
    expect(element.innerHTML).toBe(ORDER_HTML)
    expect(element.querySelector('p')).toBe(first)
    expect(load).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    expect((globalThis as { $_TSR?: unknown }).$_TSR).toBeUndefined()
    // Interactive: its link is the app's navigation
    const done = navigated()
    ;(element.querySelectorAll('a')[1] as HTMLAnchorElement).click()
    expect(await done).toMatchObject({ to: 'http://localhost:3000/shop/orders/3', app: 'ts-ssr' })
    await until(() => expect(element.querySelector('p')?.textContent).toBe('order 3 total 0'))
    mounted.unmount()
  })

  it('hydrates at the path with a trailing slash too (a static host adds one)', async () => {
    at('/shop/orders/7/', '/shop')
    rendered('ts-ssr-slash', { path: '/orders/7', search: '', base: '/shop', router: { matches: orderMatches() } })
    const load = vi.fn(async (id: string): Promise<Order> => ({ id, total: 0 }))
    const router = createHelmRouter({ routeTree: orderTree(load), app: 'ts-ssr-slash' })
    const { element, errors, consoleError, mounted } = hydrated('ts-ssr-slash', router, ORDER_HTML)
    const first = element.querySelector('p')
    await mounted.ready
    await tasks()
    expect(element.innerHTML).toBe(ORDER_HTML)
    expect(element.querySelector('p')).toBe(first)
    expect(load).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it("hydrates the error component the server rendered for a loader that threw: the error made again, the failed match's boundary rendered again", async () => {
    at('/shop/orders/8', '/shop')
    rendered('ts-ssr-error', { path: '/orders/8', search: '', base: '/shop', router: { matches: orderErrorMatches() } })
    const load = vi.fn(async (id: string): Promise<Order> => ({ id, total: 0 }))
    const router = createHelmRouter({ routeTree: orderTree(load), app: 'ts-ssr-error' })
    const { element, errors, consoleError, mounted } = hydrated('ts-ssr-error', router, ORDER_ERROR_HTML)
    const link = element.querySelector('a')
    await mounted.ready
    await tasks()
    // In the browser TanStack throws an error match's error to its CatchBoundary: React renders that match's Suspense
    // boundary again (the same HTML without its markers), keeps the layout's nodes and logs the error it caught
    expect(element.innerHTML).toBe(ORDER_ERROR_HTML.replace('<!--$-->', '').replace('<!--/$-->', ''))
    expect(element.querySelector('a')).toBe(link)
    expect(consoleError).toHaveBeenCalledTimes(1)
    expect(load).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
    const failed = router.state.matches.at(-1)?.error as Error
    expect([failed.name, failed.message]).toEqual(['TypeError', 'no such order'])
    mounted.unmount()
  })

  it('takes none where the page is not where the server rendered: the loader runs', async () => {
    at('/shop/orders/9', '/shop')
    rendered('ts-ssr2', { path: '/orders/7', search: '', base: '/shop', router: { matches: orderMatches() } })
    const load = vi.fn(async (id: string): Promise<Order> => ({ id, total: 9 }))
    const router = createHelmRouter({ routeTree: orderTree(load), app: 'ts-ssr2' })
    const element = host()
    const mounted = createReactNavigator(() => h(RouterProvider, { router }), { name: 'ts-ssr2' }).mount(element)
    await mounted.ready
    await until(() => expect(element.querySelector('p')?.textContent).toBe('order 9 total 9'))
    expect(load).toHaveBeenCalledExactlyOnceWith('9')
    mounted.unmount()
  })
})

describe('the TanStack Router this is built on', () => {
  it('the installed version is in the peer range', () => {
    const range = (packageJson.peerDependencies as Record<string, string>)['@tanstack/react-router']!
    expect(satisfies(routerPackage.version, range)).toBe(true)
  })
})
