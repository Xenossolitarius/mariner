import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Redis } from 'ioredis'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { guardStore } from '../render/store'
import { CacheStoreError, cacheStoreSpec, openCacheStore, specText, type OpenedStore } from './cache-store'
import { redisServerBinary, startRedis, type RedisDouble } from './redis-double'

describe('cacheStoreSpec', () => {
  it('reads a Redis URL as it is, a directory against the working directory', () => {
    expect(cacheStoreSpec('redis://localhost:6379')).toEqual({ kind: 'redis', url: 'redis://localhost:6379' })
    expect(cacheStoreSpec(' rediss://user:pw@cache.internal:6380/2 ')).toEqual({
      kind: 'redis',
      url: 'rediss://user:pw@cache.internal:6380/2',
    })
    expect(cacheStoreSpec('fs:.cache/mariner', '/srv/site')).toEqual({ kind: 'fs', dir: '/srv/site/.cache/mariner' })
    expect(cacheStoreSpec('/var/cache/mariner', '/srv/site')).toEqual({ kind: 'fs', dir: '/var/cache/mariner' })
    expect(cacheStoreSpec('renders', '/srv/site')).toEqual({ kind: 'fs', dir: '/srv/site/renders' })
  })

  it('refuses another scheme, nothing, and a Redis URL that is no URL', () => {
    for (const value of ['memcached://localhost:11211', 'fs:https://x.test/', '', ' ', 'fs:']) {
      expect(() => cacheStoreSpec(value), value).toThrow(CacheStoreError)
    }
    expect(() => cacheStoreSpec('memcached://localhost')).toThrow(
      '--cache-store: redis://host:port (Redis), or fs:<dir> or a path (a directory), got "memcached://localhost"',
    )
    expect(() => cacheStoreSpec('redis://[nope')).toThrow('--cache-store: redis://[nope is not a URL')
  })

  it('names a spec without its password', () => {
    expect(specText(cacheStoreSpec('redis://user:hunter2@cache:6379/1'))).toBe('redis://user:***@cache:6379/1')
    expect(specText(cacheStoreSpec('fs:/var/cache/mariner'))).toBe('fs:/var/cache/mariner')
  })
})

describe('openCacheStore', () => {
  afterEach(() => {
    vi.doUnmock('unstorage')
    vi.doUnmock('unstorage/drivers/redis')
    vi.restoreAllMocks()
  })

  it('makes a directory store: text and bytes kept as files under the key', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-cache-store-'))
    try {
      const store = await openCacheStore(cacheStoreSpec(`fs:${dir}`))
      await store.setItem('mariner:render:v1:ab:cdef', '{"v":1}')
      expect(await store.getItem('mariner:render:v1:ab:cdef')).toEqual({ v: 1 })
      expect(fs.readFileSync(path.join(dir, 'mariner/render/v1/ab/cdef'), 'utf8')).toBe('{"v":1}')
      await store.setItemRaw!('mariner:page:v1:00:11', new Uint8Array([1, 2, 255]))
      expect(new Uint8Array((await store.getItemRaw!('mariner:page:v1:00:11')) as ArrayLike<number>)).toEqual(
        new Uint8Array([1, 2, 255]),
      )
      await store.dispose()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('says which package to install when unstorage or ioredis is missing, never a stack trace', async () => {
    const missing = (name: string) => {
      const error = new Error(`Cannot find package '${name}' imported from /srv/site/node_modules/x.mjs`)
      Object.assign(error, { code: 'ERR_MODULE_NOT_FOUND' })
      return error
    }
    vi.doMock('unstorage/drivers/redis', () => {
      throw missing('ioredis')
    })
    await expect(openCacheStore(cacheStoreSpec('redis://user:pw@cache:6379'))).rejects.toThrow(
      new CacheStoreError(
        "--cache-store redis://user:***@cache:6379 needs ioredis (unstorage's Redis driver's client): install it next to unstorage (npm install ioredis)",
      ),
    )
    vi.doMock('unstorage', () => {
      throw missing('unstorage')
    })
    await expect(openCacheStore(cacheStoreSpec('redis://cache:6379'))).rejects.toThrow(
      new CacheStoreError(
        '--cache-store needs unstorage (an optional peer of mariner-fe): install it next to mariner-fe (npm install unstorage ioredis)',
      ),
    )
    await expect(openCacheStore(cacheStoreSpec('fs:/tmp/x'))).rejects.toThrow('(npm install unstorage)')
  })
})

describe.skipIf(!redisServerBinary())('a Redis store (a redis-server of the test’s own)', () => {
  let redis: RedisDouble
  let store: OpenedStore
  let client: Redis
  const warnings: string[] = []

  beforeAll(async () => {
    redis = await startRedis()
    store = await openCacheStore(cacheStoreSpec(redis.url), (message) => warnings.push(message))
    client = new Redis(redis.url, { lazyConnect: true })
    await client.connect()
  })
  afterAll(async () => {
    client?.disconnect()
    await store?.dispose()
    await redis?.stop()
  })

  it('keeps a record with its expiry in Redis (whole seconds), and gives it back', async () => {
    const guarded = guardStore(store, { label: 'render cache' })
    guarded.set('mariner:render:v1:0a:test', '{"v":1,"e":1,"h":"<p>a</p>"}', 1.2)
    await vi.waitFor(async () =>
      expect(await client.get('mariner:render:v1:0a:test')).toBe('{"v":1,"e":1,"h":"<p>a</p>"}'),
    )
    expect(await client.ttl('mariner:render:v1:0a:test')).toBe(2)
    expect(await guarded.get('mariner:render:v1:0a:test')).toEqual({ v: 1, e: 1, h: '<p>a</p>' })
    guarded.hit()
    expect(await guarded.get('mariner:render:v1:0a:none')).toBeUndefined()
    expect(guarded.stats()).toMatchObject({ hits: 1, misses: 1, failures: 0, writes: 1 })
  })

  it('keeps bytes as bytes', async () => {
    const guarded = guardStore(store, { label: 'page cache' })
    guarded.set('mariner:page:v1:0b:test', new Uint8Array([0, 1, 254, 255]), 60)
    await vi.waitFor(async () => expect(await client.exists('mariner:page:v1:0b:test')).toBe(1))
    const value = await guarded.getRaw('mariner:page:v1:0b:test')
    expect(new Uint8Array(value as ArrayLike<number>)).toEqual(new Uint8Array([0, 1, 254, 255]))
  })

  it('goes on without Redis when it stops: a read fails or comes late within the timeout, one warning per problem', async () => {
    const spare = await startRedis()
    // Stopped whatever the assertions say (stopping twice is nothing)
    onTestFinished(() => spare.stop())
    const lost: string[] = []
    const opened = await openCacheStore(cacheStoreSpec(spare.url), (message) => lost.push(message))
    const guardWarnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const guarded = guardStore(opened, { label: 'render cache', timeout: 50 })
    expect(await guarded.get('mariner:render:v1:00:x')).toBeUndefined()
    expect(guarded.stats()).toMatchObject({ misses: 1, failures: 0 })
    await spare.stop()
    const started = performance.now()
    for (let read = 0; read < 3; read++) expect(await guarded.get('mariner:render:v1:00:x')).toBeUndefined()
    expect(performance.now() - started).toBeLessThan(3 * 50 + 400)
    expect(guarded.stats().failures).toBe(3)
    await vi.waitFor(() => expect(lost.length).toBeGreaterThan(0))
    expect(lost[0]).toMatch(
      new RegExp(
        `^\\[mariner\\] cache store redis://127\\.0\\.0\\.1:${spare.port}: .+ \\(the pages render without it meanwhile\\)$`,
      ),
    )
    expect(new Set(lost).size).toBe(lost.length)
    expect(guardWarnings.mock.calls.length).toBeGreaterThan(0)
    expect(guardWarnings.mock.calls.length).toBeLessThanOrEqual(2)
    await opened.dispose()
    expect(warnings).toEqual([])
  })
})
