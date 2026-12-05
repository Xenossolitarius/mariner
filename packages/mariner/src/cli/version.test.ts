import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { cliVersion } from './version'

describe('cliVersion', () => {
  it("returns mariner-fe's own package.json version", () => {
    const packageJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf-8'))
    expect(packageJson.name).toBe('mariner-fe')
    expect(cliVersion()).toBe(packageJson.version)
  })
})
