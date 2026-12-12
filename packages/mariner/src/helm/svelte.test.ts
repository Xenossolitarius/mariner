// @vitest-environment jsdom
// The Svelte bindings with real Svelte, mounted through `createSvelteNavigator` (the mount's app in its context), on
// the Helm runtime `mariner-fe/helm` installs (jsdom: the History fallback). A component that uses them is a `.svelte`
// file: `svelte-fixtures/HelmView.svelte` (for the server too: `?server`, vitest.config.ts)
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { flushSync } from 'svelte'
import { createSvelteNavigator } from '../navigator/svelte'
import { createSvelteNavigator as createServerNavigator } from '../navigator/svelte-server'
import { defineRoutes, forApp, inspect, setHelmBase } from './index'
import { type HelmLinkProps, type HelmValue, useHelm } from './svelte'
import type { Guard, HandleMatch, Navigate, NavigateDetail } from './types'
import HelmView from './svelte-fixtures/HelmView.svelte'
import ServerHelmView from './svelte-fixtures/HelmView.svelte?server'

const host = (html = '') => {
  const element = document.createElement('div')
  element.innerHTML = html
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

/** Mounts HelmView as app `name` with `props` */
const mount = (name: string, props: Record<string, unknown>, target: Element = host()) => {
  const mounted = createSvelteNavigator(HelmView, { name }).mount(target, props)
  return { element: target, mounted }
}

/** A table's match as `name id` (nothing off its routes) */
const named = (match: { name: string; params: Record<string, string> } | null) =>
  match ? `${match.name} ${match.params.id ?? ''}`.trim() : ''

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

describe('useHelm (Svelte)', () => {
  it("the app's match: the page shows its route, nothing off it; finished once Svelte updated it", async () => {
    const routes = defineRoutes({ list: '/s1', product: '/s1/:id' })
    const { element } = mount('s1', { source: routes, format: named })
    expect(element.textContent).toBe('')
    await forApp(null).navigate('/s1/7').finished
    expect(element.textContent).toBe('product 7')
    await forApp(null).navigate('/s1').finished
    expect(element.textContent).toBe('list')
  })

  it("the app is live while mounted; a table defined unattributed becomes the mount's app's", async () => {
    const routes = defineRoutes({ product: '/s3/:id' })
    const { mounted } = mount('s3', { source: routes, format: named })
    expect(routes.app).toBe('s3')
    expect(inspect().tables()).toContainEqual({ app: 's3', live: true, routes: { product: '/s3/:id' } })
    mounted.unmount()
    expect(inspect().tables()).toContainEqual({ app: 's3', live: false, routes: { product: '/s3/:id' } })
  })

  it("another app's route by name: its params while the page is at it, null elsewhere; the commit waits", async () => {
    const orders = forApp('sk1').defineRoutes({ list: '/sk1', order: '/sk1/:id' })
    mount('sk1', { source: orders, format: named })
    const seen: unknown[] = []
    const { element } = mount('sk1b', {
      source: 'sk1:order',
      seen,
      format: (match: HandleMatch | null) => (match ? `about order ${match.params.id}` : ''),
    })
    expect(element.textContent).toBe('')
    await forApp(null).navigate('/sk1/3').finished
    expect(element.textContent).toBe('about order 3')
    expect(seen.at(-1)).toEqual({ params: { id: '3' }, data: undefined })
    await forApp(null).navigate('/sk1').finished
    expect(element.textContent).toBe('')
  })

  it('select: shows the selection, updated only when it changes; nothing to wait for when it does not', async () => {
    const page = forApp('sk2p').defineRoutes({ any: '/sk2/:id' })
    forApp('sk2').defineRoutes({ order: '/sk2/:id' })
    mount('sk2p', { source: page, format: named })
    const seen: unknown[] = []
    const { element } = mount('sk2b', {
      source: 'sk2:order',
      select: (order: unknown) => order !== null,
      format: (open: boolean) => (open ? 'open' : 'closed'),
      seen,
    })
    expect(element.textContent).toBe('closed')
    await forApp(null).navigate('/sk2/1').finished
    expect(element.textContent).toBe('open')
    // Another order: the badge shows the same, so nothing updates, and the commit does not wait for it
    const started = performance.now()
    await forApp(null).navigate('/sk2/2').finished
    expect(performance.now() - started).toBeLessThan(400)
    await tasks()
    expect(seen).toEqual([false, true])
  })

  it('on the server: the match the render sees, subscribing to nothing', async () => {
    mount('ss1', { source: forApp('ss1').defineRoutes({ topic: '/ss1/:id' }), format: named })
    await forApp(null).navigate('/ss1/4').finished
    const { html } = await createServerNavigator(ServerHelmView, { name: 'ss1b' }).render!({
      source: 'ss1:topic',
      format: (match: HandleMatch | null) => `topic ${match?.params.id}`,
    })
    expect(html).toContain('<p>topic 4</p>')
  })

  it("hydrating, another app's route is its match without that app's data (as its render saw it), then the page's", async () => {
    const help = forApp('sh-help').defineRoutes({ topic: '/sh/:id' }, { load: { topic: () => ({ title: 'Ropes' }) } })
    mount('sh-help', { source: help, format: named })
    await forApp(null).navigate('/sh/7').finished
    const { html } = await createServerNavigator(ServerHelmView, { name: 'sh-aside' }).render!({
      source: 'sh-help:topic',
      format: () => 'aside',
    })

    const element = host(html)
    const paragraph = element.querySelector('p')
    const seen: unknown[] = []
    createSvelteNavigator(HelmView, { name: 'sh-aside' }).hydrate!(element, {
      source: 'sh-help:topic',
      format: () => 'aside',
      seen,
    })
    flushSync()
    expect(seen).toEqual([
      { params: { id: '7' }, data: undefined },
      { params: { id: '7' }, data: { title: 'Ropes' } },
    ])
    expect(element.querySelector('p')).toBe(paragraph)
  })

  it('its types: the match, or the selection, typed by MarinerRoutes or the params given', () => {
    // Never called: the types are the test
    const types = () => {
      expectTypeOf(useHelm('undeclared:route')).toEqualTypeOf<HelmValue<HandleMatch | null>>()
      expectTypeOf(useHelm<{ slug: string }>('undeclared:post')).toEqualTypeOf<
        HelmValue<HandleMatch<{ slug: string }> | null>
      >()
      const routes = defineRoutes({ item: '/x/:id' })
      expectTypeOf(useHelm(routes, (match) => match?.params.id)).toEqualTypeOf<HelmValue<string | undefined>>()
    }
    expect(types).toBeTypeOf('function')
  })
})

describe('HelmLink (Svelte)', () => {
  it("a plain <a href> (an anchor's props passed on): a route of its table, another app's, a URL", async () => {
    const routes = forApp('s4').defineRoutes({ product: '/s4/:id' })
    forApp('s4b').defineRoutes({ cart: '/s4b/cart' })
    const clicked = vi.fn()
    const island = document.createElement('mariner-island')
    island.setAttribute('name', 's4')
    document.body.append(island)
    mount(
      's4',
      {
        links: [
          { to: 'product', routes, params: { id: 'a b' }, class: 'link', onclick: clicked, text: 'product' },
          { to: 's4b:cart', text: 'cart' },
          { to: '/elsewhere?x=1', text: 'away' },
        ],
      },
      island,
    )
    mount('s4', { source: routes, format: named })
    const anchors = [...island.querySelectorAll('a')]
    expect(anchors.map((anchor) => anchor.getAttribute('href'))).toEqual(['/s4/a%20b', '/s4b/cart', '/elsewhere?x=1'])
    expect(anchors[0].className).toBe('link')
    expect(anchors[0].textContent).toBe('product')
    const done = navigated()
    anchors[0].click()
    expect(await done).toMatchObject({ to: 'http://localhost:3000/s4/a%20b', app: 's4', type: 'push' })
    expect(clicked).toHaveBeenCalledTimes(1)
  })

  it('with replace or state, the link starts the navigation: as its app, the state in the entry', async () => {
    const routes = forApp('s5').defineRoutes({ product: '/s5/:id' })
    const { element } = mount('s5', {
      links: [
        { to: 'product', routes, params: { id: '1' }, replace: true, text: 'one' },
        { to: 'product', routes, params: { id: '2' }, state: { from: 'list' }, text: 'two' },
      ],
    })
    mount('s5', { source: routes, format: named })
    const length = history.length
    let done = navigated()
    element.querySelectorAll('a')[0].click()
    expect(await done).toMatchObject({ type: 'replace', app: 's5' })
    expect(history.length).toBe(length)
    done = navigated()
    element.querySelectorAll('a')[1].click()
    expect(await done).toMatchObject({ type: 'push', app: 's5' })
    expect(forApp('s5').state()).toEqual({ from: 'list' })
  })

  it('its props are typed by `to`', () => {
    type Table = { product: '/shop/:id'; home: '/shop' }
    expectTypeOf<HelmLinkProps<Table, 'product'>>().toMatchTypeOf<{ to: 'product'; params: { id: string } }>()
    expectTypeOf<HelmLinkProps<Table, 'home'>['params']>().toEqualTypeOf<{} | undefined>()
  })
})

describe('useHelmNavigate and useLeaveGuard (Svelte)', () => {
  it('navigate as the app', async () => {
    let navigate!: Navigate
    const routes = defineRoutes({ product: '/s6/:id' })
    mount('s6', { navigator: (given: Navigate) => (navigate = given) })
    mount('s6', { source: routes, format: named })
    const done = navigated()
    void navigate('/s6/1').finished
    expect(await done).toMatchObject({ app: 's6', to: 'http://localhost:3000/s6/1' })
  })

  it("refuses a navigation leaving the app's page while mounted", async () => {
    const routes = forApp('s7').defineRoutes({ product: '/s7/:id' })
    const guard = vi.fn<Guard>(() => false)
    const { element } = mount('s7', { source: routes, format: named })
    await forApp(null).navigate('/s7/1').finished
    const form = mount('s7', { guard })
    await forApp(null).navigate('/s7/1?tab=2').finished
    expect(guard).not.toHaveBeenCalled()
    await expect(forApp(null).navigate('/s7/2').committed).rejects.toThrow('was refused')
    expect(guard).toHaveBeenCalledTimes(1)
    expect(element.textContent).toBe('product 1')
    expect(inspect().log().at(-1)).toMatchObject({ status: 'refused', refusedBy: 's7' })
    form.mounted.unmount()
    await forApp(null).navigate('/s7/2').finished
    expect(element.textContent).toBe('product 2')
  })
})

describe("an app's query keys (Svelte)", () => {
  it('their values: shown before the commit ends, the app live while mounted; only its own keys', async () => {
    history.replaceState(null, '', '/sq1?page=2&other=1')
    setHelmBase('')
    const query = forApp('sq1').defineQuery({ page: Number, color: ['red', 'blue'] })
    const seen: unknown[] = []
    const format = (values: unknown) => {
      seen.push(values)
      return JSON.stringify(values)
    }
    const { element, mounted } = mount('sq1', { source: query, format })
    const shown = () => element.textContent
    await tasks()
    expect(shown()).toBe('{"page":2}')
    await query.set({ page: 3, color: 'red' }).finished
    // No wait: the commit waited for the render
    expect(shown()).toBe('{"page":3,"color":"red"}')
    expect(location.search).toBe('?page=3&other=1&color=red')
    const before = seen.length
    expect(before).toBe(2)
    expect(inspect().log().at(-1)).toMatchObject({ app: 'sq1', status: 'committed' })
    mounted.unmount()
    // No longer live: the keys are the browser's (jsdom loads no page)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    void query.set({ page: 4 }).committed.catch(() => {})
    await tasks()
    expect(location.search).toBe('?page=3&other=1&color=red')
  })

  it('types: the values, or the selection', () => {
    const query = forApp('sq2').defineQuery({ page: Number })
    const types = () => {
      expectTypeOf(useHelm(query)).toEqualTypeOf<HelmValue<{ readonly page?: number }>>()
      expectTypeOf(useHelm(query, ({ page = 1 }) => page)).toEqualTypeOf<HelmValue<number>>()
    }
    expect(types).toBeTypeOf('function')
  })
})
