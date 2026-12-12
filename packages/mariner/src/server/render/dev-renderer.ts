import type { DevServerFinder, DevServerNote } from '../dev/registry'
import { FILES } from '../../constants'
import { urlBase } from '../utils/url'
import { createHttpRenderer, httpRenderSettings, NoRenderUrl } from './http-renderer'
import type { PageViewRenderer } from './page-view'

// `mariner-fe/next` and `mariner-fe/nuxt` in development (server rendering, experimental): the islands render through
// the `sail dev` running on this machine (`dev/registry.ts` finds it), its render endpoint over HTTP: the apps'
// sources, no build. Found again every two seconds, so a `sail dev` started (or restarted) after the app is used; while
// none runs, the renderer the options make (`dist`), else nothing (one warning: the islands mount in the browser).
// Node-free but for the finder the Node entries give

/** How long a call to `sail dev` may take by default, in ms: its own renders' 5 s, and a margin */
export const DEV_RENDER_TIMEOUT = 6000

/** A running `sail dev`'s root, `{origin}/{rootBase}` */
const devRoot = (note: DevServerNote) => `${note.url}${urlBase(note.rootBase)}`

/** Its render endpoint */
export const devRenderUrl = (note: DevServerNote) => `${devRoot(note)}/_mariner/render`

/**
 * What a page loads from it: its `importmap.js` (the apps' names, React's refresh preamble) with `?island`, which then
 * loads the island runtime (a classic script: load it `async`)
 */
export const devRuntimeSrc = (note: DevServerNote) => `${devRoot(note)}/${FILES.importMap}.js?island`

export type DevRendererOptions = {
  /** The package's name in messages (`next`, `nuxt`) */
  label: string
  /** The options render in process (`dist`): used while no `sail dev` runs, without a warning */
  inProcess: boolean
  /** The options' root base: a `sail dev` with it first */
  rootBase?: string
  /** A call's timeout, in ms (default {@link DEV_RENDER_TIMEOUT}) */
  timeout?: number
  forwardHeaders?: readonly string[]
}

/** The renderer of development: the running `sail dev`'s endpoint, else `fallback` */
export const devRenderer = (
  find: DevServerFinder,
  fallback: PageViewRenderer,
  { label, inProcess, rootBase, timeout, forwardHeaders }: DevRendererOptions,
): PageViewRenderer => {
  const renderers = new Map<string, PageViewRenderer>()
  let using: string | undefined
  let missing = false
  return {
    renderIslands: (input, call) => {
      const note = find(rootBase)
      if (!note) {
        using = undefined
        if (inProcess) return fallback.renderIslands(input, call)
        if (!missing) {
          missing = true
          console.warn(
            `[mariner] ${label}: no sail dev runs on this machine (start it where the microfrontends are), and no dist or url: the islands mount in the browser`,
          )
        }
        return Promise.reject(new NoRenderUrl('no sail dev'))
      }
      missing = false
      const endpoint = devRenderUrl(note)
      if (using !== endpoint) {
        using = endpoint
        console.log(`[mariner] ${label}: the islands render with sail dev at ${devRoot(note)} (its sources)`)
      }
      let renderer = renderers.get(endpoint)
      if (!renderer) {
        renderer = createHttpRenderer(
          httpRenderSettings(
            {
              url: endpoint,
              timeout: timeout ?? DEV_RENDER_TIMEOUT,
              ...(forwardHeaders !== undefined && { forwardHeaders }),
            },
            label,
            // Not the environment's endpoint, secret or socket: sail dev's needs none
            {},
          ),
          label,
        )
        renderers.set(endpoint, renderer)
      }
      return renderer.renderIslands(input, call)
    },
  }
}
