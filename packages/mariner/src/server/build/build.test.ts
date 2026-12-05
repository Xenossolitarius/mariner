import { describe, it, expect, vi, beforeEach } from 'vitest'
import { buildNavigator, createBuildServer } from './build'
import type { BuildServerOptions } from '../options'
import type { MarinerProject } from '../../setup'

vi.mock('vite', () => ({
  build: vi.fn(),
}))

vi.mock('../../setup', async () => {
  const actual = await vi.importActual<typeof import('../../setup')>('../../setup')
  return { ...actual, loadMarinerConfigFile: vi.fn() }
})

vi.mock('vite-plugin-css-injected-by-js', () => ({ default: vi.fn(() => ({ name: 'css-injected' })) }))
vi.mock('../plugins/resolve-virtual-navigators', () => ({ resolveVirtualNavigators: vi.fn(() => ({ name: 'nav' })) }))
vi.mock('../worker-pool', () => ({
  WorkerPool: vi.fn().mockImplementation(function () {
    return { run: vi.fn().mockResolvedValue(undefined), close: vi.fn() }
  }),
}))
vi.mock('../plugins/build-asset-urls', () => ({ buildAssetUrls: vi.fn(() => ({ name: 'asset-urls' })) }))
vi.mock('../shared/build-shared', () => ({ buildSharedDeps: vi.fn().mockResolvedValue(null) }))
vi.mock('../import-map/import-map', () => ({
  composeImportMap: vi.fn(() => ({
    map: { imports: {}, integrity: {} },
    apps: [],
    missingNavigators: {},
    missingShared: {},
  })),
  writeImportMap: vi.fn(),
  importMapProblems: vi.fn(() => []),
  importMapWarnings: vi.fn(() => []),
  normalizePublicUrl: (url?: string) => url ?? '',
}))

import { build } from 'vite'
import { buildAssetUrls } from '../plugins/build-asset-urls'
import { loadMarinerConfigFile } from '../../setup'

beforeEach(() => vi.clearAllMocks())

function makeProject(mariner = 'app1', navigator = 'navigator.ts'): MarinerProject {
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

function makeOpts(projects: MarinerProject[] = []): BuildServerOptions {
  return {
    setup: { projects, global: { fleet: null } },
    projects,
    env: { command: 'build', mode: 'production' },
    rootBase: '',
  }
}

describe('buildNavigator', () => {
  it('calls vite build with correct config', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', build: { rolldownOptions: {} } } as never,
      dependencies: [],
    })

    await buildNavigator(makeOpts(), makeProject())

    expect(build).toHaveBeenCalledWith(
      expect.objectContaining({
        appType: 'custom',
        mode: 'production',
        configFile: false,
        root: '/projects/app1',
      }),
    )
  })

  it('sets outDir to dist/{appname}', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', build: { rolldownOptions: {} } } as never,
      dependencies: [],
    })

    await buildNavigator(makeOpts(), makeProject())

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    expect(buildConfig.outDir).toContain('dist')
    expect(buildConfig.outDir).toContain('app1')
  })

  it('includes rootBase in outDir', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', build: { rolldownOptions: {} } } as never,
      dependencies: [],
    })

    const opts = { ...makeOpts(), rootBase: 'cdn' }

    await buildNavigator(opts, makeProject())

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    expect(buildConfig.outDir).toContain('cdn')
  })

  it("serves the app's assets from /{rootBase}/{app}/, after the --public-url origin", async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', build: { rolldownOptions: {} } } as never,
      dependencies: [],
    })

    await buildNavigator(makeOpts(), makeProject())
    await buildNavigator({ ...makeOpts(), rootBase: 'cdn', publicUrl: 'https://cdn.example.com' }, makeProject())

    expect(vi.mocked(buildAssetUrls).mock.calls).toEqual([
      [{ base: '/app1/' }],
      [{ base: 'https://cdn.example.com/cdn/app1/' }],
    ])
  })

  it('returns early when config is not found', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue(null)

    await buildNavigator(makeOpts(), makeProject())

    expect(build).not.toHaveBeenCalled()
  })

  it('sets output naming conventions', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', build: { rolldownOptions: {} } } as never,
      dependencies: [],
    })

    await buildNavigator(makeOpts(), makeProject())

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    const rolldownOptions = buildConfig.rolldownOptions as Record<string, unknown>
    const output = rolldownOptions.output as Record<string, string>
    expect(output.entryFileNames).toBe('[name].js')
    expect(output.chunkFileNames).toBe('[name]-[hash].js')
  })
})

describe('createBuildServer', () => {
  it('creates a worker pool and runs all projects', async () => {
    const projects = [makeProject('app1'), makeProject('app2')]
    const opts = makeOpts(projects)

    await createBuildServer(opts)

    const { WorkerPool } = await import('../worker-pool')
    expect(WorkerPool).toHaveBeenCalledWith('server/build/worker.mjs', undefined)

    const pool = vi.mocked(WorkerPool).mock.results[0].value
    expect(pool.run).toHaveBeenCalledTimes(2)
    expect(pool.close).toHaveBeenCalled()
  })

  it('then builds the dependencies the apps share into dist/{rootBase}/_shared', async () => {
    const projects = [makeProject('app1'), { ...makeProject('broken'), isValid: false }]
    await createBuildServer({ ...makeOpts(projects), rootBase: 'cdn' })

    const { buildSharedDeps } = await import('../shared/build-shared')
    expect(buildSharedDeps).toHaveBeenCalledWith({
      distRoot: expect.stringMatching(/dist[\\/]cdn$/),
      rootBase: 'cdn',
      mode: 'production',
      projects: [projects[0]],
    })
  })

  it('and writes the import map next to the apps', async () => {
    await createBuildServer({
      ...makeOpts([makeProject('app1')]),
      rootBase: 'cdn',
      publicUrl: 'https://cdn.example.com',
    })

    const { composeImportMap, writeImportMap } = await import('../import-map/import-map')
    expect(composeImportMap).toHaveBeenCalledWith({
      distRoot: expect.stringMatching(/dist[\\/]cdn$/),
      rootBase: 'cdn',
      publicUrl: 'https://cdn.example.com',
    })
    expect(writeImportMap).toHaveBeenCalledWith(expect.stringMatching(/dist[\\/]cdn$/), { imports: {}, integrity: {} })
  })
})
