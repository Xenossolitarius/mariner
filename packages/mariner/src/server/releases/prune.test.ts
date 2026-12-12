import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AppManifest } from '../build/navigator-output'
import { parseDuration, pruneDist } from './prune'
import { readRecords } from './records'
import type { ReleaseRecord } from './types'

// A linked dist dir with app1's history: v1 (a month old), v2 (ten days), v3 (live), and what is no
// Mariner file of anyone's: a host page, a public file, a file with a name that looks hashed

let dist: string
const now = new Date('2026-12-06T12:00:00.000Z')
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000)
const at = (file: string) => path.join(dist, file)
const write = (file: string, content: unknown, age = 30) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true })
  fs.writeFileSync(at(file), typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n')
  fs.utimesSync(at(file), daysAgo(age), daysAgo(age))
}
const exists = (file: string) => fs.existsSync(at(file))

const manifest = (entry: string, files: string[], extra: Partial<AppManifest> = {}): AppManifest => ({
  version: 1,
  name: 'app1',
  entry,
  exports: ['navigator'],
  files,
  integrity: {},
  navigators: [],
  shared: {},
  cargo: null,
  links: 'pinned',
  ...extra,
})

const release = (id: string, days: number, entry: string, chunk: string, extra: Partial<ReleaseRecord> = {}) => {
  write(
    `app1/${entry}`,
    `import "./${chunk}"\nimport "/_shared/vue@3/index-Vvvvvvvv.js"\nexport const navigator = "${id}"\n`,
    days,
  )
  write(`app1/${chunk}`, `export const id = "${id}"\n`, days)
  write(
    `_releases/app1/${id}/release.json`,
    {
      version: 1,
      app: 'app1',
      id,
      at: daysAgo(days).toISOString(),
      live: daysAgo(days).toISOString(),
      manifest: manifest(entry, [entry, chunk]),
      ...extra,
    } satisfies ReleaseRecord,
    days,
  )
}

beforeEach(() => {
  dist = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-prune-')))
  release('v1', 30, 'navigator-11111111.js', 'chunk-1111aaaa.js', { replaced: daysAgo(20).toISOString() })
  release('v2', 10, 'navigator-22222222.js', 'chunk-2222aaaa.js', { replaced: daysAgo(9).toISOString() })
  release('v3', 1, 'navigator-33333333.js', 'chunk-3333aaaa.js')
  write('app1/navigator.js', 'import "./chunk-3333aaaa.js"\nexport const navigator = "v3"\n', 1)
  write(
    'app1/mariner-manifest.json',
    { ...manifest('navigator.js', ['chunk-3333aaaa.js']), release: { id: 'v3', at: '' } },
    1,
  )
  // The shared package: its module now, and one an earlier build wrote
  write('_shared/vue@3/index-Vvvvvvvv.js', 'export const vue = 3\n')
  write('_shared/vue@3/index-OldOldOl.js', 'export const vue = 2\n')
  write('_shared/vue@3/mariner-package.json', {
    name: 'vue',
    line: '3',
    version: '3.5.0',
    pointers: {},
    entries: { vue: 'vue@3/index-Vvvvvvvv.js' },
    apps: ['app1'],
    files: ['vue@3/index-Vvvvvvvv.js'],
    integrity: {},
  })
  write('_shared/mariner-shared.json', { version: 1, packages: [], files: [], integrity: {} })
  // A shared fleet's chunk nothing imports any more
  write('chunks/common-Cccccccc.js', 'export {}\n')
  // Not Mariner's to delete
  write('index.html', '<!doctype html>')
  write('mariner.host.html', '<!-- mariner -->')
  write('app1/robots.txt', 'User-agent: *')
  write('app1/logo-a1b2c3d4.png', 'png')
  write('assets/app-Zzzzzzzz.js', 'export {}\n')
  write('mariner-island.js', 'island')
})
afterEach(() => {
  fs.rmSync(dist, { recursive: true, force: true })
})

describe('parseDuration', () => {
  it('reads 7d, 12h, 30m, 45s, 2w and 0', () => {
    expect(parseDuration('7d')).toBe(7 * 86_400_000)
    expect(parseDuration('12h')).toBe(12 * 3_600_000)
    expect(parseDuration('30m')).toBe(1_800_000)
    expect(parseDuration('45s')).toBe(45_000)
    expect(parseDuration('2w')).toBe(14 * 86_400_000)
    expect(parseDuration('0')).toBe(0)
    expect(parseDuration('7')).toBeUndefined()
    expect(parseDuration('soon')).toBeUndefined()
  })
})

describe('pruneDist', () => {
  it('keeps the live release, the newest --keep and any within the grace period; deletes what nothing kept needs', async () => {
    const report = await pruneDist({ distRoot: dist, keep: 1, graceMs: 7 * 86_400_000, now })

    expect(report.kept).toEqual([{ app: 'app1', id: 'v3', why: ['live', 'latest', 'grace'] }])
    expect(report.releases).toEqual([
      { app: 'app1', id: 'v1' },
      { app: 'app1', id: 'v2' },
    ])
    expect(report.files).toEqual([
      '_shared/vue@3/index-OldOldOl.js',
      'app1/chunk-1111aaaa.js',
      'app1/chunk-2222aaaa.js',
      'app1/navigator-11111111.js',
      'app1/navigator-22222222.js',
      'chunks/common-Cccccccc.js',
    ])
    expect(report.bytes).toBeGreaterThan(0)
    for (const file of report.files) expect(exists(file)).toBe(false)
    expect(exists('_releases/app1/v1')).toBe(false)
    expect([...readRecords(dist).get('app1')!].map((record) => record.id)).toEqual(['v3'])
    // What the live release needs, through its imports too (the shared module), stays
    for (const file of ['app1/navigator.js', 'app1/navigator-33333333.js', 'app1/chunk-3333aaaa.js']) {
      expect(exists(file)).toBe(true)
    }
    expect(exists('_shared/vue@3/index-Vvvvvvvv.js')).toBe(true)
    // Never touched: pages, public files, names that look hashed but no manifest lists, dirs not Mariner's
    for (const file of [
      'index.html',
      'mariner.host.html',
      'app1/robots.txt',
      'app1/logo-a1b2c3d4.png',
      'assets/app-Zzzzzzzz.js',
      'mariner-island.js',
      '_shared/mariner-shared.json',
      '_shared/vue@3/mariner-package.json',
    ]) {
      expect(exists(file)).toBe(true)
    }
    // The index follows
    expect(JSON.parse(fs.readFileSync(at('_releases/mariner-releases.json'), 'utf8')).apps.app1.releases).toHaveLength(
      1,
    )
  })

  it('keeps by default the last 5 and any release built, live or replaced within 7 days; and a canary', async () => {
    write('_releases/app1/canary.json', { release: 'v1', share: 10 })
    const report = await pruneDist({ distRoot: dist, keep: 1, graceMs: 9.5 * 86_400_000, now, dryRun: true })
    expect(report.kept.map(({ id, why }) => [id, why])).toEqual([
      ['v1', ['canary']],
      // replaced 9 days ago: within 9.5
      ['v2', ['grace']],
      ['v3', ['live', 'latest', 'grace']],
    ])
    expect((await pruneDist({ distRoot: dist, now, dryRun: true })).releases).toEqual([])
  })

  it('holds a file that stopped being needed within the grace period, and its release with it', async () => {
    // v1's chunk was marked a day ago (a link stopped listing it): it waits, and so does v1's record
    fs.utimesSync(at('app1/chunk-1111aaaa.js'), daysAgo(1), daysAgo(1))
    const report = await pruneDist({ distRoot: dist, keep: 1, graceMs: 7 * 86_400_000, now })
    expect(report.held).toEqual(['app1/chunk-1111aaaa.js'])
    expect(report.releases).toEqual([{ app: 'app1', id: 'v2' }])
    expect(exists('_releases/app1/v1/release.json')).toBe(true)
    expect(exists('app1/navigator-11111111.js')).toBe(false)
  })

  it("keeps what prerendered HTML loads: another app's stylesheet from the build it was rendered with", async () => {
    // app1's v3 was prerendered with cart inside (its server module imports it); cart was built again since
    write('cart/style-01dStyle.css', '.cart{}')
    write('cart/style-Unused01.css', '.cart{}')
    write('_releases/cart/v1/release.json', {
      version: 1,
      app: 'cart',
      id: 'v1',
      at: daysAgo(30).toISOString(),
      live: daysAgo(30).toISOString(),
      replaced: daysAgo(20).toISOString(),
      manifest: {
        ...manifest('navigator-Cart0001.js', ['style-01dStyle.css', 'style-Unused01.css']),
        name: 'cart',
      },
    } satisfies ReleaseRecord)
    const html =
      '<link rel="stylesheet" href="/cdn/cart/style-01dStyle.css"><mariner-island name="app1"></mariner-island>'
    const ssr = { server: 'server-Ssssssss.mjs', prerendered: [{ name: 'default' }] }
    write('app1/prerendered/default.html', html, 30)
    write('_releases/app1/v3/prerendered/default.html', html, 30)
    for (const file of ['app1/mariner-manifest.json', '_releases/app1/v3/release.json']) {
      const value = JSON.parse(fs.readFileSync(at(file), 'utf8'))
      write(file, value.manifest ? { ...value, manifest: { ...value.manifest, ssr } } : { ...value, ssr }, 1)
    }
    const report = await pruneDist({ distRoot: dist, rootBase: 'cdn', keep: 0, graceMs: 7 * 86_400_000, now })
    expect(report.files).toContain('cart/style-Unused01.css')
    expect(report.files).not.toContain('cart/style-01dStyle.css')
    expect(exists('cart/style-01dStyle.css')).toBe(true)
    expect(exists('app1/prerendered/default.html')).toBe(true)
    expect(exists('_releases/app1/v3/prerendered/default.html')).toBe(true)
  })

  it("deletes the island runtime's copies before the current one (its record's) past the grace period", async () => {
    write('mariner-island-Cur12345.js', 'current')
    write('mariner-island-Cur12345.js.map', '{}')
    write('mariner-island-0ld12345.js', 'old', 30)
    write('mariner-island-0ld12345.js.map', '{}', 30)
    write('mariner-island-Rcnt1234.js', 'replaced a day ago', 1)
    write('mariner-island.json', {
      version: 1,
      mariner: '3.0.0',
      file: 'mariner-island-Cur12345.js',
      integrity: 'sha384-x',
      map: 'mariner-island-Cur12345.js.map',
    })
    const report = await pruneDist({ distRoot: dist, keep: 1, graceMs: 7 * 86_400_000, now })
    expect(report.files).toContain('mariner-island-0ld12345.js')
    expect(report.files).toContain('mariner-island-0ld12345.js.map')
    expect(report.held).toEqual(['mariner-island-Rcnt1234.js'])
    for (const file of [
      'mariner-island.js',
      'mariner-island.json',
      'mariner-island-Cur12345.js',
      'mariner-island-Cur12345.js.map',
    ]) {
      expect(exists(file), file).toBe(true)
    }
    expect(exists('mariner-island-0ld12345.js')).toBe(false)
  })

  it("deletes an old release's server module (ssr) and its map, and keeps the live one's", async () => {
    const withServer = (id: string, days: number, server: string) => {
      const file = `_releases/app1/${id}/release.json`
      const record = JSON.parse(fs.readFileSync(at(file), 'utf8')) as ReleaseRecord
      const files = [...record.manifest.files, server]
      write(file, { ...record, manifest: { ...record.manifest, files, ssr: { server, css: [] } } }, days)
      write(`app1/${server}`, 'export const navigator = {}\n', days)
      // Listed by no manifest: a server module's map goes with its module
      write(`app1/${server}.map`, '{}', days)
    }
    withServer('v1', 30, 'server-Ss1111aa.mjs')
    withServer('v3', 1, 'server-Ss3333aa.mjs')
    const live = JSON.parse(fs.readFileSync(at('app1/mariner-manifest.json'), 'utf8')) as AppManifest
    const ssr = { server: 'server-Ss3333aa.mjs', css: [] }
    write('app1/mariner-manifest.json', { ...live, files: [...live.files, ssr.server], ssr }, 1)

    const report = await pruneDist({ distRoot: dist, keep: 1, graceMs: 7 * 86_400_000, now })
    expect(report.files).toEqual(expect.arrayContaining(['app1/server-Ss1111aa.mjs', 'app1/server-Ss1111aa.mjs.map']))
    for (const file of ['app1/server-Ss1111aa.mjs', 'app1/server-Ss1111aa.mjs.map']) {
      expect(exists(file), file).toBe(false)
    }
    for (const file of ['app1/server-Ss3333aa.mjs', 'app1/server-Ss3333aa.mjs.map']) {
      expect(exists(file), file).toBe(true)
    }
  })

  it('--dry-run deletes nothing', async () => {
    const files = () => (fs.readdirSync(dist, { recursive: true }) as string[]).sort()
    const before = files()
    const report = await pruneDist({ distRoot: dist, keep: 1, graceMs: 0, now, dryRun: true })
    expect(report.dryRun).toBe(true)
    expect(report.files.length).toBeGreaterThan(0)
    expect(files()).toEqual(before)
  })
})
