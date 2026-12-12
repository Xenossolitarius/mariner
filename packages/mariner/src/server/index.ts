// `mariner-fe/server`: Mariner's serve handler, the one `sail serve` runs, for your own server. A fetch handler
// (`(Request) => Promise<Response>`) for Node, Deno, Bun and Workers, over a dist dir on disk, bundled files or
// a static host it reads over fetch (`origin`: at the edge), a node:http adapter, and the render service
// (`createMarinerRenderer`, and the handler's `render` endpoint: experimental). No CLI code, and nothing of Node is
// imported until a dist dir on disk (`dist`), the preview pages or a render (`runRender`: AsyncLocalStorage) are used

export { createMarinerHandler } from './serve/mariner-handler'
export {
  CACHE_IMMUTABLE,
  CACHE_REVALIDATE,
  PAGE_MAX_BODY,
  RENDER_MAX_BODY,
  RENDER_MAX_ISLANDS,
  VARY_RELEASE,
  WARM_LEVELS,
  type MarinerCacheKey,
  type MarinerHandler,
  type MarinerHandlerContext,
  type MarinerHandlerOptions,
  type MarinerPreviewOptions,
  type MarinerRenderOptions,
  type WarmLevel,
  type WarmReport,
} from './serve/handler'
/** Mariner in front of the page (experimental): `createMarinerHandler({ proxy })`, `sail serve --proxy` */
export {
  PROXY_CACHE_SIZE,
  PROXY_MAX_BODY,
  PROXY_MODES,
  type MarinerProxyOptions,
  type ProxyCacheOptions,
  type ProxyMode,
} from './proxy/options'
export type { PageCacheStats } from './proxy/page-cache'
/**
 * The page endpoint (experimental): `POST /{rootBase}/_mariner/page` with `render`, a backend's page posted whole and
 * answered with its `ssr` islands rendered (the proxy's buffered page over the posted HTML)
 */
export type { PageAnswer, PageHeaders, PageInput, PageIslandReport } from './proxy/page-endpoint'
export { bundledFiles, type BundledFile, type MarinerFileInfo, type MarinerFiles } from './serve/files'
export { remoteFiles, type MarinerOrigin, type RemoteFilesOptions } from './serve/remote-files'
export type { CargoLoader, CargoModule } from './serve/cargo-cache'
export { toNodeListener, type FetchHandler } from './serve/node-adapter'
/** Mariner in front of a site (experimental): its WebSockets on a `node:http` server */
export { toNodeUpgrade, type NodeUpgrade } from './serve/node-upgrade'
export type { CanaryConfig } from './releases/types'
/** `releaseIndex: true`: what `/{rootBase}/_mariner/releases` answers */
export type { IndexedApp, IndexedManifest, ReleaseIndexAnswer } from './serve/release-index'
/** Server rendering (experimental): the page view an app's server module renders (`server-[hash].mjs`) */
export {
  provideNavigator,
  renderIsland,
  renderScope,
  runRender,
  setRenderOrigin,
  type PageIsland,
  type PagePinia,
  type RenderGlobal,
  type RenderScope,
} from './render/scope'
/**
 * Server rendering (experimental): Lighthouse and Helm per page view, installed before the first server module is
 * imported; each app's routes prepared in a page view (`prepareRoutes`: its loaders, before its islands render) and an
 * island's redirect (`renderRedirect`)
 */
export { installServerRuntimes, prepareRoutes, renderRedirect } from './render/runtimes'
export type { PrepareRoutesOptions } from './render/helm-runtime'
/** Server rendering (experimental): the render service in your server's process, over a built dist dir */
export { createMarinerRenderer, type MarinerRenderer, type MarinerRendererOptions } from './render/renderer'
/** Which apps have a page at a URL: `createMarinerRenderer().matchRoutes`, `GET /{rootBase}/_mariner/route` */
export type { MatchedRoute, MatchedRoutes, MatchRoutesOptions } from './serve/route-lookup'
/** Server rendering (experimental): the render cache's options and counts (`ssr: { cache }` apps) */
export { RENDER_CACHE_SIZE, type RenderCacheOptions, type RenderCacheStats } from './render/cache'
export { type CacheStore, STORE_TIMEOUT, type StoreStats } from './render/store'
/**
 * Server rendering (experimental): a microfrontend's result as a page streamed in any order appends it, and one island
 * of a page streamed in order
 */
export { inOrderMarkup, type InOrderIsland, streamedMarkup } from './render/page'
/**
 * Server rendering (experimental): an app's cargo as the page embeds it (`<script type="application/json"
 * data-mariner="cargo" data-app>`, JSON with `<`, U+2028 and U+2029 escaped), for a backend whose page has client-only
 * islands of an app it gives cargo (cargo mode `page`, or an `ssr` app): the browser reads it before anything else
 */
export { embeddedCargo } from './render/page'
export type { RenderedApp, RenderedRest } from './render/call'
/** Server rendering (experimental): a streamed call's parts (`renderIslandsStream`, the endpoint's NDJSON lines) */
export type {
  RenderStreamApp,
  RenderStreamEnd,
  RenderStreamPart,
  RenderStreamRest,
  RenderStreamStart,
} from './render/stream'
export {
  RENDER_SERVICE_TIMEOUT,
  type RenderedIsland,
  type RenderIslandInput,
  type RenderIslandsInput,
  type RenderIslandsResult,
  type RenderCallOptions,
  type RenderRequestInfo,
  type RenderStreamOptions,
  type ServerModule,
  type ServerModuleLoader,
  type ServiceCargoRun,
} from './render/service'
