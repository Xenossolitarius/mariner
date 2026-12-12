import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { specStore } from './spec-store'

// A cache store named by its spec, made on first use: what the renderer, the handler and each render thread make from
// `cache.store`/`renderCache.store` when it is a string

describe('specStore', () => {
  const dirs: string[] = []
  const dir = () => {
    const made = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-spec-store-'))
    dirs.push(made)
    return made
  }
  afterEach(() => {
    for (const made of dirs.splice(0)) fs.rmSync(made, { recursive: true, force: true })
  })

  it('makes the store on first use, text and bytes alike, and closes it', async () => {
    const base = dir()
    const store = specStore(`fs:${base}`)
    // Nothing made yet
    expect(fs.readdirSync(base)).toEqual([])
    await store.setItem('mariner:render:v1:aa:bb', '{"v":1}')
    await store.setItemRaw!('mariner:page:v1:p:cc:dd', new Uint8Array([1, 2, 255]))
    expect(await store.getItem('mariner:render:v1:aa:bb')).toEqual({ v: 1 })
    expect(new Uint8Array((await store.getItemRaw!('mariner:page:v1:p:cc:dd')) as Uint8Array)).toEqual(
      new Uint8Array([1, 2, 255]),
    )
    expect(await store.getItem('mariner:none')).toBeNull()
    // Another process's store over the same spec sees it
    const other = specStore(`fs:${base}`)
    expect(await other.getItem('mariner:render:v1:aa:bb')).toEqual({ v: 1 })
    await store.dispose()
    await other.dispose()
  })

  it("rejects every call with the spec's problem; dispose without a use does nothing", async () => {
    const store = specStore('memcached://cache')
    await expect(store.getItem('a')).rejects.toThrow('--cache-store: redis://host:port (Redis), or fs:<dir>')
    await expect(store.setItem('a', 'b')).rejects.toThrow('--cache-store')
    await store.dispose()
    await specStore('fs:unused').dispose()
    expect(fs.existsSync('unused')).toBe(false)
  })
})
