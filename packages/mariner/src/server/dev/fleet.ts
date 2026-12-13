import path from 'node:path'
import { createServer as createViteServer } from 'vite'
import { serverRendered } from '../../config/ssr-cache'
import { FLEET_DEV_DIR, MARINER_ENV_PREFIX } from '../../constants'
import type { ResolvedFleetGroup } from '../../setup/types'
import { type DevServerOptions, navigatorNames } from '../options'
import { resolveCargo } from '../plugins/resolve-cargo'
import { resolveFleetPublicAssets } from '../plugins/resolve-fleet-public-assets'
import { resolveVirtualNavigatorsFleet } from '../plugins/resolve-virtual-navigators'
import type { DevRoutes } from '../helm/dev-routes'
import { helmModules } from '../helm/plugin'
import { appAdapters } from '../plugins/app-adapters'
import { fleetResolve } from '../plugins/fleet-resolve'
import { vueTypes } from '../plugins/vue-types'
import type { SharedDev } from '../shared/dev-shared'
import { mergeShared } from '../shared/packages'
import { findCommonRoot } from '../utils/common-root'
import { fleetVite, loadFleetConfigs, mergeFleetPlugins } from '../utils/fleet'
import { urlBase } from '../utils/paths'
import { appDefine } from './define'
import { devCargoModes, getServerUrl, type AppRoute } from './dev'
import { usesReactRefresh, usesVue } from './dev-client'
import { createDevLogger, fleetSource } from './logger'
import { litReloads } from './lit-reloads'
import { scopedPrefresh } from './prefresh'

/** Where a shared fleet's Vite server is mounted: `/{rootBase}/_fleet/{fleet}` */
export const fleetDevBase = (rootBase: string | undefined, fleet: string) =>
  `${urlBase(rootBase)}/${FLEET_DEV_DIR}/${fleet}`

/**
 * The dev server of a shared fleet: one Vite instance for all its apps, rooted at their common
 * ancestor and mounted at `/{rootBase}/_fleet/{fleet}/`. Each app keeps the route it has in an
 * isolated dev server and in a build, `/{rootBase}/{app}/`, so imports between apps find it
 * whichever way it runs.
 */
export const createFleetNavServers = async (
  options: DevServerOptions,
  group: ResolvedFleetGroup,
  hmrPort: number,
  sharedDev?: SharedDev,
  devRoutes?: DevRoutes,
): Promise<AppRoute[]> => {
  const { origin, secure } = getServerUrl(options)
  const commonRoot = findCommonRoot(group.projects.map((p) => p.root))
  const loaded = await loadFleetConfigs(options.env, group.projects)
  const configs = loaded.map((app) => app.config)
  const fleet = fleetResolve(loaded.map(({ root, config }) => ({ root, resolve: config.resolve })))
  // What the fleet config says for the fleet's one Vite
  const defaults = await fleetVite(group, fleet.resolve)
  const fleetBase = fleetDevBase(options.rootBase, group.name)
  const emit = options.onEvent
  // One Vite server for the apps: a line goes to the app whose files it names, else to the fleet
  const source = fleetSource(
    group.name,
    commonRoot,
    group.projects.map((project) => ({ name: project.mariner!, root: project.root })),
  )
  // Server rendering in the preview pages: the SSR environment resolves each `ssr` app as its server module is built
  const ssr = group.projects.filter((project) => serverRendered(project.configFile?.config?.ssr))
  const render = ssr.length > 0 ? await import('./render-plugins') : undefined
  const cargo = resolveCargo({
    projects: group.projects,
    cargo: devCargoModes(group.projects),
    onRun: emit && (({ app, ms, error }) => emit({ type: 'cargo', source: app, ms, error })),
    // Every app of the fleet: an ssr app's server render embeds the cargo of the fleet apps its code bundles too
    ...(ssr.length > 0 && { rendered: group.projects.map((project) => project.mariner!) }),
  })
  const shared = sharedDev?.plugin(group.projects, mergeShared(configs.map((c) => c.shared)))

  const vite = await createViteServer({
    ...defaults,
    appType: 'custom',
    base: fleetBase,
    mode: options.env.mode,
    envPrefix: MARINER_ENV_PREFIX,
    configFile: false,
    root: commonRoot,
    publicDir: false,
    clearScreen: false,
    customLogger: emit && createDevLogger(source, emit, defaults.logLevel),
    plugins: [
      ...fleet.plugins,
      ...mergeFleetPlugins(configs),
      // Each app's navigators named after it
      appAdapters(group.projects),
      // Props typed in another file, with TypeScript 7
      vueTypes(),
      // Each app's history modules of Helm, from its routes as its source declares them now
      ...(devRoutes ? [helmModules(group.projects, devRoutes)] : []),
      // One module graph for the whole fleet: what any app shares, every app shares
      ...(shared ? [render ? render.browserOnly(shared) : shared] : []),
      resolveVirtualNavigatorsFleet({
        navigators: navigatorNames(options),
        fleet: group.projects,
        rootBase: options.rootBase,
      }),
      resolveFleetPublicAssets(group.projects),
      cargo,
      ...(render ? render.devRenderPlugins(ssr, group.projects) : []),
      // Preact's hot updates with other servers' apps on a page: the fleet's prefresh on a global of its own
      scopedPrefresh(`_fleet/${group.name}`),
      // Lit's apps: an edit loads the page again (Lit has no hot update)
      litReloads(),
      // The fleet's `define` in its code, as in a build: no globals of the page
      appDefine(),
    ],
    optimizeDeps: { entries: group.projects.map((p) => path.join(p.root, p.navigator!)) },
    server: {
      middlewareMode: true,
      origin,
      hmr: { port: hmrPort, protocol: secure ? 'wss' : 'ws' },
    },
  })

  const reactRefresh = usesReactRefresh(vite.config?.plugins)
  const vue = usesVue(vite.config?.plugins)
  return group.projects.map((project) => {
    const relativeRoot = path.relative(commonRoot, project.root).split(path.sep).join('/')
    return {
      name: project.mariner!,
      fleet: group.name,
      base: `${urlBase(options.rootBase)}/${project.mariner}`,
      navigator: project.navigator!,
      vite,
      // The app's files on the fleet's server
      viteBase: relativeRoot ? `${fleetBase}/${relativeRoot}` : fleetBase,
      fleetBase,
      reactRefresh,
      vue,
      cargo: cargo.api,
    }
  })
}
