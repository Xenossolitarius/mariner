import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { callCargo, type CargoModule, createCargoCache } from './cargo-cache'
import { createMarinerHandler } from './mariner-handler'

describe('createCargoCache', () => {
  const loader = () => {
    const loads: string[] = []
    const load = async (file: string, info: { etag: string }): Promise<CargoModule> => {
      loads.push(`${file}@${info.etag}`)
      return { cargo: () => `${file}@${info.etag}` }
    }
    return { loads, load }
  }

  it('imports a file once per version (its entity tag), and again when it changes', async () => {
    const { loads, load } = loader()
    const cache = createCargoCache(load, 10)
    for (let i = 0; i < 5; i++) await cache.get('app1/cargo.js', { size: 1, etag: 'aaaa' })
    expect(loads).toEqual(['app1/cargo.js@aaaa'])
    expect(await callCargo(await cache.get('app1/cargo.js', { size: 2, etag: 'bbbb' }))).toBe('app1/cargo.js@bbbb')
    expect(loads).toEqual(['app1/cargo.js@aaaa', 'app1/cargo.js@bbbb'])
    expect(cache.size).toBe(1)
  })

  it('keeps at most `max` files, the least recently run going first', async () => {
    const { loads, load } = loader()
    const cache = createCargoCache(load, 2)
    const info = { size: 1, etag: 'tag' }
    await cache.get('a', info)
    await cache.get('b', info)
    await cache.get('a', info)
    await cache.get('c', info)
    expect(cache.size).toBe(2)
    await cache.get('a', info)
    expect(loads).toEqual(['a@tag', 'b@tag', 'c@tag'])
    await cache.get('b', info)
    expect(loads.at(-1)).toBe('b@tag')
  })

  it('drops the files no longer in use', async () => {
    const { load } = loader()
    const cache = createCargoCache(load, 10)
    await cache.get('app1/cargo.js', { size: 1, etag: 'x' })
    await cache.get('_releases/app1/v1/cargo.js', { size: 1, etag: 'y' })
    cache.keep(new Set(['app1/cargo.js']))
    expect(cache.size).toBe(1)
  })
})

describe('the handler runs each cargo module, imported once per version of its file', () => {
  let dist: string
  const loads = () => (globalThis as { __cargoCacheLoads?: Record<string, number> }).__cargoCacheLoads ?? {}
  const cargoSource = (name: string, value: string) =>
    [
      'const loads = (globalThis.__cargoCacheLoads ??= {})',
      `loads[${JSON.stringify(name)}] = (loads[${JSON.stringify(name)}] ?? 0) + 1`,
      'let runs = 0',
      `export const cargo = async () => ({ value: ${JSON.stringify(value)}, runs: ++runs })`,
      '',
    ].join('\n')
  const manifest = (cargo: 'runtime' | 'inline', release?: string) => ({
    version: 1,
    name: 'app1',
    entry: 'navigator.js',
    exports: ['navigator'],
    files: [],
    integrity: {},
    navigators: [],
    shared: {},
    cargo,
    links: 'pinned',
    ...(release && { release: { id: release, at: '2026-12-02T00:00:00.000Z' } }),
  })
  const write = (file: string, content: unknown) => {
    fs.mkdirSync(path.dirname(path.join(dist, file)), { recursive: true })
    fs.writeFileSync(path.join(dist, file), typeof content === 'string' ? content : JSON.stringify(content))
  }

  beforeAll(() => {
    dist = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-cargo-cache-')))
    write('app1/navigator.js', 'export const navigator = {}\n')
    write('app1/mariner-manifest.json', manifest('runtime', 'v2'))
    write('app1/cargo.js', cargoSource('live', 'one'))
    write('_releases/app1/v1/release.json', {
      version: 1,
      app: 'app1',
      id: 'v1',
      at: '2026-12-01T00:00:00.000Z',
      cargo: true,
      manifest: { ...manifest('runtime'), entry: 'navigator-11111111.js' },
    })
    write('_releases/app1/v1/cargo.js', cargoSource('release', 'old'))
    write('_releases/app1/v2/release.json', {
      version: 1,
      app: 'app1',
      id: 'v2',
      at: '2026-12-02T00:00:00.000Z',
      cargo: true,
      manifest: { ...manifest('runtime'), entry: 'navigator-22222222.js' },
    })
  })

  afterAll(() => {
    fs.rmSync(dist, { recursive: true, force: true })
  })

  const data = async (response: Response) =>
    JSON.parse(/^export default (.*);\n$/.exec(await response.text())![1]) as { value: string; runs: number }

  it('runs the function per request without importing the module again; a changed file is imported again', async () => {
    const handler = createMarinerHandler({ dist, releaseTtl: 0, overrides: true })
    const request = (headers: Record<string, string> = {}) =>
      handler(new Request('http://localhost/app1/cargo-data.js', { headers }))
    for (let i = 1; i <= 20; i++) expect(await data(await request())).toEqual({ value: 'one', runs: i })
    expect(loads().live).toBe(1)

    // A release's cargo: its own module, kept apart from the live one's
    for (let i = 1; i <= 3; i++) {
      expect(await data(await request({ 'Mariner-Release': 'app1@v1' }))).toEqual({ value: 'old', runs: i })
    }
    expect(loads()).toEqual({ live: 1, release: 1 })

    // A deploy changes the file: the next request imports it, once
    write('app1/cargo.js', cargoSource('live', 'two, redeployed'))
    for (let i = 1; i <= 5; i++) expect(await data(await request())).toEqual({ value: 'two, redeployed', runs: i })
    expect(loads()).toEqual({ live: 2, release: 1 })
  })
})
