import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import {
  composeImportMap,
  createImportMapScript,
  importMapProblems,
  importMapWarnings,
  normalizePublicUrl,
  writeImportMap,
  type ImportMap,
} from './import-map'
import type { AppManifest } from '../build/navigator-output'
import type { SharedManifest } from '../shared/types'

const root = path.join(tmpdir(), `mariner-import-map-${process.pid}`)
const distRoot = path.join(root, 'dist', 'cdn')

const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(path.join(distRoot, file)), { recursive: true })
  fs.writeFileSync(path.join(distRoot, file), JSON.stringify(content))
}

const app = (name: string, extra: Partial<AppManifest> = {}): AppManifest => ({
  version: 1,
  name,
  entry: `navigator-${name}Hash.js`,
  pointer: 'navigator.js',
  exports: ['navigator'],
  files: [`navigator-${name}Hash.js`],
  integrity: { [`navigator-${name}Hash.js`]: `sha384-${name}` },
  navigators: [],
  shared: {},
  cargo: null,
  ...extra,
})

beforeAll(() => {
  write(
    'app1/mariner-manifest.json',
    app('app1', {
      navigators: ['shared', 'gone'],
      shared: { 'vue@3': { name: 'vue', range: '^3.5.0', version: '3.5.1', line: '3', specifiers: ['vue'] } },
      integrity: { 'navigator-app1Hash.js': 'sha384-app1', '../chunks/common-Zz.js': 'sha384-chunk' },
    }),
  )
  write(
    'shared/mariner-manifest.json',
    app('shared', {
      shared: { 'react@19': { name: 'react', range: null, version: '19.0.0', line: '19', specifiers: ['react'] } },
    }),
  )
  write('not-an-app/readme.json', {})
  write('_shared/mariner-shared.json', {
    version: 1,
    packages: [
      {
        name: 'vue',
        version: '3.5.1',
        line: '3',
        pointers: { vue: 'vue@3/index.js' },
        entries: { vue: 'vue@3/index-Vv.js' },
        apps: ['app1'],
      },
    ],
    files: ['vue@3/index-Vv.js'],
    integrity: { 'vue@3/index-Vv.js': 'sha384-vue' },
  } satisfies SharedManifest)
})

afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

describe('composeImportMap', () => {
  it('maps every stable URL to its content-hashed module, under the rootBase', () => {
    const { map, apps } = composeImportMap({ distRoot, rootBase: 'cdn' })
    expect(apps).toEqual(['app1', 'shared'])
    expect(map.imports).toEqual({
      '/cdn/_shared/vue@3/index.js': '/cdn/_shared/vue@3/index-Vv.js',
      '/cdn/app1/navigator.js': '/cdn/app1/navigator-app1Hash.js',
      '/cdn/shared/navigator.js': '/cdn/shared/navigator-sharedHash.js',
      'navigator:app1': '/cdn/app1/navigator-app1Hash.js',
      'navigator:shared': '/cdn/shared/navigator-sharedHash.js',
    })
  })

  it('carries the integrity of every module, chunks of a shared fleet included', () => {
    const { map } = composeImportMap({ distRoot, rootBase: 'cdn' })
    expect(map.integrity).toEqual({
      '/cdn/_shared/vue@3/index-Vv.js': 'sha384-vue',
      '/cdn/app1/navigator-app1Hash.js': 'sha384-app1',
      '/cdn/chunks/common-Zz.js': 'sha384-chunk',
      '/cdn/shared/navigator-sharedHash.js': 'sha384-shared',
    })
  })

  it('makes every URL absolute with a public URL, for pages on another origin', () => {
    const { map } = composeImportMap({ distRoot, rootBase: 'cdn', publicUrl: 'https://cdn.example.com/' })
    expect(map.imports['https://cdn.example.com/cdn/app1/navigator.js']).toBe(
      'https://cdn.example.com/cdn/app1/navigator-app1Hash.js',
    )
    expect(map.imports['navigator:app1']).toBe('https://cdn.example.com/cdn/app1/navigator-app1Hash.js')
    expect(Object.keys(map.integrity).every((url) => url.startsWith('https://cdn.example.com/cdn/'))).toBe(true)
  })

  it('leaves the navigator: names out on request', () => {
    const { map } = composeImportMap({ distRoot, rootBase: 'cdn', navigatorNames: false })
    expect(Object.keys(map.imports).some((key) => key.startsWith('navigator:'))).toBe(false)
  })

  it('reports navigators and shared packages that apps need but the dist dir lacks', () => {
    const result = composeImportMap({ distRoot, rootBase: 'cdn' })
    expect(result.missingNavigators).toEqual({ gone: ['app1'] })
    expect(result.missingShared).toEqual({ 'react@19': ['shared'] })
    expect(importMapProblems(result)).toEqual([
      'navigator "gone" is imported by app1 but is not in the dist dir',
      'shared "react@19" is loaded by shared but is not in the shared dir',
    ])
  })

  it('warns, without blocking the map, when an app loads a shared build its range does not accept', () => {
    const result = composeImportMap({ distRoot, rootBase: 'cdn' })
    expect(result.rangeMismatches).toEqual([]) // app1 accepts ^3.5.0, the shared vue is 3.5.1

    const other = path.join(root, 'dist-ranges')
    const writeTo = (file: string, content: unknown) => {
      fs.mkdirSync(path.dirname(path.join(other, file)), { recursive: true })
      fs.writeFileSync(path.join(other, file), JSON.stringify(content))
    }
    writeTo(
      'old/mariner-manifest.json',
      app('old', {
        shared: { 'vue@3': { name: 'vue', range: '~3.4.0', version: '3.4.2', line: '3', specifiers: ['vue'] } },
      }),
    )
    writeTo(
      '_shared/mariner-shared.json',
      JSON.parse(fs.readFileSync(path.join(distRoot, '_shared/mariner-shared.json'), 'utf-8')),
    )
    const mismatched = composeImportMap({ distRoot: other })
    expect(importMapProblems(mismatched)).toEqual([])
    expect(importMapWarnings(mismatched)).toEqual([
      'old accepts vue "~3.4.0", but the shared vue@3 is 3.5.1: install a version the range accepts for every app ' +
        'sharing it, or widen the range',
    ])
  })

  it("names Lighthouse's and Helm's cores mariner-fe/lighthouse and /helm: the hashed modules the pointers map to", () => {
    const other = path.join(root, 'dist-lighthouse')
    const writeTo = (file: string, content: unknown) => {
      fs.mkdirSync(path.dirname(path.join(other, file)), { recursive: true })
      fs.writeFileSync(path.join(other, file), JSON.stringify(content))
    }
    const core = (line: string, hash: string) => ({
      name: 'mariner-fe',
      version: `${line}.1.0`,
      line,
      pointers: {
        'mariner-fe/lighthouse': `mariner-fe@${line}/lighthouse.js`,
        'mariner-fe/helm': `mariner-fe@${line}/helm.js`,
      },
      entries: {
        'mariner-fe/lighthouse': `mariner-fe@${line}/lighthouse-${hash}.js`,
        'mariner-fe/helm': `mariner-fe@${line}/helm-${hash}.js`,
      },
      apps: ['cart'],
    })
    writeTo('cart/mariner-manifest.json', app('cart'))
    // A dir merged from builds of two mariner-fe majors: the newest line's
    writeTo('_shared/mariner-shared.json', {
      version: 1,
      packages: [core('2', 'Two22222'), core('10', 'Ten10101')],
      files: ['mariner-fe@2/lighthouse-Two22222.js', 'mariner-fe@10/lighthouse-Ten10101.js'],
      integrity: { 'mariner-fe@10/lighthouse-Ten10101.js': 'sha384-core' },
    } satisfies SharedManifest)

    const { map } = composeImportMap({ distRoot: other, rootBase: 'cdn' })
    expect(map.imports['mariner-fe/lighthouse']).toBe('/cdn/_shared/mariner-fe@10/lighthouse-Ten10101.js')
    expect(map.imports['/cdn/_shared/mariner-fe@10/lighthouse.js']).toBe(map.imports['mariner-fe/lighthouse'])
    expect(map.integrity[map.imports['mariner-fe/lighthouse']]).toBe('sha384-core')
    // Helm's core alike
    expect(map.imports['mariner-fe/helm']).toBe('/cdn/_shared/mariner-fe@10/helm-Ten10101.js')
    expect(map.imports['/cdn/_shared/mariner-fe@10/helm.js']).toBe(map.imports['mariner-fe/helm'])
    // Without the cores in the dir, no such names
    expect(composeImportMap({ distRoot, rootBase: 'cdn' }).map.imports).not.toHaveProperty('mariner-fe/lighthouse')
    expect(composeImportMap({ distRoot, rootBase: 'cdn' }).map.imports).not.toHaveProperty('mariner-fe/helm')
  })

  it('is empty for a dist dir that does not exist', () => {
    const result = composeImportMap({ distRoot: path.join(root, 'nope') })
    expect(result.map).toEqual({ imports: {}, integrity: {} })
    expect(result.apps).toEqual([])
  })
})

describe('normalizePublicUrl', () => {
  it('keeps the origin', () => {
    expect(normalizePublicUrl('https://cdn.example.com')).toBe('https://cdn.example.com')
    expect(normalizePublicUrl('http://localhost:4173/')).toBe('http://localhost:4173')
    expect(normalizePublicUrl(undefined)).toBe('')
  })

  it('rejects relative URLs and paths (paths belong in --rootBase)', () => {
    expect(() => normalizePublicUrl('cdn.example.com')).toThrow('must be an absolute URL')
    expect(() => normalizePublicUrl('https://cdn.example.com/assets')).toThrow('put a path in --rootBase')
  })
})

describe('writeImportMap', () => {
  const map: ImportMap = { imports: { 'navigator:app1': '/app1/navigator-x.js' }, integrity: {} }

  it('writes importmap.json and importmap.js', async () => {
    const dir = path.join(root, 'out')
    await writeImportMap(dir, map)
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'importmap.json'), 'utf-8'))).toEqual(map)
    expect(fs.readFileSync(path.join(dir, 'importmap.js'), 'utf-8')).toBe(createImportMapScript(map))
  })

  it('importmap.js inserts the map right after the script that loads it', () => {
    const inserted: { type?: string; textContent?: string }[] = []
    const element = {}
    const currentScript = { parentNode: {}, after: (node: object) => inserted.push(node) }
    vm.runInNewContext(createImportMapScript(map), {
      document: {
        createElement: () => element,
        currentScript,
        querySelector: () => null,
        head: { appendChild: () => {} },
      },
      location: { search: '' },
      URLSearchParams,
      sessionStorage: { getItem: () => null },
      window: {},
    })
    expect(inserted).toEqual([{ type: 'importmap', textContent: JSON.stringify(map) }])
  })
})
