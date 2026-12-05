import path from 'node:path'
import { build } from 'vite'
import cssInjectedByJs from 'vite-plugin-css-injected-by-js'
import { MARINER_ENV_PREFIX } from '../../constants'
import { type MarinerProject, loadMarinerConfigFile } from '../../setup'
import {
  composeImportMap,
  importMapProblems,
  importMapWarnings,
  normalizePublicUrl,
  writeImportMap,
} from '../import-map/import-map'
import { resolveCargo } from '../plugins/resolve-cargo'
import { resolveVirtualNavigators } from '../plugins/resolve-virtual-navigators'
import { buildAssetUrls } from '../plugins/build-asset-urls'
import { type BuildServerOptions, groupsOf, navigatorNames } from '../options'
import { buildSharedDeps } from '../shared/build-shared'
import { normalizeShared } from '../shared/packages'
import { resolveShared } from '../shared/resolve-shared'
import { buildDistRoot, servedBase } from '../utils/paths'
import { WorkerPool } from '../worker-pool'
import { buildCargo } from './build-cargo'
import { buildFleet } from './fleet'
import { navigatorOutput } from './navigator-output'

/** Builds one isolated app into `dist/{rootBase}/{app}/` (runs in a build worker) */
export const buildNavigator = async (options: BuildServerOptions, project: MarinerProject) => {
  const config = (await loadMarinerConfigFile(options.env, project.root))?.config
  if (!config) return

  config.build ??= {}
  config.build.rolldownOptions ??= {}
  config.build.rolldownOptions.input = path.join(project.root, project.navigator!)
  config.build.rolldownOptions.output = {
    entryFileNames: `[name].js`,
    chunkFileNames: `[name]-[hash].js`,
    assetFileNames: `[name]-[hash].[ext]`,
  }
  config.build.outDir = path.join(buildDistRoot(options.rootBase), project.mariner!)
  config.build.emptyOutDir = true

  const appsInBuild = { projects: [project], ssr: !!options.ssr, rootBase: options.rootBase }
  const shared = resolveShared({
    projects: [project],
    shared: normalizeShared(config.shared),
    rootBase: appsInBuild.rootBase,
  })

  await build({
    ...config,
    appType: 'custom',
    mode: options.env.mode,
    envPrefix: MARINER_ENV_PREFIX,
    configFile: false,
    root: project.root,
    plugins: [
      ...(config.plugins ?? []),
      cssInjectedByJs(),
      shared,
      resolveVirtualNavigators({ navigators: navigatorNames(options), rootBase: options.rootBase }),
      resolveCargo(appsInBuild),
      buildAssetUrls({ base: servedBase(options.rootBase, project.mariner!, normalizePublicUrl(options.publicUrl)) }),
      navigatorOutput({ ...appsInBuild, sharedUsage: shared.usage }),
    ],
  })
}

/**
 * `sail build`: the isolated apps in parallel on build workers, each shared fleet in one build, then
 * the shared dependencies, the import map and (with --ssr) the cargo modules.
 */
export const createBuildServer = async (options: BuildServerOptions) => {
  const groups = groupsOf(options)

  const isolated = groups.filter((group) => group.mode !== 'shared').flatMap((group) => group.projects)
  if (isolated.length > 0) {
    const pool = new WorkerPool<BuildServerOptions>('server/build/worker.mjs', options.threads)
    await Promise.all(isolated.map((project) => pool.run({ options, project })))
    await pool.close()
  }

  for (const group of groups) {
    if (group.mode === 'shared') await buildFleet(options, group)
  }

  const distRoot = buildDistRoot(options.rootBase)

  // Dependencies the apps share by URL: built once into dist/{rootBase}/_shared/. Every valid app in
  // the workspace may provide a package, so a partial build (--navigator) still finds them installed
  await buildSharedDeps({
    distRoot,
    rootBase: options.rootBase,
    mode: options.env.mode,
    projects: (options.setup?.projects ?? options.projects).filter((project) => project.isValid),
  })

  // The optional import map, for pages that want it (apps work without it)
  const importMap = composeImportMap({
    distRoot,
    rootBase: options.rootBase,
    publicUrl: options.publicUrl,
  })
  await writeImportMap(distRoot, importMap.map)
  for (const problem of [...importMapProblems(importMap), ...importMapWarnings(importMap)]) {
    console.warn(`  warning: ${problem}`)
  }

  // SSR: the serve server runs each app's cargo per request
  if (options.ssr) {
    for (const project of groups.flatMap((group) => group.projects)) {
      await buildCargo(project, path.join(distRoot, project.mariner!))
    }
  }
}
