import fs from 'node:fs'
import http from 'node:http'
import type https from 'node:https'
import path from 'node:path'
import { createServer as createViteServer, type ViteDevServer } from 'vite'
import { type CargoMode, cargoConfigProblem, DEFAULT_CARGO_MODE } from '../../config/cargo'
import { withoutSsrFlag } from '../../config/ssr'
import { serverRendered, ssrCachePolicy } from '../../config/ssr-cache'
import { FILES, MARINER_DIR, MARINER_ENV_PREFIX, PREVIEW_DIR } from '../../constants'
import type { MarinerProject } from '../../setup'
import { loadMarinerConfigFile } from '../../setup/utils'
import { hasCargo } from '../cargo'
import { exportsNavigator } from '../generate-types/combine'
import { readIslandRuntime } from '../island'
import { resolveCargo, type ResolveCargoApi } from '../plugins/resolve-cargo'
import { resolveVirtualNavigators } from '../plugins/resolve-virtual-navigators'
import { type AppSelection, type DevServerOptions, groupsOf, navigatorNames } from '../options'
import { createPreviewHandler, type PreviewHandler } from '../preview/handler'
import { type ProxyMode, proxySettings, type SiteRoute } from '../proxy/options'
import { createRenderEndpoint } from '../render/endpoint'
import { type FetchHandler, toNodeListener } from '../serve/node-adapter'
import { originFetch } from '../serve/origin-fetch'
import { lookupRoutes, routeAnswer } from '../serve/route-lookup'
import type { ServeSocket } from '../serve/socket'
import { createUpgradeListener } from '../serve/upgrade'
import { readOverlay, readPreviewPanel } from '../preview/panel-file'
import { previewBase } from '../preview/routes'
import { hostTemplateFile } from '../preview/template'
import { createDevRoutes, type DevRoutes } from '../helm/dev-routes'
import { createDevBeacons } from '../lighthouse/dev-beacons'
import { helmModules } from '../helm/plugin'
import { appAdapters } from '../plugins/app-adapters'
import { vueTypes } from '../plugins/vue-types'
import { createSharedDev, type SharedDev } from '../shared/dev-shared'
import { compatibilityLine, findInstalledPackage, normalizeShared } from '../shared/packages'
import { LIGHTHOUSE_PACKAGE } from '../../lighthouse/exports'
import { handleCors, listen } from '../utils/http'
import { urlBase } from '../utils/paths'
import { marinerPackage } from '../../utils/package-root'
import { DEV_SERVER_DEFAULTS, getHmrPortBase } from './defaults'
import { appDefine } from './define'
import {
  createDevClientScript,
  devClientPath,
  devLighthousePath,
  devHelmPath,
  refreshRuntimes,
  usesReactRefresh,
  usesVue,
} from './dev-client'
import { type DevEventListener, SERVER_SOURCE, SHARED_SOURCE } from './events'
import { createFleetNavServers } from './fleet'
import { answerPrerendered, type PrerenderedAnswer, type PrerenderedFile, prerenderedFile } from './prerendered'
import { createDevRenderer } from './render'
import { setupCrossAppHmr } from './hmr-bridge'
import { startHTTPSServer } from './https'
import { type DevApp, renderDevIndex } from './index-page'
import { createDevLogger } from './logger'
import { devOrigin } from './origin'
import { litReloads } from './lit-reloads'
import { scopedPrefresh } from './prefresh'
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
  /** Its Vite server compiles Vue components (`@vitejs/plugin-vue`): `importmap.js` reaches every Vue copy's updates */
  vue?: boolean
  /** The cargo plugin of its Vite server: the app's last cargo run, for the preview panel */
  cargo?: ResolveCargoApi
}

/** The app renders on the server in the preview pages: its config says `ssr: true` (or `ssr: { cache }`) */
export const rendersInDev = (project: MarinerProject | undefined) => serverRendered(project?.configFile?.config?.ssr)

/**
 * The app's render cache policy (`ssr: { cache }`): what a build's render service keeps its renders by; none for a bad
 * one (the build reports it)
 */
export const devCachePolicy = (project: MarinerProject | undefined) => {
  const config = project?.configFile?.config
  if (!config || !serverRendered(config.ssr)) return undefined
  try {
    return ssrCachePolicy(config)
  } catch {
    return undefined
  }
}

/**
 * How the app gets its cargo, as its build would: its config's `cargo.mode` (else `build`, as `sail build` without
 * `--cargo`; an invalid one too), `null` for an app without a `cargo.ts`, unless it is a `page` app (the page gives it)
 */
export const devCargoMode = (project: MarinerProject | undefined): CargoMode | null => {
  if (!project) return null
  const cargo = project.configFile?.config?.cargo
  const mode = cargoConfigProblem(cargo) ? DEFAULT_CARGO_MODE : (cargo?.mode ?? DEFAULT_CARGO_MODE)
  return mode === 'page' || hasCargo(project.root) ? mode : null
}

/**
 * The cargo modes `sail dev` gives `resolveCargo`: `page` for the apps whose config says so (their `useCargo()` reads
 * the page's embedded cargo, else their sample's run), none for the others (dev runs every other cargo per page load)
 */
export const devCargoModes = (projects: MarinerProject[]) =>
  Object.fromEntries(
    projects.flatMap((project) => (devCargoMode(project) === 'page' ? [[project.mariner!, 'page' as const]] : [])),
  )

/** The Vite dev server of one isolated app, at `/{rootBase}/{app}/` */
export const createNavServer = async (
  options: DevServerOptions,
  project: MarinerProject,
  hmrPort = 0,
  sharedDev?: SharedDev,
  devRoutes?: DevRoutes,
): Promise<AppRoute> => {
  const config = project.configFile!.config
  const { origin, secure } = getServerUrl(options)
  const base = `${urlBase(options.rootBase)}/${project.mariner}`
  const emit = options.onEvent
  // Server rendering in the preview pages: its SSR environment resolves as its server module is built
  const ssr = serverRendered(config.ssr)
  const render = ssr ? await import('./render-plugins') : undefined
  const cargo = resolveCargo({
    projects: [project],
    cargo: devCargoModes([project]),
    onRun: emit && (({ app, ms, error }) => emit({ type: 'cargo', source: app, ms, error })),
    ...(ssr && { rendered: [project.mariner!] }),
  })
  const shared = sharedDev?.plugin([project], normalizeShared(config.shared))

  const vite = await createViteServer({
    // Mariner's `ssr: true` (server rendering's builds) is no Vite option
    ...withoutSsrFlag(config),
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
      // The app's navigators named after it
      appAdapters([project]),
      // Props typed in another file, with TypeScript 7
      vueTypes(),
      // Helm's per-app history modules, from the app's routes as its source declares them now
      ...(devRoutes ? [helmModules([project], devRoutes)] : []),
      // Shared dependencies, and mariner-fe's cores (shared by every app without listing them)
      ...(shared ? [render ? render.browserOnly(shared) : shared] : []),
      resolveVirtualNavigators({ navigators: navigatorNames(options), rootBase: options.rootBase }),
      cargo,
      ...(render ? render.devRenderPlugins([project]) : []),
      // Preact's hot updates with several apps on a page: this server's prefresh on a global of its own
      scopedPrefresh(project.mariner!),
      // Lit's apps: an edit loads the page again (Lit has no hot update)
      litReloads(),
      // The app's `define` in its code, as in a build: no globals of the page
      appDefine(),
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
    vue: usesVue(vite.config?.plugins),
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
  devClient?: { path: string; render: () => string | Promise<string> }
  /**
   * The release choice the island runtime asks for on a page without an import map (`/{rootBase}/_mariner/choice`):
   * dev has no releases, so every app loads its navigator.js. `no-store`
   */
  choice?: { path: string }
  /**
   * The route lookup (`/{rootBase}/_mariner/route?url=/shop/42`): which running apps have a page at a URL, answered as
   * `sail serve` answers it (`serve/route-lookup.ts`), without releases
   */
  route?: { path: string; answer: (query: URLSearchParams) => Promise<{ status: number; body: string }> }
  /**
   * The files `sail build --prerender` writes (`/{rootBase}/{app}/prerendered/{name}.html`, `.json`; server rendering,
   * experimental), rendered when asked for, GET and HEAD, `no-store`: those of an app `renders` says yes to (any
   * other's Vite server has its URLs alone)
   */
  prerendered?: {
    renders: (app: string) => boolean
    answer: (app: string, file: PrerenderedFile) => Promise<PrerenderedAnswer>
  }
  /**
   * The preview pages (`/{rootBase}/_preview/…`): asked after the apps and the fleet mounts, so an app
   * named `_preview` keeps its URLs (and hides the previews)
   */
  preview?: Pick<PreviewHandler, 'handle'>
  /**
   * The render endpoint (server rendering, experimental): `POST /{rootBase}/_mariner/render`, a backend's call for its
   * page's islands, answered as `sail serve --render` answers it (`render/endpoint.ts`: any method at `path`, before
   * CORS: server to server, it sends none)
   */
  render?: { path: string; fetch: FetchHandler }
  /**
   * The page endpoint (server rendering, experimental): `POST /{rootBase}/_mariner/page`, a backend's page posted
   * whole, its islands rendered as the proxy's buffered pages are (`proxy/page-endpoint.ts`; routed as the render
   * endpoint)
   */
  page?: { path: string; fetch: FetchHandler }
  /**
   * Mariner in front of the site (server rendering, experimental; `sail dev --proxy`): every request whose path is
   * outside `root` (`/{rootBase}`; an undecodable one too) goes to `fetch`, first, without Mariner's CORS: the site's
   */
  proxy?: { root: string; fetch: FetchHandler }
  /** Where `request` events go, while `requestLog()` is true */
  onEvent?: DevEventListener
  requestLog?: () => boolean
}

/** The release choice in dev: no releases, every app on its navigator.js */
const DEV_CHOICE = JSON.stringify({ version: 1, entries: {}, releases: {} })

/** Routes each request to the Vite server of its app, the shared dependency builds or the index page */
export const createHandler = (routes: AppRoute[], options: HandlerOptions = {}): http.RequestListener => {
  const { sharedDev, index, island, overlay, devClient, choice, route: lookup } = options
  const { prerendered, preview, render, page, proxy, onEvent, requestLog } = options
  const renderEndpoint = render && toNodeListener(render.fetch)
  const pageEndpoint = page && toNodeListener(page.fetch)
  const proxyListener = proxy && toNodeListener(proxy.fetch)
  /** The site's path (`--proxy`): outside the root */
  const forSite = (url: string) => {
    try {
      const pathname = decodeURIComponent(url.split(/[?#]/)[0]!)
      return pathname !== proxy!.root && !pathname.startsWith(`${proxy!.root}/`)
    } catch {
      return true
    }
  }
  // mariner-fe's own browser modules: before the apps, though none can take their URLs (app names have no dots)
  const builtFiles = [island, overlay].filter((file) => file !== undefined)
  // Requests a shared fleet's Vite makes below its own mount (/@vite/, /node_modules/, app files, …)
  const fleetVites = new Map<string, { name: string; vite: ViteDevServer }>()
  for (const route of routes) {
    if (route.fleetBase) fleetVites.set(route.fleetBase, { name: route.fleet ?? route.fleetBase, vite: route.vite })
  }

  return (req, res) => {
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

    // The render endpoint: every method at its path, before CORS (a backend calls it, never a page of a browser)
    if (render && renderEndpoint && url.split('?')[0] === render.path) {
      answeredBy(SERVER_SOURCE)
      renderEndpoint(req, res)
      return
    }
    // The page endpoint alike
    if (page && pageEndpoint && url.split('?')[0] === page.path) {
      answeredBy(SERVER_SOURCE)
      pageEndpoint(req, res)
      return
    }

    // The site's own paths (`--proxy`): its server answers them, its pages rendered here
    if (proxy && proxyListener && forSite(url)) {
      answeredBy(SERVER_SOURCE)
      proxyListener(req, res)
      return
    }

    if (handleCors(req, res)) return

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
      const head = req.method === 'HEAD'
      Promise.resolve(head ? undefined : devClient.render()).then(
        (body) =>
          res
            .writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' })
            .end(body),
        (error: Error) =>
          res.headersSent || res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(error.message),
      )
      return
    }

    if (choice && url.split('?')[0] === choice.path && (req.method === 'GET' || req.method === 'HEAD')) {
      answeredBy(SERVER_SOURCE)
      res
        .writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        .end(req.method === 'HEAD' ? undefined : DEV_CHOICE)
      return
    }

    if (lookup && url.split('?')[0] === lookup.path && (req.method === 'GET' || req.method === 'HEAD')) {
      answeredBy(SERVER_SOURCE)
      lookup.answer(new URLSearchParams(url.slice(lookup.path.length + 1))).then(
        ({ status, body }) =>
          res
            .writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
            .end(req.method === 'HEAD' ? undefined : body),
        (error: Error) =>
          res.headersSent || res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(error.message),
      )
      return
    }

    const route = routes.find((r) => isUnder(url, r.base))
    if (route) {
      const rest = url.slice(route.base.length) || '/'
      const file = prerenderedFile(rest.split('?')[0]!)
      if (file && prerendered?.renders(route.name) && (req.method === 'GET' || req.method === 'HEAD')) {
        answeredBy(route.name)
        void prerendered
          .answer(route.name, file)
          .then(({ status, type, body }) =>
            res
              .writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' })
              .end(req.method === 'HEAD' ? undefined : body),
          )
        return
      }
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
const lighthousePath = (options: DevServerOptions) => devLighthousePath(marinerLines(options), runningLine())

/** Helm's core as the apps' facades import it, as {@link lighthousePath} */
const helmPath = (options: DevServerOptions) => devHelmPath(marinerLines(options), runningLine())

/** The lines of the mariner-fe the apps install */
const marinerLines = (options: DevServerOptions) =>
  options.projects.flatMap((project) => {
    const installed = findInstalledPackage(LIGHTHOUSE_PACKAGE, project.root)
    return installed ? [compatibilityLine(installed.version)] : []
  })

const runningLine = () => compatibilityLine(marinerPackage().json.version)

/** The apps the routes serve, in order */
/** The running apps as the CLI shows them: an `ssr` app's config (`projects`) marks it */
const appsOf = (routes: AppRoute[], projects: MarinerProject[]): DevApp[] =>
  routes.map((route) => ({
    name: route.name,
    base: route.base,
    navigator: `${route.base}/navigator.js`,
    ...(route.fleetBase ? { fleet: route.fleet } : {}),
    ...(rendersInDev(projects.find((project) => project.mariner === route.name)) && { ssr: true as const }),
  }))

/** The TypeScript apps of a selection: the ones running, or (`all`) every one in the workspace */
const typeScriptApps = (options: DevServerOptions, all = false) =>
  (all ? options.setup.projects : options.projects).filter((project) => !project.isJs && project.navigator)

/**
 * Generates the apps' declarations on a worker (type generation loads only now) into `.mariner/mariner.d.ts`,
 * keeping the blocks of every other TypeScript app in the workspace, with every workspace app's routes as
 * `MarinerRoutes` (`routes`); the workers' lines are dropped
 */
const generateKeeping = async (options: DevServerOptions, apps: string[], routes: DevRoutes) => {
  const { createTypeGeneratorServer } = await import('../generate-types')
  const keep = [...new Set([...typeScriptApps(options, true), ...typeScriptApps(options)].map((p) => p.mariner!))]
  return createTypeGeneratorServer({
    setup: options.setup,
    projects: typeScriptApps(options).filter((project) => apps.includes(project.mariner!)),
    env: options.env,
    rootBase: options.rootBase,
    keep,
    routes: () => routes.typeRoutes(workspaceApps(options)),
    onEvent: () => {},
  })
}

/** The workspace's apps (the running ones as `sail dev` runs them): whose routes `MarinerRoutes` has */
const workspaceApps = (options: DevServerOptions) => [
  ...options.projects,
  ...options.setup.projects.filter((project) => !options.projects.some((own) => own.mariner === project.mariner)),
]

/** `MarinerRoutes` written again from the workspace's routes now; the file (relative) when that changed it */
const writeRoutesKeeping = async (options: DevServerOptions, routes: DevRoutes) => {
  const { writeRoutesBlock } = await import('../generate-types/combine')
  const file = await writeRoutesBlock(await routes.typeRoutes(workspaceApps(options)))
  return file && path.relative(process.cwd(), file).split(path.sep).join('/')
}

/**
 * The Vite servers of one start (or restart) of the dev server, the shared dependency builds, and the apps' routes as
 * their source declares them (`devRoutes`: the history modules' defaults, `importmap.js`'s tables)
 */
type Session = { routes: AppRoute[]; sharedDev: SharedDev; devRoutes: DevRoutes }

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
    // Its own builds: another dev server in this directory (another root base) would replace what this one serves
    buildKey: String(port),
    onEvent: emit && ((event) => emit({ ...event, source: SHARED_SOURCE })),
    // A package build reports only its warnings, as `vite build` with `logLevel: 'warn'`
    logger: emit && createDevLogger(SHARED_SOURCE, emit, 'warn'),
  })

  // The apps' routes, read from their source when first asked and again after their files change
  const devRoutes = createDevRoutes(options.projects)

  // Each isolated app and each shared fleet gets its own HMR port
  let hmrPort = getHmrPortBase(port)
  const pending = groupsOf(options).flatMap((group) =>
    group.mode === 'shared'
      ? [createFleetNavServers(options, group, hmrPort++, sharedDev, devRoutes)]
      : group.projects.map((project) =>
          createNavServer(options, project, hmrPort++, sharedDev, devRoutes).then((r) => [r]),
        ),
  )
  const settled = await Promise.allSettled(pending)
  const routes = settled.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
  const failure = settled.find((result) => result.status === 'rejected')
  if (failure) {
    await closeSession({ routes, sharedDev, devRoutes })
    throw failure.reason
  }

  // Cross-app HMR: when a navigator changes in one Vite server, reload all other apps
  setupCrossAppHmr(routes, options.projects, emit)

  // A shared package a page loaded was rebuilt (an app imported a new part of it): reload pages
  sharedDev.setReload(() => {
    for (const vite of new Set(routes.map((route) => route.vite))) vite.ws.send({ type: 'full-reload' })
  })
  void sharedDev.warm()

  return { routes, sharedDev, devRoutes }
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
  /**
   * The render endpoint, `{url}/{rootBase}/_mariner/render` (server rendering, experimental): a backend's `POST` for its
   * page's islands of `ssr` apps, answered always (`--no-ssr` is the preview pages')
   */
  renderUrl: string
  /**
   * Mariner in front of the site (`--proxy`, experimental): the site's origin, which answers every path outside
   * `/{rootBase}/` at `url`, and the pages' mode when the site's `Mariner-Stream` says none
   */
  proxy?: { origin: string; mode: ProxyMode }
  /**
   * `--socket`: the Unix socket the render and page endpoints answer on too, and the render endpoint's URL there (any
   * host: `http://localhost/{rootBase}/_mariner/render`)
   */
  socket?: { path: string; renderUrl: string }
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
  // Mariner in front of the site: checked before anything starts
  const proxy = options.proxy === undefined ? null : proxySettings(options.proxy)
  if (proxy && !root) {
    throw new TypeError(
      "[mariner] The proxy needs a rootBase: the paths under /{rootBase}/ are Mariner's, all others the site's",
    )
  }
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
    generate: (apps) => generateKeeping(current, apps, session.devRoutes),
    writeRoutes: () => writeRoutesKeeping(current, session.devRoutes),
    file: path.join(process.cwd(), FILES.typeDir, FILES.typeFile),
    onEvent: options.onEvent,
  })
  const watchTypes = ({ routes, devRoutes }: Session) => {
    if (!options.types) return
    for (const vite of new Set(routes.map((route) => route.vite))) {
      for (const event of ['change', 'add', 'unlink'] as const) vite.watcher?.on(event, types.changed)
    }
    // A change to a file an app's routes are read from (JavaScript apps too): `MarinerRoutes` follows. Each app is
    // read now, so its files are known before the first change
    devRoutes.onChange(types.routesChanged)
    void devRoutes.pageRoutes()
  }
  watchTypes(session)

  // The beacons the running apps' source defines (read again when one of its files changes): for `importmap.js` and
  // the server renders' Lighthouse. Made again for each start (`handlerOf`)
  let devBeacons = createDevBeacons(current.projects)

  // Server rendering (experimental): the islands of the apps with ssr: true, through their Vite servers, for the
  // preview pages and the render endpoint
  const renderer = createDevRenderer({
    enabled: options.ssr !== false,
    renders: (app) => rendersInDev(current.projects.find((project) => project.mariner === app)),
    target: (app) => {
      const route = session.routes.find((candidate) => candidate.name === app)
      const project = current.projects.find((candidate) => candidate.mariner === app)
      if (!route || !project?.navigator) return undefined
      return { vite: route.vite, navigator: path.join(project.root, project.navigator), cargo: route.cargo }
    },
    cargoMode: (app) => devCargoMode(current.projects.find((project) => project.mariner === app)),
    cachePolicy: (app) => devCachePolicy(current.projects.find((project) => project.mariner === app)),
    origin: url,
    root,
    beacons: () => devBeacons.pageBeacons(),
    routes: () => session.devRoutes.pageRoutes(),
    // The apps an app's code imports (`navigator:{app}`), read from its source, again when a file it read changed
    needs: async (app) => {
      const project = current.projects.find((candidate) => candidate.mariner === app)
      if (!project?.navigator) return []
      const { importedApps } = await import('../build/server-imports')
      return importedApps(project.root, path.join(project.root, project.navigator), app)
    },
  })
  const renderEndpoint = createRenderEndpoint({
    render: (input) => renderer.renderIslands(input),
    stream: (input, signal) => renderer.renderIslandsStream(input, { signal }),
  })
  // The page endpoint: a backend's page posted whole (JSON or piped), rendered by the same renderer (the proxy's
  // buffered page, or its streamed one for a piped page with `Mariner-Stream`; no secret, the renderer's 5 s). Loaded on
  // first use
  let paging: Promise<FetchHandler> | undefined
  const pageFetch: FetchHandler = async (request) =>
    (
      await (paging ??= import('../proxy/page-endpoint').then(({ createPageEndpoint }) =>
        createPageEndpoint({
          render: (input, callOptions) => renderer.renderIslands(input, callOptions),
          // A piped page streamed: the proxy's page over the same renderer, no releases (no seed)
          service: () => Promise.resolve(renderer),
          releases: false,
        }),
      ))
    )(request)
  // Mariner in front of the site (`--proxy`): its pages rendered by the same renderer, no releases. Loaded on first use
  let proxying: Promise<(request: Request, address?: string) => Promise<Response>> | undefined
  const proxyFetch: FetchHandler = async (request, context) =>
    (
      await (proxying ??= Promise.all([import('../proxy/proxy'), originFetch(proxy!.socket)]).then(
        ([{ createProxy }, client]) =>
          createProxy({
            settings: proxy!,
            service: async () => renderer,
            ...(proxy!.timeout !== undefined && { timeout: proxy!.timeout }),
            overrides: false,
            releases: false,
            // The site's client, by the runtime; toward the socket of a site on one (`--proxy unix:/run/site.sock`)
            ...(client && { client }),
          }),
      ))
    )(request, context?.address)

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
      // A `page` app: from the page (its cargo.ts, when it has one, is the sample dev runs)
      const page = devCargoMode(current.projects.find((project) => project.mariner === app)) === 'page'
      if (cargo?.hasCargo(app))
        return { cargo: true, ...(page && { mode: 'page' as const }), run: cargo.lastRun(app) ?? null }
      return page ? { cargo: 'page' } : { cargo: false }
    },
    warn: (message) =>
      options.onEvent
        ? options.onEvent({ type: 'log', source: SERVER_SOURCE, level: 'warn', message })
        : console.warn(`[mariner] ${message}`),
    // `--no-ssr` turns their server render off (not the endpoint's)
    renderer,
  })

  const handlerOf = ({ routes, sharedDev, devRoutes }: Session) => {
    // The cores every app's facades import: mapped as mariner-fe/lighthouse and mariner-fe/helm for the host page
    const lighthouse = lighthousePath(current)
    const helm = helmPath(current)
    // The beacons the running apps' source defines, read again when one of its files changes
    devBeacons = createDevBeacons(current.projects)
    return createHandler(routes, {
      sharedDev,
      onEvent: options.onEvent,
      requestLog: () => requestLog,
      index: {
        paths: indexPaths,
        render: () =>
          renderDevIndex({
            url,
            apps: appsOf(routes, current.projects),
            shared: sharedDev.packages(),
            island: islandPath,
            devClient: clientPath,
            preview: previewBase(root),
          }),
      },
      island: { path: islandPath, read: readIslandRuntime },
      overlay: { path: `${root}/${FILES.overlay}`, read: readOverlay },
      choice: { path: `${root}/${MARINER_DIR}/choice` },
      route: {
        path: `${root}/${MARINER_DIR}/route`,
        // The running apps' routes as their source declares them now, each app's module the dev one
        answer: (query) =>
          routeAnswer(query, async (asked, given) =>
            lookupRoutes(
              (await devRoutes.usages()).map((app) => ({
                ...app,
                src: `${root}/${app.name}/${FILES.navigator}.js`,
              })),
              asked,
              { origin: url, ...given },
            ),
          ),
      },
      prerendered: {
        renders: (app) => rendersInDev(current.projects.find((project) => project.mariner === app)),
        answer: (app, file) =>
          answerPrerendered({
            app,
            file,
            config: current.projects.find((project) => project.mariner === app)?.configFile?.config,
            renderer,
            base: options.prerenderBase,
            onError: (message) =>
              options.onEvent
                ? options.onEvent({ type: 'log', source: app, level: 'error', message })
                : console.error(`[mariner] ${app}: ${message}`),
          }),
      },
      render: { path: `${root}/${MARINER_DIR}/render`, fetch: renderEndpoint },
      page: { path: `${root}/${MARINER_DIR}/page`, fetch: pageFetch },
      ...(proxy && { proxy: { root, fetch: proxyFetch } }),
      devClient: {
        path: clientPath,
        // The apps' routes and beacons as their source declares them now (read again after a change), per request
        render: async () =>
          createDevClientScript({
            apps: routes.map((route) => route.name),
            refresh: refreshRuntimes(routes, root),
            vue: routes.some((route) => route.vue),
            url: `${url}${clientPath}`,
            overlay: { versions: appVersions(current), preview: PREVIEW_DIR },
            island: { version: marinerPackage().json.version },
            lighthouse,
            helm,
            routes: await devRoutes.pageRoutes(),
            beacons: await devBeacons.pageBeacons(),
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

  // In front of a site (`--proxy`): a WebSocket to a path of the site's goes there (its own live reload, a socket.io);
  // Node answers any other request with `Upgrade` as the plain request it also is (Vite's HMR has ports of its own)
  const site: SiteRoute | undefined = proxy
    ? {
        origin: proxy.origin,
        ...(proxy.socket !== undefined && { socket: proxy.socket }),
        forSite: (href) => {
          try {
            const pathname = decodeURIComponent(new URL(href).pathname)
            return pathname !== root && !pathname.startsWith(`${root}/`)
          } catch {
            return true
          }
        },
      }
    : undefined
  const upgrade = site ? createUpgradeListener({ site, plain: listener, label: 'proxy' }) : undefined
  // Without a site the server is made as it always was: no upgrade listener, no option
  const upgrading = upgrade && {
    options: { shouldUpgradeCallback: upgrade.wants },
    before: (one: http.Server | https.Server) => void one.on('upgrade', upgrade),
  }
  let server: http.Server | https.Server
  if (secure) {
    server = upgrading
      ? await startHTTPSServer(listener, { port, hostname }, upgrading)
      : await startHTTPSServer(listener, { port, hostname })
  } else {
    server = upgrading ? http.createServer(upgrading.options, listener) : http.createServer(listener)
    upgrading?.before(server)
    await listen(server, port, hostname)
  }
  // `--socket`: the render and page endpoints there too (plain HTTP: the socket file's mode is its access), any other
  // path a 404
  const socketServer = options.socket
    ? await listenSocket(
        options.socket,
        createHandler([], {
          render: { path: `${root}/${MARINER_DIR}/render`, fetch: renderEndpoint },
          page: { path: `${root}/${MARINER_DIR}/page`, fetch: pageFetch },
          onEvent: options.onEvent,
          requestLog: () => requestLog,
        }),
      ).catch(async (error: unknown) => {
        await new Promise<void>((resolve) => server.close(() => resolve()))
        throw error
      })
    : undefined

  // `next dev` and `nuxt dev` on this machine find it by its note (`sail dev`'s)
  const unnote = options.note
    ? (await import('./registry')).noteDevServer({ url, rootBase: root.replace(/^\/+|\/+$/g, ''), cwd: process.cwd() })
    : undefined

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
    renderUrl: `${url}${root}/${MARINER_DIR}/render`,
    ...(proxy && { proxy: { origin: proxy.origin, mode: proxy.mode } }),
    ...(options.socket && {
      socket: { path: options.socket.path, renderUrl: `http://localhost${root}/${MARINER_DIR}/render` },
    }),
    get bases() {
      return session.routes.map((route) => route.base)
    },
    get apps() {
      return appsOf(session.routes, current.projects)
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
      unnote?.()
      await restarting?.catch(() => {})
      upgrade?.close()
      await types.close()
      preview.close()
      await closeSession(session)
      await Promise.all(
        [server, ...(socketServer ? [socketServer] : [])].map(
          (one) =>
            new Promise<void>((resolve) => {
              one.close(() => resolve())
              one.closeAllConnections()
            }),
        ),
      )
    },
  }
}

/** A server on the Unix socket (made with its mode), resolved once it listens */
const listenSocket = async (socket: ServeSocket, listener: http.RequestListener) => {
  const { listenOnSocket } = await import('../serve/socket')
  const server = http.createServer(listener)
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve)
    server.once('error', reject)
    listenOnSocket(server, socket)
  })
  return server
}
