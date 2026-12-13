import path from 'node:path'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { buildFleet } from './fleet'
import type { BuildServerOptions } from '../options'
import type { ResolvedFleetGroup } from '../../setup/types'
import type { MarinerProject } from '../../setup/setup'

vi.mock('vite', async (importOriginal) => ({ ...(await importOriginal<typeof import('vite')>()), build: vi.fn() }))

vi.mock('../../setup/utils', () => ({
  loadMarinerConfigFile: vi.fn().mockResolvedValue({
    path: '/p',
    config: { mariner: 'app', plugins: [], build: { rolldownOptions: {} } },
    dependencies: [],
  }),
}))

vi.mock('../../setup/workspace', () => ({ readWorkspace: vi.fn(async () => ({ fleet: null })) }))
vi.mock('../plugins/fleet-css', { spy: true })
vi.mock('../plugins/resolve-virtual-navigators', () => ({
  resolveVirtualNavigatorsFleet: vi.fn(() => ({ name: 'fleet-nav' })),
}))
vi.mock('../plugins/build-asset-urls', () => ({ buildAssetUrls: vi.fn(() => ({ name: 'asset-urls' })) }))
vi.mock('./server-module', () => ({
  buildServerModule: vi.fn(async ({ project }) => ({ file: `server-${project.mariner}.js`, imports: [], bundles: [] })),
}))

import { build } from 'vite'
import { buildAssetUrls } from '../plugins/build-asset-urls'
import { fleetCss } from '../plugins/fleet-css'
import { loadMarinerConfigFile } from '../../setup/utils'
import { readWorkspace } from '../../setup/workspace'
import { buildServerModule } from './server-module'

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

function makeGroup(projects: MarinerProject[], name = 'shared-vue'): ResolvedFleetGroup {
  return { name, mode: 'shared', projects }
}

function makeOpts(overrides: Partial<BuildServerOptions> = {}): BuildServerOptions {
  return {
    setup: { projects: [], global: { fleet: null } },
    projects: [],
    env: { command: 'build', mode: 'production' },
    rootBase: '',
    ...overrides,
  }
}

describe('buildFleet', () => {
  it('calls vite build once for the entire fleet', async () => {
    const projects = [makeProject('app1'), makeProject('app2'), makeProject('shared')]
    const group = makeGroup(projects)

    await buildFleet(makeOpts(), group)

    expect(build).toHaveBeenCalledTimes(1)
  })

  it("with a logger of its own, keeps Rolldown's reporter quiet and reports the cargo's runs", async () => {
    const customLogger = { info: vi.fn() } as never
    const onCargo = vi.fn()

    await buildFleet(makeOpts(), makeGroup([makeProject('app1')]), { customLogger, onCargo })

    const config = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    expect(config.customLogger).toBe(customLogger)
    expect(config.logLevel).toBe('warn')
    const plugins = config.plugins as { name: string }[]
    expect(plugins.some((plugin) => plugin.name === 'mariner-resolve-cargo')).toBe(true)
  })

  it('leaves each chunk its own CSS, for fleetCss to add where the chunk runs', async () => {
    await buildFleet(makeOpts(), makeGroup([makeProject('app1')]))

    const config = vi.mocked(build).mock.calls[0][0] as { plugins: { name?: string }[]; build: object }
    expect(config.plugins.map((plugin) => plugin.name)).toEqual(
      expect.arrayContaining(['mariner-fleet-css', 'mariner-fleet-css-injection']),
    )
    expect(config.build).toMatchObject({ cssCodeSplit: true })
  })

  it("builds each ssr app's server module first (the fleet's base, assets in chunks/), then the fleet with CSS files", async () => {
    vi.mocked(loadMarinerConfigFile)
      .mockResolvedValueOnce({
        path: '/p',
        config: { mariner: 'app1', ssr: true, cargo: { mode: 'runtime' } } as never,
        dependencies: [],
      })
      .mockResolvedValueOnce({ path: '/p', config: { mariner: 'app2' } as never, dependencies: [] })
    const order: string[] = []
    vi.mocked(buildServerModule).mockImplementationOnce(async () => {
      order.push('server')
      return { file: 'server-1.mjs', imports: [], bundles: [] }
    })
    vi.mocked(build).mockImplementationOnce(async () => {
      order.push('fleet')
      return [] as never
    })
    const onWarning = vi.fn()

    await buildFleet(makeOpts(), makeGroup([makeProject('app1'), makeProject('app2')]), { onWarning })

    expect(order).toEqual(['server', 'fleet'])
    expect(buildServerModule).toHaveBeenCalledTimes(1)
    expect(vi.mocked(buildServerModule).mock.calls[0][0]).toMatchObject({
      project: makeProject('app1'),
      cargo: 'runtime',
      fleetCargo: { app1: 'runtime', app2: 'build' },
      fleet: makeGroup([makeProject('app1'), makeProject('app2')]),
      onWarning,
    })
    expect(fleetCss).toHaveBeenCalledWith(['app1'])
  })

  it('builds no server module and no CSS file in a fleet without ssr apps', async () => {
    await buildFleet(makeOpts(), makeGroup([makeProject('app1')]))

    expect(buildServerModule).not.toHaveBeenCalled()
    expect(fleetCss).toHaveBeenCalledWith([])
  })

  it("keeps Vite's logging without hooks", async () => {
    await buildFleet(makeOpts(), makeGroup([makeProject('app1')]))

    const config = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    expect(config.customLogger).toBeUndefined()
    expect(config.logLevel).toBeUndefined()
  })

  it('loads config for each project', async () => {
    const projects = [makeProject('app1'), makeProject('app2')]
    const group = makeGroup(projects)

    await buildFleet(makeOpts(), group)

    expect(loadMarinerConfigFile).toHaveBeenCalledTimes(2)
  })

  it('creates input entries for each project navigator', async () => {
    const projects = [makeProject('app1'), makeProject('shared')]
    const group = makeGroup(projects)

    await buildFleet(makeOpts(), group)

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    const rolldownOptions = buildConfig.rolldownOptions as Record<string, unknown>
    expect(rolldownOptions.input).toEqual({
      'app1/navigator': '/projects/app1/navigator.ts',
      'shared/navigator': '/projects/shared/navigator.ts',
    })
  })

  it('sets outDir to dist/', async () => {
    const projects = [makeProject('app1')]
    const group = makeGroup(projects)

    await buildFleet(makeOpts(), group)

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    expect(buildConfig.outDir).toContain('dist')
  })

  it('includes rootBase in outDir', async () => {
    const projects = [makeProject('app1')]
    const group = makeGroup(projects)

    await buildFleet(makeOpts({ rootBase: 'cdn' }), group)

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    expect(buildConfig.outDir).toContain('cdn')
  })

  it("serves the fleet's assets from /{rootBase}/ and finds each app's public files", async () => {
    await buildFleet(makeOpts({ rootBase: 'cdn' }), makeGroup([makeProject('app1')]))

    expect(buildAssetUrls).toHaveBeenCalledWith({ base: '/cdn/' })
    const plugins = (vi.mocked(build).mock.calls[0][0] as { plugins: { name: string }[] }).plugins
    expect(plugins.map((plugin) => plugin.name)).toContain('mariner-resolve-fleet-public-assets')
  })

  it('configures vite build with correct options', async () => {
    const projects = [makeProject('app1')]
    const group = makeGroup(projects)

    await buildFleet(makeOpts(), group)

    expect(build).toHaveBeenCalledWith(
      expect.objectContaining({
        appType: 'custom',
        mode: 'production',
        configFile: false,
        build: expect.objectContaining({
          manifest: true,
          emptyOutDir: false,
          modulePreload: { polyfill: false },
        }),
      }),
    )
  })

  it('sets output naming conventions', async () => {
    const projects = [makeProject('app1')]
    const group = makeGroup(projects)

    await buildFleet(makeOpts(), group)

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    const rolldownOptions = buildConfig.rolldownOptions as Record<string, unknown>
    const output = rolldownOptions.output as Record<string, string>
    expect(output.entryFileNames).toBe('[name].js')
    expect(output.chunkFileNames).toBe('chunks/[name]-[hash].js')
    expect(output.assetFileNames).toBe('chunks/[name]-[hash].[ext]')
  })

  it('preserves entry signatures as exports-only', async () => {
    const projects = [makeProject('app1')]
    const group = makeGroup(projects)

    await buildFleet(makeOpts(), group)

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    const rolldownOptions = buildConfig.rolldownOptions as Record<string, unknown>
    expect(rolldownOptions.preserveEntrySignatures).toBe('exports-only')
  })

  it('deduplicates plugins by name across configs', async () => {
    vi.mocked(loadMarinerConfigFile)
      .mockResolvedValueOnce({
        path: '/p1',
        config: { mariner: 'app1', plugins: [{ name: 'shared-plugin' }], build: { rolldownOptions: {} } } as never,
        dependencies: [],
      })
      .mockResolvedValueOnce({
        path: '/p2',
        config: {
          mariner: 'app2',
          plugins: [{ name: 'shared-plugin' }, { name: 'unique-plugin' }],
          build: { rolldownOptions: {} },
        } as never,
        dependencies: [],
      })

    const projects = [makeProject('app1'), makeProject('app2')]
    const group = makeGroup(projects)

    await buildFleet(makeOpts(), group)

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const plugins = callArgs.plugins as { name: string }[]
    const pluginNames = plugins.map((p) => p.name)
    expect(pluginNames.filter((n) => n === 'shared-plugin')).toHaveLength(1)
    expect(pluginNames).toContain('unique-plugin')
  })

  it('merges externals from all configs', async () => {
    vi.mocked(loadMarinerConfigFile)
      .mockResolvedValueOnce({
        path: '/p1',
        config: { mariner: 'app1', plugins: [], build: { rolldownOptions: { external: ['vue'] } } } as never,
        dependencies: [],
      })
      .mockResolvedValueOnce({
        path: '/p2',
        config: { mariner: 'app2', plugins: [], build: { rolldownOptions: { external: ['vue', 'pinia'] } } } as never,
        dependencies: [],
      })

    const projects = [makeProject('app1'), makeProject('app2')]
    const group = makeGroup(projects)

    await buildFleet(makeOpts(), group)

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    const rolldownOptions = buildConfig.rolldownOptions as Record<string, unknown>
    const external = rolldownOptions.external as string[]
    expect(external).toContain('vue')
    expect(external).toContain('pinia')
    expect(external.filter((e) => e === 'vue')).toHaveLength(1)
  })

  it('handles single string external', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', plugins: [], build: { rolldownOptions: { external: 'vue' } } } as never,
      dependencies: [],
    })

    const projects = [makeProject('app1')]
    const group = makeGroup(projects)

    await buildFleet(makeOpts(), group)

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    const rolldownOptions = buildConfig.rolldownOptions as Record<string, unknown>
    expect(rolldownOptions.external).toContain('vue')
  })

  it('handles configs with no externals', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', plugins: [], build: {} } as never,
      dependencies: [],
    })

    const projects = [makeProject('app1')]
    const group = makeGroup(projects)

    await buildFleet(makeOpts(), group)

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    const rolldownOptions = buildConfig.rolldownOptions as Record<string, unknown>
    expect(rolldownOptions.external).toEqual([])
  })

  it("takes the apps' aliases: one for both Vite's, each app's own the plugin's, first", async () => {
    vi.mocked(loadMarinerConfigFile).mockImplementation(async (_env, root) => ({
      path: '/p',
      config: {
        mariner: 'app',
        plugins: [{ name: 'user-plugin' }],
        resolve: { alias: { '@': `${root}/src`, '@ui': '/ui' }, tsconfigPaths: true },
        build: {},
      } as never,
      dependencies: [],
    }))

    await buildFleet(makeOpts(), makeGroup([makeProject('app1'), makeProject('app2')]))

    const config = vi.mocked(build).mock.calls[0][0]!
    expect(config.resolve).toEqual({ alias: [{ find: '@ui', replacement: '/ui' }], tsconfigPaths: true })
    const names = (config.plugins as { name: string }[]).map((plugin) => plugin.name)
    expect(names.slice(0, 2)).toEqual(['mariner-fleet-aliases', 'user-plugin'])
  })

  it("takes its Vite options from the fleet config's defaults, under what Mariner sets", async () => {
    vi.mocked(readWorkspace).mockResolvedValueOnce({
      fleet: {},
      config: {
        fleets: {
          'shared-vue': {
            apps: ['app1'],
            defaults: {
              define: { A: '1' },
              build: {
                sourcemap: true,
                outDir: 'elsewhere',
                rolldownOptions: { treeshake: false, output: { entryFileNames: 'x.js' } },
              },
            },
          },
        },
      },
    })

    await buildFleet(makeOpts(), makeGroup([makeProject('app1')], 'shared-vue'))

    const config = vi.mocked(build).mock.calls[0][0]!
    expect(config.define).toEqual({ A: '1' })
    expect(config.build).toMatchObject({
      sourcemap: true,
      manifest: true,
      outDir: path.join(process.cwd(), 'dist'),
      rolldownOptions: { treeshake: false, output: { entryFileNames: '[name].js' } },
    })
  })

  it('skips falsy and boolean plugins', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: {
        mariner: 'app1',
        plugins: [null, false, undefined, { name: 'real-plugin' }],
        build: { rolldownOptions: {} },
      } as never,
      dependencies: [],
    })

    const projects = [makeProject('app1')]
    const group = makeGroup(projects)

    await buildFleet(makeOpts(), group)

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const plugins = callArgs.plugins as { name: string }[]
    const userPlugins = plugins.filter((p) => p.name === 'real-plugin')
    expect(userPlugins).toHaveLength(1)
  })
})
