import { createMarinerWith, type MarinerNext, type MarinerNextOptions } from './create'

// `mariner-fe/next` in Next's edge runtime (server rendering, experimental; the package's `edge-light` condition, so a
// route with `export const runtime = 'edge'` gets it): the same API as `index.ts`, rendering over HTTP only (`url`,
// `MARINER_RENDER_URL`). It never reaches the renderer, which reads a dir on disk: `dist` there leaves the islands to
// the browser, with one warning; a socket (`MARINER_RENDER_SOCKET`) is Node's too: the URL is called, with one warning.
// Its types are `index.ts`'s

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

/**
 * Mariner for a Next.js app's edge routes (server rendering, experimental): `createMariner({ origin })` with
 * `MARINER_RENDER_URL` and `MARINER_RENDER_SECRET` set, or `createMariner({ url, secret, origin })`
 */
export const createMariner = (options: MarinerNextOptions = {}): MarinerNext => createMarinerWith(options)
