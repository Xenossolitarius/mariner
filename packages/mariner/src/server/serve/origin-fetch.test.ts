import { describe, it, expect, afterEach, vi } from 'vitest'
import { nodeFetch } from './node-fetch'
import { originFetch } from './origin-fetch'

afterEach(() => vi.unstubAllGlobals())

describe('originFetch', () => {
  it("is undici's client on Node, toward a socket on Deno too", async () => {
    vi.stubGlobal('navigator', { userAgent: 'Node.js/26' })
    expect(await originFetch()).toBe(nodeFetch)
    expect(await originFetch('/run/site.sock')).toBeTypeOf('function')
    vi.stubGlobal('navigator', { userAgent: 'Deno/2.9.9' })
    vi.stubGlobal('Deno', {})
    expect(await originFetch()).toBeUndefined()
    expect(await originFetch('/run/site.sock')).toBeTypeOf('function')
  })

  it("is Bun's own fetch on Bun, which takes a socket's path", async () => {
    vi.stubGlobal('Bun', {})
    const fetch = vi.fn(async () => new Response('page'))
    vi.stubGlobal('fetch', fetch)
    expect(await originFetch()).toBeUndefined()
    const request = new Request('http://shop.test/page')
    const client = await originFetch('/run/site.sock')
    expect(await (await client!(request)).text()).toBe('page')
    expect(fetch).toHaveBeenCalledExactlyOnceWith(request, { unix: '/run/site.sock' })
  })
})
