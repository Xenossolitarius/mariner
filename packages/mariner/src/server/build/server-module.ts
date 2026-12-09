import { isBuiltin } from 'node:module'
import path from 'node:path'
import { build, normalizePath, type Logger, type Plugin, type PluginOption, type Rolldown, type UserConfig } from 'vite'
import { withoutSsrFlag } from '../../config/ssr'
import type { CargoMode } from '../../config/cargo'
import { MARINER_ENV_PREFIX, NAVIGATOR_MODULE_PREFIX } from '../../constants'
import { SERVER_MODULE, SERVER_MODULE_SOURCE } from '../../constants/render'
import { HELM_SPECIFIER } from '../../helm/exports'
import { LIGHTHOUSE_SPECIFIER } from '../../lighthouse/exports'
import type { MarinerProject } from '../../setup'
import { loadMarinerConfigFile } from '../../setup/utils'
import { helmFacadeId, HELM_FACADE_PREFIX } from '../helm/facade'
import { helmModules } from '../helm/plugin'
import { normalizePublicUrl } from '../import-map/public-url'
import { lighthouseFacade, lighthouseFacadeId, LIGHTHOUSE_FACADE_PREFIX } from '../lighthouse/facade'
import type { BuildServerOptions } from '../options'
import { type CargoResult, type CargoRun, resolveCargo } from '../plugins/resolve-cargo'
import { resolveFleetPublicAssets } from '../plugins/resolve-fleet-public-assets'
import { serverAssetUrl } from '../render/code'
import { findCommonRoot } from '../utils/common-root'
import { findPostcssConfigDir, loadFleetConfigs, mergeFleetPlugins } from '../utils/fleet'
import { buildDistRoot, escapeRegExp, servedBase, urlBase } from '../utils/paths'
import { prefixFilter } from '../utils/vite'

// Server rendering (experimental): an `ssr` app's server module, `server-[hash].mjs` in its dir, built before its
// browser build (in the same build task): one self-contained ES module for Node 22+, Bun, Deno and Workers

/** The adapters' browser entries an app imports, and their server entries (`createVueNavigator` with `render`) */
const SERVER_ENTRIES: Record<string, string> = {
  'mariner-fe/navigator/vue': 'mariner-fe/navigator/vue/server',
  'mariner-fe/navigator/react': 'mariner-fe/navigator/react/server',
}

/**
 * `react-dom/client` in a server module: the browser's renderer (half the module), which a server never runs (the
 * server entry's `mount` and `hydrate` are the browser's, for the same navigator). Its functions throw if called
 */
const REACT_DOM_CLIENT = 'react-dom/client'
const REACT_DOM_CLIENT_ID = '\0mariner-server:react-dom-client'
const reactDomClientStub = [
  `// ${REACT_DOM_CLIENT} in a server module: the browser's renderer, which a server never runs`,
  "export { version } from 'react-dom'",
  'const browserOnly = (name) => () => {',
  `  throw new Error(\`${REACT_DOM_CLIENT}'s \${name} runs in a browser, not in a server module\`)`,
  '}',
  "export const createRoot = browserOnly('createRoot')",
  "export const hydrateRoot = browserOnly('hydrateRoot')",
  '',
].join('\n')

/**
 * vue-router's and Pinia's modules for an `ssr` app's own code (`mariner-fe/navigator/vue/server` `pageViewRouter`,
 * `pageViewPinia`): the package re-exported, with `createRouter` (`createPinia`) making a router (pinia) per page view of
 * what the app makes at module scope. The package itself is the app's install (the module's imports resolve from its
 * root); code in `node_modules` gets it as it is
 */
const PAGE_VIEW_PREFIX = '\0mariner-server:page-view:'
const PAGE_VIEW: Record<string, { name: string; replaced: string }> = {
  'vue-router': { name: 'createRouter', replaced: 'pageViewRouter' },
  pinia: { name: 'createPinia', replaced: 'pageViewPinia' },
}
const pageViewId = (app: string, source: string) => `${PAGE_VIEW_PREFIX}${source}:${app}`
const pageViewModule = (id: string) => {
  const source = id.slice(PAGE_VIEW_PREFIX.length, id.lastIndexOf(':'))
  const { name, replaced } = PAGE_VIEW[source]!
  return [
    `// ${source} in a server module: ${name} makes one per page view of what the app makes at module scope`,
    `import * as made from ${JSON.stringify(source)}`,
    // The adapter's server entry (resolved as the app's import of the adapter is)
    `import { ${replaced} } from 'mariner-fe/navigator/vue'`,
    `export * from ${JSON.stringify(source)}`,
    `export const ${name} = ${replaced}(made)`,
    '',
  ].join('\n')
}

/** An `ssr` app whose code imports another app: its server module cannot (yet) */
export const SERVER_NAVIGATOR_IMPORT = (app: string, source: string, file: string) =>
  `${app}: ${file} imports "${source}", and an app built with ssr: true cannot import another app yet (its server module would need that app's server module of the release a page runs: the renderer's, a later step). Build ${app} without ssr: true, or drop the import`

export type ServerModuleOptions = {
  options: BuildServerOptions
  project: MarinerProject
  /** The app's cargo mode (its config's, else the build's) */
  cargo: CargoMode
  /** The runs of the app's cargo, shared with its browser build (which then has the same `build` data) */
  runs: Map<string, CargoResult>
  /**
   * The shared fleet's apps, when the app is in one. The server module is then built as the fleet's browser build is:
   * from the fleet's common root (Vue's scoped style ids hash the path from it), with every app's plugins (each name
   * once), the fleet's PostCSS config and public files, none of an app's other Vite options (the fleet build takes
   * none), the dist dir's base (`import.meta.env.BASE_URL`), and the assets named in `chunks/`
   */
  fleet?: MarinerProject[]
  customLogger?: Logger
  /** Each run of the app's cargo (`build` mode: the run both builds use) */
  onRun?: (run: CargoRun) => void
  /** `ssr-cargo`: a top-level `useCargo()` with per-request cargo */
  onWarning?: (warning: { app: string; message: string }) => void
}

/**
 * The plugin of a server build: the adapters' server entries in place of their browser entries, the app's
 * `mariner-fe/lighthouse` and `mariner-fe/helm` its facades (bound to the app, as in the browser) over the core the
 * module bundles (never a `/_shared/` URL), `react-dom/client` a module whose functions throw (the browser's
 * renderer, never run there), the app's own `vue-router` and `pinia` modules whose `createRouter` and `createPinia` make
 * one per page view (`pageViewModule`), and an import of another app (`navigator:*`) a build error. `source` (the built server
 * module, not `sail dev`'s SSR environment): the facade names the module as the source of the app's definitions and
 * the entry exports its URL (`SERVER_MODULE_SOURCE`), so the render service keeps two releases' definitions apart
 */
export const serverModulePlugin = (project: MarinerProject, { source = false }: { source?: boolean } = {}): Plugin => {
  const app = project.mariner!
  const root = normalizePath(project.root)
  const entry = normalizePath(path.join(project.root, project.navigator ?? ''))
  const own = (importer: string | undefined) =>
    !!importer && importer.startsWith(`${root}/`) && !importer.includes('/node_modules/')
  const made = [LIGHTHOUSE_FACADE_PREFIX, HELM_FACADE_PREFIX, REACT_DOM_CLIENT_ID, PAGE_VIEW_PREFIX]
  const facades = new Map([
    [LIGHTHOUSE_SPECIFIER, lighthouseFacadeId(app)],
    [HELM_SPECIFIER, helmFacadeId(app)],
  ])
  return {
    name: 'mariner-server-module',
    enforce: 'pre',
    resolveId: {
      filter: {
        id: /^(?:navigator:|mariner-fe\/(?:navigator\/(?:vue|react)|lighthouse|helm)$|react-dom(?:\/client)?$|vue-router$|pinia$)/,
      },
      handler(source, importer) {
        // What the modules made here import (a facade's core, the stub's react-dom): the app's install, bundled
        if (importer && made.some((prefix) => importer.startsWith(prefix))) {
          const resolved = SERVER_ENTRIES[source] ?? source
          return this.resolve(resolved, path.join(project.root, '__mariner_server__.js'), { skipSelf: true })
        }
        if (source === REACT_DOM_CLIENT) return REACT_DOM_CLIENT_ID
        if (source.startsWith(NAVIGATOR_MODULE_PREFIX)) {
          const file = importer ? path.relative(project.root, importer.split('?')[0]).split(path.sep).join('/') : app
          this.error(Object.assign(new Error(SERVER_NAVIGATOR_IMPORT(app, source, file)), { stack: undefined }))
        }
        const server = SERVER_ENTRIES[source]
        if (server) return this.resolve(server, importer, { skipSelf: true })
        if (PAGE_VIEW[source]) return own(importer) ? pageViewId(app, source) : null
        return (own(importer) && facades.get(source)) || null
      },
    },
    load: {
      filter: { id: prefixFilter(LIGHTHOUSE_FACADE_PREFIX, HELM_FACADE_PREFIX, REACT_DOM_CLIENT_ID, PAGE_VIEW_PREFIX) },
      async handler(id) {
        if (id === REACT_DOM_CLIENT_ID) return reactDomClientStub
        if (id.startsWith(PAGE_VIEW_PREFIX)) return pageViewModule(id)
        if (id === lighthouseFacadeId(app)) return lighthouseFacade(app, LIGHTHOUSE_SPECIFIER, { source })
        if (id === helmFacadeId(app)) {
          return (await import('../helm/facade-code')).helmFacade(app, HELM_SPECIFIER, { source })
        }
        return null
      },
    },
    ...(source && {
      transform: {
        filter: { id: new RegExp(`^${escapeRegExp(entry)}$`) },
        handler: (code: string) => ({
          code: `${code}\nexport const ${SERVER_MODULE_SOURCE} = import.meta.url\n`,
          map: null,
        }),
      },
    }),
  }
}

/**
 * The export conditions a server module resolves dependencies with: the web-standard edge builds first (`edge-light`:
 * React's `server.edge.js`, no Node API and no `MessageChannel` held open), else the browser's (a dependency's build
 * without Node APIs), as for a web worker
 */
export const SERVER_CONDITIONS = ['edge-light', 'module', 'browser', 'development|production'] as const

/** Node's built-ins, the only imports a server module keeps */
const nodeBuiltin = (id: string) => id.startsWith('node:') || isBuiltin(id)

/**
 * Builds an `ssr` app's server module into its dir: `server-[hash].mjs` (and its map when the app's build makes maps),
 * the file name relative to the app's dir. Its own Vite build of the navigator entry with the app's config loaded
 * again (its plugins' own instances): Vite's SSR build for a web worker target (`SERVER_CONDITIONS`: a dependency's
 * edge or browser build, without Node APIs), every dependency bundled, dynamic imports inlined, no assets written (an
 * asset's URL: the render global's origin, else `--public-url`, then the path the browser build gives it)
 */
/**
 * The Vite options of the app's browser build that the server build takes too: its config's (loaded again: its
 * plugins' own instances), else in a shared fleet what the fleet build takes of its apps' configs
 */
const browserOptions = async (
  module: ServerModuleOptions,
): Promise<{ vite: UserConfig; plugins: PluginOption[]; root: string; build: UserConfig['build'] }> => {
  const { options, project } = module
  const app = project.mariner!
  if (module.fleet) {
    const configs = await loadFleetConfigs(options.env, module.fleet)
    if (!configs.some((config) => config.mariner === app)) {
      throw new Error(`${app}: its mariner.config could not be loaded for the server build`)
    }
    const postcss = findPostcssConfigDir(module.fleet)
    return {
      vite: postcss ? { css: { postcss } } : {},
      plugins: [...mergeFleetPlugins(configs), resolveFleetPublicAssets(module.fleet)],
      root: findCommonRoot(module.fleet.map((one) => one.root)),
      build: {},
    }
  }
  const config = (await loadMarinerConfigFile(options.env, project.root))?.config
  if (!config) throw new Error(`${app}: its mariner.config could not be loaded for the server build`)
  const { mariner: _name, mountId: _mountId, shared: _shared, cargo: _cargo, ...vite } = withoutSsrFlag(config)
  const { lib: _lib, rolldownOptions: _rolldown, manifest: _manifest, ...appBuild } = vite.build ?? {}
  return { vite, plugins: vite.plugins ?? [], root: project.root, build: appBuild }
}

export const buildServerModule = async (module: ServerModuleOptions): Promise<string> => {
  const { options, project } = module
  const app = project.mariner!
  const { vite, plugins, root, build: appBuild } = await browserOptions(module)
  const entry = path.join(project.root, project.navigator!)
  const publicUrl = normalizePublicUrl(options.publicUrl)
  const rootPath = `${urlBase(options.rootBase)}/`
  const assetDir = module.fleet ? 'chunks/' : `${app}/`

  const output = await build({
    ...vite,
    ...(module.customLogger && { customLogger: module.customLogger, logLevel: 'warn' as const }),
    appType: 'custom',
    mode: options.env.mode,
    envPrefix: MARINER_ENV_PREFIX,
    configFile: false,
    root,
    // As the browser build's: `import.meta.env.BASE_URL` is the same in both
    base: servedBase(options.rootBase, module.fleet ? undefined : app, publicUrl),
    plugins: [
      ...plugins,
      helmModules([project]),
      serverModulePlugin(project, { source: true }),
      resolveCargo({
        projects: [project],
        cargo: { [app]: module.cargo },
        rootBase: options.rootBase,
        server: true,
        runs: module.runs,
        onRun: module.onRun,
        onWarning: module.onWarning,
      }),
    ],
    ssr: { target: 'webworker', noExternal: true, resolve: { conditions: [...SERVER_CONDITIONS] } },
    experimental: {
      ...vite.experimental,
      renderBuiltUrl: (file, { hostType }) =>
        hostType === 'js' ? { runtime: serverAssetUrl(publicUrl, `${rootPath}${file}`) } : undefined,
    },
    build: {
      ...appBuild,
      ssr: entry,
      outDir: buildDistRoot(options.rootBase),
      emptyOutDir: false,
      manifest: false,
      ssrManifest: false,
      copyPublicDir: false,
      target: 'es2022',
      rolldownOptions: {
        input: entry,
        external: nodeBuiltin,
        preserveEntrySignatures: 'exports-only',
        output: {
          format: 'es',
          entryFileNames: `${app}/${SERVER_MODULE}-[hash].mjs`,
          assetFileNames: `${assetDir}[name]-[hash].[ext]`,
          codeSplitting: false,
        },
      },
    },
  })
  const outputs = (Array.isArray(output) ? output : [output]) as Rolldown.RolldownOutput[]
  const chunk = outputs
    .flatMap((one) => one.output ?? [])
    .find((file): file is Rolldown.OutputChunk => file.type === 'chunk' && file.isEntry)
  if (!chunk) throw new Error(`${app}: the server build wrote no module`)
  return path.posix.basename(chunk.fileName)
}
