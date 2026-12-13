import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createFleetNavServers } from './fleet'
import type { DevServerOptions } from '../options'
import type { ResolvedFleetGroup } from '../../setup/types'
import type { MarinerProject } from '../../setup/setup'
import type { DevEvent } from './events'

vi.mock('vite', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vite')>()),
  createServer: vi.fn().mockResolvedValue({
    middlewares: vi.fn(),
    config: { base: '/test' },
  }),
}))

vi.mock('../plugins/resolve-virtual-navigators', () => ({
  resolveVirtualNavigatorsFleet: vi.fn().mockReturnValue({ name: 'mock-fleet-nav' }),
}))

vi.mock('../../setup/utils', () => ({
  loadMarinerConfigFile: vi.fn().mockResolvedValue({
    path: '/p',
    config: { mariner: 'app', plugins: [] },
    dependencies: [],
  }),
}))

vi.mock('../../setup/workspace', () => ({ readWorkspace: vi.fn(async () => ({ fleet: null })) }))

vi.mock('node:fs', () => ({
  default: { existsSync: vi.fn().mockReturnValue(false) },
}))

import { createServer as createViteServer } from 'vite'
import { loadMarinerConfigFile } from '../../setup/utils'
import { readWorkspace } from '../../setup/workspace'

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

function makeOptions(overrides: Partial<DevServerOptions> = {}): DevServerOptions {
  return {
    setup: { projects: [], global: { fleet: null } },
    projects: [],
    env: { command: 'serve', mode: 'development' },
    ...overrides,
  }
}

describe('createFleetNavServers', () => {
  it('creates a single Vite server for all projects in the group', async () => {
    const projects = [makeProject('app1'), makeProject('app2'), makeProject('shared')]
    const group = makeGroup(projects)

    await createFleetNavServers(makeOptions(), group, 10001)

    expect(createViteServer).toHaveBeenCalledTimes(1)
  })

  it('returns one AppRoute per project, all sharing the same Vite instance', async () => {
    const projects = [makeProject('app1'), makeProject('app2')]
    const group = makeGroup(projects)

    const routes = await createFleetNavServers(makeOptions(), group, 10001)

    expect(routes).toHaveLength(2)
    expect(routes[0].vite).toBe(routes[1].vite)
  })

  it('routes each app at /{app}, the URL it has when isolated and in a build', async () => {
    const projects = [makeProject('app1'), makeProject('app2')]
    const group = makeGroup(projects, 'my-fleet')

    const routes = await createFleetNavServers(makeOptions(), group, 10001)

    expect(routes.map((route) => route.base)).toEqual(['/app1', '/app2'])
  })

  it('includes rootBase in the app routes and the fleet mount', async () => {
    const projects = [makeProject('app1')]
    const group = makeGroup(projects)

    const routes = await createFleetNavServers(makeOptions({ rootBase: 'cdn' }), group, 10001)

    expect(routes[0].base).toBe('/cdn/app1')
    expect(routes[0].fleetBase).toBe('/cdn/_fleet/shared-vue')
    expect(createViteServer).toHaveBeenCalledWith(expect.objectContaining({ base: '/cdn/_fleet/shared-vue' }))
  })

  it("points each route at the app's files on the fleet server", async () => {
    const projects = [makeProject('app1'), makeProject('app2')]
    const group = makeGroup(projects)

    const routes = await createFleetNavServers(makeOptions(), group, 10001)

    // The common root of /projects/app1 and /projects/app2 is /projects
    expect(routes.map((route) => route.viteBase)).toEqual(['/_fleet/shared-vue/app1', '/_fleet/shared-vue/app2'])
    expect(routes.every((route) => route.fleetBase === '/_fleet/shared-vue')).toBe(true)
  })

  it("names each route's app and fleet", async () => {
    const routes = await createFleetNavServers(
      makeOptions(),
      makeGroup([makeProject('app1'), makeProject('app2')]),
      10001,
    )

    expect(routes.map(({ name, fleet }) => ({ name, fleet }))).toEqual([
      { name: 'app1', fleet: 'shared-vue' },
      { name: 'app2', fleet: 'shared-vue' },
    ])
  })

  it("logs each line for the app whose files it names, else for the fleet, when there's a listener", async () => {
    const events: DevEvent[] = []
    const group = makeGroup([makeProject('app1'), makeProject('app2')])

    await createFleetNavServers(makeOptions({ onEvent: (event) => events.push(event) }), group, 10001)

    const config = vi.mocked(createViteServer).mock.calls[0][0]!
    expect(config.clearScreen).toBe(false)
    config.customLogger!.info('hmr update /app2/src/App.vue', { timestamp: true })
    config.customLogger!.info('new dependencies optimized: pinia', { timestamp: true })
    expect(events.map((event) => event.source)).toEqual(['app2', 'shared-vue'])
  })

  it('sets navigator on each route', async () => {
    const projects = [makeProject('app1')]
    const group = makeGroup(projects)

    const routes = await createFleetNavServers(makeOptions(), group, 10001)

    expect(routes[0].navigator).toBe('navigator.ts')
  })

  it('configures Vite with correct base, mode, and HMR port', async () => {
    const projects = [makeProject('app1')]
    const group = makeGroup(projects)

    await createFleetNavServers(makeOptions(), group, 10101)

    expect(createViteServer).toHaveBeenCalledWith(
      expect.objectContaining({
        appType: 'custom',
        base: '/_fleet/shared-vue',
        mode: 'development',
        configFile: false,
        publicDir: false,
        server: expect.objectContaining({
          middlewareMode: true,
          origin: 'http://localhost:3000',
          hmr: expect.objectContaining({ port: 10101, protocol: 'ws' }),
        }),
      }),
    )
  })

  it('uses wss protocol when https is enabled', async () => {
    const projects = [makeProject('app1')]
    const group = makeGroup(projects)

    await createFleetNavServers(makeOptions({ https: true }), group, 10001)

    expect(createViteServer).toHaveBeenCalledWith(
      expect.objectContaining({
        server: expect.objectContaining({
          origin: 'https://localhost:3000',
          hmr: expect.objectContaining({ protocol: 'wss' }),
        }),
      }),
    )
  })

  it('loads config for each project in the group', async () => {
    const projects = [makeProject('app1'), makeProject('app2'), makeProject('shared')]
    const group = makeGroup(projects)

    await createFleetNavServers(makeOptions(), group, 10001)

    expect(loadMarinerConfigFile).toHaveBeenCalledTimes(3)
  })

  it('collects navigator entries for optimizeDeps', async () => {
    const projects = [makeProject('app1'), makeProject('app2')]
    const group = makeGroup(projects)

    await createFleetNavServers(makeOptions(), group, 10001)

    expect(createViteServer).toHaveBeenCalledWith(
      expect.objectContaining({
        optimizeDeps: {
          entries: ['/projects/app1/navigator.ts', '/projects/app2/navigator.ts'],
        },
      }),
    )
  })

  it('deduplicates plugins by name across configs', async () => {
    vi.mocked(loadMarinerConfigFile)
      .mockResolvedValueOnce({
        path: '/p1',
        config: { mariner: 'app1', plugins: [{ name: 'shared-plugin' }] } as never,
        dependencies: [],
      })
      .mockResolvedValueOnce({
        path: '/p2',
        config: { mariner: 'app2', plugins: [{ name: 'shared-plugin' }, { name: 'unique-plugin' }] } as never,
        dependencies: [],
      })

    const projects = [makeProject('app1'), makeProject('app2')]
    const group = makeGroup(projects)

    await createFleetNavServers(makeOptions(), group, 10001)

    const call = vi.mocked(createViteServer).mock.calls[0][0] as Record<string, unknown>
    const plugins = call.plugins as { name: string }[]
    const pluginNames = plugins.map((p) => p.name)
    expect(pluginNames.filter((n) => n === 'shared-plugin')).toHaveLength(1)
    expect(pluginNames).toContain('unique-plugin')
  })

  it("takes the apps' aliases: one for both Vite's, each app's own the plugin's, first", async () => {
    for (const app of ['app1', 'app2']) {
      vi.mocked(loadMarinerConfigFile).mockResolvedValueOnce({
        path: '/p',
        config: {
          mariner: app,
          plugins: [{ name: 'user-plugin' }],
          resolve: { alias: { '@': `/projects/${app}/src`, '@ui': '/ui' }, tsconfigPaths: true },
        } as never,
        dependencies: [],
      })
    }

    await createFleetNavServers(makeOptions(), makeGroup([makeProject('app1'), makeProject('app2')]), 10001)

    const config = vi.mocked(createViteServer).mock.calls[0][0]!
    expect(config.resolve).toEqual({ alias: [{ find: '@ui', replacement: '/ui' }], tsconfigPaths: true })
    const names = (config.plugins as { name: string }[]).map((plugin) => plugin.name)
    expect(names.slice(0, 2)).toEqual(['mariner-fleet-aliases', 'user-plugin'])
  })

  it("takes its Vite options from the fleet config's defaults, not from an app's config", async () => {
    vi.mocked(readWorkspace).mockResolvedValueOnce({
      fleet: {},
      config: {
        defaults: { define: { A: '1' }, css: { devSourcemap: true } },
        fleets: { 'shared-vue': { apps: ['app1'], defaults: { resolve: { dedupe: ['vue'] }, server: { port: 1 } } } },
      },
    })
    vi.mocked(loadMarinerConfigFile).mockResolvedValueOnce({
      path: '/p',
      config: { mariner: 'app1', define: { B: '2' }, resolve: { alias: { '@': '/a' } } } as never,
      dependencies: [],
    })

    await createFleetNavServers(makeOptions(), makeGroup([makeProject('app1')]), 10001)

    const config = vi.mocked(createViteServer).mock.calls[0][0]!
    expect(config).toMatchObject({
      define: { A: '1' },
      css: { devSourcemap: true },
      resolve: { alias: [{ find: '@', replacement: '/a' }], dedupe: ['vue'] },
      server: { middlewareMode: true },
    })
    expect(config.define).not.toHaveProperty('B')
    expect(config.server).not.toHaveProperty('port')
  })

  it('handles configs with no plugins', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1' } as never,
      dependencies: [],
    })

    const projects = [makeProject('app1')]
    const group = makeGroup(projects)

    const routes = await createFleetNavServers(makeOptions(), group, 10001)

    expect(routes).toHaveLength(1)
  })

  it('skips falsy and boolean plugins', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', plugins: [null, false, undefined, { name: 'real-plugin' }] } as never,
      dependencies: [],
    })

    const projects = [makeProject('app1')]
    const group = makeGroup(projects)

    await createFleetNavServers(makeOptions(), group, 10001)

    const call = vi.mocked(createViteServer).mock.calls[0][0] as Record<string, unknown>
    const plugins = call.plugins as { name: string }[]
    const userPlugins = plugins.filter((p) => p.name === 'real-plugin')
    expect(userPlugins).toHaveLength(1)
  })
})
