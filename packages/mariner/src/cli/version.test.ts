import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { cliPackage, cliVersion } from './version'

describe('cliVersion', () => {
  it("returns mariner-fe's own package.json version", () => {
    const packageJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf-8'))
    expect(packageJson.name).toBe('mariner-fe')
    expect(cliVersion()).toBe(packageJson.version)
  })

  it('finds the package root, its engines and peer dependencies', () => {
    const packageJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf-8'))
    expect(cliPackage()).toEqual({
      version: packageJson.version,
      root: fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, ''),
      engines: packageJson.engines,
      peerDependencies: packageJson.peerDependencies,
    })
  })
})
