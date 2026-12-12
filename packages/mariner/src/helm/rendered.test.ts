// @vitest-environment jsdom
// The page's commit waits for what each router renders: vue-router, React Router (a data router and `<HistoryRouter>`)
// and TanStack Router on Helm's history, navigated by the page. The update of the View Transition and
// `mariner-helm:navigate` both find the new page in the DOM. Each test uses app names and paths of its own
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as tanstack from '@tanstack/react-router'
import { createElement, lazy, type ReactNode, Suspense } from 'react'
import * as react from 'react-router'
import { defineComponent, h } from 'vue'
import * as vue from 'vue-router'
import { createReactNavigator } from '../navigator/react'
import { createVueNavigator } from '../navigator/vue'
import { forApp, registerRoutes, setHelmBase } from './index'
import { createHelmHistory as reactHistory, createHelmRouter, elsewhereRoute as reactElsewhere } from './react-router'
import { createHelmRouter as createTanStackRouter } from './tanstack-router'
import { createHelmHistory as vueHistory, elsewhereRoute as vueElsewhere, pageGuardsFirst } from './vue-router'

const host = () => {
  const element = document.createElement('div')
  document.body.append(element)
  return element
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const at = (path: string) => {
  history.replaceState(null, '', path)
  setHelmBase('')
}

/** Navigates the page to `path`; what `element` showed once the transition's update ended, and at `mariner-helm:navigate` */
const shown = async (path: string, element: Element) => {
  const seen: { updated?: string | null; navigated?: string | null } = {}
  const listener = () => void (seen.navigated = element.textContent)
  document.addEventListener('mariner-helm:navigate', listener, { once: true })
  Object.assign(document, {
    startViewTransition(update: () => unknown) {
      const updateCallbackDone = Promise.resolve(update()).then(() => void (seen.updated = element.textContent))
      return { updateCallbackDone, ready: updateCallbackDone, finished: updateCallbackDone }
    },
  })
  const start = performance.now()
  await forApp(null).navigate(path).finished
  return { ...seen, ms: performance.now() - start }
}

/** Work of 3 ms, as a page's component may take: a list of them is more than one of React's tasks */
const busy = (ms = 3) => {
  for (const start = performance.now(); performance.now() - start < ms;);
}

beforeEach(() => vi.stubGlobal('scrollTo', () => {}))

afterEach(async () => {
  Reflect.deleteProperty(document, 'startViewTransition')
  document.body.replaceChildren()
  at('/')
  await wait(5)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const vueApp = async (
  app: string,
  routes: vue.RouteRecordRaw[],
  options: { adapter?: boolean; setup?: (router: vue.Router) => void } = {},
) => {
  at(`/${app}`)
  const router = vue.createRouter({
    history: vueHistory({ app, routes: { list: `/${app}`, item: `/${app}/:id` } }),
    routes: [{ path: `/${app}`, component: defineComponent(() => () => h('p', 'list')) }, ...routes, vueElsewhere()],
  })
  options.setup?.(router)
  const element = host()
  createVueNavigator(
    defineComponent(() => () => h(vue.RouterView)),
    { name: app, setup: (instance) => instance.use(router) },
  ).mount(element)
  await router.isReady()
  await wait(0)
  expect(element.textContent).toBe('list')
  return { router, element }
}

const VueItem = defineComponent(() => {
  const route = vue.useRoute()
  return () => h('p', `item ${String(route.params.id)}`)
})

describe('vue-router', () => {
  it("a lazy page and a guard of its own: shown before the page's commit ends (the router the adapter hands over)", async () => {
    const { router, element } = await vueApp('wr1', [
      { path: '/wr1/:id', component: () => wait(30).then(() => VueItem), beforeEnter: () => wait(10).then(() => true) },
    ])
    expect(await shown('/wr1/7', element)).toMatchObject({ updated: 'item 7', navigated: 'item 7' })
    expect(await shown('/wr1/8', element)).toMatchObject({ updated: 'item 8', navigated: 'item 8' })
    expect(router.currentRoute.value.fullPath).toBe('/wr1/8')
    // Off the app's routes: the app shows nothing by then
    forApp('wr1-other')
      .defineRoutes({ other: '/wr1-other' })
      .subscribe(() => {})
    expect(await shown('/wr1-other', element)).toMatchObject({ updated: '', navigated: '' })
  })

  it('a guard of the router that redirects, and one that refuses, hold nothing up', async () => {
    const { router, element } = await vueApp('wr2', [
      { path: '/wr2/old', redirect: '/wr2/9' },
      { path: '/wr2/no', component: VueItem, beforeEnter: () => false },
      { path: '/wr2/:id', component: VueItem },
    ])
    const redirected = await shown('/wr2/old', element)
    expect(redirected).toMatchObject({ navigated: 'item 9' })
    expect(redirected.ms).toBeLessThan(300)
    await vi.waitFor(() => expect(location.pathname).toBe('/wr2/9'))
    expect((await shown('/wr2/no', element)).ms).toBeLessThan(300)
    expect(router.currentRoute.value.fullPath).toBe('/wr2/9')
    // vue-router takes the page back a moment later: not in the next test
    await vi.waitFor(() => expect(location.pathname).toBe('/wr2/9'))
  })

  it('a page that takes longer than half a second: the commit ends without it', async () => {
    const { element } = await vueApp('wr3', [{ path: '/wr3/:id', component: () => wait(800).then(() => VueItem) }])
    const result = await shown('/wr3/1', element)
    expect(result.updated).toBe('list')
    expect(result.ms).toBeGreaterThan(450)
    expect(result.ms).toBeLessThan(750)
    await vi.waitFor(() => expect(element.textContent).toBe('item 1'))
  })

  it('mounted without the adapter: the router registerRoutes or pageGuardsFirst was given', async () => {
    for (const [app, take] of [
      ['wr4', registerRoutes],
      ['wr5', pageGuardsFirst],
    ] as const) {
      at(`/${app}`)
      const router = vue.createRouter({
        history: vueHistory({ app, routes: { list: `/${app}`, item: `/${app}/:id` } }),
        routes: [
          { path: `/${app}`, component: defineComponent(() => () => h('p', 'list')) },
          { path: `/${app}/:id`, component: () => wait(20).then(() => VueItem) },
          vueElsewhere(),
        ],
      })
      take(router as never)
      const element = host()
      const { createApp } = await import('vue')
      createApp(defineComponent(() => () => h(vue.RouterView)))
        .use(router)
        .mount(element)
      await router.isReady()
      expect(await shown(`/${app}/1`, element), app).toMatchObject({ navigated: 'item 1' })
    }
  })
})

const ReactItem = () => {
  const { id } = react.useParams()
  // More than one of React's tasks of 5 ms
  return createElement(
    'p',
    null,
    `item ${id}`,
    Array.from({ length: 10 }, (_, i) => createElement(Slow, { key: i })),
  )
}
const Slow = () => {
  busy()
  return null
}

const mountReact = async (app: string, node: () => ReactNode) => {
  const element = host()
  await createReactNavigator(node, { name: app }).mount(element).ready
  await vi.waitFor(() => expect(element.textContent).toBe('list'))
  return element
}

describe('React Router', () => {
  it("a data router's loader and a page that takes several of React's tasks: shown before the commit ends", async () => {
    at('/wr6')
    const router = createHelmRouter(
      [
        { id: 'list', path: '/wr6', element: 'list' },
        { id: 'item', path: '/wr6/:id', Component: ReactItem, loader: () => wait(20).then(() => null) },
      ],
      { app: 'wr6' },
    )
    const element = await mountReact('wr6', () => createElement(react.RouterProvider, { router }))
    expect(await shown('/wr6/1', element)).toMatchObject({ updated: 'item 1', navigated: 'item 1' })
    expect(await shown('/wr6/2', element)).toMatchObject({ updated: 'item 2', navigated: 'item 2' })
  })

  it('<HistoryRouter>', async () => {
    at('/wr7')
    const history = reactHistory({ app: 'wr7', routes: { list: '/wr7', item: '/wr7/:id' } })
    const element = await mountReact('wr7', () =>
      createElement(
        react.unstable_HistoryRouter,
        { history: history as never },
        createElement(
          react.Routes,
          null,
          createElement(react.Route, { path: '/wr7', element: 'list' }),
          createElement(react.Route, { path: '/wr7/:id', element: createElement(ReactItem) }),
          createElement(react.Route, { path: reactElsewhere().path, element: null }),
        ),
      ),
    )
    expect(await shown('/wr7/1', element)).toMatchObject({ updated: 'item 1', navigated: 'item 1' })
  })

  it('a page whose code is still loading (its Suspense fallback): the commit does not wait for it', async () => {
    at('/wr8')
    const Late = lazy(() => wait(300).then(() => ({ default: () => createElement('i', null, 'late') })))
    const router = createHelmRouter(
      [
        { id: 'list', path: '/wr8', element: 'list' },
        {
          id: 'item',
          path: '/wr8/:id',
          element: createElement(Suspense, { fallback: 'loading' }, createElement(Late)),
        },
      ],
      { app: 'wr8' },
    )
    const element = await mountReact('wr8', () => createElement(react.RouterProvider, { router }))
    const result = await shown('/wr8/1', element)
    expect(result.updated).toBe('loading')
    expect(result.ms).toBeLessThan(250)
  })
})

describe('TanStack Router', () => {
  it("a loader and a page that takes several of React's tasks: shown before the commit ends", async () => {
    at('/wr9')
    const root = tanstack.createRootRoute({})
    const list = tanstack.createRoute({ getParentRoute: () => root, path: '/wr9/', component: () => 'list' })
    const item = tanstack.createRoute({
      getParentRoute: () => root,
      path: '/wr9/$id',
      loader: () => wait(20).then(() => null),
      component: function Item() {
        const { id } = item.useParams()
        return createElement(
          'p',
          null,
          `item ${id}`,
          Array.from({ length: 10 }, (_, i) => createElement(Slow, { key: i })),
        )
      },
    })
    const router = createTanStackRouter({ routeTree: root.addChildren([list, item]), app: 'wr9' })
    const element = await mountReact('wr9', () => createElement(tanstack.RouterProvider, { router }))
    expect(await shown('/wr9/1', element)).toMatchObject({ updated: 'item 1', navigated: 'item 1' })
    expect(await shown('/wr9/2', element)).toMatchObject({ updated: 'item 2', navigated: 'item 2' })
  })
})
