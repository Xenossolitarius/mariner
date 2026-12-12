import path from 'node:path'
import { isPageBase } from '../server/proxy/options'
import { rootBaseOfUrl } from '../server/render/http-renderer'
import { renderOrigin } from '../server/render/page'
import { urlBase } from '../server/utils/url'
import { marinerPackage } from '../utils/package-root'
import type { NuxtServeOptions, NuxtServerOptions } from './server'

// `mariner-fe/nuxt` (server rendering, experimental): a Nuxt 4 module, `modules: ['mariner-fe/nuxt']` with its options
// under `mariner`. It registers `<MarinerIsland>` (Mariner's islands in Vue templates, rendered on the server), adds
// the island runtime's script to every page, and writes a Nitro plugin into the server build that renders each
// request's islands: with `dist`, in the Nuxt server's own process (`createMarinerRenderer` over a `sail build` dir on
// disk; with `serve`, that dir's files are served under `/{rootBase}/` too), else over HTTP (`url`, else
// `MARINER_RENDER_URL` at run time: a Mariner server's render endpoint). It imports nothing of Nuxt, Nitro or h3: Nuxt
// calls a module with its options and the Nuxt instance, and the code it writes imports Nuxt's composables from
// `#imports`

export type { HeadInput, IslandData, MarinerIslandComponent, MarinerIslandProps } from './runtime/component'
export type { NuxtIslandAnswer, NuxtIslandRequest } from './context'
export type { NuxtServeOptions, NuxtServerOptions } from './server'

export type MarinerNuxtOptions = {
  /**
   * In process: where `sail build` wrote, against Nuxt's `rootDir` (`sail serve --dist`): `{dist}/{rootBase}` is read at
   * run time (the server needs it beside it), each app's server module and built cargo imported from it. Without it,
   * the islands render over HTTP (`url`)
   */
  dist?: string
  /**
   * Over HTTP: a Mariner server's render endpoint (`https://mariner.internal/mfe/_mariner/render`). Default:
   * `MARINER_RENDER_URL` in the server's environment at run time (none: the islands mount in the browser). Not with
   * `dist`
   */
  url?: string
  /**
   * Over HTTP: the endpoint's secret. Written into the server build: give `MARINER_RENDER_SECRET` in the server's
   * environment instead (read at run time)
   */
  secret?: string
  /**
   * Over HTTP: the request headers sent along with each call. Default: `cookie`, `mariner-release`, `accept-language`,
   * `user-agent`
   */
  forwardHeaders?: string[]
  /**
   * Over HTTP: a Unix domain socket every call connects to (`sail serve --render --socket`, Mariner on the same host),
   * `url` naming the path and the `Host`. Default: `MARINER_RENDER_SOCKET` in the server's environment at run time. Node
   * presets only (an edge preset calls `url`, with one warning)
   */
  socket?: string
  /**
   * Over HTTP with `socket`: the size each connection's buffers are raised to where the system's are lower (bytes;
   * `false`: the system's). Default: `MARINER_RENDER_SOCKET_BUFFER` at run time, else 128 KiB (node:ffi, Node 26)
   */
  socketBuffer?: number | false
  /**
   * `sail build --rootBase`: the dir is `{dist}/{rootBase}`, its URLs under `/{rootBase}/` (over HTTP, default: the one
   * `url` names)
   */
  rootBase?: string
  /**
   * The origin the browser loads the dir from (`https://cdn.example.com`, no path): the islands' `src`, the
   * stylesheets and the island runtime's script. None: root-relative (the page's own origin: `serve`, or a proxy)
   */
  origin?: string
  /** Serve the dir's files under `/{rootBase}/` from the Nuxt server (a Node preset; needs a `rootBase`). Off by default */
  serve?: boolean
  /** The pages' Helm base (`/shop`): the apps' routes match the page's path under it. An island's `base` wins */
  base?: string
  /**
   * An island that redirects while it renders (a route guard, a loader's `redirect()`) redirects the visitor: the page
   * is answered `302` with the island's target, through `navigateTo` (default `false`: the page goes out, the island's
   * app navigates in the browser)
   */
  islandRedirects?: boolean
  /** The island runtime's script on every page (`app.head`): default on */
  runtime?: boolean
  /** Overrides (the forwarded `mariner-release` header and `mariner_release` cookie). Off by default */
  overrides?: boolean
  /**
   * With overrides, only values signed with this secret. Written into the server build: give
   * `SAIL_OVERRIDE_SECRET` in the server's environment instead (read at run time)
   */
  overrideSecret?: string
  /** Canaries, by app, in place of the dir's `canary.json` */
  canary?: NuxtServerOptions['canary']
  /** How long what it read of the dir is used before it reads it again, in ms. Default 1000 */
  releaseTtl?: number
  /**
   * How long a call may take, in ms: past it, the islands keep their fallbacks. Default: in process 3000, over HTTP
   * `MARINER_RENDER_TIMEOUT` (seconds) at run time, else 1500
   */
  timeout?: number
  /**
   * The cache of islands' renders (`ssr: { cache }` apps): `false` none, else `{ maxSize }` in bytes (64 MiB) and
   * `store`, a spec (`redis://host:port`, `fs:<dir>`; experimental) of a store shared between processes behind each
   * one's own (unstorage installed; the options go into the server build: a spec, never a store object)
   */
  cache?: false | { maxSize?: number; store?: string; storeTimeout?: number }
  /** Render threads (`createMarinerRenderer`'s `threads`) */
  threads?: number
  /**
   * In `nuxt dev`, without `url` (`MARINER_RENDER_URL`): the islands render through a `sail dev` running on this
   * machine (found by itself; its sources, no build), which also gives each page the island runtime and its import map;
   * `dist` only while none runs. Default on; `false`: the options as in production
   */
  dev?: boolean
}

/** What Nuxt gives a module: the parts it reads and changes (a structural view of Nuxt 4's instance) */
export type NuxtLike = {
  options: {
    rootDir: string
    buildDir: string
    dev?: boolean
    mariner?: MarinerNuxtOptions
    build: { transpile: (string | RegExp | ((...args: never[]) => unknown))[]; templates: NuxtTemplateLike[] }
    vue: { compilerOptions: { isCustomElement?: (tag: string) => boolean } }
    app: { head: { script?: Record<string, unknown>[] } }
  }
  hook: (name: string, run: (...args: never[]) => unknown) => unknown
}

type NuxtTemplateLike = { filename: string; getContents: () => string; write?: boolean }

/** What Nuxt's `components:extend` hook gets: the components it registers (the fields Nuxt reads) */
type ComponentLike = Record<string, unknown> & { pascalName: string }

/**
 * What Nuxt's `nitro:config` hook gets: the parts of Nitro's config the module adds to (Nitro 2's `externals`, Nuxt 4;
 * Nitro 3's `noExternals` and `traceDeps`, Nuxt 5)
 */
export type NitroConfigLike = {
  plugins?: string[]
  handlers?: { route: string; handler: string; method?: string }[]
  externals?: { external?: (string | RegExp | ((id: string) => boolean))[]; traceInclude?: string[] }
  noExternals?: boolean | (string | RegExp)[]
  traceDeps?: (string | RegExp)[]
}

/** The custom elements Vue's compiler must leave to the browser */
const ELEMENTS = new Set(['mariner-island', 'mariner-swap'])

/** The Nitro plugin's and the `serve` handler's files in Nuxt's build dir (Nitro 2 takes a plugin by its path) */
const SERVER_PLUGIN = 'mariner/nitro-plugin.mjs'
const SERVE_HANDLER = 'mariner/serve.mjs'

/** The options, checked: a `TypeError` naming what is wrong */
export const checkNuxtOptions = (options: MarinerNuxtOptions) => {
  if (options.dist !== undefined && (typeof options.dist !== 'string' || !options.dist)) {
    throw new TypeError("[mariner] nuxt: dist is where sail build wrote (mariner: { dist: '../mfe/dist' })")
  }
  if (options.dist !== undefined && options.url !== undefined) {
    throw new TypeError(
      '[mariner] nuxt: dist and url are both given: dist renders in the Nuxt server’s process, url calls a Mariner server’s render endpoint; give one',
    )
  }
  if (options.url !== undefined && !/^https?:\/\/[^/]/.test(options.url)) {
    throw new TypeError('[mariner] nuxt: url is the http(s) URL of a render endpoint (…/_mariner/render)')
  }
  if (options.serve && options.dist === undefined) {
    throw new TypeError('[mariner] nuxt: serve needs dist: it serves the dir sail build wrote')
  }
  if (options.rootBase !== undefined && (typeof options.rootBase !== 'string' || /[?#\s]/.test(options.rootBase))) {
    throw new TypeError('[mariner] nuxt: rootBase is a path segment (mfe), as sail build --rootBase')
  }
  if (options.serve && !options.rootBase) {
    throw new TypeError('[mariner] nuxt: serve needs a rootBase: the paths under /{rootBase}/ are Mariner’s')
  }
  if (options.base !== undefined && !isPageBase(options.base)) {
    throw new TypeError("[mariner] nuxt: base is a path starting with / (no query or hash), or ''")
  }
  if (options.islandRedirects !== undefined && typeof options.islandRedirects !== 'boolean') {
    throw new TypeError('[mariner] nuxt: islandRedirects is a boolean')
  }
  try {
    renderOrigin(options.origin)
  } catch (error) {
    throw new TypeError(`[mariner] nuxt: ${(error as Error).message}`, { cause: error })
  }
  const store = options.cache ? (options.cache as { store?: unknown }).store : undefined
  if (store !== undefined && (typeof store !== 'string' || !store.trim())) {
    throw new TypeError(
      '[mariner] nuxt: cache.store is a spec (redis://host:port, fs:<dir>): the options go into the server build, a store object cannot',
    )
  }
}

/** The component's module, written into Nuxt's build dir: the factory over Nuxt's composables */
export const islandTemplate = (component: string) =>
  [
    "import { navigateTo, useAsyncData, useHead, useRequestEvent } from '#imports'",
    `import { createIslandComponent } from ${JSON.stringify(component)}`,
    'export default createIslandComponent({ navigateTo, useAsyncData, useHead, useRequestEvent })',
    '',
  ].join('\n')

/** Its declarations: `<MarinerIsland>`'s props in templates */
export const ISLAND_TYPES = [
  "import type { MarinerIslandComponent } from 'mariner-fe/nuxt'",
  'declare const MarinerIsland: MarinerIslandComponent',
  'export default MarinerIsland',
  '',
].join('\n')

/** The Nitro plugin's module: the Mariner server made from the options, on every request */
export const pluginModule = (server: string, options: NuxtServerOptions) =>
  [
    `import { marinerNitroPlugin } from ${JSON.stringify(server)}`,
    `export default marinerNitroPlugin(${JSON.stringify(options)})`,
    '',
  ].join('\n')

/** The `serve` handler's module */
export const serveModule = (server: string, options: NuxtServeOptions) =>
  [
    `import { marinerServeHandler } from ${JSON.stringify(server)}`,
    `export default marinerServeHandler(${JSON.stringify(options)})`,
    '',
  ].join('\n')

/** mariner-fe's files in Nitro's server build: left to Node (it imports server modules and render threads itself) */
export const marinerExternal = (root: string) => {
  const own = `${root.replace(/\\/g, '/')}/`
  const external = (id: string) => {
    const file = id.replace(/\\/g, '/')
    return file.startsWith(own) || file.startsWith('mariner-fe/') || /[/]node_modules[/]mariner-fe[/]/.test(file)
  }
  // Over Nuxt's `build.transpile` entries (Nuxt adds a module's own package there, which Nitro would bundle)
  return Object.assign(external, { score: 1e5 })
}

/**
 * mariner-fe left to Node in Nitro 3's server build (Nuxt 5): Nitro 3 bundles every dependency `traceDeps` does not
 * name, and Nuxt 5 makes each `build.transpile` entry a `noExternals` one, the module's own package among them
 * (`mariner-fe`, which Nitro finds anywhere in an id: every file of the package). The entries that would take the
 * server entry are dropped, and the package is named in `traceDeps` (traced into the output with what it imports; in
 * `nuxt dev` imported from where it is)
 */
export const traceMariner = (config: NitroConfigLike, root: string) => {
  const entries = ['mariner-fe/nuxt/server', `${root.replace(/\\/g, '/')}/dist/nuxt/server.mjs`]
  const takes = (rule: string | RegExp) =>
    entries.some((entry) => {
      if (typeof rule === 'string') return entry.includes(rule.replace(/\\/g, '/'))
      rule.lastIndex = 0
      return rule.test(entry)
    })
  if (Array.isArray(config.noExternals)) config.noExternals = config.noExternals.filter((rule) => !takes(rule))
  config.traceDeps ??= []
  if (!config.traceDeps.includes('mariner-fe')) config.traceDeps.push('mariner-fe')
}

/**
 * The render threads' script (`threads`; `render/pool-node.ts` `threadFile`): a path a `new Worker` is given, which no
 * import names, so Nitro's tracing leaves it out of the server build unless it is told the file. It brings what it
 * imports with it
 */
const threadScript = () => path.join(marinerPackage().root, 'dist', 'server', 'render', 'thread.mjs')

/** Nitro 3's config (Nuxt 5): no `externals`, its rules in `noExternals` and `traceDeps` */
const onNitro3 = (config: NitroConfigLike) =>
  config.externals === undefined && (config.traceDeps !== undefined || config.noExternals !== undefined)

/** The Nuxt module: `modules: ['mariner-fe/nuxt']`, `mariner: { dist, rootBase, origin }` */
const marinerNuxt = (inline: MarinerNuxtOptions, nuxt: NuxtLike) => {
  const options: MarinerNuxtOptions = { ...nuxt.options.mariner, ...inline }
  checkNuxtOptions(options)
  const rootBase = (options.rootBase ?? rootBaseOfUrl(options.url))?.replace(/^\/+|\/+$/g, '')
  const root = urlBase(rootBase)
  const dist = options.dist === undefined ? undefined : path.resolve(nuxt.options.rootDir, options.dist)
  const origin = renderOrigin(options.origin)
  const runtimeDir = path.join(marinerPackage().root, 'dist', 'nuxt', 'runtime')

  // Vite bundles the component with the app (one Vue): its file and what it imports
  nuxt.options.build.transpile.push(runtimeDir)
  nuxt.options.build.templates.push(
    {
      filename: 'mariner/island.mjs',
      getContents: () => islandTemplate(path.join(runtimeDir, 'component.mjs')),
      write: true,
    },
    { filename: 'mariner/island.d.ts', getContents: () => ISLAND_TYPES, write: true },
  )
  nuxt.hook('components:extend', (components: ComponentLike[]) => {
    const filePath = path.join(nuxt.options.buildDir, 'mariner', 'island.mjs')
    components.push({
      pascalName: 'MarinerIsland',
      kebabName: 'mariner-island-component',
      export: 'default',
      filePath,
      shortPath: filePath,
      chunkName: 'components/mariner-island',
      prefetch: false,
      preload: false,
      global: false,
      mode: 'all',
      priority: 1,
      meta: {},
    })
  })

  // `<mariner-island>` and `<mariner-swap>` are the browser's elements, never components
  const compiler = nuxt.options.vue.compilerOptions
  const previous = compiler.isCustomElement
  compiler.isCustomElement = (tag) => ELEMENTS.has(tag) || !!previous?.(tag)

  // `nuxt dev`: the plugin writes the runtime's script into each page (a sail dev found then, or not)
  const development = !!nuxt.options.dev && options.dev !== false
  const runtime = `${origin}${root}/mariner-island.js`
  if (options.runtime !== false && !development) {
    const script = (nuxt.options.app.head.script ??= [])
    script.push({ type: 'module', async: true, src: runtime, key: 'mariner-island' })
  }

  const server: NuxtServerOptions = {
    ...(dist !== undefined && { dist }),
    ...(options.url !== undefined && { url: options.url }),
    ...(options.secret !== undefined && { secret: options.secret }),
    ...(options.forwardHeaders !== undefined && { forwardHeaders: options.forwardHeaders }),
    ...(options.socket !== undefined && { socket: options.socket }),
    ...(options.socketBuffer !== undefined && { socketBuffer: options.socketBuffer }),
    ...(rootBase !== undefined && { rootBase }),
    ...(origin && { origin }),
    ...(options.base !== undefined && { base: options.base }),
    ...(options.islandRedirects && { islandRedirects: true }),
    ...(options.overrides !== undefined && { overrides: options.overrides }),
    ...(options.overrideSecret !== undefined && { overrideSecret: options.overrideSecret }),
    ...(options.canary !== undefined && { canary: options.canary }),
    ...(options.releaseTtl !== undefined && { releaseTtl: options.releaseTtl }),
    ...(options.timeout !== undefined && { timeout: options.timeout }),
    ...(options.cache !== undefined && { cache: options.cache }),
    ...(options.threads !== undefined && { threads: options.threads }),
    ...(development && { dev: true, ...(options.runtime !== false && { runtime }) }),
  }
  // By its export: Nitro leaves it to Node (traced into the output with what it imports)
  const serverFile = 'mariner-fe/nuxt/server'
  const serve: NuxtServeOptions | undefined = options.serve
    ? {
        dist: dist!,
        rootBase: rootBase!,
        ...(options.overrides !== undefined && { overrides: options.overrides }),
        ...(options.overrideSecret !== undefined && { overrideSecret: options.overrideSecret }),
        ...(options.canary !== undefined && { canary: options.canary }),
        ...(options.releaseTtl !== undefined && { releaseTtl: options.releaseTtl }),
      }
    : undefined
  nuxt.options.build.templates.push({
    filename: SERVER_PLUGIN,
    getContents: () => pluginModule(serverFile, server),
    write: true,
  })
  if (serve) {
    nuxt.options.build.templates.push({
      filename: SERVE_HANDLER,
      getContents: () => serveModule(serverFile, serve),
      write: true,
    })
  }
  // Threads render the dir on disk: none over HTTP
  const traced = options.threads && dist !== undefined ? [threadScript()] : []
  nuxt.hook('nitro:config', (config: NitroConfigLike) => {
    config.plugins ??= []
    config.plugins.push(path.join(nuxt.options.buildDir, SERVER_PLUGIN))
    if (onNitro3(config)) {
      traceMariner(config, marinerPackage().root)
      config.traceDeps!.push(...traced)
    } else {
      config.externals ??= {}
      config.externals.external ??= []
      config.externals.external.push(marinerExternal(marinerPackage().root))
      if (traced.length) (config.externals.traceInclude ??= []).push(...traced)
    }
    if (!serve) return
    config.handlers ??= []
    config.handlers.push({ route: `${root}/**`, handler: path.join(nuxt.options.buildDir, SERVE_HANDLER) })
  })
}

/** What Nuxt reads of a module before it calls it: its name and the key of its options in `nuxt.config` */
marinerNuxt.getMeta = () =>
  Promise.resolve({ name: 'mariner-fe/nuxt', configKey: 'mariner', compatibility: { nuxt: '>=4.0.0' } })

export default marinerNuxt
