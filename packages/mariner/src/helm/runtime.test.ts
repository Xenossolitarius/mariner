// @vitest-environment jsdom
// Helm on the Navigation API (a double of it: jsdom has none). The History fallback: fallback.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as lighthouseCore from '../lighthouse/index'
import { inspect as lighthouseInspect } from '../lighthouse/index'
import { createRuntime as createLighthouse } from '../lighthouse/runtime'
import type { HelmErrorDetail } from '../navigator/types'
import { HELM_DATA } from './exports'
import { installNavigation, type NavigationDouble, uninstallNavigation } from './navigation-double'
import { createRuntime, LOG_SIZE } from './runtime'
import type { NavigateDetail, PendingNavigation, Route, RouteMatch, Routes, RouteTable } from './types'

let double: NavigationDouble
let runtime: ReturnType<typeof createRuntime>

/** Lets the pending tasks run (a navigation flushed, a traversal started, the handlers' awaits) */
const tasks = async (count = 3) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

/** A table of `app`, live: subscribed, its matches recorded */
const live = <const T extends RouteTable>(app: string | null, table: T, options?: { load?: object }) => {
  const routes = runtime.forApp(app).defineRoutes(table, options as never) as Routes<T>
  const seen: (RouteMatch<T> | null)[] = []
  const stop = routes.subscribe((match) => {
    seen.push(match)
  })
  return { routes, seen, stop }
}

const link = (href: string, attributes: Record<string, string> = {}, parent: Element = document.body) => {
  const anchor = document.createElement('a')
  anchor.setAttribute('href', href)
  for (const [name, value] of Object.entries(attributes)) anchor.setAttribute(name, value)
  parent.append(anchor)
  return anchor
}

/** The next `mariner-helm:navigate`'s detail */
const navigated = () =>
  new Promise<NavigateDetail>((resolve) =>
    document.addEventListener('mariner-helm:navigate', (event) => resolve(event.detail), { once: true }),
  )

/** The `mariner:error` details from now on */
const errors = () => {
  const details: HelmErrorDetail[] = []
  const listener = (event: CustomEvent) => void details.push(event.detail as HelmErrorDetail)
  document.addEventListener('mariner:error', listener)
  afterEach(() => document.removeEventListener('mariner:error', listener))
  return details
}

const path = () => location.pathname + location.search + location.hash

beforeEach(() => {
  history.replaceState(null, '', '/')
  document.title = 'Shop'
  double = installNavigation()
  runtime = createRuntime()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  runtime.close()
  uninstallNavigation()
  document.body.replaceChildren()
  Reflect.deleteProperty(globalThis, '__MARINER__')
  vi.restoreAllMocks()
})

describe('which navigations Helm handles', () => {
  it("a link to a live app's route: intercepted, committed, the match follows", async () => {
    const { routes, seen } = live('shop', { home: '/shop', product: '/shop/:id' })
    expect(seen).toEqual([null])
    const done = navigated()
    double.click(link('/shop/42'))
    expect(double.intercepts).toEqual([
      { scroll: 'after-transition', focusReset: 'after-transition', handler: expect.any(Function) },
    ])
    expect(await done).toEqual({
      from: 'http://localhost:3000/',
      to: 'http://localhost:3000/shop/42',
      type: 'push',
      app: null,
      ms: expect.any(Number),
    })
    expect(seen.at(-1)).toEqual({ name: 'product', params: { id: '42' }, search: '', data: undefined })
    expect(routes.current()).toBe(seen.at(-1))
    expect(runtime.forApp(null).route()).toMatchObject({ path: '/shop/42', index: 1, type: 'push' })
    expect(double.loads).toEqual([])
  })

  it('the app that started it: a link inside its island, or the app that called navigate', async () => {
    live('shop', { product: '/shop/:id' })
    const island = document.createElement('mariner-island')
    island.setAttribute('name', 'cart')
    document.body.append(island)
    let done = navigated()
    double.click(link('/shop/1', {}, island))
    expect((await done).app).toBe('cart')
    done = navigated()
    runtime.forApp('shop').navigate('/shop/2')
    expect((await done).app).toBe('shop')
  })

  it('a table no one subscribes to is not live: a link to it is a page load; so is one after the last unsubscribed', async () => {
    runtime.forApp('shop').defineRoutes({ product: '/shop/:id' })
    double.click(link('/shop/1'))
    expect(double.intercepts).toEqual([])
    expect(double.loads).toEqual([{ url: 'http://localhost:3000/shop/1', type: 'push' }])

    const { stop } = live('cart', { cart: '/cart' })
    stop()
    double.click(link('/cart'))
    expect(double.loads.at(-1)).toEqual({ url: 'http://localhost:3000/cart', type: 'push' })
    expect(runtime.inspect().tables()).toEqual([
      { app: 'shop', live: false, routes: { product: '/shop/:id' } },
      { app: 'cart', live: false, routes: { cart: '/cart' } },
    ])
  })

  it('everything else falls through: another origin, no route, a hash, a download, a reload, a form that posts', async () => {
    live('shop', { product: '/shop/:id' })
    double.click(link('https://other.example/shop/1'))
    double.click(link('/elsewhere'))
    double.click(link('/shop/1', { download: 'file.txt' }))
    double.start({ type: 'push', url: 'http://localhost:3000/shop/2', formData: new FormData() })
    double.reload()
    expect(double.intercepts).toEqual([])
    expect(double.loads.map((load) => load.url)).toEqual([
      'https://other.example/shop/1',
      'http://localhost:3000/elsewhere',
      'http://localhost:3000/shop/1',
      'http://localhost:3000/shop/2',
      'http://localhost:3000/',
    ])
    // A hash on the same page: the browser's, same-document; the route follows quietly
    double.click(link('#reviews'))
    expect(double.intercepts).toEqual([])
    expect(path()).toBe('/#reviews')
    expect(runtime.forApp(null).route().href).toBe('http://localhost:3000/#reviews')
  })

  it('a link the browser opens elsewhere (modifier keys, a target) never reaches Helm; nor one a handler took', () => {
    live('shop', { product: '/shop/:id' })
    double.click(link('/shop/1'), { ctrlKey: true })
    double.click(link('/shop/2', { target: '_blank' }))
    const taken = link('/shop/3')
    taken.addEventListener('click', (event) => event.preventDefault())
    double.click(taken)
    expect(double.opened).toEqual(['http://localhost:3000/shop/1', 'http://localhost:3000/shop/2'])
    expect(double.intercepts).toEqual([])
    expect(double.loads).toEqual([])
  })

  it("a back or forward within the document from a live app's route is handled wherever it goes: its guards are asked", async () => {
    const { seen } = live('shop', { product: '/shop/:id' })
    await runtime.forApp(null).navigate('/shop/1').finished
    const guard = vi.fn()
    runtime.forApp('shop').addGuard(guard)
    double.back()
    await tasks()
    expect(path()).toBe('/')
    expect(double.intercepts).toHaveLength(2)
    expect(guard).toHaveBeenCalledWith(expect.objectContaining({ type: 'traverse', leaving: true }))
    expect(seen).toEqual([null, expect.objectContaining({ name: 'product' }), null])
    expect(runtime.forApp(null).route()).toMatchObject({ path: '/', type: 'traverse', index: 0 })
    // Between two URLs no live app has a route at: the browser's, the route follows
    double.click(link('#top'))
    double.back()
    await tasks()
    expect(path()).toBe('/')
    expect(double.intercepts).toHaveLength(2)
    expect(guard).toHaveBeenCalledTimes(1)
  })
})

describe('guards', () => {
  it('a guard returning false refuses: the event is canceled, the URL stays, navigate rejects', async () => {
    const { seen } = live('shop', { product: '/shop/:id' })
    const guard = vi.fn((_navigation: PendingNavigation) => false)
    runtime.forApp('cart').addGuard(guard)
    const { committed } = runtime.forApp('shop').navigate('/shop/1')
    await expect(committed).rejects.toThrow('was refused')
    expect(path()).toBe('/')
    expect(double.intercepts).toEqual([])
    expect(seen).toEqual([null])
    expect(guard).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'push',
        app: 'shop',
        cancelable: true,
        leaving: false,
        signal: expect.any(AbortSignal),
      }),
    )
    expect(guard.mock.calls[0][0].to.href).toBe('http://localhost:3000/shop/1')
    expect(runtime.inspect().log().at(-1)).toMatchObject({ status: 'refused', refusedBy: 'cart', app: 'shop' })
  })

  it('async: the navigation waits for the guards, then starts again and commits', async () => {
    live('shop', { product: '/shop/:id' })
    const order: string[] = []
    runtime.forApp('shop').addGuard(async () => {
      await tasks(1)
      order.push('first')
      return true
    })
    runtime.forApp('cart').addGuard(() => void order.push('second'))
    const done = navigated()
    double.click(link('/shop/7'))
    expect(path()).toBe('/')
    expect(await done).toMatchObject({ to: 'http://localhost:3000/shop/7', type: 'push' })
    expect(order).toEqual(['first', 'second'])
    expect(path()).toBe('/shop/7')
    expect(double.entries()).toHaveLength(2)
  })

  it('a guard that throws is reported and refuses nothing', async () => {
    const reported = errors()
    live('shop', { product: '/shop/:id' })
    const error = new Error('guard broke')
    runtime.forApp('cart').addGuard(() => {
      throw error
    })
    await runtime.forApp(null).navigate('/shop/1').finished
    expect(path()).toBe('/shop/1')
    expect(reported).toEqual([
      { app: 'cart', phase: 'helm', error, info: 'guard', url: 'http://localhost:3000/shop/1' },
    ])
  })

  it('a guard is asked whether the navigation leaves its own app: another route or params, not its search', async () => {
    live('shop', { product: '/shop/:id' })
    live('cart', { cart: '/cart' })
    const leaving: boolean[] = []
    runtime.forApp('shop').addGuard((navigation) => void leaving.push(navigation.leaving))
    for (const to of ['/shop/1', '/shop/1?color=red', '/shop/2', '/cart'])
      await runtime.forApp(null).navigate(to).finished
    expect(leaving).toEqual([true, false, true, true])
  })

  it('removing a guard', async () => {
    live('shop', { product: '/shop/:id' })
    const stop = runtime.forApp('shop').addGuard(() => false)
    stop()
    await runtime.forApp(null).navigate('/shop/1').finished
    expect(path()).toBe('/shop/1')
  })

  it('a back the browser lets the page cancel is refused before the URL moves', async () => {
    live('shop', { product: '/shop/:id' })
    await runtime.forApp(null).navigate('/shop/1').finished
    await runtime.forApp(null).navigate('/shop/2').finished
    runtime.forApp('shop').addGuard((navigation) => navigation.type !== 'traverse')
    double.back()
    await tasks()
    expect(path()).toBe('/shop/2')
    expect(double.intercepts).toHaveLength(2)
    expect(runtime.inspect().log().at(-1)).toMatchObject({ type: 'traverse', status: 'refused', refusedBy: 'shop' })
  })

  it('a back the browser does not let it cancel: a refusal goes back to the entry it left', async () => {
    const { seen } = live('shop', { product: '/shop/:id' })
    await runtime.forApp(null).navigate('/shop/1').finished
    await runtime.forApp(null).navigate('/shop/2').finished
    double.cancelableTraversals = false
    const cancelable: boolean[] = []
    runtime.forApp('shop').addGuard((navigation) => {
      cancelable.push(navigation.cancelable)
      return navigation.type !== 'traverse'
    })
    double.back()
    await tasks(6)
    expect(cancelable).toEqual([false])
    expect(path()).toBe('/shop/2')
    expect(seen.map((match) => match?.params.id)).toEqual([undefined, '1', '2'])
    expect(runtime.inspect().log().at(-1)).toMatchObject({ type: 'traverse', status: 'refused' })
  })
})

describe('loaders', () => {
  it('run with the params, the URL and the signal; their data is in the match, committed with it', async () => {
    const loader = vi.fn(async ({ params }: { params: { id: string } }) => ({ product: params.id }))
    const { seen } = live('shop', { product: '/shop/:id', home: '/shop' }, { load: { product: loader } })
    await runtime.forApp(null).navigate('/shop/5?tab=1').finished
    expect(loader).toHaveBeenCalledTimes(1)
    const [context] = loader.mock.calls[0] as unknown as [{ params: object; url: URL; signal: AbortSignal }]
    expect(context.params).toEqual({ id: '5' })
    expect(context.url.href).toBe('http://localhost:3000/shop/5?tab=1')
    expect(context.signal.aborted).toBe(false)
    expect(seen).toEqual([null, { name: 'product', params: { id: '5' }, search: '?tab=1', data: { product: '5' } }])
    // A route without a loader
    await runtime.forApp(null).navigate('/shop').finished
    expect(seen.at(-1)).toEqual({ name: 'home', params: {}, search: '', data: undefined })
  })

  it('a newer navigation aborts them: their signal aborts, nothing of the older one commits', async () => {
    const first = Promise.withResolvers<string>()
    const signals: AbortSignal[] = []
    const { seen } = live(
      'shop',
      { product: '/shop/:id' },
      {
        load: {
          product: ({ params, signal }: { params: { id: string }; signal: AbortSignal }) => {
            signals.push(signal)
            return params.id === '1' ? first.promise : 'two'
          },
        },
      },
    )
    const older = runtime.forApp(null).navigate('/shop/1')
    await tasks()
    const newer = runtime.forApp(null).navigate('/shop/2')
    await newer.finished
    first.resolve('one')
    await expect(older.finished).rejects.toThrow('was aborted')
    expect(signals[0].aborted).toBe(true)
    expect(seen).toEqual([null, expect.objectContaining({ params: { id: '2' }, data: 'two' })])
    expect(
      runtime
        .inspect()
        .log()
        .map((entry) => [entry.to, entry.status]),
    ).toEqual([
      ['http://localhost:3000/shop/1', 'aborted'],
      ['http://localhost:3000/shop/2', 'committed'],
    ])
  })

  it('a failing loader is reported, and the navigation commits without its data', async () => {
    const reported = errors()
    const error = new Error('no product')
    const { seen } = live(
      'shop',
      { product: '/shop/:id' },
      {
        load: {
          product: async () => {
            throw error
          },
        },
      },
    )
    await runtime.forApp(null).navigate('/shop/9').finished
    expect(seen.at(-1)).toEqual({ name: 'product', params: { id: '9' }, search: '', data: undefined })
    expect(reported).toEqual([
      { app: 'shop', phase: 'helm', error, info: 'loader', route: 'product', url: 'http://localhost:3000/shop/9' },
    ])
  })

  it("an app becoming live on its route runs that route's loader for the page's URL", async () => {
    history.replaceState(null, '', '/shop/3')
    runtime.close()
    runtime = createRuntime()
    const loader = vi.fn(async ({ params }: { params: { id: string } }) => `product ${params.id}`)
    const { routes, seen } = live('shop', { product: '/shop/:id' }, { load: { product: loader } })
    live(null, {}).routes.subscribe(() => {})
    await tasks(1)
    expect(loader).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([
      { name: 'product', params: { id: '3' }, search: '', data: undefined },
      { name: 'product', params: { id: '3' }, search: '', data: 'product 3' },
    ])
    // Another subscriber of the table: the data is there, nothing runs again
    routes.subscribe(() => {})
    expect(loader).toHaveBeenCalledTimes(1)
  })
})

describe('concurrency and coalescing', () => {
  it('the newest navigation wins: the one before is aborted, even waiting for its guards', async () => {
    live('shop', { product: '/shop/:id' })
    const wait = Promise.withResolvers<boolean>()
    runtime.forApp('shop').addGuard((navigation) => (navigation.to.pathname === '/shop/1' ? wait.promise : true))
    const older = runtime.forApp(null).navigate('/shop/1')
    await tasks()
    await runtime.forApp(null).navigate('/shop/2').finished
    wait.resolve(true)
    await expect(older.committed).rejects.toThrow('aborted')
    await tasks()
    expect(path()).toBe('/shop/2')
    expect(double.entries().map((entry) => new URL(entry.url!).pathname)).toEqual(['/', '/shop/2'])
  })

  it('navigate calls in one task are one navigation and one entry: functions applied in order on the current URL', async () => {
    live('shop', { product: '/shop/:id' })
    history.replaceState(null, '', '/shop/1?keep=1')
    runtime.close()
    double = installNavigation()
    runtime = createRuntime()
    const { seen } = live('shop', { product: '/shop/:id' })
    const shop = runtime.forApp('shop')
    const first = shop.navigate((url) => {
      url.searchParams.set('color', 'red')
      return url
    })
    const second = runtime.forApp('cart').navigate((url) => `${url.pathname}${url.search}&size=m`)
    expect(second.committed).toBe(first.committed)
    const done = navigated()
    await first.finished
    expect(path()).toBe('/shop/1?keep=1&color=red&size=m')
    expect(double.entries()).toHaveLength(2)
    expect(seen.map((match) => match?.search)).toEqual(['?keep=1', '?keep=1&color=red&size=m'])
    expect(await done).toMatchObject({ app: 'shop', type: 'push' })
    // URLs in one task: the last one, one entry
    shop.navigate('/shop/2')
    await shop.navigate('/shop/3').finished
    expect(double.entries().map((entry) => new URL(entry.url!).pathname)).toEqual(['/shop/1', '/shop/1', '/shop/3'])
  })

  it('replace: the current entry, when every call in the task asked for it', async () => {
    live('shop', { product: '/shop/:id' })
    await runtime.forApp(null).navigate('/shop/1', { replace: true }).finished
    expect(double.entries()).toHaveLength(1)
    expect(runtime.forApp(null).route().type).toBe('replace')
    runtime.forApp(null).navigate('/shop/2', { replace: true })
    await runtime.forApp(null).navigate('/shop/3').finished
    expect(double.entries()).toHaveLength(2)
  })

  it("state: each app's own, in the new entry", async () => {
    live('shop', { product: '/shop/:id' })
    runtime.forApp('cart').navigate('/shop/1', { state: { from: 'cart' } })
    await runtime.forApp('shop').navigate('/shop/1', { state: { scroll: 3 } }).finished
    expect(runtime.forApp('shop').state()).toEqual({ scroll: 3 })
    expect(runtime.forApp('cart').state()).toEqual({ from: 'cart' })
    expect(runtime.forApp('other').state()).toBeUndefined()
    await runtime.forApp(null).navigate('/shop/2').finished
    expect(runtime.forApp('shop').state()).toBeUndefined()
  })

  it("'app:name' with its params; an unknown name throws at the call; a URL no live app has is a page load", async () => {
    live('shop', { product: '/shop/:id' })
    await runtime.forApp(null).navigate('shop:product', { params: { id: '3' } }).finished
    expect(path()).toBe('/shop/3')
    expect(() => runtime.forApp(null).navigate('shop:nothing')).toThrow('no route "shop:nothing" on this page')
    runtime.forApp(null).navigate('/blog/1')
    await tasks()
    expect(double.loads).toEqual([{ url: 'http://localhost:3000/blog/1', type: 'push' }])
  })

  it('a function that throws is reported; the navigation rejects', async () => {
    const reported = errors()
    const error = new Error('bad target')
    const { committed } = runtime.forApp('shop').navigate(() => {
      throw error
    })
    await expect(committed).rejects.toBe(error)
    expect(reported).toEqual([{ app: 'shop', phase: 'helm', error, info: 'navigate' }])
  })
})

describe('the commit', () => {
  it("one write of the route per navigation, in one batch: each subscriber once, Lighthouse's log one entry", async () => {
    live('shop', { product: '/shop/:id' })
    const routes: string[] = []
    runtime.forApp('cart').subscribe((route) => void routes.push(route.href))
    const inspector = lighthouseInspect()
    const before = inspector.log().length
    await runtime.forApp(null).navigate('/shop/1').finished
    expect(routes).toEqual(['http://localhost:3000/', 'http://localhost:3000/shop/1'])
    expect(inspector.log().slice(before)).toEqual([
      expect.objectContaining({ type: 'write', key: 'mariner:helm', app: 'mariner' }),
    ])
    expect(inspector.beacons().find((beacon) => beacon.key === 'mariner:helm')).toMatchObject({ owners: ['mariner'] })
  })

  it('inside a View Transition where the document has them, not otherwise', async () => {
    live('shop', { product: '/shop/:id' })
    await runtime.forApp(null).navigate('/shop/1').finished
    const seen: (string | null)[] = []
    const startViewTransition = vi.fn((update: () => Promise<void> | void) => {
      seen.push(runtime.forApp(null).route().path)
      const updateCallbackDone = Promise.resolve().then(update)
      return { updateCallbackDone, ready: updateCallbackDone, finished: updateCallbackDone, skipTransition() {} }
    })
    Object.defineProperty(document, 'startViewTransition', { value: startViewTransition, configurable: true })
    try {
      await runtime.forApp(null).navigate('/shop/2').finished
    } finally {
      Reflect.deleteProperty(document, 'startViewTransition')
    }
    expect(startViewTransition).toHaveBeenCalledTimes(1)
    // The route was the old one when the transition started: the commit is its update
    expect(seen).toEqual(['/shop/1'])
    expect(runtime.forApp(null).route().path).toBe('/shop/2')
  })

  it('a transition a newer one skipped: its rejected `ready` is handled, nothing unhandled on the page', async () => {
    live('shop', { product: '/shop/:id' })
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => void unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    // As the browser does for a transition started while another's update is pending (a quick second navigation):
    // the older one is skipped, its `ready` rejects; its `finished` still follows the update
    const startViewTransition = vi.fn((update: () => Promise<void> | void) => {
      const updateCallbackDone = Promise.resolve().then(update)
      const ready = Promise.reject(new DOMException('Transition was skipped', 'AbortError'))
      return { updateCallbackDone, ready, finished: updateCallbackDone, skipTransition() {} }
    })
    Object.defineProperty(document, 'startViewTransition', { value: startViewTransition, configurable: true })
    try {
      await runtime.forApp(null).navigate('/shop/1').finished
      await tasks()
    } finally {
      Reflect.deleteProperty(document, 'startViewTransition')
      process.off('unhandledRejection', onUnhandled)
    }
    expect(startViewTransition).toHaveBeenCalledTimes(1)
    expect(runtime.forApp(null).route().path).toBe('/shop/1')
    expect(unhandled).toEqual([])
  })

  it('committed when the apps got the route, finished once the renders they returned are done', async () => {
    const render = Promise.withResolvers<void>()
    const routes = runtime.forApp('shop').defineRoutes({ product: '/shop/:id' })
    let first = true
    routes.subscribe(() => (first ? void (first = false) : render.promise))
    const { committed, finished } = runtime.forApp(null).navigate('/shop/1')
    const order: string[] = []
    void committed.then(() => order.push('committed'))
    void finished.then(() => order.push('finished'))
    await committed
    await tasks(1)
    expect(order).toEqual(['committed'])
    render.resolve()
    await finished
    expect(order).toEqual(['committed', 'finished'])
  })

  it('after: mariner-helm:navigate on document, and the polite announcement (a new title, else the h1, else the path)', async () => {
    live('shop', { product: '/shop/:id' })
    await runtime.forApp(null).navigate('/shop/1').finished
    const region = document.querySelector('[data-mariner-announcer]')!
    expect(region.getAttribute('aria-live')).toBe('polite')
    expect(region.textContent).toBe('/shop/1')
    const heading = document.createElement('h1')
    heading.textContent = ' Product 2 '
    document.body.append(heading)
    await runtime.forApp(null).navigate('/shop/2').finished
    expect(region.textContent).toBe('Product 2')
    runtime.forApp('shop').subscribe(() => {
      document.title = 'Product 3 · Shop'
    })
    await runtime.forApp(null).navigate('/shop/3').finished
    expect(region.textContent).toBe('Product 3 · Shop')
    expect(document.querySelectorAll('[aria-live]')).toHaveLength(1)
  })

  it('a subscriber that throws is reported; the others get the route', async () => {
    const reported = errors()
    const routes = runtime.forApp('shop').defineRoutes({ product: '/shop/:id' })
    const error = new Error('render broke')
    let calls = 0
    routes.subscribe(() => {
      if (calls++) throw error
    })
    const { seen } = live('cart', { product: '/cart/:id' })
    const other: unknown[] = []
    routes.subscribe((match) => void other.push(match))
    await runtime.forApp(null).navigate('/shop/1').finished
    expect(other.at(-1)).toMatchObject({ name: 'product' })
    expect(seen).toEqual([null])
    expect(reported).toEqual([{ app: 'shop', phase: 'helm', error, info: 'subscriber' }])
  })

  it('a match is the same object while it is the same: another app navigating renders nothing here', async () => {
    const { seen } = live('shop', { product: '/shop/:id' })
    live('cart', { cart: '/cart/:step?' })
    await runtime.forApp(null).navigate('/cart').finished
    await runtime.forApp(null).navigate('/cart/2').finished
    expect(seen).toEqual([null])
  })
})

describe('matching, links and the page base', () => {
  it("href: a table's, and another app's by 'app:name'", () => {
    const routes = runtime.forApp('shop').defineRoutes({ product: '/shop/:id', search: '/search/:terms*' })
    expect(routes.href('product', { id: 'a b' })).toBe('/shop/a%20b')
    expect(routes.href('search', { terms: 'red/shoes' })).toBe('/search/red/shoes')
    expect(runtime.forApp('cart').href('shop:product', { id: '1' })).toBe('/shop/1')
    expect(() => runtime.forApp('cart').href('shop:basket')).toThrow('no route "shop:basket" on this page')
    expect(() => runtime.forApp('cart').href('nothing')).toThrow('no route "nothing"')
  })

  it("match: a URL or a path, the table's most specific route", () => {
    const routes = runtime.forApp('shop').defineRoutes({ product: '/shop/:id', fresh: '/shop/new' })
    expect(routes.match('/shop/new')).toEqual({ name: 'fresh', params: {}, search: '', data: undefined })
    expect(routes.match(new URL('http://localhost:3000/shop/1?x=1'))).toMatchObject({ name: 'product', search: '?x=1' })
    expect(routes.match('/cart')).toBeNull()
    expect(routes.names).toEqual(['product', 'fresh'])
  })

  it('the page base: from window.__MARINER__.helm.base, or setBase; routes match and hrefs are built under it', async () => {
    runtime.close()
    Object.assign(globalThis, { __MARINER__: { helm: { base: '/app/' } } })
    history.replaceState(null, '', '/app/shop/1')
    double = installNavigation()
    runtime = createRuntime()
    const { routes, seen } = live('shop', { product: '/shop/:id', home: '/' })
    expect(runtime.forApp(null).base).toBe('/app')
    expect(seen).toEqual([{ name: 'product', params: { id: '1' }, search: '', data: undefined }])
    expect(routes.href('home')).toBe('/app/')
    expect(routes.href('product', { id: '2' })).toBe('/app/shop/2')
    expect(routes.match('/app')).toMatchObject({ name: 'home' })
    expect(routes.match('/shop/1')).toBeNull()
    await runtime.forApp(null).navigate(routes.href('product', { id: '2' })).finished
    expect(seen.at(-1)).toMatchObject({ params: { id: '2' } })
    // Outside the base: no route, a page load
    double.click(link('/shop/3'))
    expect(double.loads.at(-1)?.url).toBe('http://localhost:3000/shop/3')

    runtime.forApp(null).setBase('/')
    expect(runtime.forApp(null).base).toBe('')
    expect(seen.at(-1)).toBeNull()
    expect(routes.href('product', { id: '2' })).toBe('/shop/2')
  })
})

describe("the page's map: window.__MARINER__.helm.routes (the apps' manifests), for href and route handles alone", () => {
  const withMap = (routes: Record<string, Record<string, string>>, base?: string) => {
    runtime.close()
    Object.assign(globalThis, { __MARINER__: { helm: { routes, ...(base && { base }) } } })
    double = installNavigation()
    runtime = createRuntime()
  }

  it('href to an app that is not on the page: its URL, under the page base; a bad pattern left out', async () => {
    withMap({ shop: { product: '/shop/:id', home: '/shop' }, bad: { broken: 'no-slash' } }, '/app')
    expect(runtime.forApp('cart').href('shop:product', { id: '7' })).toBe('/app/shop/7')
    expect(() => runtime.forApp('cart').href('bad:broken')).toThrow('no route "bad:broken" on this page')
    // Never matched: its URLs load the page (the app is not here to render them)
    double.click(link('/app/shop/7'))
    expect(double.loads.at(-1)?.url).toBe('http://localhost:3000/app/shop/7')
    expect(runtime.forApp('shop').match('/app/shop/7')).toBeNull()
    expect(runtime.inspect().tables()).toEqual([
      { app: 'shop', live: false, routes: { product: '/shop/:id', home: '/shop' }, fromMap: true },
    ])
  })

  it("the app's own registration comes first, and takes its routes out of the map's: one table of the app", () => {
    withMap({ shop: { product: '/shop/:id', home: '/shop', legacy: '/old' } })
    const { routes } = live('shop', { product: '/shop/:id', home: '/' })
    expect(runtime.inspect().tables()).toEqual([
      { app: 'shop', live: true, routes: { product: '/shop/:id', home: '/' } },
      // `home` differs (the map is older): kept, after the app's; `legacy` only the map has
      { app: 'shop', live: false, routes: { home: '/shop', legacy: '/old' }, fromMap: true },
    ])
    expect(runtime.forApp('cart').href('shop:home')).toBe('/')
    expect(runtime.forApp('cart').href('shop:legacy')).toBe('/old')
    expect(routes.match('/old')).toBeNull()
    expect(runtime.forApp('shop').match('/old')).toBeNull()
    runtime.forApp('shop').defineRoutes({ home: '/shop', legacy: '/old' })
    expect(
      runtime
        .inspect()
        .tables()
        .filter((table) => table.fromMap),
    ).toEqual([])
  })

  it('without routes in the page global, nothing is seeded', () => {
    withMap({})
    expect(runtime.inspect().tables()).toEqual([])
  })

  it("a route handle of an app not on the page: its href from the map's table, navigate a page load, get() by its pattern", async () => {
    withMap({ shop: { product: '/shop/:id', fresh: '/shop/new' } }, '/app')
    const product = runtime.forApp('cart').helm('shop:product')
    expect(product.pattern).toBe('/shop/:id')
    expect(product.href({ id: '7' })).toBe('/app/shop/7')
    expect(product.get()).toBeNull()
    product.navigate({ id: '7' })
    await tasks()
    expect(double.loads.at(-1)).toEqual({ url: 'http://localhost:3000/app/shop/7', type: 'push' })
    expect(double.intercepts).toEqual([])
    // At its URL (a page that loaded it): the map's table says the page is at the route, its most specific one
    runtime.close()
    history.replaceState(null, '', '/app/shop/7')
    withMap({ shop: { product: '/shop/:id', fresh: '/shop/new' } }, '/app')
    expect(runtime.forApp('cart').helm('shop:product').get()).toEqual({ params: { id: '7' }, data: undefined })
    history.replaceState(null, '', '/app/shop/new')
    withMap({ shop: { product: '/shop/:id', fresh: '/shop/new' } }, '/app')
    expect(runtime.forApp('cart').helm('shop:product').get()).toBeNull()
    expect(runtime.forApp('cart').helm('shop:fresh').get()).toEqual({ params: {}, data: undefined })
  })
})

describe("route handles: helm('app:name'), any app's route by name from any app", () => {
  it('its key, app, name and pattern; href with its params; one handle per app and key', () => {
    runtime.forApp('shop').defineRoutes({ product: '/shop/:id', search: '/search/:terms*' })
    const product = runtime.forApp('cart').helm('shop:product')
    expect(product).toMatchObject({ key: 'shop:product', app: 'shop', name: 'product', pattern: '/shop/:id' })
    expect(product.href({ id: 'a b' })).toBe('/shop/a%20b')
    expect(runtime.forApp('cart').helm('shop:search').href({ terms: 'red/shoes' })).toBe('/search/red/shoes')
    expect(runtime.forApp('cart').helm('shop:product')).toBe(product)
    expect(runtime.forApp('deals').helm('shop:product')).not.toBe(product)
    expect(() => runtime.forApp('cart').helm('product')).toThrow('"product" is not a route key (\'app:name\')')
    expect(() => runtime.forApp('cart').helm('/shop/1')).toThrow('is not a route key')
  })

  it('navigate(params, options): a navigation to it as the app the handle is attributed to', async () => {
    live('shop', { product: '/shop/:id' })
    const product = runtime.forApp('cart').helm('shop:product')
    const done = navigated()
    const { finished } = product.navigate({ id: '3' }, { state: { from: 'cart' } })
    expect(await done).toMatchObject({ to: 'http://localhost:3000/shop/3', app: 'cart', type: 'push' })
    expect((await finished).path).toBe('/shop/3')
    expect(runtime.forApp('cart').state()).toEqual({ from: 'cart' })
    await product.navigate({ id: '4' }, { replace: true }).finished
    expect(runtime.inspect().log().at(-1)).toMatchObject({ to: 'http://localhost:3000/shop/4', type: 'replace' })
  })

  it("get() and peek(): the route's params (and its loader's data) while the page is at it, else null; the same object while equal", async () => {
    live(
      'shop',
      { product: '/shop/:id', fresh: '/shop/new', home: '/shop' },
      { load: { product: async ({ params }: { params: { id: string } }) => `product ${params.id}` } },
    )
    const product = runtime.forApp('cart').helm('shop:product')
    expect(product.get()).toBeNull()
    await runtime.forApp(null).navigate('/shop/5').finished
    const at = product.get()
    expect(at).toEqual({ params: { id: '5' }, data: 'product 5' })
    expect(product.peek()).toBe(at)
    // The search alone: the same match, the same object
    await runtime.forApp(null).navigate('/shop/5?tab=2').finished
    expect(product.get()).toBe(at)
    // The table's most specific route: /shop/new is fresh, not a product
    await runtime.forApp(null).navigate('/shop/new').finished
    expect(product.get()).toBeNull()
    expect(runtime.forApp('cart').helm('shop:fresh').get()).toEqual({ params: {}, data: undefined })
  })

  it('subscribe: at once, then after each change only; another app navigating elsewhere calls nothing', async () => {
    live('shop', { product: '/shop/:id', home: '/shop' })
    live('blog', { post: '/blog/:slug' })
    const seen: unknown[] = []
    const stop = runtime
      .forApp('cart')
      .helm('shop:product')
      .subscribe((match) => void seen.push(match))
    expect(seen).toEqual([null])
    await runtime.forApp(null).navigate('/blog/a').finished
    await runtime.forApp(null).navigate('/blog/b').finished
    expect(seen).toEqual([null])
    await runtime.forApp(null).navigate('/shop/1').finished
    await runtime.forApp(null).navigate('/shop/1?tab=2').finished
    await runtime.forApp(null).navigate('/shop/2').finished
    await runtime.forApp(null).navigate('/shop').finished
    expect(seen).toEqual([
      null,
      { params: { id: '1' }, data: undefined },
      { params: { id: '2' }, data: undefined },
      null,
    ])
    stop()
    stop()
    await runtime.forApp(null).navigate('/shop/3').finished
    expect(seen).toHaveLength(4)
  })

  it("a subscription never makes the route's app live; the commit waits for the promise its subscriber returns", async () => {
    runtime.forApp('shop').defineRoutes({ product: '/shop/:id' })
    const render = Promise.withResolvers<void>()
    let first = true
    runtime
      .forApp('cart')
      .helm('shop:product')
      .subscribe(() => (first ? void (first = false) : render.promise))
    double.click(link('/shop/1'))
    expect(double.loads).toEqual([{ url: 'http://localhost:3000/shop/1', type: 'push' }])
    expect(runtime.inspect().tables()).toEqual([{ app: 'shop', live: false, routes: { product: '/shop/:id' } }])

    live('shop', { product: '/shop/:id' })
    const { committed, finished } = runtime.forApp(null).navigate('/shop/1')
    const order: string[] = []
    void finished.then(() => order.push('finished'))
    await committed
    await tasks(1)
    expect(order).toEqual([])
    render.resolve()
    await finished
    expect(order).toEqual(['finished'])
  })

  it('before any table has the name: no pattern, null, href and navigate throw; a table registered later is followed at once', async () => {
    history.replaceState(null, '', '/shop/9')
    runtime.close()
    double = installNavigation()
    runtime = createRuntime()
    const product = runtime.forApp('cart').helm('shop:product')
    expect(product.pattern).toBeUndefined()
    expect(product.get()).toBeNull()
    expect(() => product.href({ id: '1' })).toThrow('no route "shop:product" on this page')
    expect(() => product.navigate({ id: '1' })).toThrow('no route "shop:product" on this page')
    const seen: unknown[] = []
    product.subscribe((match) => void seen.push(match))
    runtime.forApp('shop').defineRoutes({ product: '/shop/:id' })
    expect(product.pattern).toBe('/shop/:id')
    expect(seen).toEqual([null, { params: { id: '9' }, data: undefined }])
  })

  it("a subscriber that throws is reported as its app's; get() inside a Lighthouse computed is a dependency", async () => {
    const reported = errors()
    live('shop', { product: '/shop/:id' })
    const error = new Error('render broke')
    let calls = 0
    const stop = runtime
      .forApp('cart')
      .helm('shop:product')
      .subscribe(() => {
        if (calls++) throw error
      })
    const { computed } = await import('../lighthouse/index')
    const id = computed(() => runtime.forApp(null).helm('shop:product').get()?.params.id ?? 'none')
    expect(id.get()).toBe('none')
    await runtime.forApp(null).navigate('/shop/8').finished
    expect(id.get()).toBe('8')
    // (An earlier test's subscriptions live on in the page's Lighthouse graph: only this test's error)
    expect(reported.filter((detail) => detail.error === error)).toEqual([
      { app: 'cart', phase: 'helm', error, info: 'subscriber' },
    ])
    stop()
  })
})

describe('diagnostics', () => {
  it('in development, two live apps matching one URL warn once per URL and pair', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    live('shop', { product: '/shop/:id' })
    live('deals', { item: '/shop/:slug' })
    live('cart', { cart: '/cart' })
    for (const to of ['/shop/1', '/shop/2', '/shop/1', '/cart']) await runtime.forApp(null).navigate(to).finished
    expect(warn.mock.calls.map(([message]) => message)).toEqual([
      '[mariner] helm: /shop/1 matches routes of shop and deals: both render there',
      '[mariner] helm: /shop/2 matches routes of shop and deals: both render there',
    ])
  })

  it('inspect: the tables, the live apps’ matches, the last 50 navigations, subscribe', async () => {
    live('shop', { product: '/shop/:id' })
    runtime.forApp('blog').defineRoutes({ post: '/blog/:slug' })
    const changes = vi.fn()
    const inspector = runtime.inspect()
    inspector.subscribe(changes)
    expect(inspector.tables()).toEqual([
      { app: 'shop', live: true, routes: { product: '/shop/:id' } },
      { app: 'blog', live: false, routes: { post: '/blog/:slug' } },
    ])
    await runtime.forApp('shop').navigate('/shop/1').finished
    expect(inspector.matches()).toEqual([{ app: 'shop', name: 'product', params: { id: '1' } }])
    expect(inspector.log()).toEqual([
      {
        from: 'http://localhost:3000/',
        to: 'http://localhost:3000/shop/1',
        type: 'push',
        app: 'shop',
        status: 'committed',
        ms: expect.any(Number),
        at: expect.any(Number),
      },
    ])
    expect(changes).toHaveBeenCalled()
    for (let i = 0; i < LOG_SIZE + 5; i++) await runtime.forApp(null).navigate(`/shop/${i}`, { replace: true }).finished
    const log = inspector.log()
    expect(log).toHaveLength(LOG_SIZE)
    expect(log[0].to).toBe('http://localhost:3000/shop/5')
    expect(runtime.forApp('shop').inspect()).toBe(inspector)
  })
})

describe("what the histories use (vue-router's and React Router's): go, ask, settled, setState, match", () => {
  it("go(delta): a traversal to the entry by its key, its promises the navigation's; 0 at once; a newer go() rejects the older's", async () => {
    const { seen } = live('shop', { product: '/shop/:id' })
    await runtime.forApp(null).navigate('/shop/1').finished
    await runtime.forApp(null).navigate('/shop/2').finished
    const shop = runtime.forApp('shop')
    expect(await shop.go(0).committed).toMatchObject({ path: '/shop/2' })
    const back = shop.go(-1)
    expect(await back.committed).toMatchObject({ path: '/shop/1', type: 'traverse', index: 1 })
    expect(await back.finished).toMatchObject({ path: '/shop/1' })
    expect(seen.at(-1)?.params.id).toBe('1')
    expect(runtime.inspect().log().at(-1)).toMatchObject({ type: 'traverse', app: 'shop', status: 'committed' })
    // Two at once: the older's promises rejected (its traversal is the browser's still), the newer's its entry's
    const older = shop.go(1)
    const newer = shop.go(-1)
    await expect(older.committed).rejects.toThrow('a newer go() took its place')
    expect(await newer.finished).toMatchObject({ path: '/', index: 0 })
  })

  it('go(delta) between URLs no live app has a route at: done as the browser did it, the route following', async () => {
    const { stop } = live('shop', { product: '/shop/:id' })
    await runtime.forApp(null).navigate('/shop/1').finished
    await runtime.forApp(null).navigate('/shop/2').finished
    stop()
    const back = runtime.forApp('shop').go(-1)
    expect(await back.finished).toMatchObject({ path: '/shop/1', type: 'traverse' })
    expect(runtime.inspect().log().at(-1)).toMatchObject({ to: 'http://localhost:3000/shop/2', type: 'push' })
  })

  it('ask(to): the guards about a navigation not started; approved, the next navigation there skips them', async () => {
    live('shop', { product: '/shop/:id' })
    const shop = runtime.forApp('shop')
    expect(await shop.ask('/shop/1')).toBe(true)
    let allow = false
    const guard = vi.fn((_navigation: PendingNavigation) => allow)
    runtime.forApp('cart').addGuard(guard)
    expect(await shop.ask('/shop/1', { info: 'why' })).toBe(false)
    expect(guard).toHaveBeenCalledWith(
      expect.objectContaining({ to: new URL('http://localhost:3000/shop/1'), app: 'shop', type: 'push', info: 'why' }),
    )
    // Not a navigation, but the app's refused one: logged as such
    expect(path()).toBe('/')
    expect(runtime.inspect().log()).toEqual([
      expect.objectContaining({
        to: 'http://localhost:3000/shop/1',
        app: 'shop',
        status: 'refused',
        refusedBy: 'cart',
      }),
    ])
    allow = true
    expect(await shop.ask('/shop/1')).toBe(true)
    expect(guard).toHaveBeenCalledTimes(2)
    await shop.navigate('/shop/1').finished
    expect(guard).toHaveBeenCalledTimes(2)
    // An approval is for that URL from that route, once
    expect(await shop.ask('/shop/2')).toBe(true)
    await shop.navigate('/shop/3').finished
    expect(guard).toHaveBeenCalledTimes(4)
    // A URL no live app has: nothing to ask
    expect(await shop.ask('/blog/1')).toBe(true)
    expect(guard).toHaveBeenCalledTimes(4)
  })

  it('ask(to): a navigation starting meanwhile answers it false', async () => {
    live('shop', { product: '/shop/:id' })
    const wait = Promise.withResolvers<boolean>()
    runtime.forApp('cart').addGuard((navigation) => (navigation.to.pathname === '/shop/1' ? wait.promise : true))
    const asked = runtime.forApp('shop').ask('/shop/1')
    await runtime.forApp(null).navigate('/shop/2').finished
    wait.resolve(true)
    expect(await asked).toBe(false)
  })

  it('settled(): the route once no navigation is in progress (one queued, its guards, its commit)', async () => {
    live('shop', { product: '/shop/:id' })
    const shop = runtime.forApp('shop')
    expect(await shop.settled()).toBe(shop.route())
    const wait = Promise.withResolvers<boolean>()
    runtime.forApp('cart').addGuard(() => wait.promise)
    void shop.navigate('/shop/1').committed.catch(() => {})
    let settled: Route | undefined
    void shop.settled().then((route) => (settled = route))
    await tasks()
    expect(settled).toBeUndefined()
    wait.resolve(false)
    await tasks()
    expect(settled).toMatchObject({ path: '/' })
  })

  it("setState(state): the app's part of the current entry, without a navigation; the others' kept; undefined removes it", async () => {
    live('shop', { product: '/shop/:id' })
    await runtime.forApp('cart').navigate('/shop/1', { state: { from: 'cart' } }).finished
    const entries = double.entries().length
    runtime.forApp('shop').setState({ scroll: 4 })
    expect(runtime.forApp('shop').state()).toEqual({ scroll: 4 })
    expect(runtime.forApp('cart').state()).toEqual({ from: 'cart' })
    runtime.forApp('cart').setState(undefined)
    expect(double.currentEntry.getState()).toEqual({ mariner: { s: { shop: { scroll: 4 } } } })
    expect(double.entries()).toHaveLength(entries)
    expect(runtime.inspect().log()).toHaveLength(1)
  })

  it("a replace keeps the other apps' state in the entry: one app's navigation never drops another's", async () => {
    live('shop', { product: '/shop/:id' })
    await runtime.forApp('cart').navigate('/shop/1', { state: { from: 'cart' } }).finished
    await runtime.forApp('shop').navigate('/shop/2', { replace: true, state: { scroll: 1 } }).finished
    expect(runtime.forApp('cart').state()).toEqual({ from: 'cart' })
    expect(runtime.forApp('shop').state()).toEqual({ scroll: 1 })
    // A push starts a new entry with its own state only
    await runtime.forApp('shop').navigate('/shop/3', { state: { scroll: 2 } }).finished
    expect(runtime.forApp('cart').state()).toBeUndefined()
  })

  it("match(url): the app's tables, newest first: the name and params, null off them", () => {
    runtime.forApp('shop').defineRoutes({ product: '/shop/:id' })
    runtime.forApp('shop').register({ deal: '/shop/deal' })
    const shop = runtime.forApp('shop')
    expect(shop.match('/shop/deal')).toEqual({ name: 'deal', params: {} })
    expect(shop.match(new URL('http://localhost:3000/shop/7?x=1'))).toEqual({ name: 'product', params: { id: '7' } })
    expect(shop.match('/blog/1')).toBeNull()
    expect(runtime.forApp('blog').match('/shop/7')).toBeNull()
  })
})

describe('what the server rendered (server rendering, experimental)', () => {
  /** A page whose state scripts gave `shop` this Helm data (`seen`), as the page's Lighthouse restores it */
  const restoring = (data: Record<string, unknown>, base?: string) => {
    runtime.close()
    const graph = createLighthouse()
    graph.restore!('shop', {}, [[HELM_DATA, data]])
    vi.spyOn(lighthouseCore, 'serverValue').mockImplementation((app, key) => graph.serverValue!(app, key))
    if (base !== undefined) (globalThis as { __MARINER__?: object }).__MARINER__ = { helm: { base } }
    runtime = createRuntime({ lighthouse: (app) => graph.forApp(app) })
  }

  it("takes the app's loader data while the page is where the server rendered: no loader runs again", async () => {
    history.replaceState(null, '', '/shop/3?tab=specs')
    restoring({ path: '/shop/3', search: '?tab=specs', base: '', loaded: { product: 'server 3' } })
    const loader = vi.fn(async ({ params }: { params: { id: string } }) => `browser ${params.id}`)
    const { seen } = live('shop', { product: '/shop/:id' }, { load: { product: loader } })
    await tasks(1)
    expect(loader).not.toHaveBeenCalled()
    expect(seen).toEqual([{ name: 'product', params: { id: '3' }, search: '?tab=specs', data: 'server 3' }])
    // Another app's table gets none of it (the server rendered shop's alone)
    const other = runtime.forApp('deals').defineRoutes({ deal: '/shop/:id' })
    expect(other.current()).toEqual({ name: 'deal', params: { id: '3' }, search: '?tab=specs', data: undefined })
    // Navigating away and back runs the loader as before
    await runtime.forApp(null).navigate('/shop/4').finished
    expect(loader).toHaveBeenCalledTimes(1)
    expect(seen.at(-1)).toMatchObject({ params: { id: '4' }, data: 'browser 4' })
  })

  it('takes it with a trailing slash more or less too, which patterns ignore: a static host adds one', async () => {
    for (const [rendered, page] of [
      ['/shop/3', '/shop/3/'],
      ['/shop/3/', '/shop/3'],
    ]) {
      history.replaceState(null, '', page)
      restoring({ path: rendered, search: '', base: '', loaded: { product: 'server 3' } })
      const loader = vi.fn(async () => 'browser')
      const { seen } = live('shop', { product: '/shop/:id' }, { load: { product: loader } })
      await tasks(1)
      expect(loader).not.toHaveBeenCalled()
      expect(seen).toEqual([{ name: 'product', params: { id: '3' }, search: '', data: 'server 3' }])
    }
  })

  it('runs the loader where the page is not where the server rendered (another path, another search)', async () => {
    history.replaceState(null, '', '/shop/3')
    restoring({ path: '/shop/3', search: '?tab=specs', base: '', loaded: { product: 'server 3' } })
    const loader = vi.fn(async () => 'browser')
    live('shop', { product: '/shop/:id' }, { load: { product: loader } })
    await tasks(1)
    expect(loader).toHaveBeenCalledTimes(1)
  })

  it("takes the server's base when the page gives none, and keeps its own otherwise", async () => {
    history.replaceState(null, '', '/store/shop/3')
    restoring({ path: '/shop/3', search: '', base: '/store', loaded: { product: 'server 3' } })
    const { seen } = live('shop', { product: '/shop/:id' }, { load: { product: async () => 'browser' } })
    expect(runtime.forApp(null).base).toBe('/store')
    expect(seen.at(-1)).toEqual({ name: 'product', params: { id: '3' }, search: '', data: 'server 3' })

    restoring({ path: '/shop/3', search: '', base: '/store' }, '/other')
    live('shop', { product: '/shop/:id' })
    expect(runtime.forApp(null).base).toBe('/other')
  })
})
