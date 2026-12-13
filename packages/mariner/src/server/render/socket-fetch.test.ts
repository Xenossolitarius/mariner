import { describe, it, expect, afterEach, vi } from 'vitest'
import { socketFetch } from './socket-fetch'

// On Bun only: undici's fetch over a real socket is in `next/` and `nuxt/`'s tests ("over a Unix domain socket")

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('socketFetch on Bun', () => {
  it("is Bun's fetch with the socket's path; one warning where the buffers cannot be raised", async () => {
    vi.stubGlobal('Bun', {})
    const fetch = vi.fn(async () => Response.json({ islands: [] }))
    vi.stubGlobal('fetch', fetch)
    const ffi = vi.spyOn(process, 'getBuiltinModule').mockReturnValue(undefined as never)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const url = 'http://mariner.test/mfe/_mariner/render'
    const init = { method: 'POST', body: '{}' }
    await socketFetch('/run/one.sock', false)(url, init)
    expect(fetch).toHaveBeenLastCalledWith(url, { ...init, unix: '/run/one.sock' })
    expect(ffi).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    // More than any system gives (Linux's default, about 208 KiB, already covers 128 KiB: nothing to raise there)
    const raised = socketFetch('/run/two.sock', 64 * 1024 * 1024)
    await raised(url, init)
    await raised(url, init)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(warn).toHaveBeenCalledOnce()
    expect(String(warn.mock.calls[0]![0])).toContain('/run/two.sock')
  })
})
