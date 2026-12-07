import path from 'node:path'
import { build, type Logger } from 'vite'
import cssInjectedByJs from 'vite-plugin-css-injected-by-js'
import { appCargoMode, type CargoMode } from '../../config/cargo'
import { MARINER_ENV_PREFIX } from '../../constants'
import { loadMarinerConfigFile } from '../../setup'
import type { ResolvedFleetGroup } from '../../setup/types'
import { normalizePublicUrl } from '../import-map/import-map'
import { buildAssetUrls } from '../plugins/build-asset-urls'
import { type CargoRun, resolveCargo } from '../plugins/resolve-cargo'
import { resolveFleetPublicAssets } from '../plugins/resolve-fleet-public-assets'
import { resolveVirtualNavigatorsFleet } from '../plugins/resolve-virtual-navigators'
import { type BuildServerOptions, navigatorNames } from '../options'
import { mergeShared } from '../shared/packages'
import { resolveShared } from '../shared/resolve-shared'
import { lighthouseUsage } from '../lighthouse/usage'
import { helmModules } from '../helm/plugin'
import { findCommonRoot } from '../utils/common-root'
import { CSS_INJECTION } from '../utils/csp'
import { findPostcssConfigDir, mergeFleetExternals, mergeFleetPlugins } from '../utils/fleet'
import { buildDistRoot, servedBase } from '../utils/paths'
import { navigatorOutput } from './navigator-output'

export type FleetBuildHooks = {
  /** Vite's logger for the build: `sail build` reports its lines by app */
  customLogger?: Logger
  /** Each app's cargo run (a failure here instead of a warning of the plugin) */
  onCargo?: (run: CargoRun) => void
}

/**
 * Builds a shared fleet in one Vite build: every app's navigator is an entry, so code the apps
 * have in common (each other's navigators included) is bundled once, into `dist/{rootBase}/chunks/`.
 */
export const buildFleet = async (
  options: BuildServerOptions,
  group: ResolvedFleetGroup,
  hooks: FleetBuildHooks = {},
) => {
  // Each app's config, and the cargo mode it sets (else the build's)
  const configs = []
  const cargo: Record<string, CargoMode> = {}
  for (const project of group.projects) {
    const config = (await loadMarinerConfigFile(options.env, project.root))?.config
    if (!config) continue
    configs.push(config)
    cargo[project.mariner!] = appCargoMode(config.cargo, options.cargo)
  }
  const postcssDir = findPostcssConfigDir(group.projects)

  // { 'app1/navigator': '/abs/path/to/app1/navigator.ts', ... }
  const input = Object.fromEntries(
    group.projects.map((project) => [`${project.mariner}/navigator`, path.join(project.root, project.navigator!)]),
  )

  const appsInBuild = { projects: group.projects, cargo, rootBase: options.rootBase }
  // One module graph for the whole fleet: what any app shares, every app shares
  const shared = resolveShared({
    projects: group.projects,
    shared: mergeShared(configs.map((config) => config.shared)),
    rootBase: appsInBuild.rootBase,
  })
  // What each app's own modules do with Lighthouse (by their root)
  const lighthouse = lighthouseUsage(group.projects)
  // Each app's history modules of Helm, and its routes and links (by its root)
  const helm = helmModules(group.projects)

  await build({
    appType: 'custom',
    // With a logger of its own, Rolldown's reporter must not print past it (see QUIET_REPORTER in build.ts)
    ...(hooks.customLogger && { customLogger: hooks.customLogger, logLevel: 'warn' as const }),
    mode: options.env.mode,
    envPrefix: MARINER_ENV_PREFIX,
    configFile: false,
    root: findCommonRoot(group.projects.map((p) => p.root)),
    css: postcssDir ? { postcss: postcssDir } : undefined,
    plugins: [
      ...mergeFleetPlugins(configs),
      cssInjectedByJs(CSS_INJECTION),
      helm,
      shared,
      resolveVirtualNavigatorsFleet({
        navigators: navigatorNames(options),
        fleet: group.projects,
        rootBase: options.rootBase,
      }),
      resolveFleetPublicAssets(group.projects),
      resolveCargo({ ...appsInBuild, onRun: hooks.onCargo }),
      // Apps are subdirectories of the output directory; their assets go to chunks/ with the shared code
      buildAssetUrls({ base: servedBase(options.rootBase, undefined, normalizePublicUrl(options.publicUrl)) }),
      lighthouse,
      navigatorOutput({
        ...appsInBuild,
        sharedUsage: shared.usage,
        lighthouseUsage: lighthouse.usage,
        helmUsage: helm.usage,
        links: options.importMap ? 'pointer' : 'pinned',
      }),
    ],
    build: {
      manifest: true,
      modulePreload: { polyfill: false },
      outDir: buildDistRoot(options.rootBase),
      emptyOutDir: false,
      rolldownOptions: {
        input,
        external: mergeFleetExternals(configs),
        preserveEntrySignatures: 'exports-only',
        output: {
          entryFileNames: '[name].js',
          chunkFileNames: 'chunks/[name]-[hash].js',
          assetFileNames: 'chunks/[name]-[hash].[ext]',
        },
      },
    },
  })
}
