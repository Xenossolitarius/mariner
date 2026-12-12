// @vitest-environment jsdom
// The Vue binding with real Vue, mounted through `createVueNavigator` (the app's name provided as the adapter does),
// on the Helm runtime `mariner-fe/helm` installs (jsdom: the History fallback; the Navigation API: runtime.test.ts)
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { type ComputedRef, defineComponent, h, nextTick } from 'vue'
import { createVueNavigator } from '../navigator/vue'
import { defineRoutes, forApp, inspect, setHelmBase } from './index'
import type { HandleMatch, NavigateDetail, RouteMatch, Routes, RouteTable } from './types'
import { type HelmLinkProps, HelmLink, useLeaveGuard, useHelmNavigate, useHelm } from './vue'

const host = () => {
  const element = document.createElement('div')
  document.body.append(element)
  return element
}

const navigated = () =>
  new Promise<NavigateDetail>((resolve) =>
    document.addEventListener('mariner-helm:navigate', (event) => resolve(event.detail), { once: true }),
  )

const tasks = async (count = 3) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

/** Renders the match of `routes`: `name id`, or nothing off its routes */
const Page = <T extends RouteTable>(routes: Routes<T>, renders?: { count: number }) =>
  defineComponent({
    setup() {
      const match = useHelm(routes)
      return () => {
        if (renders) renders.count++
        const current = match.value as { name: string; params: Record<string, string> } | null
        return current ? h('p', `${current.name} ${current.params.id ?? ''}`.trim()) : null
      }
    },
  })

beforeEach(() => {
  vi.stubGlobal('scrollTo', () => {})
})

afterEach(async () => {
  document.body.replaceChildren()
  // Back to `/` (the route follows the URL as the base is set again)
  history.replaceState(null, '', '/')
  setHelmBase('')
  await tasks()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useHelm (Vue)', () => {
  it("a ref of the app's match: the page renders its route, nothing off it; finished once Vue rendered", async () => {
    const routes = defineRoutes({ list: '/v1', product: '/v1/:id' })
    const element = host()
    createVueNavigator(Page(routes), { name: 'v1' }).mount(element)
    expect(element.textContent).toBe('')
    await forApp(null).navigate('/v1/7').finished
    // No nextTick: the commit waited for the render
    expect(element.textContent).toBe('product 7')
    await forApp(null).navigate('/v1').finished
    expect(element.textContent).toBe('list')
  })

  it("the app is live while the component is: its table is the mount's app's, adopted when defined unattributed", async () => {
    const routes = defineRoutes({ product: '/v2/:id' })
    expect(routes.app).toBeNull()
    const mounted = createVueNavigator(Page(routes), { name: 'v2' }).mount(host())
    expect(routes.app).toBe('v2')
    expect(inspect().tables()).toContainEqual({ app: 'v2', live: true, routes: { product: '/v2/:id' } })
    mounted.unmount()
    expect(inspect().tables()).toContainEqual({ app: 'v2', live: false, routes: { product: '/v2/:id' } })
  })

  it('a match unchanged renders nothing again: another app navigating, or the same route again', async () => {
    const renders = { count: 0 }
    const own = forApp('v3').defineRoutes({ product: '/v3/:id' })
    const other = forApp('v3b').defineRoutes({ page: '/v3b/:id' })
    createVueNavigator(Page(own, renders), { name: 'v3' }).mount(host())
    createVueNavigator(Page(other), { name: 'v3b' }).mount(host())
    await forApp(null).navigate('/v3/1').finished
    // Off its routes: one render (nothing), then none while the other app navigates
    await forApp(null).navigate('/v3b/1').finished
    const count = renders.count
    await forApp(null).navigate('/v3b/2').finished
    await forApp(null).navigate('/v3b/3').finished
    await nextTick()
    expect(renders.count).toBe(count)
    await forApp(null).navigate('/v3/2').finished
    expect(renders.count).toBe(count + 1)
  })
})

describe("useHelm('app:name') (Vue): any app's route by name", () => {
  it("another app's route as a ref: its params while the page is at it, null elsewhere; the commit waits for the render", async () => {
    const orders = forApp('vk1').defineRoutes({ list: '/vk1', order: '/vk1/:id' })
    createVueNavigator(Page(orders), { name: 'vk1' }).mount(host())
    let match!: ComputedRef<HandleMatch<{ id: string }> | null>
    const Aside = defineComponent(() => {
      match = useHelm<{ id: string }>('vk1:order')
      return () => (match.value ? h('aside', `about order ${match.value.params.id}`) : null)
    })
    const element = host()
    createVueNavigator(Aside, { name: 'vk1b' }).mount(element)
    expect(element.textContent).toBe('')
    await forApp(null).navigate('/vk1/3').finished
    // No nextTick: the commit waited for this component's render too
    expect(element.textContent).toBe('about order 3')
    expect(match.value).toEqual({ params: { id: '3' }, data: undefined })
    await forApp(null).navigate('/vk1').finished
    expect(element.textContent).toBe('')
    expect(match.value).toBeNull()
  })

  it('select: what the component uses of it, rendered again only when that changes; it never makes the app live', async () => {
    forApp('vk2').defineRoutes({ order: '/vk2/:id' })
    const page = forApp('vk2p').defineRoutes({ any: '/vk2/:id' })
    createVueNavigator(Page(page), { name: 'vk2p' }).mount(host())
    const renders = { count: 0 }
    const Badge = defineComponent(() => {
      const open = useHelm('vk2:order', (order) => order !== null)
      return () => {
        renders.count++
        return h('span', open.value ? 'open' : 'closed')
      }
    })
    const element = host()
    const mounted = createVueNavigator(Badge, { name: 'vk2b' }).mount(element)
    expect(element.textContent).toBe('closed')
    // A subscription to another app's route: vk2 stays not live
    expect(inspect().tables()).toContainEqual({ app: 'vk2', live: false, routes: { order: '/vk2/:id' } })
    await forApp(null).navigate('/vk2/1').finished
    expect(element.textContent).toBe('open')
    const count = renders.count
    await forApp(null).navigate('/vk2/2').finished
    await nextTick()
    expect(renders.count).toBe(count)
    mounted.unmount()
    await forApp(null).navigate('/vk2/3').finished
    expect(renders.count).toBe(count)
  })

  it('useHelm(routes, select): the app’s own match, selected', async () => {
    const routes = defineRoutes({ list: '/vk3', item: '/vk3/:id' })
    let name!: ComputedRef<string>
    const Title = defineComponent(() => {
      name = useHelm(routes, (match) => match?.name ?? 'elsewhere')
      return () => h('h2', name.value)
    })
    const element = host()
    createVueNavigator(Title, { name: 'vk3' }).mount(element)
    expect(element.textContent).toBe('elsewhere')
    await forApp(null).navigate('/vk3/1').finished
    expect(element.textContent).toBe('item')
    expect(routes.app).toBe('vk3')
  })

  it('its types: a read-only ComputedRef, typed by MarinerRoutes or the params given', () => {
    // Never called: the types are the test
    const types = () => {
      expectTypeOf(useHelm('typed:product')).toEqualTypeOf<ComputedRef<HandleMatch<{ id: string }> | null>>()
      expectTypeOf(useHelm('typed:product', (match) => match?.params.id)).toEqualTypeOf<
        ComputedRef<string | undefined>
      >()
      expectTypeOf(useHelm('undeclared:route')).toEqualTypeOf<ComputedRef<HandleMatch | null>>()
      expectTypeOf(useHelm<{ slug: string }>('undeclared:post')).toEqualTypeOf<
        ComputedRef<HandleMatch<{ slug: string }> | null>
      >()
      const routes = defineRoutes({ item: '/x/:id' })
      expectTypeOf(useHelm(routes)).toEqualTypeOf<ComputedRef<RouteMatch<{ readonly item: '/x/:id' }, {}> | null>>()
      expectTypeOf(useHelm(routes, (match) => match?.params.id)).toEqualTypeOf<ComputedRef<string | undefined>>()
      // @ts-expect-error read-only
      useHelm('typed:product').value = null
    }
    expect(types).toBeTypeOf('function')
  })
})

describe('HelmLink (Vue)', () => {
  it("a plain <a href>: a route of its table with params, another app's route, a URL; Helm handles its click", async () => {
    const routes = forApp('v4').defineRoutes({ product: '/v4/:id' })
    forApp('v4b').defineRoutes({ cart: '/v4b/cart' })
    const Links = defineComponent(() => () => [
      h(HelmLink, { to: 'product', routes, params: { id: 'a b' } }, () => 'product'),
      h(HelmLink, { to: 'v4b:cart' }, () => 'cart'),
      h(HelmLink, { to: '/elsewhere?x=1' }, () => 'elsewhere'),
    ])
    // In an island: the navigation is the island's app's
    const island = document.createElement('mariner-island')
    island.setAttribute('name', 'v4')
    document.body.append(island)
    createVueNavigator(Links, { name: 'v4' }).mount(island)
    createVueNavigator(Page(routes), { name: 'v4' }).mount(host())
    const anchors = [...island.querySelectorAll('a')]
    expect(anchors.map((anchor) => anchor.getAttribute('href'))).toEqual(['/v4/a%20b', '/v4b/cart', '/elsewhere?x=1'])
    expect(anchors[0].textContent).toBe('product')
    const done = navigated()
    anchors[0].click()
    expect(await done).toMatchObject({ to: 'http://localhost:3000/v4/a%20b', app: 'v4', type: 'push' })
  })

  it('with replace or state, the link starts the navigation: as its app, the state in the entry', async () => {
    const routes = forApp('v5').defineRoutes({ product: '/v5/:id' })
    const Links = defineComponent(() => () => [
      h(HelmLink, { to: 'product', routes, params: { id: '1' }, replace: true }),
      h(HelmLink, { to: 'product', routes, params: { id: '2' }, state: { from: 'list' } }),
    ])
    const element = host()
    createVueNavigator(Links, { name: 'v5' }).mount(element)
    createVueNavigator(Page(routes), { name: 'v5' }).mount(host())
    const length = history.length
    let done = navigated()
    element.querySelectorAll('a')[0].click()
    expect(await done).toMatchObject({ type: 'replace', app: 'v5' })
    expect(history.length).toBe(length)
    done = navigated()
    element.querySelectorAll('a')[1].click()
    expect(await done).toMatchObject({ type: 'push', app: 'v5' })
    expect(forApp('v5').state()).toEqual({ from: 'list' })
  })

  it("its props are typed by `to`: a table's route takes its params", () => {
    type Table = { product: '/shop/:id'; home: '/shop' }
    expectTypeOf<HelmLinkProps<Table, 'product'>>().toMatchTypeOf<{ to: 'product'; params: { id: string } }>()
    expectTypeOf<HelmLinkProps<Table, 'home'>['params']>().toEqualTypeOf<{} | undefined>()
  })
})

describe('useHelmNavigate and useLeaveGuard (Vue)', () => {
  it('navigate as the app', async () => {
    let navigate!: ReturnType<typeof useHelmNavigate>
    const routes = defineRoutes({ product: '/v6/:id' })
    const Nav = defineComponent(() => {
      navigate = useHelmNavigate()
      return () => null
    })
    createVueNavigator(Nav, { name: 'v6' }).mount(host())
    createVueNavigator(Page(routes), { name: 'v6' }).mount(host())
    const done = navigated()
    void navigate('/v6/1').finished
    expect(await done).toMatchObject({ app: 'v6', to: 'http://localhost:3000/v6/1' })
  })

  it("refuses a navigation that leaves the app's page while the component lives; not one that stays", async () => {
    const routes = forApp('v7').defineRoutes({ product: '/v7/:id' })
    const guard = vi.fn(() => false)
    const Form = defineComponent(() => {
      useLeaveGuard(guard)
      return () => null
    })
    const element = host()
    createVueNavigator(Page(routes), { name: 'v7' }).mount(element)
    await forApp(null).navigate('/v7/1').finished
    const form = createVueNavigator(Form, { name: 'v7' }).mount(host())
    // The search alone: the same page
    await forApp(null).navigate('/v7/1?tab=2').finished
    expect(guard).not.toHaveBeenCalled()
    await expect(forApp(null).navigate('/v7/2').committed).rejects.toThrow('was refused')
    expect(guard).toHaveBeenCalledTimes(1)
    expect(element.textContent).toBe('product 1')
    expect(inspect().log().at(-1)).toMatchObject({ status: 'refused', refusedBy: 'v7' })
    form.unmount()
    await forApp(null).navigate('/v7/2').finished
    expect(element.textContent).toBe('product 2')
  })
})

describe("an app's query keys (Vue)", () => {
  it('their values: shown before the commit ends, the app live while mounted; only its own keys', async () => {
    history.replaceState(null, '', '/vq1?page=2&other=1')
    setHelmBase('')
    const query = forApp('vq1').defineQuery({ page: Number, color: ['red', 'blue'] })
    const seen: unknown[] = []
    const element = host()
    const View = defineComponent(() => {
      const values = useHelm(query)
      return () => {
        seen.push(values.value)
        return h('p', JSON.stringify(values.value))
      }
    })
    const mounted = createVueNavigator(View, { name: 'vq1' }).mount(element)
    const shown = () => element.textContent
    expect(shown()).toBe('{"page":2}')
    await query.set({ page: 3, color: 'red' }).finished
    // No wait: the commit waited for the render
    expect(shown()).toBe('{"page":3,"color":"red"}')
    expect(location.search).toBe('?page=3&other=1&color=red')
    const before = seen.length
    expect(before).toBe(2)
    expect(inspect().log().at(-1)).toMatchObject({ app: 'vq1', status: 'committed' })
    mounted.unmount()
    // No longer live: the keys are the browser's (jsdom loads no page)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    void query.set({ page: 4 }).committed.catch(() => {})
    await tasks()
    expect(location.search).toBe('?page=3&other=1&color=red')
  })

  it('types: the values, or the selection', () => {
    const query = forApp('vq2').defineQuery({ page: Number })
    const View = defineComponent(() => {
      expectTypeOf(useHelm(query)).toEqualTypeOf<ComputedRef<{ readonly page?: number }>>()
      const page = useHelm(query, ({ page = 1 }) => page)
      expectTypeOf(page).toEqualTypeOf<ComputedRef<number>>()
      return () => h('p', page.value)
    })
    const element = host()
    createVueNavigator(View, { name: 'vq2' }).mount(element)
    expect(element.textContent).toBe('1')
  })
})
