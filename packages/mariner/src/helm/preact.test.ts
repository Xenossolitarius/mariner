// @vitest-environment jsdom
// The Preact binding with real Preact, mounted through `createPreactNavigator` (the mount's app in its context), on
// the Helm runtime `mariner-fe/helm` installs (jsdom: the History fallback). No `act`: Preact renders as in a page,
// and a navigation's `finished` is the test's wait (the commit waits for the components' layout effects)
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { Fragment, h, type ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { createPreactNavigator } from '../navigator/preact'
import { defineRoutes, forApp, inspect, setHelmBase } from './index'
import { type HelmLinkProps, HelmLink, useLeaveGuard, useHelmNavigate, useHelm } from './preact'
import type { Guard, HandleMatch, NavigateDetail, RouteMatch, Routes, RouteTable } from './types'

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

/** Mounts `Component` as app `name` and waits for its effects (subscriptions are layout effects) */
const mount = async (Component: () => ComponentChildren, name: string, target: Element = host()) => {
  const mounted = createPreactNavigator(Component, { name }).mount(target)
  await mounted.ready
  await tasks()
  return { element: target, mounted }
}

/** Renders the match of `routes`: `name id`, or nothing off its routes; counts its renders */
const page = <T extends RouteTable>(routes: Routes<T>, renders = { count: 0 }) =>
  function Page() {
    renders.count++
    const match = useHelm(routes) as { name: string; params: Record<string, string> } | null
    return match ? h('p', null, `${match.name} ${match.params.id ?? ''}`.trim()) : null
  }

beforeEach(() => {
  vi.stubGlobal('scrollTo', () => {})
})

afterEach(async () => {
  document.body.replaceChildren()
  history.replaceState(null, '', '/')
  setHelmBase('')
  await tasks()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useHelm (Preact)', () => {
  it("the app's match: the page renders its route, nothing off it; finished once Preact rendered it", async () => {
    const routes = defineRoutes({ list: '/p1', product: '/p1/:id' })
    const { element } = await mount(page(routes), 'p1')
    expect(element.textContent).toBe('')
    await forApp(null).navigate('/p1/7').finished
    expect(element.textContent).toBe('product 7')
    await forApp(null).navigate('/p1').finished
    expect(element.textContent).toBe('list')
  })

  it('renders again only when its match changes: not for another app, not for the same match', async () => {
    const renders = { count: 0 }
    const own = forApp('p2').defineRoutes({ product: '/p2/:id' })
    const other = forApp('p2b').defineRoutes({ page: '/p2b/:id' })
    await mount(page(own, renders), 'p2')
    await mount(page(other), 'p2b')
    await forApp(null).navigate('/p2/1').finished
    // Off its routes: one render (nothing), then none while the other app navigates
    await forApp(null).navigate('/p2b/1').finished
    const count = renders.count
    await forApp(null).navigate('/p2b/2').finished
    await forApp(null).navigate('/p2b/3').finished
    await tasks()
    expect(renders.count).toBe(count)
    await forApp(null).navigate('/p2/2').finished
    expect(renders.count).toBe(count + 1)
  })

  it("the app is live while mounted; a table defined unattributed becomes the mount's app's", async () => {
    const routes = defineRoutes({ product: '/p3/:id' })
    const { mounted } = await mount(page(routes), 'p3')
    expect(routes.app).toBe('p3')
    expect(inspect().tables()).toContainEqual({ app: 'p3', live: true, routes: { product: '/p3/:id' } })
    mounted.unmount()
    expect(inspect().tables()).toContainEqual({ app: 'p3', live: false, routes: { product: '/p3/:id' } })
  })
})

describe("useHelm('app:name') (Preact): any app's route by name", () => {
  it("another app's route: its params while the page is at it, null elsewhere; the commit waits for the render", async () => {
    const orders = forApp('pk1').defineRoutes({ list: '/pk1', order: '/pk1/:id' })
    await mount(page(orders), 'pk1')
    const seen: unknown[] = []
    const { element } = await mount(function Aside() {
      const match = useHelm<{ id: string }>('pk1:order')
      seen.push(match)
      return match ? h('aside', null, `about order ${match.params.id}`) : null
    }, 'pk1b')
    expect(element.textContent).toBe('')
    await forApp(null).navigate('/pk1/3').finished
    expect(element.textContent).toBe('about order 3')
    expect(seen.at(-1)).toEqual({ params: { id: '3' }, data: undefined })
    await forApp(null).navigate('/pk1').finished
    expect(element.textContent).toBe('')
  })

  it('select: renders again only when the selected result changes; nothing to wait for when it does not', async () => {
    const page2 = forApp('pk2p').defineRoutes({ any: '/pk2/:id' })
    forApp('pk2').defineRoutes({ order: '/pk2/:id' })
    await mount(page(page2), 'pk2p')
    const renders = { count: 0 }
    const { element, mounted } = await mount(function Badge() {
      renders.count++
      return h('span', null, useHelm('pk2:order', (order) => order !== null) ? 'open' : 'closed')
    }, 'pk2b')
    expect(element.textContent).toBe('closed')
    expect(inspect().tables()).toContainEqual({ app: 'pk2', live: false, routes: { order: '/pk2/:id' } })
    await forApp(null).navigate('/pk2/1').finished
    expect(element.textContent).toBe('open')
    const count = renders.count
    // Another order: the badge renders the same, so it does not render, and the commit does not wait for it
    const started = performance.now()
    await forApp(null).navigate('/pk2/2').finished
    expect(performance.now() - started).toBeLessThan(400)
    await tasks()
    expect(renders.count).toBe(count)
    mounted.unmount()
  })

  it("useHelm(routes, select): the app's own match, selected", async () => {
    const routes = defineRoutes({ list: '/pk3', item: '/pk3/:id' })
    const { element } = await mount(
      () =>
        h(
          'h2',
          null,
          useHelm(routes, (match) => match?.name ?? 'elsewhere'),
        ),
      'pk3',
    )
    expect(element.textContent).toBe('elsewhere')
    await forApp(null).navigate('/pk3/1').finished
    expect(element.textContent).toBe('item')
    expect(routes.app).toBe('pk3')
  })

  it('its types: the match, or the selection, typed by MarinerRoutes or the params given', () => {
    // Never called: the types are the test
    const types = () => {
      expectTypeOf(useHelm('typed:product')).toEqualTypeOf<HandleMatch<{ id: string }> | null>()
      expectTypeOf(useHelm('typed:product', (match) => match?.params.id)).toEqualTypeOf<string | undefined>()
      expectTypeOf(useHelm('undeclared:route')).toEqualTypeOf<HandleMatch | null>()
      expectTypeOf(useHelm<{ slug: string }>('undeclared:post')).toEqualTypeOf<HandleMatch<{ slug: string }> | null>()
      const routes = defineRoutes({ item: '/x/:id' })
      expectTypeOf(useHelm(routes)).toEqualTypeOf<RouteMatch<{ readonly item: '/x/:id' }, {}> | null>()
      expectTypeOf(useHelm(routes, (match) => match?.params.id)).toEqualTypeOf<string | undefined>()
    }
    expect(types).toBeTypeOf('function')
  })
})

describe('HelmLink (Preact)', () => {
  it("a plain <a href> (an anchor's props passed on): a route of its table, another app's, a URL", async () => {
    const routes = forApp('p4').defineRoutes({ product: '/p4/:id' })
    forApp('p4b').defineRoutes({ cart: '/p4b/cart' })
    const clicked = vi.fn()
    const Links = () =>
      h(
        Fragment,
        null,
        h(HelmLink<typeof routes.table, 'product'>, {
          to: 'product',
          routes,
          params: { id: 'a b' },
          class: 'link',
          onClick: clicked,
          children: 'product',
        }),
        h(HelmLink<{}, 'p4b:cart'>, { to: 'p4b:cart' }),
        h(HelmLink<{}, '/elsewhere?x=1'>, { to: '/elsewhere?x=1' }),
      )
    const island = document.createElement('mariner-island')
    island.setAttribute('name', 'p4')
    document.body.append(island)
    await mount(Links, 'p4', island)
    await mount(page(routes), 'p4')
    const anchors = [...island.querySelectorAll('a')]
    expect(anchors.map((anchor) => anchor.getAttribute('href'))).toEqual(['/p4/a%20b', '/p4b/cart', '/elsewhere?x=1'])
    expect(anchors[0].className).toBe('link')
    expect(anchors[0].textContent).toBe('product')
    const done = navigated()
    anchors[0].click()
    expect(await done).toMatchObject({ to: 'http://localhost:3000/p4/a%20b', app: 'p4', type: 'push' })
    expect(clicked).toHaveBeenCalledTimes(1)
  })

  it('with replace or state, the link starts the navigation: as its app, the state in the entry', async () => {
    const routes = forApp('p5').defineRoutes({ product: '/p5/:id' })
    const Links = () =>
      h(
        Fragment,
        null,
        h(HelmLink<typeof routes.table, 'product'>, { to: 'product', routes, params: { id: '1' }, replace: true }),
        h(HelmLink<typeof routes.table, 'product'>, {
          to: 'product',
          routes,
          params: { id: '2' },
          state: { from: 'list' },
        }),
      )
    const { element } = await mount(Links, 'p5')
    await mount(page(routes), 'p5')
    const length = history.length
    let done = navigated()
    element.querySelectorAll('a')[0].click()
    expect(await done).toMatchObject({ type: 'replace', app: 'p5' })
    expect(history.length).toBe(length)
    done = navigated()
    element.querySelectorAll('a')[1].click()
    expect(await done).toMatchObject({ type: 'push', app: 'p5' })
    expect(forApp('p5').state()).toEqual({ from: 'list' })
  })

  it('its props are typed by `to`', () => {
    type Table = { product: '/shop/:id'; home: '/shop' }
    expectTypeOf<HelmLinkProps<Table, 'product'>>().toMatchTypeOf<{ to: 'product'; params: { id: string } }>()
    expectTypeOf<HelmLinkProps<Table, 'home'>['params']>().toEqualTypeOf<{} | undefined>()
  })
})

describe('useHelmNavigate and useLeaveGuard (Preact)', () => {
  it('navigate as the app', async () => {
    let navigate!: ReturnType<typeof useHelmNavigate>
    const routes = defineRoutes({ product: '/p6/:id' })
    await mount(() => {
      navigate = useHelmNavigate()
      return null
    }, 'p6')
    await mount(page(routes), 'p6')
    const done = navigated()
    void navigate('/p6/1').finished
    expect(await done).toMatchObject({ app: 'p6', to: 'http://localhost:3000/p6/1' })
  })

  it("refuses a navigation leaving the app's page while mounted, with the guard of the last render", async () => {
    const routes = forApp('p7').defineRoutes({ product: '/p7/:id' })
    const first = vi.fn<Guard>(() => false)
    const second = vi.fn<Guard>(() => false)
    let swap!: () => void
    function Form() {
      const [guard, setGuard] = useState<{ fn: Guard }>({ fn: first })
      swap = () => setGuard({ fn: second })
      useLeaveGuard(guard.fn)
      return null
    }
    const { element } = await mount(page(routes), 'p7')
    await forApp(null).navigate('/p7/1').finished
    const form = await mount(Form, 'p7')
    await forApp(null).navigate('/p7/1?tab=2').finished
    expect(first).not.toHaveBeenCalled()
    await expect(forApp(null).navigate('/p7/2').committed).rejects.toThrow('was refused')
    expect(first).toHaveBeenCalledTimes(1)
    expect(element.textContent).toBe('product 1')
    swap()
    await tasks()
    await expect(forApp(null).navigate('/p7/3').committed).rejects.toThrow('was refused')
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).toHaveBeenCalledTimes(1)
    expect(inspect().log().at(-1)).toMatchObject({ status: 'refused', refusedBy: 'p7' })
    form.mounted.unmount()
    await forApp(null).navigate('/p7/2').finished
    expect(element.textContent).toBe('product 2')
  })
})

describe("an app's query keys (Preact)", () => {
  it('their values: shown before the commit ends, the app live while mounted; only its own keys', async () => {
    history.replaceState(null, '', '/pq1?page=2&other=1')
    setHelmBase('')
    const query = forApp('pq1').defineQuery({ page: Number, color: ['red', 'blue'] })
    const seen: unknown[] = []
    function View() {
      const values = useHelm(query)
      seen.push(values)
      return h('p', null, JSON.stringify(values))
    }
    const { element, mounted } = await mount(View, 'pq1')
    const shown = () => element.textContent
    expect(shown()).toBe('{"page":2}')
    await query.set({ page: 3, color: 'red' }).finished
    // No wait: the commit waited for the render
    expect(shown()).toBe('{"page":3,"color":"red"}')
    expect(location.search).toBe('?page=3&other=1&color=red')
    const before = seen.length
    expect(before).toBe(2)
    expect(inspect().log().at(-1)).toMatchObject({ app: 'pq1', status: 'committed' })
    mounted.unmount()
    // No longer live: the keys are the browser's (jsdom loads no page)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    void query.set({ page: 4 }).committed.catch(() => {})
    await tasks()
    expect(location.search).toBe('?page=3&other=1&color=red')
  })

  it('types: the values, or the selection', async () => {
    const query = forApp('pq2').defineQuery({ page: Number })
    function View() {
      expectTypeOf(useHelm(query)).toEqualTypeOf<{ readonly page?: number }>()
      const page = useHelm(query, ({ page = 1 }) => page)
      expectTypeOf(page).toEqualTypeOf<number>()
      return h('p', null, page)
    }
    const { element } = await mount(View, 'pq2')
    expect(element.textContent).toBe('1')
  })
})
