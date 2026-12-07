// @vitest-environment jsdom
// Helm without the Navigation API (jsdom has none): one `popstate` listener, links taken on `document`,
// `pushState`/`replaceState`, the same phases. On the Navigation API: runtime.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRuntime } from './runtime'
import type { NavigateDetail, RouteMatch, Routes, RouteTable } from './types'

let runtime: ReturnType<typeof createRuntime>
let load: ReturnType<typeof vi.fn<(url: string, replace: boolean) => void>>
let scroll: ReturnType<typeof vi.fn>

const tasks = async (count = 3) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const live = <const T extends RouteTable>(app: string | null, table: T) => {
  const routes = runtime.forApp(app).defineRoutes(table) as Routes<T>
  const seen: (RouteMatch<T> | null)[] = []
  routes.subscribe((match) => {
    seen.push(match)
  })
  return { routes, seen }
}

const link = (href: string, attributes: Record<string, string> = {}, parent: Element = document.body) => {
  const anchor = document.createElement('a')
  anchor.setAttribute('href', href)
  for (const [name, value] of Object.entries(attributes)) anchor.setAttribute(name, value)
  parent.append(anchor)
  return anchor
}

/**
 * Clicks `target` as a user would; true when the page took the click (Helm, or another handler). The
 * browser's own navigation of a link nobody took is jsdom's to do, which it has not (but for a hash): left out
 */
const click = (target: Element, init: MouseEventInit = {}) => {
  let taken = false
  const last = (event: Event) => {
    taken = event.defaultPrevented
    if (!(target as HTMLAnchorElement).getAttribute('href')?.startsWith('#')) event.preventDefault()
  }
  window.addEventListener('click', last, { once: true })
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, ...init }))
  window.removeEventListener('click', last)
  return taken
}

/** The next `popstate` handled (history.back/go fire it in a later task) */
const popped = () =>
  new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }))

const navigated = () =>
  new Promise<NavigateDetail>((resolve) =>
    document.addEventListener('mariner-helm:navigate', (event) => resolve(event.detail), { once: true }),
  )

const path = () => location.pathname + location.search + location.hash

beforeEach(() => {
  history.replaceState(null, '', '/')
  expect('navigation' in globalThis).toBe(false)
  load = vi.fn()
  scroll = vi.fn()
  vi.stubGlobal('scrollTo', scroll)
  runtime = createRuntime({ load })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  runtime.close()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('links and navigate on the History API', () => {
  it("a link to a live app's route: taken, a new entry pushed, committed, the top scrolled to", async () => {
    const { seen } = live('shop', { product: '/shop/:id' })
    const length = history.length
    const done = navigated()
    expect(click(link('/shop/1'))).toBe(true)
    expect(await done).toEqual({
      from: 'http://localhost:3000/',
      to: 'http://localhost:3000/shop/1',
      type: 'push',
      app: null,
      ms: expect.any(Number),
    })
    expect(path()).toBe('/shop/1')
    expect(history.length).toBe(length + 1)
    expect(history.state).toEqual({ mariner: { i: 1 } })
    expect(seen.at(-1)).toEqual({ name: 'product', params: { id: '1' }, search: '', data: undefined })
    expect(runtime.forApp(null).route()).toMatchObject({ path: '/shop/1', index: 1, type: 'push' })
    expect(scroll).toHaveBeenCalledWith(0, 0)
    expect(load).not.toHaveBeenCalled()
  })

  it('what Helm leaves to the browser: another origin, no route, a hash, a download, modifier keys, a target, a handler that took it', () => {
    live('shop', { product: '/shop/:id' })
    expect(click(link('https://other.example/shop/1'))).toBe(false)
    expect(click(link('/elsewhere'))).toBe(false)
    expect(click(link('/shop/1', { download: '' }))).toBe(false)
    expect(click(link('/shop/1', { target: '_blank' }))).toBe(false)
    for (const key of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey'])
      expect(click(link('/shop/1'), { [key]: true })).toBe(false)
    expect(click(link('/shop/1'), { button: 1 })).toBe(false)
    const taken = link('/shop/1')
    let first = true
    taken.addEventListener('click', (event) => {
      expect(first).toBe(true)
      first = false
      event.preventDefault()
    })
    expect(click(taken)).toBe(true)
    expect(path()).toBe('/')
    expect(runtime.inspect().log()).toEqual([])
  })

  it('a hash link: the browser scrolls, the route follows its URL', async () => {
    live('shop', { product: '/shop/:id' })
    expect(click(link('#reviews'))).toBe(false)
    await tasks()
    expect(path()).toBe('/#reviews')
    expect(runtime.forApp(null).route().href).toBe('http://localhost:3000/#reviews')
    expect(runtime.inspect().log()).toEqual([])
  })

  it("navigate: an entry with each app's state; replace; a URL no live app has is a page load", async () => {
    live('shop', { product: '/shop/:id' })
    await runtime.forApp('shop').navigate('/shop/2', { state: { from: 'list' } }).finished
    expect(history.state).toEqual({ mariner: { i: 1, s: { shop: { from: 'list' } } } })
    expect(runtime.forApp('shop').state()).toEqual({ from: 'list' })
    const length = history.length
    await runtime.forApp(null).navigate('/shop/3', { replace: true }).finished
    expect(history.length).toBe(length)
    expect(runtime.forApp(null).route()).toMatchObject({ path: '/shop/3', index: 1, type: 'replace' })
    runtime.forApp(null).navigate('/blog')
    runtime.forApp(null).navigate('/blog/1', { replace: true })
    await tasks()
    expect(load).toHaveBeenCalledWith('http://localhost:3000/blog/1', false)
    runtime.forApp(null).navigate('/about', { replace: true })
    await tasks()
    expect(load).toHaveBeenLastCalledWith('http://localhost:3000/about', true)
  })

  it("the hash's target is scrolled to; the focus is reset, or goes to the page's [autofocus]", async () => {
    live('shop', { product: '/shop/:id' })
    const target = document.createElement('section')
    target.id = 'reviews'
    target.scrollIntoView = vi.fn()
    const button = document.createElement('button')
    document.body.append(target, button)
    button.focus()
    await runtime.forApp(null).navigate('/shop/1#reviews').finished
    expect(target.scrollIntoView).toHaveBeenCalledTimes(1)
    expect(scroll).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.body)
    const input = document.createElement('input')
    input.autofocus = true
    document.body.append(input)
    await runtime.forApp(null).navigate('/shop/2').finished
    expect(document.activeElement).toBe(input)
  })
})

describe('back and forward on the History API', () => {
  it('popstate: the traversal goes through the phases, the position the browser restored kept', async () => {
    const { seen } = live('shop', { product: '/shop/:id' })
    await runtime.forApp(null).navigate('/shop/1').finished
    await runtime.forApp(null).navigate('/shop/2').finished
    scroll.mockClear()
    const done = navigated()
    history.back()
    expect(await done).toMatchObject({
      from: 'http://localhost:3000/shop/2',
      to: 'http://localhost:3000/shop/1',
      type: 'traverse',
    })
    expect(seen.map((match) => match?.params.id)).toEqual([undefined, '1', '2', '1'])
    expect(runtime.forApp(null).route()).toMatchObject({ path: '/shop/1', index: 1, type: 'traverse' })
    expect(scroll).not.toHaveBeenCalled()
  })

  it('a guard refusing a traversal: Helm goes back to the entry it left, the apps never see the other', async () => {
    const { seen } = live('shop', { product: '/shop/:id' })
    await runtime.forApp(null).navigate('/shop/1').finished
    await runtime.forApp(null).navigate('/shop/2').finished
    const guard = vi.fn((navigation: { type: string; cancelable: boolean }) => navigation.type !== 'traverse')
    runtime.forApp('shop').addGuard(guard)
    history.back()
    await popped()
    await popped()
    await tasks()
    expect(path()).toBe('/shop/2')
    expect(guard).toHaveBeenCalledWith(expect.objectContaining({ type: 'traverse', cancelable: false, leaving: true }))
    expect(seen.map((match) => match?.params.id)).toEqual([undefined, '1', '2'])
    expect(runtime.inspect().log().at(-1)).toMatchObject({ type: 'traverse', status: 'refused', refusedBy: 'shop' })
    // The next back is asked again
    history.back()
    await popped()
    await tasks()
    expect(guard).toHaveBeenCalledTimes(2)
  })

  it('a guard refusing a push: no entry, the URL stays, navigate rejects', async () => {
    live('shop', { product: '/shop/:id' })
    runtime.forApp('cart').addGuard(() => false)
    const length = history.length
    await expect(runtime.forApp(null).navigate('/shop/1').committed).rejects.toThrow('was refused')
    expect(click(link('/shop/2'))).toBe(true)
    await tasks()
    expect(path()).toBe('/')
    expect(history.length).toBe(length)
  })

  it('between two URLs no live app has a route at, back is the browser’s: the route follows', async () => {
    live('shop', { product: '/shop/:id' })
    // Another script's entries (the route follows them at the next event: the History API tells nobody of a push)
    history.pushState(null, '', '/one')
    history.pushState(null, '', '/two')
    const guard = vi.fn()
    runtime.forApp('shop').addGuard(guard)
    history.back()
    await popped()
    await tasks()
    expect(path()).toBe('/one')
    expect(guard).not.toHaveBeenCalled()
    expect(runtime.forApp(null).route()).toMatchObject({ path: '/one', type: 'traverse' })
    expect(runtime.inspect().log()).toEqual([])
  })
})

describe('what the histories use, on the History API', () => {
  it("go(delta): history.go, its promises the traversal's (handled or the browser's)", async () => {
    const { seen } = live('shop', { product: '/shop/:id' })
    await runtime.forApp(null).navigate('/shop/1').finished
    await runtime.forApp(null).navigate('/shop/2').finished
    const shop = runtime.forApp('shop')
    const back = shop.go(-1)
    expect(await back.finished).toMatchObject({ path: '/shop/1', index: 1, type: 'traverse' })
    expect(seen.at(-1)?.params.id).toBe('1')
    expect(runtime.inspect().log().at(-1)).toMatchObject({ type: 'traverse', app: 'shop', status: 'committed' })
    // No live app either side: the browser's, the route following
    history.pushState(null, '', '/one')
    history.pushState(null, '', '/two')
    expect(await shop.go(-1).finished).toMatchObject({ path: '/one', type: 'traverse' })
  })

  it("setState(state): the app's part of history.state, the others' and the index kept; a replace keeps them too", async () => {
    live('shop', { product: '/shop/:id' })
    await runtime.forApp('cart').navigate('/shop/1', { state: { from: 'cart' } }).finished
    const length = history.length
    runtime.forApp('shop').setState({ scroll: 4 })
    expect(history.state).toEqual({ mariner: { i: 1, s: { cart: { from: 'cart' }, shop: { scroll: 4 } } } })
    expect(history.length).toBe(length)
    await runtime.forApp('shop').navigate('/shop/2', { replace: true, state: { scroll: 5 } }).finished
    expect(history.state).toEqual({ mariner: { i: 1, s: { cart: { from: 'cart' }, shop: { scroll: 5 } } } })
    runtime.forApp('cart').setState(undefined)
    expect(runtime.forApp('cart').state()).toBeUndefined()
    expect(runtime.forApp('shop').state()).toEqual({ scroll: 5 })
  })
})
