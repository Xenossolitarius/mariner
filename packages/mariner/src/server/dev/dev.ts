import fs from 'node:fs'
import http from 'node:http'
import type https from 'node:https'
import path from 'node:path'
import { createServer as createViteServer, type ViteDevServer } from 'vite'
import { FILES, MARINER_DIR, MARINER_ENV_PREFIX, PREVIEW_DIR } from '../../constants'
import type { MarinerProject } from '../../setup'
import { loadMarinerConfigFile } from '../../setup/utils'
import { exportsNavigator } from '../generate-types/combine'
import { readIslandRuntime } from '../island'
import { resolveCargo, type ResolveCargoApi } from '../plugins/resolve-cargo'
import { resolveVirtualNavigators } from '../plugins/resolve-virtual-navigators'
import { type AppSelection, type DevServerOptions, groupsOf, navigatorNames } from '../options'
import { createPreviewHandler, type PreviewHandler } from '../preview/handler'
import { readOverlay, readPreviewPanel } from '../preview/panel-file'
import { previewBase } from '../preview/routes'
import { hostTemplateFile } from '../preview/template'
import { createSharedDev, type SharedDev } from '../shared/dev-shared'
import { compatibilityLine, findInstalledPackage, normalizeShared } from '../shared/packages'
import { LIGHTHOUSE_PACKAGE } from '../../lighthouse/exports'
import { handleCors, listen } from '../utils/http'
import { urlBase } from '../utils/paths'
import { marinerPackage } from '../../utils/package-root'
import { DEV_SERVER_DEFAULTS, getHmrPortBase } from './defaults'
import {
  createDevClientScript,
  devClientPath,
  devLighthousePath,
  refreshRuntimes,
  usesReactRefresh,
} from './dev-client'
import { type DevEventListener, SERVER_SOURCE, SHARED_SOURCE } from './events'
import { createFleetNavServers } from './fleet'
import { setupCrossAppHmr } from './hmr-bridge'
import { startHTTPSServer } from './https'
import { type DevApp, renderDevIndex } from './index-page'
import { createDevLogger } from './logger'
import { devOrigin } from './origin'
import { resolveSource } from './sources'
import { createTypesWatch, type TypesRun } from './types-watch'

export type { DevApp } from './index-page'

/**
 * Where the dev server listens (`hostname`, `port`, `secure`) and the `origin` browsers reach it at, which
 * every dev URL is built on (`--origin`, else the hostname; `0.0.0.0`/`::` give the network address)
 */
export const getServerUrl = (options: DevServerOptions) => {
  const hostname = options.hostname || DEV_SERVER_DEFAULTS.hostname
  const port = options.port || DEV_SERVER_DEFAULTS.port
  const secure = !!options.https
  return { hostname, port, secure, origin: devOrigin({ hostname, port, secure, origin: options.origin }) }
}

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
  /** Its Vite server runs React Fast Refresh (`@vitejs/plugin-react`): `importmap.js` installs the preamble */
  reactRefresh?: boolean
  /** The cargo plugin of its Vite server: the app's last cargo run, for the preview panel */
  cargo?: ResolveCargoApi
}

/** The Vite dev server of one isolated app, at `/{rootBase}/{app}/` */
export const createNavServer = async (
  options: DevServerOptions,
  project: MarinerProject,
  hmrPort = 0,
  sharedDev?: SharedDev,
): Promise<AppRoute> => {
  const config = project.configFile!.config
  const { origin, secure } = getServerUrl(options)
  const base = `${urlBase(options.rootBase)}/${project.mariner}`
  const emit = options.onEvent
  const cargo = resolveCargo({
    projects: [project],
    onRun: emit && (({ app, ms, error }) => emit({ type: 'cargo', source: app, ms, error })),
  })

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
      // Shared dependencies, and Lighthouse's core (shared by every app without listing it)
      ...(sharedDev ? [sharedDev.plugin([project], normalizeShared(config.shared))] : []),
      resolveVirtualNavigators({ navigators: navigatorNames(options), rootBase: options.rootBase }),
      cargo,
    ],
    optimizeDeps: { entries: [path.join(project.root, project.navigator!)] },
    server: {
      middlewareMode: true,
      origin,
      hmr: { port: hmrPort, protocol: secure ? 'wss' : 'ws' },
    },
  })

  return {
    name: project.mariner!,
    base,
    navigator: project.navigator!,
    vite,
    viteBase: '',
    reactRefresh: usesReactRefresh(vite.config?.plugins),
    cargo: cargo.api,
  }
}

/** The URL is the base itself or below it (`/app1` takes `/app1/x`, not `/app10/x`) */
const isUnder = (url: string, base: string) => url === base || url.startsWith(`${base}/`)

export type HandlerOptions = {
  /** Shared dependencies, served from `/{rootBase}/_shared/` */
  sharedDev?: SharedDev
  /** The dev index page: answered for GET and HEAD at these paths (`/`, or `/{rootBase}/` and `/{rootBase}`) */
  index?: { paths: string[]; render: () => string }
  /**
   * The `<mariner-island>` runtime: answered for GET and HEAD at `path` (`/{rootBase}/mariner-island.js`, a
   * file name no app route takes), `no-cache`, CORS like everything else; 404 when `read` fails
   */
  island?: { path: string; read: () => Promise<Buffer | string> }
  /** The dev overlay's module (`/{rootBase}/mariner-overlay.js`), served as the island runtime is */
  overlay?: { path: string; read: () => Promise<Buffer | string> }
  /**
   * `importmap.js`, the dev import map and client: answered for GET and HEAD at `path`
   * (`/{rootBase}/importmap.js`, a file name no app route takes), `no-cache`
   */
  devClient?: { path: string; render: () => string }
  /**
   * The release choice the island runtime asks for on a page without an import map (`/{rootBase}/_mariner/choice`):
   * dev has no releases, so every app loads its navigator.js. `no-store`
   */
  choice?: { path: string }
  /**
   * The preview pages (`/{rootBase}/_preview/…`): asked after the apps and the fleet mounts, so an app
   * named `_preview` keeps its URLs (and hides the previews)
   */
  preview?: Pick<PreviewHandler, 'handle'>
  /** Where `request` events go, while `requestLog()` is true */
  onEvent?: DevEventListener
  requestLog?: () => boolean
}

/** The release choice in dev: no releases, every app on its navigator.js */
const DEV_CHOICE = JSON.stringify({ version: 1, entries: {}, releases: {} })

/** Routes each request to the Vite server of its app, the shared dependency builds or the index page */
export const createHandler = (routes: AppRoute[], options: HandlerOptions = {}): http.RequestListener => {
  const { sharedDev, index, island, overlay, devClient, choice, preview, onEvent, requestLog } = options
  // mariner-fe's own browser modules: before the apps, though none can take their URLs (app names have no dots)
  const builtFiles = [island, overlay].filter((file) => file !== undefined)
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
    if (sharedDev?.matches(url)) {
      answeredBy(SHARED_SOURCE)
      sharedDev.handle(req, res).catch(() => res.headersSent || res.writeHead(500).end())
      return
    }

    // The island runtime and the dev overlay
    const built = builtFiles.find((file) => url.split('?')[0] === file.path)
    if (built && (req.method === 'GET' || req.method === 'HEAD')) {
      answeredBy(SERVER_SOURCE)
      built.read().then(
        (code) =>
          res
            .writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' })
            .end(req.method === 'HEAD' ? undefined : code),
        () =>
          res
            .writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
            .end(`${path.basename(built.path)} is not built: build mariner-fe (pnpm build in packages/mariner)\n`),
      )
      return
    }

    // The dev import map and client: before the apps too, and no app takes it either
    if (devClient && url.split('?')[0] === devClient.path && (req.method === 'GET' || req.method === 'HEAD')) {
      answeredBy(SERVER_SOURCE)
      res
        .writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' })
        .end(req.method === 'HEAD' ? undefined : devClient.render())
      return
    }

    if (choice && url.split('?')[0] === choice.path && (req.method === 'GET' || req.method === 'HEAD')) {
      answeredBy(SERVER_SOURCE)
      res
        .writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        .end(req.method === 'HEAD' ? undefined : DEV_CHOICE)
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

    if (preview?.handle(req, res)) return

    res.writeHead(404).end()
  }
}

/**
 * Whether a module's source exports `navigator`, following its `export * from './…'` re-exports. Only a
 * definite no is false: a file it cannot read, a package it re-exports or a chain too deep may have one
 */
const sourceExportsNavigator = (file: string, seen = new Set<string>()): boolean => {
  if (seen.has(file)) return false
  if (seen.size > 8) return true
  seen.add(file)
  let source: string
  try {
    source = fs.readFileSync(file, 'utf8')
  } catch {
    return true
  }
  if (exportsNavigator(source)) return true
  return [...source.matchAll(/\bexport\s*\*\s*from\s*['"]([^'"]+)['"]/g)].some(([, specifier]) => {
    if (!specifier.startsWith('.')) return true
    const resolved = resolveSource(file, specifier)
    return resolved ? sourceExportsNavigator(resolved, seen) : true
  })
}

/**
 * Whether an app's navigator module has a navigator to mount: its source exports `navigator` (itself, or
 * a module it re-exports with `export * from`). An app without one (shared code only, as the playground's
 * `shared`) is left out of the preview page of every app
 */
export const mountsNavigator = (project: Pick<MarinerProject, 'root' | 'navigator'>) =>
  !!project.navigator && sourceExportsNavigator(path.join(project.root, project.navigator))

/** Each running app's version, from its package.json (the dev overlay shows it) */
const appVersions = (options: DevServerOptions) =>
  Object.fromEntries(
    options.projects.flatMap((project) =>
      typeof project.packageJson?.version === 'string' ? [[project.mariner!, project.packageJson.version]] : [],
    ),
  )

/**
 * Lighthouse's core as the apps' facades import it, relative to `/{rootBase}/`: the line of the mariner-fe each
 * app installs (the running one's when none does)
 */
const lighthousePath = (options: DevServerOptions) =>
  devLighthousePath(
    options.projects.flatMap((project) => {
      const installed = findInstalledPackage(LIGHTHOUSE_PACKAGE, project.root)
      return installed ? [compatibilityLine(installed.version)] : []
    }),
    compatibilityLine(marinerPackage().json.version),
  )

/** The apps the routes serve, in order */
const appsOf = (routes: AppRoute[]): DevApp[] =>
  routes.map((route) => ({
    name: route.name,
    base: route.base,
    navigator: `${route.base}/navigator.js`,
    ...(route.fleetBase ? { fleet: route.fleet } : {}),
  }))

/** The TypeScript apps of a selection: the ones running, or (`all`) every one in the workspace */
const typeScriptApps = (options: DevServerOptions, all = false) =>
  (all ? options.setup.projects : options.projects).filter((project) => !project.isJs && project.navigator)

/**
 * Generates the apps' declarations on a worker (type generation loads only now) into `.mariner/mariner.d.ts`,
 * keeping the blocks of every other TypeScript app in the workspace; the workers' lines are dropped
 */
const generateKeeping = async (options: DevServerOptions, apps: string[]) => {
  const { createTypeGeneratorServer } = await import('../generate-types')
  const keep = [...new Set([...typeScriptApps(options, true), ...typeScriptApps(options)].map((p) => p.mariner!))]
  return createTypeGeneratorServer({
    setup: options.setup,
    projects: typeScriptApps(options).filter((project) => apps.includes(project.mariner!)),
    env: options.env,
    rootBase: options.rootBase,
    keep,
    onEvent: () => {},
  })
}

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
  void sharedDev.warm()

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
  /** `http://localhost:3000`: the origin every dev URL is built on (`--origin`, or the network address for `0.0.0.0`) */
  url: string
  /** The dev index page, `{url}/{rootBase}/`: the apps and their navigator URLs */
  indexUrl: string
  /** The preview page of every app, `{url}/{rootBase}/_preview` (one app: `/_preview/{app}`) */
  previewUrl: string
  /** The apps' URL prefixes (after a restart, the apps it runs then) */
  readonly bases: string[]
  /** The apps, with their navigator URLs and modes (after a restart, the apps it runs then) */
  readonly apps: DevApp[]
  /** The shared packages served, as `name@line` (`vue@3`); the list grows as apps import more */
  sharedPackages: () => string[]
  /** Whether requests are reported as `request` events */
  readonly requestLog: boolean
  setRequestLog: (on: boolean) => void
  /**
   * Creates every Vite server again, on the same HTTP server and port. Without a selection, each app's
   * `mariner.config` is loaded again (plugins, `shared`, Vite options); with one (the apps discovered and
   * selected again, their configs loaded: added or removed apps, a changed `fleet.config.json`), its
   * apps and fleet groups run from now on, with new routes. Requests wait for it. A config that does not
   * load leaves the running servers as they are; servers that do not start are replaced by the previous
   * ones. Rejects with the error
   */
  restart: (selection?: AppSelection) => Promise<void>
  /**
   * `t`: generates the types of these apps (default every TypeScript app running) into `.mariner/mariner.d.ts`,
   * keeping the other apps', after the generation running (the dev server generates an app's types when its
   * files change, with `types`); reported as a `types` event too
   */
  generateTypes: (apps?: string[]) => Promise<TypesRun>
  /** Closes every Vite server and the HTTP server */
  close: () => Promise<void>
}

/**
 * `sail dev`: a Vite server per isolated app and per shared fleet behind one HTTP(S) server.
 * Resolves once it listens, with its URLs, its apps and the controls the CLI's shortcuts use.
 */
export const createDevServer = async (options: DevServerOptions): Promise<DevServer> => {
  const { port, hostname, secure, origin: url } = getServerUrl(options)
  const root = urlBase(options.rootBase)
  const indexPaths = root ? [`${root}/`, root] : ['/']
  const islandPath = `${root}/${FILES.island}`
  const clientPath = devClientPath(root)

  let requestLog = !!options.requestLog
  let current = options
  let session = await startSession(current)

  // Types follow the TypeScript apps' files: each Vite server's watcher reports the changes (a restart
  // creates new ones), and one generation runs at a time across restarts
  const types = createTypesWatch({
    projects: () => typeScriptApps(current),
    generate: (apps) => generateKeeping(current, apps),
    file: path.join(process.cwd(), FILES.typeDir, FILES.typeFile),
    onEvent: options.onEvent,
  })
  const watchTypes = ({ routes }: Session) => {
    if (!options.types) return
    for (const vite of new Set(routes.map((route) => route.vite))) {
      for (const event of ['change', 'add', 'unlink'] as const) vite.watcher?.on(event, types.changed)
    }
  }
  watchTypes(session)

  // The preview pages: one for every start (their watchers and open event streams outlive a restart)
  const preview = createPreviewHandler({
    root,
    mode: 'dev',
    apps: () => session.routes.map((route) => route.name),
    mounts: (app) => {
      const project = current.projects.find((candidate) => candidate.mariner === app)
      return project ? mountsNavigator(project) : true
    },
    importMap: () => true,
    template: options.previewTemplate ?? hostTemplateFile(),
    readPanel: readPreviewPanel,
    cargo: (app) => {
      const cargo = session.routes.find((route) => route.name === app)?.cargo
      return cargo?.hasCargo(app) ? { cargo: true, run: cargo.lastRun(app) ?? null } : { cargo: false }
    },
    warn: (message) =>
      options.onEvent
        ? options.onEvent({ type: 'log', source: SERVER_SOURCE, level: 'warn', message })
        : console.warn(`[mariner] ${message}`),
  })

  const handlerOf = ({ routes, sharedDev }: Session) => {
    // The core every app's facade imports: mapped as mariner-fe/lighthouse for the host page
    const lighthouse = lighthousePath(current)
    return createHandler(routes, {
      sharedDev,
      onEvent: options.onEvent,
      requestLog: () => requestLog,
      index: {
        paths: indexPaths,
        render: () =>
          renderDevIndex({
            url,
            apps: appsOf(routes),
            shared: sharedDev.packages(),
            island: islandPath,
            devClient: clientPath,
            preview: previewBase(root),
          }),
      },
      island: { path: islandPath, read: readIslandRuntime },
      overlay: { path: `${root}/${FILES.overlay}`, read: readOverlay },
      choice: { path: `${root}/${MARINER_DIR}/choice` },
      devClient: {
        path: clientPath,
        render: () =>
          createDevClientScript({
            apps: routes.map((route) => route.name),
            refresh: refreshRuntimes(routes, root),
            url: `${url}${clientPath}`,
            overlay: { versions: appVersions(current), preview: PREVIEW_DIR },
            island: { version: marinerPackage().json.version },
            lighthouse,
          }),
      },
      preview,
    })
  }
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

  const restart = (selection?: AppSelection) => {
    restarting ??= (async () => {
      const next: DevServerOptions = selection
        ? { ...current, setup: selection.setup, projects: selection.projects, fleetGroups: selection.fleetGroups }
        : await reloadConfigs(current)
      await closeSession(session)
      try {
        session = await startSession(next)
        current = next
      } catch (error) {
        session = await startSession(current)
        throw error
      } finally {
        handler = handlerOf(session)
        types.reset()
        watchTypes(session)
      }
    })().finally(() => {
      restarting = null
    })
    return restarting
  }

  return {
    url,
    indexUrl: `${url}${root}/`,
    previewUrl: `${url}${previewBase(root)}`,
    get bases() {
      return session.routes.map((route) => route.base)
    },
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
    generateTypes: (apps) => types.generate(apps),
    close: async () => {
      await restarting?.catch(() => {})
      await types.close()
      preview.close()
      await closeSession(session)
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
  }
}
