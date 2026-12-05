import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { indexSharedDir, readAppManifests, readSharedPackageManifests } from './shared-dir'
import type { SharedPackageManifest } from './types'

const root = path.join(tmpdir(), `mariner-shared-dir-${process.pid}`)
let distRoot: string

const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(path.join(distRoot, file)), { recursive: true })
  fs.writeFileSync(path.join(distRoot, file), JSON.stringify(content))
}

const pkg = (name: string, line: string, apps: string[]): SharedPackageManifest => ({
  name,
  version: `${line}.0.0`,
  line,
  pointers: { [name]: `${name}@${line}/index.js` },
  entries: { [name]: `${name}@${line}/index-H.js` },
  apps,
  files: [`${name}@${line}/index-H.js`],
  integrity: { [`${name}@${line}/index-H.js`]: `sha384-${name}` },
})

/** What the index lists for a package: its build, without the file lists */
const indexed = ({ files: _files, integrity: _integrity, ...build }: SharedPackageManifest) => build

const usage = (name: string, line: string) => ({ name, range: null, version: `${line}.0.0`, line, specifiers: [name] })

beforeEach(() => {
  fs.mkdirSync(root, { recursive: true })
  distRoot = fs.mkdtempSync(path.join(root, 'dist-'))
})

afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

describe('readAppManifests', () => {
  it('reads every app dir that has a manifest, sorted by name', () => {
    write('b/mariner-manifest.json', { name: 'b' })
    write('a/mariner-manifest.json', { name: 'a' })
    write('not-an-app/readme.json', {})
    write('_shared/x/mariner-manifest.json', { name: 'not-an-app-either' })
    expect(readAppManifests(distRoot).map((manifest) => manifest.name)).toEqual(['a', 'b'])
    expect(readAppManifests(path.join(root, 'missing'))).toEqual([])
  })
})

describe('readSharedPackageManifests', () => {
  it('finds packages, scoped ones included', () => {
    write('_shared/vue@3/mariner-package.json', pkg('vue', '3', []))
    write('_shared/@vue/shared@3/mariner-package.json', pkg('@vue/shared', '3', []))
    write('_shared/mariner-shared.json', {})
    const names = readSharedPackageManifests(path.join(distRoot, '_shared')).map((manifest) => manifest.name)
    expect(names.sort()).toEqual(['@vue/shared', 'vue'])
  })
})

describe('indexSharedDir', () => {
  it('writes mariner-shared.json from the package manifests, with every app that loads a package', async () => {
    // As after merging two builds: each package manifest only knows the apps of its own build
    write('_shared/vue@3/mariner-package.json', pkg('vue', '3', ['app2']))
    write('_shared/react@19/mariner-package.json', pkg('react', '19', ['app3']))
    write('app1/mariner-manifest.json', { name: 'app1', shared: { 'vue@3': usage('vue', '3') } })
    write('app2/mariner-manifest.json', { name: 'app2', shared: { 'vue@3': usage('vue', '3') } })

    const index = await indexSharedDir(distRoot)
    expect(index).toEqual({
      version: 1,
      packages: [indexed(pkg('react', '19', ['app3'])), indexed(pkg('vue', '3', ['app1', 'app2']))],
      files: ['react@19/index-H.js', 'vue@3/index-H.js'],
      integrity: { 'react@19/index-H.js': 'sha384-react', 'vue@3/index-H.js': 'sha384-vue' },
    })
    expect(JSON.parse(fs.readFileSync(path.join(distRoot, '_shared/mariner-shared.json'), 'utf-8'))).toEqual(index)
  })

  it('writes nothing when the shared dir holds no package', async () => {
    write('app1/mariner-manifest.json', { name: 'app1', shared: {} })
    expect(await indexSharedDir(distRoot)).toBeNull()
    expect(fs.existsSync(path.join(distRoot, '_shared/mariner-shared.json'))).toBe(false)
  })
})
