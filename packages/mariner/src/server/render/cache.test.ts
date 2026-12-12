import { describe, expect, it } from 'vitest'
import {
  createRenderCache,
  islandKey,
  partDigest,
  RENDER_CACHE_SIZE,
  recordOfStored,
  recordSize,
  renderCacheProblem,
  storedRecord,
  storeKey,
} from './cache'

// The render service's cache of islands' renders (server rendering, experimental), alone

const record = (html: string) => ({ html, size: html.length })
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('createRenderCache', () => {
  it("gives an app part's inputs an id, the same while kept, never one given before", () => {
    const cache = createRenderCache()
    const a = cache.part('["shop","server-v1.mjs"]')
    expect(cache.part('["shop","server-v1.mjs"]')).toBe(a)
    const b = cache.part('["shop","server-v2.mjs"]')
    expect(b).not.toBe(a)
    cache.clear()
    expect(cache.part('["shop","server-v1.mjs"]')).not.toBe(a)
    expect(cache.part('["shop","server-v1.mjs"]')).not.toBe(b)
  })

  it("makes an island's key from its part, id and props: no two inputs give one key", () => {
    expect(islandKey(1, { name: 'a' }, 'x')).toBe('1\nx\n{"name":"a"}')
    expect(islandKey(1, undefined, undefined)).toBe('1\n\n{}')
    // A newline in a value is escaped in its JSON: an id cannot pass for props
    expect(islandKey(1, { a: '\n' }, undefined)).not.toBe(islandKey(1, {}, '\n{"a":"'))
  })

  it('keeps a settled render, gives waiting callers the record, and forgets a render that settled with none', async () => {
    const cache = createRenderCache()
    const settle = cache.claim('k')
    const waiting = cache.pending('k')
    expect(waiting).toBeInstanceOf(Promise)
    expect(cache.get('k')).toBeUndefined()
    settle(record('<p>a</p>'), 60)
    expect(await waiting).toEqual(record('<p>a</p>'))
    expect(cache.pending('k')).toBeUndefined()
    expect(cache.get('k')).toEqual(record('<p>a</p>'))

    const failed = cache.claim('f')
    const after = cache.pending('f')
    failed(undefined, 60)
    expect(await after).toBeUndefined()
    expect([cache.pending('f'), cache.get('f')]).toEqual([undefined, undefined])
  })

  it('drops a record older than its maxAge', async () => {
    const cache = createRenderCache()
    cache.claim('k')(record('<p>a</p>'), 0.02)
    expect(cache.get('k')).toBeDefined()
    await wait(40)
    expect(cache.get('k')).toBeUndefined()
  })

  it('holds at most its size: the least recently used records go first', () => {
    const cache = createRenderCache({ maxSize: 4096 })
    const html = 'x'.repeat(1200)
    for (const key of ['a', 'b']) cache.claim(key)(record(html), 60)
    expect(cache.get('a')).toBeDefined()
    // Three quarters of 4 KiB for the islands: a third record drops b, the least recently used
    cache.claim('c')(record(html), 60)
    expect([cache.get('a'), cache.get('b'), cache.get('c')].map(Boolean)).toEqual([true, false, true])
    expect(cache.stats()).toEqual({ hits: 0, misses: 0, entries: 2, size: expect.any(Number), maxSize: 4096 })
    expect(cache.stats().size).toBeLessThanOrEqual(4096)
  })

  it('counts hits and misses, and keeps 64 MiB by default', () => {
    const cache = createRenderCache()
    cache.hit()
    cache.miss()
    cache.miss()
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 2, entries: 0, maxSize: RENDER_CACHE_SIZE })
  })
})

describe('recordSize', () => {
  it("counts a record's HTML, head and state as JSON; none for a state JSON cannot write", () => {
    expect(recordSize({ html: 'abc', head: 'de' })).toBe(5)
    const lighthouse = { writes: [['k', 1]], reads: [], unset: [] } as never
    expect(recordSize({ html: 'abc', lighthouse })).toBe(3 + JSON.stringify(lighthouse).length)
    expect(recordSize({ html: 'abc', pinias: [{ n: 1n }] })).toBeUndefined()
  })
})

describe('renderCacheProblem', () => {
  it('takes false or { maxSize } of at least 1 KiB, and says what is wrong with anything else', () => {
    for (const value of [undefined, false, {}, { maxSize: 1024 }, { maxSize: 64 * 1024 * 1024 }]) {
      expect(renderCacheProblem(value), JSON.stringify(value)).toBeUndefined()
    }
    expect(renderCacheProblem(true)).toBe('renderCache: false or { maxSize, store }, got true')
    expect(renderCacheProblem(64)).toBe('renderCache: false or { maxSize, store }, got 64')
    expect(renderCacheProblem({ size: 1 })).toBe(
      'renderCache has no option size: false or { maxSize, store, storeTimeout }',
    )
    expect(renderCacheProblem({ maxSize: 100 })).toBe('renderCache.maxSize: a number of bytes from 1024, got 100')
    expect(renderCacheProblem({ maxSize: '1m' })).toBe('renderCache.maxSize: a number of bytes from 1024, got "1m"')
  })

  it("takes a store's spec only where it is made from one (specs), never an empty one", () => {
    expect(renderCacheProblem({ store: 'redis://cache:6379' })).toBe(
      'renderCache.store: a spec (a string) is made into a store by createMarinerRenderer and createMarinerHandler (Node): give an unstorage storage here',
    )
    expect(renderCacheProblem({ store: 'redis://cache:6379' }, { specs: true })).toBeUndefined()
    expect(renderCacheProblem({ store: ' ' }, { specs: true })).toBe(
      'renderCache.store: a spec (redis://host:port, fs:<dir>), got ""',
    )
  })
})

describe('a record in the store', () => {
  it('goes there as JSON with its expiry and comes back the same, undefined values too; expired or another version, none', () => {
    const record = {
      html: '<p>a</p>',
      head: '<meta name="a">',
      lighthouse: {
        writes: [
          ['a:seen', ['x']],
          ['a:gone', undefined],
        ] as [string, unknown][],
        reads: [
          ['b:cart', [], false],
          ['a:theme', undefined, true],
        ] as [string, unknown, boolean][],
        unset: ['a:local'],
      },
      pinias: [{ counter: { n: 1 } }],
    }
    const made = { ...record, size: recordSize(record)! }
    const text = storedRecord(made, 2000)!
    expect(JSON.parse(text)).toEqual({
      v: 1,
      e: 2000,
      h: '<p>a</p>',
      d: '<meta name="a">',
      l: [
        [['a:seen', ['x']], ['a:gone']],
        [
          ['b:cart', 0, []],
          ['a:theme', 1],
        ],
        ['a:local'],
      ],
      p: [{ counter: { n: 1 } }],
    })
    // As text, or as unstorage gives it back parsed
    for (const value of [text, JSON.parse(text)]) {
      expect(recordOfStored(value, 1000)).toEqual({ record: made, expires: 2000 })
    }
    expect(recordOfStored(text, 2000)).toBeUndefined()
    expect(recordOfStored(text.replace('"v":1', '"v":2'), 1000)).toBeUndefined()
    expect(recordOfStored('{"v":1,"e":2000,"h":"x","l":[[[1]],[],[]]}', 1000)).toBeUndefined()
    expect(recordOfStored(storedRecord({ html: 'x', size: 1 }, 2000), 1000)).toEqual({
      record: { html: 'x', size: 1 },
      expires: 2000,
    })
  })

  it('is under a key that is the digest of its inputs: the same in every process, nothing of them in it', () => {
    const part = partDigest('["",""]', '["keep","keep/server-k1.mjs","https://shop.test",null,{"region":"eu"}]')
    expect(part).toMatch(/^[0-9a-f]{64}$/)
    expect(part).not.toBe(
      partDigest('["/mfe",""]', '["keep","keep/server-k1.mjs","https://shop.test",null,{"region":"eu"}]'),
    )
    const key = storeKey(part, { name: 'a' }, 'k1')
    expect(key).toMatch(/^mariner:render:v1:[0-9a-f]{2}:[0-9a-f]{62}$/)
    expect(storeKey(part, { name: 'a' }, 'k1')).toBe(key)
    expect(new Set([storeKey(part, { name: 'b' }, 'k1'), storeKey(part, { name: 'a' }, 'k2'), key]).size).toBe(3)
  })
})
