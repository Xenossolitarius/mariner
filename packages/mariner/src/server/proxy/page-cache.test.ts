import { createStorage } from 'unstorage'
import { describe, expect, it } from 'vitest'
import {
  createPageCache,
  descriptorOfStored,
  PAGE_STORE_PREFIX,
  pageOfStored,
  requestCaching,
  siteFreshness,
  storedPage,
  varyNames,
} from './page-cache'

// The proxy's cache of whole pages: what the site's answer and the request let it keep, and the cache itself

const answer = (headers: Record<string, string>) => new Headers(headers)

describe("the page cache: the site's answer", () => {
  it('keeps what a shared cache may keep, for its s-maxage, else max-age, less its Age', () => {
    expect(siteFreshness(answer({ 'cache-control': 'public, max-age=60' }))).toBe(60)
    expect(siteFreshness(answer({ 'cache-control': 's-maxage=30, max-age=600' }))).toBe(30)
    expect(siteFreshness(answer({ 'Cache-Control': 'PUBLIC, MAX-AGE="45"' }))).toBe(45)
    expect(siteFreshness(answer({ 'cache-control': 'public, max-age=60', age: '20' }))).toBe(40)
    expect(siteFreshness(answer({ 'cache-control': 'public, max-age=60', age: '60' }))).toBeUndefined()
    expect(siteFreshness(answer({ 'cache-control': 'public, max-age=60', vary: 'Accept-Language' }))).toBe(60)
  })

  it('keeps nothing private, unstored, revalidated, with a cookie, varying by everything or without a lifetime', () => {
    const answers: Record<string, string>[] = [
      {},
      { 'cache-control': 'max-age=60' },
      { 'cache-control': 'public' },
      { 'cache-control': 'public, max-age=0' },
      { 'cache-control': 'public, max-age=soon' },
      { 'cache-control': 'public, max-age=60, private' },
      { 'cache-control': 's-maxage=60, private="set-cookie"' },
      { 'cache-control': 'public, max-age=60, no-store' },
      { 'cache-control': 'public, max-age=60, no-cache' },
      { 'cache-control': 'public, s-maxage=60', 'set-cookie': 'session=a' },
      { 'cache-control': 'public, s-maxage=60', vary: 'Accept, *' },
      { 'cache-control': 'public', expires: 'Thu, 01 Dec 2099 16:00:00 GMT' },
    ]
    for (const headers of answers) {
      expect(siteFreshness(answer(headers)), JSON.stringify(headers)).toBeUndefined()
    }
  })

  it("reads the site's Vary as names, lower case", () => {
    expect(varyNames(answer({ vary: 'Accept-Language, Cookie' }))).toEqual(['accept-language', 'cookie'])
    expect(varyNames(answer({}))).toEqual([])
  })
})

describe('the page cache: the request', () => {
  const request = (headers: Record<string, string> = {}, method = 'GET') =>
    new Request('http://shop.test/', { method, headers })

  it('looks up and keeps for a GET; keeps only for one asking for a fresh page; neither for no-store', () => {
    expect(requestCaching(request())).toEqual({ lookup: true, keep: true })
    expect(requestCaching(request({ 'cache-control': 'max-age=0' }))).toEqual({ lookup: true, keep: true })
    expect(requestCaching(request({ 'cache-control': 'no-cache' }))).toEqual({ lookup: false, keep: true })
    expect(requestCaching(request({ pragma: 'no-cache' }))).toEqual({ lookup: false, keep: true })
    expect(requestCaching(request({ 'cache-control': 'no-store' }))).toEqual({ lookup: false, keep: false })
  })

  it('neither for another method or a request with Authorization', () => {
    expect(requestCaching(request({}, 'HEAD'))).toEqual({ lookup: false, keep: false })
    expect(requestCaching(request({}, 'POST'))).toEqual({ lookup: false, keep: false })
    expect(requestCaching(request({ authorization: 'Bearer x' }))).toEqual({ lookup: false, keep: false })
  })
})

describe('the page cache', () => {
  const page = (text: string) => ({
    body: new TextEncoder().encode(text),
    status: 200,
    statusText: 'OK',
    headers: [['content-type', 'text/html']] as [string, string][],
    at: Date.now(),
  })

  it('keeps a page under its key and what it was made of under its URL, for its time', async () => {
    const cache = createPageCache({ maxSize: 4096 })
    cache.set('http://shop.test/', { apps: ['shop'], vary: ['accept-language'] }, 'key', page('<p>kept</p>'), 0.001)
    cache.set('http://shop.test/a', { apps: ['shop'], vary: [], base: '/a' }, 'key-a', page('<p>a</p>'), 60)
    expect(cache.describe('http://shop.test/')).toEqual({ apps: ['shop'], vary: ['accept-language'] })
    expect(new TextDecoder().decode(cache.get('key-a')!.body)).toBe('<p>a</p>')
    expect(cache.stats()).toMatchObject({ entries: 2, maxSize: 4096 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(cache.get('key')).toBeUndefined()
    expect(cache.describe('http://shop.test/')).toBeUndefined()
    expect(cache.describe('http://shop.test/a')).toEqual({ apps: ['shop'], vary: [], base: '/a' })
  })

  it('keeps no page larger than it, drops the least recently used past its size, and counts', () => {
    const cache = createPageCache({ maxSize: 2048 })
    cache.set('u0', { apps: ['shop'], vary: [] }, 'big', page('x'.repeat(4000)), 60)
    expect(cache.get('big')).toBeUndefined()
    expect(cache.describe('u0')).toBeUndefined()
    cache.set('u1', { apps: ['shop'], vary: [] }, 'one', page('x'.repeat(900)), 60)
    cache.set('u2', { apps: ['shop'], vary: [] }, 'two', page('x'.repeat(900)), 60)
    cache.set('u3', { apps: ['shop'], vary: [] }, 'three', page('x'.repeat(900)), 60)
    expect(cache.get('one')).toBeUndefined()
    expect(cache.get('three')).toBeDefined()
    cache.hit()
    cache.miss()
    cache.miss()
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 2, entries: 2 })
    expect(cache.stats().size).toBeLessThanOrEqual(2048)
    cache.clear()
    expect(cache.stats()).toMatchObject({ entries: 0, size: 0 })
  })
})

describe('the page cache with a store shared between processes', () => {
  const page = (text: string, at = Date.now()) => ({
    body: new TextEncoder().encode(text),
    status: 200,
    statusText: 'OK',
    headers: [
      ['content-type', 'text/html'],
      ['cache-control', 'public, max-age=60'],
    ] as [string, string][],
    at,
  })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
  const descriptor = { apps: ['shop'], vary: ['accept-language'], base: '/shop' }

  it('writes the descriptor as JSON and the page as bytes, each under a SHA-256 key with its time to live', async () => {
    const written: { key: string; value: unknown; ttl?: number }[] = []
    const storage = createStorage()
    const cache = createPageCache({
      maxSize: 4096,
      store: {
        getItem: (key) => storage.getItem(key),
        setItem: async (key, value, options) => {
          written.push({ key, value, ttl: (options as { ttl?: number } | undefined)?.ttl })
        },
        setItemRaw: async (key, value, options) => {
          written.push({ key, value, ttl: (options as { ttl?: number } | undefined)?.ttl })
        },
      },
    })
    expect(cache.shared).toBe(true)
    const kept = page('<p>kept</p>')
    cache.set('http://shop.test/?q=a', descriptor, 'the key', kept, 30)
    await settle()
    expect(written.map(({ key }) => key)).toEqual([
      expect.stringMatching(new RegExp(`^${PAGE_STORE_PREFIX}d:[0-9a-f]{2}:[0-9a-f]{62}$`)),
      expect.stringMatching(new RegExp(`^${PAGE_STORE_PREFIX}p:[0-9a-f]{2}:[0-9a-f]{62}$`)),
    ])
    expect(written.map(({ ttl }) => ttl)).toEqual([30, 30])
    // Neither key carries the URL or the page's key
    expect(written.some(({ key }) => key.includes('shop.test') || key.includes('the key'))).toBe(false)
    expect(JSON.parse(written[0]!.value as string)).toEqual({
      v: 1,
      e: kept.at + 30_000,
      a: ['shop'],
      y: ['accept-language'],
      b: '/shop',
    })
    expect(pageOfStored(written[1]!.value, Date.now())).toEqual({ page: kept, expires: kept.at + 30_000 })
  })

  it("gives another process's cache the descriptor and the page, kept there for the time they have left", async () => {
    const storage = createStorage()
    const one = createPageCache({ maxSize: 4096, store: storage })
    const two = createPageCache({ maxSize: 4096, store: storage })
    const kept = page('<p>made in one</p>')
    one.set('http://shop.test/', descriptor, 'key', kept, 60)
    await settle()
    expect(two.describe('http://shop.test/')).toBeUndefined()
    expect(await two.describeShared('http://shop.test/')).toEqual(descriptor)
    expect(two.describe('http://shop.test/')).toEqual(descriptor)
    expect(two.get('key')).toBeUndefined()
    const found = await two.find('key')
    expect(found).toEqual(kept)
    expect(two.get('key')).toEqual(kept)
    expect(two.stats().store).toMatchObject({ hits: 2, misses: 0, failures: 0 })
    // Unstored URLs: asked once, then not again for a second
    expect(await two.describeShared('http://shop.test/none')).toBeUndefined()
    expect(await two.describeShared('http://shop.test/none')).toBeUndefined()
    expect(two.stats().store).toMatchObject({ hits: 2, misses: 1 })
    expect(await two.find('none')).toBeUndefined()
  })

  it('takes an expired, broken or other version record as none', async () => {
    const now = Date.now()
    const kept = page('<p>old</p>', now - 120_000)
    expect(pageOfStored(storedPage(kept, now + 1000), now)?.page).toEqual(kept)
    expect(pageOfStored(storedPage(kept, now - 60_000), now)).toBeUndefined()
    expect(pageOfStored(new Uint8Array([0, 0, 0, 9, 123]), now)).toBeUndefined()
    expect(pageOfStored('text', now)).toBeUndefined()
    const head = new TextEncoder().encode(JSON.stringify({ v: 2 }))
    const otherVersion = new Uint8Array(4 + head.byteLength)
    new DataView(otherVersion.buffer).setUint32(0, head.byteLength)
    otherVersion.set(head, 4)
    expect(pageOfStored(otherVersion, now)).toBeUndefined()
    expect(descriptorOfStored({ v: 1, e: now + 1, a: ['shop'], y: [] }, now)).toEqual({
      descriptor: { apps: ['shop'], vary: [] },
      expires: now + 1,
    })
    for (const value of ['{', '[]', { v: 2, e: now + 1, a: [], y: [] }, { v: 1, e: now, a: [], y: [] }, { v: 1 }]) {
      expect(descriptorOfStored(value, now), JSON.stringify(value)).toBeUndefined()
    }
    // Counted as unusable, never a hit: a page kept 60 s two minutes ago
    const storage = createStorage()
    createPageCache({ maxSize: 4096, store: storage }).set('http://shop.test/', descriptor, 'key', kept, 60)
    await settle()
    const cache = createPageCache({ maxSize: 4096, store: storage })
    expect(await cache.describeShared('http://shop.test/')).toBeUndefined()
    expect(await cache.find('key')).toBeUndefined()
    expect(cache.stats().store).toMatchObject({ hits: 0 })
  })

  it("lets the page views asking while a page's render is in flight wait for it, with a store only", async () => {
    const cache = createPageCache({ maxSize: 4096, store: createStorage() })
    const land = cache.takeOff('http://shop.test/', descriptor, 'key', 60)!
    expect(land).toBeTypeOf('function')
    // One flight per key; the URL described meanwhile
    expect(cache.takeOff('http://shop.test/', descriptor, 'key', 60)).toBeUndefined()
    expect(cache.describe('http://shop.test/')).toEqual(descriptor)
    const waiting = [cache.flight('key')!, cache.flight('key')!]
    const kept = page('<p>once</p>')
    land(kept)
    expect(await Promise.all(waiting)).toEqual([kept, kept])
    expect(cache.flight('key')).toBeUndefined()
    // A render not kept: the waiting ones get nothing and go on
    const again = cache.takeOff('http://shop.test/', descriptor, 'key', 60)!
    const waiter = cache.flight('key')
    again(undefined)
    expect(await waiter).toBeUndefined()
    // Without a store, nothing waits: a page's renders are as they were
    expect(createPageCache({ maxSize: 4096 }).takeOff('http://shop.test/', descriptor, 'key', 60)).toBeUndefined()
    expect(createPageCache({ maxSize: 4096 }).shared).toBe(false)
  })
})
