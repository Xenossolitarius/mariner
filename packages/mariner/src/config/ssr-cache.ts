// Server rendering's cache policy (experimental): `ssr: { cache }` checked and made the manifest's policy. Loaded by the
// build only for an `ssr: { … }` app (the build worker of every other app stays as small)
import { isPlainObject, SSR_CACHE_MAX_AGE, type SsrCacheConfig, type SsrCachePolicy, ssrFieldProblem } from './ssr'
import { prerenderProblem } from './ssr-prerender'

/** A header's or a cookie's name: an HTTP token */
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

/** What is wrong with a list of names under `vary` (undefined: nothing) */
const namesProblem = (names: unknown, what: 'headers' | 'cookies') => {
  if (names === undefined) return undefined
  if (!Array.isArray(names)) return `ssr.cache.vary.${what} must be an array of ${what.slice(0, -1)} names`
  for (const name of names as unknown[]) {
    if (typeof name !== 'string' || !TOKEN.test(name)) {
      return `ssr.cache.vary.${what}: ${JSON.stringify(name)} is no ${what.slice(0, -1)} name`
    }
    if (what === 'headers' && name.toLowerCase() === 'cookie') {
      return 'ssr.cache.vary.headers: name the cookies in ssr.cache.vary.cookies (the cookie header would key every visitor apart)'
    }
  }
  return undefined
}

/** What is wrong with a config's `ssr.cache` (undefined: nothing) */
const cacheProblem = (cache: unknown): string | undefined => {
  if (cache === undefined || cache === true) return undefined
  if (!isPlainObject(cache)) {
    return `ssr.cache must be true or { maxAge?, vary? } (server rendering's cache), got ${JSON.stringify(cache)}`
  }
  for (const key of Object.keys(cache)) {
    if (key !== 'maxAge' && key !== 'vary') return `ssr.cache has no option ${key}: { maxAge?, vary? }`
  }
  const { maxAge, vary } = cache
  if (maxAge !== undefined && (typeof maxAge !== 'number' || !Number.isFinite(maxAge) || maxAge <= 0)) {
    return `ssr.cache.maxAge must be a number of seconds above 0, got ${JSON.stringify(maxAge)}`
  }
  if (vary === undefined) return undefined
  if (!isPlainObject(vary)) return 'ssr.cache.vary must be { headers?, cookies? }'
  for (const key of Object.keys(vary)) {
    if (key !== 'headers' && key !== 'cookies') return `ssr.cache.vary has no option ${key}: { headers?, cookies? }`
  }
  return namesProblem(vary.headers, 'headers') ?? namesProblem(vary.cookies, 'cookies')
}

/** What is wrong with a config's `ssr` field, its `cache` and `prerender` too (undefined: nothing; absent is fine) */
export const ssrConfigProblem = (ssr: unknown): string | undefined =>
  ssrFieldProblem(ssr) ??
  (isPlainObject(ssr) ? (cacheProblem(ssr.cache) ?? prerenderProblem(ssr.prerender)) : undefined)

/** A config's `ssr` says the app renders on the server (`true`, or a valid `{ cache, prerender }`); never throws */
export const serverRendered = (ssr: unknown) =>
  ssr === true || (isPlainObject(ssr) && ssrConfigProblem(ssr) === undefined)

const sortedNames = (names: readonly string[] | undefined, lower: boolean) =>
  names && names.length > 0 ? [...new Set(names.map((name) => (lower ? name.toLowerCase() : name)))].sort() : undefined

/**
 * The app's cache policy (`ssr: { cache }`), as its manifest records it: `maxAge` (default 60 s), the header names lower
 * case, the names sorted and once each; undefined without `cache`. Throws on a value `ssrConfigProblem` refuses
 */
export const ssrCachePolicy = (config: { ssr?: unknown }): SsrCachePolicy | undefined => {
  const problem = ssrConfigProblem(config.ssr)
  if (problem) throw new TypeError(problem)
  if (!isPlainObject(config.ssr)) return undefined
  const cache = (config.ssr as { cache?: true | SsrCacheConfig }).cache
  if (cache === undefined) return undefined
  const given = cache === true ? {} : cache
  const headers = sortedNames(given.vary?.headers, true)
  const cookies = sortedNames(given.vary?.cookies, false)
  return {
    maxAge: given.maxAge ?? SSR_CACHE_MAX_AGE,
    ...((headers || cookies) && { vary: { ...(headers && { headers }), ...(cookies && { cookies }) } }),
  }
}
