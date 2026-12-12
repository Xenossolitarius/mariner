import { policyNonce } from '../proxy/buffered'
import { marinerCookies, newSeed, SEED_COOKIE } from '../releases/choice'
import {
  type RenderedIsland,
  type RenderIslandInput,
  type RenderIslandsInput,
  type RenderIslandsResult,
  SEED_PATTERN,
} from './call'
import { embeddedCargo } from './page'
import type { MarinerRenderer } from './renderer'

// A page view a framework renders island by island (server rendering, experimental: `mariner-fe/next`'s Server
// Components, `mariner-fe/nuxt`'s component): the islands of one request share its seed (the visitor's `mariner_seed`
// cookie, else one drawn for the request), and each app's islands are calls chained by their `context` (its release
// and cargo chosen once, its head part written once). The islands of an app the framework renders in one pass are one
// call (sent once the pass is over: a macrotask later), an island it meets later (a boundary, a nested component) a
// call carrying the earlier ones' context. Apps never wait for each other. Never takes the page down: a call that
// failed leaves its islands to the browser (one warning per page view). Node-free: the renderer may be
// `createMarinerRenderer`'s (in process) or `http-renderer.ts`'s (a render endpoint over HTTP)

/** What renders the islands: `createMarinerRenderer`'s, a render endpoint's over HTTP, or one of your own */
export type PageViewRenderer = Pick<MarinerRenderer, 'renderIslands'>

/** What an island waits for: its render (none: the call failed) and the head part to write before it (HTML) */
export type ViewIsland = { rendered?: RenderedIsland; head: string }

type Pending = { input: RenderIslandInput; done: (result: ViewIsland) => void }

/** An app's calls in a page view: the context of the last, the call still taking islands, the cargo given */
type Chain = { context: Promise<string | undefined>; open?: Pending[]; cargo?: unknown }

/** One request's page view */
export type PageView = {
  url: string
  path: string
  headers: Record<string, string>
  seed: string
  /** A seed drawn here: the visitor had none */
  drawn: boolean
  nonce?: string
  apps: Map<string, Chain>
  /** Apps whose cargo a client-only island embedded: a later call leaves its script out */
  embedded: Set<string>
  /** The islands given an id here (`mariner-{n}`) */
  ids: number
  /** A failed call was logged: one warning per page view */
  warned?: boolean
}

/** A request's headers as one string each (a `Headers`, an `IncomingMessage`'s), without HTTP/2's pseudo-headers */
export const plainHeaders = (entries: Iterable<[string, string | string[] | undefined]>) => {
  const headers: Record<string, string> = {}
  for (const [name, value] of entries) {
    if (name.startsWith(':') || value === undefined) continue
    headers[name] = Array.isArray(value) ? value.join(', ') : value
  }
  return headers
}

/** The visitor's seed, else a new one */
export const seedOf = (headers: Record<string, string>) => {
  const seed = marinerCookies(headers.cookie)[SEED_COOKIE]
  return seed !== undefined && SEED_PATTERN.test(seed) ? { seed, drawn: false } : { seed: newSeed(), drawn: true }
}

/** The page's nonce: the request's `Content-Security-Policy` (a middleware's, as Next reads it), else `x-nonce` */
export const nonceOf = (headers: Record<string, string>) =>
  policyNonce(headers['content-security-policy']) ?? (headers['x-nonce'] || undefined)

/** A request's page view: its URL and headers, its seed and nonce (`nonce` given: that one) */
export const createPageView = (url: string, headers: Record<string, string>, nonce = nonceOf(headers)): PageView => {
  const { seed, drawn } = seedOf(headers)
  return {
    url,
    path: new URL(url).pathname,
    headers,
    seed,
    drawn,
    ...(nonce !== undefined && { nonce }),
    apps: new Map(),
    embedded: new Set(),
    ids: 0,
  }
}

/**
 * A macrotask later: once the framework's pass is over (each of its islands asked). `setTimeout` where there is no
 * `setImmediate`, and in Next's edge runtime (`EdgeRuntime`), whose `setImmediate` is there only to throw
 */
const later: (run: () => void) => void =
  typeof setImmediate === 'function' && typeof (globalThis as { EdgeRuntime?: unknown }).EdgeRuntime !== 'string'
    ? (run) => setImmediate(run)
    : (run) => setTimeout(run, 0)

export type PageViewCallsOptions = {
  /** Its log lines' name: `[mariner] {label} {path}: …` */
  label: string
  /** Each call's answer, before its islands get theirs (the cookies, the `Cache-Control`) */
  answered?: (view: PageView, result: RenderIslandsResult) => void
}

/** The calls of page views: each island's render in its app's call */
export const createPageViewCalls = (renderer: PageViewRenderer, { label, answered }: PageViewCallsOptions) => {
  /** One call of an app's islands (those rendered in the same pass), after its earlier ones */
  const send = async (view: PageView, app: string, chain: Chain, islands: Pending[], base: string | undefined) => {
    const previous = chain.context
    let release!: (context: string | undefined) => void
    chain.context = new Promise((resolve) => (release = resolve))
    const context = await previous
    const input: RenderIslandsInput = {
      islands: islands.map((island) => island.input),
      request: { url: view.url, headers: view.headers },
      seed: view.seed,
      ...(context && { context }),
      ...(chain.cargo !== undefined && { cargo: { [app]: chain.cargo } }),
      ...(chain.cargo !== undefined && view.embedded.has(app) && { embedded: [app] }),
      ...(view.nonce !== undefined && { nonce: view.nonce }),
      ...(base !== undefined && { base }),
    }
    try {
      const result = await renderer.renderIslands(input)
      release(result.context || context)
      answered?.(view, result)
      // A redirect is no failure: the framework's to follow, else the island's app's in the browser
      const failed = result.islands.filter((island) => island.error !== undefined && island.redirect === undefined)
      if (failed.length > 0) {
        console.warn(
          `[mariner] ${label} ${view.path}: islands left to the browser: ${failed.map((island) => `${island.app} (${island.error})`).join('; ')}`,
        )
      }
      islands.forEach((island, index) =>
        island.done({ rendered: result.islands[index], head: index === 0 ? result.head : '' }),
      )
    } catch (error) {
      release(context)
      // One line per page view (each app's call fails alike when the endpoint is down); none for a renderer that warned
      // once itself (no endpoint at all)
      if (!view.warned && !(error as { quiet?: boolean } | undefined)?.quiet) {
        view.warned = true
        console.warn(`[mariner] ${label} ${view.path}: ${app}'s islands left to the browser:`, error)
      }
      for (const island of islands) island.done({ head: '' })
    }
  }

  return {
    /** The island's render, in its app's call still taking islands (a new one, sent once the pass is over) */
    island: (view: PageView, input: RenderIslandInput, cargo: unknown, base: string | undefined) =>
      new Promise<ViewIsland>((done) => {
        let chain = view.apps.get(input.app)
        if (!chain) view.apps.set(input.app, (chain = { context: Promise.resolve(undefined) }))
        if (cargo !== undefined) chain.cargo ??= cargo
        if (!chain.open) {
          const islands: Pending[] = (chain.open = [])
          const app = chain
          later(() => {
            app.open = undefined
            void send(view, input.app, app, islands, base)
          })
        }
        chain.open.push({ input, done })
      }),
    /**
     * A client-only island's cargo for the browser (its `data-mariner="cargo"` script), once per app and page view and
     * only for an app no island rendered yet: a later call of the app leaves its own out. `undefined`: none to write
     */
    clientCargo: (view: PageView, app: string, cargo: unknown) => {
      if (cargo === undefined || view.apps.has(app) || view.embedded.has(app)) return undefined
      view.embedded.add(app)
      view.apps.set(app, { context: Promise.resolve(undefined), cargo })
      return embeddedCargo(app, cargo)
    },
  }
}
