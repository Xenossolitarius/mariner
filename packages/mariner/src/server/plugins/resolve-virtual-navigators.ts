import type { Plugin, ResolvedConfig, UserConfig } from 'vite'
import path from 'node:path'
import { NAVIGATOR_MODULE_PREFIX } from '../../constants'
import type { MarinerProject } from '../../setup/setup'
import { urlBase } from '../utils/paths'
import { devExternalUrl, prefixFilter } from '../utils/vite'

export type ResolveVirtualNavigatorsOptions = {
  /** Every app `navigator:<name>` may name */
  navigators: string[]
  /** Base path the navigators are served from: an import becomes `/{rootBase}/<name>/navigator.js` */
  rootBase?: string
}

export type ResolveVirtualNavigatorsFleetOptions = ResolveVirtualNavigatorsOptions & {
  /** The shared fleet's apps: their navigators are bundled with the importer instead */
  fleet: MarinerProject[]
}

/** `navigator:<name>` for every name */
const navigatorTags = (names: string[]) => names.map((name) => `${NAVIGATOR_MODULE_PREFIX}${name}`)

const navigatorUrl = (rootBase: string | undefined, name: string) => `${urlBase(rootBase)}/${name}/navigator.js`

/** Keeps the navigator tags out of dependency pre-bundling (dev) */
const excludeFromOptimizeDeps = (config: UserConfig, tags: string[]) => {
  config.optimizeDeps = {
    ...(config.optimizeDeps ?? {}),
    exclude: [...(config.optimizeDeps?.exclude ?? []), ...tags],
  }
}

/** Hook filter: only `navigator:*` ids reach the plugin */
const filter = { id: prefixFilter(NAVIGATOR_MODULE_PREFIX) }

/**
 * The external URL of a navigator: `/{rootBase}/<name>/navigator.js`, as a full URL in dev, which
 * Vite's import analysis leaves alone (a path would become a module of the importing server)
 */
const externalNavigator = (config: ResolvedConfig | undefined, rootBase: string | undefined, name: string) => {
  const url = navigatorUrl(rootBase, name)
  return { id: config?.command === 'serve' ? devExternalUrl(config, url) : url, external: true }
}

/** `navigator:<name>` imports of an isolated app, always external: `/{rootBase}/<name>/navigator.js` */
export function resolveVirtualNavigators(options: ResolveVirtualNavigatorsOptions): Plugin {
  const tags = navigatorTags(options.navigators)
  let config: ResolvedConfig | undefined

  return {
    name: 'mariner-resolve-virtual-navigators',
    enforce: 'pre',
    config(userConfig, { command }) {
      if (command === 'serve') excludeFromOptimizeDeps(userConfig, tags)
    },
    configResolved(resolved) {
      config = resolved
    },
    resolveId: {
      filter,
      handler(id) {
        if (!tags.includes(id)) return null
        return externalNavigator(config, options.rootBase, id.slice(NAVIGATOR_MODULE_PREFIX.length))
      },
    },
  }
}

/**
 * Shared fleet variant: navigators within the same fleet resolve to actual file paths
 * (so Rolldown can bundle them together and deduplicate), while other navigators
 * remain external.
 */
export function resolveVirtualNavigatorsFleet(options: ResolveVirtualNavigatorsFleetOptions): Plugin {
  const tags = navigatorTags(options.navigators)
  const fleetByName = new Map(options.fleet.map((project) => [project.mariner, project]))
  let config: ResolvedConfig | undefined

  return {
    name: 'mariner-resolve-virtual-navigators-fleet',
    enforce: 'pre',
    config(userConfig, { command }) {
      // All tags: same-fleet ones resolve to files at transform time, the others are external
      if (command === 'serve') excludeFromOptimizeDeps(userConfig, tags)
    },
    configResolved(resolved) {
      config = resolved
    },
    resolveId: {
      filter,
      handler(id) {
        if (!tags.includes(id)) return null
        const name = id.slice(NAVIGATOR_MODULE_PREFIX.length)

        // Same fleet: the navigator's file, so Rolldown bundles it
        const project = fleetByName.get(name)
        if (project) return path.join(project.root, project.navigator!)

        return externalNavigator(config, options.rootBase, name)
      },
    },
  }
}
