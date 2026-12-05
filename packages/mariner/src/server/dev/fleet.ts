import path from 'node:path'
import { createServer as createViteServer } from 'vite'
import { FLEET_DEV_DIR, MARINER_ENV_PREFIX } from '../../constants'
import type { ResolvedFleetGroup } from '../../setup/types'
import { type DevServerOptions, navigatorNames } from '../options'
import { resolveCargo } from '../plugins/resolve-cargo'
import { resolveFleetPublicAssets } from '../plugins/resolve-fleet-public-assets'
import { resolveVirtualNavigatorsFleet } from '../plugins/resolve-virtual-navigators'
import type { SharedDev } from '../shared/dev-shared'
import { mergeShared } from '../shared/packages'
import { findCommonRoot } from '../utils/common-root'
import { findPostcssConfigDir, loadFleetConfigs, mergeFleetPlugins } from '../utils/fleet'
import { urlBase } from '../utils/paths'
import { getServerUrl, type AppRoute } from './dev'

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
): Promise<AppRoute[]> => {
  const { port, hostname, secure } = getServerUrl(options)
  const commonRoot = findCommonRoot(group.projects.map((p) => p.root))
  const configs = await loadFleetConfigs(options.env, group.projects)
  const postcssDir = findPostcssConfigDir(group.projects)
  const fleetBase = fleetDevBase(options.rootBase, group.name)

  const vite = await createViteServer({
    appType: 'custom',
    base: fleetBase,
    mode: options.env.mode,
    envPrefix: MARINER_ENV_PREFIX,
    configFile: false,
    root: commonRoot,
    publicDir: false,
    css: postcssDir ? { postcss: postcssDir } : undefined,
    plugins: [
      ...mergeFleetPlugins(configs),
      // One module graph for the whole fleet: what any app shares, every app shares
      ...(sharedDev?.enabled ? [sharedDev.plugin(group.projects, mergeShared(configs.map((c) => c.shared)))] : []),
      resolveVirtualNavigatorsFleet({
        navigators: navigatorNames(options),
        fleet: group.projects,
        rootBase: options.rootBase,
      }),
      resolveFleetPublicAssets(group.projects),
      resolveCargo({ projects: group.projects }),
    ],
    optimizeDeps: { entries: group.projects.map((p) => path.join(p.root, p.navigator!)) },
    server: {
      middlewareMode: true,
      origin: `${secure ? 'https' : 'http'}://${hostname}:${port}`,
      hmr: { port: hmrPort, protocol: secure ? 'wss' : 'ws' },
    },
  })

  return group.projects.map((project) => {
    const relativeRoot = path.relative(commonRoot, project.root).split(path.sep).join('/')
    return {
      base: `${urlBase(options.rootBase)}/${project.mariner}`,
      navigator: project.navigator!,
      vite,
      // The app's files on the fleet's server
      viteBase: relativeRoot ? `${fleetBase}/${relativeRoot}` : fleetBase,
      fleetBase,
    }
  })
}
