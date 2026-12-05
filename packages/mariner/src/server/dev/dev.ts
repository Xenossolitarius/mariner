import { createServer as createViteServer, type ViteDevServer } from 'vite'
import http from 'node:http'
import path from 'node:path'
import { ServerOptions } from '../server'
import { DEV_SERVER_DEFAULTS } from '.'
import { MarinerProject } from '../..'
import { MARINER_ENV_PREFIX } from '../../constants'
import { resolveVirtualNavigators } from '../plugins/resolve-virtual-navigators'
import { resolveCargo } from '../plugins/resolve-cargo'
import { startHTTPSServer } from './https'
import { SERVER_READY } from '../../cli/messages'
import { createSharedNavServers } from './shared-dev'
import { setupCrossAppHmr } from './hmr-bridge'
import { createSharedDev, type SharedDev } from '../shared/dev-shared'
import { normalizeShared } from '../shared/packages'

export const getServerUrl = (serverOps: ServerOptions) => ({
  hostname: serverOps.commands.hostname || DEV_SERVER_DEFAULTS.hostname,
  port: serverOps.commands.port || DEV_SERVER_DEFAULTS.port,
  secure: serverOps.commands.https,
})

// HMR WebSocket ports: each dev server port gets its own block of 100 (one port per app), so
// servers started on different ports never collide. The blocks wrap around inside 10001–65535:
// a plain 10001 + (port - 3000) * 100 went past 65535 for any --port above 3555 (5173, 8080…)
// and below 1 under 2901, and Vite then failed to start.
const HMR_PORT_START = 10001
const HMR_PORTS_PER_SERVER = 100
const HMR_PORT_BLOCKS = Math.floor((65535 - HMR_PORT_START + 1) / HMR_PORTS_PER_SERVER)

export const getHmrPortBase = (serverPort: number) => {
  const offset = serverPort - DEV_SERVER_DEFAULTS.port
  const block = ((offset % HMR_PORT_BLOCKS) + HMR_PORT_BLOCKS) % HMR_PORT_BLOCKS
  return HMR_PORT_START + block * HMR_PORTS_PER_SERVER
}

export type AppRoute = {
  base: string
  navigator: string
  vite: ViteDevServer
  /** Relative path from Vite root to app directory (only set for shared fleet routes) */
  relativeRoot?: string
}

export const createNavServer = async (
  serverOps: ServerOptions,
  project: MarinerProject,
  index = 0,
  sharedDev?: SharedDev,
): Promise<AppRoute> => {
  const config = project.configFile!.config

  const { port, hostname, secure } = getServerUrl(serverOps)

  const base = `/${project.mariner}`
  const rootBasePath = serverOps.commands.rootBase ? `/${serverOps.commands.rootBase}` : ''
  const fullBase = `${rootBasePath}${base}`

  const navigatorEntry = path.join(project.root, project.navigator!)

  const vite = await createViteServer({
    ...config,
    appType: 'custom',
    base: fullBase,
    mode: serverOps.commands.mode,
    envPrefix: MARINER_ENV_PREFIX,
    configFile: false,
    root: project.root,
    plugins: [
      ...(config.plugins || []),
      ...(sharedDev?.enabled && config.shared ? [sharedDev.plugin([project], normalizeShared(config.shared))] : []),
      resolveVirtualNavigators(base, serverOps),
      resolveCargo({ projects: [project] }),
    ],
    optimizeDeps: { entries: [navigatorEntry] },
    server: {
      middlewareMode: true,
      origin: `${secure ? 'https' : 'http'}://${hostname}:${port}`,
      hmr: { port: index, protocol: secure ? 'wss' : 'ws' },
    },
  })

  return { base: fullBase, navigator: project.navigator!, vite }
}

export const createHandler = (routes: AppRoute[], debug?: boolean, sharedDev?: SharedDev): http.RequestListener => {
  // Collect shared Vite instances for fleet-level routing (/@vite/, /node_modules/, etc.)
  const fleetVites = new Map<string, ViteDevServer>()
  for (const route of routes) {
    if (route.relativeRoot !== undefined) {
      // Extract fleet base (everything before the app name in route.base)
      const fleetBase = route.base.slice(0, route.base.lastIndexOf('/'))
      if (fleetBase) fleetVites.set(fleetBase, route.vite)
    }
  }

  return (req, res) => {
    // CORS
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', '*')
    res.setHeader('Access-Control-Allow-Headers', '*')
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end()
      return
    }

    const url = req.url || '/'

    // Shared dependencies: one URL for every app
    if (sharedDev?.enabled && sharedDev.matches(url)) {
      sharedDev.handle(req, res).catch(() => res.headersSent || res.writeHead(500).end())
      return
    }

    // Match request to an app route
    const route = routes.find((r) => url.startsWith(r.base))

    if (route) {
      if (route.relativeRoot !== undefined) {
        // Shared fleet: rewrite /{fleet}/{appname}/... → /{fleet}/{relativeRoot}/...
        const fleetBase = route.base.slice(0, route.base.lastIndexOf('/'))
        const stripped = url.slice(route.base.length) || '/'
        if (stripped === '/navigator.js') {
          req.url = `${fleetBase}/${route.relativeRoot}/${route.navigator}`
        } else {
          req.url = `${fleetBase}/${route.relativeRoot}${stripped}`
        }
      } else {
        // Isolated: strip base path as before
        req.url = url.slice(route.base.length) || '/'
        if (req.url === '/navigator.js') {
          req.url = `/${route.navigator}`
        }
      }

      debug && console.log(`${route.base}, ${req.url}`)
      route.vite.middlewares(req, res)
      return
    }

    // No app route matched — check if this is a fleet-level request (/@vite/, /node_modules/, etc.)
    for (const [fleetBase, vite] of fleetVites) {
      if (url.startsWith(fleetBase)) {
        vite.middlewares(req, res)
        return
      }
    }

    res.writeHead(404).end()
  }
}

export const createDevServer = async (options: ServerOptions) => {
  const routes: AppRoute[] = []
  let hmrPortCounter = getHmrPortBase(getServerUrl(options).port)

  // Dependencies apps share by URL: development builds served from /{rootBase}/_shared/
  const sharedDev = createSharedDev({
    projects: options.projects,
    rootBase: options.commands.rootBase,
    mode: options.commands.mode,
    cacheDir: path.join(process.cwd(), 'node_modules', '.mariner', 'shared'),
  })

  if (options.fleetGroups) {
    for (const group of options.fleetGroups) {
      if (group.mode === 'shared') {
        const sharedRoutes = await createSharedNavServers(options, group, hmrPortCounter, sharedDev)
        routes.push(...sharedRoutes)
        hmrPortCounter++ // one HMR port for the shared Vite instance
      } else {
        for (const project of group.projects) {
          routes.push(await createNavServer(options, project, hmrPortCounter++, sharedDev))
        }
      }
    }
  } else {
    // Backward compat: no fleet groups, all isolated
    const isolatedRoutes = await Promise.all(
      options.projects.map((project, index) => createNavServer(options, project, hmrPortCounter + index, sharedDev)),
    )
    routes.push(...isolatedRoutes)
  }

  // Cross-app HMR: when a navigator changes in one Vite server, reload all other apps
  setupCrossAppHmr(routes, options.projects)

  // A shared package a page loaded was rebuilt (an app imported a new part of it): reload pages
  sharedDev.setReload(() => {
    for (const vite of new Set(routes.map((route) => route.vite))) vite.ws.send({ type: 'full-reload' })
  })
  if (sharedDev.enabled) void sharedDev.warm()

  const { port, hostname, secure } = getServerUrl(options)
  const handler = createHandler(routes, options.commands.debug, sharedDev)

  const printReady = (protocol: string) => {
    console.log(
      SERVER_READY(
        `${protocol}://${hostname}:${port}`,
        routes.map((r) => r.base),
      ),
    )
  }

  if (secure) {
    await startHTTPSServer(handler, { port, hostname, secure })
    printReady('https')
  } else {
    http.createServer(handler).listen(port, hostname, () => printReady('http'))
  }
}
