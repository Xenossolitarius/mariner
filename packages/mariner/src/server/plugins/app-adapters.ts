import path from 'node:path'
import type { Plugin } from 'vite'
import type { MarinerProject } from '../../setup'
import { prefixFilter } from '../utils/vite'

/** An app's module of an adapter: `\0mariner-navigator:{framework}:{app}` */
export const APP_ADAPTER_PREFIX = '\0mariner-navigator:'

const ADAPTER = 'mariner-fe/navigator/'

/** The framework and the app of such a module's id */
const partsOf = (id: string) => {
  const [, framework, app] = /^([^:]+):(.+)$/.exec(id.slice(APP_ADAPTER_PREFIX.length))!
  return [framework, app]
}

/** The code of an app's module of an adapter: the adapter, its navigators named after the app unless they say a name */
const appAdapter = (framework: string, app: string) => {
  const adapter = JSON.stringify(ADAPTER + framework)
  // createVueNavigator, createReactNavigator, …
  const create = `create${framework[0].toUpperCase()}${framework.slice(1)}Navigator`
  return [
    `import { ${create} as create } from ${adapter}`,
    `export * from ${adapter}`,
    `export const ${create} = (component, options) => create(component, { name: ${JSON.stringify(app)}, ...options })`,
    '',
  ].join('\n')
}

/**
 * Names each app's navigators after the app: its own import of an adapter (`mariner-fe/navigator/vue`, …) resolves to
 * a module of the app's, whose `create*Navigator` has the app's name as the default of its `name` option. So the app's
 * errors, its measures and what its components do with Lighthouse and Helm are attributed to it wherever it is
 * mounted: in an island, with `mount()`, inside another app. In a shared fleet each app by its root; an import in
 * `node_modules` takes the adapter as it is. What the module imports resolves as the app's own import would (a server
 * module: the adapter's server entry)
 */
export const appAdapters = (projects: MarinerProject[]): Plugin => {
  // The longest root first: an app nested in another's folder is its own
  const byRoot = [...projects].sort((a, b) => b.root.length - a.root.length)
  return {
    name: 'mariner-app-adapters',
    enforce: 'pre',
    resolveId: {
      filter: { id: /^mariner-fe\/navigator\/(?:vue|react|preact|svelte|solid|lit)$/ },
      handler(source, importer, options) {
        // Vite's scan for what to pre-bundle (`sail dev`) reads files alone: it must find the adapter itself
        if (!importer || (options as { scan?: boolean }).scan) return null
        if (importer.startsWith(APP_ADAPTER_PREFIX)) {
          const [, app] = partsOf(importer)
          const { root, navigator } = projects.find((project) => project.mariner === app)!
          return this.resolve(source, path.join(root, navigator!), { skipSelf: true })
        }
        if (/^\0|[\\/]node_modules[\\/]/.test(importer)) return null
        const owner = byRoot.find((project) => importer.startsWith(project.root + path.sep))
        return owner ? `${APP_ADAPTER_PREFIX}${source.slice(ADAPTER.length)}:${owner.mariner}` : null
      },
    },
    load: {
      filter: { id: prefixFilter(APP_ADAPTER_PREFIX) },
      handler(id) {
        const [framework, app] = partsOf(id)
        return appAdapter(framework, app)
      },
    },
  }
}
