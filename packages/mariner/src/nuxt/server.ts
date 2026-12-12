import type http from 'node:http'
import { devServerFinder, type DevServerFinder } from '../server/dev/registry'
import { environment } from '../server/render/http-renderer'
import type { PageViewRenderer } from '../server/render/page-view'
import type { MarinerRendererOptions } from '../server/render/renderer'
import { socketFetch } from '../server/render/socket-fetch'
import {
  createNuxtServerWith,
  type EventLike,
  type InProcessRenderer,
  marinerNitroPluginWith,
  type NuxtServerOptions,
  runningDist,
} from './create-server'

// `mariner-fe/nuxt/server` on Node's presets (server rendering, experimental): the Nitro plugin and the `serve` handler
// the Nuxt module writes into the server build. In process (`dist`: the renderer imported on first use, so the HTTP
// mode never loads it) or over HTTP (`url`, `MARINER_RENDER_URL`; on a Unix domain socket with `socket`,
// `MARINER_RENDER_SOCKET`: `socket-fetch.ts`); in `nuxt dev`, a running `sail dev` (`server/dev/registry.ts` finds
// it). An edge preset gets `server-edge.ts` (the export's
// `workerd` and `edge-light` conditions): the same, over HTTP only. The code is `create-server.ts`

export type { NuxtServerOptions } from './create-server'

const inProcess: InProcessRenderer = () => import('../server/render/renderer')

/** The running `sail dev` (`nuxt dev`: made on first use) */
let finder: DevServerFinder | undefined
const findDevServer: DevServerFinder = (rootBase) => (finder ??= devServerFinder())(rootBase)

/**
 * The Mariner server of a Nuxt app's process: each request's page view. `renderer`: another renderer in place of the
 * one made from the options (a `createMarinerRenderer` of your own, a stand-in in tests)
 */
export const createNuxtServer = (
  options: NuxtServerOptions,
  renderer?: PageViewRenderer,
  env: Record<string, string | undefined> = environment(),
) => createNuxtServerWith(inProcess, options, renderer, env, socketFetch, findDevServer)

/** The Nitro plugin: the Mariner server on every request's `event.context` (Vue's component reads it there) */
export const marinerNitroPlugin = (options: NuxtServerOptions) =>
  marinerNitroPluginWith(inProcess, options, socketFetch, findDevServer)

/** What the module writes for `serve`: the dist dir's files under `/{rootBase}/` */
export type NuxtServeOptions = Pick<
  MarinerRendererOptions,
  'dist' | 'rootBase' | 'overrides' | 'overrideSecret' | 'canary' | 'releaseTtl'
>

/** The request's headers (`serve` answers GET and HEAD: no body) */
const headersOf = (req: http.IncomingMessage) => {
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    for (const one of Array.isArray(value) ? value : [value]) if (one !== undefined) headers.append(name, one)
  }
  return headers
}

/**
 * The handler of `/{rootBase}/**` with `serve`: Mariner's own (`createMarinerHandler`, as `sail serve`) on Nuxt 4's Node
 * request, or answering Nuxt 5's (h3 2: the fetch request on `event.req`) with its response, as it does where Nuxt 4's
 * server is not Node's. An h3 event handler (marked as one for h3 1: no h3 import)
 */
export const marinerServeHandler = (options: NuxtServeOptions) => {
  let made: Promise<(request: Request) => Promise<Response>> | undefined
  const handlerOf = () =>
    (made ??= import('../server/serve/mariner-handler').then(({ createMarinerHandler }) =>
      createMarinerHandler({
        dist: runningDist(options.dist) ?? 'dist',
        rootBase: options.rootBase!.replace(/^\/+|\/+$/g, ''),
        ...(options.overrides !== undefined && { overrides: options.overrides }),
        ...((options.overrideSecret ?? environment().SAIL_OVERRIDE_SECRET) && {
          overrideSecret: options.overrideSecret ?? environment().SAIL_OVERRIDE_SECRET,
        }),
        ...(options.canary !== undefined && { canary: options.canary }),
        ...(options.releaseTtl !== undefined && { releaseTtl: options.releaseTtl }),
      }),
    ))
  const loadNodeParts = async () => {
    const [answer, { toNodeListener, urlOf }, { ServerResponse }] = await Promise.all([
      handlerOf(),
      import('../server/serve/node-adapter'),
      import('node:http'),
    ])
    return { listener: toNodeListener(answer), urlOf, ServerResponse }
  }
  let parts: ReturnType<typeof loadNodeParts> | undefined
  const handler = async (event: EventLike) => {
    const node = event.node
    if (!node) {
      if (!event.req) throw new Error('[mariner] nuxt: serve needs a Node server (a Node preset)')
      return (await handlerOf())(event.req)
    }
    const { req, res } = node
    const { listener, urlOf, ServerResponse } = await (parts ??= loadNodeParts())
    if (!(res instanceof ServerResponse)) {
      // Nitro 2's servers that are not Node's (its `bun` and Deno presets, the serverless ones): a stand-in for Node's
      // response, whose `writeHead` drops the headers the listener writes. h3 1 sends a fetch response itself
      return (await handlerOf())(new Request(urlOf(req), { method: req.method!, headers: headersOf(req) }))
    }
    await new Promise<void>((resolve) => {
      res.once('close', resolve)
      listener(req, res)
    })
  }
  return Object.assign(handler, { __is_handler__: true })
}
