import { createHandler, type MarinerHandler, type MarinerHandlerOptions } from './handler'
import { onDisk } from './on-disk'
import { specStore } from './spec-store'

/**
 * Node itself, whose `navigator.userAgent` is `Node.js/{major}`: not Bun, Deno or Workers, whose `node:http` (when
 * they have one) is no faster than their fetch
 */
const onNode = () => {
  const agent = (globalThis as { navigator?: { userAgent?: unknown } }).navigator?.userAgent
  return typeof agent === 'string' && agent.startsWith('Node.js/')
}

// `createMarinerHandler`: the handler with what Node (Bun, Deno) gives it: a dist dir on disk, the preview pages and
// the render service. All are dynamic imports, loaded when first used, so the module imports no Node module itself:
// given `files` and `cargo`, it runs where only fetch's Request and Response are (Workers)

/**
 * The handler of a built dist dir, as `sail serve` answers it: the apps' files (content-hashed ones
 * immutable), `navigator.js` and the import maps of the release each request runs (an override, a canary, the
 * live one), runtime cargo (`cargo-data.js`) and inline cargo (in `navigator.js`) run per request, the
 * override endpoint and, with `preview`, the preview pages. `dist` (`sail build`'s output on disk, default
 * `dist`: it reads `{dist}/{rootBase}`), `files` with `cargo`, or `origin` (the dir on a static host, read over
 * fetch: the handler at the edge in front of it), with `cargo` for runtime and inline cargo
 */
export const createMarinerHandler = (options: MarinerHandlerOptions): MarinerHandler =>
  createHandler(options, {
    disk: onDisk,
    preview: () => import('./preview-fetch'),
    render: () => import('../render/handler-part'),
    proxy: () => import('../proxy/handler-part'),
    renderPool: () => import('../render/pool-node'),
    // The proxy's client on Node: the site asked over `node:http` (fetch elsewhere); a site on a Unix socket always
    // through it (undici on `node:net`: fetch cannot reach a socket)
    originFetch: async (socket) =>
      socket !== undefined
        ? (await import('./node-fetch')).nodeSocketFetch(socket)
        : onNode()
          ? (await import('./node-fetch')).nodeFetch
          : undefined,
    // A render cache's store given as a spec: unstorage imported when first used
    specStore,
  })
