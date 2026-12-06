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
    writeJson('app1/mariner-manifest.json', manifest('app1', ['navigator'], { imports: { shared: ['pinia'] } }))
    writeJson('_releases/shared/v3/release.json', {
      app: 'shared',
      id: 'v3',
      at: '2026-12-06T10:00:00.000Z',
      manifest: manifest('shared', []),
    })
    writeJson('_releases/shared/canary.json', { release: 'v3', share: 10 })

    expect(distVersions(distRoot)).toEqual([
      { app: 'app1', version: 'live', origin: 'dist', exports: ['navigator'], imports: { shared: ['pinia'] } },
      { app: 'shared', version: 'live', origin: 'dist', exports: ['pinia'] },
      { app: 'shared', version: 'canary v3', origin: 'dist', exports: [] },
    ])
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
      'https://cdn.test/mfe/importmap.json',
      'https://cdn.test/mfe/importmap.js',
      'https://cdn.test/mfe/app1/mariner-manifest.json',
      'https://cdn.test/mfe/app2/mariner-manifest.json',
      'https://cdn.test/mfe/shared/mariner-manifest.json',
    ])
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
