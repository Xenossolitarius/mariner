// @vitest-environment jsdom
// Typed params and an app's query keys, on the Navigation API's double and on the History API; plain links' apps
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { computed, effect } from '../lighthouse/index'
import { installNavigation, type NavigationDouble, uninstallNavigation } from './navigation-double'
import { createRuntime } from './runtime'
import type { NavigateDetail, ParamsOf, QueryKeys, Routes, RouteTable } from './types'

let double: NavigationDouble | undefined
let runtime: ReturnType<typeof createRuntime>
let loads: string[]

const tasks = async (count = 3) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

/** A new Helm on the Navigation API's double, or (`history`) on the History API */
const start = (api: 'navigation' | 'history') => {
  runtime?.close()
  uninstallNavigation()
  double = api === 'navigation' ? installNavigation() : undefined
  loads = []
  runtime = createRuntime({ load: (url) => loads.push(url) })
}

const live = <const T extends RouteTable>(app: string, table: T, options?: { load?: object }) => {
  const routes = runtime.forApp(app).defineRoutes(table, options as never) as Routes<T>
  routes.subscribe(() => {})
  return routes
}

const link = (href: string, parent: ParentNode & Node = document.body) => {
  const anchor = document.createElement('a')
  anchor.href = href
  parent.append(anchor)
  return anchor
}

const click = (anchor: HTMLAnchorElement) => {
  if (double) double.click(anchor)
  else anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))
}

const navigated = () =>
  new Promise<NavigateDetail>((resolve) =>
    document.addEventListener('mariner-helm:navigate', (event) => resolve(event.detail), { once: true }),
  )

const path = () => location.pathname + location.search + location.hash

beforeEach(() => {
  history.replaceState(null, '', '/')
  vi.stubGlobal('scrollTo', vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  start('navigation')
})

afterEach(() => {
  runtime.close()
  uninstallNavigation()
  document.body.replaceChildren()
  Reflect.deleteProperty(globalThis, '__MARINER__')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const TABLE = {
  shop: '/shop',
  product: { path: '/shop/:id', params: { id: Number } },
  view: { path: '/shop/as/:layout', params: { layout: ['list', 'grid'] } },
  named: { path: '/shop/by/:slug/:page?', params: { page: Number } },
} as const

describe('typed params', () => {
  it('a match holds each param as its type; a value that does not fit is no match', () => {
    const { match } = live('shop', TABLE)
    expect(match('/shop/42')).toMatchObject({ name: 'product', params: { id: 42 } })
    expect(match('/shop/-1.5')).toMatchObject({ params: { id: -1.5 } })
    for (const text of ['abc', '042', '1e3', '42abc', '%20', 'Infinity', 'NaN', '+1'])
      expect(match(`/shop/${text}`), text).toBeNull()
    expect(match('/shop/as/grid')).toMatchObject({ name: 'view', params: { layout: 'grid' } })
    expect(match('/shop/as/tiles')).toBeNull()
    expect(match('/shop/by/lamp')).toMatchObject({ params: { slug: 'lamp' } })
    expect(match('/shop/by/lamp/2')).toMatchObject({ params: { slug: 'lamp', page: 2 } })
    expect(match('/shop/by/lamp/two')).toBeNull()
  })

  it('href writes the value, and throws for one the route does not take', () => {
    const routes = live('shop', TABLE)
    expect(routes.href('product', { id: 42 })).toBe('/shop/42')
    expect(routes.href('view', { layout: 'grid' })).toBe('/shop/as/grid')
    // @ts-expect-error id is a number
    expect(() => routes.href('product', { id: 'abc' })).toThrow('"/shop/:id" does not take "abc" for the param id')
    // @ts-expect-error one of the list
    expect(() => routes.href('view', { layout: 'tiles' })).toThrow('does not take "tiles"')
    expect(() => routes.href('product', { id: Number.NaN })).toThrow('does not take "NaN"')
  })

  it('a typed param before a text one at the same place', () => {
    const { match } = live('shop', { any: '/shop/:slug', product: { path: '/shop/:id', params: { id: Number } } })
    expect(match('/shop/42')).toMatchObject({ name: 'product', params: { id: 42 } })
    expect(match('/shop/lamp')).toMatchObject({ name: 'any', params: { slug: 'lamp' } })
  })

  it('a table with a type for no param of the pattern, for a * param, or that is no type, throws', () => {
    const define = (route: object) => () => runtime.forApp('shop').defineRoutes({ route } as never)
    expect(define({ path: '/shop/:id', params: { ID: Number } })).toThrow('takes no such type for the param ID')
    expect(define({ path: '/shop/:rest*', params: { rest: Number } })).toThrow('for the param rest')
    expect(define({ path: '/shop/:id', params: { id: Boolean } })).toThrow('for the param id')
    expect(define({ path: '/shop/:id', params: { id: undefined } })).not.toThrow()
  })

  it('the loader, the subscribers and the handle get the value; a URL that does not fit is a page load', async () => {
    const loader = vi.fn(({ params }: { params: { id: number } }) => params.id + 1)
    live('shop', TABLE, { load: { product: loader } })
    const handle = runtime.forApp('cart').helm('shop:product')
    const seen: unknown[] = []
    handle.subscribe((match) => void seen.push(match))
    await handle.navigate({ id: 41 }).finished
    expect(path()).toBe('/shop/41')
    expect(loader.mock.calls[0][0].params).toEqual({ id: 41 })
    expect(seen).toEqual([null, { params: { id: 41 }, data: 42 }])
    click(link('/shop/abc'))
    expect(double!.loads.map(({ url }) => new URL(url).pathname)).toEqual(['/shop/abc'])
    expect(() => handle.href({ id: 'abc' })).toThrow('does not take "abc"')
  })

  it("the map's types, for an app not on the page (a pattern of an older map without them: text)", () => {
    runtime.close()
    Object.assign(globalThis, {
      __MARINER__: {
        helm: {
          routes: { shop: { product: '/shop/:id', view: '/shop/as/:layout' }, old: { item: '/old/:id' } },
          params: { shop: { product: { id: 'number' }, view: { layout: ['list', 'grid'] } } },
        },
      },
    })
    history.replaceState(null, '', '/shop/42')
    runtime = createRuntime()
    const { helm } = runtime.forApp('cart')
    expect(helm('shop:product').get()).toEqual({ params: { id: 42 }, data: undefined })
    expect(() => helm('shop:product').href({ id: 'abc' })).toThrow('does not take "abc"')
    expect(helm('shop:view').href({ layout: 'list' })).toBe('/shop/as/list')
    expect(helm('old:item').href({ id: 'abc' })).toBe('/old/abc')
  })

  it('types: the params of a definition', () => {
    expectTypeOf<ParamsOf<(typeof TABLE)['product']>>().toEqualTypeOf<{ id: number }>()
    expectTypeOf<ParamsOf<(typeof TABLE)['view']>>().toEqualTypeOf<{ layout: 'list' | 'grid' }>()
    expectTypeOf<ParamsOf<(typeof TABLE)['named']>>().toEqualTypeOf<{ slug: string; page?: number }>()
    expectTypeOf<ParamsOf<'/shop/:id'>>().toEqualTypeOf<{ id: string }>()
  })
})

const KEYS = { page: Number, color: ['red', 'blue'], q: String } as const

describe.each(['navigation', 'history'] as const)('query keys (%s)', (api) => {
  const at = (url: string) => {
    history.replaceState(null, '', url)
    start(api)
  }

  it('the values in the URL: each as its type, one missing or that does not fit left out, the first of two', () => {
    at('/list?page=2&color=green&q=a%20b&page=3&other=1')
    const query = runtime.forApp('shop').defineQuery(KEYS)
    expect(query.get()).toEqual({ page: 2, q: 'a b' })
    expect(query.peek()).toBe(query.get())
    expect(query).toMatchObject({ app: 'shop', keys: KEYS })
    at('/list?page=two&q=')
    expect(runtime.forApp('shop').defineQuery(KEYS).get()).toEqual({ q: '' })
  })

  it('set changes its keys alone, as a new entry, wherever the page is', async () => {
    at('/nowhere?other=1&page=2#part')
    const query = runtime.forApp('shop').defineQuery(KEYS)
    const seen: unknown[] = []
    query.subscribe((values) => void seen.push(values))
    const done = navigated()
    const route = await query.set({ page: 3, color: 'red' }).finished
    expect(path()).toBe('/nowhere?other=1&page=3&color=red#part')
    expect(route).toMatchObject({ type: 'push', search: '?other=1&page=3&color=red' })
    expect(await done).toMatchObject({ app: 'shop', type: 'push' })
    await query.set({ page: undefined, color: null }, { replace: true }).finished
    expect(path()).toBe('/nowhere?other=1#part')
    expect(seen).toEqual([{ page: 2 }, { page: 3, color: 'red' }, {}])
    expect(runtime.forApp(null).route()).toMatchObject({ type: 'replace' })
    expect(loads).toEqual([])
    expect(double?.loads ?? []).toEqual([])
  })

  it('the page stays where it is: no scroll, focus change, announcement or View Transition; a link to it as any', async () => {
    const transition = vi.fn((update: () => unknown) => {
      const updateCallbackDone = Promise.resolve(update())
      return { updateCallbackDone, ready: updateCallbackDone, finished: updateCallbackDone }
    })
    Object.assign(document, { startViewTransition: transition })
    try {
      at('/list')
      document.body.innerHTML = '<h1>List</h1><input>'
      const input = document.querySelector('input')!
      const query = runtime.forApp('shop').defineQuery(KEYS)
      query.subscribe(() => {})
      input.focus()
      await query.set({ page: 2 }).finished
      expect(document.activeElement).toBe(input)
      expect(scrollTo).not.toHaveBeenCalled()
      expect(transition).not.toHaveBeenCalled()
      expect(document.querySelector('[data-mariner-announcer]')!.textContent).toBe('')
      if (double) expect(double.intercepts.at(-1)).toMatchObject({ scroll: 'manual', focusReset: 'manual' })
      const done = navigated()
      click(link(query.href({ page: 3 })))
      await done
      expect(path()).toBe('/list?page=3')
      expect(transition).toHaveBeenCalledOnce()
      expect(document.querySelector('[data-mariner-announcer]')!.textContent).toBe('List')
      if (double) expect(double.intercepts.at(-1)).toMatchObject({ scroll: 'after-transition' })
      else expect(scrollTo).toHaveBeenCalledOnce()
    } finally {
      Reflect.deleteProperty(document, 'startViewTransition')
    }
  })

  it('the same values: the same object, no navigation; calls in one task are one entry', async () => {
    at('/list?page=2')
    const shop = runtime.forApp('shop').defineQuery({ page: Number })
    const cart = runtime.forApp('cart').defineQuery({ open: ['yes'] })
    const seen: unknown[] = []
    shop.subscribe((values) => void seen.push(values))
    cart.subscribe(() => {})
    const before = runtime.forApp(null).route()
    expect(await shop.set({ page: 2 }).finished).toBe(before)
    const first = shop.set({ page: 5 })
    const second = cart.set({ open: 'yes' })
    await Promise.all([first.finished, second.finished])
    expect(path()).toBe('/list?page=5&open=yes')
    expect(runtime.forApp(null).route().index).toBe(before.index + 1)
    const values = shop.get()
    await cart.set({ open: null }).finished
    expect(shop.get()).toBe(values)
    expect(seen).toEqual([{ page: 2 }, { page: 5 }])
  })

  it('with a navigation of the page in the same task, that navigation as any', async () => {
    at('/list')
    live('shop', { list: '/list', item: '/item' })
    const query = runtime.forApp('shop').defineQuery(KEYS)
    const { finished } = runtime.forApp('shop').navigate('/item')
    void query.set({ page: 2 })
    await finished
    expect(path()).toBe('/item?page=2')
    if (double) expect(double.intercepts.at(-1)).toMatchObject({ scroll: 'after-transition' })
    else expect(scrollTo).toHaveBeenCalledOnce()
  })

  it('an unknown key or a value that does not fit throws at the call; a type that is none, at the definition', () => {
    at('/list')
    const query = runtime.forApp('shop').defineQuery(KEYS)
    // @ts-expect-error no such key
    expect(() => query.set({ size: 1 })).toThrow('the query key size does not take "1"')
    // @ts-expect-error a number
    expect(() => query.set({ page: 'two' })).toThrow('the query key page does not take "two"')
    // @ts-expect-error one of the list
    expect(() => query.href({ color: 'green' })).toThrow('the query key color does not take "green"')
    const define = () => runtime.forApp('shop').defineQuery({ on: Boolean } as unknown as QueryKeys)
    expect(define).toThrow('the query key on takes no such type')
  })

  it('only the keys of live apps: a link changing another key, or one of no live app, is the browser’s', async () => {
    at('/nowhere?page=1')
    const query = runtime.forApp('shop').defineQuery({ page: Number })
    const pages = () => (double ? double.loads.length : loads.length)
    const taken = (href: string) => {
      if (double) {
        const before = double.intercepts.length
        click(link(href))
        return double.intercepts.length > before
      }
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, composed: true })
      const stop = (last: Event) => last.preventDefault()
      const prevented = vi.fn((last: Event) => last.defaultPrevented)
      window.addEventListener('click', prevented, { once: true })
      window.addEventListener('click', stop, { once: true })
      link(href).dispatchEvent(event)
      return prevented.mock.results[0].value as boolean
    }
    expect(taken('/nowhere?page=2')).toBe(false)
    const stop = query.subscribe(() => {})
    expect(taken('/nowhere?page=1&other=1')).toBe(false)
    expect(taken('/elsewhere?page=2')).toBe(false)
    const done = navigated()
    expect(taken('/nowhere?page=2')).toBe(true)
    await done
    expect(query.get()).toEqual({ page: 2 })
    stop()
    expect(taken('/nowhere?page=3')).toBe(false)
    void query.set({ page: 4 }).committed.catch(() => {})
    await tasks()
    expect(pages()).toBeGreaterThan(0)
  })

  it('tracked by a computed and an effect; back and forward change it', async () => {
    at('/list?page=1')
    const query = runtime.forApp('shop').defineQuery({ page: Number })
    query.subscribe(() => {})
    const double = computed(() => (query.get().page ?? 0) * 2)
    const seen: number[] = []
    const stop = effect(() => void seen.push(double.get()))
    await query.set({ page: 2 }).finished
    const back = navigated()
    runtime.forApp(null).go(-1)
    expect((await back).type).toBe('traverse')
    expect(path()).toBe('/list?page=1')
    expect(seen).toEqual([2, 4, 2])
    stop()
  })

  it('guards and loaders run; a refusal leaves the URL', async () => {
    at('/list?page=1')
    const loader = vi.fn(({ url }: { url: URL }) => url.searchParams.get('page'))
    const routes = live('shop', { list: '/list' }, { load: { list: loader } })
    const query = runtime.forApp('shop').defineQuery({ page: Number })
    await tasks()
    loader.mockClear()
    await query.set({ page: 2 }).finished
    expect(loader).toHaveBeenCalledOnce()
    expect(routes.current()).toMatchObject({ search: '?page=2', data: '2' })
    const guard = vi.fn(() => false as const)
    runtime.forApp('cart').addGuard(guard)
    await expect(query.set({ page: 3 }).finished).rejects.toThrow('refused')
    expect(guard).toHaveBeenCalledOnce()
    expect(path()).toBe('/list?page=2')
  })

  it('types: values and input', () => {
    const query = runtime.forApp('shop').defineQuery(KEYS)
    expectTypeOf(query.get()).toEqualTypeOf<{
      readonly page?: number
      readonly color?: 'red' | 'blue'
      readonly q?: string
    }>()
    expectTypeOf(query.set).parameter(0).toHaveProperty('page').toEqualTypeOf<number | null | undefined>()
  })
})

describe.each(['navigation', 'history'] as const)("a plain link's app (%s)", (api) => {
  const MOUNTED = Symbol.for('mariner.app')

  /** The app Helm says a click on `anchor` came from */
  const appOf = async (anchor: HTMLAnchorElement) => {
    const done = navigated()
    click(anchor)
    return (await done).app
  }

  beforeEach(() => {
    start(api)
    live('shop', { product: '/shop/:id' })
  })

  it('the mount around it, outside any island; the nearest one', async () => {
    const outer = document.createElement('div')
    const inner = document.createElement('section')
    Object.assign(outer, { [MOUNTED]: 'shell' })
    Object.assign(inner, { [MOUNTED]: 'cart' })
    outer.append(inner)
    document.body.append(outer)
    expect(await appOf(link('/shop/1', inner))).toBe('cart')
    expect(await appOf(link('/shop/2', outer))).toBe('shell')
    expect(await appOf(link('/shop/3'))).toBeNull()
  })

  it('out of a shadow root, its host’s mount or island; a nested one too', async () => {
    const island = document.createElement('mariner-island')
    island.setAttribute('name', 'cart')
    document.body.append(island)
    const outer = island.appendChild(document.createElement('div')).attachShadow({ mode: 'open' })
    const inner = outer.appendChild(document.createElement('div')).attachShadow({ mode: 'open' })
    expect(await appOf(link('/shop/1', inner))).toBe('cart')
  })

  it('a mount with no name of its own, the island around it', async () => {
    const island = document.createElement('mariner-island')
    island.setAttribute('name', 'cart')
    const mount = island.appendChild(document.createElement('div'))
    Object.assign(mount, { [MOUNTED]: null })
    document.body.append(island)
    expect(await appOf(link('/shop/1', mount))).toBe('cart')
  })
})
