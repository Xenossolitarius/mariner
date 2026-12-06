import { normalizePath, type Plugin, type TransformResult } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import { FILES, CARGO_DATA_PREFIX, CARGO_VIRTUAL_MODULE, CARGO_RESOLVED_ID } from '../../constants'
import type { MarinerProject } from '../../setup'
import { findCargoFile, loadCargo } from '../cargo'
import { urlBase } from '../utils/paths'
import { prefixFilter } from '../utils/vite'

export { hasCargo } from '../cargo'

export type ResolveCargoOptions = {
  projects: MarinerProject[]
  ssr?: boolean
  /** Base path the navigators are served from; SSR builds import cargo data from `/{rootBase}/{app}/cargo-data.js` */
  rootBase?: string
  /**
   * Called after each run of an app's cargo (dev: every page load), with how long it took. A failure is
   * reported here, as `error`, instead of as a warning of the plugin
   */
  onRun?: (run: CargoRun) => void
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
}

/** `useCargo()` and `useCargo<Type>()` (type arguments are stripped later, by the TS transform) */
const CARGO_CALL = /useCargo\s*(?:<[^>]*>\s*)?\(\s*\)/g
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

export function resolveCargo(options: ResolveCargoOptions): Plugin<ResolveCargoApi> {
  // Project root → its cargo file
  const cargoByRoot = new Map<string, string>()
  for (const project of options.projects) {
    const cargoPath = findCargoFile(project.root)
    if (cargoPath) cargoByRoot.set(project.root, cargoPath)
  }
  const appByRoot = new Map(options.projects.map((project) => [project.root, project.mariner]))
  // Project root → the files its cargo ran last time (the cargo file and what it imports)
  const filesByRoot = new Map<string, Set<string>>()
  // App → its cargo's last run
  const lastRuns = new Map<string, CargoResult>()
  const appsWithCargo = new Set([...cargoByRoot.keys()].map((root) => appByRoot.get(root)))
  let mode = 'production'

  return {
    name: 'mariner-resolve-cargo',

    api: {
      hasCargo: (app) => appsWithCargo.has(app),
      lastRun: (app) => lastRuns.get(app),
    },

    configResolved(config) {
      mode = config.mode
    },

    resolveId: {
      filter: { id: prefixFilter(CARGO_VIRTUAL_MODULE, CARGO_DATA_PREFIX) },
      handler(id) {
        if (id === CARGO_VIRTUAL_MODULE || id.startsWith(`${CARGO_VIRTUAL_MODULE}?`)) {
          return `${CARGO_RESOLVED_ID}${id.slice(CARGO_VIRTUAL_MODULE.length)}`
        }
        // SSR: the data is a separate module the serve server produces per request, so the
        // navigator itself stays an immutable, cacheable file
        if (id.startsWith(CARGO_DATA_PREFIX)) {
          const app = id.slice(CARGO_DATA_PREFIX.length)
          return { id: `${urlBase(options.rootBase)}/${app}/${FILES.cargoData}.js`, external: true }
        }
      },
    },

    load: {
      filter: { id: prefixFilter(CARGO_RESOLVED_ID) },
      async handler(id) {
        if (!id.startsWith(CARGO_RESOLVED_ID)) return null

        const root = new URLSearchParams(id.slice(CARGO_RESOLVED_ID.length)).get('root') ?? ''
        const cargoPath = cargoByRoot.get(root)
        if (!cargoPath) return 'export default null'

        if (options.ssr) {
          return `export { default } from ${JSON.stringify(`${CARGO_DATA_PREFIX}${appByRoot.get(root)}`)}`
        }

        const started = performance.now()
        const { data, files, error } = await loadCargo(cargoPath, root, mode)
        const ms = Math.round(performance.now() - started)
        filesByRoot.set(root, new Set(files.map(realFile)))
        for (const file of files) this.addWatchFile(file)
        const app = appByRoot.get(root) ?? ''
        // Not fatal: the app loads without its data, and in dev the next page load tries again
        const reason = !error ? undefined : error instanceof Error ? error.message : JSON.stringify(error)
        lastRuns.set(app, { data, ms, at: Date.now(), ...(reason !== undefined && { error: reason }) })
        if (options.onRun) options.onRun(reason === undefined ? { app, ms } : { app, ms, error: reason })
        else if (reason !== undefined) this.warn(`cargo of ${app} failed, useCargo() returns null: ${reason}`)
        return `export default ${JSON.stringify(data)}`
      },
    },

    // Dev: every page load runs the cargo again. Vite keeps a module's code until something
    // invalidates it, so a request for cargo data the browser already got drops the module first.
    // Code no browser got yet is fresh: Vite loads a module's imports ahead of the browser
    // (`preTransformRequests`), and dropping that would run the cargo twice for one page load
    configureServer(server) {
      if (options.ssr) return
      const { moduleGraph } = server.environments.client
      const served = new WeakSet<TransformResult>()

      // Added here, not in a returned function: it runs before Vite's own middlewares, which would
      // answer from the module's cached code
      server.middlewares.use((req, res, next) => {
        const at = req.url?.indexOf(CARGO_VIRTUAL_MODULE) ?? -1
        const root =
          at === -1 ? null : new URLSearchParams(req.url!.slice(at + CARGO_VIRTUAL_MODULE.length)).get('root')
        if (root !== null && cargoByRoot.has(root)) {
          const id = cargoModuleId(root)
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

      // Cargo data is baked into its module at load time: drop the module, so it runs the cargo
      // again, and reload the page, which has the old data
      const { moduleGraph } = this.environment
      for (const root of roots) {
        const mod = moduleGraph.getModuleById(cargoModuleId(root))
        if (mod) moduleGraph.invalidateModule(mod)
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
        const projectRoot = [...cargoByRoot.keys()].find((root) => filePath.startsWith(`${normalizePath(root)}/`))
        if (!projectRoot) return null

        const importId = `${CARGO_VIRTUAL_MODULE}?root=${encodeURIComponent(projectRoot)}`
        const transformed = code.replace(CARGO_CALL, CARGO_IMPORT_NAME)
        return { code: `import ${CARGO_IMPORT_NAME} from "${importId}";\n${transformed}`, map: null }
      },
    },
  }
}
