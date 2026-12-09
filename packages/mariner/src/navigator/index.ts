// No framework here: this entry is bundled into every app. The adapters are `mariner-fe/navigator/vue`
// and `mariner-fe/navigator/react`, each importing its own framework
export * from './types'
export * from './target'
export * from './config'
export * from './use-cargo'
export * from './escape'
export { islandHtml } from './island-html'
export type { IslandTagOptions } from './island-tag'
