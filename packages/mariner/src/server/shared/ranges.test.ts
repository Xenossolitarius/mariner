import { describe, it, expect } from 'vitest'
import { checkableRange, findRangeMismatches, rangeMismatchMessage } from './ranges'
import type { AppManifest } from '../build/navigator-output'
import type { SharedManifest, SharedUsage } from './types'

describe('checkableRange', () => {
  it('keeps semver ranges', () => {
    expect(checkableRange('^3.5.0')).toBe('^3.5.0')
    expect(checkableRange('~4.1.0')).toBe('~4.1.0')
    expect(checkableRange('>=18 <20 || ^21')).toBe('>=18 <20 || ^21')
    expect(checkableRange('3.x')).toBe('3.x')
  })

  it('reads the range out of workspace: and npm: aliases', () => {
    expect(checkableRange('workspace:^3.5.0')).toBe('^3.5.0')
    expect(checkableRange('npm:vue@^3.5.0')).toBe('^3.5.0')
    expect(checkableRange('npm:@scope/pkg@~1.2.0')).toBe('~1.2.0')
  })

  it('gives up on what does not name versions: workspace shorthands, catalogs, URLs, tags', () => {
    expect(checkableRange('workspace:*')).toBe('*') // any version: always accepted
    for (const declared of [
      null,
      '',
      'workspace:^',
      'workspace:~',
      'catalog:',
      'catalog:vue3',
      'file:../vue',
      'link:../vue',
      'github:vuejs/core',
      'git+https://github.com/vuejs/core.git',
      'latest',
    ]) {
      expect(checkableRange(declared), String(declared)).toBeNull()
    }
  })
})

describe('findRangeMismatches', () => {
  const usage = (range: string | null): SharedUsage => ({
    name: 'vue',
    range,
    version: '3.4.0',
    line: '3',
    specifiers: ['vue'],
  })
  const app = (name: string, range: string | null): AppManifest => ({
    version: 1,
    name,
    entry: 'navigator-x.js',
    pointer: 'navigator.js',
    exports: ['navigator'],
    files: ['navigator-x.js'],
    integrity: {},
    navigators: [],
    shared: { 'vue@3': usage(range) },
    cargo: null,
  })
  const shared = {
    version: 1,
    packages: [{ name: 'vue', version: '3.5.47', line: '3', pointers: {}, entries: {}, apps: [] }],
    files: [],
    integrity: {},
  } satisfies SharedManifest

  it('lists the apps whose range does not accept the version built into the shared dir', () => {
    const mismatches = findRangeMismatches(
      [app('app2', '~3.4.0'), app('app1', '^3.5.0'), app('app3', null), app('app4', 'workspace:*')],
      shared,
    )
    expect(mismatches).toEqual([{ app: 'app2', key: 'vue@3', name: 'vue', range: '~3.4.0', version: '3.5.47' }])
    expect(rangeMismatchMessage(mismatches[0])).toBe(
      'app2 accepts vue "~3.4.0", but the shared vue@3 is 3.5.47: install a version the range accepts for ' +
        'every app sharing it, or widen the range',
    )
  })

  it('treats prereleases as semver does: ^3.5.0 does not accept 3.6.0-beta.1', () => {
    const beta = { ...shared, packages: [{ ...shared.packages[0], version: '3.6.0-beta.1' }] }
    expect(findRangeMismatches([app('app1', '^3.5.0')], beta)).toHaveLength(1)
  })

  it('has nothing to check without a shared dir, or for packages it does not hold', () => {
    expect(findRangeMismatches([app('app1', '~3.4.0')], null)).toEqual([])
    expect(findRangeMismatches([app('app1', '~3.4.0')], { ...shared, packages: [] })).toEqual([])
  })
})
