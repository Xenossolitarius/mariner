import { normalizePath, type Plugin, type TransformResult } from 'vite'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES, CARGO_DATA_PREFIX, CARGO_INLINE_NAME, CARGO_VIRTUAL_MODULE, CARGO_RESOLVED_ID } from '../../constants'
import { cargoModeOf, type CargoModes, SSR_OPTION_RENAMED } from '../../config/cargo'
import type { MarinerProject } from '../../setup'
import { findCargoFile, loadCargo } from '../cargo'
import { escapeRegExp, urlBase } from '../utils/paths'
import { prefixFilter } from '../utils/vite'

export { hasCargo } from '../cargo'
export type { CargoMode, CargoModes } from '../../config/cargo'

export type ResolveCargoOptions = {
  projects: MarinerProject[]
  /**
   * How a build delivers each app's cargo: one mode for every app, or one per app name (an app not named:
   * `build`). `build` (the default) runs the cargo when its module loads and puts the data in the code (dev:
   * on every page load); `runtime` re-exports the default of `/{rootBase}/{app}/cargo-data.js`, which `sail
   * serve` answers per request; `inline` reads the constant the build declares on the first line of the app's
   * `navigator.js` (`navigatorOutput`), whose data `sail serve` fills in per request. Neither runs the cargo. `page`
   * (server rendering, experimental): the cargo the page embeds, else `null` (a server module: the page view's value),
   * with or without a `cargo.ts`; dev (`sail dev`) runs its `cargo.ts`, when it has one, for a page that embeds none
   * (sample data, never built)
   */
  cargo?: CargoModes
  /** Base path the navigators are served from; runtime cargo is imported from `/{rootBase}/{app}/cargo-data.js` */
  rootBase?: string
  /**
   * Called after each run of an app's cargo (dev: every page load), with how long it took. A failure is
   * reported here, as `error`, instead of as a warning of the plugin
   */
  onRun?: (run: CargoRun) => void
  /**
   * Server rendering (experimental), the browser build: the apps (`ssr: true`) whose `useCargo()` reads the cargo the
   * page embeds for them (`<script type="application/json" data-mariner="cargo" data-app>`, read once) before their
   * mode's delivery: `runtime` imports `cargo-data.js` only without it (a dynamic import, top-level await), `inline`
   * reads the constant. `build` apps keep the data in the code (the server module has the same). Dev (`sail dev`, any
   * mode): the embedded cargo, else a run of the cargo (a module of its own, imported only then), so a page the preview
   * rendered on the server runs it once, for the server render. Their Vite server's SSR environment (the preview's
   * server render) reads the page view's value, as a server module with `runtime` cargo does
   */
  rendered?: string[]
  /**
   * Server rendering (experimental): this is an app's server build (`server-[hash].mjs`). `useCargo()` is a call there:
   * `build` cargo the data, `runtime` and `inline` cargo the page view's value (`runRender`'s scope), `null` outside
   * one. A call outside every function of a module reads no page view (the module runs once per process): `onWarning`
   */
  server?: boolean
  /**
   * The runs of the apps' cargo, shared by the builds of one app (its server build, then its browser build): a run
   * there is used as it is, a run made goes there, so both builds have the same `build` data. Dev never shares them
   */
  runs?: Map<string, CargoResult>
  /** A server build's finding (`ssr-cargo`: a top-level `useCargo()` with per-request cargo); else a plugin warning */
  onWarning?: (warning: { app: string; message: string }) => void
}

/** One run of an app's cargo */
export type CargoRun = { app: string; ms: number; error?: string }

/** The last run of an app's cargo: its data (`null` when it failed), how long it took, when it ended */
export type CargoResult = { data: unknown; ms: number; at: number; error?: string }

/**
 * The plugin's `api`: what it knows about each app's cargo, without running it (the dev server's preview
 * pages show the data the last page load got)
 */
export type ResolveCargoApi = {
  /** The app has a `cargo.ts`/`cargo.js` */
  hasCargo: (app: string) => boolean
  /** Its last run (dev: the last page load's); none before the first */
  lastRun: (app: string) => CargoResult | undefined
  /**
   * Runs the app's cargo now (dev: a preview page's server render, once per page view) and records it as its last
   * run, watching the files it ran; undefined for an app without cargo. Never rejects: a failure is `error`
   */
  run: (app: string) => Promise<CargoResult | undefined>
}

/**
 * `useCargo()` and `useCargo<Type>()` (type arguments are stripped later, by the TS transform). Not a member's
 * (`cargo.useCargo()`) nor a definition (`get useCargo() {`: Vue's development `<script setup>` returns a JavaScript
 * component's imports as getters; `function useCargo() {`)
 */
const CARGO_CALL = /(?<![\w$.])useCargo\s*(?:<[^>]*>\s*)?\(\s*\)(?!\s*\{)/g
const CARGO_IMPORT_NAME = '__mariner_cargo__'

/** A file's real path (Vite reports what cargo imports by it), or the path itself once it is deleted */
const realFile = (file: string) => {
  try {
    return fs.realpathSync(file)
  } catch {
    return path.normalize(file)
  }
}

/** The virtual module holding one app's cargo data */
const cargoModuleId = (root: string) => `${CARGO_RESOLVED_ID}?root=${encodeURIComponent(root)}`

/** A module's id as Vite gives it to hooks: the real path, with `/` */
const moduleFile = (file: string) => normalizePath(realFile(file))

/** The module running an app's cargo for a dev page that embeds none (an `ssr` app's: `rendered`) */
const RUN_PARAM = 'run'

/** The cargo module of a browser build with `build` cargo: the data */
const buildCargoModule = (data: unknown) => `export default ${JSON.stringify(data)}`

export function resolveCargo(options: ResolveCargoOptions): Plugin<ResolveCargoApi> {
  // 2.x's `ssr: true` is `cargo: 'runtime'`
  if ('ssr' in options) throw new TypeError(SSR_OPTION_RENAMED('resolveCargo'))
  // Project root → its cargo file
  const cargoByRoot = new Map<string, string>()
  for (const project of options.projects) {
    const cargoPath = findCargoFile(project.root)
    if (cargoPath) cargoByRoot.set(project.root, cargoPath)
  }
  const appByRoot = new Map(options.projects.map((project) => [project.root, project.mariner]))
  const modeOfRoot = (root: string) => cargoModeOf(options.cargo, appByRoot.get(root))
  // The innermost app first: one app's folder may hold another's
  const roots = [...appByRoot.keys()].sort((a, b) => b.length - a.length)
  // Inline: each app's navigator file → its root. The navigator imports the cargo module itself, so the module
  // is in the entry chunk, next to the constant the build declares there (a lazy chunk using useCargo() too
  // imports it from navigator.js). A server module has no constant
  const inlineEntries = new Map<string, string>()
  for (const project of options.server ? [] : options.projects) {
    if (project.navigator && cargoByRoot.has(project.root) && modeOfRoot(project.root) === 'inline') {
      inlineEntries.set(moduleFile(path.join(project.root, project.navigator)), project.root)
    }
  }
  // Project root → the files its cargo ran last time (the cargo file and what it imports)
  const filesByRoot = new Map<string, Set<string>>()
  // App → its cargo's last run (shared with the app's other build: `runs`)
  const lastRuns = options.runs ?? new Map<string, CargoResult>()
  const rendered = new Set(options.rendered)
  const appsWithCargo = new Set([...cargoByRoot.keys()].map((root) => appByRoot.get(root)))
  let mode = 'production'
  // This Vite's `env`: the app's code's `MARINER_` variables (its `.env` files and the process's), for the cargo's runs
  let env: Record<string, unknown> | undefined
  // Dev: the server's watcher (a run outside a hook watches its files through it)
  let serving = false
  let watch: ((files: string[]) => void) | undefined
  // Server rendering's code (experimental), loaded only by its builds: every other build stays as small
  let topLevelCheck: Awaited<ReturnType<typeof import('../render/top-level').topLevelCargoCheck>> | undefined
  const renderCode = () => import('../render/code')

  /** Runs an app's cargo: its last run, its files watched (dev: a change reloads the page) */
  const runCargo = async (root: string, cargoPath: string, app: string, warn?: (message: string) => void) => {
    const started = performance.now()
    const { data, files, error } = await loadCargo(cargoPath, root, mode, env)
    const ms = Math.round(performance.now() - started)
    filesByRoot.set(root, new Set(files.map(realFile)))
    // Not fatal: the app loads without its data, and in dev the next page load tries again
    const reason = !error ? undefined : error instanceof Error ? error.message : JSON.stringify(error)
    const run: CargoResult = { data, ms, at: Date.now(), ...(reason !== undefined && { error: reason }) }
    lastRuns.set(app, run)
    if (options.onRun) options.onRun(reason === undefined ? { app, ms } : { app, ms, error: reason })
    else if (reason !== undefined) (warn ?? console.warn)(`cargo of ${app} failed, useCargo() returns null: ${reason}`)
    return { run, files }
  }

  return {
    name: 'mariner-resolve-cargo',

    api: {
      hasCargo: (app) => appsWithCargo.has(app),
      lastRun: (app) => lastRuns.get(app),
      run: async (app) => {
        const root = options.projects.find((project) => project.mariner === app)?.root ?? ''
        const cargoPath = cargoByRoot.get(root)
        if (cargoPath === undefined) return undefined
        const { run, files } = await runCargo(root, cargoPath, app)
        watch?.(files)
        return run
      },
    },

    configResolved(config) {
      mode = config.mode
      serving = config.command === 'serve'
      env = config.env
    },

    // A server build reads where its modules call useCargo(): the parser first
    async buildStart() {
      if (options.server) topLevelCheck ??= await (await import('../render/top-level')).topLevelCargoCheck()
    },

    resolveId: {
      filter: { id: prefixFilter(CARGO_VIRTUAL_MODULE, CARGO_DATA_PREFIX) },
      handler(id) {
        if (id === CARGO_VIRTUAL_MODULE || id.startsWith(`${CARGO_VIRTUAL_MODULE}?`)) {
          return `${CARGO_RESOLVED_ID}${id.slice(CARGO_VIRTUAL_MODULE.length)}`
        }
        // Runtime: the data is a separate module the serve server produces per request, so the
        // navigator itself is the same for every request
        if (id.startsWith(CARGO_DATA_PREFIX)) {
          const app = id.slice(CARGO_DATA_PREFIX.length)
          return { id: `${urlBase(options.rootBase)}/${app}/${FILES.cargoData}.js`, external: true }
        }
      },
    },

    load: {
      filter: {
        id: [
          prefixFilter(CARGO_RESOLVED_ID),
          ...[...inlineEntries.keys()].map((file) => new RegExp(`^${escapeRegExp(file)}$`)),
        ],
      },
      async handler(id) {
        const inlineRoot = inlineEntries.get(id)
        if (inlineRoot !== undefined) {
          // At the end: imports are hoisted, and the navigator's own lines keep their numbers
          const code = await fsp.readFile(id, 'utf8')
          return `${code}\nimport ${JSON.stringify(`${CARGO_VIRTUAL_MODULE}?root=${encodeURIComponent(inlineRoot)}`)};\n`
        }
        if (!id.startsWith(CARGO_RESOLVED_ID)) return null

        const query = new URLSearchParams(id.slice(CARGO_RESOLVED_ID.length))
        const root = query.get('root') ?? ''
        const cargoPath = cargoByRoot.get(root)
        const app = appByRoot.get(root) ?? ''
        // A server module, or (dev) the SSR environment of an app's Vite server
        const server = options.server || this.environment?.config.consumer === 'server'
        const delivery = modeOfRoot(root)
        if (!cargoPath && delivery !== 'page') return server ? 'export default () => null' : 'export default null'

        // A server module: the page view's value, read per call (dev: the preview's server render ran the cargo for
        // it). A browser build of a `page` app (the page gives its cargo) or an `ssr` app: the page's embedded cargo
        // first, else `null` or the mode's (dev, with a cargo file: else the run module; a `page` app's is sample data)
        if (server || (!query.has(RUN_PARAM) && (delivery === 'page' || rendered.has(app)))) {
          const run =
            serving && cargoPath ? `${CARGO_VIRTUAL_MODULE}?root=${encodeURIComponent(root)}&${RUN_PARAM}` : ''
          const code = (await renderCode()).cargoModuleOf(app, delivery, {
            server,
            serving,
            rendered: rendered.has(app),
            run,
          })
          if (code !== undefined) return code
        }
        if (!cargoPath) return 'export default null'
        if (delivery === 'runtime') {
          return `export { default } from ${JSON.stringify(`${CARGO_DATA_PREFIX}${app}`)}`
        }
        // The constant navigator.js declares on its first line (null until sail serve fills it in)
        if (delivery === 'inline') return `export default ${CARGO_INLINE_NAME}`

        // The app's other build ran it already: the same data in both
        let ran = options.runs?.get(app)
        if (!ran) {
          const { run, files } = await runCargo(root, cargoPath, app, (message) => this.warn(message))
          for (const file of files) this.addWatchFile(file)
          ran = run
        }
        // A function where useCargo() is a call: a server module, an ssr app's browser build (not the run module: data)
        return server || (rendered.has(app) && !query.has(RUN_PARAM))
          ? (await renderCode()).serverCargoModule(app, 'build', ran.data)
          : buildCargoModule(ran.data)
      },
    },

    // Dev: every page load runs the cargo again. Vite keeps a module's code until something
    // invalidates it, so a request for cargo data the browser already got drops the module first.
    // Code no browser got yet is fresh: Vite loads a module's imports ahead of the browser
    // (`preTransformRequests`), and dropping that would run the cargo twice for one page load
    configureServer(server) {
      watch = (files) => server.watcher.add(files)
      // `build` cargo runs per page load in dev, and a `page` app's sample (its run module)
      const perLoad = (root: string) => cargoByRoot.has(root) && ['build', 'page'].includes(modeOfRoot(root))
      if (![...cargoByRoot.keys()].some(perLoad)) return
      const { moduleGraph } = server.environments.client
      const served = new WeakSet<TransformResult>()

      // Added here, not in a returned function: it runs before Vite's own middlewares, which would
      // answer from the module's cached code
      server.middlewares.use((req, res, next) => {
        const at = req.url?.indexOf(CARGO_VIRTUAL_MODULE) ?? -1
        const query = at === -1 ? null : new URLSearchParams(req.url!.slice(at + CARGO_VIRTUAL_MODULE.length))
        const root = query?.get('root') ?? null
        if (root !== null && perLoad(root)) {
          // The cargo module, or an `ssr` app's run module
          const id = `${cargoModuleId(root)}${query!.has(RUN_PARAM) ? `&${RUN_PARAM}` : ''}`
          const mod = moduleGraph.getModuleById(id)
          if (mod?.transformResult && served.has(mod.transformResult)) moduleGraph.invalidateModule(mod)
          res.on('finish', () => {
            const result = moduleGraph.getModuleById(id)?.transformResult
            if (result) served.add(result)
          })
        }
        next()
      })
    },

    // Dev: the cargo file, or a file it imports, changed
    hotUpdate({ file }) {
      if (this.environment.name !== 'client') return
      const changed = realFile(file)
      const roots = [...filesByRoot].filter(([, files]) => files.has(changed)).map(([root]) => root)
      if (roots.length === 0) return

      // Cargo data is in its module's code from load time: drop the module, so it runs the cargo
      // again, and reload the page, which has the old data
      const { moduleGraph } = this.environment
      for (const root of roots) {
        for (const id of [cargoModuleId(root), `${cargoModuleId(root)}&${RUN_PARAM}`]) {
          const mod = moduleGraph.getModuleById(id)
          if (mod) moduleGraph.invalidateModule(mod)
        }
      }
      this.environment.hot.send({ type: 'full-reload' })
      return []
    },

    transform: {
      filter: { code: 'useCargo' },
      handler(code, id) {
        if (code.search(CARGO_CALL) === -1) return null

        // The project this file belongs to (.vue files carry query params)
        const filePath = id.split('?')[0]
        const projectRoot = roots.find((root) => filePath.startsWith(`${normalizePath(root)}/`))
        if (!projectRoot) return null

        const delivery = modeOfRoot(projectRoot)
        // No cargo file, and no page to give it (`page`): there is no cargo
        if (!cargoByRoot.has(projectRoot) && delivery !== 'page') {
          return { code: code.replace(CARGO_CALL, 'null'), map: null }
        }
        const server = options.server || this.environment?.config.consumer === 'server'
        if (topLevelCheck && delivery !== 'build') {
          const file = path.relative(projectRoot, filePath).split(path.sep).join('/')
          const message = topLevelCheck(id, code, file, delivery)
          if (message !== undefined) {
            if (options.onWarning) options.onWarning({ app: appByRoot.get(projectRoot) ?? '', message })
            else this.warn(message)
          }
        }
        const importId = `${CARGO_VIRTUAL_MODULE}?root=${encodeURIComponent(projectRoot)}`
        // A call in a server module, so each render reads its own page view's value, and in the browser for an ssr or
        // page app, which reads the newest page view's embedded cargo (a client navigation)
        const call = server || delivery === 'page' || rendered.has(appByRoot.get(projectRoot) ?? '')
        const transformed = code.replace(CARGO_CALL, call ? `${CARGO_IMPORT_NAME}()` : CARGO_IMPORT_NAME)
        return { code: `import ${CARGO_IMPORT_NAME} from "${importId}";\n${transformed}`, map: null }
      },
    },
  }
}
