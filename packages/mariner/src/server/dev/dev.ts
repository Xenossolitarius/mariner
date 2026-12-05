import http from 'node:http'
import path from 'node:path'
import { createServer as createViteServer, type ViteDevServer } from 'vite'
import { MARINER_ENV_PREFIX } from '../../constants'
import type { MarinerProject } from '../../setup'
import { resolveCargo } from '../plugins/resolve-cargo'
import { resolveVirtualNavigators } from '../plugins/resolve-virtual-navigators'
import { type DevServerOptions, groupsOf, navigatorNames } from '../options'
import { createSharedDev, type SharedDev } from '../shared/dev-shared'
import { normalizeShared } from '../shared/packages'
import { handleCors, listen } from '../utils/http'
import { urlBase } from '../utils/paths'
import { DEV_SERVER_DEFAULTS } from './defaults'
import { createFleetNavServers } from './fleet'
import { setupCrossAppHmr } from './hmr-bridge'
import { startHTTPSServer } from './https'

export const getServerUrl = (options: DevServerOptions) => ({
  hostname: options.hostname || DEV_SERVER_DEFAULTS.hostname,
  port: options.port || DEV_SERVER_DEFAULTS.port,
  secure: !!options.https,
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
  /** The app's URL prefix, the same in every dev mode and in a build: `/{rootBase}/{app}` */
  base: string
  /** `navigator.ts` or `navigator.js`: what `{base}/navigator.js` serves */
  navigator: string
  vite: ViteDevServer
  /** Prefix of the app's files on its Vite server: `''` for an isolated app's own server, which takes them unprefixed */
  viteBase: string
  /** Shared fleet apps: where the fleet's Vite server is mounted, for its own requests (`/@vite/client`, …) */
  fleetBase?: string
}

/** The Vite dev server of one isolated app, at `/{rootBase}/{app}/` */
export const createNavServer = async (
  options: DevServerOptions,
  project: MarinerProject,
  hmrPort = 0,
  sharedDev?: SharedDev,
): Promise<AppRoute> => {
  const config = project.configFile!.config
  const { port, hostname, secure } = getServerUrl(options)
  const base = `${urlBase(options.rootBase)}/${project.mariner}`

  const vite = await createViteServer({
    ...config,
    appType: 'custom',
    base,
    mode: options.env.mode,
    envPrefix: MARINER_ENV_PREFIX,
    configFile: false,
    root: project.root,
    plugins: [
      ...(config.plugins ?? []),
      ...(sharedDev?.enabled && config.shared ? [sharedDev.plugin([project], normalizeShared(config.shared))] : []),
      resolveVirtualNavigators({ navigators: navigatorNames(options), rootBase: options.rootBase }),
      resolveCargo({ projects: [project] }),
    ],
    optimizeDeps: { entries: [path.join(project.root, project.navigator!)] },
    server: {
      middlewareMode: true,
      origin: `${secure ? 'https' : 'http'}://${hostname}:${port}`,
      hmr: { port: hmrPort, protocol: secure ? 'wss' : 'ws' },
    },
  })

  return { base, navigator: project.navigator!, vite, viteBase: '' }
}

/** The URL is the base itself or below it (`/app1` takes `/app1/x`, not `/app10/x`) */
const isUnder = (url: string, base: string) => url === base || url.startsWith(`${base}/`)

/** Routes each request to the Vite server of its app, or to the shared dependency builds */
export const createHandler = (routes: AppRoute[], debug?: boolean, sharedDev?: SharedDev): http.RequestListener => {
  // Requests a shared fleet's Vite makes below its own mount (/@vite/, /node_modules/, app files, …)
  const fleetVites = new Map<string, ViteDevServer>()
  for (const route of routes) {
    if (route.fleetBase) fleetVites.set(route.fleetBase, route.vite)
  }

  return (req, res) => {
    if (handleCors(req, res)) return

    const url = req.url || '/'

    // Shared dependencies: one URL for every app
    if (sharedDev?.enabled && sharedDev.matches(url)) {
      sharedDev.handle(req, res).catch(() => res.headersSent || res.writeHead(500).end())
      return
    }

    const route = routes.find((r) => isUnder(url, r.base))
    if (route) {
      const rest = url.slice(route.base.length) || '/'
      req.url = route.viteBase + (rest === '/navigator.js' ? `/${route.navigator}` : rest)

      if (debug) console.log(`${route.base}, ${req.url}`)
      route.vite.middlewares(req, res)
      return
    }

    for (const [fleetBase, vite] of fleetVites) {
      if (isUnder(url, fleetBase)) {
        vite.middlewares(req, res)
        return
      }
    }

    res.writeHead(404).end()
  }
}

/**
 * `sail dev`: a Vite server per isolated app and per shared fleet behind one HTTP(S) server.
 * Resolves once it listens, with its URL and the app bases.
 */
export const createDevServer = async (options: DevServerOptions) => {
  const { port, hostname, secure } = getServerUrl(options)

  // Dependencies apps share by URL: development builds served from /{rootBase}/_shared/
  const sharedDev = createSharedDev({
    projects: options.projects,
    rootBase: options.rootBase,
    mode: options.env.mode,
    cacheDir: path.join(process.cwd(), 'node_modules', '.mariner', 'shared'),
  })

  // Each isolated app and each shared fleet gets its own HMR port
  let hmrPort = getHmrPortBase(port)
  const pending = groupsOf(options).flatMap((group) =>
    group.mode === 'shared'
      ? [createFleetNavServers(options, group, hmrPort++, sharedDev)]
      : group.projects.map((project) => createNavServer(options, project, hmrPort++, sharedDev).then((r) => [r])),
  )
  const routes = (await Promise.all(pending)).flat()

  // Cross-app HMR: when a navigator changes in one Vite server, reload all other apps
  setupCrossAppHmr(routes, options.projects)

  // A shared package a page loaded was rebuilt (an app imported a new part of it): reload pages
  sharedDev.setReload(() => {
    for (const vite of new Set(routes.map((route) => route.vite))) vite.ws.send({ type: 'full-reload' })
  })
  if (sharedDev.enabled) void sharedDev.warm()

  const handler = createHandler(routes, options.debug, sharedDev)
  if (secure) {
    await startHTTPSServer(handler, { port, hostname })
  } else {
    await listen(http.createServer(handler), port, hostname)
  }

  return { url: `${secure ? 'https' : 'http'}://${hostname}:${port}`, bases: routes.map((route) => route.base) }
}
