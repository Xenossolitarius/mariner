import type { HeadTag } from '../next/head'

// `mariner-fe/nuxt` (server rendering, experimental): what the Nitro plugin and Vue's component share, on each
// request's `event.context`. Import-free: the component (in the app's bundle) and the server (left to Node) each import
// it, and neither takes the other along

/** The key of the request's Mariner server on `event.context` */
export const NUXT_CONTEXT = Symbol.for('mariner.nuxt')

/** One island asked of the request's page view */
export type NuxtIslandRequest = {
  name: string
  id: string
  props?: Record<string, unknown>
  cargo?: unknown
  base?: string
  /** `false`: client-only (no render; its cargo's script once, when given) */
  ssr?: boolean
}

/**
 * The island's render: its attributes (`src`, `ssr` with HTML), its HTML, the head part before it; with
 * `islandRedirects`, where the page redirects because the island did (the page view's first redirect)
 */
export type NuxtIslandAnswer = {
  attributes: Record<string, string>
  html?: string
  head: HeadTag[]
  redirect?: string
}

/** What the Nitro plugin puts on each request's `event.context` (under {@link NUXT_CONTEXT}) */
export type NuxtIslandServer = {
  island: (event: unknown, request: NuxtIslandRequest) => Promise<NuxtIslandAnswer>
}
