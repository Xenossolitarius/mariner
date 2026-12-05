import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  parseSpecifier,
  compatibilityLine,
  compareVersions,
  isModuleSubpath,
  sharedEntryName,
  sharedPointerPath,
  sharedUrl,
  findInstalledPackage,
  normalizeShared,
  mergeShared,
  declaredRange,
  requiredPeers,
} from './packages'

describe('parseSpecifier', () => {
  it('splits bare specifiers into package name and subpath', () => {
    expect(parseSpecifier('vue')).toEqual({ name: 'vue', subpath: '' })
    expect(parseSpecifier('react/jsx-runtime')).toEqual({ name: 'react', subpath: 'jsx-runtime' })
    expect(parseSpecifier('@vue/shared')).toEqual({ name: '@vue/shared', subpath: '' })
    expect(parseSpecifier('@scope/pkg/deep/file.js')).toEqual({ name: '@scope/pkg', subpath: 'deep/file.js' })
  })

  it('returns null for anything that is not a package import', () => {
    for (const source of [
      './x',
      '../x',
      '/abs',
      '\0virtual',
      'node:fs',
      'https://x.dev/a.js',
      'navigator:app1',
      'virtual:x',
      '',
      '@scope',
    ]) {
      expect(parseSpecifier(source), source).toBeNull()
    }
  })
})

describe('compatibilityLine', () => {
  it('is the major version from 1.0 on', () => {
    expect(compatibilityLine('3.5.47')).toBe('3')
    expect(compatibilityLine('19.0.0-rc.1')).toBe('19')
  })

  it('is 0.minor below 1.0, and the exact 0.0.patch below 0.1 (as semver carets treat them)', () => {
    expect(compatibilityLine('0.4.2')).toBe('0.4')
    expect(compatibilityLine('0.0.3')).toBe('0.0.3')
  })
})

describe('compareVersions', () => {
  it('orders versions by precedence', () => {
    const sorted = ['3.5.0', '3.10.0', '3.5.0-beta.2', '3.5.0-beta.10', '3.4.9', '3.5.1'].sort(compareVersions)
    expect(sorted).toEqual(['3.4.9', '3.5.0-beta.2', '3.5.0-beta.10', '3.5.0', '3.5.1', '3.10.0'])
  })

  it('ignores build metadata', () => {
    expect(compareVersions('1.0.0+a', '1.0.0+b')).toBe(0)
  })
})

describe('shared paths', () => {
  it('names entries after the subpath, without a JavaScript extension', () => {
    expect(sharedEntryName('')).toBe('index')
    expect(sharedEntryName('jsx-runtime')).toBe('jsx-runtime')
    expect(sharedEntryName('dist/feature.mjs')).toBe('dist/feature')
  })

  it('only shares JavaScript subpaths: CSS, JSON and assets stay bundled', () => {
    expect(isModuleSubpath('')).toBe(true)
    expect(isModuleSubpath('jsx-runtime')).toBe(true)
    expect(isModuleSubpath('dist/x.cjs')).toBe(true)
    expect(isModuleSubpath('dist/style.css')).toBe(false)
    expect(isModuleSubpath('package.json')).toBe(false)
  })

  it('builds pointer paths and URLs under the rootBase', () => {
    expect(sharedPointerPath('react', '19', 'jsx-runtime')).toBe('react@19/jsx-runtime.js')
    expect(sharedUrl('', 'vue', '3', '')).toBe('/_shared/vue@3/index.js')
    expect(sharedUrl('cdn', '@vue/shared', '3', '')).toBe('/cdn/_shared/@vue/shared@3/index.js')
  })
})

describe('installed packages and app config', () => {
  const root = path.join(tmpdir(), `mariner-packages-${process.pid}`)
  const write = (file: string, content: unknown) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), typeof content === 'string' ? content : JSON.stringify(content))
  }

  beforeAll(() => {
    write('node_modules/hoisted/package.json', { name: 'hoisted', version: '1.0.0' })
    write('app/node_modules/vue/package.json', {
      name: 'vue',
      version: '3.5.1',
      exports: { '.': './index.js' }, // hides package.json from require.resolve
    })
    write('app/node_modules/pinia/package.json', {
      name: 'pinia',
      version: '4.1.0',
      peerDependencies: { vue: '^3', typescript: '>=5', '@vue/devtools-api': '^8' },
      peerDependenciesMeta: { typescript: { optional: true } },
    })
    write('app/package.json', { dependencies: { vue: '^3.5.0' }, devDependencies: { pinia: '~4.1.0' } })
    fs.mkdirSync(path.join(root, 'app/src/deep'), { recursive: true })
  })

  afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

  it('finds the package Node would load, walking up node_modules', () => {
    expect(findInstalledPackage('vue', path.join(root, 'app/src/deep'))).toMatchObject({
      version: '3.5.1',
      dir: path.join(root, 'app/node_modules/vue'),
    })
    expect(findInstalledPackage('hoisted', path.join(root, 'app'))?.version).toBe('1.0.0')
    expect(findInstalledPackage('missing', path.join(root, 'app'))).toBeNull()
  })

  it('reads the range an app declares, from any dependency field', () => {
    expect(declaredRange(path.join(root, 'app'), 'vue')).toBe('^3.5.0')
    expect(declaredRange(path.join(root, 'app'), 'pinia')).toBe('~4.1.0')
    expect(declaredRange(path.join(root, 'app'), 'react')).toBeNull()
    expect(declaredRange(path.join(root, 'nowhere'), 'vue')).toBeNull()
  })

  it('lists the peers a package cannot work without', () => {
    const pinia = findInstalledPackage('pinia', path.join(root, 'app'))!
    expect(requiredPeers(pinia)).toEqual(['vue', '@vue/devtools-api'])
  })
})

describe('shared config', () => {
  it('normalizes both forms to name → range (null: from package.json)', () => {
    expect([...normalizeShared(['vue'])]).toEqual([['vue', null]])
    expect([...normalizeShared({ vue: '^3.5.0' })]).toEqual([['vue', '^3.5.0']])
    expect(normalizeShared(undefined).size).toBe(0)
  })

  it('merges several apps, keeping a range any of them gives', () => {
    const merged = mergeShared([['vue', 'pinia'], { vue: '^3.5.0' }, undefined, ['react']])
    expect(Object.fromEntries(merged)).toEqual({ vue: '^3.5.0', pinia: null, react: null })
  })
})
