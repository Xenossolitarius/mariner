import http from 'node:http'
import type https from 'node:https'
import path from 'node:path'
import { createServer as createViteServer, type ViteDevServer } from 'vite'
import { MARINER_ENV_PREFIX } from '../../constants'
import type { MarinerProject } from '../../setup'
import { loadMarinerConfigFile } from '../../setup/utils'
import { resolveCargo } from '../plugins/resolve-cargo'
import { resolveVirtualNavigators } from '../plugins/resolve-virtual-navigators'
import { type DevServerOptions, groupsOf, navigatorNames } from '../options'
import { createSharedDev, type SharedDev } from '../shared/dev-shared'
import { normalizeShared } from '../shared/packages'
import { handleCors, listen } from '../utils/http'
import { urlBase } from '../utils/paths'
import { DEV_SERVER_DEFAULTS, getHmrPortBase } from './defaults'
import { type DevEventListener, SERVER_SOURCE, SHARED_SOURCE } from './events'
import { createFleetNavServers } from './fleet'
import { setupCrossAppHmr } from './hmr-bridge'
import { startHTTPSServer } from './https'
import { type DevApp, renderDevIndex } from './index-page'
import { createDevLogger } from './logger'

export type { DevApp } from './index-page'

export const getServerUrl = (options: DevServerOptions) => ({
  hostname: options.hostname || DEV_SERVER_DEFAULTS.hostname,
  port: options.port || DEV_SERVER_DEFAULTS.port,
  secure: !!options.https,
})

export type AppRoute = {
  /** The app's name */
  name: string
  /** A shared fleet's app: the fleet's name */
  fleet?: string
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
  const emit = options.onEvent

  const vite = await createViteServer({
    ...config,
    appType: 'custom',
    base,
    mode: options.env.mode,
    envPrefix: MARINER_ENV_PREFIX,
    configFile: false,
    // Every line labeled with the app, never a cleared screen: other apps' lines are on it too
    clearScreen: false,
    customLogger: emit && createDevLogger(project.mariner!, emit, config.logLevel),
    root: project.root,
    plugins: [
      ...(config.plugins ?? []),
      ...(sharedDev?.enabled && config.shared ? [sharedDev.plugin([project], normalizeShared(config.shared))] : []),
      resolveVirtualNavigators({ navigators: navigatorNames(options), rootBase: options.rootBase }),
      resolveCargo({
        projects: [project],
        onRun: emit && (({ app, ms, error }) => emit({ type: 'cargo', source: app, ms, error })),
      }),
    ],
    optimizeDeps: { entries: [path.join(project.root, project.navigator!)] },
    server: {
      middlewareMode: true,
      origin: `${secure ? 'https' : 'http'}://${hostname}:${port}`,
      hmr: { port: hmrPort, protocol: secure ? 'wss' : 'ws' },
    },
  })

  return { name: project.mariner!, base, navigator: project.navigator!, vite, viteBase: '' }
}

/** The URL is the base itself or below it (`/app1` takes `/app1/x`, not `/app10/x`) */
const isUnder = (url: string, base: string) => url === base || url.startsWith(`${base}/`)

export type HandlerOptions = {
  /** Shared dependencies, served from `/{rootBase}/_shared/` */
  sharedDev?: SharedDev
  /** The dev index page: answered for GET and HEAD at these paths (`/`, or `/{rootBase}/` and `/{rootBase}`) */
  index?: { paths: string[]; render: () => string }
  /** Where `request` events go, while `requestLog()` is true */
  onEvent?: DevEventListener
  requestLog?: () => boolean
}

/** Routes each request to the Vite server of its app, the shared dependency builds or the index page */
export const createHandler = (routes: AppRoute[], options: HandlerOptions = {}): http.RequestListener => {
  const { sharedDev, index, onEvent, requestLog } = options
  // Requests a shared fleet's Vite makes below its own mount (/@vite/, /node_modules/, app files, …)
  const fleetVites = new Map<string, { name: string; vite: ViteDevServer }>()
  for (const route of routes) {
    if (route.fleetBase) fleetVites.set(route.fleetBase, { name: route.fleet ?? route.fleetBase, vite: route.vite })
  }

  return (req, res) => {
    if (handleCors(req, res)) return

    const url = req.url || '/'
    // The request log: one event once the response is done, naming who answered it
    const answeredBy = (source: string) => {
      if (!onEvent || !requestLog?.()) return
      const started = performance.now()
      const method = req.method ?? 'GET'
      res.once('close', () => {
        const target = req.url !== url ? req.url : undefined
        const ms = Math.round(performance.now() - started)
        onEvent({ type: 'request', source, method, url, target, status: res.statusCode, ms })
      })
    }

    // Shared dependencies: one URL for every app
    if (sharedDev?.enabled && sharedDev.matches(url)) {
      answeredBy(SHARED_SOURCE)
      sharedDev.handle(req, res).catch(() => res.headersSent || res.writeHead(500).end())
      return
    }

    const route = routes.find((r) => isUnder(url, r.base))
    if (route) {
      const rest = url.slice(route.base.length) || '/'
      req.url = route.viteBase + (rest === '/navigator.js' ? `/${route.navigator}` : rest)
      answeredBy(route.name)
      route.vite.middlewares(req, res)
      return
    }

    for (const [fleetBase, fleet] of fleetVites) {
      if (isUnder(url, fleetBase)) {
        answeredBy(fleet.name)
        fleet.vite.middlewares(req, res)
        return
      }
    }

    answeredBy(SERVER_SOURCE)
    if (index && index.paths.includes(url.split('?')[0]) && (req.method === 'GET' || req.method === 'HEAD')) {
      res
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' })
        .end(req.method === 'HEAD' ? undefined : index.render())
      return
    }

    res.writeHead(404).end()
  }
}

/** The apps the routes serve, in order */
const appsOf = (routes: AppRoute[]): DevApp[] =>
  routes.map((route) => ({
    name: route.name,
    base: route.base,
    navigator: `${route.base}/navigator.js`,
    ...(route.fleetBase ? { fleet: route.fleet } : {}),
  }))

/** The Vite servers of one start (or restart) of the dev server, and the shared dependency builds */
type Session = { routes: AppRoute[]; sharedDev: SharedDev }

const closeSession = async (session: Session) => {
  await Promise.all([...new Set(session.routes.map((route) => route.vite))].map((vite) => vite.close()))
}

/** Creates the Vite servers of the selected apps; when one fails, closes the others (their HMR ports are free again) */
const startSession = async (options: DevServerOptions): Promise<Session> => {
  const { port } = getServerUrl(options)
  const emit = options.onEvent

  // Dependencies apps share by URL: development builds served from /{rootBase}/_shared/
  const sharedDev = createSharedDev({
    projects: options.projects,
    rootBase: options.rootBase,
    mode: options.env.mode,
    cacheDir: path.join(process.cwd(), 'node_modules', '.mariner', 'shared'),
    onEvent: emit && ((event) => emit({ ...event, source: SHARED_SOURCE })),
    // A package build reports only its warnings, as `vite build` with `logLevel: 'warn'`
    logger: emit && createDevLogger(SHARED_SOURCE, emit, 'warn'),
  })

  // Each isolated app and each shared fleet gets its own HMR port
  let hmrPort = getHmrPortBase(port)
  const pending = groupsOf(options).flatMap((group) =>
    group.mode === 'shared'
      ? [createFleetNavServers(options, group, hmrPort++, sharedDev)]
      : group.projects.map((project) => createNavServer(options, project, hmrPort++, sharedDev).then((r) => [r])),
  )
  const settled = await Promise.allSettled(pending)
  const routes = settled.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
  const failure = settled.find((result) => result.status === 'rejected')
  if (failure) {
    await closeSession({ routes, sharedDev })
    throw failure.reason
  }

  // Cross-app HMR: when a navigator changes in one Vite server, reload all other apps
  setupCrossAppHmr(routes, options.projects, emit)

  // A shared package a page loaded was rebuilt (an app imported a new part of it): reload pages
  sharedDev.setReload(() => {
    for (const vite of new Set(routes.map((route) => route.vite))) vite.ws.send({ type: 'full-reload' })
  })
  if (sharedDev.enabled) void sharedDev.warm()

  return { routes, sharedDev }
}

/** The selection with every app's `mariner.config` loaded again; throws, naming the app, when one fails */
const reloadConfigs = async (options: DevServerOptions): Promise<DevServerOptions> => {
  const reloaded = new Map<string, MarinerProject>()
  await Promise.all(
    options.projects.map(async (project) => {
      let configFile
      try {
        configFile = await loadMarinerConfigFile(options.env, project.root, 'silent')
      } catch (error) {
        throw new Error(`${project.mariner}: ${(error as Error).message}`, { cause: error })
      }
      if (!configFile) throw new Error(`${project.mariner}: no mariner.config in ${project.root}`)
      reloaded.set(project.root, { ...project, configFile })
    }),
  )
  const current = (project: MarinerProject) => reloaded.get(project.root) ?? project
  return {
    ...options,
    projects: options.projects.map(current),
    fleetGroups: options.fleetGroups?.map((group) => ({ ...group, projects: group.projects.map(current) })),
  }
}

/** The running dev server, for the CLI to show and control */
export type DevServer = {
  /** `http://localhost:3000` */
  url: string
  /** The dev index page, `{url}/{rootBase}/`: the apps and their navigator URLs */
  indexUrl: string
  /** The apps' URL prefixes */
  bases: string[]
  /** The apps, with their navigator URLs and modes */
  apps: DevApp[]
  /** The shared packages served, as `name@line` (`vue@3`); the list grows as apps import more */
  sharedPackages: () => string[]
  /** Whether requests are reported as `request` events */
  readonly requestLog: boolean
  setRequestLog: (on: boolean) => void
  /**
   * Creates every Vite server again, with each app's `mariner.config` loaded again (plugins, `shared`,
   * Vite options). Requests wait for it. A config that does not load leaves the running servers as they
   * are; servers that do not start are replaced by ones with the previous configs. Rejects with the error
   */
  restart: () => Promise<void>
  /** Closes every Vite server and the HTTP server */
  close: () => Promise<void>
}

/**
 * `sail dev`: a Vite server per isolated app and per shared fleet behind one HTTP(S) server.
 * Resolves once it listens, with its URLs, its apps and the controls the CLI's shortcuts use.
 */
export const createDevServer = async (options: DevServerOptions): Promise<DevServer> => {
  const { port, hostname, secure } = getServerUrl(options)
  const url = `${secure ? 'https' : 'http'}://${hostname}:${port}`
  const root = urlBase(options.rootBase)
  const indexPaths = root ? [`${root}/`, root] : ['/']

  let requestLog = !!options.requestLog
  let current = options
  let session = await startSession(current)

  const handlerOf = ({ routes, sharedDev }: Session) =>
    createHandler(routes, {
      sharedDev,
      onEvent: options.onEvent,
      requestLog: () => requestLog,
      index: {
        paths: indexPaths,
        render: () => renderDevIndex({ url, apps: appsOf(routes), shared: sharedDev.packages() }),
      },
    })
  let handler = handlerOf(session)

  // While the Vite servers restart, requests wait for the new ones
  let restarting: Promise<void> | null = null
  const listener: http.RequestListener = (req, res) => {
    if (!restarting) return handler(req, res)
    const run = () => handler(req, res)
    void restarting.then(run, run)
  }

  let server: http.Server | https.Server
  if (secure) {
    server = await startHTTPSServer(listener, { port, hostname })
  } else {
    server = http.createServer(listener)
    await listen(server, port, hostname)
  }

  const restart = () => {
    restarting ??= (async () => {
      const next = await reloadConfigs(current)
      await closeSession(session)
      try {
        session = await startSession(next)
        current = next
      } catch (error) {
        session = await startSession(current)
        throw error
      } finally {
        handler = handlerOf(session)
      }
    })().finally(() => {
      restarting = null
    })
    return restarting
  }

  return {
    url,
    indexUrl: `${url}${root}/`,
    bases: session.routes.map((route) => route.base),
    get apps() {
      return appsOf(session.routes)
    },
    sharedPackages: () => session.sharedDev.packages(),
    get requestLog() {
      return requestLog
    },
    setRequestLog: (on) => {
      requestLog = on
    },
    restart,
    close: async () => {
      await restarting?.catch(() => {})
      await closeSession(session)
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
  }
}
