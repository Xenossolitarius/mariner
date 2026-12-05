import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHandler, createNavServer, createDevServer, getHmrPortBase, getServerUrl, type AppRoute } from './dev'
import type { DevServerOptions } from '../options'
import type { MarinerProject } from '../../setup'

vi.mock('vite', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    createServer: vi.fn().mockResolvedValue({
      middlewares: vi.fn(),
      config: { base: '/test' },
      watcher: new EventEmitter(),
      ws: { send: vi.fn() },
    }),
  }
})

vi.mock('node:http', () => ({
  default: {
    createServer: vi.fn().mockReturnValue({
      listen: vi.fn((_p: number, _h: string, cb: () => void) => cb()),
    }),
  },
}))

vi.mock('./https', () => ({
  startHTTPSServer: vi.fn(),
}))

vi.mock('../plugins/resolve-virtual-navigators', () => ({
  resolveVirtualNavigators: vi.fn().mockReturnValue({ name: 'mock-plugin' }),
}))

vi.mock('./fleet', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    createFleetNavServers: vi.fn().mockResolvedValue([
      {
        base: '/app1',
        navigator: 'navigator.ts',
        vite: { middlewares: vi.fn(), watcher: new EventEmitter(), ws: { send: vi.fn() } },
        viteBase: '/_fleet/shared-vue/app1',
        fleetBase: '/_fleet/shared-vue',
      },
    ]),
  }
})

import { createServer as createViteServer } from 'vite'
import http from 'node:http'
import { startHTTPSServer } from './https'
import { createFleetNavServers } from './fleet'

beforeEach(() => {
  vi.clearAllMocks()
})

function mockReq(url: string, method = 'GET'): IncomingMessage {
  return { url, method } as IncomingMessage
}

function mockRes() {
  const res = {
    setHeader: vi.fn().mockReturnThis(),
    writeHead: vi.fn().mockReturnValue({ end: vi.fn() }),
    end: vi.fn(),
  }
  return res as unknown as ServerResponse & { setHeader: ReturnType<typeof vi.fn>; writeHead: ReturnType<typeof vi.fn> }
}

function mockRoute(base: string, navigator = 'navigator.ts'): AppRoute {
  return {
    base,
    navigator,
    vite: { middlewares: vi.fn() } as unknown as AppRoute['vite'],
    viteBase: '',
  }
}

/** An app of a shared fleet: its own route, its files on the fleet's Vite under `viteBase` */
function mockFleetRoute(
  base: string,
  viteBase: string,
  fleetBase: string,
  vite = { middlewares: vi.fn() } as unknown as AppRoute['vite'],
): AppRoute {
  return { base, navigator: 'navigator.ts', vite, viteBase, fleetBase }
}

describe('createHandler', () => {
  describe('CORS', () => {
    it('sets CORS headers on every response', () => {
      const handler = createHandler([mockRoute('/app1')])
      const req = mockReq('/app1/navigator.js')
      const res = mockRes()

      handler(req, res)

      expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Origin', '*')
      expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Methods', '*')
      expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Headers', '*')
    })

    it('responds 204 to OPTIONS preflight requests', () => {
      const handler = createHandler([mockRoute('/app1')])
      const req = mockReq('/app1/foo', 'OPTIONS')
      const res = mockRes()

      handler(req, res)

      expect(res.writeHead).toHaveBeenCalledWith(204)
    })

    it('does not forward OPTIONS to Vite middleware', () => {
      const route = mockRoute('/app1')
      const handler = createHandler([route])
      const req = mockReq('/app1/foo', 'OPTIONS')

      handler(req, mockRes())

      expect(route.vite.middlewares).not.toHaveBeenCalled()
    })
  })

  describe('routing', () => {
    it('matches request to the correct app route by URL prefix', () => {
      const app1 = mockRoute('/app1')
      const app2 = mockRoute('/app2')
      const handler = createHandler([app1, app2])

      handler(mockReq('/app2/src/main.ts'), mockRes())

      expect(app2.vite.middlewares).toHaveBeenCalled()
      expect(app1.vite.middlewares).not.toHaveBeenCalled()
    })

    it('returns 404 for unmatched routes', () => {
      const handler = createHandler([mockRoute('/app1')])
      const res = mockRes()

      handler(mockReq('/unknown/file.js'), res)

      expect(res.writeHead).toHaveBeenCalledWith(404)
    })

    it('returns 404 for root path', () => {
      const handler = createHandler([mockRoute('/app1')])
      const res = mockRes()

      handler(mockReq('/'), res)

      expect(res.writeHead).toHaveBeenCalledWith(404)
    })

    it('handles missing req.url as /', () => {
      const handler = createHandler([mockRoute('/app1')])
      const res = mockRes()
      const req = { method: 'GET' } as IncomingMessage

      handler(req, res)

      expect(res.writeHead).toHaveBeenCalledWith(404)
    })
  })

  describe('URL rewriting', () => {
    it('strips the base path from the URL', () => {
      const route = mockRoute('/app1')
      const handler = createHandler([route])
      const req = mockReq('/app1/src/App.vue')

      handler(req, mockRes())

      expect(req.url).toBe('/src/App.vue')
      expect(route.vite.middlewares).toHaveBeenCalled()
    })

    it('rewrites /navigator.js to the actual navigator file', () => {
      const route = mockRoute('/shared', 'navigator.ts')
      const handler = createHandler([route])
      const req = mockReq('/shared/navigator.js')

      handler(req, mockRes())

      expect(req.url).toBe('/navigator.ts')
    })

    it('rewrites navigator.js for JS projects', () => {
      const route = mockRoute('/js-test', 'navigator.js')
      const handler = createHandler([route])
      const req = mockReq('/js-test/navigator.js')

      handler(req, mockRes())

      expect(req.url).toBe('/navigator.js')
    })

    it('does not rewrite non-navigator paths', () => {
      const route = mockRoute('/app1')
      const handler = createHandler([route])
      const req = mockReq('/app1/src/main.ts')

      handler(req, mockRes())

      expect(req.url).toBe('/src/main.ts')
    })

    it('sets url to / when request matches base exactly', () => {
      const route = mockRoute('/app1')
      const handler = createHandler([route])
      const req = mockReq('/app1')

      handler(req, mockRes())

      expect(req.url).toBe('/')
    })
  })

  describe('rootBase routing', () => {
    it('matches routes with rootBase prefix', () => {
      const route = mockRoute('/cdn/app1')
      const handler = createHandler([route])
      const req = mockReq('/cdn/app1/navigator.js')

      handler(req, mockRes())

      expect(req.url).toBe('/navigator.ts')
      expect(route.vite.middlewares).toHaveBeenCalled()
    })
  })

  describe('debug logging', () => {
    it('logs when debug is enabled', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const handler = createHandler([mockRoute('/app1')], true)

      handler(mockReq('/app1/src/main.ts'), mockRes())

      expect(spy).toHaveBeenCalledWith('/app1, /src/main.ts')
      spy.mockRestore()
    })

    it('does not log when debug is disabled', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const handler = createHandler([mockRoute('/app1')])

      handler(mockReq('/app1/src/main.ts'), mockRes())

      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
    })
  })

  describe('shared fleet URL rewriting', () => {
    const fleetRoute = () => mockFleetRoute('/app1', '/_fleet/shared-vue/playground/app1', '/_fleet/shared-vue')

    it('serves a fleet app at /{app}/navigator.js, like an isolated app and a build', () => {
      const route = fleetRoute()
      const req = mockReq('/app1/navigator.js')

      createHandler([route])(req, mockRes())

      expect(req.url).toBe('/_fleet/shared-vue/playground/app1/navigator.ts')
      expect(route.vite.middlewares).toHaveBeenCalled()
    })

    it("maps the app's other paths onto its files on the fleet server", () => {
      const req = mockReq('/app1/src/App.vue')

      createHandler([fleetRoute()])(req, mockRes())

      expect(req.url).toBe('/_fleet/shared-vue/playground/app1/src/App.vue')
    })

    it('maps the bare app base to its root', () => {
      const req = mockReq('/app1')

      createHandler([fleetRoute()])(req, mockRes())

      expect(req.url).toBe('/_fleet/shared-vue/playground/app1/')
    })

    it('keeps rootBase in front of both the app route and the fleet mount', () => {
      const route = mockFleetRoute('/cdn/app1', '/cdn/_fleet/shared-vue/app1', '/cdn/_fleet/shared-vue')
      const req = mockReq('/cdn/app1/navigator.js')

      createHandler([route])(req, mockRes())

      expect(req.url).toBe('/cdn/_fleet/shared-vue/app1/navigator.ts')
    })
  })

  describe('fleet-level routing', () => {
    it("forwards the fleet server's own requests (/@vite/client, deps, …) unchanged", () => {
      const route = mockFleetRoute('/app1', '/_fleet/shared-vue/playground/app1', '/_fleet/shared-vue')
      const req = mockReq('/_fleet/shared-vue/@vite/client')

      createHandler([route])(req, mockRes())

      expect(req.url).toBe('/_fleet/shared-vue/@vite/client')
      expect(route.vite.middlewares).toHaveBeenCalled()
    })

    it('routes isolated and fleet apps side by side', () => {
      const isolated = mockRoute('/app2')
      const fleet = mockFleetRoute('/shared', '/_fleet/shared-vue/playground/shared', '/_fleet/shared-vue')
      const handler = createHandler([isolated, fleet])
      const req = mockReq('/shared/navigator.js')

      handler(req, mockRes())

      expect(req.url).toBe('/_fleet/shared-vue/playground/shared/navigator.ts')
      expect(fleet.vite.middlewares).toHaveBeenCalled()
      expect(isolated.vite.middlewares).not.toHaveBeenCalled()
    })

    it('matches whole path segments: /shared does not take /shared-vue/...', () => {
      const shared = mockRoute('/shared')
      const other = mockRoute('/shared-vue')
      const req = mockReq('/shared-vue/navigator.js')

      createHandler([shared, other])(req, mockRes())

      expect(shared.vite.middlewares).not.toHaveBeenCalled()
      expect(other.vite.middlewares).toHaveBeenCalled()
      expect(req.url).toBe('/navigator.ts')
    })

    it('returns 404 when no fleet or app route matches', () => {
      const route = mockFleetRoute('/app1', '/_fleet/shared-vue/playground/app1', '/_fleet/shared-vue')
      const res = mockRes()

      createHandler([route])(mockReq('/unknown-fleet/something'), res)

      expect(res.writeHead).toHaveBeenCalledWith(404)
    })
  })
})

describe('getServerUrl', () => {
  it('returns defaults when no options specified', () => {
    const result = getServerUrl(makeOptions([]))
    expect(result).toEqual({ hostname: 'localhost', port: 3000, secure: false })
  })

  it('uses custom port and hostname', () => {
    const result = getServerUrl(makeOptions([], { port: 8080, hostname: '0.0.0.0' }))
    expect(result.port).toBe(8080)
    expect(result.hostname).toBe('0.0.0.0')
  })

  it('passes through https flag', () => {
    const result = getServerUrl(makeOptions([], { https: true }))
    expect(result.secure).toBe(true)
  })
})

describe('getHmrPortBase', () => {
  it('gives each server port its own block of 100, starting at 10001 for the default port', () => {
    expect(getHmrPortBase(3000)).toBe(10001)
    expect(getHmrPortBase(3001)).toBe(10101)
    expect(getHmrPortBase(3554)).toBe(65401) // last block that fits; ports up to here are unchanged
    expect(getHmrPortBase(3555)).toBe(10001) // wraps around
  })

  it('keeps a whole block inside the valid port range for every server port', () => {
    for (let port = 1; port <= 65535; port++) {
      const base = getHmrPortBase(port)
      expect(base).toBeGreaterThanOrEqual(10001)
      expect(base + 99).toBeLessThanOrEqual(65535)
    }
  })

  it('gives common ports above the old limit distinct blocks', () => {
    const bases = [5173, 8000, 8080, 8443, 9000].map(getHmrPortBase)
    expect(new Set(bases).size).toBe(bases.length)
  })
})

function makeProject(mariner: string, navigator = 'navigator.ts'): MarinerProject {
  return {
    mariner,
    root: `/projects/${mariner}`,
    navigator,
    isJs: navigator.endsWith('.js'),
    isValid: true,
    packageJson: null,
    configFile: {
      path: `/projects/${mariner}/mariner.config.ts`,
      config: { mariner, build: { rolldownOptions: {} } } as never,
      dependencies: [],
    },
  }
}

function makeOptions(projects: MarinerProject[], overrides: Partial<DevServerOptions> = {}): DevServerOptions {
  return {
    setup: { projects, global: { fleet: null } },
    projects,
    env: { command: 'serve', mode: 'development' },
    ...overrides,
  }
}

describe('createNavServer', () => {
  it('creates a Vite server in middleware mode and returns AppRoute', async () => {
    const project = makeProject('shared')
    const opts = makeOptions([project])

    const route = await createNavServer(opts, project)

    expect(createViteServer).toHaveBeenCalledWith(
      expect.objectContaining({
        appType: 'custom',
        base: '/shared',
        mode: 'development',
        configFile: false,
        root: '/projects/shared',
        server: expect.objectContaining({ middlewareMode: true }),
      }),
    )
    expect(route.base).toBe('/shared')
    expect(route.navigator).toBe('navigator.ts')
    expect(route.vite).toBeDefined()
  })

  it('includes rootBase in the base path', async () => {
    const project = makeProject('app1')
    const opts = makeOptions([project], { rootBase: 'cdn' })

    const route = await createNavServer(opts, project)

    expect(route.base).toBe('/cdn/app1')
    expect(createViteServer).toHaveBeenCalledWith(expect.objectContaining({ base: '/cdn/app1' }))
  })

  it('assigns unique HMR ports based on index', async () => {
    const project = makeProject('app3')
    const opts = makeOptions([project])

    await createNavServer(opts, project, 5)

    expect(createViteServer).toHaveBeenCalledWith(
      expect.objectContaining({
        server: expect.objectContaining({ hmr: expect.objectContaining({ port: 5 }) }),
      }),
    )
  })

  it('sets origin based on https flag', async () => {
    const project = makeProject('app1')
    const opts = makeOptions([project], { https: true })

    await createNavServer(opts, project)

    expect(createViteServer).toHaveBeenCalledWith(
      expect.objectContaining({
        server: expect.objectContaining({
          origin: 'https://localhost:3000',
          hmr: expect.objectContaining({ protocol: 'wss' }),
        }),
      }),
    )
  })
})

describe('createDevServer', () => {
  it('creates HTTP server in non-secure mode', async () => {
    const project = makeProject('shared')
    const opts = makeOptions([project])

    const ready = await createDevServer(opts)

    expect(http.createServer).toHaveBeenCalled()
    expect(ready).toEqual({ url: 'http://localhost:3000', bases: ['/shared'] })
  })

  it('calls startHTTPSServer in secure mode', async () => {
    const project = makeProject('shared')
    const opts = makeOptions([project], { https: true })

    const ready = await createDevServer(opts)

    expect(startHTTPSServer).toHaveBeenCalledWith(expect.any(Function), { port: 3000, hostname: 'localhost' })
    expect(http.createServer).not.toHaveBeenCalled()
    expect(ready.url).toBe('https://localhost:3000')
  })

  it('creates a route for each project', async () => {
    const opts = makeOptions([makeProject('app1'), makeProject('app2'), makeProject('shared')])
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await createDevServer(opts)

    expect(createViteServer).toHaveBeenCalledTimes(3)
  })

  it('handles fleet groups with shared mode', async () => {
    const opts = makeOptions([makeProject('app1')])
    opts.fleetGroups = [{ name: 'shared-vue', mode: 'shared', projects: [makeProject('app1'), makeProject('app2')] }]
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await createDevServer(opts)

    expect(createFleetNavServers).toHaveBeenCalledTimes(1)
    expect(createFleetNavServers).toHaveBeenCalledWith(
      opts,
      opts.fleetGroups[0],
      10001,
      expect.objectContaining({ enabled: false }),
    )
  })

  it('handles fleet groups with isolated mode', async () => {
    const projects = [makeProject('app1'), makeProject('app2')]
    const opts = makeOptions(projects)
    opts.fleetGroups = [{ name: 'test', mode: 'isolated', projects }]
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await createDevServer(opts)

    expect(createFleetNavServers).not.toHaveBeenCalled()
    expect(createViteServer).toHaveBeenCalledTimes(2)
  })

  it('handles mixed fleet groups (shared + isolated)', async () => {
    const sharedProjects = [makeProject('app1'), makeProject('app2')]
    const isolatedProjects = [makeProject('app3')]
    const opts = makeOptions([...sharedProjects, ...isolatedProjects])
    opts.fleetGroups = [
      { name: 'shared-vue', mode: 'shared', projects: sharedProjects },
      { name: 'standalone', mode: 'isolated', projects: isolatedProjects },
    ]
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await createDevServer(opts)

    expect(createFleetNavServers).toHaveBeenCalledTimes(1)
    expect(createViteServer).toHaveBeenCalledTimes(1) // only the isolated app3
  })

  it('increments HMR port counter correctly across fleet groups', async () => {
    const sharedProjects = [makeProject('app1')]
    const isolatedProjects = [makeProject('app3'), makeProject('app4')]
    const opts = makeOptions([], { port: 3000 })
    opts.fleetGroups = [
      { name: 'shared-vue', mode: 'shared', projects: sharedProjects },
      { name: 'standalone', mode: 'isolated', projects: isolatedProjects },
    ]
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await createDevServer(opts)

    // shared group uses port 10001, then counter becomes 10002
    // isolated group uses 10002 and 10003
    expect(createViteServer).toHaveBeenCalledWith(
      expect.objectContaining({
        server: expect.objectContaining({ hmr: expect.objectContaining({ port: 10002 }) }),
      }),
    )
    expect(createViteServer).toHaveBeenCalledWith(
      expect.objectContaining({
        server: expect.objectContaining({ hmr: expect.objectContaining({ port: 10003 }) }),
      }),
    )
  })

  it('uses valid HMR ports on a custom --port above 3555 (used to exceed 65535)', async () => {
    const opts = makeOptions([makeProject('app1'), makeProject('app2')], { port: 8080 })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await createDevServer(opts)

    const hmrPorts = vi.mocked(createViteServer).mock.calls.map(([config]) => {
      const hmr = config?.server?.hmr
      return typeof hmr === 'object' ? hmr.port : undefined
    })
    expect(hmrPorts).toEqual([getHmrPortBase(8080), getHmrPortBase(8080) + 1])
    for (const port of hmrPorts) expect(port).toBeLessThanOrEqual(65535)
  })
})
