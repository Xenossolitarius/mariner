import type { Plugin } from 'vite'
import type { MarinerProject } from '../../setup'
import { serverModulePlugin } from '../build/server-module'

// Server rendering in `sail dev`'s preview pages (experimental): what the Vite dev server of an `ssr` app needs, loaded
// only when one runs

/**
 * The plugins of the Vite dev server of `ssr` apps (an isolated app's, or a shared fleet's): in its SSR environment
 * only, each app's server module resolution (`serverModulePlugin`: the adapters' server entries, the app's facades of
 * Lighthouse and Helm, vue-router's and Pinia's page-view modules, `react-dom/client`'s stub, an import of another app
 * an error). mariner-fe, vue-router and Pinia are not externalized there, so their imports reach that resolution; every
 * other dependency is Node's own (Vite's default), React's
 * `react-dom/client` of the adapters included, which the server never calls
 */
export const devRenderPlugins = (projects: MarinerProject[]): Plugin[] => [
  ...projects.map((project): Plugin => ({
    ...serverModulePlugin(project),
    applyToEnvironment: (env) => env.name === 'ssr',
  })),
  {
    name: 'mariner-dev-render',
    // vue-router and Pinia too: an app's own imports of them are its page-view modules (`serverModulePlugin`), which
    // an import Vite left to Node never reaches, and every import of them is then one copy (its injection keys)
    config: () => ({ environments: { ssr: { resolve: { noExternal: ['mariner-fe', 'vue-router', 'pinia'] } } } }),
  },
]

/** A plugin of the browser only (the shared dependencies' URLs: a server render imports the packages themselves) */
export const browserOnly = <P extends Plugin>(plugin: P): P =>
  Object.assign(plugin, {
    applyToEnvironment: (env: { config: { consumer: string } }) => env.config.consumer === 'client',
  })
