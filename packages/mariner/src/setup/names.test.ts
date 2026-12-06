import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuredName, envFileMode, scanAppNames, scanApps, scanFleetNames, scanModes } from './names'

let cwd: string
const write = (file: string, content = '') => {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true })
  fs.writeFileSync(path.join(cwd, file), content)
}

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-names-'))
})
afterEach(() => {
  fs.rmSync(cwd, { recursive: true, force: true })
})

describe('configuredName', () => {
  it("reads the config's mariner name when it is a string literal", () => {
    expect(configuredName("export default defineMarinerConfig({ mariner: 'app1', shared: ['vue'] })")).toBe('app1')
    expect(configuredName('module.exports = { mariner : "shared" }')).toBe('shared')
    expect(configuredName('export default { mariner: `tailwind-vue` }')).toBe('tailwind-vue')
    expect(configuredName('export default { mariner: process.env.NAME }')).toBeUndefined()
  })
})

describe('scanAppNames', () => {
  it('names the apps with a navigator as discovery does (config, package.json, mariner-fe), sorted, without loading anything', () => {
    write('playground/app1/mariner.config.ts', "export default defineMarinerConfig({ mariner: 'App One' })")
    write('playground/app1/navigator.ts')
    write('playground/js/mariner.config.js', 'export default { mariner: computed() }')
    write('playground/js/package.json', JSON.stringify({ name: 'js-test' }))
    write('playground/js/navigator.js')
    write('playground/plain/mariner.config.js', 'export default {}')
    write('playground/plain/navigator.js')
    // No navigator: not an app a command can select
    write('playground/broken/mariner.config.ts', "export default { mariner: 'broken' }")
    // Never in node_modules
    write('node_modules/pkg/mariner.config.ts', "export default { mariner: 'pkg' }")
    write('node_modules/pkg/navigator.ts')

    expect(scanAppNames(cwd)).toEqual([
      { name: 'app-one', folder: 'playground/app1' },
      { name: 'js-test', folder: 'playground/js' },
      { name: 'mariner-fe', folder: 'playground/plain' },
    ])
  })

  it('names the working directory itself "."', () => {
    write('mariner.config.ts', "export default { mariner: 'solo' }")
    write('navigator.ts')
    expect(scanAppNames(cwd)).toEqual([{ name: 'solo', folder: '.' }])
  })
})

describe('scanApps', () => {
  it('lists every app by its config, with or without a navigator, by folder', () => {
    write('playground/app1/mariner.config.ts', "export default defineMarinerConfig({ mariner: 'app1' })")
    write('playground/app1/navigator.ts')
    write('playground/broken/mariner.config.ts', "export default { mariner: 'broken' }")

    expect(scanApps(cwd)).toEqual([
      {
        name: 'app1',
        folder: 'playground/app1',
        root: path.join(cwd, 'playground/app1'),
        configPath: path.join(cwd, 'playground/app1/mariner.config.ts'),
        hasNavigator: true,
      },
      {
        name: 'broken',
        folder: 'playground/broken',
        root: path.join(cwd, 'playground/broken'),
        configPath: path.join(cwd, 'playground/broken/mariner.config.ts'),
        hasNavigator: false,
      },
    ])
  })
})

describe('scanFleetNames', () => {
  it('lists the fleets of fleet.config.json with their mode and apps', () => {
    write(
      'fleet.config.json',
      JSON.stringify({ test: ['app1', 'app2'], 'shared-vue': { apps: ['app1'], mode: 'shared' } }),
    )
    expect(scanFleetNames(cwd)).toEqual([
      { name: 'test', mode: 'isolated', apps: ['app1', 'app2'] },
      { name: 'shared-vue', mode: 'shared', apps: ['app1'] },
    ])
  })

  it('has none without the file, or when it is invalid', () => {
    expect(scanFleetNames(cwd)).toEqual([])
    write('fleet.config.json', JSON.stringify({ test: { apps: ['app1'], mode: 'nope' } }))
    expect(scanFleetNames(cwd)).toEqual([])
    write('fleet.config.json', '{ not json')
    expect(scanFleetNames(cwd)).toEqual([])
  })
})

describe('modes', () => {
  it('reads the mode an env file is for', () => {
    expect(envFileMode('.env.staging')).toBe('staging')
    expect(envFileMode('.env.staging.local')).toBe('staging')
    expect(envFileMode('.env.local')).toBeUndefined()
    expect(envFileMode('.env')).toBeUndefined()
    expect(envFileMode('.envrc')).toBeUndefined()
  })

  it("offers Vite's modes and each mode an env file names, in the working directory or an app's folder", () => {
    write('.env.test')
    write('.env.local')
    write('playground/app1/.env.staging.local')
    expect(scanModes(['playground/app1', 'playground/missing'], cwd)).toEqual([
      'development',
      'production',
      'test',
      'staging',
    ])
  })
})
