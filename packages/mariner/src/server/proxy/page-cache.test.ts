import { describe, expect, it } from 'vitest'
import { createPageCache, requestCaching, siteFreshness, varyNames } from './page-cache'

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
