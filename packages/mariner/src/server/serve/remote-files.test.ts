import { describe, it, expect, vi, afterEach } from 'vitest'
import { contentTag } from '../utils/sha256'
import { originFiles, remoteFiles } from './remote-files'

// The dist dir on another server, over a fake fetch: what it asks the origin, what it keeps

/** A fake origin: path (below /cdn/) → its text, an ETag per text, and every request it gets */
const originOf = (initial: Record<string, string>) => {
  const texts = { ...initial }
  const requests: { path: string; headers: Headers }[] = []
  let status: number | null = null
  let down = false
  const fetch = vi.fn(async (input: URL, init: RequestInit) => {
    const headers = new Headers(init.headers)
    const path = decodeURI(input.pathname.replace(/^\/cdn\//, ''))
    requests.push({ path: input.pathname, headers })
    if (down) throw new TypeError('fetch failed')
    if (status !== null) return new Response('refused', { status })
    if (!Object.hasOwn(texts, path)) return new Response('not found', { status: 404 })
    const etag = `"${contentTag(texts[path])}"`
    if (headers.get('if-none-match') === etag) return new Response(null, { status: 304 })
    return new Response(texts[path], { headers: { ETag: etag } })
  })
  return {
    texts,
    requests,
    fetch,
    answer: (code: number | null) => {
      status = code
    },
    unreachable: (value: boolean) => {
      down = value
    },
  }
}

const decode = (bytes: Uint8Array | null) => (bytes ? new TextDecoder().decode(bytes) : null)

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('remoteFiles', () => {
  it('reads a file over fetch once (whoever asks at the time), with its size and tag; a missing one is null', async () => {
    const origin = originOf({ 'app1/navigator.js': 'export {}\n', '_shared/vue@3/index-AbCd1234.js': 'vue' })
    const files = remoteFiles('https://origin.test/cdn', { fetch: origin.fetch })
    const [bytes, info] = await Promise.all([files.read('app1/navigator.js'), files.stat('app1/navigator.js')])
    expect(decode(bytes)).toBe('export {}\n')
    expect(info).toEqual({ size: 10, etag: contentTag('export {}\n') })
    expect(origin.requests).toHaveLength(1)
    // Each segment encoded, `@` kept
    expect(decode(await files.read('_shared/vue@3/index-AbCd1234.js'))).toBe('vue')
    expect(origin.requests[1].path).toBe('/cdn/_shared/vue@3/index-AbCd1234.js')
    expect(await files.read('app1/missing.js')).toBeNull()
    expect(await files.stat('app1/missing.js')).toBeNull()
  })

  it('asks again after ttl (a 304 keeps what it has); a content-hashed file the handler names, never', async () => {
    // Not at 0: lru-cache takes a start of 0 for no time at all
    vi.useFakeTimers({ now: 100_000 })
    const origin = originOf({ 'app1/navigator.js': 'v1', 'app1/chunk-AbCd1234.js': 'chunk' })
    const files = remoteFiles('https://origin.test/cdn/', { fetch: origin.fetch, ttl: 1000 })
    files.immutable?.(new Set(['app1/chunk-AbCd1234.js']))
    await files.read('app1/navigator.js')
    await files.read('app1/chunk-AbCd1234.js')
    vi.setSystemTime(100_500)
    await files.read('app1/navigator.js')
    expect(origin.requests).toHaveLength(2)
    vi.setSystemTime(101_500)
    expect(decode(await files.read('app1/navigator.js'))).toBe('v1')
    expect(origin.requests).toHaveLength(3)
    expect(origin.requests[2].headers.get('if-none-match')).toBe(`"${contentTag('v1')}"`)
    origin.texts['app1/navigator.js'] = 'v2'
    vi.setSystemTime(103_000)
    expect(decode(await files.read('app1/navigator.js'))).toBe('v2')
    expect(decode(await files.read('app1/chunk-AbCd1234.js'))).toBe('chunk')
    expect(origin.requests.filter((request) => request.path.endsWith('chunk-AbCd1234.js'))).toHaveLength(1)
  })

  it("sends the origin's headers (a function's, asked each time); a refusal is a missing file, said once", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const origin = originOf({ 'app1/navigator.js': 'code' })
    let token = 0
    const files = remoteFiles('https://origin.test/cdn/', {
      fetch: origin.fetch,
      ttl: 0,
      headers: () => ({ Authorization: `Bearer ${++token}` }),
    })
    await files.read('app1/navigator.js')
    await files.read('app1/navigator.js')
    expect(origin.requests.map((request) => request.headers.get('authorization'))).toEqual(['Bearer 1', 'Bearer 2'])
    origin.answer(403)
    expect(await files.read('app1/other.js')).toBeNull()
    expect(await files.read('app1/more.js')).toBeNull()
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0][0]).toContain('The origin refused https://origin.test/cdn/app1/other.js (403)')
  })

  it('keeps using what it has while the origin is down or failing; without a copy, the failure', async () => {
    const origin = originOf({ 'app1/navigator.js': 'code' })
    const files = remoteFiles('https://origin.test/cdn/', { fetch: origin.fetch, ttl: 0 })
    await files.read('app1/navigator.js')
    origin.unreachable(true)
    expect(decode(await files.read('app1/navigator.js'))).toBe('code')
    await expect(files.read('app1/other.js')).rejects.toThrow('fetch failed')
    origin.unreachable(false)
    origin.answer(503)
    expect(decode(await files.read('app1/navigator.js'))).toBe('code')
    await expect(files.read('app1/other.js')).rejects.toThrow(
      'The origin answered https://origin.test/cdn/app1/other.js with 503',
    )
  })

  it('keeps at most maxBytes, the least recently used going first', async () => {
    const origin = originOf({ a: 'aaaa', b: 'bbbb', c: 'cccc' })
    const files = remoteFiles('https://origin.test/cdn/', { fetch: origin.fetch, ttl: 60_000, maxBytes: 8 })
    files.immutable?.(new Set(['a', 'b', 'c']))
    await files.read('a')
    await files.read('b')
    await files.read('a')
    await files.read('c') // b goes
    await files.read('a')
    expect(origin.requests.map((request) => request.path)).toEqual(['/cdn/a', '/cdn/b', '/cdn/c'])
    await files.read('b')
    expect(origin.requests).toHaveLength(4)
  })

  it('gives a file to whoever waits for it though the cache dropped it meanwhile; one past maxBytes is not kept', async () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const requests: string[] = []
    const fetch = async (input: URL) => {
      requests.push(input.pathname)
      if (input.pathname.endsWith('/slow')) await held
      return new Response(input.pathname.endsWith('/big') ? 'bigger than four' : 'abcd')
    }
    const files = remoteFiles('https://origin.test/cdn/', { fetch, ttl: 60_000, maxBytes: 4 })
    const slow = files.read('slow')
    // b fills the cache: the oldest entry, slow's, still being asked for, goes
    expect(decode(await files.read('b'))).toBe('abcd')
    release()
    expect(decode(await slow)).toBe('abcd')
    expect(decode(await files.read('big'))).toBe('bigger than four')
    expect(decode(await files.read('big'))).toBe('bigger than four')
    expect(requests.filter((path) => path.endsWith('/big'))).toHaveLength(2)
    // No room at all, or a fraction of a byte: still a cache
    for (const maxBytes of [0, 0.5]) {
      expect(decode(await remoteFiles('https://origin.test/cdn/', { fetch, maxBytes }).read('b'))).toBe('abcd')
    }
  })

  it('lists what the dir says of itself: the release index, the import maps, the island runtime, the apps given', async () => {
    const origin = originOf({
      '_releases/mariner-releases.json': JSON.stringify({
        version: 1,
        apps: { app1: { current: 'v2', canary: null, releases: [{ id: 'v2' }, { id: 'v1' }] } },
        shared: {
          'vue@3': { current: 's2', releases: [{ id: 's2' }, { id: 's1' }] },
          '@vue/shared@3': { current: 's1', releases: [{ id: 's1' }] },
        },
      }),
      'importmap.js': '// mariner-import-map: names-only\n(function () {\n  var apps = ["app1","app2"]\n})()\n',
      'importmap.json': JSON.stringify({ imports: { 'navigator:app4': '/cdn/app4/navigator.js', vue: '/x.js' } }),
      'mariner-island.json': JSON.stringify({
        file: 'mariner-island-AbCd1234.js',
        map: 'mariner-island-AbCd1234.js.map',
      }),
    })
    const files = remoteFiles('https://origin.test/cdn/', { fetch: origin.fetch, apps: ['app3'] })
    expect((await files.list('')).sort()).toEqual([
      '_releases',
      '_shared',
      'app1',
      'app2',
      'app3',
      'app4',
      'mariner-island-AbCd1234.js',
      'mariner-island-AbCd1234.js.map',
    ])
    expect(await files.list('_releases')).toEqual(['app1', '_shared'])
    expect(await files.list('_releases/app1')).toEqual(['v2', 'v1'])
    expect(await files.list('_releases/_shared')).toEqual(['vue@3', '@vue'])
    expect(await files.list('_releases/_shared/vue@3')).toEqual(['s2', 's1'])
    expect(await files.list('_releases/_shared/@vue')).toEqual(['shared@3'])
    expect(await files.list('_releases/_shared/@vue/shared@3')).toEqual(['s1'])
    expect(await files.list('_releases/app9')).toEqual([])
    expect(await files.list('app1')).toEqual([])
  })
})

describe('originFiles', () => {
  it('never reads a cargo.js from the origin: one is there when the cargo loader has it', async () => {
    const origin = originOf({ 'app1/cargo.js': 'export const cargo = () => "from the origin"' })
    const load = vi.fn(async (file: string) => {
      if (file !== 'app1/cargo.js') throw new Error(`${file} is not bundled`)
      return { cargo: () => 'bundled' }
    })
    const files = originFiles({ url: 'https://origin.test/cdn/', fetch: origin.fetch }, load)
    expect(await files.read('app1/cargo.js')).toBeNull()
    expect(await files.stat('app1/cargo.js')).toEqual({ size: 0, etag: 'server' })
    expect(await files.stat('_releases/app1/v1/cargo.js')).toBeNull()
    expect(await originFiles('https://origin.test/cdn/', undefined).stat('app1/cargo.js')).toBeNull()
    expect(origin.requests).toEqual([])
    // A file named cargo.js deeper in an app's dir is a file like any other
    expect(await files.stat('app1/lib/cargo.js')).toBeNull()
    expect(origin.requests.map((request) => request.path)).toEqual(['/cdn/app1/lib/cargo.js'])
  })

  it("never reads a build's cargo.mjs from the origin either: there when the loader has it", async () => {
    const origin = originOf({
      'app1/cargo.mjs': 'export const cargo = () => "from the origin"',
      '_releases/app1/v1/cargo.mjs': 'export const cargo = () => "from the origin"',
    })
    const load = vi.fn(async (file: string) => {
      if (file !== '_releases/app1/v1/cargo.mjs') throw new Error(`${file} is not bundled`)
      return { cargo: () => 'bundled' }
    })
    const files = originFiles({ url: 'https://origin.test/cdn/', fetch: origin.fetch }, load)
    expect(await files.read('app1/cargo.mjs')).toBeNull()
    expect(await files.read('_releases/app1/v1/cargo.mjs')).toBeNull()
    expect(await files.stat('app1/cargo.mjs')).toBeNull()
    expect(await files.stat('_releases/app1/v1/cargo.mjs')).toEqual({ size: 0, etag: 'server' })
    expect(origin.requests).toEqual([])
  })

  it("never reads an ssr app's server module or its map from the origin: there when the server has its own", async () => {
    const origin = originOf({
      'shop/server-Ss00Ss00.mjs': 'export const navigator = {}',
      'shop/server-Ss00Ss00.mjs.map': '{}',
    })
    const files = originFiles({ url: 'https://origin.test/cdn/', fetch: origin.fetch }, undefined, true)
    expect(await files.read('shop/server-Ss00Ss00.mjs')).toBeNull()
    expect(await files.read('shop/server-Ss00Ss00.mjs.map')).toBeNull()
    expect(await files.stat('shop/server-Ss00Ss00.mjs')).toEqual({ size: 0, etag: 'server' })
    expect(await files.stat('shop/server-Ss00Ss00.mjs.map')).toBeNull()
    // Without server modules of its own: none
    const without = originFiles({ url: 'https://origin.test/cdn/', fetch: origin.fetch }, undefined)
    expect(await without.stat('shop/server-Ss00Ss00.mjs')).toBeNull()
    expect(origin.requests).toEqual([])
  })
})
