import path from 'node:path'
import { build, type Logger } from 'vite'
import cssInjectedByJs from 'vite-plugin-css-injected-by-js'
import { appCargoMode, type CargoMode } from '../../config/cargo'
import { rendersOnServer, type SsrCachePolicy } from '../../config/ssr'
import { ssrCachePolicy } from '../../config/ssr-cache'
import type { MarinerProject } from '../../setup'
import { MARINER_ENV_PREFIX } from '../../constants'
import { loadMarinerConfigFile } from '../../setup'
import type { ResolvedFleetGroup } from '../../setup/types'
import { normalizePublicUrl } from '../import-map/import-map'
import { buildAssetUrls } from '../plugins/build-asset-urls'
import { mayHoldSolid } from '../plugins/solid-plugin'
import { type CargoResult, type CargoRun, resolveCargo } from '../plugins/resolve-cargo'
import { resolveFleetPublicAssets } from '../plugins/resolve-fleet-public-assets'
import { resolveVirtualNavigatorsFleet } from '../plugins/resolve-virtual-navigators'
import { type BuildServerOptions, navigatorNames } from '../options'
import { mergeShared } from '../shared/packages'
import { resolveShared } from '../shared/resolve-shared'
import { lighthouseUsage } from '../lighthouse/usage'
import { helmModules } from '../helm/plugin'
import { appAdapters } from '../plugins/app-adapters'
import { type FleetAppResolve, fleetResolve } from '../plugins/fleet-resolve'
import { vueTypes } from '../plugins/vue-types'
import { findCommonRoot } from '../utils/common-root'
import { CSS_INJECTION } from '../utils/csp'
import { findPostcssConfigDir, mergeFleetExternals, mergeFleetPlugins } from '../utils/fleet'
import { buildDistRoot, servedBase } from '../utils/paths'
import { navigatorOutput, type ServerModuleOutput } from './navigator-output'

/** The apps whose cargo a server render of the fleet takes from the page view: the `ssr` apps and what they bundle */
export const renderedApps = (serverModules: Record<string, ServerModuleOutput>) => [
  ...new Set(Object.entries(serverModules).flatMap(([app, module]) => [app, ...(module.bundles ?? [])])),
]

export type FleetBuildHooks = {
  /** Vite's logger for the build: `sail build` reports its lines by app */
  customLogger?: Logger
  /** Each app's cargo run (a failure here instead of a warning of the plugin) */
  onCargo?: (run: CargoRun) => void
  /** An `ssr` app's server build's finding (`ssr-cargo`) */
  onWarning?: (warning: { app: string; message: string }) => void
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
  const resolves: FleetAppResolve[] = []
  const cargo: Record<string, CargoMode> = {}
  // Server rendering (experimental): the apps with `ssr: true`
  const rendered: MarinerProject[] = []
  // Their cache policies (`ssr: { cache }`), for their manifests
  const ssrCache: Record<string, SsrCachePolicy> = {}
  for (const project of group.projects) {
    const config = (await loadMarinerConfigFile(options.env, project.root))?.config
    if (!config) continue
    configs.push(config)
    resolves.push({ root: project.root, resolve: config.resolve })
    cargo[project.mariner!] = appCargoMode(config.cargo, options.cargo)
    if (rendersOnServer(config)) {
      rendered.push(project)
      const policy = ssrCachePolicy(config)
      if (policy) ssrCache[project.mariner!] = policy
    }
  }
  const postcssDir = findPostcssConfigDir(group.projects)
  const fleet = fleetResolve(resolves)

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

  // Each `ssr` app's server module, a build of its own as an isolated app's, first (an app it fails fails the fleet
  // before its live files change); the cargo runs are the fleet build's too. The fleet's assets are in chunks/
  const runs = new Map<string, CargoResult>()
  const serverModules: Record<string, ServerModuleOutput> = {}
  for (const project of rendered) {
    // Loaded only for a fleet with an `ssr` app
    const { buildServerModule } = await import('./server-module')
    serverModules[project.mariner!] = await buildServerModule({
      options,
      project,
      cargo: cargo[project.mariner!],
      fleetCargo: cargo,
      runs,
      fleet: group.projects,
      customLogger: hooks.customLogger,
      onRun: hooks.onCargo,
      onWarning: hooks.onWarning,
    })
  }
  const css =
    rendered.length > 0
      ? (await import('../plugins/css-file')).cssFiles(Object.keys(serverModules), (app) => `${app}/`)
      : undefined
  // Solid's plugin made with `ssr: true` would emit the apps' external dynamic imports as chunks: wrapped
  const merged = mergeFleetPlugins(configs)
  const fleetPlugins = mayHoldSolid(merged)
    ? merged.map((await import('../plugins/solid-lazy-chunks')).withoutExternalLazyChunks)
    : merged

  await build({
    appType: 'custom',
    // With a logger of its own, Rolldown's reporter must not print past it (see QUIET_REPORTER in build.ts)
    ...(hooks.customLogger && { customLogger: hooks.customLogger, logLevel: 'warn' as const }),
    mode: options.env.mode,
    envPrefix: MARINER_ENV_PREFIX,
    configFile: false,
    root: findCommonRoot(group.projects.map((p) => p.root)),
    css: postcssDir ? { postcss: postcssDir } : undefined,
    resolve: fleet.resolve,
    plugins: [
      ...fleet.plugins,
      ...fleetPlugins,
      ...(css ? css.plugins : [cssInjectedByJs(CSS_INJECTION)]),
      appAdapters(group.projects),
      vueTypes(),
      helm,
      shared,
      resolveVirtualNavigatorsFleet({
        navigators: navigatorNames(options),
        fleet: group.projects,
        rootBase: options.rootBase,
      }),
      resolveFleetPublicAssets(group.projects),
      resolveCargo({
        ...appsInBuild,
        onRun: hooks.onCargo,
        // The `ssr` apps and the fleet's apps their server modules bundle: their cargo is the page view's, which the
        // page embeds
        ...(css && { rendered: renderedApps(serverModules), runs }),
      }),
      // Apps are subdirectories of the output directory; their assets go to chunks/ with the shared code
      buildAssetUrls({ base: servedBase(options.rootBase, undefined, normalizePublicUrl(options.publicUrl)) }),
      lighthouse,
      navigatorOutput({
        ...appsInBuild,
        sharedUsage: shared.usage,
        lighthouseUsage: lighthouse.usage,
        helmUsage: helm.usage,
        links: options.importMap ? 'pointer' : 'pinned',
        ...(css && { serverModules, cssFiles: css.api, ssrCache }),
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
