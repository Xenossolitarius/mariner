import { describe, it, expect, vi, beforeEach } from 'vitest'
import { buildCargo, cargoEnvOptions } from './build-cargo'
import type { MarinerProject } from '../../setup'

vi.mock('vite', () => ({ build: vi.fn() }))
vi.mock('node:fs', () => ({ default: { existsSync: vi.fn() } }))

import { build } from 'vite'
import fs from 'node:fs'

beforeEach(() => vi.clearAllMocks())

function makeProject(mariner: string): MarinerProject {
  return {
    mariner,
    root: `/projects/${mariner}`,
    navigator: 'navigator.ts',
    isJs: false,
    isValid: true,
    packageJson: null,
    configFile: null,
  }
}

describe('buildCargo', () => {
  it('builds cargo.ts when it exists', async () => {
    vi.mocked(fs.existsSync).mockImplementation((p) => String(p).endsWith('cargo.ts'))

    await buildCargo(makeProject('app1'), '/dist/app1')

    expect(build).toHaveBeenCalledWith(
      expect.objectContaining({
        appType: 'custom',
        configFile: false,
        root: '/projects/app1',
        build: expect.objectContaining({ outDir: '/dist/app1', emptyOutDir: false }),
      }),
    )
  })

  it('builds cargo.js when cargo.ts does not exist', async () => {
    vi.mocked(fs.existsSync).mockImplementation((p) => String(p).endsWith('cargo.js'))

    await buildCargo(makeProject('app1'), '/dist/app1')

    expect(build).toHaveBeenCalled()
  })

  it('skips build when no cargo file exists', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(false)

    await buildCargo(makeProject('app1'), '/dist/app1')

    expect(build).not.toHaveBeenCalled()
  })

  it('writes one module, cargo.mjs (an ES module whatever package.json says)', async () => {
    vi.mocked(fs.existsSync).mockImplementation((p) => String(p).endsWith('cargo.ts'))

    await buildCargo(makeProject('app1'), '/dist/app1')

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    const rolldownOptions = buildConfig.rolldownOptions as Record<string, unknown>
    const output = rolldownOptions.output as Record<string, unknown>
    expect(output.entryFileNames).toBe('cargo.mjs')
    expect(output.codeSplitting).toBe(false)
  })

  it("builds it for Node, with every dependency in it, Node's built-ins left out", async () => {
    vi.mocked(fs.existsSync).mockImplementation((p) => String(p).endsWith('cargo.ts'))

    await buildCargo(makeProject('app1'), '/dist/app1')

    const callArgs = vi.mocked(build).mock.calls[0][0]!
    // A browser build would have empty stubs for node:fs, net and the others
    expect(callArgs.ssr).toEqual({ target: 'node', noExternal: true })
    expect(callArgs.build).toMatchObject({ ssr: '/projects/app1/cargo.ts', copyPublicDir: false })
    expect(callArgs.plugins).toEqual([expect.objectContaining({ name: 'mariner-node-builtins' })])
  })

  it("reports through the build's logger, with Rolldown's reporter quiet", async () => {
    vi.mocked(fs.existsSync).mockImplementation((p) => String(p).endsWith('cargo.ts'))
    const customLogger = { info: vi.fn() } as never

    await buildCargo(makeProject('app1'), '/dist/app1', { customLogger })

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    expect(callArgs.customLogger).toBe(customLogger)
    expect(callArgs.logLevel).toBe('warn')
  })

  it("reads the .env files the app's code read: the build's mode, the folder given (else the app's)", async () => {
    vi.mocked(fs.existsSync).mockImplementation((p) => String(p).endsWith('cargo.ts'))

    await buildCargo(makeProject('app1'), '/dist/app1')
    await buildCargo(makeProject('app1'), '/dist/app1', { mode: 'staging', envDir: '/projects' })

    const [first, second] = vi.mocked(build).mock.calls.map(([config]) => config!)
    expect(first).toMatchObject({ mode: 'production', envPrefix: 'MARINER_', root: '/projects/app1' })
    expect(first).not.toHaveProperty('envDir')
    expect(second).toMatchObject({ mode: 'staging', envDir: '/projects', root: '/projects/app1' })
  })

  it("leaves process.env to the server that runs it, NODE_ENV replaced as the build's", async () => {
    vi.mocked(fs.existsSync).mockImplementation((p) => String(p).endsWith('cargo.ts'))

    await buildCargo(makeProject('app1'), '/dist/app1')

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const value = JSON.stringify(process.env.NODE_ENV || 'production')
    expect(callArgs.define).toEqual({
      'process.env.NODE_ENV': value,
      'global.process.env.NODE_ENV': value,
      'globalThis.process.env.NODE_ENV': value,
    })
  })
})

describe('cargoEnvOptions', () => {
  it('replaces each spelling of NODE_ENV with the value given', () => {
    expect(cargoEnvOptions('development').define).toEqual({
      'process.env.NODE_ENV': '"development"',
      'global.process.env.NODE_ENV': '"development"',
      'globalThis.process.env.NODE_ENV': '"development"',
    })
  })

  it("takes the build process's NODE_ENV, else production", () => {
    const before = process.env.NODE_ENV
    try {
      process.env.NODE_ENV = 'staging'
      expect(cargoEnvOptions().define['process.env.NODE_ENV']).toBe('"staging"')
      delete process.env.NODE_ENV
      expect(cargoEnvOptions().define['process.env.NODE_ENV']).toBe('"production"')
    } finally {
      if (before === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = before
    }
  })
})
