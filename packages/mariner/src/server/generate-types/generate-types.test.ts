import { describe, it, expect, vi, beforeEach } from 'vitest'
import path from 'node:path'
import { generateTypes, createTypeGeneratorServer, isExternalTypeImport } from './generate-types'
import type { ServerOptions } from '../server'
import type { MarinerProject } from '../../setup'

const bundle = vi.hoisted(() => ({ write: vi.fn(), close: vi.fn() }))
vi.mock('rolldown', () => ({ rolldown: vi.fn(async () => bundle) }))
vi.mock('rolldown-plugin-dts', () => ({ dts: vi.fn(() => ({ name: 'dts' })) }))
// generateTypes clears its output folder first; never touch a real .mariner/ from unit tests
vi.mock('node:fs/promises', () => ({ default: { rm: vi.fn() } }))

vi.mock('../../setup', async () => {
  const actual = await vi.importActual<typeof import('../../setup')>('../../setup')
  return { ...actual, loadMarinerConfigFile: vi.fn() }
})

vi.mock('./combine', () => ({ generateMarinerTypeFile: vi.fn() }))
vi.mock('../worker-pool', () => ({
  default: vi.fn().mockImplementation(function () {
    return { run: vi.fn().mockResolvedValue(undefined), close: vi.fn() }
  }),
}))

import { rolldown } from 'rolldown'
import { dts } from 'rolldown-plugin-dts'
import fs from 'node:fs/promises'
import { loadMarinerConfigFile } from '../../setup'

beforeEach(() => vi.clearAllMocks())

function makeProject(mariner = 'shared', navigator = 'navigator.ts'): MarinerProject {
  return {
    mariner,
    root: `/projects/${mariner}`,
    navigator,
    isJs: false,
    isValid: true,
    packageJson: null,
    configFile: null,
  }
}

function makeOpts(): ServerOptions {
  return {
    setup: {} as ServerOptions['setup'],
    projects: [],
    commands: { command: 'build', mode: 'production' } as ServerOptions['commands'],
  } as ServerOptions
}

describe('generateTypes', () => {
  const withConfig = () =>
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'shared' } as never,
      dependencies: [],
    })

  it('bundles the navigator declarations with rolldown and the dts plugin', async () => {
    withConfig()

    await generateTypes(makeOpts(), makeProject())

    expect(dts).toHaveBeenCalledWith({ dtsOnly: true, cwd: '/projects/shared' })
    const options = vi.mocked(rolldown).mock.calls[0][0]
    expect(options.input).toEqual({ index: '/projects/shared/navigator.ts' })
    expect(options.cwd).toBe('/projects/shared')
    expect(options.external).toBe(isExternalTypeImport)
    expect(options.plugins).toEqual([{ name: 'dts' }])
  })

  it('clears and writes to .mariner/<app> under the working directory', async () => {
    withConfig()

    await generateTypes(makeOpts(), makeProject())

    const outDir = path.join(process.cwd(), '.mariner', 'shared')
    expect(fs.rm).toHaveBeenCalledWith(outDir, { recursive: true, force: true })
    expect(bundle.write).toHaveBeenCalledWith({ dir: outDir, format: 'es' })
    expect(bundle.close).toHaveBeenCalled()
  })

  it('closes the bundle when writing fails', async () => {
    withConfig()
    bundle.write.mockRejectedValueOnce(new Error('disk full'))

    await expect(generateTypes(makeOpts(), makeProject())).rejects.toThrow('disk full')
    expect(bundle.close).toHaveBeenCalled()
  })

  it('returns early when config is not found', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue(null)

    await generateTypes(makeOpts(), makeProject())

    expect(rolldown).not.toHaveBeenCalled()
  })
})

describe('isExternalTypeImport', () => {
  it('keeps package and virtual imports external', () => {
    for (const id of ['vue', 'pinia', 'mariner-fe/navigator', 'navigator:shared', '@scope/pkg']) {
      expect(isExternalTypeImport(id)).toBe(true)
    }
  })

  it("bundles the app's own files", () => {
    for (const id of ['./src', '../shared/types', '/projects/shared/src/index.ts', '\0virtual:dts']) {
      expect(isExternalTypeImport(id)).toBe(false)
    }
  })
})

describe('createTypeGeneratorServer', () => {
  it('creates a worker pool, runs TS projects, and combines types', async () => {
    const projects = [
      { ...makeProject('app1'), isJs: false },
      { ...makeProject('js-app', 'navigator.js'), isJs: true },
    ] as MarinerProject[]
    const opts = { ...makeOpts(), projects } as ServerOptions

    await createTypeGeneratorServer(opts)

    const WorkerPool = (await import('../worker-pool')).default
    expect(WorkerPool).toHaveBeenCalledWith('server/generate-types/worker.mjs', undefined)

    const pool = vi.mocked(WorkerPool).mock.results[0].value
    // Only TS projects should be run (isJs skipped)
    expect(pool.run).toHaveBeenCalledTimes(1)
    expect(pool.close).toHaveBeenCalled()

    const { generateMarinerTypeFile } = await import('./combine')
    expect(generateMarinerTypeFile).toHaveBeenCalled()
  })
})
