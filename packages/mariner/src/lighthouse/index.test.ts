import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { Computed, LighthouseRuntime, Slice } from './index'

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- what an app writes
  interface MarinerState {
    'typed:cart': { items: string[] }
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- what an app writes
  interface MarinerEvents {
    'typed:added': { id: number }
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

  it('two copies of the module share one graph: a computed in one tracks a slice set through the other', async () => {
    const first = await copy()
    const second = await copy()
    expect(second).not.toBe(first)

    const total = first.computed(() => (first.lighthouse<number>('n').get() ?? 0) * 10)
    const seen: number[] = []
    first.effect(() => {
      seen.push(total.get())
    })
    second.lighthouse('n', () => 1)
    second.lighthouse<number>('n').set(2)

    expect(seen).toEqual([0, 10, 20])
    expect(first.inspect()).toBe(second.inspect())
    // The events too
    const heard = vi.fn()
    first.on('ping', heard)
    second.forApp('app2').emit('ping', 'hi')
    expect(heard).toHaveBeenCalledWith('hi', { app: 'app2', at: expect.any(Number) })
  })

  it('a copy loaded after the runtime was installed uses it; forApp attributes through it', async () => {
    const first = await copy()
    first.lighthouse('n', () => 0)
    const second = await copy()
    second.forApp('app2').lighthouse<number>('n').set(5)
    expect(first.inspect().slices()).toEqual([expect.objectContaining({ key: 'n', value: 5, writer: 'app2' })])
  })

  it('a runtime of another protocol: warns once and keeps a store of its own', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const other = { protocol: 99, version: '9.0.0', forApp: vi.fn(), inspect: vi.fn() }
    Object.assign(holder, { [RUNTIME]: other })
    const lighthouse = await copy()

    lighthouse.lighthouse('n', () => 1)
    lighthouse.lighthouse<number>('n').set(2)

    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('protocol 99 on the page (mariner-fe 9.0.0), 1 here')
    expect(holder[RUNTIME]).toBe(other)
    expect(other.forApp).not.toHaveBeenCalled()
    expect(lighthouse.lighthouse('n').get()).toBe(2)
  })
})

describe('types', () => {
  it('a key MarinerState declares is typed; any other takes an explicit type or is unknown', async () => {
    const { lighthouse, computed, emit, on, forApp } = await copy()
    // Never called: the types are the test
    const types = () => {
      expectTypeOf(lighthouse('typed:cart')).toEqualTypeOf<Slice<{ items: string[] } | undefined>>()
      expectTypeOf(lighthouse('typed:cart', () => ({ items: [] }))).toEqualTypeOf<Slice<{ items: string[] }>>()
      // @ts-expect-error a declared key takes its declared type
      lighthouse('typed:cart', () => 42)
      expectTypeOf(lighthouse('undeclared')).toEqualTypeOf<Slice<unknown>>()
      expectTypeOf(lighthouse<number>('undeclared')).toEqualTypeOf<Slice<number | undefined>>()
      expectTypeOf(lighthouse('undeclared', () => 'x')).toEqualTypeOf<Slice<string>>()
      const key: string = 'dynamic'
      expectTypeOf(lighthouse(key, () => 1)).toEqualTypeOf<Slice<number>>()
      expectTypeOf(forApp('app1').lighthouse('typed:cart')).toEqualTypeOf<Slice<{ items: string[] } | undefined>>()
      expectTypeOf(computed(() => 1)).toEqualTypeOf<Computed<number>>()

      emit('typed:added', { id: 1 })
      // @ts-expect-error the declared payload
      emit('typed:added', { id: 'x' })
      emit('typed:cleared')
      emit('undeclared', { any: 'thing' })
      on('typed:added', (payload, meta) => {
        expectTypeOf(payload).toEqualTypeOf<{ id: number }>()
        expectTypeOf(meta.app).toEqualTypeOf<string | null>()
      })
      on('undeclared', (payload) => expectTypeOf(payload).toEqualTypeOf<unknown>())
      on<number>('undeclared', (payload) => expectTypeOf(payload).toEqualTypeOf<number>())
    }
    expect(types).toBeTypeOf('function')
  })
})
