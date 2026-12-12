import { parse as parseCookies } from 'cookie-es'
import { base64url, bytesOfBase64url } from '../utils/sha256'
import { jsonLoss } from './json'

// Server rendering (experimental): one call of the render service, as the service in process (`createMarinerRenderer`),
// the serve handler's endpoint and `sail dev`'s answer it: what it takes and gives, the check of what a backend sent,
// the context token a page view's calls carry, and the page's request as the renders see it. No imports of Node (the
// serve handler imports it, bundled for Workers too)

/** An island of the page: its app, its props, and its `id` (the app's ids include it: give the island's) */
export type RenderIslandInput = { app: string; props?: Record<string, unknown>; id?: string }

/** The request the page answers, as the backend got it */
export type RenderRequestInfo = {
  /**
   * Its URL (absolute): `context.request` of the renders, Helm's route on the server (its path under `base`, its
   * search: the `defineRoutes` loaders that run), the `Secure` of a cookie the service sets
   */
  url?: string
  /**
   * The headers the backend forwards: `cookie` (the canary seed, the override cookie), `mariner-release` (an
   * override), and what the apps may read (`accept-language`, `user-agent`)
   */
  headers?: Record<string, string | string[] | undefined>
  /**
   * `POST`: the page answers a form an app rendered (`<Form method="post">`, submitted before it hydrated or without
   * JavaScript). The action of the React Router route the URL matches runs once in the page view, with `body` and the
   * headers (its `content-type` and `origin` too), then its loaders; its data is what `useActionData()` reads, its
   * cookies are in the result's `cookies`, its `redirect()` is the island's `redirect` (`submitted`: answer with it).
   * Never for a form of another site (`Origin`, `Sec-Fetch-Site`), and without an action on the route the page renders
   * as for a `GET`. Any other method, and none, is a `GET`. Send it only for a form the apps may take: one the backend
   * handled itself would run the action too
   */
  method?: string
  /** The form as it came (`method` `POST`): its text, or its bytes (in process only; JSON has none) */
  body?: string | Uint8Array
}

export type RenderIslandsInput = {
  islands: RenderIslandInput[]
  request?: RenderRequestInfo
  /**
   * The token a previous call for the same page view returned: its releases and cargo are reused, and its Lighthouse
   * state is where this call's starts. Several (an array): the tokens of the page view's earlier calls, made in
   * parallel (one per microfrontend), merged: their apps are disjoint, so their releases, cargo, apps and state are a
   * union (a later token winning); a token that is not one is left out
   */
  context?: string | string[]
  /**
   * A canary seed the backend drew for the page view (`newSeed`'s shape: up to 64 of `A-Z a-z 0-9 _ -`), for a visitor
   * without a `mariner_seed` cookie: a canary that needs a seed takes it in place of drawing one, and the call returns
   * the cookie as it does for a seed it drew. Give the same seed to every call of the page view (calls per
   * microfrontend): each app's side comes from the one seed, and the backend sets one cookie
   */
  seed?: string
  /**
   * App → its cargo for the page view, from the backend (JSON only: a value JSON cannot give back as it is throws a
   * `TypeError`; `undefined` is no value). It replaces the app's cargo run and the value a `context` carries: the app's
   * renders read it with `useCargo()`, the head embeds it for the browser, the context carries it. Only an app whose
   * cargo is the page view's takes it (cargo mode `runtime`, `inline` or `page`); a `build` app's islands, or those of
   * an app without cargo, fail (`CARGO_NOT_TAKEN`: no HTML, their `src` kept). An app with no island in the
   * call is left out. Give an app the same value in every call of a page view (its head part embeds it once)
   */
  cargo?: Record<string, unknown>
  /**
   * The apps whose cargo the page already embeds (`<script type="application/json" data-mariner="cargo" data-app>`, the
   * backend's or the page's own): their head part leaves the cargo script out, so the page has one per app. Give their
   * value in `cargo` (Mariner in front of the page reads it from the page's script)
   */
  embedded?: string[]
  /** The page's CSP nonce: on the head part's tags */
  nonce?: string
  /**
   * The page's Helm base (`/shop`; `''`: none), as the page gives it (`window.__MARINER__.helm.base`): the routes match
   * the URL's path under it. The browser's Helm takes it from the state when the page gives none
   */
  base?: string
  /**
   * `false`: no island of the call is taken from the render cache or kept in it (a preview, a page behind a login), and
   * the apps' renders see the whole request. Default: the apps whose release keeps its renders (`ssr: { cache }`) use it
   */
  cache?: boolean
  /**
   * A streamed call (NDJSON, `renderIslandsStream`) for a page written in order: an island's HTML may come in parts. An
   * app that streams its HTML (React: its shell first, each Suspense part as it resolves) gives the island its first
   * part in its app part, marked `rest: true`, then a `rest` part per piece (`RenderStreamRest`), the last one `last:
   * true`; write each piece right after the island, in order, before what follows it. Ignored by a call answered whole
   * (JSON, `renderIslands`); never for an app whose release keeps its renders (`ssr: { cache }`)
   */
  inOrder?: boolean
}

export type RenderedIsland = {
  app: string
  id?: string
  /** The app's server HTML, for inside the island (absent: the island keeps its fallback; `error` says why) */
  html?: string
  /**
   * Attributes for the island's tag: `src`, the module of the release it rendered (pinned, so the browser runs the
   * code the HTML came from), and with `html`, `ssr` (empty). None: leave the island as it is
   */
  attributes: Record<string, string>
  /** The release it rendered (absent: the dir has no release records) */
  release?: string
  /** How long its render took (or what failed before it), in ms */
  ms: number
  error?: string
  /**
   * Where its render navigated (a URL): the island has no HTML (`error` says `redirected`) and keeps its fallback, so
   * the browser renders it. The backend may answer the page with a redirect there
   */
  redirect?: string
  /**
   * Its app's router ran an action for the page's form (`request.method` `POST`). With `redirect`, answer the page
   * with it (`303`), or the visitor never gets there: the browser's router does not run the action again
   */
  submitted?: true
  /** Its HTML is a render the service kept (its app's `ssr: { cache }`), replayed for the same inputs */
  cached?: true
  /** A streamed call in order (`inOrder`): `html` is its first part, the rest follows in `rest` parts */
  rest?: true
}

/**
 * A piece of an island's HTML after its first part (a streamed call in order, `inOrder`): React's Suspense parts and
 * the inline scripts putting them in place (with the call's nonce). Write it right after the island (after its marker),
 * in order, before what follows the island on the page. The island's last piece is `last: true` (its `html` may be
 * empty), with `error` when a part failed after the first (React hands that part to the browser)
 */
export type RenderedRest = { app: string; id: string; html: string; last?: true; error?: string }

/**
 * One microfrontend's part of a page view (server rendering, experimental): its islands as rendered (a streamed island
 * needs its `id`) and its head part, what a streamed page appends as its result (`streamedMarkup`)
 */
export type RenderedApp = { app: string; islands: RenderedIsland[]; head: string }

export type RenderIslandsResult = {
  islands: RenderedIsland[]
  /**
   * For the page's `<head>` (before `</head>`): each app's CSS file, its cargo, its Lighthouse state
   * (`<script type="application/json" data-mariner="lighthouse" data-app="{app}">`: the beacons its renders wrote,
   * what its islands read of other apps' and persisted ones), and what the renders gave for the head; once per app per
   * page view (a call with `context` leaves out the apps an earlier call gave, and embeds only the beacons it changed)
   */
  head: string
  /** Give it to the next call for the same page view */
  context: string
  /**
   * For the page's response: `no-store` when an app has per-request cargo (`runtime`, `inline`, or a call's `cargo`)
   * or a canary or an override chose a release, else `no-cache`
   */
  cacheControl: string
  /**
   * `Set-Cookie` values for the page's response: the canary seed a canary drew for this visitor, or took from the
   * call's `seed` (`Path=/`; calls of one page view with the same `seed` give the same cookie: set it once)
   */
  cookies: string[]
}

/** What a call's `context` carries from one call of a page view to the next (`sail dev`'s: no releases) */
export type PageViewContext = {
  v: 1
  /** App → its release (null: the dir has no release records) */
  releases: Record<string, string | null>
  /** App → its cargo's value (`runtime`, `inline`, `page`), as the head embedded it */
  cargo: Record<string, unknown>
  /** The apps whose head part was given */
  apps: string[]
  /** The canary seed drawn for the page view */
  seed?: string
  /** A canary or an override chose a release */
  varies?: boolean
  /**
   * App → its Lighthouse state so far (beacon key → value: its own beacons it wrote, JSON-safe, never a persisted one):
   * the app's graph in the next call starts from it, and that call's head part embeds only what it changes
   */
  state?: Record<string, Record<string, unknown>>
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** A canary seed as a call or a context gives it (`newSeed`'s: 16 base64url characters) */
export const SEED_PATTERN = /^[\w-]{1,64}$/

/** A page view's context as the token a call returns (base64url JSON) */
export const encodeContext = (context: PageViewContext) => base64url(encoder.encode(JSON.stringify(context)))

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const allStrings = (values: unknown[]) => {
  for (const one of values) if (typeof one !== 'string') return false
  return true
}

/** A context token as a page view's context; null when it is not one (ignored: the call chooses afresh) */
export const decodeContext = (token: string | undefined): PageViewContext | null => {
  if (!token) return null
  try {
    const value = JSON.parse(decoder.decode(bytesOfBase64url(token))) as unknown
    if (!isRecord(value) || value.v !== 1 || !isRecord(value.releases) || !isRecord(value.cargo)) return null
    if (!Array.isArray(value.apps) || !allStrings(value.apps)) return null
    // Plain JSON: a loop, not a closure per check, and no array of the values
    for (const app in value.releases) {
      const id = value.releases[app]
      if (id !== null && typeof id !== 'string') return null
    }
    if (value.state !== undefined) {
      if (!isRecord(value.state)) return null
      for (const app in value.state) if (!isRecord(value.state[app])) return null
    }
    return {
      v: 1,
      releases: value.releases as Record<string, string | null>,
      cargo: value.cargo,
      apps: value.apps as string[],
      ...(typeof value.seed === 'string' && SEED_PATTERN.test(value.seed) && { seed: value.seed }),
      ...(value.varies === true && { varies: true }),
      ...(isRecord(value.state) && { state: value.state as Record<string, Record<string, unknown>> }),
    }
  } catch {
    return null
  }
}

/**
 * The page view's context from a call's `context`: one token, or the tokens of the page view's earlier calls merged in
 * their order (releases, cargo and state a union, a later token's app winning; the apps in order of first mention; the
 * first token's seed; `varies` when any says so). Null when no token is one (the call chooses afresh)
 */
export const decodeContexts = (given: string | readonly string[] | undefined): PageViewContext | null => {
  if (given === undefined) return null
  // One token (the usual call): no list made
  if (typeof given === 'string') return decodeContext(given)
  const tokens = given
  const contexts: PageViewContext[] = []
  for (const token of tokens) {
    const one = decodeContext(token)
    if (one !== null) contexts.push(one)
  }
  if (contexts.length <= 1) return contexts[0] ?? null
  const merged: PageViewContext = { v: 1, releases: {}, cargo: {}, apps: [] }
  const state: Record<string, Record<string, unknown>> = {}
  const apps = new Set<string>()
  for (const one of contexts) {
    Object.assign(merged.releases, one.releases)
    Object.assign(merged.cargo, one.cargo)
    for (const app of one.apps) apps.add(app)
    if (one.seed !== undefined) merged.seed ??= one.seed
    if (one.varies) merged.varies = true
    Object.assign(state, one.state)
  }
  merged.apps = [...apps]
  if (Object.keys(state).length) merged.state = state
  return merged
}

const isStringMap = (value: unknown) => {
  if (!isRecord(value)) return false
  for (const one of Object.values(value)) {
    if (one === undefined || typeof one === 'string') continue
    if (!Array.isArray(one) || !allStrings(one)) return false
  }
  return true
}

/**
 * Checks what a call was given (a backend's JSON): the islands (each an `app`, an object of `props`, a string `id`),
 * the request, the context, the cargo (JSON per app), the nonce. Throws a `TypeError` naming what is wrong
 */
export const checkRenderInput = (input: unknown): RenderIslandsInput => {
  if (!isRecord(input))
    throw new TypeError(
      'the render input is an object: { islands, request?, context?, seed?, cargo?, embedded?, nonce?, base?, cache?, inOrder? }',
    )
  if (!Array.isArray(input.islands)) throw new TypeError('islands: an array of { app, props?, id? }')
  const given = input.islands as unknown[]
  for (let i = 0; i < given.length; i++) {
    const island = given[i]
    if (!isRecord(island) || typeof island.app !== 'string' || island.app === '') {
      throw new TypeError(`islands[${i}]: { app, props?, id? } with the app's name`)
    }
    if (island.props !== undefined && island.props !== null && !isRecord(island.props)) {
      throw new TypeError(`islands[${i}].props: an object`)
    }
    if (island.id !== undefined && typeof island.id !== 'string') throw new TypeError(`islands[${i}].id: a string`)
  }
  const request = input.request
  if (request !== undefined) {
    if (!isRecord(request)) throw new TypeError('request: { url?, headers?, method?, body? }')
    if (request.url !== undefined && typeof request.url !== 'string') throw new TypeError('request.url: a string')
    if (request.headers !== undefined && !isStringMap(request.headers)) {
      throw new TypeError('request.headers: header names to strings')
    }
    if (request.method !== undefined && typeof request.method !== 'string') {
      throw new TypeError('request.method: a string')
    }
    if (request.body !== undefined && typeof request.body !== 'string' && !(request.body instanceof Uint8Array)) {
      throw new TypeError("request.body: the form's text (or its bytes, in process)")
    }
  }
  const context = input.context
  if (context !== undefined && typeof context !== 'string' && !(Array.isArray(context) && allStrings(context))) {
    throw new TypeError("context: a string, or an array of strings (the tokens of the page view's earlier calls)")
  }
  if (input.seed !== undefined && (typeof input.seed !== 'string' || !SEED_PATTERN.test(input.seed))) {
    throw new TypeError('seed: up to 64 of A-Z a-z 0-9 _ - (a canary seed, as the mariner_seed cookie holds one)')
  }
  const cargo = input.cargo
  if (cargo !== undefined) {
    if (!isRecord(cargo) || Object.getPrototypeOf(cargo) !== Object.prototype) {
      throw new TypeError("cargo: an object of each app's cargo ({ app: value })")
    }
    for (const [app, value] of Object.entries(cargo)) {
      if (!APP_NAME.test(app)) throw new TypeError(`cargo: ${JSON.stringify(app)} is no app's name`)
      const loss = value === undefined ? undefined : jsonLoss(value)
      if (loss !== undefined) throw new TypeError(`cargo.${app}: JSON only (${loss} is not)`)
    }
  }
  const embedded = input.embedded
  if (embedded !== undefined && !(Array.isArray(embedded) && validAppNames(embedded))) {
    throw new TypeError('embedded: an array of app names (the apps whose cargo script the page has)')
  }
  if (input.nonce !== undefined && typeof input.nonce !== 'string') throw new TypeError('nonce: a string')
  if (input.cache !== undefined && typeof input.cache !== 'boolean') throw new TypeError('cache: a boolean')
  if (input.inOrder !== undefined && typeof input.inOrder !== 'boolean') throw new TypeError('inOrder: a boolean')
  const base = input.base
  if (base !== undefined && (typeof base !== 'string' || (base !== '' && !BASE_PATH.test(base)))) {
    throw new TypeError("base: a path starting with / (no query or hash), or ''")
  }
  return input as RenderIslandsInput
}

/** An app's cargo a call gives (undefined: none; `undefined` is no value) */
export const sentCargo = (input: Pick<RenderIslandsInput, 'cargo'>, app: string) => {
  if (!input.cargo || !Object.hasOwn(input.cargo, app)) return undefined
  const value = input.cargo[app]
  return value === undefined ? undefined : { value }
}

/** An app's name, as a call's `cargo` keys name one: no slash, whitespace, `?` or `#` */
const APP_NAME = /^[^\s/?#]+$/

const validAppNames = (apps: unknown[]) => {
  for (const app of apps) if (typeof app !== 'string' || !APP_NAME.test(app)) return false
  return true
}

/** A page base: a path starting with `/`, no query or hash */
const BASE_PATH = /^\/[^?#]*$/

/** The forwarded headers, by lower-case name (a list joined: `; ` for cookies, else `, `) */
export const headersOf = (request: RenderRequestInfo | undefined) => {
  const headers = new Map<string, string>()
  for (const [name, value] of Object.entries(request?.headers ?? {})) {
    if (value === undefined) continue
    const key = name.toLowerCase()
    const separator = key === 'cookie' ? '; ' : ', '
    const text = Array.isArray(value) ? value.join(separator) : value
    const earlier = headers.get(key)
    headers.set(key, earlier === undefined ? text : `${earlier}${separator}${text}`)
  }
  return headers
}

/**
 * The page's request as an app whose renders are kept sees it (`ssr: { cache }`): the URL's origin, its path and
 * search only for an app with routes (Helm's: the key holds them), and only the headers and cookies its `vary` names
 * (each in the key). Undefined without an absolute URL
 */
export const narrowedRequest = (
  url: string | undefined,
  headers: Map<string, string>,
  vary: { headers?: readonly string[]; cookies?: readonly string[] } | undefined,
  routed: boolean,
) => {
  if (!url) return undefined
  let page: URL
  try {
    page = new URL(url)
  } catch {
    return undefined
  }
  const kept: [string, string][] = []
  for (const name of vary?.headers ?? []) {
    const value = headers.get(name)
    if (value !== undefined) kept.push([name, value])
  }
  const cookies = varyCookies(headers.get('cookie'), vary?.cookies)
  const cookie = Object.entries(cookies)
    .filter((entry): entry is [string, string] => entry[1] !== null)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ')
  if (cookie) kept.push(['cookie', cookie])
  try {
    return new Request(routed ? `${page.origin}${page.pathname}${page.search}` : `${page.origin}/`, { headers: kept })
  } catch {
    return undefined
  }
}

/** Leaves a cookie's value as it was sent: the narrowed request sends it on as it came */
const raw = (value: string) => value

/** The values of the cookies `names` lists in a `Cookie` header, as sent (null: not sent), by name */
export const varyCookies = (header: string | undefined, names: readonly string[] | undefined) => {
  const found: Record<string, string | null> = Object.create(null)
  if (!names?.length) return found
  const sent = header ? parseCookies(header, { decode: raw }) : {}
  for (const name of names) found[name] = Object.hasOwn(sent, name) ? sent[name]! : null
  return found
}

/** The page's request as a `Request` for the renders' `context.request` (none without an absolute URL) */
export const requestOf = (url: string | undefined, headers: Map<string, string>) => {
  if (!url) return undefined
  try {
    return new Request(url, { headers: [...headers] })
  } catch {
    return undefined
  }
}

/** A form the page answers (`RenderRequestInfo.method` `POST`): what a router's action is given, with the headers */
export type Submission = { body?: string | Uint8Array }

/** A URL's host, or null */
const hostOf = (url: string | undefined) => (url && URL.canParse(url) ? new URL(url).host : null)

/**
 * Whether a form came from the page's own site: a browser says so on every `POST` (`Origin`; `Sec-Fetch-Site`). Its
 * host is the page's, as the caller's URL or what is in front (`X-Forwarded-Host`) names it. A request that says
 * nothing is no browser's, and carries no visitor's cookies by itself
 */
const fromThisSite = (url: string | undefined, headers: Map<string, string>) => {
  const site = headers.get('sec-fetch-site')
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false
  const origin = headers.get('origin')
  if (origin === undefined) return true
  const host = hostOf(origin)
  return host !== null && (host === hostOf(url) || host === headers.get('x-forwarded-host')?.split(',')[0]?.trim())
}

/**
 * The form the page answers, for its app's router: a `POST` from the page's own site. Undefined for any other request
 * (the page renders as for a `GET`); a form of another site is refused with a line in the log: the visitor's cookies
 * came with it, but the visitor did not send it
 */
export const submissionOf = (
  request: RenderRequestInfo | undefined,
  headers: Map<string, string>,
): Submission | undefined => {
  if (request?.method?.toUpperCase() !== 'POST') return undefined
  if (!fromThisSite(request.url, headers)) {
    console.warn(
      `[mariner] a form another site sent (${headers.get('origin') ?? headers.get('sec-fetch-site')}) runs no action: ${request.url ?? 'no URL'} renders as for a GET`,
    )
    return undefined
  }
  return request.body === undefined ? {} : { body: request.body }
}
