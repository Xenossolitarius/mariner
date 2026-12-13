import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { build, normalizePath, type Logger, type Plugin, type PluginOption, type Rolldown, type UserConfig } from 'vite'
import { withoutSsrFlag } from '../../config/ssr'
import type { CargoMode } from '../../config/cargo'
import { MARINER_ENV_PREFIX, NAVIGATOR_MODULE_PREFIX } from '../../constants'
import { SERVER_MODULE, SERVER_MODULE_SOURCE, SERVER_NAVIGATOR_PREFIX } from '../../constants/render'
import { HELM_SPECIFIER } from '../../helm/exports'
import { LIGHTHOUSE_SPECIFIER } from '../../lighthouse/exports'
import type { MarinerProject } from '../../setup'
import type { ResolvedFleetGroup } from '../../setup/types'
import { loadMarinerConfigFile } from '../../setup/utils'
import { helmFacadeId, HELM_FACADE_PREFIX } from '../helm/facade'
import { helmModules } from '../helm/plugin'
import { normalizePublicUrl } from '../import-map/public-url'
import { lighthouseFacade, lighthouseFacadeId, LIGHTHOUSE_FACADE_PREFIX } from '../lighthouse/facade'
import type { BuildServerOptions } from '../options'
import { appAdapters } from '../plugins/app-adapters'
import { nodeBuiltins } from '../plugins/node-builtins'
import { type CargoResult, type CargoRun, resolveCargo } from '../plugins/resolve-cargo'
import { resolveFleetPublicAssets } from '../plugins/resolve-fleet-public-assets'
import { fleetResolve } from '../plugins/fleet-resolve'
import { vueTypes } from '../plugins/vue-types'
import { serverAssetUrl } from '../render/code'
import { findCommonRoot } from '../utils/common-root'
import { fleetVite, loadFleetConfigs, mergeFleetPlugins } from '../utils/fleet'
import { buildDistRoot, escapeRegExp, servedBase, urlBase } from '../utils/paths'
import { prefixFilter } from '../utils/vite'

// Server rendering (experimental): an `ssr` app's server module, `server-[hash].mjs` in its dir, built before its
// browser build (in the same build task): one self-contained ES module for Node 22+, Bun, Deno and Workers

/** The adapters' browser entries an app imports, and their server entries (`createVueNavigator` with `render`) */
const SERVER_ENTRIES: Record<string, string> = {
  'mariner-fe/navigator/vue': 'mariner-fe/navigator/vue/server',
  'mariner-fe/navigator/react': 'mariner-fe/navigator/react/server',
  'mariner-fe/navigator/preact': 'mariner-fe/navigator/preact/server',
  'mariner-fe/navigator/svelte': 'mariner-fe/navigator/svelte/server',
  'mariner-fe/navigator/solid': 'mariner-fe/navigator/solid/server',
  'mariner-fe/navigator/lit': 'mariner-fe/navigator/lit/server',
}

/** `svelte` and its subpaths: in a server module, Svelte's server modules */
const SVELTE_MODULE = /^svelte(?:\/|$)/

/** The exports of Svelte's installs, by the file of their `package.json` */
const svelteExports = new Map<string, Promise<Record<string, unknown>>>()

/**
 * The file of Svelte's module `source` that a server takes (its exports' `default`: `svelte`'s `index-server.js`), from
 * the install `importer` resolves. The server conditions (`browser` among them, a dependency's build without Node
 * APIs) would give Svelte's browser modules, which a server render cannot run
 */
const svelteServerFile = async (
  resolve: (id: string) => Promise<{ id: string } | null>,
  source: string,
): Promise<string | null> => {
  const manifest = (await resolve('svelte/package.json'))?.id
  if (!manifest) return null
  let exports = svelteExports.get(manifest)
  if (!exports) {
    exports = readFile(manifest, 'utf8').then(
      (text) => (JSON.parse(text) as { exports?: Record<string, unknown> }).exports ?? {},
    )
    svelteExports.set(manifest, exports)
  }
  const entry = (await exports)[source === 'svelte' ? '.' : `./${source.slice('svelte/'.length)}`]
  const file = typeof entry === 'string' ? entry : (entry as { default?: unknown } | undefined)?.default
  return typeof file === 'string' ? path.join(path.dirname(manifest), file) : null
}

/**
 * Lit's packages with a build for servers (`node/`: `isServer` true, the DOM shim). Not `@lit-labs/ssr-client`, whose
 * `node/` build differs only in importing `buffer` (a bare Node built-in, which a server module must not import) for
 * the digest its browser build takes from `btoa`
 */
const LIT_MODULE = /^(?:lit-html|@lit\/reactive-element)(?:\/|$)/

/**
 * Lit's module `source` as a server takes it: the file the server conditions give (its browser build) mapped to the
 * same file under the package's `node/`. A build only: `sail dev`'s SSR environment leaves Lit to Node, which takes
 * those builds itself (a module of the runner and one of Node's would be two Lits)
 */
const litServerFile = async (
  resolve: (id: string) => Promise<{ id: string } | null>,
  source: string,
): Promise<string | null> => {
  const file = (await resolve(source))?.id
  if (!file) return null
  const name = source.startsWith('@') ? source.split('/', 2).join('/') : source.split('/', 1)[0]
  const marker = `/node_modules/${name}/`
  const at = normalizePath(file).lastIndexOf(marker)
  if (at < 0) return file
  const root = normalizePath(file).slice(0, at + marker.length)
  const relative = normalizePath(file).slice(root.length)
  if (relative.startsWith('node/')) return file
  const server = `${root}node/${relative}`
  return (await stat(server).catch(() => null))?.isFile() ? server : file
}

/**
 * TanStack Router's switch between the browser and the server (`@tanstack/router-core/isServer`: `isServer` and
 * `loadServerRoute`). The server conditions (`browser` among them) give its browser module (`isServer` false, no
 * `loadServerRoute`), which no router on the server can run: a build maps it to the file the package's `node`
 * condition names. `sail dev`'s SSR environment leaves TanStack Router to Node, which takes that file itself
 */
const TANSTACK_IS_SERVER = '@tanstack/router-core/isServer'

/**
 * The file `@tanstack/router-core`'s exports give `./isServer` under `node` (its `import`), in the install the importer
 * resolves
 */
const tanstackServerFile = async (resolve: (id: string) => Promise<{ id: string } | null>): Promise<string | null> => {
  const manifest = (await resolve('@tanstack/router-core/package.json'))?.id
  if (!manifest) return null
  const exports = (JSON.parse(await readFile(manifest, 'utf8')) as { exports?: Record<string, unknown> }).exports
  const node = (exports?.['./isServer'] as { node?: { import?: unknown } } | undefined)?.node?.import
  const file = typeof node === 'string' ? node : (node as { default?: unknown } | undefined)?.default
  return typeof file === 'string' ? path.join(path.dirname(manifest), file) : null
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

/**
 * `export * from 'navigator:x'` in an `ssr` app: the other app's names are known only when a page view renders (its
 * module of the release the page view runs), so a server module cannot re-export them all
 */
export const SERVER_NAVIGATOR_EXPORT_ALL = (app: string, source: string, file: string) =>
  `${app}: ${file} has export * from "${source}", which a server module cannot have: the other app's module is the one of the release each page view runs, whose names a build does not know. Re-export the names one by one (export { a, b } from "${source}")`

/** `export * from 'navigator:…'` (not `export * as name`), at a statement's start */
const EXPORT_ALL_NAVIGATOR = /(?:^|[;\n}])\s*export\s*\*\s*from\s*(['"])(navigator:[^'"]+)\1/

/**
 * What a server module needs of other apps at render time (`buildServerModule`, the manifest's `ssr`): `imports`, the
 * apps whose module of the page view's release it reads (`navigator:{app}` outside its shared fleet), and `bundles`,
 * the apps of its shared fleet whose code it bundles (their cargo is the page view's)
 */
export type ServerModuleApps = { imports: string[]; bundles: string[] }

export type ServerModuleOptions = {
  options: BuildServerOptions
  project: MarinerProject
  /** The app's cargo mode (its config's, else the build's) */
  cargo: CargoMode
  /** In a shared fleet: every app's cargo mode (the code of the fleet's apps it imports is bundled, cargo too) */
  fleetCargo?: Record<string, CargoMode>
  /** The runs of the app's cargo, shared with its browser build (which then has the same `build` data) */
  runs: Map<string, CargoResult>
  /**
   * The shared fleet, when the app is in one. The server module is then built as the fleet's browser build is:
   * from the fleet's common root (Vue's scoped style ids hash the path from it), with every app's plugins (each name
   * once), the fleet's PostCSS config, public files and Vite options (the fleet config's `defaults`; none of an app's
   * own, as the fleet build), the dist dir's base (`import.meta.env.BASE_URL`), and the assets named in `chunks/`
   */
  fleet?: Pick<ResolvedFleetGroup, 'name' | 'projects'>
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
 * one per page view (`pageViewModule`), and an import of another app (`navigator:{app}`): in its shared fleet
 * (`fleet`) that app's navigator, bundled as the fleet's browser build bundles it (each fleet app's code with its own
 * facades), else a module that looks the app's module up at each use (`SERVER_NAVIGATOR_PREFIX`: the module of the
 * release the page view runs, which the renderer loads; `render/code.ts`), CommonJS in a build (a bundle reads a
 * named import of it at each use) and ESM in `sail dev`'s SSR environment. `source` (the built server module, not
 * `sail dev`'s SSR environment): the facade names the module as the source of the app's definitions and the entry
 * exports its URL (`SERVER_MODULE_SOURCE`), so the render service keeps two releases' definitions apart. Its `api`:
 * the apps the module reads at render time and those it bundles (`ServerModuleApps`)
 */
export const serverModulePlugin = (
  project: MarinerProject,
  { source = false, fleet }: { source?: boolean; fleet?: MarinerProject[] } = {},
): Plugin & { api: ServerModuleApps } => {
  const app = project.mariner!
  const apps = (fleet ?? [project]).map((one) => ({
    name: one.mariner!,
    root: normalizePath(one.root),
    navigator: normalizePath(path.join(one.root, one.navigator ?? '')),
  }))
  // The longest root first: an app nested in another's folder is its own
  apps.sort((a, b) => b.root.length - a.root.length)
  /** The fleet app whose own code (not `node_modules`) the importer is, if any */
  const ownerOf = (importer: string | undefined) =>
    importer && !importer.includes('/node_modules/')
      ? apps.find((one) => importer.startsWith(`${one.root}/`))?.name
      : undefined
  const made = [LIGHTHOUSE_FACADE_PREFIX, HELM_FACADE_PREFIX, REACT_DOM_CLIENT_ID, PAGE_VIEW_PREFIX]
  const facadeOf = (source: string, owner: string) =>
    source === LIGHTHOUSE_SPECIFIER ? lighthouseFacadeId(owner) : source === HELM_SPECIFIER ? helmFacadeId(owner) : null
  const rootOf = (name: string) => apps.find((one) => one.name === name)?.root ?? normalizePath(project.root)
  const imports = new Set<string>()
  const bundles = new Set<string>()
  let serving = false
  return {
    name: 'mariner-server-module',
    enforce: 'pre',
    api: {
      get imports() {
        return [...imports].sort()
      },
      get bundles() {
        return [...bundles].sort()
      },
    },
    configResolved(config) {
      serving = config.command === 'serve'
    },
    buildStart() {
      imports.clear()
      bundles.clear()
    },
    resolveId: {
      filter: {
        id: /^(?:navigator:|mariner-fe\/(?:navigator\/(?:vue|react|preact|svelte|solid|lit)|lighthouse|helm)$|react-dom(?:\/client)?$|vue-router$|pinia$|svelte(?:\/|$)|lit-html(?:\/|$)|@lit\/reactive-element(?:\/|$)|@tanstack\/router-core\/isServer$)/,
      },
      handler(source, importer) {
        // What the modules made here import (a facade's core, the stub's react-dom): the app's install, bundled
        if (importer && made.some((prefix) => importer.startsWith(prefix))) {
          const resolved = SERVER_ENTRIES[source] ?? source
          const owner = importer.startsWith(PAGE_VIEW_PREFIX) ? importer.slice(importer.lastIndexOf(':') + 1) : app
          return this.resolve(resolved, path.join(rootOf(owner), '__mariner_server__.js'), { skipSelf: true })
        }
        if (source === REACT_DOM_CLIENT) return REACT_DOM_CLIENT_ID
        if (SVELTE_MODULE.test(source)) {
          const from = importer ?? path.join(project.root, '__mariner_server__.js')
          return svelteServerFile(async (id) => this.resolve(id, from, { skipSelf: true }), source)
        }
        if (LIT_MODULE.test(source)) {
          if (serving) return null
          return litServerFile(async (id) => this.resolve(id, importer, { skipSelf: true }), source)
        }
        if (source === TANSTACK_IS_SERVER) {
          if (serving) return null
          return tanstackServerFile(async (id) => this.resolve(id, importer, { skipSelf: true }))
        }
        if (source.startsWith(NAVIGATOR_MODULE_PREFIX)) {
          const other = source.slice(NAVIGATOR_MODULE_PREFIX.length)
          const local = apps.find((one) => one.name === other)
          if (local) {
            if (other !== app) bundles.add(other)
            return local.navigator
          }
          imports.add(other)
          return `${SERVER_NAVIGATOR_PREFIX}${other}`
        }
        const server = SERVER_ENTRIES[source]
        if (server) return this.resolve(server, importer, { skipSelf: true })
        const owner = ownerOf(importer)
        if (!owner) return null
        if (PAGE_VIEW[source]) return pageViewId(owner, source)
        return facadeOf(source, owner)
      },
    },
    load: {
      filter: {
        id: prefixFilter(
          LIGHTHOUSE_FACADE_PREFIX,
          HELM_FACADE_PREFIX,
          REACT_DOM_CLIENT_ID,
          PAGE_VIEW_PREFIX,
          SERVER_NAVIGATOR_PREFIX,
        ),
      },
      async handler(id) {
        if (id === REACT_DOM_CLIENT_ID) return reactDomClientStub
        if (id.startsWith(PAGE_VIEW_PREFIX)) return pageViewModule(id)
        if (id.startsWith(SERVER_NAVIGATOR_PREFIX)) {
          const other = id.slice(SERVER_NAVIGATOR_PREFIX.length)
          const code = await import('../render/code')
          return serving
            ? code.devNavigatorModule(other, VITE_SSR_EXPORTS)
            : { code: code.serverNavigatorModule(other), moduleType: 'js' }
        }
        if (id.startsWith(LIGHTHOUSE_FACADE_PREFIX)) {
          return lighthouseFacade(id.slice(LIGHTHOUSE_FACADE_PREFIX.length), LIGHTHOUSE_SPECIFIER, { source })
        }
        if (id.startsWith(HELM_FACADE_PREFIX)) {
          const { helmFacade } = await import('../helm/facade-code')
          return helmFacade(id.slice(HELM_FACADE_PREFIX.length), HELM_SPECIFIER, { source })
        }
        return null
      },
    },
    transform: {
      filter: { code: /export\s*\*\s*from\s*['"]navigator:/ },
      handler(code, id) {
        const found = EXPORT_ALL_NAVIGATOR.exec(code)
        if (!found) return null
        const file = path.relative(project.root, id.split('?')[0]).split(path.sep).join('/')
        this.error(
          Object.assign(new Error(SERVER_NAVIGATOR_EXPORT_ALL(ownerOf(id) ?? app, found[2], file)), {
            stack: undefined,
          }),
        )
      },
    },
  }
}

/** The exports object of a module Vite's module runner evaluates (`vite/module-runner`'s `ssrModuleExportsKey`) */
export const VITE_SSR_EXPORTS = '__vite_ssr_exports__'

/** The plugin that adds the entry's source URL to a built server module (`SERVER_MODULE_SOURCE`) */
export const serverModuleSource = (project: MarinerProject): Plugin => {
  const entry = normalizePath(path.join(project.root, project.navigator ?? ''))
  return {
    name: 'mariner-server-module-source',
    transform: {
      filter: { id: new RegExp(`^${escapeRegExp(entry)}$`) },
      handler: (code: string) => ({
        code: `${code}\nexport const ${SERVER_MODULE_SOURCE} = import.meta.url\n`,
        map: null,
      }),
    },
  }
}

/**
 * The export conditions a server module resolves dependencies with: the web-standard edge builds first (`edge-light`:
 * React's `server.edge.js`, no Node API and no `MessageChannel` held open), else the browser's (a dependency's build
 * without Node APIs), as for a web worker
 */
export const SERVER_CONDITIONS = ['edge-light', 'module', 'browser', 'development|production'] as const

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
    const loaded = await loadFleetConfigs(options.env, module.fleet.projects)
    const configs = loaded.map((one) => one.config)
    if (!configs.some((config) => config.mariner === app)) {
      throw new Error(`${app}: its mariner.config could not be loaded for the server build`)
    }
    const fleet = fleetResolve(loaded.map(({ root, config }) => ({ root, resolve: config.resolve })))
    const vite = await fleetVite(module.fleet, fleet.resolve)
    return {
      vite,
      plugins: [...fleet.plugins, ...mergeFleetPlugins(configs), resolveFleetPublicAssets(module.fleet.projects)],
      root: findCommonRoot(module.fleet.projects.map((one) => one.root)),
      build: serverBuildOptions(vite),
    }
  }
  const config = (await loadMarinerConfigFile(options.env, project.root))?.config
  if (!config) throw new Error(`${app}: its mariner.config could not be loaded for the server build`)
  const { mariner: _name, mountId: _mountId, shared: _shared, cargo: _cargo, ...vite } = withoutSsrFlag(config)
  return { vite, plugins: vite.plugins ?? [], root: project.root, build: serverBuildOptions(vite) }
}

/** The `build` options a server build takes of the browser build's */
const serverBuildOptions = ({ build }: UserConfig): UserConfig['build'] => {
  const { lib: _lib, rolldownOptions: _rolldown, manifest: _manifest, ...options } = build ?? {}
  return options
}

export const buildServerModule = async (module: ServerModuleOptions): Promise<BuiltServerModule> => {
  const { options, project } = module
  const app = project.mariner!
  const { vite, plugins, root, build: appBuild } = await browserOptions(module)
  // In a shared fleet, the fleet's apps it imports are bundled (as in the fleet's browser build), with their facades,
  // histories and cargo
  const projects = module.fleet?.projects ?? [project]
  const server = serverModulePlugin(project, { source: true, ...(module.fleet && { fleet: projects }) })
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
      // The only imports a server module keeps
      nodeBuiltins(),
      ...plugins,
      appAdapters(projects),
      vueTypes(),
      helmModules(projects),
      server,
      serverModuleSource(project),
      resolveCargo({
        projects,
        cargo: module.fleet && module.fleetCargo ? module.fleetCargo : { [app]: module.cargo },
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
      outDir: buildDistRoot(options),
      emptyOutDir: false,
      manifest: false,
      ssrManifest: false,
      copyPublicDir: false,
      target: 'es2022',
      rolldownOptions: {
        input: entry,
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
  return { file: path.posix.basename(chunk.fileName), ...server.api }
}

/** A built server module: its file (relative to the app's dir) and the apps it needs at render time */
export type BuiltServerModule = { file: string } & ServerModuleApps
