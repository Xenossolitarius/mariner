import { environment } from '../server/render/http-renderer'
import type { PageViewRenderer } from '../server/render/page-view'
import { createNuxtServerWith, marinerNitroPluginWith, type NuxtServerOptions } from './create-server'

// `mariner-fe/nuxt/server` on an edge preset (server rendering, experimental; the export's `workerd` and `edge-light`
// conditions: Nitro's Cloudflare, Vercel Edge and Netlify Edge presets): the same plugin as `server.ts`, rendering over
// HTTP only (`url`, `MARINER_RENDER_URL`). It never reaches the renderer, which reads a dir on disk: `dist` there leaves
// the islands to the browser with one warning, a socket (`MARINER_RENDER_SOCKET`) is not used (the URL is called, with
// one warning), and `serve` (Node's files) answers 500. Its types are `server.ts`'s

export type { NuxtServerOptions } from './create-server'

/** The Mariner server of a Nuxt app on the edge: each request's page view, over HTTP */
export const createNuxtServer = (
  options: NuxtServerOptions,
  renderer?: PageViewRenderer,
  env: Record<string, string | undefined> = environment(),
) => createNuxtServerWith(undefined, options, renderer, env)

/** The Nitro plugin: the Mariner server on every request's `event.context` (Vue's component reads it there) */
export const marinerNitroPlugin = (options: NuxtServerOptions) => marinerNitroPluginWith(undefined, options)

/** `serve` needs Node's files: an edge preset answers 500 with the reason */
export const marinerServeHandler = (_options: unknown) =>
  Object.assign(
    () => {
      throw new Error('[mariner] nuxt: serve needs a Node preset (it reads the dist dir on disk)')
    },
    { __is_handler__: true },
  )
