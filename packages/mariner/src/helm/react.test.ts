// @vitest-environment jsdom
// The React binding with real React, mounted through `createReactNavigator` (the app's name in its context), on the
// Helm runtime `mariner-fe/helm` installs (jsdom: the History fallback). No `act`: React renders as in a page, and
// a navigation's `finished` is the test's wait (the commit waits for the components' layout effects)
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createElement, Fragment, StrictMode, useState } from 'react'
import { createReactNavigator } from '../navigator/react'
import { defineRoutes, forApp, inspect, setHelmBase } from './index'
import { type HelmLinkProps, HelmLink, useLeaveGuard, useHelmNavigate, useHelm } from './react'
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

/** Mounts `Component` as app `name` and waits for React's first commit and its effects (subscriptions are effects) */
const mount = async (Component: () => React.ReactNode, name: string, target: Element = host()) => {
  const mounted = createReactNavigator(Component, { name }).mount(target)
  await mounted.ready
  await tasks()
  return { element: target, mounted }
}

/** Renders the match of `routes`: `name id`, or nothing off its routes; counts its renders */
const page = <T extends RouteTable>(routes: Routes<T>, renders = { count: 0 }) =>
  function Page() {
    renders.count++
    const match = useHelm(routes) as { name: string; params: Record<string, string> } | null
    return match ? createElement('p', null, `${match.name} ${match.params.id ?? ''}`.trim()) : null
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

describe('useHelm (React)', () => {
  it("the app's match: the page renders its route, nothing off it; finished once React committed it", async () => {
    const routes = defineRoutes({ list: '/r1', product: '/r1/:id' })
    const { element } = await mount(page(routes), 'r1')
    expect(element.textContent).toBe('')
    await forApp(null).navigate('/r1/7').finished
    expect(element.textContent).toBe('product 7')
    await forApp(null).navigate('/r1').finished
    expect(element.textContent).toBe('list')
  })

  it('renders again only when its match changes: not for another app, not for the same match', async () => {
    const renders = { count: 0 }
    const own = forApp('r2').defineRoutes({ product: '/r2/:id' })
    const other = forApp('r2b').defineRoutes({ page: '/r2b/:id' })
    await mount(page(own, renders), 'r2')
    await mount(page(other), 'r2b')
    await forApp(null).navigate('/r2/1').finished
    // Off its routes: one render (nothing), then none while the other app navigates
    await forApp(null).navigate('/r2b/1').finished
    const count = renders.count
    await forApp(null).navigate('/r2b/2').finished
    await forApp(null).navigate('/r2b/3').finished
    await tasks()
    expect(renders.count).toBe(count)
    await forApp(null).navigate('/r2/2').finished
    expect(renders.count).toBe(count + 1)
  })

  it("the app is live while mounted; a table defined unattributed becomes the mount's app's (StrictMode too)", async () => {
    const routes = defineRoutes({ product: '/r3/:id' })
    const Page = page(routes)
    const { mounted } = await mount(() => createElement(StrictMode, null, createElement(Page)), 'r3')
    expect(routes.app).toBe('r3')
    expect(inspect().tables()).toContainEqual({ app: 'r3', live: true, routes: { product: '/r3/:id' } })
    mounted.unmount()
    expect(inspect().tables()).toContainEqual({ app: 'r3', live: false, routes: { product: '/r3/:id' } })
  })
})

describe("useHelm('app:name') (React): any app's route by name", () => {
  it("another app's route: its params while the page is at it, null elsewhere; the commit waits for the render", async () => {
    const orders = forApp('rk1').defineRoutes({ list: '/rk1', order: '/rk1/:id' })
    await mount(page(orders), 'rk1')
    const seen: unknown[] = []
    const { element } = await mount(function Aside() {
      const match = useHelm<{ id: string }>('rk1:order')
      seen.push(match)
      return match ? createElement('aside', null, `about order ${match.params.id}`) : null
    }, 'rk1b')
    expect(element.textContent).toBe('')
    await forApp(null).navigate('/rk1/3').finished
    expect(element.textContent).toBe('about order 3')
    expect(seen.at(-1)).toEqual({ params: { id: '3' }, data: undefined })
    await forApp(null).navigate('/rk1').finished
    expect(element.textContent).toBe('')
  })

  it('select: renders again only when the selected result changes; nothing to wait for when it does not', async () => {
    const page2 = forApp('rk2p').defineRoutes({ any: '/rk2/:id' })
    forApp('rk2').defineRoutes({ order: '/rk2/:id' })
    await mount(page(page2), 'rk2p')
    const renders = { count: 0 }
    const { element, mounted } = await mount(function Badge() {
      renders.count++
      return createElement('span', null, useHelm('rk2:order', (order) => order !== null) ? 'open' : 'closed')
    }, 'rk2b')
    expect(element.textContent).toBe('closed')
    expect(inspect().tables()).toContainEqual({ app: 'rk2', live: false, routes: { order: '/rk2/:id' } })
    await forApp(null).navigate('/rk2/1').finished
    expect(element.textContent).toBe('open')
    const count = renders.count
    // Another order: the badge renders the same, so it does not render, and the commit does not wait for it
    const started = performance.now()
    await forApp(null).navigate('/rk2/2').finished
    expect(performance.now() - started).toBeLessThan(400)
    await tasks()
    expect(renders.count).toBe(count)
    mounted.unmount()
  })

  it("useHelm(routes, select): the app's own match, selected", async () => {
    const routes = defineRoutes({ list: '/rk3', item: '/rk3/:id' })
    const { element } = await mount(
      () =>
        createElement(
          'h2',
          null,
          useHelm(routes, (match) => match?.name ?? 'elsewhere'),
        ),
      'rk3',
    )
    expect(element.textContent).toBe('elsewhere')
    await forApp(null).navigate('/rk3/1').finished
    expect(element.textContent).toBe('item')
    expect(routes.app).toBe('rk3')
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

describe('HelmLink (React)', () => {
  it("a plain <a href> (an anchor's props passed on): a route of its table, another app's, a URL", async () => {
    const routes = forApp('r4').defineRoutes({ product: '/r4/:id' })
    forApp('r4b').defineRoutes({ cart: '/r4b/cart' })
    const clicked = vi.fn()
    const Links = () =>
      createElement(
        Fragment,
        null,
        createElement(HelmLink<typeof routes.table, 'product'>, {
          to: 'product',
          routes,
          params: { id: 'a b' },
          className: 'link',
          onClick: clicked,
          children: 'product',
        }),
        createElement(HelmLink, { to: 'r4b:cart' }),
        createElement(HelmLink, { to: '/elsewhere?x=1' }),
      )
    const island = document.createElement('mariner-island')
    island.setAttribute('name', 'r4')
    document.body.append(island)
    await mount(Links, 'r4', island)
    await mount(page(routes), 'r4')
    const anchors = [...island.querySelectorAll('a')]
    expect(anchors.map((anchor) => anchor.getAttribute('href'))).toEqual(['/r4/a%20b', '/r4b/cart', '/elsewhere?x=1'])
    expect(anchors[0].className).toBe('link')
    expect(anchors[0].textContent).toBe('product')
    const done = navigated()
    anchors[0].click()
    expect(await done).toMatchObject({ to: 'http://localhost:3000/r4/a%20b', app: 'r4', type: 'push' })
    expect(clicked).toHaveBeenCalledTimes(1)
  })

  it('with replace or state, the link starts the navigation: as its app, the state in the entry', async () => {
    const routes = forApp('r5').defineRoutes({ product: '/r5/:id' })
    const Links = () =>
      createElement(
        Fragment,
        null,
        createElement(HelmLink<typeof routes.table, 'product'>, {
          to: 'product',
          routes,
          params: { id: '1' },
          replace: true,
        }),
        createElement(HelmLink<typeof routes.table, 'product'>, {
          to: 'product',
          routes,
          params: { id: '2' },
          state: { from: 'list' },
        }),
      )
    const { element } = await mount(Links, 'r5')
    await mount(page(routes), 'r5')
    const length = history.length
    let done = navigated()
    element.querySelectorAll('a')[0].click()
    expect(await done).toMatchObject({ type: 'replace', app: 'r5' })
    expect(history.length).toBe(length)
    done = navigated()
    element.querySelectorAll('a')[1].click()
    expect(await done).toMatchObject({ type: 'push', app: 'r5' })
    expect(forApp('r5').state()).toEqual({ from: 'list' })
  })

  it('its props are typed by `to`', () => {
    type Table = { product: '/shop/:id'; home: '/shop' }
    expectTypeOf<HelmLinkProps<Table, 'product'>>().toMatchTypeOf<{ to: 'product'; params: { id: string } }>()
    expectTypeOf<HelmLinkProps<Table, 'home'>['params']>().toEqualTypeOf<{} | undefined>()
    expectTypeOf<HelmLinkProps<Table, 'product'>['className']>().toEqualTypeOf<string | undefined>()
  })
})

describe('useHelmNavigate and useLeaveGuard (React)', () => {
  it('navigate as the app', async () => {
    let navigate!: ReturnType<typeof useHelmNavigate>
    const routes = defineRoutes({ product: '/r6/:id' })
    await mount(() => {
      navigate = useHelmNavigate()
      return null
    }, 'r6')
    await mount(page(routes), 'r6')
    const done = navigated()
    void navigate('/r6/1').finished
    expect(await done).toMatchObject({ app: 'r6', to: 'http://localhost:3000/r6/1' })
  })

  it("refuses a navigation leaving the app's page while mounted, with the guard of the last render", async () => {
    const routes = forApp('r7').defineRoutes({ product: '/r7/:id' })
    const first = vi.fn<Guard>(() => false)
    const second = vi.fn<Guard>(() => false)
    let swap!: () => void
    function Form() {
      const [guard, setGuard] = useState<{ fn: Guard }>({ fn: first })
      swap = () => setGuard({ fn: second })
      useLeaveGuard(guard.fn)
      return null
    }
    const { element } = await mount(page(routes), 'r7')
    await forApp(null).navigate('/r7/1').finished
    const form = await mount(Form, 'r7')
    await forApp(null).navigate('/r7/1?tab=2').finished
    expect(first).not.toHaveBeenCalled()
    await expect(forApp(null).navigate('/r7/2').committed).rejects.toThrow('was refused')
    expect(first).toHaveBeenCalledTimes(1)
    expect(element.textContent).toBe('product 1')
    swap()
    await tasks()
    await expect(forApp(null).navigate('/r7/3').committed).rejects.toThrow('was refused')
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).toHaveBeenCalledTimes(1)
    expect(inspect().log().at(-1)).toMatchObject({ status: 'refused', refusedBy: 'r7' })
    form.mounted.unmount()
    await forApp(null).navigate('/r7/2').finished
    expect(element.textContent).toBe('product 2')
  })
})

describe("an app's query keys (React)", () => {
  it('their values: shown before the commit ends, the app live while mounted; only its own keys', async () => {
    history.replaceState(null, '', '/rq1?page=2&other=1')
    setHelmBase('')
    const query = forApp('rq1').defineQuery({ page: Number, color: ['red', 'blue'] })
    const seen: unknown[] = []
    function View() {
      const values = useHelm(query)
      seen.push(values)
      return createElement('p', null, JSON.stringify(values))
    }
    const { element, mounted } = await mount(View, 'rq1')
    const shown = () => element.textContent
    expect(shown()).toBe('{"page":2}')
    await query.set({ page: 3, color: 'red' }).finished
    // No wait: the commit waited for the render
    expect(shown()).toBe('{"page":3,"color":"red"}')
    expect(location.search).toBe('?page=3&other=1&color=red')
    const before = seen.length
    expect(before).toBe(2)
    expect(inspect().log().at(-1)).toMatchObject({ app: 'rq1', status: 'committed' })
    mounted.unmount()
    // No longer live: the keys are the browser's (jsdom loads no page)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    void query.set({ page: 4 }).committed.catch(() => {})
    await tasks()
    expect(location.search).toBe('?page=3&other=1&color=red')
  })

  it('types: the values, or the selection', async () => {
    const query = forApp('rq2').defineQuery({ page: Number })
    function View() {
      expectTypeOf(useHelm(query)).toEqualTypeOf<{ readonly page?: number }>()
      const page = useHelm(query, ({ page = 1 }) => page)
      expectTypeOf(page).toEqualTypeOf<number>()
      return createElement('p', null, page)
    }
    const { element } = await mount(View, 'rq2')
    expect(element.textContent).toBe('1')
  })
})
