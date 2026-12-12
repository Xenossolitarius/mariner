// @vitest-environment jsdom
// vue-router and React Router on one page, on the Navigation API (round 1's double: jsdom has none), each on Helm's
// history: their entries interleaved, each router's state its own in each entry, the newest navigation winning,
// guards. Helm is the one `mariner-fe/helm` installs, created on the first call: after the double is in
// place. The page is never reset: each test uses app names and paths of its own and starts where the last one left
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createElement } from 'react'
import { Outlet, RouterProvider, type RouteObject, useLoaderData, useLocation, useParams } from 'react-router'
import { defineComponent, h } from 'vue'
import { createRouter, type RouteRecordRaw, RouterView, useRoute } from 'vue-router'
import { createReactNavigator } from '../navigator/react'
import { createVueNavigator } from '../navigator/vue'
import { forApp, inspect, registerRoutes } from './index'
import { installNavigation } from './navigation-double'
import { createHelmRouter } from './react-router'
import type { NavigateDetail } from './types'
import { createHelmHistory, elsewhereRoute as vueElsewhere } from './vue-router'

const double = installNavigation()

const host = () => {
  const element = document.createElement('div')
  document.body.append(element)
  return element
}

const tasks = async (count = 3) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const until = (check: () => void) => vi.waitFor(check, { timeout: 1000, interval: 5 })

const navigated = () =>
  new Promise<NavigateDetail>((resolve) =>
    document.addEventListener('mariner-helm:navigate', (event) => resolve(event.detail), { once: true }),
  )

const VueItem = defineComponent(() => {
  const route = useRoute()
  return () => h('p', `item ${String(route.params.id)}`)
})

/** A vue-router app: `list` at `/{app}`, `item` at `/{app}/:id` */
const vueApp = async (app: string) => {
  const routes: RouteRecordRaw[] = [
    { path: `/${app}`, name: 'list', component: defineComponent(() => () => h('p', 'list')) },
    { path: `/${app}/:id`, name: 'item', component: VueItem },
    vueElsewhere(),
  ]
  const router = createRouter({ history: createHelmHistory({ app }), routes })
  registerRoutes(router)
  const element = host()
  createVueNavigator(
    defineComponent(() => () => h(RouterView)),
    { name: app, setup: (vue) => vue.use(router) },
  ).mount(element)
  await router.isReady()
  return { router, view: () => element.textContent }
}

function ReactItem() {
  const { id } = useParams()
  const data = useLoaderData<string>()
  const from = (useLocation().state as { from?: string } | null)?.from
  return createElement('p', null, ['item', id, data, from && `from ${from}`].filter(Boolean).join(' '))
}

/** A React Router app: a layout at `/{app}` with `item` (`:id`, a loader) */
const reactApp = async (app: string) => {
  const routes: RouteObject[] = [
    {
      id: 'layout',
      path: `/${app}`,
      Component: Outlet,
      children: [{ id: 'item', path: ':id', Component: ReactItem, loader: ({ params }) => `loaded ${params.id}` }],
    },
  ]
  const router = createHelmRouter(routes, { app })
  const element = host()
  const mounted = createReactNavigator(() => createElement(RouterProvider, { router }), { name: app }).mount(element)
  await mounted.ready
  await tasks()
  return { router, view: () => element.textContent }
}

/** The page's entry state now: each app's part */
const entryState = () => (double.currentEntry.getState() as { mariner?: { s?: Record<string, unknown> } })?.mariner?.s

beforeEach(() => {
  vi.stubGlobal('scrollTo', () => {})
})

afterEach(async () => {
  document.body.replaceChildren()
  await tasks()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('two routers, one history', () => {
  it("entries interleaved: each router follows the other's, back and forward give each its location and state", async () => {
    const vue = await vueApp('hv1')
    const react = await reactApp('hr1')
    expect(vue.router.currentRoute.value.name).toBe(Symbol.for('mariner:elsewhere'))
    expect(react.router.state.matches.map((match) => match.route.id)).toEqual(['mariner:elsewhere'])
    let done = navigated()
    await vue.router.push({ path: '/hv1/1', state: { v: 1 } })
    expect(await done).toMatchObject({ app: 'hv1', type: 'push' })
    done = navigated()
    void react.router.navigate('/hr1/1', { state: { from: 'one' } })
    expect(await done).toMatchObject({ app: 'hr1', type: 'push' })
    await until(() => expect(react.view()).toBe('item 1 loaded 1 from one'))
    await until(() => expect(vue.view()).toBe(''))
    done = navigated()
    await vue.router.push({ path: '/hv1/2', state: { v: 2 } })
    await done
    await until(() => expect(react.view()).toBe(''))
    done = navigated()
    void react.router.navigate('/hr1/2', { state: { from: 'two' } })
    await done
    await until(() => expect(react.view()).toBe('item 2 loaded 2 from two'))
    const key = react.router.state.location.key
    expect(entryState()).toEqual({ hr1: { usr: { from: 'two' }, key } })
    // The browser's back: vue-router's entry, its state; React Router elsewhere
    await double.back().finished
    await until(() => expect(vue.view()).toBe('item 2'))
    await until(() => expect(react.view()).toBe(''))
    expect(vue.router.options.history.state).toEqual({ v: 2 })
    expect(entryState()).toEqual({ hv1: { v: 2 } })
    await double.back().finished
    await until(() => expect(react.view()).toBe('item 1 loaded 1 from one'))
    await until(() => expect(vue.view()).toBe(''))
    // vue-router's back: a traversal of the page
    vue.router.back()
    await until(() => expect(vue.view()).toBe('item 1'))
    expect(vue.router.options.history.state).toEqual({ v: 1 })
    await until(() => expect(react.view()).toBe(''))
    // React Router's forward by three: its own last entry, its state and key again
    void react.router.navigate(3)
    await until(() => expect(react.view()).toBe('item 2 loaded 2 from two'))
    expect(react.router.state.location.key).toBe(key)
    await until(() => expect(vue.view()).toBe(''))
    expect(location.pathname).toBe('/hr1/2')
  })

  it("another app's navigate() updates both: the one whose route it is renders, the other nothing", async () => {
    const vue = await vueApp('hv2')
    const react = await reactApp('hr2')
    await forApp('hn2').navigate('/hv2/5').finished
    await until(() => expect(vue.view()).toBe('item 5'))
    expect(react.view()).toBe('')
    await forApp('hn2').navigate('/hr2/6').finished
    await until(() => expect(react.view()).toBe('item 6 loaded 6'))
    await until(() => expect(vue.view()).toBe(''))
  })
})

describe('the newest navigation wins', () => {
  it("navigations in one task: one entry, the last call's URL; both routers where the page is", async () => {
    const vue = await vueApp('hv3')
    const react = await reactApp('hr3')
    const entries = double.entries().length
    const index = double.currentEntry.index
    await vue.router.push('/hv3/1')
    void forApp('hn3').navigate('/hr3/1')
    await until(() => expect(react.view()).toBe('item 1 loaded 1'))
    await until(() => expect(vue.view()).toBe(''))
    expect(double.currentEntry.index).toBe(index + 1)
    expect(double.entries().length).toBeLessThanOrEqual(entries + 1)
    expect(location.pathname).toBe('/hr3/1')
  })

  it("close together: React Router's navigation, in the page's guards, aborted by vue-router's; React Router follows the page", async () => {
    const vue = await vueApp('hv4')
    const react = await reactApp('hr4')
    await forApp(null).navigate('/hr4/1').finished
    await until(() => expect(react.view()).toBe('item 1 loaded 1'))
    let release: (() => void) | undefined
    onTestFinished(forApp('hg4').addGuard(() => new Promise<boolean>((resolve) => (release = () => resolve(true)))))
    void react.router.navigate('/hr4/2')
    await until(() => expect(release).toBeDefined())
    // React Router committed its own after the loaders; the page's navigation waits for the guard
    await until(() => expect(react.view()).toBe('item 2 loaded 2'))
    const first = release!
    release = undefined
    await vue.router.push('/hv4/1')
    await until(() => expect(release).toBeDefined())
    first()
    release!()
    await until(() => expect(vue.view()).toBe('item 1'))
    await until(() => expect(react.view()).toBe(''))
    expect(location.pathname).toBe('/hv4/1')
    // Logged once the routers rendered
    await until(() =>
      expect(
        inspect()
          .log()
          .slice(-2)
          .map(({ to, app, status }) => [new URL(to).pathname, app, status]),
      ).toEqual([
        ['/hr4/2', 'hr4', 'aborted'],
        ['/hv4/1', 'hv4', 'committed'],
      ]),
    )
  })
})

describe('guards on the Navigation API', () => {
  it('a page guard refusing: each router rolled back after committing its own, the URL never moved', async () => {
    const vue = await vueApp('hv5')
    const react = await reactApp('hr5')
    await forApp(null).navigate('/hv5/1').finished
    await until(() => expect(vue.view()).toBe('item 1'))
    onTestFinished(forApp('hg5').addGuard(() => false))
    await vue.router.push('/hv5/2')
    expect(vue.view()).toBe('item 2')
    await until(() => expect(vue.view()).toBe('item 1'))
    expect(location.pathname).toBe('/hv5/1')
    // React Router renders nothing here; its own navigation commits after the loaders, then is rolled back
    expect(react.view()).toBe('')
    const states: string[] = []
    react.router.subscribe((state) => states.push(state.location.pathname))
    void react.router.navigate('/hr5/2')
    await until(() => expect(states).toContain('/hr5/2'))
    await until(() => expect(react.router.state.location.pathname).toBe('/@mariner-elsewhere'))
    await until(() => expect(react.view()).toBe(''))
    expect(vue.view()).toBe('item 1')
    expect(location.pathname).toBe('/hv5/1')
    expect(
      inspect()
        .log()
        .slice(-2)
        .map(({ app, status }) => [app, status]),
    ).toEqual([
      ['hv5', 'refused'],
      ['hr5', 'refused'],
    ])
  })

  it('back refused by a page guard: the routers never hear it, cancelable or not', async () => {
    const vue = await vueApp('hv6')
    const react = await reactApp('hr6')
    await forApp(null).navigate('/hr6/1').finished
    await forApp(null).navigate('/hv6/1').finished
    await until(() => expect(vue.view()).toBe('item 1'))
    const heard: string[] = []
    vue.router.options.history.listen((to) => heard.push(`vue ${to}`))
    react.router.subscribe((state) => heard.push(`react ${state.location.pathname}`))
    onTestFinished(forApp('hg6').addGuard(() => false))
    await expect(double.back().finished).rejects.toThrow()
    await tasks()
    expect(location.pathname).toBe('/hv6/1')
    double.cancelableTraversals = false
    onTestFinished(() => {
      double.cancelableTraversals = true
    })
    await double.back().finished.catch(() => {})
    await tasks()
    expect(location.pathname).toBe('/hv6/1')
    expect(heard).toEqual([])
    expect(vue.view()).toBe('item 1')
    expect(react.view()).toBe('')
  })
})
