import { devServerFinder, type DevServerFinder } from '../server/dev/registry'
import { socketFetch } from '../server/render/socket-fetch'
import { createMarinerWith, type MarinerNext, type MarinerNextOptions } from './create'

// `mariner-fe/next` in Node's runtime (server rendering, experimental): the App Router's `MarinerIsland` and
// `MarinerRuntime`, the Pages Router's `pageIslands`. In process (`dist`: the renderer imported on first use, so the
// HTTP mode never loads it, nor Node's modules, nor the dir) or over HTTP (`url`, `MARINER_RENDER_URL`; on a Unix
// domain socket with `socket`, `MARINER_RENDER_SOCKET`: `socket-fetch.ts`); in development, a running `sail dev`
// (`server/dev/registry.ts` finds it). The edge runtime gets `edge.ts` (the package's `edge-light` condition): the
// same, over HTTP only. The code is `create.ts`

export type {
  HeadTag,
  IslandView,
  MarinerIslandProps,
  MarinerNext,
  MarinerNextOptions,
  MarinerPageData,
  NextRenderer,
  PageContextLike,
} from './create'

/** The running `sail dev`, for every `createMariner` of the process (made on first use: development only) */
let finder: DevServerFinder | undefined
const findDevServer: DevServerFinder = (rootBase) => (finder ??= devServerFinder())(rootBase)

/**
 * Mariner for a Next.js app (server rendering, experimental), in a module of its own:
 * `export const { MarinerIsland, MarinerRuntime } = createMariner({ dist: 'mariner-dist', rootBase: 'mfe', origin })`
 * (in process), or `createMariner({ origin })` with `MARINER_RENDER_URL` and `MARINER_RENDER_SECRET` set (over HTTP)
 */
export const createMariner = (options: MarinerNextOptions = {}): MarinerNext =>
  createMarinerWith(options, () => import('../server/render/renderer'), socketFetch, findDevServer)
