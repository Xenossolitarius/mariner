// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LighthouseErrorDetail, NavigatorErrorDetail } from '../navigator/types'
import { createRuntime, LOG_SIZE } from './runtime'
import type { Lighthouse, LogEntry } from './types'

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

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

describe('slices', () => {
  it('the first init wins; a slice read before anyone created it is undefined until then', () => {
    const { page, runtime } = fresh()
    const reader = page.lighthouse<number>('count')
    const seen: (number | undefined)[] = []
    reader.subscribe((value) => seen.push(value))
    expect(reader.get()).toBeUndefined()

    const init = vi.fn(() => 1)
    const owner = runtime.forApp('app1').lighthouse('count', init)
    const later = runtime.forApp('app2').lighthouse('count', () => 2)

    expect(owner.get()).toBe(1)
    expect(later.get()).toBe(1)
    expect(reader.get()).toBe(1)
    expect(init).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([undefined, 1])
  })

  it('every app gets the same handle shape for a key, one handle per app', () => {
    const { page, runtime } = fresh()
    const app1 = runtime.forApp('app1')
    expect(app1.lighthouse('cart')).toBe(app1.lighthouse('cart'))
    expect(runtime.forApp('app1')).toBe(app1)
    const handle = page.lighthouse('cart')
    expect(Object.keys(handle).sort()).toEqual(Object.keys(app1.lighthouse('cart')).sort())
    expect(handle.key).toBe('cart')
    expect(handle.owner).toBeNull()
  })

  it('set and update notify subscribers; the same value (Object.is) does nothing', () => {
    const { page } = fresh()
    const slice = page.lighthouse('n', () => 0)
    const seen: number[] = []
    slice.subscribe((value) => seen.push(value))

    slice.set(0)
    slice.set(1)
    slice.set(1)
    slice.update((value) => value + 1)
    slice.update((value) => value)

    expect(seen).toEqual([0, 1, 2])
    const nan = page.lighthouse('nan', () => Number.NaN)
    const runs = vi.fn()
    nan.subscribe(runs)
    nan.set(Number.NaN)
    expect(runs).toHaveBeenCalledTimes(1)
  })

  it('is shallow: a new object notifies, the same object does not', () => {
    const { page } = fresh()
    const cart = page.lighthouse('cart', () => ({ items: [] as string[] }))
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
    const slice = page.lighthouse('n', () => 0)
    const seen = vi.fn()
    const stop = slice.subscribe(seen)
    stop()
    stop()
    slice.set(1)
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('a subscriber reads other slices untracked: only its own slice calls it again', () => {
    const { page } = fresh()
    const a = page.lighthouse('a', () => 0)
    const b = page.lighthouse('b', () => 0)
    const seen = vi.fn(() => b.get())
    a.subscribe(seen)
    b.set(1)
    expect(seen).toHaveBeenCalledTimes(1)
    a.set(1)
    expect(seen).toHaveBeenCalledTimes(2)
  })
})

describe('computed, effect, batch, untracked', () => {
  it('computed is lazy and cached: computed when read, again only after what it read changed', () => {
    const { page } = fresh()
    const a = page.lighthouse('a', () => 1)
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
    const n = page.lighthouse('n', () => 1)
    const parity = page.computed(() => n.get() % 2)
    const seen: number[] = []
    parity.subscribe((value) => seen.push(value))
    n.set(3)
    n.set(4)
    expect(seen).toEqual([1, 0])
  })

  it('effect runs now and after each change; its cleanup runs before each re-run and on stop', () => {
    const { page } = fresh()
    const n = page.lighthouse('n', () => 0)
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
    const a = page.lighthouse('a', () => 0)
    const b = page.lighthouse('b', () => 0)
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
    const a = page.lighthouse('a', () => 0)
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
    const a = page.lighthouse('a', () => 0)
    const b = page.lighthouse('b', () => 0)
    const runs = vi.fn(() => a.get() + page.untracked(() => b.get()))
    page.effect(runs)
    b.set(1)
    expect(runs).toHaveBeenCalledTimes(1)
    a.set(1)
    expect(runs).toHaveLastReturnedWith(2)
  })

  it('an effect created inside another one is independent', () => {
    const { page } = fresh()
    const outer = page.lighthouse('outer', () => 0)
    const inner = page.lighthouse('inner', () => 0)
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
    const cart = app1.lighthouse('cart', () => 0)
    const before = vi.fn()
    const after = vi.fn()

    app2.lighthouse('cart').subscribe(before)
    app3.effect(() => {
      if ((app3.lighthouse<number>('cart').get() ?? 0) > 0) throw new Error('effect broke')
    })
    app3.lighthouse<number>('cart').subscribe((value) => {
      if ((value ?? 0) > 0) throw new Error('subscriber broke')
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
    const n = runtime.forApp('app1').lighthouse('n', () => 0)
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
    const n = page.lighthouse('n', () => 0)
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
  it('freezes the values set (and initial values), deeply: a change inside one throws at once', () => {
    const { page } = fresh()
    const cart = page.lighthouse('cart', () => ({ items: [{ id: 1 }], meta: { open: true } }))
    expect(() => cart.get().items.push({ id: 2 })).toThrow(TypeError)
    expect(() => {
      cart.get().meta.open = false
    }).toThrow(TypeError)

    const next = { items: [{ id: 3 }], meta: { open: false } }
    cart.set(next)
    expect(Object.isFrozen(next.items[0])).toBe(true)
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
    page.lighthouse('cart', () => value)
    value.items.push(2)
    expect(Object.isFrozen(value)).toBe(false)
    expect(page.lighthouse<{ items: number[] }>('cart').get()?.items).toEqual([1, 2])
  })
})

describe('ownership', () => {
  const owned = () => {
    const { runtime, page } = fresh()
    const app1 = runtime.forApp('app1')
    const cart = app1.lighthouse('cart', () => 0, { owner: true })
    return { runtime, page, cart, other: runtime.forApp('app2').lighthouse<number>('cart') }
  }

  it("refuses another app's write: development reports it and throws it, the value stays", () => {
    const console = vi.spyOn(globalThis.console, 'error')
    const errors = lighthouseErrors()
    const { cart, other } = owned()
    expect(cart.owner).toBe('app1')
    expect(other.owner).toBe('app1')
    expect(() => other.set(5)).toThrow('"cart" is owned by app1, app2 may not write it')
    expect(cart.get()).toBe(0)
    // The same error as a mariner:error (the overlay lists it); not logged twice: the throw reaches the console
    expect(errors).toEqual([expect.objectContaining({ app: 'app2', info: 'owner', key: 'cart' })])
    expect(errors[0].error).toBeInstanceOf(Error)
    expect(console).not.toHaveBeenCalled()
    cart.set(1)
    expect(other.get()).toBe(1)
  })

  it('production reports the refused write as owner and ignores it', () => {
    production()
    const errors = lighthouseErrors()
    const { cart, other } = owned()
    other.set(5)
    expect(cart.get()).toBe(0)
    expect(errors).toEqual([expect.objectContaining({ app: 'app2', info: 'owner', key: 'cart' })])
  })

  it("the page's own (unattributed) writes are allowed", () => {
    const { page, cart } = owned()
    page.lighthouse<number>('cart').set(7)
    expect(cart.get()).toBe(7)
  })

  it('a second, different owner claim is reported and ignored; the same claim again is fine', () => {
    quiet()
    const errors = lighthouseErrors()
    const { runtime, cart } = owned()
    runtime.forApp('app1').lighthouse('cart', undefined, { owner: 'app1' })
    runtime.forApp('app2').lighthouse('cart', undefined, { owner: true })
    expect(cart.owner).toBe('app1')
    expect(errors).toEqual([expect.objectContaining({ app: 'app2', info: 'owner', key: 'cart' })])
    // owner: true needs an app
    fresh().page.lighthouse('x', undefined, { owner: true })
    expect(errors[1]).toMatchObject({ app: null, info: 'owner', key: 'x' })
  })

  it('an owner given by name, before any value', () => {
    const { runtime, page } = fresh()
    page.lighthouse('user', undefined, { owner: 'auth' })
    expect(() => runtime.forApp('app2').lighthouse('user').set('x')).toThrow('owned by auth')
    runtime.forApp('auth').lighthouse('user').set('ivan')
    expect(page.lighthouse('user').get()).toBe('ivan')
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
  it('lists the slices with their owner, value, writer and subscribers and readers by app', () => {
    const { runtime } = fresh()
    const app1 = runtime.forApp('app1')
    const app2 = runtime.forApp('app2')
    const cart = app1.lighthouse('cart', () => ({ items: 0 }), { owner: true })
    app2.lighthouse('cart').subscribe(() => {})
    app2.lighthouse('cart').subscribe(() => {})
    app1.effect(() => cart.get())
    const total = app2.computed(() => cart.get().items)
    total.subscribe(() => {})
    runtime.forApp(null).lighthouse('empty')

    const [slice, empty] = runtime.inspect().slices()
    expect(slice).toEqual({
      key: 'cart',
      owner: 'app1',
      value: { items: 0 },
      writer: 'app1',
      at: expect.any(Number),
      subscribers: [
        { app: 'app2', count: 2 },
        { app: 'app1', count: 1 },
      ],
      readers: [{ app: 'app2', count: 1 }],
    })
    expect(empty).toEqual({ key: 'empty', owner: null, value: undefined, subscribers: [], readers: [] })
  })

  it('logs nothing until inspected; then writes (with the changed keys and the source) and events, attributed', () => {
    const { runtime } = fresh()
    const app1 = runtime.forApp('app1')
    const cart = app1.lighthouse('cart', () => ({ items: 0, open: false }))
    const inspector = runtime.inspect()
    expect(inspector.log()).toEqual([])
    expect(inspector.recording).toBe(true)

    const live: (LogEntry | undefined)[] = []
    inspector.subscribe((entry) => live.push(entry))
    cart.update((value) => ({ ...value, items: 1 }))
    runtime.forApp('app2').emit('opened', true)
    runtime.forApp(null).lighthouse('n', () => 1)

    expect(inspector.log()).toEqual([
      { type: 'write', key: 'cart', app: 'app1', at: expect.any(Number), changed: ['items'] },
      { type: 'event', name: 'opened', app: 'app2', at: expect.any(Number) },
      { type: 'write', key: 'n', app: null, at: expect.any(Number), source: 'init' },
    ])
    // Each entry, and undefined for the slice created
    expect(live).toEqual([inspector.log()[0], inspector.log()[1], undefined, inspector.log()[2]])

    inspector.record(false)
    cart.set({ items: 2, open: true })
    expect(inspector.log()).toHaveLength(3)
    expect(runtime.inspect().recording).toBe(false)
  })

  it(`keeps the last ${LOG_SIZE} entries`, () => {
    const { runtime, page } = fresh()
    const inspector = runtime.inspect()
    const n = page.lighthouse('n', () => 0)
    for (let index = 1; index <= LOG_SIZE + 20; index++) n.set(index)
    const log = inspector.log()
    expect(log).toHaveLength(LOG_SIZE)
    expect(log[0]).toMatchObject({ type: 'write', key: 'n' })
    expect(runtime.inspect().slices()[0].value).toBe(LOG_SIZE + 20)
  })

  it("records from the page's start when window.__MARINER__.lighthouse.record says so", () => {
    Object.assign(globalThis, { __MARINER__: { lighthouse: { record: true } } })
    cleanups.push(() => Reflect.deleteProperty(globalThis, '__MARINER__'))
    const { runtime, page } = fresh()
    page.lighthouse('n', () => 1)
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
  it('restores the stored value on start, then stores each change; undefined removes it', () => {
    localStorage.setItem('mariner-lighthouse:cart', JSON.stringify({ items: [1] }))
    const { runtime } = fresh()
    const inspector = runtime.inspect()
    const cart = runtime.forApp('app1').lighthouse('cart', () => ({ items: [] as number[] }))
    const stop = runtime.forApp('app1').persist(cart, { storage: 'local' })

    expect(cart.get()).toEqual({ items: [1] })
    expect(inspector.log().at(-1)).toMatchObject({ key: 'cart', app: 'app1', source: 'persist' })
    cart.set({ items: [1, 2] })
    expect(JSON.parse(localStorage.getItem('mariner-lighthouse:cart')!)).toEqual({ items: [1, 2] })
    cart.set(undefined as never)
    expect(localStorage.getItem('mariner-lighthouse:cart')).toBeNull()

    stop()
    cart.set({ items: [3] })
    expect(localStorage.getItem('mariner-lighthouse:cart')).toBeNull()
  })

  it('stores in sessionStorage under the key given; a stored null is restored', () => {
    sessionStorage.setItem('theme', 'null')
    const { page } = fresh()
    const theme = page.lighthouse<string | null>('theme', () => 'dark')
    page.persist(theme, { storage: 'session', key: 'theme' })
    expect(theme.get()).toBeNull()
    theme.set('light')
    expect(sessionStorage.getItem('theme')).toBe('"light"')
  })

  it('a value JSON does not keep is reported, not stored; so is a stored value that is no JSON', () => {
    quiet()
    const errors = lighthouseErrors()
    localStorage.setItem('mariner-lighthouse:broken', '{nope')
    const { runtime } = fresh()
    const app1 = runtime.forApp('app1')
    const broken = app1.lighthouse('broken', () => 1)
    app1.persist(broken, { storage: 'local' })
    expect(broken.get()).toBe(1)

    const seen = app1.lighthouse<unknown>('seen', () => ({}))
    app1.persist(seen, { storage: 'local' })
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
  /** Two pages (tabs): runtimes of their own on one BroadcastChannel name */
  const tabs = () => {
    const first = fresh()
    const second = fresh()
    return { first, second }
  }

  /** Lets BroadcastChannel deliver */
  const delivered = () => new Promise((resolve) => setTimeout(resolve, 30))

  it('sends each change to the other tabs, whole; theirs are set here; nothing echoes back', async () => {
    const { first, second } = tabs()
    const a = first.page.lighthouse('cart', () => ({ n: 0 }))
    const b = second.page.lighthouse<{ n: number }>('cart')
    const post = vi.spyOn(BroadcastChannel.prototype, 'postMessage')
    const stops = [first.page.sync(a), second.page.sync(b)]
    const bSeen = vi.fn()
    b.subscribe(bSeen)

    a.set({ n: 1 })
    await delivered()
    expect(b.get()).toEqual({ n: 1 })
    expect(Object.isFrozen(b.get())).toBe(true)
    expect(second.runtime.inspect().slices()[0]).toMatchObject({ key: 'cart', writer: null })

    b.set({ n: 2 })
    await delivered()
    expect(a.get()).toEqual({ n: 2 })
    // One post per local change: what came from the other tab is not sent back
    expect(post).toHaveBeenCalledTimes(2)
    await delivered()
    expect(post).toHaveBeenCalledTimes(2)
    expect(bSeen.mock.calls.map(([value]) => value)).toEqual([undefined, { n: 1 }, { n: 2 }])

    for (const stop of stops) stop()
    a.set({ n: 3 })
    await delivered()
    expect(b.get()).toEqual({ n: 2 })
  })

  it('logs what came from another tab as sync; ignores other slices and its own page', async () => {
    const { first, second } = tabs()
    const inspector = second.runtime.inspect()
    const a = first.page.lighthouse('n', () => 0)
    const other = first.page.lighthouse('other', () => 0)
    const b = second.page.lighthouse<number>('n')
    const stops = [first.page.sync(a), first.page.sync(other, { channel: 'mariner-lighthouse:n' }), second.page.sync(b)]
    other.set(5)
    a.set(1)
    await delivered()
    expect(b.get()).toBe(1)
    expect(inspector.log()).toEqual([expect.objectContaining({ key: 'n', source: 'sync' })])
    for (const stop of stops) stop()
  })

  it('a value that cannot be cloned is reported, not sent', () => {
    quiet()
    const errors = lighthouseErrors()
    const { page } = fresh()
    const slice = page.lighthouse<unknown>('fn', () => 0)
    const stop = page.sync(slice)
    slice.set({ run: () => {} })
    expect(errors).toEqual([expect.objectContaining({ info: 'sync', key: 'fn' })])
    stop()
  })
})

describe('forApp', () => {
  it('attributes writes, emits, created slices, effects and subscriptions to the app', () => {
    const { runtime } = fresh()
    const inspector = runtime.inspect()
    const app1: Lighthouse = runtime.forApp('app1')
    expect(app1.app).toBe('app1')
    const slice = app1.lighthouse('n', () => 0)
    app1.effect(() => slice.get())
    runtime.forApp('app2').lighthouse<number>('n').set(1)
    app1.emit('hello')
    expect(inspector.log().map((entry) => [entry.type, entry.app])).toEqual([
      ['write', 'app1'],
      ['write', 'app2'],
      ['event', 'app1'],
    ])
    expect(inspector.slices()[0]).toMatchObject({ writer: 'app2', subscribers: [{ app: 'app1', count: 1 }] })
    expect(app1.inspect()).toBe(inspector)
  })
})
