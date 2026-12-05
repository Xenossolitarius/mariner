import path from 'node:path'
import { build } from 'vite'
import cssInjectedByJs from 'vite-plugin-css-injected-by-js'
import { MARINER_ENV_PREFIX } from '../../constants'
import type { ResolvedFleetGroup } from '../../setup/types'
import { normalizePublicUrl } from '../import-map/import-map'
import { buildAssetUrls } from '../plugins/build-asset-urls'
import { resolveCargo } from '../plugins/resolve-cargo'
import { resolveFleetPublicAssets } from '../plugins/resolve-fleet-public-assets'
import { resolveVirtualNavigatorsFleet } from '../plugins/resolve-virtual-navigators'
import { type BuildServerOptions, navigatorNames } from '../options'
import { mergeShared } from '../shared/packages'
import { resolveShared } from '../shared/resolve-shared'
import { findCommonRoot } from '../utils/common-root'
import { findPostcssConfigDir, loadFleetConfigs, mergeFleetExternals, mergeFleetPlugins } from '../utils/fleet'
import { buildDistRoot, servedBase } from '../utils/paths'
import { navigatorOutput } from './navigator-output'

/**
 * Builds a shared fleet in one Vite build: every app's navigator is an entry, so code the apps
 * have in common (each other's navigators included) is bundled once, into `dist/{rootBase}/chunks/`.
 */
export const buildFleet = async (options: BuildServerOptions, group: ResolvedFleetGroup) => {
  const configs = await loadFleetConfigs(options.env, group.projects)
  const postcssDir = findPostcssConfigDir(group.projects)

  // { 'app1/navigator': '/abs/path/to/app1/navigator.ts', ... }
  const input = Object.fromEntries(
    group.projects.map((project) => [`${project.mariner}/navigator`, path.join(project.root, project.navigator!)]),
  )

  const appsInBuild = { projects: group.projects, ssr: !!options.ssr, rootBase: options.rootBase }
  // One module graph for the whole fleet: what any app shares, every app shares
  const shared = resolveShared({
    projects: group.projects,
    shared: mergeShared(configs.map((config) => config.shared)),
    rootBase: appsInBuild.rootBase,
  })

  await build({
    appType: 'custom',
    mode: options.env.mode,
    envPrefix: MARINER_ENV_PREFIX,
    configFile: false,
    root: findCommonRoot(group.projects.map((p) => p.root)),
    css: postcssDir ? { postcss: postcssDir } : undefined,
    plugins: [
      ...mergeFleetPlugins(configs),
      cssInjectedByJs(),
      shared,
      resolveVirtualNavigatorsFleet({
        navigators: navigatorNames(options),
        fleet: group.projects,
        rootBase: options.rootBase,
      }),
      resolveFleetPublicAssets(group.projects),
      resolveCargo(appsInBuild),
      // Apps are subdirectories of the output directory; their assets go to chunks/ with the shared code
      buildAssetUrls({ base: servedBase(options.rootBase, undefined, normalizePublicUrl(options.publicUrl)) }),
      navigatorOutput({ ...appsInBuild, sharedUsage: shared.usage }),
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
