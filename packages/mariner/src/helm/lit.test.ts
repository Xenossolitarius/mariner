// @vitest-environment jsdom
// The Lit bindings with real Lit 3 (its browser build), mounted through `createLitNavigator` (the mount on the root
// element), on the Helm runtime `mariner-fe/helm` installs (jsdom: the History fallback). Each test's element is a
// class of its own: a controller is made with its element
import { createLitNavigator } from '../navigator/lit'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { html, LitElement } from 'lit'
import { RouteReader } from '../navigator/lit-fixtures/components'
import { deepQuery, serverDom } from '../navigator/lit-fixtures/dom'
import { ROUTE_HTML } from '../navigator/lit-fixtures/server-html'
import { defineRoutes, forApp, inspect, setHelmBase } from './index'
import { type HelmLinkOptions, type HelmValue, helmLink, useHelm, useHelmNavigate, useLeaveGuard } from './lit'
import type { Guard, HandleMatch, Navigate, NavigateDetail } from './types'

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

/** A table's match as `name id` (nothing off its routes) */
const named = (match: unknown) => {
  const found = match as { name: string; params: Record<string, string> } | null
  return found ? `${found.name} ${found.params.id ?? ''}`.trim() : ''
}

/** An element showing `source`'s match through `format` in a paragraph, each value it rendered in `seen` */
const viewOf = (source: string | object, format: (match: unknown) => string = named, seen: unknown[] = []) =>
  class View extends LitElement {
    readonly #match = useHelm(this, source as string)

    protected override render() {
      seen.push(this.#match.value)
      return html`<p>${format(this.#match.value)}</p>`
    }
  }

/** Mounts `component` as app `name` */
const mount = async (name: string, component: typeof LitElement, target: Element = host()) => {
  const mounted = createLitNavigator(component, { name }).mount(target)
  await mounted.ready
  return { element: target, mounted }
}

const text = (element: Element) => deepQuery(element, 'p')?.textContent ?? ''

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

describe('useHelm (Lit)', () => {
  it("the app's match: the page shows its route, nothing off it; finished once Lit updated", async () => {
    const routes = defineRoutes({ list: '/l1', product: '/l1/:id' })
    const { element } = await mount('l1', viewOf(routes))
    expect(text(element)).toBe('')
    await forApp(null).navigate('/l1/7').finished
    expect(text(element)).toBe('product 7')
    await forApp(null).navigate('/l1').finished
    expect(text(element)).toBe('list')
  })

  it("the app is live while mounted; a table defined unattributed becomes the mount's app's", async () => {
    const routes = defineRoutes({ home: '/l2' })
    const { mounted } = await mount('l2', viewOf(routes))
    expect(routes.app).toBe('l2')
    expect(inspect().tables()).toContainEqual(expect.objectContaining({ app: 'l2', live: true }))
    mounted.unmount()
    expect(inspect().tables()).toContainEqual(expect.objectContaining({ app: 'l2', live: false }))
  })

  it("another app's route by name: its params while the page is at it, null elsewhere; the commit waits", async () => {
    const help = forApp('l3-help').defineRoutes({ topic: '/l3/:id' })
    await mount('l3-help', viewOf(help))
    const { element } = await mount(
      'l3-aside',
      viewOf('l3-help:topic', (match) =>
        (match as HandleMatch | null) ? `aside ${(match as HandleMatch).params.id}` : 'none',
      ),
    )
    expect(text(element)).toBe('none')
    const done = navigated()
    void forApp(null).navigate('/l3/4')
    await done
    // Rendered by the time the navigation event is out: the commit waited for the element's update
    expect(text(element)).toBe('aside 4')
  })

  it('select: shows the selection, updating only when it changes', async () => {
    const routes = forApp('l4').defineRoutes({ item: '/l4/:id' })
    const seen: unknown[] = []
    class Selecting extends LitElement {
      readonly #id = useHelm(this, routes, (match) => (match ? Number(match.params.id) % 2 : -1))
      protected override render() {
        seen.push(this.#id.value)
        return html`<p>${this.#id.value}</p>`
      }
    }
    const { element } = await mount('l4', Selecting)
    await forApp(null).navigate('/l4/1').finished
    await forApp(null).navigate('/l4/3').finished
    expect(text(element)).toBe('1')
    expect(seen).toEqual([-1, 1])
  })

  it("hydrating, another app's route is its match without that app's data (as its render saw it), then the page's", async () => {
    const help = forApp('help').defineRoutes({ topic: '/help/:id' }, { load: { topic: () => 'Ropes' } })
    await mount('help', viewOf(help))
    await forApp(null).navigate('/help/tides').finished

    const element = host()
    // What the server rendered at /help/tides: the match without help's data (each app renders alone)
    serverDom(element, ROUTE_HTML.replace('>none<', '>tides undefined<'))
    const anchor = deepQuery(element, 'a')
    const errors: unknown[] = []
    element.addEventListener('mariner:error', (event) => errors.push(event.detail))
    RouteReader.seen = []
    await createLitNavigator(RouteReader, { name: 'lit-route' }).hydrate!(element, {}).ready
    await tasks()

    expect(RouteReader.seen).toEqual(['tides undefined', 'tides Ropes'])
    expect(deepQuery(element, 'a')).toBe(anchor)
    expect(anchor!.textContent).toBe('tides Ropes')
    expect(errors).toEqual([])
  })

  it('its types: the match, or the selection, typed by MarinerRoutes or the params given', () => {
    class Typed extends LitElement {
      readonly any = useHelm(this, 'undeclared:route')
      readonly post = useHelm<{ slug: string }>(this, 'undeclared:post')
      readonly selected = useHelm(this, defineRoutes({ item: '/x/:id' }), (match) => match?.params.id)
    }
    expectTypeOf<Typed['any']>().toEqualTypeOf<HelmValue<HandleMatch | null>>()
    expectTypeOf<Typed['post']>().toEqualTypeOf<HelmValue<HandleMatch<{ slug: string }> | null>>()
    expectTypeOf<Typed['selected']>().toEqualTypeOf<HelmValue<string | undefined>>()
  })
})

describe('helmLink (Lit)', () => {
  it("an <a href>: a route of its table, another app's, a URL; its click a navigation as the element's app", async () => {
    const routes = forApp('l5').defineRoutes({ product: '/l5/:id' })
    forApp('l5b').defineRoutes({ cart: '/l5b/cart' })
    class Links extends LitElement {
      protected override render() {
        const links = [
          helmLink(this, 'product', { routes, params: { id: 'a b' } }),
          helmLink(this, 'l5b:cart'),
          helmLink(this, '/elsewhere?x=1'),
        ]
        return links.map((link) => html`<a href=${link.href} @click=${link.onClick}>link</a>`)
      }
    }
    // Mounted with mount(), no island around it: the click is the app's own
    const { element } = await mount('l5', Links)
    await mount('l5', viewOf(routes))
    const anchors = [...element.querySelector('mariner-l5')!.shadowRoot!.querySelectorAll('a')]
    expect(anchors.map((anchor) => anchor.getAttribute('href'))).toEqual(['/l5/a%20b', '/l5b/cart', '/elsewhere?x=1'])
    const done = navigated()
    anchors[0]!.click()
    expect(await done).toMatchObject({ to: 'http://localhost:3000/l5/a%20b', app: 'l5', type: 'push' })
    // A click the browser keeps is left alone
    const kept = new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, ctrlKey: true })
    anchors[1]!.dispatchEvent(kept)
    expect(kept.defaultPrevented).toBe(false)
  })

  it('with replace or state, the link starts the navigation: as its app, the state in the entry', async () => {
    const routes = forApp('l6').defineRoutes({ product: '/l6/:id' })
    class Links extends LitElement {
      protected override render() {
        const one = helmLink(this, 'product', { routes, params: { id: '1' }, replace: true })
        const two = helmLink(this, 'product', { routes, params: { id: '2' }, state: { from: 'list' } })
        return html`<a href=${one.href} @click=${one.onClick}>one</a><a href=${two.href} @click=${two.onClick}>two</a>`
      }
    }
    const { element } = await mount('l6', Links)
    await mount('l6', viewOf(routes))
    const anchors = element.querySelector('mariner-l6')!.shadowRoot!.querySelectorAll('a')
    const length = history.length
    let done = navigated()
    anchors[0]!.click()
    expect(await done).toMatchObject({ type: 'replace', app: 'l6' })
    expect(history.length).toBe(length)
    done = navigated()
    anchors[1]!.click()
    expect(await done).toMatchObject({ type: 'push', app: 'l6' })
    expect(forApp('l6').state()).toEqual({ from: 'list' })
  })

  it('its options are typed by `to`: params required where the route requires them', () => {
    type Table = { product: '/shop/:id'; home: '/shop' }
    expectTypeOf<HelmLinkOptions<Table, 'product'>>().toMatchTypeOf<{ params: { id: string } }>()
    expectTypeOf<HelmLinkOptions<Table, 'home'>['params']>().toEqualTypeOf<{} | undefined>()
  })
})

describe('useHelmNavigate and useLeaveGuard (Lit)', () => {
  it('navigate as the app', async () => {
    let navigate!: Navigate
    const routes = defineRoutes({ product: '/l7/:id' })
    class Navigating extends LitElement {
      constructor() {
        super()
        navigate = useHelmNavigate(this)
      }
    }
    await mount('l7', Navigating)
    await mount('l7', viewOf(routes))
    const done = navigated()
    void navigate('/l7/1').finished
    expect(await done).toMatchObject({ app: 'l7', to: 'http://localhost:3000/l7/1' })
  })

  it("refuses a navigation leaving the app's page while the element is in the page", async () => {
    const routes = forApp('l8').defineRoutes({ product: '/l8/:id' })
    const guard = vi.fn<Guard>(() => false)
    const { element } = await mount('l8', viewOf(routes))
    await forApp(null).navigate('/l8/1').finished
    class Form extends LitElement {
      constructor() {
        super()
        useLeaveGuard(this, guard)
      }
    }
    const form = await mount('l8', Form)
    await forApp(null).navigate('/l8/1?tab=2').finished
    expect(guard).not.toHaveBeenCalled()
    await expect(forApp(null).navigate('/l8/2').committed).rejects.toThrow('was refused')
    expect(guard).toHaveBeenCalledTimes(1)
    expect(text(element)).toBe('product 1')
    expect(inspect().log().at(-1)).toMatchObject({ status: 'refused', refusedBy: 'l8' })
    form.mounted.unmount()
    await forApp(null).navigate('/l8/2').finished
    expect(text(element)).toBe('product 2')
  })
})

describe("an app's query keys (Lit)", () => {
  it('their values: shown before the commit ends, the app live while mounted; only its own keys', async () => {
    history.replaceState(null, '', '/lq1?page=2&other=1')
    setHelmBase('')
    const query = forApp('lq1').defineQuery({ page: Number, color: ['red', 'blue'] })
    const seen: unknown[] = []
    const { element, mounted } = await mount(
      'lq1',
      viewOf(query, (values) => JSON.stringify(values), seen),
    )
    const shown = () => text(element)
    expect(shown()).toBe('{"page":2}')
    await query.set({ page: 3, color: 'red' }).finished
    // No wait: the commit waited for the render
    expect(shown()).toBe('{"page":3,"color":"red"}')
    expect(location.search).toBe('?page=3&other=1&color=red')
    const before = seen.length
    expect(before).toBe(2)
    expect(inspect().log().at(-1)).toMatchObject({ app: 'lq1', status: 'committed' })
    mounted.unmount()
    // No longer live: the keys are the browser's (jsdom loads no page)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    void query.set({ page: 4 }).committed.catch(() => {})
    await tasks()
    expect(location.search).toBe('?page=3&other=1&color=red')
  })

  it('types: the values, or the selection', () => {
    const query = forApp('lq2').defineQuery({ page: Number })
    const types = (element: LitElement) => {
      expectTypeOf(useHelm(element, query)).toEqualTypeOf<HelmValue<{ readonly page?: number }>>()
      expectTypeOf(useHelm(element, query, ({ page = 1 }) => page)).toEqualTypeOf<HelmValue<number>>()
    }
    expect(types).toBeTypeOf('function')
  })
})
