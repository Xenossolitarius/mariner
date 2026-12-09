import type { CargoLoader, CargoModule } from '../server/serve/cargo-cache'
import { bundledFiles, type BundledFile } from '../server/serve/files'
import {
  createHandler,
  type HandlerParts,
  type MarinerCacheKey,
  type MarinerHandler,
  type MarinerHandlerOptions,
  type MarinerPreviewOptions,
} from '../server/serve/handler'
import type { CanaryConfig } from '../server/releases/types'

// What the Nitro module mounts, at run time: the route handler and the middleware in front of it. The module
// (index.ts) writes virtual modules that import these with the dist dir's files and cargo bundled in. Imports
// nothing of Nitro, h3 or Node, not even lazily: it runs on every preset, Workers included (the preview pages,
// Node presets only, come in through `loadPreview`, which only a Node preset's virtual module gives)

/** What Mariner reads of an h3 event (Nitro's) */
export type NitroEventLike = {
  req: Request
  context: { routeRules?: { cache?: unknown }; marinerRequest?: Request; [key: string]: unknown }
  res: { headers: Headers; errHeaders: Headers }
}

/** The options of a cache route rule Mariner reads: what it keys a response by */
export type CacheRuleLike = {
  varies?: string[]
  allowCookies?: string[]
  allowQuery?: boolean | string[]
  allowAuthorization?: boolean
}

/**
 * What a cache rule keys a response by, as ocache (Nitro's `cache` rule) keys it: the headers in `varies`
 * (and the credential headers with `allowAuthorization`), the cookies in `allowCookies` (none named: the whole
 * `Cookie` header when `varies` has it), and the query parameters in `allowQuery` (`true`: the whole query;
 * by default none)
 */
export const cacheKeyOf = (rule: CacheRuleLike): MarinerCacheKey => {
  const headers = [
    ...new Set([
      ...(rule.varies ?? []).filter(Boolean).map((name) => name.toLowerCase()),
      ...(rule.allowAuthorization ? ['authorization', 'proxy-authorization'] : []),
    ]),
  ]
  const cookies = (rule.allowCookies ?? []).map((name) => name?.trim()).filter(Boolean)
  return {
    cookies: cookies.length > 0 ? cookies : headers.includes('cookie') ? true : [],
    headers: headers.filter((name) => name !== 'cookie'),
    query: rule.allowQuery === true ? true : (rule.allowQuery || []).filter(Boolean),
  }
}

export type MarinerRouteOptions = {
  rootBase?: string
  /** The dist dir's URL, read over fetch (the files are not bundled, only the cargo) */
  origin?: string
  /** Headers for the origin (with `Authorization` from the environment, `SAIL_ORIGIN_AUTHORIZATION`) */
  originHeaders?: Record<string, string>
  /** The environment variable the origin's `Authorization` is read from at run time */
  originAuthorizationEnv?: string
  /** With an origin: how long what was read of it is used, in ms (default 1000) */
  releaseTtl?: number
  overrides?: boolean
  /** The secret (baked in at build time); without one, `SAIL_OVERRIDE_SECRET` from the environment, read at run time */
  overrideSecret?: string
  /** The environment variable the secret is read from at run time */
  overrideSecretEnv?: string
  canary?: Record<string, CanaryConfig | null>
  /** `/{rootBase}/_mariner/releases` (`sail serve --release-index`) */
  releaseIndex?: boolean
  preview?: MarinerPreviewOptions | false
  /** The dist dir's files, bundled (path → size, tag, lazy import) */
  files: Record<string, BundledFile>
  /** Every built cargo of the dir (`cargo.mjs`, or `cargo.js` of an earlier build), bundled (path → its module) */
  cargo: Record<string, CargoModule>
  /** `cache.defaults` of the Nitro config: merged into every cache rule, as Nitro merges them */
  cacheDefaults?: CacheRuleLike
  /** The preview pages' module (`dist/nitro/preview.mjs`): Node presets with `preview` only */
  loadPreview?: HandlerParts['preview']
}

/** The environment of the process (Node, Bun, Deno's compat, Workers with `nodejs_compat`); empty where there is none */
const environment = () => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}

/** A cargo loader over the bundled cargo modules */
const bundledCargo =
  (table: Record<string, CargoModule>): CargoLoader =>
  async (file) => {
    if (!Object.hasOwn(table, file)) throw new Error(`${file} is not in the server build (build the server again)`)
    return table[file]
  }

/**
 * The route handler: Mariner's handler over the bundled dist dir, given the request as it came in (the
 * middleware kept it: a cache rule hands the handler a request narrowed to what it keys) and what the
 * matched cache rule keys. CORS is the middleware's
 */
export const createMarinerRoute = (options: MarinerRouteOptions) => {
  let handler: MarinerHandler | undefined
  const handlerOptions = (): MarinerHandlerOptions => {
    const env = environment()
    const secret = options.overrideSecret ?? env[options.overrideSecretEnv ?? 'SAIL_OVERRIDE_SECRET']
    const authorization = env[options.originAuthorizationEnv ?? 'SAIL_ORIGIN_AUTHORIZATION']
    const ttl = options.releaseTtl ?? 1000
    return {
      ...(options.origin
        ? {
            origin: {
              url: options.origin,
              headers: { ...options.originHeaders, ...(authorization && { Authorization: authorization }) },
              ttl,
            },
            releaseTtl: ttl,
          }
        : // The files are the build's: they never change while it runs
          { files: bundledFiles(options.files), releaseTtl: Number.POSITIVE_INFINITY }),
      cargo: bundledCargo(options.cargo),
      rootBase: options.rootBase,
      overrides: options.overrides === true,
      ...(secret && { overrideSecret: secret }),
      ...(options.canary && { canary: options.canary }),
      ...(options.releaseIndex && { releaseIndex: true }),
      ...(options.preview && { preview: options.preview }),
      cors: false,
    }
  }
  return (event: NitroEventLike) => {
    handler ??= createHandler(handlerOptions(), options.loadPreview ? { preview: options.loadPreview } : {})
    const request = event.context.marinerRequest ?? event.req
    const rule = event.context.routeRules?.cache
    const cached =
      rule && typeof rule === 'object'
        ? cacheKeyOf({ ...options.cacheDefaults, ...(rule as CacheRuleLike) })
        : undefined
    return handler(request, cached ? { cached } : undefined)
  }
}

/** Mariner's CORS headers for a request's origin: it back, with credentials, or `*` */
const corsHeaders = (origin: string | null): [string, string][] =>
  origin
    ? [
        ['Access-Control-Allow-Origin', origin],
        ['Access-Control-Allow-Credentials', 'true'],
      ]
    : [['Access-Control-Allow-Origin', '*']]

/** Adds names to a `Vary` (unless it varies by everything, or by them already) */
const appendVary = (headers: Headers, names: string) => {
  const all = (headers.get('vary') ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  const known = new Set(all.map((name) => name.toLowerCase()))
  if (known.has('*')) return
  for (const name of names.split(',').map((one) => one.trim())) {
    if (name && !known.has(name.toLowerCase())) {
      known.add(name.toLowerCase())
      all.push(name)
    }
  }
  if (all.length > 0) headers.set('Vary', all.join(', '))
}

/**
 * What h3 would put over Mariner's own headers: what the rules inside this middleware (a cache rule's
 * `max-age`) or before it (a `cors` rule's `Vary`) left on the event, which h3 sets over the response's.
 * Mariner's `Cache-Control` stays where it set one (`navigator.js` revalidated, hashed files immutable,
 * `no-store`); where it left it to a cache rule, the rule's goes through. A `Vary` is added to Mariner's,
 * never put in its place. (A `headers` rule sets its headers after this, over everything: the module warns)
 */
const keepOwnHeaders = (event: NitroEventLike, headers: Headers) => {
  const prepared = event.res.headers
  if (headers.has('cache-control')) prepared.delete('cache-control')
  const vary = prepared.get('vary')
  if (vary !== null) {
    appendVary(headers, vary)
    prepared.delete('vary')
  }
}

/**
 * The middleware in front of Mariner's routes, before any cache rule: it keeps the request as it came in
 * (for the handler), keeps Mariner's `Cache-Control` and `Vary` over what route rules would put in their
 * place, and answers CORS as `sail serve` does, on every response, cached or not (a cache rule stores no CORS
 * headers): preflights, the origin back with credentials, `Vary: Origin`
 */
export const createMarinerMiddleware =
  ({ cors = true }: { cors?: boolean } = {}) =>
  async (event: NitroEventLike, next: () => unknown) => {
    const request = event.req
    event.context.marinerRequest = request
    const origin = request.headers.get('origin')
    if (cors && request.method === 'OPTIONS') {
      const headers = new Headers(corsHeaders(origin))
      headers.set('Vary', 'Origin')
      headers.set('Access-Control-Allow-Methods', 'GET, HEAD')
      headers.set('Access-Control-Allow-Headers', request.headers.get('access-control-request-headers') ?? '*')
      if (request.headers.get('access-control-request-private-network') === 'true') {
        headers.set('Access-Control-Allow-Private-Network', 'true')
      }
      headers.set('Access-Control-Max-Age', '600')
      return new Response(null, { status: 204, headers })
    }
    // An error h3 answers (a 404 of no route, a 500) gets them too
    if (cors) {
      for (const [name, value] of corsHeaders(origin)) event.res.errHeaders.set(name, value)
      event.res.errHeaders.set('Vary', 'Origin')
    }
    const result = await next()
    if (result instanceof Response) {
      const headers = new Headers(result.headers)
      if (cors) {
        for (const [name, value] of corsHeaders(origin)) headers.set(name, value)
        appendVary(headers, 'Origin')
      }
      keepOwnHeaders(event, headers)
      return new Response(result.body, { status: result.status, statusText: result.statusText, headers })
    }
    if (!cors) return result
    // A 304 a cache rule answers (h3's HTTPResponse), or anything else: through its headers, or h3's
    const headers = (result as { headers?: unknown } | null)?.headers
    if (headers instanceof Headers) {
      for (const [name, value] of corsHeaders(origin)) headers.set(name, value)
      appendVary(headers, 'Origin')
    } else for (const [name, value] of corsHeaders(origin)) event.res.headers.set(name, value)
    return result
  }
