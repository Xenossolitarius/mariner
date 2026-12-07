import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgainstError, appsOfImportMap, deployedVersions, distVersions } from './sources'

let distRoot: string

const writeJson = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(path.join(distRoot, file)), { recursive: true })
  fs.writeFileSync(path.join(distRoot, file), JSON.stringify(value))
}

const manifest = (name: string, exports: string[], extra: Record<string, unknown> = {}) => ({
  version: 1,
  name,
  entry: 'navigator.js',
  exports,
  files: [],
  integrity: {},
  navigators: [],
  shared: {},
  cargo: null,
  ...extra,
})

beforeEach(() => {
  distRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-check-'))
})
afterEach(() => {
  fs.rmSync(distRoot, { recursive: true, force: true })
})

describe('distVersions', () => {
  it("is each app's live manifest, and its canary's from the release record", () => {
    writeJson('shared/mariner-manifest.json', manifest('shared', ['pinia'], { release: { id: 'v2', at: 'x' } }))
    const lighthouse = {
      defines: [{ key: 'cart', owners: ['app1'], actions: ['add'], literal: true, initial: [] }],
      reads: [],
      calls: [],
      emits: [],
      listens: [],
    }
    const helm = {
      tables: [{ kind: 'defineRoutes', file: 'navigator.ts', routes: { home: '/app1' } }],
      links: { targets: [{ to: 'shared:home', params: [] }] },
    }
    writeJson(
      'app1/mariner-manifest.json',
      manifest('app1', ['navigator'], { imports: { shared: ['pinia'] }, lighthouse, helm }),
    )
    writeJson('_releases/shared/v3/release.json', {
      app: 'shared',
      id: 'v3',
      at: '2026-12-06T10:00:00.000Z',
      manifest: manifest('shared', []),
    })
    writeJson('_releases/shared/canary.json', { release: 'v3', share: 10 })

    expect(distVersions(distRoot)).toEqual([
      {
        app: 'app1',
        version: 'live',
        origin: 'dist',
        exports: ['navigator'],
        imports: { shared: ['pinia'] },
        lighthouse,
        helm,
      },
      { app: 'shared', version: 'live', origin: 'dist', exports: ['pinia'] },
      { app: 'shared', version: 'canary v3', origin: 'dist', exports: [] },
    ])
  })

  it('with releases (--all-releases): every other release the dir keeps, as `release {id}`', () => {
    writeJson('shared/mariner-manifest.json', manifest('shared', ['pinia'], { release: { id: 'v2', at: 'x' } }))
    const record = (id: string, exports: string[]) =>
      writeJson(`_releases/shared/${id}/release.json`, {
        app: 'shared',
        id,
        at: `2026-12-0${id.slice(1)}T10:00:00.000Z`,
        manifest: manifest('shared', exports),
      })
    record('v1', ['pinia', 'old'])
    record('v2', ['pinia'])
    record('v3', [])
    writeJson('_releases/shared/canary.json', { release: 'v3', share: 10 })

    expect(distVersions(distRoot, 'dist', { releases: true }).map((version) => version.version)).toEqual([
      'live',
      'canary v3',
      'release v1',
    ])
  })

  it("with types: each version's declarations and what it was built against, from its manifest's files", () => {
    const against = "declare module 'navigator:shared' {\n\n  export const pinia: number;\n}\n"
    fs.mkdirSync(path.join(distRoot, 'app1'), { recursive: true })
    fs.writeFileSync(path.join(distRoot, 'app1/navigator-aaaaaaaa.d.ts'), 'export declare const navigator: number;\n')
    fs.writeFileSync(path.join(distRoot, 'app1/imports-bbbbbbbb.d.ts'), against)
    const types = { file: 'navigator-aaaaaaaa.d.ts', against: { file: 'imports-bbbbbbbb.d.ts', apps: ['shared'] } }
    writeJson('app1/mariner-manifest.json', manifest('app1', ['navigator'], { types }))
    // Named but not there (a merged dir that lost it): no declarations
    writeJson(
      'app2/mariner-manifest.json',
      manifest('app2', ['navigator'], { types: { file: 'navigator-cccccccc.d.ts' } }),
    )

    const [app1, app2] = distVersions(distRoot, 'dist', { types: true })
    expect(app1.types).toEqual({
      declarations: 'export declare const navigator: number;\n',
      against: { shared: "declare module 'navigator:shared' {\n\n  export const pinia: number;\n}" },
    })
    expect(app2.types).toBeUndefined()
    // Without types: none read
    expect(distVersions(distRoot)[0].types).toBeUndefined()
  })
})

describe('deployedVersions', () => {
  it('reads a dist dir as deployed', async () => {
    writeJson('app2/mariner-manifest.json', manifest('app2', ['navigator']))
    expect(await deployedVersions(distRoot, [])).toEqual([
      { app: 'app2', version: 'live', origin: 'deployed', exports: ['navigator'] },
    ])
  })

  it("fetches each app's manifest from a URL: the apps named and the ones the deployed import map lists", async () => {
    const served: Record<string, string> = {
      'https://cdn.test/mfe/importmap.js': 'var apps = ["app2","shared"]',
      'https://cdn.test/mfe/app2/mariner-manifest.json': JSON.stringify(manifest('app2', ['navigator'])),
      'https://cdn.test/mfe/shared/mariner-manifest.json': JSON.stringify(manifest('shared', ['pinia'])),
    }
    const fetcher = vi.fn(async (url: string) => ({
      ok: url in served,
      status: url in served ? 200 : 404,
      text: async () => served[url] ?? '',
    }))

    const versions = await deployedVersions('https://cdn.test/mfe/', ['app1', 'shared'], fetcher)

    expect(versions.map((version) => `${version.app}:${version.origin}`)).toEqual(['app2:deployed', 'shared:deployed'])
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      // A static host: no release index (sail serve --release-index), so the live apps by their manifests
      'https://cdn.test/mfe/_mariner/releases',
      'https://cdn.test/mfe/importmap.json',
      'https://cdn.test/mfe/importmap.js',
      'https://cdn.test/mfe/app1/mariner-manifest.json',
      'https://cdn.test/mfe/app2/mariner-manifest.json',
      'https://cdn.test/mfe/shared/mariner-manifest.json',
    ])
  })

  it('a server with a release index (sail serve --release-index): live, canary and, with releases, every release', async () => {
    const lighthouse = {
      defines: [],
      reads: ['cart'],
      calls: [{ key: 'cart', action: 'clear' }],
      emits: [],
      listens: [],
    }
    const helm = { tables: [{ kind: 'defineRoutes', file: 'navigator.ts', routes: { home: '/shared' } }] }
    const indexed = (exports: string[], types?: unknown) => ({
      name: 'x',
      exports,
      lighthouse,
      helm,
      ...(types ? { types } : {}),
    })
    const index = {
      version: 1,
      apps: {
        shared: {
          manifest: indexed(['pinia'], { file: 'navigator-aaaaaaaa.d.ts' }),
          live: 'v2',
          canary: { release: 'v3', share: 10 },
          releases: [
            { id: 'v1', at: 'a', manifest: indexed(['pinia', 'old']) },
            { id: 'v2', at: 'b', manifest: indexed(['pinia'], { file: 'navigator-aaaaaaaa.d.ts' }) },
            { id: 'v3', at: 'c', manifest: indexed([]) },
          ],
        },
      },
    }
    const served: Record<string, string> = {
      'https://cdn.test/mfe/_mariner/releases': JSON.stringify(index),
      'https://cdn.test/mfe/shared/navigator-aaaaaaaa.d.ts': 'export declare const pinia: number;\n',
    }
    const fetcher = vi.fn(async (url: string) => ({
      ok: url in served,
      status: url in served ? 200 : 404,
      text: async () => served[url] ?? '',
    }))

    const versions = await deployedVersions('https://cdn.test/mfe', ['app1'], fetcher, { types: true, releases: true })
    expect(versions.map((version) => [version.app, version.version, version.exports])).toEqual([
      ['shared', 'live', ['pinia']],
      ['shared', 'release v1', ['pinia', 'old']],
      ['shared', 'canary v3', []],
    ])
    expect(versions[0].types).toEqual({ declarations: 'export declare const pinia: number;\n', against: {} })
    expect(versions[0].lighthouse).toEqual(lighthouse)
    expect(versions[2].helm).toEqual(helm)
    // The index names every app: no import map, no manifest fetched
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      'https://cdn.test/mfe/_mariner/releases',
      'https://cdn.test/mfe/shared/navigator-aaaaaaaa.d.ts',
    ])
    // Without releases: live and canary
    const live = await deployedVersions('https://cdn.test/mfe', [], fetcher)
    expect(live.map((version) => version.version)).toEqual(['live', 'canary v3'])
  })

  it('fails on a path that is not there, a network error and a manifest that is not JSON', async () => {
    await expect(deployedVersions(path.join(distRoot, 'nope'), [])).rejects.toThrow(AgainstError)
    const down = vi.fn(async () => Promise.reject(new Error('ECONNREFUSED')))
    await expect(deployedVersions('http://localhost:1', ['app1'], down)).rejects.toThrow('ECONNREFUSED')
    const broken = vi.fn(async (url: string) => ({
      ok: url.endsWith('mariner-manifest.json'),
      status: 200,
      text: async () => '<html>',
    }))
    await expect(deployedVersions('http://x.test', ['app1'], broken)).rejects.toThrow('is not JSON')
  })
})

describe('appsOfImportMap', () => {
  it('reads navigator:* keys (full maps) and the names-only list', () => {
    expect(appsOfImportMap('{"imports":{"navigator:app1":"/app1/navigator.js","vue":"/x"}}')).toEqual(['app1'])
    expect(appsOfImportMap('  var apps = ["app1","app3"]\n')).toEqual(['app1', 'app3'])
    expect(appsOfImportMap('nothing')).toEqual([])
  })
})
