import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { Beacon, Computed, LighthouseRuntime } from './index'
import { defineBeacon } from './index'

type TypedItem = { id: number }

/** A beacon as an app defines it, for the types: `typeof typedCart` is what `MarinerState` declares */
const typedCart = () =>
  defineBeacon('typed:cart', {
    initial: { items: [] as string[] },
    owner: 'app1',
    actions: {
      add: (cart, item: string) => ({ items: [...cart.items, item] }),
      clear: () => ({ items: [] as string[] }),
    },
  })

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- what an app writes
  interface MarinerState {
    'typed:cart': ReturnType<typeof typedCart>
    'typed:count': number
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- what an app writes
  interface MarinerEvents {
    'typed:added': TypedItem
    'typed:cleared': void
  }
}

const RUNTIME = Symbol.for('mariner.lighthouse')
const holder = globalThis as { [RUNTIME]?: LighthouseRuntime }

/** A copy of the module, as an app bundling its own would load it */
const copy = async () => {
  vi.resetModules()
  return import('./index')
}

beforeEach(() => {
  Reflect.deleteProperty(holder, RUNTIME)
})

afterEach(() => {
  Reflect.deleteProperty(holder, RUNTIME)
  vi.restoreAllMocks()
})

describe('one graph per page, whatever bundled each app', () => {
  it('importing installs nothing; the first call installs the runtime with its protocol and version', async () => {
    const lighthouse = await copy()
    expect(holder[RUNTIME]).toBeUndefined()
    lighthouse.lighthouse('n')
    expect(holder[RUNTIME]).toMatchObject({ protocol: 1, version: expect.any(String) })
  })

  it('two copies of the module share one graph: a computed in one tracks a beacon written through the other', async () => {
    const first = await copy()
    const second = await copy()
    expect(second).not.toBe(first)

    const total = first.computed(() => (first.lighthouse<number | undefined>('n').get() ?? 0) * 10)
    const seen: number[] = []
    first.effect(() => {
      seen.push(total.get())
    })
    const n = second.defineBeacon('n', { initial: 1, actions: { inc: (n) => n + 1 } })
    first.lighthouse<number, { inc: (n: number) => number }>('n').inc()

    expect(seen).toEqual([0, 10, 20])
    expect(n.get()).toBe(2)
    expect(first.inspect()).toBe(second.inspect())
    // The events too
    const heard = vi.fn()
    first.on('ping', heard)
    second.forApp('app2').emit('ping', 'hi')
    expect(heard).toHaveBeenCalledWith('hi', { app: 'app2', at: expect.any(Number) })
  })

  it('a copy loaded after the runtime was installed uses it; forApp attributes through it', async () => {
    const first = await copy()
    first.defineBeacon('n', { initial: 0 })
    const second = await copy()
    second.forApp('app2').lighthouse<number>('n').set(5)
    expect(first.inspect().beacons()).toEqual([expect.objectContaining({ key: 'n', value: 5, writer: 'app2' })])
  })

  it('a runtime of another protocol: warns once and keeps a store of its own', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const other = { protocol: 99, version: '9.0.0', forApp: vi.fn(), inspect: vi.fn() }
    Object.assign(holder, { [RUNTIME]: other })
    const lighthouse = await copy()

    lighthouse.defineBeacon('n', { initial: 1 })
    lighthouse.lighthouse<number>('n').set(2)

    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('protocol 99 on the page (mariner-fe 9.0.0), 1 here')
    expect(holder[RUNTIME]).toBe(other)
    expect(other.forApp).not.toHaveBeenCalled()
    expect(lighthouse.lighthouse('n').get()).toBe(2)
  })
})

describe('types', () => {
  it('a key MarinerState declares is its beacon (typeof a definition: the value and the actions, or a value)', async () => {
    const { lighthouse, computed, defineBeacon, emit, on, forApp } = await copy()
    // Never called: the types are the test
    const types = () => {
      const cart = lighthouse('typed:cart')
      expectTypeOf(cart).toEqualTypeOf<ReturnType<typeof typedCart>>()
      expectTypeOf(cart.get()).toEqualTypeOf<{ items: string[] }>()
      expectTypeOf(cart.add).toEqualTypeOf<(item: string) => boolean>()
      expectTypeOf(cart.clear).toEqualTypeOf<() => boolean>()
      expectTypeOf(cart.owners).toEqualTypeOf<readonly string[] | null>()
      // @ts-expect-error the action's argument
      cart.add(1)
      // @ts-expect-error no such action
      cart.reset()
      expectTypeOf(lighthouse('typed:count')).toEqualTypeOf<Beacon<number>>()
      expectTypeOf(forApp('app1').lighthouse('typed:cart').get()).toEqualTypeOf<{ items: string[] }>()
      expectTypeOf(lighthouse('undeclared')).toEqualTypeOf<Beacon<unknown>>()
      expectTypeOf(lighthouse<number>('undeclared').get()).toEqualTypeOf<number>()
      expectTypeOf(lighthouse<number, { inc: (n: number, by: number) => number }>('undeclared').inc).toEqualTypeOf<
        (by: number) => boolean
      >()
      expectTypeOf(computed(() => 1)).toEqualTypeOf<Computed<number>>()

      // defineBeacon: the value from `initial`, each action's current value from it too
      const theme = defineBeacon('undeclared:theme', { initial: 'light' as 'light' | 'dark' })
      expectTypeOf(theme).toEqualTypeOf<Beacon<'light' | 'dark'>>()
      const count = defineBeacon('undeclared:count', {
        initial: 0,
        actions: { add: (n, by: number) => n + by, reset: () => 0 },
      })
      expectTypeOf(count.add).toEqualTypeOf<(by: number) => boolean>()
      expectTypeOf(count.reset).toEqualTypeOf<() => boolean>()
      // @ts-expect-error an action returns the next value
      defineBeacon('x', { initial: 0, actions: { wrong: () => 'text' } })
      // @ts-expect-error an action may not be named like a member
      defineBeacon('x', { initial: 0, actions: { set: (n: number) => n } })
      // @ts-expect-error owners are app names
      defineBeacon('x', { initial: 0, owner: true })

      emit('typed:added', { id: 1 })
      // @ts-expect-error the declared payload
      emit('typed:added', { id: 'x' })
      emit('typed:cleared')
      emit('undeclared', { any: 'thing' })
      on('typed:added', (payload, meta) => {
        expectTypeOf(payload).toEqualTypeOf<TypedItem>()
        expectTypeOf(meta.app).toEqualTypeOf<string | null>()
      })
      on('undeclared', (payload) => expectTypeOf(payload).toEqualTypeOf<unknown>())
      on<number>('undeclared', (payload) => expectTypeOf(payload).toEqualTypeOf<number>())
    }
    expect(types).toBeTypeOf('function')
  })
})
