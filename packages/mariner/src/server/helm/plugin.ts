import path from 'node:path'
import type { Plugin } from 'vite'
import type { MarinerProject } from '../../setup/setup'
import { prefixFilter } from '../utils/vite'
import { HELM_HISTORY_PREFIX, HISTORY_KINDS, historyKindOf, historyModuleId, historyModuleOf } from './facade'
import type { AppScan } from './scan'
import type { HelmUsage } from './types'

/** Reads an app's routes (`scan.ts`, a chunk loaded on first use) */
export type ScanApp = (project: MarinerProject, extra?: string[]) => Promise<AppScan>

export const scanApp: ScanApp = async (project, extra) => {
  const entry = path.join(project.root, project.navigator!)
  try {
    const { scanAppRoutes } = await import('./scan')
    return await scanAppRoutes({ root: project.root, entry, extra })
  } catch (error) {
    // Never a failed build: the app's histories register their routes at run time
    const message = `could not be read for routes (${(error as Error).message}): the manifest records none`
    return { defaults: {}, files: [], helm: { tables: [], unread: [{ file: project.navigator!, message }] } }
  }
}

/** `sail dev`'s routes: each app's scan, read again after its files change (`dev-routes.ts`) */
export type RoutesSource = {
  scan(app: string): Promise<AppScan>
  /** A file changed: the apps whose scan is read again (their history modules are invalidated) */
  changed(file: string): string[]
}

export type HelmModulesPlugin = Plugin & {
  /** What the build read of an app, for its manifest (`helm`); undefined: nothing */
  usage: (app: string) => HelmUsage | undefined
}

/** A module the build or the dev server serves of an app (not `node_modules`, not virtual) */
const isAppModule = (id: string) => !id.startsWith('\0') && !/[\\/]node_modules[\\/]/.test(id)

/**
 * Helm's per-app history modules, and what each app declares of routes (`sail build`, `sail dev`). An app's own
 * import of `mariner-fe/helm/vue-router`, `/react-router` or `/tanstack-router` resolves to its module
 * (`facade-code.ts` `historyModule`): the history with the app's name and the table its source declares as defaults
 * (on the server, React Router's and TanStack Router's server entries: `historyModule`'s `server`). The build reads an app (`scan.ts`)
 * when its code first imports anything of Helm, so an app that never does loads none of it; `sail dev` reads
 * through `dev` (kept current as files change). The core's own per-app module, the facade, is `resolveShared`'s. In
 * the build, a module of the app that names Helm but that relative imports from the navigator do not reach (an
 * alias) is read when the bundle is done, for the manifest
 */
export const helmModules = (projects: MarinerProject[], dev?: RoutesSource): HelmModulesPlugin => {
  const byRoot = [...projects].sort((a, b) => b.root.length - a.root.length)
  const appOf = (id: string | undefined) =>
    id && isAppModule(id) ? (byRoot.find((project) => id.startsWith(project.root + path.sep)) ?? null) : null
  const scans = new Map<string, Promise<AppScan>>()
  /** Modules of each app whose code names Helm (the build's transform) */
  const named = new Map<string, Set<string>>()
  const results = new Map<string, AppScan>()

  const scanOf = (project: MarinerProject) => {
    if (dev) return dev.scan(project.mariner!)
    let scan = scans.get(project.mariner!)
    if (!scan) scans.set(project.mariner!, (scan = scanApp(project)))
    return scan
  }

  return {
    name: 'mariner-helm-modules',
    enforce: 'pre',

    buildStart() {
      scans.clear()
      named.clear()
      results.clear()
    },

    resolveId: {
      filter: { id: /^mariner-fe\/helm(?:\/|$)/ },
      async handler(source, importer, options) {
        // Vite's scan for what to pre-bundle (`sail dev`) reads files alone: it must find the history itself
        if ((options as { scan?: boolean }).scan) return null
        // A history module's import of the history: resolved as the app's own code would be (its node_modules; in
        // dev, Vite's pre-bundled module, which shares the app's React Router)
        const module = importer ? historyModuleOf(importer) : null
        const owner = module && projects.find((candidate) => candidate.mariner === module.app)
        if (owner) return this.resolve(source, path.join(owner.root, owner.navigator!), { skipSelf: true })
        const project = appOf(importer)
        if (!project) return null
        // The first import of Helm reads the app: its manifest's routes and links, its histories' defaults
        const scan = scanOf(project)
        const kind = historyKindOf(source)
        if (!kind) return null
        await scan
        return historyModuleId(kind, project.mariner!)
      },
    },

    load: {
      filter: { id: prefixFilter(HELM_HISTORY_PREFIX) },
      async handler(id) {
        const module = historyModuleOf(id)
        const project = module && projects.find((candidate) => candidate.mariner === module.app)
        if (!module || !project) return null
        const [scan, { historyModule }] = await Promise.all([scanOf(project), import('./facade-code')])
        // A server module or `sail dev`'s SSR environment (server rendering): React Router's server entry; a built
        // server module also names itself as its routers' source
        const server = this.environment?.config.consumer === 'server'
        return historyModule(module.kind, module.app, scan.defaults[module.kind], { server, source: server && !dev })
      },
    },

    transform: {
      filter: { id: { exclude: [/[\\/]node_modules[\\/]/, /^\0/] }, code: /mariner-fe\/helm/ },
      handler(_code, id) {
        if (dev) return null
        const project = appOf(id)
        if (!project) return null
        let files = named.get(project.mariner!)
        if (!files) named.set(project.mariner!, (files = new Set()))
        files.add(id.split('?')[0])
        return null
      },
    },

    // Before the manifests are written: each app read, with the modules relative imports did not reach
    async generateBundle() {
      if (dev) return
      for (const project of projects) {
        const app = project.mariner!
        const scan = scans.get(app)
        if (!scan) continue
        const read = await scan
        const extra = [...(named.get(app) ?? [])].filter((file) => !read.files.includes(path.normalize(file)))
        results.set(app, extra.length > 0 ? await scanApp(project, extra) : read)
      }
    },

    configureServer(server) {
      if (!dev) return
      // A changed file of an app: its history modules are made again from its routes as they are now (the browser's
      // and, for an `ssr` app, its server renders')
      const invalidate = (file: string) => {
        for (const app of dev.changed(file)) {
          for (const { moduleGraph: graph } of Object.values(server.environments ?? {})) {
            for (const kind of HISTORY_KINDS) {
              const module = graph?.getModuleById(historyModuleId(kind, app))
              if (module) graph.invalidateModule(module)
            }
          }
        }
      }
      for (const event of ['change', 'add', 'unlink'] as const) server.watcher.on(event, invalidate)
    },

    usage(app) {
      return results.get(app)?.helm
    },
  }
}
