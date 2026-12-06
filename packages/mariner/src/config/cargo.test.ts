import { describe, it, expect } from 'vitest'
import { appCargoMode, cargoConfigProblem, cargoModeOf, CARGO_MODES, isCargoMode } from './cargo'

describe('cargo modes', () => {
  it('are build (the default), runtime and inline', () => {
    expect(CARGO_MODES).toEqual(['build', 'runtime', 'inline'])
    expect(isCargoMode('inline')).toBe(true)
    expect(isCargoMode('ssr')).toBe(false)
    expect(isCargoMode(undefined)).toBe(false)
  })

  it("an app's config.cargo.mode wins over the build's (--cargo, SAIL_CARGO), which wins over build", () => {
    expect(appCargoMode({ mode: 'inline' }, 'runtime')).toBe('inline')
    expect(appCargoMode({ mode: 'build' }, 'inline')).toBe('build')
    expect(appCargoMode(undefined, 'runtime')).toBe('runtime')
    expect(appCargoMode({}, 'runtime')).toBe('runtime')
    expect(appCargoMode(undefined)).toBe('build')
  })

  it("fails an app whose config's cargo is not valid, saying what it should be", () => {
    expect(cargoConfigProblem(undefined)).toBeUndefined()
    expect(cargoConfigProblem({ mode: 'runtime' })).toBeUndefined()
    expect(cargoConfigProblem('inline')).toBe(`cargo must be an object such as { mode: 'inline' }, got "inline"`)
    expect(cargoConfigProblem(null)).toContain('cargo must be an object')
    expect(cargoConfigProblem({ mode: 'ssr' })).toBe('cargo.mode must be one of build, runtime, inline, got "ssr"')
    expect(() => appCargoMode({ mode: 'ssr' }, 'build')).toThrow(TypeError)
  })

  it("an app's mode among a build's: one for every app, or per app name (others: build)", () => {
    expect(cargoModeOf('inline', 'app1')).toBe('inline')
    expect(cargoModeOf({ app1: 'runtime' }, 'app1')).toBe('runtime')
    expect(cargoModeOf({ app1: 'runtime' }, 'app2')).toBe('build')
    expect(cargoModeOf(undefined, 'app1')).toBe('build')
    expect(cargoModeOf({ app1: 'runtime' }, null)).toBe('build')
  })
})
