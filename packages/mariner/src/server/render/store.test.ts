import { createStorage } from 'unstorage'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { type CacheStore, guardStore, STORE_WRITES, storeProblem, storeTimeoutProblem } from './store'

// A cache store shared between processes behind its guard (server rendering, experimental): the render cache's and the
// proxy's second level. Reads bounded and never failing, writes never waited for

const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

describe('guardStore', () => {
  let warn: MockInstance<typeof console.warn>
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  it('reads and writes an unstorage storage: text with getItem/setItem, bytes with the raw methods', async () => {
    const storage = createStorage()
    const store = guardStore(storage, { label: 'test' })
    store.set('a:b', '{"v":1}', 10)
    store.set('a:c', new Uint8Array([1, 2, 255]), 10)
    await tick()
    // unstorage parses JSON text back (`destr`); bytes come back as bytes
    expect(await store.get('a:b')).toEqual({ v: 1 })
    expect(new Uint8Array((await store.getRaw('a:c')) as Uint8Array)).toEqual(new Uint8Array([1, 2, 255]))
    expect(await store.get('a:none')).toBeUndefined()
    expect(store.stats()).toEqual({ hits: 0, misses: 1, failures: 0, skipped: 0, writes: 2, dropped: 0 })
  })

  it('counts a write that fails or never ends as a failure, drops writes past the ones in flight', async () => {
    const pending: (() => void)[] = []
    const store: CacheStore = {
      getItem: async () => null,
      setItem: (key) =>
        key === 'fails'
          ? Promise.reject(new Error('READONLY'))
          : new Promise<void>((resolve) => {
              pending.push(resolve)
            }),
    }
    const guarded = guardStore(store, { label: 'test', timeout: 5 })
    guarded.set('fails', 'x', 1)
    for (let i = 0; i < STORE_WRITES + 3; i++) guarded.set(`k${i}`, 'x', 1)
    expect(guarded.stats()).toMatchObject({ writes: STORE_WRITES, dropped: 4 })
    await tick()
    expect(guarded.stats().failures).toBe(1)
    // A write is let go of after a second at most: then a failure
    await new Promise((resolve) => setTimeout(resolve, 1050))
    expect(guarded.stats().failures).toBe(STORE_WRITES)
    expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
      '[mariner] test store: a write failed: READONLY (the page goes on without it)',
      '[mariner] test store: a write took longer than 1000 ms (the page goes on without it)',
      '[mariner] test store: 5 failures in a row: left alone for 10 s at a time until it answers',
    ])
    for (const resolve of pending) resolve()
  })

  it('takes an answer that came while a render held the event loop past the read timeout', async () => {
    const { stat } = await import('node:fs/promises')
    // The answer is I/O (a stat in libuv's pool): it is there once the loop is free, read after the timers
    const store: CacheStore = {
      getItem: async () => {
        await stat(import.meta.filename)
        return 'kept'
      },
      setItem: async () => {},
    }
    const guarded = guardStore(store, { label: 'test', timeout: 20 })
    // From the check phase: the next turn of the loop runs the timers first, then the I/O
    await new Promise((resolve) => setImmediate(resolve))
    const read = guarded.get('k')
    // A render holding the loop for three times the timeout
    const until = performance.now() + 60
    let spins = 0
    while (performance.now() < until) spins++
    expect(spins).toBeGreaterThan(0)
    expect(await read).toBe('kept')
    expect(guarded.stats().failures).toBe(0)
    expect(warn).not.toHaveBeenCalled()
  })

  it('says what is wrong with a store or a timeout given as an option', () => {
    expect(storeProblem(createStorage(), 'cache.store')).toBeUndefined()
    expect(storeProblem('redis://localhost', 'cache.store')).toBe(
      'cache.store: an unstorage storage (getItem, setItem)',
    )
    expect(storeTimeoutProblem(undefined, 't')).toBeUndefined()
    expect(storeTimeoutProblem(50, 't')).toBeUndefined()
    expect(storeTimeoutProblem(-1, 't')).toBe('t: a number of ms from 1 to 60000, got -1')
  })
})
