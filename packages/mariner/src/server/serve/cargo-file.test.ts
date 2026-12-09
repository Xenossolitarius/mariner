import { describe, it, expect } from 'vitest'
import { builtCargoPath, findBuiltCargo, isBuiltCargoName } from './cargo-file'
import { bundledFiles } from './files'

// An app's built cargo in a dist dir, by either name: what a build writes (cargo.mjs), what an earlier one wrote

const files = (paths: string[]) =>
  bundledFiles(Object.fromEntries(paths.map((path) => [path, { size: 1, etag: path }])))

describe('built cargo', () => {
  it('names both: cargo.mjs, and cargo.js of an earlier build', () => {
    expect(isBuiltCargoName('cargo.mjs')).toBe(true)
    expect(isBuiltCargoName('cargo.js')).toBe(true)
    expect(isBuiltCargoName('cargo.ts')).toBe(false)
    expect(isBuiltCargoName('cargo-data.js')).toBe(false)
    expect(builtCargoPath('app1')).toBe('app1/cargo.mjs')
    expect(builtCargoPath('_releases/app1/v1')).toBe('_releases/app1/v1/cargo.mjs')
  })

  it('finds a dir`s by either name, cargo.mjs first; null for neither', async () => {
    const dir = files([
      'app1/cargo.mjs',
      'app1/cargo.js',
      'app2/cargo.js',
      '_releases/app1/v1/cargo.js',
      '_releases/app1/v2/cargo.mjs',
      'app3/cargo.ts',
    ])
    expect(await findBuiltCargo(dir, 'app1')).toBe('app1/cargo.mjs')
    expect(await findBuiltCargo(dir, 'app2')).toBe('app2/cargo.js')
    expect(await findBuiltCargo(dir, '_releases/app1/v1')).toBe('_releases/app1/v1/cargo.js')
    expect(await findBuiltCargo(dir, '_releases/app1/v2')).toBe('_releases/app1/v2/cargo.mjs')
    expect(await findBuiltCargo(dir, 'app3')).toBeNull()
  })
})
