// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LighthouseErrorDetail, NavigatorErrorDetail } from '../navigator/types'
import { createRuntime, LOG_SIZE } from './runtime'
import type { Beacon, Lighthouse, LogEntry } from './types'

/** A runtime of its own (a page's), and its unattributed functions */
const fresh = () => {
  const runtime = createRuntime()
  return { runtime, page: runtime.forApp(null) }
}

/** The Lighthouse `mariner:error`s dispatched on `document` from now on */
const lighthouseErrors = () => {
  const details: LighthouseErrorDetail[] = []
  const listener = (event: CustomEvent<NavigatorErrorDetail>) => {
    if (event.detail.phase === 'lighthouse') details.push(event.detail)
  }
  document.addEventListener('mariner:error', listener)
  cleanups.push(() => document.removeEventListener('mariner:error', listener))
  return details
}

const cleanups: (() => void)[] = []

/** Keeps the console quiet for the errors a test causes on purpose */
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})

const production = () => {
  const before = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  cleanups.push(() => {
    process.env.NODE_ENV = before
  })
}

/** What the page's import map notes for Lighthouse (`window.__MARINER__.lighthouse`) */
const notes = (lighthouse: Record<string, unknown>) => {
  Object.assign(globalThis, { __MARINER__: { lighthouse } })
  cleanups.push(() => Reflect.deleteProperty(globalThis, '__MARINER__'))
}

type CartItem = { id: string; price: number }
const compass: CartItem = { id: 'compass', price: 24 }

/** The cart's actions as another app types them (`lighthouse<CartItem[], CartActions>('cart')`) */
type CartActions = { add: (items: CartItem[], item: CartItem) => CartItem[]; clear: () => CartItem[] }

/** app1's cart: owned by app1, with its actions */
const defineCart = (app1: Lighthouse, options: { owner?: string | string[] } = { owner: 'app1' }) =>
  app1.defineBeacon('cart', {
    initial: [] as CartItem[],
    ...options,
    actions: {
      add: (items, item: CartItem) => [...items, item],
      clear: () => [],
    },
  })

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

describe('beacons', () => {
  it('a beacon read before any app defined it is undefined until then; the first definition wins', () => {
    const { page, runtime } = fresh()
    const reader = page.lighthouse<number>('count')
    const seen: (number | undefined)[] = []
    reader.subscribe((value) => seen.push(value))
    expect(reader.get()).toBeUndefined()

    const owner = runtime.forApp('app1').defineBeacon('count', { initial: 1, owner: ['app1', 'app2'] })
    const later = runtime.forApp('app2').defineBeacon('count', { initial: 2, owner: ['app2', 'app1'] })

    expect(owner.get()).toBe(1)
    expect(later.get()).toBe(1)
    expect(reader.get()).toBe(1)
    expect(seen).toEqual([undefined, 1])
    expect(owner.owners).toEqual(['app1', 'app2'])
  })

  it("before its definition a beacon holds the import map's initial; the definition's initial replaces it", () => {
    notes({ initial: { cart: [], theme: 'dark' }, actions: { cart: ['add', 'clear'] } })
    const { runtime } = fresh()
    const app3 = runtime.forApp('app3')
    const cart = app3.lighthouse<CartItem[], CartActions>('cart')
    expect(cart.get()).toEqual([])
    expect(Object.isFrozen(cart.get())).toBe(true)
    expect(app3.lighthouse('theme').get()).toBe('dark')
    expect(app3.lighthouse('other').get()).toBeUndefined()
    // The map's action names are methods already: they do nothing until the definition is there
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(cart.clear()).toBe(false)
    expect(warn.mock.calls[0][0]).toContain('"cart".clear() did nothing: no app has defined it on the page yet')

    const defined = defineCart(runtime.forApp('app1'))
    expect(defined.get()).toEqual([])
    expect(defined).toBe(runtime.forApp('app1').lighthouse('cart'))
    expect(cart.clear()).toBe(true)
  })

  it('every app gets the same handle shape for a key, one handle per app', () => {
    const { page, runtime } = fresh()
    const app1 = runtime.forApp('app1')
    expect(app1.lighthouse('cart')).toBe(app1.lighthouse('cart'))
    expect(runtime.forApp('app1')).toBe(app1)
    defineCart(app1)
    const handle = page.lighthouse('cart')
    expect(Object.keys(handle).sort()).toEqual(Object.keys(app1.lighthouse('cart')).sort())
    expect(Object.keys(handle).sort()).toEqual(
      ['add', 'clear', 'get', 'key', 'owners', 'peek', 'pending', 'set', 'subscribe', 'update'].sort(),
    )
    expect(handle.key).toBe('cart')
    expect(handle.owners).toEqual(['app1'])
  })

  it('set and update notify subscribers; the same value (Object.is) does nothing', () => {
    const { page } = fresh()
    const beacon = page.defineBeacon('n', { initial: 0 })
    const seen: number[] = []
    beacon.subscribe((value) => seen.push(value))

    beacon.set(0)
    beacon.set(1)
    beacon.set(1)
    beacon.update((value) => value + 1)
    beacon.update((value) => value)

    expect(seen).toEqual([0, 1, 2])
    const nan = page.defineBeacon('nan', { initial: Number.NaN })
    const runs = vi.fn()
    nan.subscribe(runs)
    nan.set(Number.NaN)
    expect(runs).toHaveBeenCalledTimes(1)
  })

  it('is shallow: a new object notifies, the same object does not', () => {
    const { page } = fresh()
    const cart = page.defineBeacon('cart', { initial: { items: [] as string[] } })
    const seen = vi.fn()
    cart.subscribe(seen)
    const value = cart.get()
    cart.set(value)
    expect(seen).toHaveBeenCalledTimes(1)
    cart.update((current) => ({ ...current, items: [...current.items, 'a'] }))
    expect(seen).toHaveBeenCalledTimes(2)
    expect(cart.get().items).toEqual(['a'])
  })

  it('unsubscribing stops the calls; calling it again does nothing', () => {
    const { page } = fresh()
    const beacon = page.defineBeacon('n', { initial: 0 })
    const seen = vi.fn()
    const stop = beacon.subscribe(seen)
    stop()
    stop()
    beacon.set(1)
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('a subscriber reads other beacons untracked: only its own beacon calls it again', () => {
    const { page } = fresh()
    const a = page.defineBeacon('a', { initial: 0 })
    const b = page.defineBeacon('b', { initial: 0 })
    const seen = vi.fn(() => b.get())
    a.subscribe(seen)
    b.set(1)
    expect(seen).toHaveBeenCalledTimes(1)
    a.set(1)
    expect(seen).toHaveBeenCalledTimes(2)
  })

  it('a write before the definition is kept: the definition gives its initial only to a beacon never written', () => {
    const { page, runtime } = fresh()
    page.lighthouse<number>('n').set(5)
    expect(runtime.forApp('app1').defineBeacon('n', { initial: 0 }).get()).toBe(5)
  })
})

describe('actions', () => {
  it("any app calls them: they run the definition's code, the write is the caller's, and they say they ran", () => {
    const { runtime } = fresh()
    const cart = defineCart(runtime.forApp('app1'))
    const inspector = runtime.inspect()
    const app3 = runtime.forApp('app3').lighthouse<CartItem[], CartActions>('cart')
    const seen = vi.fn()
    cart.subscribe(seen)

    expect(app3.add(compass)).toBe(true)
    expect(cart.get()).toEqual([compass])
    expect(seen).toHaveBeenLastCalledWith([compass])
    expect(cart.add({ id: 'lantern', price: 17 })).toBe(true)
    expect(cart.get().map((item) => item.id)).toEqual(['compass', 'lantern'])

    expect(inspector.beacons()[0]).toMatchObject({ writer: 'app1', action: 'add' })
    expect(inspector.log()).toEqual([
      { type: 'write', key: 'cart', app: 'app3', at: expect.any(Number), action: 'add' },
      { type: 'write', key: 'cart', app: 'app1', at: expect.any(Number), action: 'add' },
    ])
  })

  it('an action that leaves the value as it was is logged all the same, and notifies no one', () => {
    const { runtime } = fresh()
    const cart = defineCart(runtime.forApp('app1'))
    const noop = runtime.forApp('app3').defineBeacon('noop', { initial: 1, actions: { same: (n) => n } })
    const inspector = runtime.inspect()
    const seen = vi.fn()
    cart.subscribe(seen)
    const empty = cart.get()
    expect(noop.same()).toBe(true)
    expect(cart.clear()).toBe(true)
    // `clear` returns a new empty array: a change
    expect(cart.get()).not.toBe(empty)
    expect(inspector.log()).toEqual([
      { type: 'write', key: 'noop', app: 'app3', at: expect.any(Number), action: 'same', same: true },
      { type: 'write', key: 'cart', app: 'app1', at: expect.any(Number), action: 'clear' },
    ])
    expect(seen).toHaveBeenCalledTimes(2)
  })

  it('a handle made before the definition gets the actions when the beacon is defined', () => {
    const { runtime } = fresh()
    const early = runtime.forApp('app3').lighthouse('cart') as unknown as Record<string, unknown>
    expect(early.add).toBeUndefined()
    defineCart(runtime.forApp('app1'))
    expect(early.add).toBeTypeOf('function')
    expect((early.add as (item: CartItem) => boolean)(compass)).toBe(true)
    expect(runtime.inspect().beacons()[0]).toMatchObject({ writer: 'app3', action: 'add', value: [compass] })
  })

  it('an unknown action does nothing (a development warning); production stays quiet', () => {
    quiet()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { runtime } = fresh()
    defineCart(runtime.forApp('app1'))
    // A second definition (a shared owner) with an action the first has not
    const second = runtime.forApp('app2').defineBeacon('cart', {
      initial: [] as CartItem[],
      owner: 'app1',
      actions: { reset: () => [] },
    })
    expect(second.reset()).toBe(false)
    expect(warn.mock.calls.at(-1)?.[0]).toContain('"cart".reset() did nothing: its definition has no such action')

    production()
    warn.mockClear()
    const { page } = fresh()
    expect(page.lighthouse<number, { inc: (n: number) => number }>('n').inc).toBeUndefined()
    notes({ actions: { n: ['inc'] } })
    expect(fresh().page.lighthouse<number, { inc: (n: number) => number }>('n').inc()).toBe(false)
    expect(warn).not.toHaveBeenCalled()
  })

  it("an action that throws is reported as the caller's (with the key and the action), never thrown at it", () => {
    quiet()
    const errors = lighthouseErrors()
    const { runtime } = fresh()
    const box = runtime.forApp('app1').defineBeacon('box', {
      initial: 0,
      actions: {
        put: (n, by: number) => {
          if (by < 0) throw new Error('negative')
          return n + by
        },
      },
    })
    const app3 = runtime.forApp('app3').lighthouse<number, { put: (n: number, by: number) => number }>('box')
    expect(app3.put(-1)).toBe(false)
    expect(box.get()).toBe(0)
    expect(errors).toEqual([expect.objectContaining({ app: 'app3', info: 'action', key: 'box', action: 'put' })])
    expect((errors[0].error as Error).message).toBe('negative')
    expect(app3.put(2)).toBe(true)
    expect(box.get()).toBe(2)
  })

  it('run untracked: an effect calling one does not depend on the beacon', () => {
    const { page } = fresh()
    const count = page.defineBeacon('count', { initial: 0, actions: { inc: (n) => n + 1 } })
    const trigger = page.defineBeacon('trigger', { initial: 0 })
    const runs = vi.fn(() => {
      trigger.get()
      count.inc()
    })
    page.effect(runs)
    count.inc()
    expect(runs).toHaveBeenCalledTimes(1)
    trigger.set(1)
    expect(runs).toHaveBeenCalledTimes(2)
    expect(count.get()).toBe(3)
  })

  it('an action named like a member of the beacon is not one (a development warning)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { page } = fresh()
    // Untyped, as a JavaScript app may call it (TypeScript refuses an action named set)
    const define = page.defineBeacon as (key: string, options: unknown) => Beacon<number>
    const beacon = define('n', { initial: 0, actions: { set: (n: number) => n + 1, inc: (n: number) => n + 1 } })
    beacon.set(5)
    expect(beacon.get()).toBe(5)
    expect(warn.mock.calls[0][0]).toContain('"n": an action may not be named set')
  })
})

describe('owners', () => {
  const owned = () => {
    const { runtime, page } = fresh()
    const cart = defineCart(runtime.forApp('app1'))
    return { runtime, page, cart, other: runtime.forApp('app2').lighthouse<CartItem[]>('cart') }
  }

  it("refuse another app's set: development reports it and throws it, the value stays; actions still work", () => {
    const console = vi.spyOn(globalThis.console, 'error')
    const errors = lighthouseErrors()
    const { cart, other, runtime } = owned()
    expect(other.owners).toEqual(['app1'])
    expect(() => other.set([compass])).toThrow('"cart" is owned by app1: app2 may not set it')
    expect(() => other.update(() => [])).toThrow('owned by app1')
    expect(cart.get()).toEqual([])
    // The same error as a mariner:error (the overlay lists it); not logged twice: the throw reaches the console
    expect(errors).toEqual([
      expect.objectContaining({ app: 'app2', info: 'owner', key: 'cart' }),
      expect.objectContaining({ app: 'app2', info: 'owner', key: 'cart' }),
    ])
    expect(console).not.toHaveBeenCalled()
    cart.set([compass])
    expect(other.get()).toEqual([compass])
    expect(runtime.forApp('app2').lighthouse<CartItem[], CartActions>('cart').clear()).toBe(true)
    expect(cart.get()).toEqual([])
  })

  it('production reports the refused set as owner and ignores it', () => {
    production()
    const errors = lighthouseErrors()
    const { cart, other } = owned()
    other.set([compass])
    expect(cart.get()).toEqual([])
    expect(errors).toEqual([expect.objectContaining({ app: 'app2', info: 'owner', key: 'cart' })])
  })

  it("the page's own (unattributed) writes are allowed; without owners anyone may write", () => {
    const { page, cart, runtime } = owned()
    page.lighthouse<CartItem[]>('cart').set([compass])
    expect(cart.get()).toEqual([compass])
    const open = runtime.forApp('app1').defineBeacon('open', { initial: false })
    expect(open.owners).toBeNull()
    runtime.forApp('app2').lighthouse<boolean>('open').set(true)
    expect(open.get()).toBe(true)
  })

  it('shared ownership: another listed owner defining it with the same list may set it; its own definition is ignored', () => {
    quiet()
    const errors = lighthouseErrors()
    const { runtime } = fresh()
    const first = runtime.forApp('app1').defineBeacon('user', { initial: 'none', owner: ['app1', 'auth'] })
    const second = runtime.forApp('auth').defineBeacon('user', { initial: 'other', owner: ['auth', 'app1', 'auth'] })
    expect(second.get()).toBe('none')
    second.set('ivan')
    expect(first.get()).toBe('ivan')
    expect(errors).toEqual([])
    expect(runtime.inspect().beacons()[0]).toMatchObject({ definer: 'app1', owners: ['app1', 'auth'] })
  })

  it('a definition whose owners differ, or leave its app out, is reported (owner); the first one stays', () => {
    quiet()
    const errors = lighthouseErrors()
    const { runtime } = fresh()
    defineCart(runtime.forApp('app1'))
    defineCart(runtime.forApp('app2'), { owner: ['app1', 'app2'] })
    defineCart(runtime.forApp('app3'), { owner: 'app1' })
    defineCart(runtime.forApp('app4'), {})
    runtime.forApp('app5').defineBeacon('left-out', { initial: 0, owner: 'app6' })
    expect(errors.map(({ app, info, key }) => [app, info, key])).toEqual([
      ['app2', 'owner', 'cart'],
      ['app3', 'owner', 'cart'],
      ['app4', 'owner', 'cart'],
      ['app5', 'owner', 'left-out'],
    ])
    expect((errors[0].error as Error).message).toBe(
      'mariner lighthouse: "cart": app2 defines it with owners app1, app2, app1 with app1: every app defining a beacon must be one of its owners and list the same ones',
    )
    expect((errors[2].error as Error).message).toContain('app4 defines it with owners none (anyone)')
    expect((errors[3].error as Error).message).toBe(
      'mariner lighthouse: "left-out": app5 defines it, but its owners (app6) leave app5 out',
    )
    expect(runtime.forApp('app1').lighthouse('cart').owners).toEqual(['app1'])
  })

  it('two apps defining a beacon without owners: the second is reported (only listed owners share one)', () => {
    quiet()
    const errors = lighthouseErrors()
    const { runtime } = fresh()
    runtime.forApp('app1').defineBeacon('theme', { initial: 'light' })
    runtime.forApp('app2').defineBeacon('theme', { initial: 'dark' })
    expect(errors).toEqual([expect.objectContaining({ app: 'app2', info: 'owner', key: 'theme' })])
    expect(runtime.forApp('app2').lighthouse('theme').get()).toBe('light')
  })

  it('the same app defining it again (a hot update) takes its new actions; the value stays', () => {
    const { runtime } = fresh()
    const app1 = runtime.forApp('app1')
    const count = app1.defineBeacon('count', { initial: 0, actions: { inc: (n) => n + 1 } })
    count.inc()
    app1.defineBeacon('count', { initial: 0, actions: { inc: (n) => n + 10 } })
    count.inc()
    expect(count.get()).toBe(11)
  })

  it('different action names in two definitions: a development warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { runtime } = fresh()
    runtime.forApp('app1').defineBeacon('n', { initial: 0, owner: ['app1', 'app2'], actions: { inc: (n) => n + 1 } })
    runtime.forApp('app2').defineBeacon('n', { initial: 0, owner: ['app1', 'app2'], actions: { dec: (n) => n - 1 } })
    expect(warn.mock.calls[0][0]).toBe(
      '[mariner] lighthouse: "n": app2 defines the actions dec, app1 (whose definition runs) inc',
    )
  })
})

describe('computed, effect, batch, untracked', () => {
  it('computed is lazy and cached: computed when read, again only after what it read changed', () => {
    const { page } = fresh()
    const a = page.defineBeacon('a', { initial: 1 })
    const getter = vi.fn(() => a.get() * 2)
    const double = page.computed(getter)
    expect(getter).not.toHaveBeenCalled()

    expect(double.get()).toBe(2)
    expect(double.peek()).toBe(2)
    expect(getter).toHaveBeenCalledTimes(1)
    a.set(2)
    expect(getter).toHaveBeenCalledTimes(1)
    expect(double.get()).toBe(4)
    expect(getter).toHaveBeenCalledTimes(2)
  })

  it('a computed subscription runs only when the computed value changes', () => {
    const { page } = fresh()
    const n = page.defineBeacon('n', { initial: 1 })
    const parity = page.computed(() => n.get() % 2)
    const seen: number[] = []
    parity.subscribe((value) => seen.push(value))
    n.set(3)
    n.set(4)
    expect(seen).toEqual([1, 0])
  })

  it('effect runs now and after each change; its cleanup runs before each re-run and on stop', () => {
    const { page } = fresh()
    const n = page.defineBeacon('n', { initial: 0 })
    const calls: string[] = []
    const stop = page.effect(() => {
      const value = n.get()
      calls.push(`run ${value}`)
      return () => calls.push(`cleanup ${value}`)
    })
    n.set(1)
    stop()
    stop()
    n.set(2)
    expect(calls).toEqual(['run 0', 'cleanup 0', 'run 1', 'cleanup 1'])
  })

  it('batch runs the effects once, at its end, and returns the result', () => {
    const { page } = fresh()
    const a = page.defineBeacon('a', { initial: 0 })
    const b = page.defineBeacon('b', { initial: 0 })
    const runs = vi.fn(() => a.get() + b.get())
    page.effect(runs)

    const result = page.batch(() => {
      a.set(1)
      b.set(2)
      a.set(3)
      return 'done'
    })

    expect(result).toBe('done')
    expect(runs).toHaveBeenCalledTimes(2)
    expect(runs).toHaveLastReturnedWith(5)
  })

  it('a value changed and back within a batch runs nothing', () => {
    const { page } = fresh()
    const a = page.defineBeacon('a', { initial: 0 })
    const runs = vi.fn(() => a.get())
    page.effect(runs)
    page.batch(() => {
      a.set(1)
      a.set(0)
    })
    expect(runs).toHaveBeenCalledTimes(1)
  })

  it('untracked reads are no dependency', () => {
    const { page } = fresh()
    const a = page.defineBeacon('a', { initial: 0 })
    const b = page.defineBeacon('b', { initial: 0 })
    const runs = vi.fn(() => a.get() + page.untracked(() => b.get()))
    page.effect(runs)
    b.set(1)
    expect(runs).toHaveBeenCalledTimes(1)
    a.set(1)
    expect(runs).toHaveLastReturnedWith(2)
  })

  it('an effect created inside another one is independent', () => {
    const { page } = fresh()
    const outer = page.defineBeacon('outer', { initial: 0 })
    const inner = page.defineBeacon('inner', { initial: 0 })
    const innerRuns = vi.fn(() => inner.get())
    let stopInner = () => {}
    page.effect(() => {
      outer.get()
      stopInner = page.effect(innerRuns)
      return stopInner
    })
    outer.set(1)
    inner.set(1)
    expect(innerRuns).toHaveBeenCalledTimes(3)
    stopInner()
    inner.set(2)
    expect(innerRuns).toHaveBeenCalledTimes(3)
  })
})

describe('errors never cross apps', () => {
  it('a throwing effect, subscriber and listener: the writer goes on, the others still run, each reported with its app', () => {
    quiet()
    const errors = lighthouseErrors()
    const { runtime } = fresh()
    const app1 = runtime.forApp('app1')
    const app2 = runtime.forApp('app2')
    const app3 = runtime.forApp('app3')
    const cart = app1.defineBeacon('cart', { initial: 0 })
    const before = vi.fn()
    const after = vi.fn()

    app2.lighthouse('cart').subscribe(before)
    app3.effect(() => {
      if (app3.lighthouse<number>('cart').get() > 0) throw new Error('effect broke')
    })
    app3.lighthouse<number>('cart').subscribe((value) => {
      if (value > 0) throw new Error('subscriber broke')
    })
    app2.lighthouse('cart').subscribe(after)

    expect(() => cart.set(1)).not.toThrow()
    expect(before).toHaveBeenLastCalledWith(1)
    expect(after).toHaveBeenLastCalledWith(1)
    expect(errors).toEqual([
      expect.objectContaining({ app: 'app3', phase: 'lighthouse', info: 'effect' }),
      expect.objectContaining({ app: 'app3', phase: 'lighthouse', info: 'subscriber', key: 'cart' }),
    ])
    expect((errors[0].error as Error).message).toBe('effect broke')
    expect((errors[1].error as Error).message).toBe('subscriber broke')
    // Development: on the console too
    expect(console.error).toHaveBeenCalledTimes(2)

    const heard = vi.fn()
    app3.on('ping', () => {
      throw new Error('listener broke')
    })
    app2.on('ping', heard)
    expect(() => app1.emit('ping', 1)).not.toThrow()
    expect(heard).toHaveBeenCalledWith(1, { app: 'app1', at: expect.any(Number) })
    expect(errors[2]).toMatchObject({ app: 'app3', info: 'listener', event: 'ping' })

    // The broken effect runs again after the next change
    cart.set(2)
    expect(errors.map(({ info }) => info)).toEqual(['effect', 'subscriber', 'listener', 'effect', 'subscriber'])
  })

  it("a computed's error goes to whoever reads it; a subscription to it reports it with the computed's app", () => {
    quiet()
    const errors = lighthouseErrors()
    const { runtime } = fresh()
    const n = runtime.forApp('app1').defineBeacon('n', { initial: 0 })
    const broken = runtime.forApp('app2').computed(() => {
      if (n.get() > 0) throw new Error('getter broke')
      return n.get()
    })
    const seen = vi.fn()
    runtime
      .forApp('app3')
      .computed(() => broken.get())
      .subscribe(seen)
    broken.subscribe(seen)

    n.set(1)
    expect(() => broken.get()).toThrow('getter broke')
    expect(errors.map(({ app, info }) => [app, info])).toEqual([
      ['app3', 'computed'],
      ['app2', 'computed'],
    ])
    n.set(0)
    expect(broken.get()).toBe(0)
    expect(seen).toHaveBeenLastCalledWith(0)
  })

  it('an effect cleanup that throws is reported; the effect still runs again', () => {
    quiet()
    const errors = lighthouseErrors()
    const { page } = fresh()
    const n = page.defineBeacon('n', { initial: 0 })
    const runs = vi.fn()
    page.effect(() => {
      runs(n.get())
      return () => {
        throw new Error('cleanup broke')
      }
    })
    n.set(1)
    expect(runs).toHaveBeenLastCalledWith(1)
    expect(errors).toEqual([expect.objectContaining({ app: null, info: 'effect' })])
  })

  it('carries the release of the failing app when the page knows it; production stays off the console', () => {
    production()
    const log = quiet()
    const errors = lighthouseErrors()
    Object.assign(globalThis, { __MARINER__: { releases: { app3: 'pr-7' } } })
    cleanups.push(() => Reflect.deleteProperty(globalThis, '__MARINER__'))
    const { runtime } = fresh()
    runtime.forApp('app3').effect(() => {
      throw new Error('broke')
    })
    expect(errors[0]).toMatchObject({ app: 'app3', release: 'pr-7' })
    expect(log).not.toHaveBeenCalled()
  })
})

describe('the development freeze', () => {
  it('freezes the values set (initial values and what actions return too), deeply: a change inside one throws', () => {
    const { page } = fresh()
    const cart = page.defineBeacon('cart', {
      initial: { items: [{ id: 1 }], meta: { open: true } },
      actions: { add: (cart, id: number) => ({ ...cart, items: [...cart.items, { id }] }) },
    })
    expect(() => cart.get().items.push({ id: 2 })).toThrow(TypeError)
    expect(() => {
      cart.get().meta.open = false
    }).toThrow(TypeError)

    const next = { items: [{ id: 3 }], meta: { open: false } }
    cart.set(next)
    expect(Object.isFrozen(next.items[0])).toBe(true)
    cart.add(4)
    expect(Object.isFrozen(cart.get().items[1])).toBe(true)
    // An action that changes the value it got throws: reported, the value stays
    quiet()
    const errors = lighthouseErrors()
    const pushing = page.defineBeacon('list', {
      initial: [1],
      actions: {
        push: (list) => {
          list.push(2)
          return list
        },
      },
    })
    expect(pushing.push()).toBe(false)
    expect(errors[0]).toMatchObject({ info: 'action', key: 'list', action: 'push' })
  })

  it('freezes plain objects and arrays only, and is safe for cycles', () => {
    const { page } = fresh()
    const map = new Map<string, number>()
    const cyclic: Record<string, unknown> = { map, date: new Date(0) }
    cyclic.self = cyclic
    page.lighthouse('cyclic').set(cyclic)
    expect(Object.isFrozen(cyclic)).toBe(true)
    map.set('still', 1)
    expect(map.get('still')).toBe(1)
  })

  it('freezes nothing in production', () => {
    production()
    const { page } = fresh()
    const value = { items: [1] }
    page.defineBeacon('cart', { initial: value })
    value.items.push(2)
    expect(Object.isFrozen(value)).toBe(false)
    expect(page.lighthouse<{ items: number[] }>('cart').get().items).toEqual([1, 2])
  })
})

describe('events', () => {
  it('on gets the payload and the emitter; off stops it; payloads are neither frozen nor stored', () => {
    const { runtime, page } = fresh()
    const heard: unknown[] = []
    const off = page.on('cart:add', (payload, meta) => heard.push([payload, meta.app]))
    const payload = { id: 1 }
    runtime.forApp('app1').emit('cart:add', payload)
    off()
    off()
    page.emit('cart:add', { id: 2 })
    expect(heard).toEqual([[payload, 'app1']])
    expect(Object.isFrozen(payload)).toBe(false)
    // No listener: nothing happens
    expect(() => page.emit('nobody', 1)).not.toThrow()
  })

  it('a listener added while an event is emitted hears the next one only', () => {
    const { page } = fresh()
    const late = vi.fn()
    page.on('e', () => page.on('e', late))
    page.emit('e')
    expect(late).not.toHaveBeenCalled()
    page.emit('e')
    expect(late).toHaveBeenCalledTimes(1)
  })
})

describe('inspect', () => {
  it('lists the beacons with their definer, owners, actions, value, writer and subscribers and readers by app', () => {
    notes({ actions: { early: ['ping'] } })
    const { runtime } = fresh()
    const app1 = runtime.forApp('app1')
    const app2 = runtime.forApp('app2')
    const cart = app1.defineBeacon('cart', {
      initial: { items: 0 },
      owner: 'app1',
      actions: { add: (cart) => ({ items: cart.items + 1 }) },
    })
    app2.lighthouse('cart').subscribe(() => {})
    app2.lighthouse('cart').subscribe(() => {})
    app1.effect(() => cart.get())
    const total = app2.computed(() => cart.get().items)
    total.subscribe(() => {})
    runtime.forApp(null).lighthouse('early')

    const [beacon, early] = runtime.inspect().beacons()
    expect(beacon).toEqual({
      key: 'cart',
      defined: true,
      definer: 'app1',
      owners: ['app1'],
      actions: ['add'],
      tasks: [],
      pending: 0,
      value: { items: 0 },
      writer: 'app1',
      at: expect.any(Number),
      subscribers: [
        { app: 'app2', count: 2 },
        { app: 'app1', count: 1 },
      ],
      readers: [{ app: 'app2', count: 1 }],
    })
    expect(early).toEqual({
      key: 'early',
      defined: false,
      owners: null,
      actions: ['ping'],
      tasks: [],
      pending: 0,
      value: undefined,
      subscribers: [],
      readers: [],
    })
    runtime
      .forApp('app2')
      .lighthouse<{ items: number }, { add: (cart: { items: number }) => { items: number } }>('cart')
      .add()
    expect(runtime.inspect().beacons()[0]).toMatchObject({ writer: 'app2', action: 'add', value: { items: 1 } })
  })

  it('logs nothing until inspected; then writes (with the changed keys, the source, the action) and events', () => {
    const { runtime } = fresh()
    const app1 = runtime.forApp('app1')
    const panel = app1.defineBeacon('panel', {
      initial: { items: 0, open: false },
      actions: { toggle: (panel) => ({ ...panel, open: !panel.open }) },
    })
    const inspector = runtime.inspect()
    expect(inspector.log()).toEqual([])
    expect(inspector.recording).toBe(true)

    const live: (LogEntry | undefined)[] = []
    inspector.subscribe((entry) => live.push(entry))
    panel.update((value) => ({ ...value, items: 1 }))
    runtime.forApp('app2').emit('opened', true)
    runtime.forApp(null).defineBeacon('n', { initial: 1 })
    runtime.forApp('app3').lighthouse<unknown, { toggle: (panel: unknown) => unknown }>('panel').toggle()

    expect(inspector.log()).toEqual([
      { type: 'write', key: 'panel', app: 'app1', at: expect.any(Number), changed: ['items'] },
      { type: 'event', name: 'opened', app: 'app2', at: expect.any(Number) },
      { type: 'write', key: 'n', app: null, at: expect.any(Number), source: 'init' },
      { type: 'write', key: 'panel', app: 'app3', at: expect.any(Number), changed: ['open'], action: 'toggle' },
    ])
    // Each entry, and undefined for the beacon made, and again when defined
    const log = inspector.log()
    expect(live).toEqual([log[0], log[1], undefined, log[2], undefined, log[3]])

    inspector.record(false)
    panel.set({ items: 2, open: true })
    expect(inspector.log()).toHaveLength(4)
    expect(runtime.inspect().recording).toBe(false)
  })

  it(`keeps the last ${LOG_SIZE} entries`, () => {
    const { runtime, page } = fresh()
    const inspector = runtime.inspect()
    const n = page.defineBeacon('n', { initial: 0 })
    for (let index = 1; index <= LOG_SIZE + 20; index++) n.set(index)
    const log = inspector.log()
    expect(log).toHaveLength(LOG_SIZE)
    expect(log[0]).toMatchObject({ type: 'write', key: 'n' })
    expect(runtime.inspect().beacons()[0].value).toBe(LOG_SIZE + 20)
  })

  it("records from the page's start when window.__MARINER__.lighthouse.record says so", () => {
    notes({ record: true })
    const { runtime, page } = fresh()
    page.defineBeacon('n', { initial: 1 })
    expect(runtime.inspect().log()).toEqual([expect.objectContaining({ key: 'n', source: 'init' })])
  })

  it('an inspector listener that throws is reported, the others still hear', () => {
    quiet()
    const errors = lighthouseErrors()
    const { runtime, page } = fresh()
    const inspector = runtime.inspect()
    inspector.subscribe(() => {
      throw new Error('panel broke')
    })
    const heard = vi.fn()
    inspector.subscribe(heard)
    page.emit('x')
    expect(heard).toHaveBeenCalledTimes(1)
    expect(errors).toEqual([expect.objectContaining({ info: 'inspect' })])
  })
})

describe('persist', () => {
  it('restores the stored value when defined, then stores each change; undefined removes it', () => {
    localStorage.setItem('mariner-lighthouse:cart', JSON.stringify({ items: [1] }))
    const { runtime } = fresh()
    const inspector = runtime.inspect()
    const cart = runtime
      .forApp('app1')
      .defineBeacon('cart', { initial: { items: [] as number[] } as { items: number[] } | undefined, persist: 'local' })

    expect(cart.get()).toEqual({ items: [1] })
    expect(inspector.log().slice(-2)).toEqual([
      expect.objectContaining({ key: 'cart', app: 'app1', source: 'init' }),
      expect.objectContaining({ key: 'cart', app: 'app1', source: 'persist' }),
    ])
    cart.set({ items: [1, 2] })
    expect(JSON.parse(localStorage.getItem('mariner-lighthouse:cart')!)).toEqual({ items: [1, 2] })
    cart.set(undefined)
    expect(localStorage.getItem('mariner-lighthouse:cart')).toBeNull()
  })

  it('stores in sessionStorage under the key given; a stored null is restored; only the first definition keeps', () => {
    sessionStorage.setItem('theme', 'null')
    const { page, runtime } = fresh()
    const theme = page.defineBeacon('theme', {
      initial: 'dark' as string | null,
      persist: { storage: 'session', key: 'theme' },
    })
    expect(theme.get()).toBeNull()
    theme.set('light')
    expect(sessionStorage.getItem('theme')).toBe('"light"')
    runtime.forApp(null).defineBeacon('theme', { initial: 'x', persist: 'local' })
    theme.set('dark')
    expect(localStorage.getItem('mariner-lighthouse:theme')).toBeNull()
  })

  it('a value JSON does not keep is reported, not stored; so is a stored value that is no JSON', () => {
    quiet()
    const errors = lighthouseErrors()
    localStorage.setItem('mariner-lighthouse:broken', '{nope')
    const { runtime } = fresh()
    const app1 = runtime.forApp('app1')
    const broken = app1.defineBeacon('broken', { initial: 1, persist: 'local' })
    expect(broken.get()).toBe(1)

    const seen = app1.defineBeacon('seen', { initial: {} as unknown, persist: 'local' })
    seen.set({ when: new Date(0) })
    seen.set({ tags: new Set(['a']) })
    seen.set({ list: [1, Number.NaN] })
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    seen.set(cycle)

    expect(localStorage.getItem('mariner-lighthouse:seen')).toBeNull()
    expect(errors.map(({ app, info, key }) => [app, info, key])).toEqual(
      Array.from({ length: 5 }, () => ['app1', 'persist', expect.any(String)]),
    )
    expect((errors[1].error as Error).message).toContain('when')
    expect((errors[2].error as Error).message).toContain('tags')
    expect((errors[3].error as Error).message).toContain('list[1]')
  })
})

describe('sync', () => {
  /** The channels the tests open: closed after each (a beacon's channel lives as long as its page) */
  const channels = () => {
    const opened: BroadcastChannel[] = []
    const Real = BroadcastChannel
    vi.stubGlobal(
      'BroadcastChannel',
      class extends Real {
        constructor(name: string) {
          super(name)
          opened.push(this)
        }
      },
    )
    cleanups.push(() => {
      for (const channel of opened) channel.close()
      vi.unstubAllGlobals()
    })
  }

  /** Lets BroadcastChannel deliver */
  const delivered = () => new Promise((resolve) => setTimeout(resolve, 30))

  it('sends each change to the other tabs, whole; theirs are set here; nothing echoes back', async () => {
    channels()
    const first = fresh()
    const second = fresh()
    const post = vi.spyOn(BroadcastChannel.prototype, 'postMessage')
    const a = first.page.defineBeacon('cart', { initial: { n: 0 }, sync: true })
    const b = second.page.defineBeacon('cart', { initial: { n: 0 }, sync: true })
    const bSeen = vi.fn()
    b.subscribe(bSeen)

    a.set({ n: 1 })
    await delivered()
    expect(b.get()).toEqual({ n: 1 })
    expect(Object.isFrozen(b.get())).toBe(true)
    expect(second.runtime.inspect().beacons()[0]).toMatchObject({ key: 'cart', writer: null })

    b.set({ n: 2 })
    await delivered()
    expect(a.get()).toEqual({ n: 2 })
    // One post per local change: what came from the other tab is not sent back
    expect(post).toHaveBeenCalledTimes(2)
    await delivered()
    expect(post).toHaveBeenCalledTimes(2)
    expect(bSeen.mock.calls.map(([value]) => value)).toEqual([{ n: 0 }, { n: 1 }, { n: 2 }])
  })

  it('logs what came from another tab as sync; ignores other beacons and its own page', async () => {
    channels()
    const first = fresh()
    const second = fresh()
    const inspector = second.runtime.inspect()
    const a = first.page.defineBeacon('n', { initial: 0, sync: true })
    const other = first.page.defineBeacon('other', { initial: 0, sync: { channel: 'mariner-lighthouse:n' } })
    const b = second.runtime.forApp('app1').defineBeacon('n', { initial: 0, sync: true })
    other.set(5)
    a.set(1)
    await delivered()
    expect(b.get()).toBe(1)
    expect(inspector.log()).toEqual([
      expect.objectContaining({ key: 'n', source: 'init' }),
      expect.objectContaining({ key: 'n', app: 'app1', source: 'sync' }),
    ])
  })

  it('a value that cannot be cloned is reported, not sent', () => {
    channels()
    quiet()
    const errors = lighthouseErrors()
    const { page } = fresh()
    const beacon = page.defineBeacon('fn', { initial: 0 as unknown, sync: true })
    beacon.set({ run: () => {} })
    expect(errors).toEqual([expect.objectContaining({ info: 'sync', key: 'fn' })])
  })
})

describe('forApp', () => {
  it('attributes definitions, writes, action calls, emits, effects and subscriptions to the app', () => {
    const { runtime } = fresh()
    const inspector = runtime.inspect()
    const app1: Lighthouse = runtime.forApp('app1')
    expect(app1.app).toBe('app1')
    const beacon = app1.defineBeacon('n', { initial: 0, actions: { inc: (n) => n + 1 } })
    app1.effect(() => beacon.get())
    runtime.forApp('app2').lighthouse<number>('n').set(1)
    runtime.forApp('app3').lighthouse<number, { inc: (n: number) => number }>('n').inc()
    app1.emit('hello')
    expect(inspector.log().map((entry) => [entry.type, entry.app])).toEqual([
      ['write', 'app1'],
      ['write', 'app2'],
      ['write', 'app3'],
      ['event', 'app1'],
    ])
    expect(inspector.beacons()[0]).toMatchObject({
      definer: 'app1',
      writer: 'app3',
      action: 'inc',
      subscribers: [{ app: 'app1', count: 1 }],
    })
    expect(app1.inspect()).toBe(inspector)
  })
})
