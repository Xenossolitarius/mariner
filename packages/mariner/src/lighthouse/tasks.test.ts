// @vitest-environment jsdom
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { LighthouseErrorDetail, NavigatorErrorDetail } from '../navigator/types'
import { createRuntime } from './runtime'
import type { Beacon, Lighthouse, NoActions, Readable, TaskContext } from './types'

type Item = { id: string; price: number }
const compass: Item = { id: 'compass', price: 24 }
const lantern: Item = { id: 'lantern', price: 31 }

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.restoreAllMocks()
})

const production = () => {
  const before = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  cleanups.push(() => {
    process.env.NODE_ENV = before
  })
}

const lighthouseErrors = () => {
  const details: LighthouseErrorDetail[] = []
  const listener = (event: CustomEvent<NavigatorErrorDetail>) => {
    if (event.detail.phase === 'lighthouse') details.push(event.detail)
  }
  document.addEventListener('mariner:error', listener)
  cleanups.push(() => document.removeEventListener('mariner:error', listener))
  return details
}

const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})
const warnings = () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  return () => warn.mock.calls.map(([message]) => String(message))
}

/** The shop's API: each request answered by the test, its signal kept */
const api = () => {
  const requests = new Map<
    string,
    { answer: (item: Item) => void; fail: (error: unknown) => void; signal: AbortSignal }
  >()
  return {
    requests,
    item: (id: string, { signal }: { signal: AbortSignal }) =>
      new Promise<Item>((answer, fail) => requests.set(id, { answer, fail, signal })),
  }
}
type Api = ReturnType<typeof api>

const defineCart = (shop: Lighthouse, { item }: Api) =>
  shop.defineBeacon('cart', {
    initial: [] as Item[],
    owner: 'shop',
    actions: { add: (items, added: Item) => [...items, added], clear: () => [] },
    tasks: {
      async addById({ signal }, id: string) {
        const added = await item(id, { signal })
        return (items) => [...items, added]
      },
    },
  })

const defineSearch = (shop: Lighthouse, { item }: Api) =>
  shop.defineBeacon('found', {
    initial: null as Item | null,
    owner: 'shop',
    tasks: {
      search: {
        latest: true,
        async run({ signal }, id: string) {
          const found = await item(id, { signal })
          return () => found
        },
      },
    },
  })

const setup = () => {
  const runtime = createRuntime()
  return { runtime, shop: runtime.forApp('shop'), badge: runtime.forApp('badge'), server: api() }
}

describe('a task', () => {
  it('writes what its function makes of the value at the moment it ends, as the app that called it', async () => {
    const { runtime, shop, badge, server } = setup()
    const cart = defineCart(shop, server)
    const log = runtime.inspect()
    const called = badge
      .lighthouse<Item[], NoActions, { addById(c: TaskContext, id: string): Promise<void> }>('cart')
      .addById('compass')
    expect(called).toBeInstanceOf(Promise)
    expect(cart.get()).toEqual([])

    // Written meanwhile: the task adds to it
    cart.add(lantern)
    server.requests.get('compass')!.answer(compass)
    expect(await called).toBe(true)
    expect(cart.get()).toEqual([lantern, compass])
    expect(log.beacons()[0]).toMatchObject({ writer: 'badge', action: 'addById', tasks: ['addById'], pending: 0 })
    expect(log.log().at(-1)).toEqual({
      type: 'write',
      key: 'cart',
      app: 'badge',
      at: expect.any(Number),
      action: 'addById',
      ms: expect.any(Number),
    })
  })

  it('that resolves to nothing changes nothing, and ran', async () => {
    const { runtime, shop } = setup()
    const beacon = shop.defineBeacon('n', { initial: 1, tasks: { async ping() {} } })
    runtime.inspect()
    expect(await beacon.ping()).toBe(true)
    expect(beacon.get()).toBe(1)
    expect(runtime.inspect().log()).toEqual([])
  })

  it('reads nothing for the effect that calls it', async () => {
    const { shop } = setup()
    const other = shop.defineBeacon('other', { initial: 1 })
    const beacon = shop.defineBeacon('n', {
      initial: 0,
      tasks: {
        async copy() {
          const value = other.get()
          return () => value
        },
      },
    })
    const runs: Promise<boolean>[] = []
    cleanups.push(shop.effect(() => void runs.push(beacon.copy())))
    await Promise.all(runs)
    expect(beacon.get()).toBe(1)
    other.set(2)
    expect(runs).toHaveLength(1)
  })

  it('calls that overlap all run, each adding to the value as it ends', async () => {
    const { shop, badge, server } = setup()
    const cart = defineCart(shop, server)
    const first = cart.addById('compass')
    const second = badge
      .lighthouse<Item[], NoActions, { addById(c: TaskContext, id: string): Promise<void> }>('cart')
      .addById('lantern')
    server.requests.get('lantern')!.answer(lantern)
    expect(await second).toBe(true)
    expect(cart.pending.get()).toBe(true)
    server.requests.get('compass')!.answer(compass)
    expect(await first).toBe(true)
    expect(cart.get()).toEqual([lantern, compass])
    expect(cart.pending.get()).toBe(false)
    expect(server.requests.get('compass')!.signal.aborted).toBe(false)
  })
})

describe('pending', () => {
  it('is true from the call until the write, for every app; the value and it change together', async () => {
    const { shop, badge, server } = setup()
    const cart = defineCart(shop, server)
    const reader = badge.lighthouse<Item[]>('cart')
    const seen: [number, boolean][] = []
    cleanups.push(badge.effect(() => void seen.push([reader.get().length, reader.pending.get()])))
    const states: boolean[] = []
    cleanups.push(reader.pending.subscribe((pending) => states.push(pending)))

    const called = cart.addById('compass')
    expect(reader.pending.peek()).toBe(true)
    expect(reader.get()).toEqual([])
    server.requests.get('compass')!.answer(compass)
    await called
    expect(seen).toEqual([
      [0, false],
      [0, true],
      [1, false],
    ])
    expect(states).toEqual([false, true, false])
  })

  it('the inspector counts the calls running and tells its listeners as one starts and ends', async () => {
    const { runtime, shop, server } = setup()
    const cart = defineCart(shop, server)
    const told: number[] = []
    const inspector = runtime.inspect()
    cleanups.push(inspector.subscribe((entry) => entry ?? told.push(inspector.beacons()[0].pending)))
    const calls = [cart.addById('compass'), cart.addById('lantern')]
    server.requests.get('compass')!.answer(compass)
    server.requests.get('lantern')!.answer(lantern)
    await Promise.all(calls)
    expect(told).toEqual([1, 2, 1, 0])
  })
})

describe('a latest task', () => {
  it('a newer call, from any app, aborts the one running: it ends at once, its result dropped, no error', async () => {
    const { shop, badge, server } = setup()
    const found = defineSearch(shop, server)
    const errors = lighthouseErrors()
    const first = found.search('compass')
    const { signal, answer } = server.requests.get('compass')!
    expect(signal.aborted).toBe(false)

    const second = badge
      .lighthouse<Item | null, NoActions, { search(c: TaskContext, id: string): Promise<void> }>('found')
      .search('lantern')
    expect(signal.aborted).toBe(true)
    // It ends although the request never did
    expect(await first).toBe(false)
    expect(found.pending.get()).toBe(true)

    server.requests.get('lantern')!.answer(lantern)
    expect(await second).toBe(true)
    answer(compass)
    await Promise.resolve()
    expect(found.get()).toBe(lantern)
    expect(found.pending.get()).toBe(false)
    expect(errors).toEqual([])
  })

  it("the abort's rejection is no error; a call that ended keeps its signal", async () => {
    const { shop } = setup()
    const errors = lighthouseErrors()
    const signals: AbortSignal[] = []
    const beacon = shop.defineBeacon('n', {
      initial: 0,
      tasks: {
        load: {
          latest: true,
          run: ({ signal }, value: number) => {
            signals.push(signal)
            return new Promise((resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason))
              if (value > 1) resolve(() => value)
            })
          },
        },
      },
    })
    const aborted = beacon.load(1)
    expect(await Promise.all([aborted, beacon.load(2)])).toEqual([false, true])
    expect(await beacon.load(3)).toBe(true)
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, false, false])
    expect(beacon.get()).toBe(3)
    expect(errors).toEqual([])
  })

  it('one whose answer came in the same turn as the newer call is dropped too', async () => {
    const { shop, server } = setup()
    const found = defineSearch(shop, server)
    const first = found.search('compass')
    server.requests.get('compass')!.answer(compass)
    const second = found.search('lantern')
    expect(await first).toBe(false)
    server.requests.get('lantern')!.answer(lantern)
    expect(await second).toBe(true)
    expect(found.get()).toBe(lantern)
  })
})

describe('a task that fails', () => {
  it('keeps the value, resolves false and is reported for its caller, wherever it failed', async () => {
    const { runtime, shop, badge } = setup()
    quiet()
    const errors = lighthouseErrors()
    type Tasks = {
      rejects(c: TaskContext): Promise<void>
      throws(c: TaskContext): Promise<void>
      breaks(c: TaskContext): Promise<void>
    }
    const beacon = shop.defineBeacon('n', {
      initial: 1,
      owner: 'shop',
      tasks: {
        rejects: () => Promise.reject(new Error('offline')),
        throws: () => {
          throw new Error('at once')
        },
        async breaks() {
          return () => {
            throw new Error('in its function')
          }
        },
      },
    })
    runtime.inspect()
    const called = badge.lighthouse<number, NoActions, Tasks>('n')
    expect(await Promise.all([called.rejects(), called.throws(), called.breaks()])).toEqual([false, false, false])
    expect(beacon.get()).toBe(1)
    expect(beacon.pending.get()).toBe(false)
    expect(runtime.inspect().log()).toEqual([])
    const detail = (action: string, message: string) => ({
      app: 'badge',
      phase: 'lighthouse',
      info: 'action',
      key: 'n',
      action,
      error: expect.objectContaining({ message }),
    })
    expect(errors).toHaveLength(3)
    expect(errors).toEqual(
      expect.arrayContaining([
        detail('rejects', 'offline'),
        detail('throws', 'at once'),
        detail('breaks', 'in its function'),
      ]),
    )
  })
})

describe('before the definition', () => {
  it("the import map's task names give a promise of false; the handle runs the task once it is defined", async () => {
    // A name noted as both is an action's, as in a definition
    Object.assign(globalThis, {
      __MARINER__: { lighthouse: { actions: { cart: ['add'] }, tasks: { cart: ['add', 'addById'] } } },
    })
    cleanups.push(() => Reflect.deleteProperty(globalThis, '__MARINER__'))
    const warned = warnings()
    const { runtime, shop, badge, server } = setup()
    const cart = badge.lighthouse<
      Item[],
      { add(items: Item[], item: Item): Item[] },
      { addById(c: TaskContext, id: string): Promise<void> }
    >('cart')
    expect(cart.pending.get()).toBe(false)
    expect(cart.add(compass)).toBe(false)
    const early = cart.addById('compass')
    expect(early).toBeInstanceOf(Promise)
    expect(await early).toBe(false)
    expect(warned()[1]).toContain('"cart".addById() did nothing: no app has defined it on the page yet')
    expect(runtime.inspect().beacons()[0]).toMatchObject({ defined: false, actions: ['add'], tasks: ['addById'] })

    defineCart(shop, server)
    const called = cart.addById('compass')
    server.requests.get('compass')!.answer(compass)
    expect(await called).toBe(true)
    expect(cart.get()).toEqual([compass])
  })

  it('a task learned from a definition is a method of the handles made before it', async () => {
    const { shop, badge } = setup()
    const reader = badge.lighthouse('n') as unknown as { next(): Promise<boolean>; get(): number }
    expect(reader.next).toBeUndefined()
    shop.defineBeacon('n', { initial: 1, tasks: { next: async () => (n) => n + 1 } })
    expect(await reader.next()).toBe(true)
    expect(reader.get()).toBe(2)
  })
})

describe("the definition's tasks", () => {
  it('the same app again replaces them; a running call goes on', async () => {
    const { shop } = setup()
    const define = (by: number) =>
      shop.defineBeacon('n', { initial: 0, tasks: { add: async () => (n: number) => n + by } })
    const before = define(1).add()
    const beacon = define(10)
    expect(await before).toBe(true)
    expect(await beacon.add()).toBe(true)
    expect(beacon.get()).toBe(11)
  })

  it('development warns: other names than the definition that runs, one name twice, a member, what is no function', async () => {
    const warned = warnings()
    const { shop, badge } = setup()
    const owner = ['badge', 'shop']
    shop.defineBeacon('a', { initial: 0, owner, actions: { add: (n) => n + 1 }, tasks: { load: async () => {} } })
    badge.defineBeacon('a', { initial: 0, owner, actions: { add: (n) => n + 1 }, tasks: { fetch: async () => {} } })
    expect(warned().splice(0)).toEqual([
      '[mariner] lighthouse: "a": badge defines the actions add, fetch, shop (whose definition runs) add, load',
    ])
    vi.mocked(console.warn).mockClear()

    const twice = shop.defineBeacon('b', {
      initial: 0,
      actions: { add: (n: number) => n + 1 },
      tasks: { add: async () => (n: number) => n + 10 },
    })
    expect((twice.add as unknown as () => unknown)()).toBe(true)
    expect(twice.get()).toBe(1)
    // @ts-expect-error a member's name
    const taken = shop.defineBeacon('c', { initial: 0, tasks: { pending: async () => {} } })
    expect((taken.pending as Readable<boolean>).get()).toBe(false)
    // @ts-expect-error a task returns a function
    const value = shop.defineBeacon('d', { initial: 0, tasks: { load: async () => 5 } })
    expect(await (value as unknown as { load(): Promise<boolean> }).load()).toBe(true)
    expect(value.get()).toBe(0)
    // @ts-expect-error an action returns the value itself
    shop.defineBeacon('e', { initial: 0, actions: { load: async () => 5 } }).load()
    expect(warned()).toEqual([
      '[mariner] lighthouse: "b": add is an action and a task: calls run the action',
      '[mariner] lighthouse: "c": an action may not be named pending',
      '[mariner] lighthouse: "d".load() wrote nothing: a task returns a function, (current) => next (or nothing)',
      '[mariner] lighthouse: "e".load() wrote a promise: an action returns the next value itself; what has to wait is a task (tasks: { load: async (…) => (current) => next })',
    ])
  })

  it('production warns about none of it', async () => {
    production()
    const warned = warnings()
    const { shop } = setup()
    const beacon = shop.defineBeacon('n', {
      initial: 0,
      tasks: { load: (async () => 5) as () => Promise<unknown> as () => Promise<void> },
    })
    expect(await beacon.load()).toBe(true)
    expect(beacon.get()).toBe(0)
    expect(warned()).toEqual([])
  })
})

describe('the types', () => {
  it("a task's arguments come after its context, its call gives a promise; the update takes the value's type", () => {
    // Types only: never called
    const typed = (shop: Lighthouse, server: Api) => {
      const cart = defineCart(shop, server)
      expectTypeOf(cart.addById).toEqualTypeOf<(id: string) => Promise<boolean>>()
      expectTypeOf(cart.add).toEqualTypeOf<(item: Item) => boolean>()
      expectTypeOf(cart.pending).toEqualTypeOf<Readable<boolean>>()
      // @ts-expect-error its argument is an id
      void cart.addById(1)
      expectTypeOf(defineSearch(shop, server).search).toEqualTypeOf<(id: string) => Promise<boolean>>()
      expectTypeOf(shop.defineBeacon('plain', { initial: 0 })).toEqualTypeOf<Beacon<number>>()
      // @ts-expect-error the update makes another type
      shop.defineBeacon('wrong', { initial: 0, tasks: { load: async () => () => 'text' } })
      expectTypeOf(shop.lighthouse<number>('count')).toEqualTypeOf<Beacon<number>>()
    }
    expect(typed).toBeTypeOf('function')
  })
})
