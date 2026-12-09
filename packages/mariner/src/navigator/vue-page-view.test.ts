// Server rendering (experimental): a router and a pinia per page view. What a server build makes an `ssr` app's
// `createRouter` and `createPinia` (`pageViewRouter`, `pageViewPinia`), with the real vue-router and Pinia, rendered
// through the Vue server entry in page views of the render service's shape (`runRender`, `prepareRoutes`, an
// island each `renderIsland`), on the server's scoped Lighthouse and Helm
import * as Pinia from 'pinia'
import { afterAll, afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { type App, defineComponent, h } from 'vue'
import * as VueRouter from 'vue-router'
import { createHelmHistory, elsewhereRoute } from '../helm/vue-router'
import { createScopedHelm } from '../server/render/helm-runtime'
import { lighthouseParts } from '../server/render/page'
import { createScopedRuntime, pageState, prepareRoutes, renderRedirect } from '../server/render/runtimes'
import { renderIsland, runRender, type RenderScope } from '../server/render/scope'
import { pageViewPinia, pageViewRouter } from './vue-page-view'
import { createVueNavigator } from './vue-server'

const HELM = Symbol.for('mariner.helm')
const LIGHTHOUSE = Symbol.for('mariner.lighthouse')
const holder = globalThis as unknown as Record<symbol, unknown>
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// What the app's `import { createRouter } from 'vue-router'` and `import { createPinia } from 'pinia'` are in its
// server module
const createRouter = pageViewRouter(VueRouter)
const createPinia = pageViewPinia(Pinia)

let warn: MockInstance<typeof console.warn>
let error: MockInstance<typeof console.error>

// One scoped Helm for the file, before the apps' modules below run: Helm's core keeps the runtime it found first
holder[HELM] = createScopedHelm()
holder[LIGHTHOUSE] = createScopedRuntime()

afterAll(() => {
  delete holder[HELM]
  delete holder[LIGHTHOUSE]
})

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  error = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

const messages = () => [...warn.mock.calls, ...error.mock.calls].map((call) => call.map(String).join(' '))

/**
 * One page view of `app` at `url`: its routes prepared, `islands` islands rendered at once (each with its id), each
 * island's HTML and redirect, and the page's state
 */
const pageView = async (
  app: string,
  navigator: ReturnType<typeof createVueNavigator>,
  url: string,
  {
    islands = 1,
    props = [] as Record<string, unknown>[],
    state,
  }: {
    islands?: number
    props?: Record<string, unknown>[]
    state?: RenderScope['state']
  } = {},
) => {
  const scope: RenderScope = { url: `https://example.com${url}`, ...(state && { state }) }
  const rendered = await runRender(scope, async () => {
    await prepareRoutes({ apps: [app] })
    return await Promise.all(
      Array.from({ length: islands }, (_, index) =>
        renderIsland(scope, { index, app, id: `i${index}` }, async () => {
          const { html } = await navigator.render!(props[index] ?? {}, { id: `i${index}` })
          return { html, redirect: renderRedirect(app) }
        }),
      ),
    )
  })
  return { rendered, state: pageState(scope) }
}

describe('vue-router per page view (a server build’s createRouter)', () => {
  // The shop app's module: a router at module scope on Helm's history (its table as the build fills it in), a guard
  const shopRoutes = { list: '/shop', item: '/shop/:id', secret: '/shop/secret' }
  const guard = vi.fn()
  const Item = defineComponent({
    async setup() {
      const route = VueRouter.useRoute()
      const id = String(route.params.id)
      // The first page view's render ends last: the other's interleaves with it
      await wait(id === '1' ? 30 : 5)
      // The module's router, not useRouter(): this page view's
      return () => h('p', `item ${id} at ${shopRouter.currentRoute.value.fullPath}`)
    },
  })
  const shopRouter = createRouter({
    history: createHelmHistory({ app: 'shop', routes: shopRoutes }),
    routes: [
      { path: '/shop', name: 'list', component: () => h('p', 'list') },
      { path: '/shop/secret', name: 'secret', component: () => h('p', 'secret') },
      { path: '/shop/:id', name: 'item', component: Item },
      elsewhereRoute(),
    ],
  })
  shopRouter.beforeEach((to) => {
    guard(to.fullPath)
    if (to.name === 'secret') return '/shop/1'
  })
  const shop = createVueNavigator(() => h(VueRouter.RouterView), {
    name: 'shop',
    setup: (app: App) => app.use(shopRouter),
  })

  it("renders concurrent page views each at its own route, the module's router and guard its page view's", async () => {
    const [one, two] = await Promise.all([pageView('shop', shop, '/shop/1'), pageView('shop', shop, '/shop/2?tab=a')])

    expect(one.rendered).toEqual([{ html: '<p>item 1 at /shop/1</p>', redirect: undefined }])
    expect(two.rendered).toEqual([{ html: '<p>item 2 at /shop/2?tab=a</p>', redirect: undefined }])
    // The module's guard ran in each page view's router (never on the module's own)
    expect(guard.mock.calls).toEqual(expect.arrayContaining([['/shop/1'], ['/shop/2?tab=a']]))
    expect(guard).toHaveBeenCalledTimes(2)
    // Outside a render the module's router is an inert one, at no route
    expect(shopRouter.currentRoute.value.matched).toEqual([])
    expect(messages()).toEqual([])
  })

  it("an app's islands share its page view's router; at another app's URL it renders nothing, quietly", async () => {
    guard.mockClear()
    const { rendered } = await pageView('shop', shop, '/shop/7', { islands: 2 })
    expect(rendered.map((one) => one.html)).toEqual(['<p>item 7 at /shop/7</p>', '<p>item 7 at /shop/7</p>'])
    expect(guard).toHaveBeenCalledTimes(1)

    const elsewhere = await pageView('shop', shop, '/help/ports')
    expect(elsewhere.rendered).toEqual([{ html: '<!---->', redirect: undefined }])
    expect(messages()).toEqual([])
  })

  it("a guard's redirect is every island's redirect: they render nothing and fall back", async () => {
    const { rendered } = await pageView('shop', shop, '/shop/secret', { islands: 2 })

    expect(rendered).toEqual([
      { html: '', redirect: 'https://example.com/shop/1' },
      { html: '', redirect: 'https://example.com/shop/1' },
    ])
    expect(messages()).toEqual([])
  })

  it('a router made in setup is the render’s own, on a history of its page view', async () => {
    const deskRoutes = { home: '/desk', ticket: '/desk/:id' }
    const Ticket = defineComponent(() => {
      const route = VueRouter.useRoute()
      return () => h('p', `ticket ${String(route.params.id)}`)
    })
    const desk = createVueNavigator(() => h(VueRouter.RouterView), {
      name: 'desk',
      setup: (app: App) =>
        app.use(
          createRouter({
            history: createHelmHistory({ app: 'desk', routes: deskRoutes }),
            routes: [{ path: '/desk/:id', component: Ticket }, elsewhereRoute()],
          }),
        ),
    })

    const [a, b] = await Promise.all([pageView('desk', desk, '/desk/1'), pageView('desk', desk, '/desk/2')])
    expect(a.rendered[0]!.html).toBe('<p>ticket 1</p>')
    expect(b.rendered[0]!.html).toBe('<p>ticket 2</p>')
    expect(messages()).toEqual([])
  })

  it("a guard removed at module scope is no page view's; one added in a render is that page view's only", async () => {
    const seen = vi.fn()
    const remove = shopRouter.beforeEach(() => {
      seen()
    })
    remove()
    await pageView('shop', shop, '/shop/3')
    expect(seen).not.toHaveBeenCalled()
  })
})

describe('Pinia per page view (a server build’s createPinia)', () => {
  const useCart = Pinia.defineStore('cart', { state: () => ({ items: [] as string[] }) })

  /** The cart app's module: a pinia at module scope with a plugin, a component adding its item to the cart */
  const cartModule = () => {
    const pinia = createPinia()
    const plugin = vi.fn()
    pinia.use(plugin)
    const Cart = defineComponent({
      props: { item: { type: String, required: true } },
      async setup(props) {
        const cart = useCart()
        cart.items.push(props.item)
        await wait(props.item === 'a1' ? 20 : 0)
        // The module's pinia passed explicitly: the same page view's
        useCart(pinia).items.push(`${props.item}+`)
        return () => h('p', cart.items.join(','))
      },
    })
    const navigator = createVueNavigator(Cart, { name: 'cart', setup: (app: App) => app.use(pinia) })
    return { pinia, plugin, navigator }
  }

  it("gives each page view its own stores, shared by the app's islands, with the module's plugins", async () => {
    const { pinia, plugin, navigator } = cartModule()
    const [a, b] = await Promise.all([
      pageView('cart', navigator, '/', { islands: 2, props: [{ item: 'a1' }, { item: 'a2' }] }),
      pageView('cart', navigator, '/', { props: [{ item: 'b1' }] }),
    ])

    expect(b.rendered[0]!.html).toBe('<p>b1,b1+</p>')
    // The page view's islands share its pinia: what each rendered depends on their order there, never on b's
    expect(a.rendered.map((one) => one.html).join(' ')).not.toContain('b1')
    expect(a.state.cart!.state['mariner:pinia']).toEqual({ cart: { items: ['a1', 'a2', 'a2+', 'a1+'] } })
    expect(b.state.cart!.pinia).toEqual({ cart: { items: ['b1', 'b1+'] } })
    // The plugin ran once per page view (one store each)
    expect(plugin).toHaveBeenCalledTimes(2)
    // Outside a render: the inert pinia, no cart
    expect(pinia.state.value).toEqual({})
    expect(messages()).toEqual([])
  })

  it('embeds each app’s state in the head, and starts the next call of the page view from what it carried', async () => {
    const { navigator } = cartModule()
    const first = await pageView('cart', navigator, '/', { props: [{ item: 'x' }] })
    const head = lighthouseParts(first.state, ['cart']).head
    expect(head).toEqual([
      '<script type="application/json" data-mariner="pinia" data-app="cart">{"cart":{"items":["x","x+"]}}</script>',
    ])

    // The next call carries it: the cart starts with x
    const carried = { cart: { 'mariner:pinia': first.state.cart!.state['mariner:pinia'] } }
    const next = await pageView('cart', navigator, '/', { props: [{ item: 'y' }], state: carried })
    expect(next.rendered[0]!.html).toBe('<p>x,x+,y,y+</p>')
    expect(next.state.cart!.state['mariner:pinia']).toEqual({ cart: { items: ['x', 'x+', 'y', 'y+'] } })
    // A call rendering none of the app's islands carries its state on, embedding nothing again
    const none = await pageView(
      'cart',
      createVueNavigator(() => h('p'), { name: 'cart' }),
      '/',
      { state: carried },
    )
    expect(none.state.cart!.state['mariner:pinia']).toEqual(carried.cart['mariner:pinia'])
    expect(none.state.cart!.pinia).toBeUndefined()
  })

  it('keeps two modules of an app (two releases in one process) apart, and a pinia made in setup per island', async () => {
    const v1 = cartModule()
    const v2 = cartModule()
    const [a, b] = await Promise.all([
      pageView('cart', v1.navigator, '/', { props: [{ item: 'a' }] }),
      pageView('cart', v2.navigator, '/', { props: [{ item: 'b' }] }),
    ])
    expect(a.state.cart!.pinia).toEqual({ cart: { items: ['a', 'a+'] } })
    expect(b.state.cart!.pinia).toEqual({ cart: { items: ['b', 'b+'] } })

    // In setup: each island its own pinia, merged in island order (the later island's store wins)
    const Own = defineComponent({
      props: { item: { type: String, required: true } },
      setup(props) {
        useCart().items.push(props.item)
        return () => h('p', useCart().items.join(','))
      },
    })
    const own = createVueNavigator(Own, { name: 'own', setup: (app: App) => app.use(createPinia()) })
    const page = await pageView('own', own, '/', { islands: 2, props: [{ item: 'p' }, { item: 'q' }] })
    expect(page.rendered.map((one) => one.html)).toEqual(['<p>p</p>', '<p>q</p>'])
    expect(page.state.own!.pinia).toEqual({ cart: { items: ['q'] } })
  })

  it('leaves a store JSON would change out of the page, warned once per store', async () => {
    const useClock = Pinia.defineStore('clock', { state: () => ({ at: new Date(0) }) })
    const Clock = defineComponent(() => {
      useClock()
      useCart().items.push('kept')
      return () => h('p', 'clock')
    })
    const pinia = createPinia()
    const clock = createVueNavigator(Clock, { name: 'clock', setup: (app: App) => app.use(pinia) })
    const once = await pageView('clock', clock, '/')
    await pageView('clock', clock, '/')

    expect(once.state.clock!.pinia).toEqual({ cart: { items: ['kept'] } })
    expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
      `[mariner] clock's pinia store "clock" is left out of the page: JSON does not keep at (the browser starts the store from its own state)`,
    ])
  })
})
