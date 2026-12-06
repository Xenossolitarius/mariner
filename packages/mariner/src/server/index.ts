// `mariner-fe/server`: Mariner's serve handler, the one `sail serve` runs, for your own server. A fetch handler
// (`(Request) => Promise<Response>`) for Node, Deno, Bun and Workers, and a node:http adapter. No CLI code,
// and nothing of Node is imported until a dist dir on disk (`dist`) or the preview pages are used

export { createMarinerHandler } from './serve/mariner-handler'
export {
  CACHE_IMMUTABLE,
  CACHE_REVALIDATE,
  VARY_RELEASE,
  type MarinerCacheKey,
  type MarinerHandler,
  type MarinerHandlerContext,
  type MarinerHandlerOptions,
  type MarinerPreviewOptions,
} from './serve/handler'
export { bundledFiles, type BundledFile, type MarinerFileInfo, type MarinerFiles } from './serve/files'
export type { CargoLoader, CargoModule } from './serve/cargo-cache'
export { toNodeListener, type FetchHandler } from './serve/node-adapter'
export type { CanaryConfig } from './releases/types'
