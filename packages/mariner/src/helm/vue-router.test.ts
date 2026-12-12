// @vitest-environment jsdom
// vue-router 5 on Helm's history: the real router and Vue, mounted through `createVueNavigator`, on the Helm
// runtime `mariner-fe/helm` installs (jsdom: the History fallback; two routers' entries on the Navigation API:
// histories.test.ts). Each test uses app names and paths of its own: the page keeps every table registered
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import {
  createMemoryHistory,
  createRouter,
  isNavigationFailure,
  NavigationFailureType,
  type RouteRecordRaw,
  RouterLink,
  RouterView,
  useRoute,
} from 'vue-router'
import { createVueNavigator } from '../navigator/vue'
import { addGuard, forApp, inspect, registerRoutes, setHelmBase } from './index'
import type { NavigateDetail, Routes, RouteTable } from './types'
import { useHelm } from './vue'
import { createHelmHistory, elsewhereRoute, pageGuardsFirst } from './vue-router'

const host = () => {
  const element = document.createElement('div')
  document.body.append(element)
  return element
}

const tasks = async (count = 3) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

/** Lets the page commit and vue-router follow what its history heard, then Vue render */
const settle = async () => {
  await tasks()
  await nextTick()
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

const List = defineComponent(() => () => h('p', 'list'))
const Item = defineComponent(() => {
  const route = useRoute()
  return () => h('p', `item ${String(route.params.id)}`)
})

/** The app's routes under `prefix`: `list` and `item` (`:id`) */
const routesOf = (prefix: string): RouteRecordRaw[] => [
  { path: prefix || '/', name: 'list', component: List },
  { path: `${prefix}/:id`, name: 'item', component: Item },
]

/** A vue-router app on Helm's history: its links in a nav, the view in a main */
const vueRouterApp = async (
  app: string,
  routes: RouteRecordRaw[],
  options: { base?: string; links?: string[]; register?: boolean } = {},
) => {
  const history = createHelmHistory({ app, base: options.base })
  const router = createRouter({ history, routes: [...routes, elsewhereRoute()] })
  if (options.register !== false) registerRoutes(router)
  const Shell = defineComponent(() => () => [
    h(
      'nav',
      (options.links ?? []).map((to) => h(RouterLink, { to }, () => to)),
    ),
    h('main', h(RouterView)),
  ])
  const element = host()
  const mounted = createVueNavigator(Shell, { name: app, setup: (vue) => vue.use(router) }).mount(element)
  await router.isReady()
  const view = () => element.querySelector('main')?.textContent
  return { router, history, element, mounted, view }
}

/** A `helm` app (the Vue binding): `name id` of its match, nothing off its routes */
const tableApp = <T extends RouteTable>(app: string, table: T) => {
  const routes = forApp(app).defineRoutes(table) as Routes<T>
  const Page = defineComponent(() => {
    const match = useHelm(routes)
    return () => {
      const current = match.value as { name: string; params: Record<string, string> } | null
      return current ? h('p', `${current.name} ${current.params.id ?? ''}`.trim()) : null
    }
  })
  const element = host()
  createVueNavigator(Page, { name: app }).mount(element)
  return { routes, element }
}

const tableOf = (app: string) =>
  inspect()
    .tables()
    .find((table) => table.app === app)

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

describe("vue-router's navigations are the page's", () => {
  it('router.push and a RouterLink navigate the page as the app; a helm app follows', async () => {
    at('/vr1b')
    const other = tableApp('vr1b', { about: '/vr1b' })
    const { router, element, view } = await vueRouterApp('vr1', routesOf('/vr1'), { links: ['/vr1'] })
    expect(other.element.textContent).toBe('about')
    expect(view()).toBe('')
    let done = navigated()
    await router.push('/vr1/7')
    expect(await done).toMatchObject({ to: 'http://localhost:3000/vr1/7', type: 'push', app: 'vr1' })
    await nextTick()
    expect(view()).toBe('item 7')
    expect(location.pathname).toBe('/vr1/7')
    expect(other.element.textContent).toBe('')
    // RouterLink: its href from the history, its click vue-router's (Helm leaves a prevented click)
    const anchor = element.querySelector('nav a') as HTMLAnchorElement
    expect(anchor.getAttribute('href')).toBe('/vr1')
    done = navigated()
    anchor.click()
    expect(await done).toMatchObject({ to: 'http://localhost:3000/vr1', type: 'push', app: 'vr1' })
    await nextTick()
    expect(view()).toBe('list')
    expect(
      inspect()
        .log()
        .slice(-2)
        .map((entry) => entry.status),
    ).toEqual(['committed', 'committed'])
  })

  it("another app's navigation: vue-router follows the page, its location the page's URL", async () => {
    const other = tableApp('vr2b', { about: '/vr2b' })
    const { router, view } = await vueRouterApp('vr2', routesOf('/vr2'))
    await forApp('vr2b').navigate('/vr2/3').finished
    await settle()
    expect(view()).toBe('item 3')
    expect(router.currentRoute.value).toMatchObject({ name: 'item', fullPath: '/vr2/3' })
    await forApp(null).navigate('/vr2b').finished
    await settle()
    expect(view()).toBe('')
    expect(other.element.textContent).toBe('about')
    expect(router.currentRoute.value.name).toBe(Symbol.for('mariner:elsewhere'))
  })

  it('back and forward (the browser, router.back()): vue-router hears a pop, its direction and delta', async () => {
    tableApp('vr3b', { about: '/vr3b' })
    const { router, history: helmHistory, view } = await vueRouterApp('vr3', routesOf('/vr3'))
    const heard: unknown[] = []
    helmHistory.listen((to, from, information) => heard.push([to, from, information]))
    await router.push('/vr3/1')
    // A navigation in the same task would be the same entry
    await settle()
    // Its own navigation: vue-router does not hear it again
    expect(heard).toEqual([])
    await forApp(null).navigate('/vr3b').finished
    await settle()
    let back = popped()
    history.back()
    await back
    await settle()
    expect(view()).toBe('item 1')
    expect(heard.at(-1)).toEqual(['/vr3/1', '/@mariner-elsewhere', { type: 'pop', direction: 'back', delta: -1 }])
    back = popped()
    router.back()
    await back
    await settle()
    expect(view()).toBe('')
    expect(heard.at(-1)).toEqual(['/@mariner-elsewhere', '/vr3/1', { type: 'pop', direction: 'back', delta: -1 }])
    // Forward two entries, from a URL that is not the app's to another: nothing for vue-router to hear
    const count = heard.length
    const forward = popped()
    router.go(2)
    await forward
    await settle()
    expect(heard.length).toBe(count)
    expect(location.pathname).toBe('/vr3b')
    expect(view()).toBe('')
  })
})

describe('a URL that is not the app’s', () => {
  it('renders nothing: no "No match found" warning, no error, the elsewhere route current', async () => {
    const warn = vi.spyOn(console, 'warn')
    const error = vi.spyOn(console, 'error')
    at('/vr4b')
    tableApp('vr4b', { about: '/vr4b', other: '/vr4b/:id' })
    const { router, view } = await vueRouterApp('vr4', routesOf('/vr4'))
    expect(view()).toBe('')
    expect(router.currentRoute.value.name).toBe(Symbol.for('mariner:elsewhere'))
    await forApp(null).navigate('/vr4/1').finished
    await settle()
    expect(view()).toBe('item 1')
    await forApp(null).navigate('/vr4b/2').finished
    await settle()
    expect(view()).toBe('')
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    // vue-router's own resolve of the sentinel: no component, never registered with the page
    expect(router.resolve('/@mariner-elsewhere').matched[0].components).toEqual({})
    expect(tableOf('vr4')?.routes).toEqual({ list: '/vr4', item: '/vr4/:id' })
  })
})

describe('guards', () => {
  it('a page guard refusing after vue-router committed: the router is rolled back to where the page is', async () => {
    at('/vr5/1')
    const { router, view } = await vueRouterApp('vr5', routesOf('/vr5'))
    expect(view()).toBe('item 1')
    const guard = vi.fn(() => false)
    const stop = forApp('vr5g').addGuard(guard)
    const failure = await router.push('/vr5/2')
    // vue-router's guards let it go: it committed, then the page's refused
    expect(failure).toBeUndefined()
    expect(view()).toBe('item 2')
    await settle()
    expect(guard).toHaveBeenCalledTimes(1)
    expect(location.pathname).toBe('/vr5/1')
    expect(router.currentRoute.value.fullPath).toBe('/vr5/1')
    expect(view()).toBe('item 1')
    expect(inspect().log().at(-1)).toMatchObject({ status: 'refused', refusedBy: 'vr5g', app: 'vr5' })
    stop()
    await router.push('/vr5/3')
    await settle()
    expect(location.pathname).toBe('/vr5/3')
  })

  it("a redirect of the router's a newer navigation took over, which its own guard refuses: the page and the router at one place", async () => {
    at('/vr17/1')
    const { router, view } = await vueRouterApp('vr17', [
      { path: '/vr17/old', redirect: '/vr17/9' },
      { path: '/vr17/no', component: Item, beforeEnter: () => false },
      ...routesOf('/vr17'),
    ])
    // As the router shows item 9 and asks the page to go there, the page goes elsewhere
    const stop = router.afterEach((to) => {
      stop()
      expect(to.fullPath).toBe('/vr17/9')
      void forApp(null).navigate('/vr17/no')
    })
    void forApp(null).navigate('/vr17/old')
    // Taken back to /vr17/old, where the router is not: it goes there, and is redirected again
    await vi.waitFor(() => expect(location.pathname).toBe('/vr17/9'))
    await settle()
    expect(location.pathname).toBe('/vr17/9')
    expect(router.currentRoute.value.fullPath).toBe('/vr17/9')
    expect(view()).toBe('item 9')
  })

  it("pageGuardsFirst: the page's guards before vue-router's own, a refusal vue-router's aborted navigation", async () => {
    at('/vr6/1')
    const { router, view } = await vueRouterApp('vr6', routesOf('/vr6'))
    const order: string[] = []
    let allow = false
    const stop = forApp('vr6g').addGuard((navigation) => {
      order.push(`page ${navigation.to}`)
      return allow
    })
    const remove = pageGuardsFirst(router)
    router.beforeEach((to) => void order.push(`app ${to.fullPath}`))
    const failure = await router.push('/vr6/2')
    expect(isNavigationFailure(failure, NavigationFailureType.aborted)).toBe(true)
    expect(order).toEqual(['page http://localhost:3000/vr6/2'])
    expect(view()).toBe('item 1')
    await settle()
    expect(location.pathname).toBe('/vr6/1')
    // Approved: the page does not ask again when the history navigates
    allow = true
    order.length = 0
    const done = navigated()
    expect(await router.push('/vr6/3')).toBeUndefined()
    await done
    expect(order).toEqual(['page http://localhost:3000/vr6/3', 'app /vr6/3'])
    expect(location.pathname).toBe('/vr6/3')
    // Another app's navigation: asked by the page, not again by the hook
    order.length = 0
    await forApp(null).navigate('/vr6/4').finished
    await settle()
    expect(order).toEqual(['page http://localhost:3000/vr6/4', 'app /vr6/4'])
    remove()
    stop()
  })
})

describe('the base', () => {
  it("vue-router's base under the page base: locations under both, hrefs with both", async () => {
    at('/site/vr7/3', '/site')
    const {
      router,
      history: helmHistory,
      element,
      view,
    } = await vueRouterApp('vr7', routesOf(''), {
      base: '/vr7/',
      links: ['/4'],
    })
    expect(helmHistory.base).toBe('/site/vr7')
    expect(helmHistory.location).toBe('/3')
    expect(view()).toBe('item 3')
    expect(helmHistory.createHref('/5?x=1')).toBe('/site/vr7/5?x=1')
    expect(router.resolve('/5').href).toBe('/site/vr7/5')
    expect(tableOf('vr7')?.routes).toEqual({ list: '/vr7', item: '/vr7/:id' })
    const done = navigated()
    ;(element.querySelector('nav a') as HTMLAnchorElement).click()
    expect(await done).toMatchObject({ to: 'http://localhost:3000/site/vr7/4' })
    // `/` under the base: the base and a slash, as vue-router's web history makes it
    await router.push('/')
    await settle()
    expect(location.pathname).toBe('/site/vr7/')
    expect(view()).toBe('list')
  })
})

describe('registration and liveness', () => {
  it('listening makes the app live, unmounting the Vue app ends it; destroy lets go too', async () => {
    const { router, history: helmHistory, mounted } = await vueRouterApp('vr8', routesOf('/vr8'))
    expect(tableOf('vr8')).toMatchObject({ live: true })
    mounted.unmount()
    await tasks(1)
    expect(tableOf('vr8')).toMatchObject({ live: false })
    // Not live: Helm leaves its URLs to the browser
    const stop = helmHistory.listen(() => {})
    await tasks(1)
    expect(tableOf('vr8')).toMatchObject({ live: true })
    helmHistory.destroy()
    await tasks(1)
    expect(tableOf('vr8')).toMatchObject({ live: false })
    stop()
    expect(router.getRoutes().length).toBe(3)
  })

  it("the history's routes option: a table registered at once, under its base", async () => {
    const helmHistory = createHelmHistory({ app: 'vr9', base: '/vr9', routes: { item: '/:id', home: '/' } })
    expect(tableOf('vr9')).toEqual({ app: 'vr9', live: false, routes: { item: '/vr9/:id', home: '/vr9' } })
    const stop = helmHistory.listen(() => {})
    expect(tableOf('vr9')?.live).toBe(true)
    stop()
  })

  it('registerRoutes(router): its routes by name (an unnamed one by its path), once; what a pattern cannot say warned', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const helmHistory = createHelmHistory({ app: 'vr10' })
    const router = createRouter({
      history: helmHistory,
      routes: [
        { path: '/vr10', component: List },
        { path: '/vr10/:id(\\d+)', name: 'item', component: Item },
        { path: '/vr10/file-:name', name: 'file', component: Item },
        elsewhereRoute(),
      ],
    })
    const registered = registerRoutes(router)
    expect(registered.table).toEqual({ '/vr10': '/vr10', item: '/vr10/:id' })
    // In vue-router's order (getRoutes() ranks them)
    expect(registered.issues).toEqual([
      expect.objectContaining({ path: '/vr10/file-:name', name: 'file', outcome: 'skipped' }),
      expect.objectContaining({ path: '/vr10/:id(\\d+)', name: 'item', outcome: 'loosened' }),
    ])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("vr10's route /vr10/file-:name (file)"))
    // Again (routes added at run time): only what is new
    router.addRoute({ path: '/vr10/new', name: 'new', component: List })
    registerRoutes(router)
    const tables = inspect()
      .tables()
      .filter((table) => table.app === 'vr10')
    // Newest first
    expect(tables.map((table) => table.routes)).toEqual([{ new: '/vr10/new' }, { '/vr10': '/vr10', item: '/vr10/:id' }])
    expect(() => registerRoutes(createRouter({ history: createMemoryHistory(), routes: [] }))).toThrow(
      "registerRoutes(router) takes a router on Helm's history",
    )
  })
})

describe('state', () => {
  it("the app's state is its own in each entry: vue-router's push state, a replace keeping another app's", async () => {
    tableApp('vr11b', { about: '/vr11b' })
    const { router, history: helmHistory } = await vueRouterApp('vr11', routesOf('/vr11'))
    await router.push({ path: '/vr11/1', state: { scrollY: 10 } })
    await settle()
    expect(helmHistory.state).toEqual({ scrollY: 10 })
    expect(forApp('vr11').state()).toEqual({ scrollY: 10 })
    forApp('vr11b').setState({ note: 'kept' })
    await router.replace({ path: '/vr11/2', state: { scrollY: 20 } })
    await settle()
    expect(location.pathname).toBe('/vr11/2')
    expect(helmHistory.state).toEqual({ scrollY: 20 })
    expect(forApp('vr11b').state()).toEqual({ note: 'kept' })
    await forApp('vr11b').navigate('/vr11b').finished
    await settle()
    // Another app's entry: nothing of this app's
    expect(helmHistory.state).toEqual({})
    const back = popped()
    router.back()
    await back
    await settle()
    expect(helmHistory.state).toEqual({ scrollY: 20 })
  })
})

describe('the newest navigation wins', () => {
  it("in one task: one navigation, the last call's URL; vue-router follows the page", async () => {
    const other = tableApp('vr12b', { about: '/vr12b' })
    const { router, view } = await vueRouterApp('vr12', routesOf('/vr12'))
    const index = forApp(null).route().index
    await router.push('/vr12/1')
    void forApp('vr12b').navigate('/vr12b')
    // vue-router committed its own before the page did
    expect(view()).toBe('item 1')
    await settle()
    expect(forApp(null).route().index).toBe(index + 1)
    expect(location.pathname).toBe('/vr12b')
    expect(other.element.textContent).toBe('about')
    expect(view()).toBe('')
    expect(inspect().log().at(-1)).toMatchObject({ to: 'http://localhost:3000/vr12b', status: 'committed' })
  })

  it("close together: the router's navigation aborted by another app's, the router where the page went", async () => {
    tableApp('vr13b', { about: '/vr13b' })
    const { router, view } = await vueRouterApp('vr13', routesOf('/vr13'))
    let release!: () => void
    const stop = addGuard(() => new Promise<boolean>((resolve) => (release = () => resolve(true))))
    await router.push('/vr13/1')
    await tasks(1)
    // The page's navigation is in its guards: another app's starts
    const other = forApp('vr13b').navigate('/vr13b')
    await tasks(1)
    release()
    await tasks(1)
    release()
    await other.finished
    await settle()
    expect(location.pathname).toBe('/vr13b')
    expect(view()).toBe('')
    expect(
      inspect()
        .log()
        .slice(-2)
        .map(({ to, status }) => [to, status]),
    ).toEqual([
      ['http://localhost:3000/vr13/1', 'aborted'],
      ['http://localhost:3000/vr13b', 'committed'],
    ])
    stop()
  })
})

describe('hydrating what the server rendered (server rendering, experimental)', () => {
  it("hydrates once the router is at the page's URL (a lazy route): the server's nodes, no mismatch", async () => {
    at('/vrh/5')
    const history = createHelmHistory({ app: 'vrh' })
    const router = createRouter({
      history,
      routes: [
        { path: '/vrh/:id', name: 'item', component: () => new Promise((resolve) => setTimeout(() => resolve(Item))) },
        elsewhereRoute(),
      ],
    })
    registerRoutes(router)
    const element = host()
    element.innerHTML = '<main><p>item 5</p></main>'
    const server = element.querySelector('p')
    const errors: unknown[] = []
    element.addEventListener('mariner:error', (event) => errors.push(event.detail))
    const warn = vi.spyOn(console, 'warn')
    const Shell = defineComponent(() => () => h('main', h(RouterView)))

    const mounted = createVueNavigator(Shell, { name: 'vrh', setup: (vue) => vue.use(router) }).hydrate!(element)
    await mounted.ready
    expect(element.innerHTML).toBe('<main><p>item 5</p></main>')
    expect(element.querySelector('p')).toBe(server)
    expect(errors).toEqual([])
    expect(warn).not.toHaveBeenCalled()
    mounted.unmount()
  })
})
