import type http from 'node:http'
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
// `MARINER_RENDER_SOCKET`: `socket-fetch.ts`). An edge preset gets `server-edge.ts` (the export's
// `workerd` and `edge-light` conditions): the same, over HTTP only. The code is `create-server.ts`

export type { NuxtServerOptions } from './create-server'

const inProcess: InProcessRenderer = () => import('../server/render/renderer')

/**
 * The Mariner server of a Nuxt app's process: each request's page view. `renderer`: another renderer in place of the
 * one made from the options (a `createMarinerRenderer` of your own, a stand-in in tests)
 */
export const createNuxtServer = (
  options: NuxtServerOptions,
  renderer?: PageViewRenderer,
  env: Record<string, string | undefined> = environment(),
) => createNuxtServerWith(inProcess, options, renderer, env, socketFetch)

/** The Nitro plugin: the Mariner server on every request's `event.context` (Vue's component reads it there) */
export const marinerNitroPlugin = (options: NuxtServerOptions) =>
  marinerNitroPluginWith(inProcess, options, socketFetch)

/** What the module writes for `serve`: the dist dir's files under `/{rootBase}/` */
export type NuxtServeOptions = Pick<
  MarinerRendererOptions,
  'dist' | 'rootBase' | 'overrides' | 'overrideSecret' | 'canary' | 'releaseTtl'
>

/**
 * The handler of `/{rootBase}/**` with `serve`: Mariner's own (`createMarinerHandler`, as `sail serve`) on Nuxt 4's
 * Node request. An h3 event handler (marked as one: no h3 import)
 */
export const marinerServeHandler = (options: NuxtServeOptions) => {
  let listener: Promise<(req: http.IncomingMessage, res: http.ServerResponse) => void> | undefined
  const listen = () =>
    (listener ??= Promise.all([import('../server/serve/mariner-handler'), import('../server/serve/node-adapter')]).then(
      ([{ createMarinerHandler }, { toNodeListener }]) =>
        toNodeListener(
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
        ),
    ))
  const handler = async (event: EventLike) => {
    const node = event.node
    if (!node) throw new Error('[mariner] nuxt: serve needs a Node server (a Node preset)')
    const answer = await listen()
    await new Promise<void>((resolve) => {
      node.res.once('close', resolve)
      answer(node.req, node.res)
    })
  }
  return Object.assign(handler, { __is_handler__: true })
}
