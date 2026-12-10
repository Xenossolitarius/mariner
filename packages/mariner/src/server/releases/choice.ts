import { parse } from 'cookie-es'
import { base64url, sha256 } from '../utils/sha256'
import { CURRENT } from './ids'
import { plainRelease, type AcceptRelease } from './signing'

/** The request header a test tool names releases with: `Mariner-Release: app1@pr-123, app2@v1.4.0` */
export const RELEASE_HEADER = 'mariner-release'
/** The cookie the override endpoint sets: the releases a browser is given, for its session */
export const RELEASE_COOKIE = 'mariner_release'
/** The cookie a canary's side is drawn from: a random seed per browser (30 days) */
export const SEED_COOKIE = 'mariner_seed'
export const SEED_MAX_AGE = 30 * 24 * 60 * 60

/**
 * The canary seed's cookie for a page (server rendering: the render service's, Mariner in front of the page): `Path=/`,
 * so every page of the site sends it, `Secure` over https
 */
export const pageSeedCookie = (seed: string, secure: boolean) =>
  `${SEED_COOKIE}=${seed}; Max-Age=${SEED_MAX_AGE}; Path=/; SameSite=Lax; HttpOnly${secure ? '; Secure' : ''}`

/**
 * A list of releases (`app1@pr-123, app2@v1.4.0`: the header, the cookie, `?mariner=`): app → id, or
 * `current` to drop one. `accept` reads each value (default: a release id or `current`; with a secret, a
 * signed value, see `signing.ts`); items it refuses, and items that are not `app@value`, are left out
 */
export const parseReleaseList = (text: string | undefined, accept: AcceptRelease = plainRelease) => {
  const releases = new Map<string, string>()
  if (!text) return releases // no header, no cookie: the usual request
  for (const item of text.split(',')) {
    const trimmed = item.trim()
    const at = trimmed.indexOf('@')
    if (at < 1) continue
    const app = trimmed.slice(0, at)
    const id = accept(app, trimmed.slice(at + 1))
    if (id !== undefined) releases.set(app, id)
  }
  return releases
}

/** The list as the cookie and the header write it */
export const formatReleaseList = (releases: Map<string, string>) =>
  [...releases]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([app, id]) => `${app}@${id}`)
    .join(',')

const isMarinerCookie = (name: string) => name === SEED_COOKIE || name === RELEASE_COOKIE

/**
 * Mariner's cookies of a request (the seed, the overrides), by name, values decoded: `cookie-es` (h3's), the first
 * of a name winning (the most specific path comes first); the others never decoded
 */
export const marinerCookies = (header: string | undefined): Record<string, string | undefined> =>
  header ? parse(header, { filter: isMarinerCookie }) : {}

/** A new canary seed: random, URL-safe (Web Crypto: there in Node, Deno, Bun and Workers) */
export const newSeed = () => base64url(globalThis.crypto.getRandomValues(new Uint8Array(12)))

/**
 * The user's bucket for an app's canary, from 0 to 99.99: the same seed lands in the same bucket for an app,
 * and each app draws on its own (one user is not on every canary)
 */
export const canaryBucket = (seed: string, app: string) => {
  const digest = sha256(`${seed}:${app}`)
  const first = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0
  return (first % 10_000) / 100
}

/** Why a request gets the release it gets */
export type ChoiceReason = 'override' | 'canary' | 'live'

export type ReleaseChoice = { id: string; why: ChoiceReason }

export type ChoiceInput = {
  app: string
  /** The app's live release (null: it has none) */
  live: string | null
  /** The releases the app has */
  has: (id: string) => boolean
  canary: { release: string; share: number } | null
  /** The releases the request names: its `Mariner-Release` header, then its cookie (null: overrides are off) */
  header?: Map<string, string> | null
  cookie?: Map<string, string> | null
  /** The canary seed (undefined: the request has none; `seed()` makes one when a canary needs it) */
  seed: () => string
}

/**
 * The release an app runs for a request: one the request names (the header first, then the cookie: an
 * override, when the app has it), else the canary for a user whose bucket is under its share, else the live
 * one. Null: the app has no release to give
 */
export const chooseRelease = (input: ChoiceInput): ReleaseChoice | null => {
  const fromHeader = input.header?.get(input.app)
  if (fromHeader !== CURRENT) {
    if (fromHeader !== undefined && input.has(fromHeader)) return { id: fromHeader, why: 'override' }
    const fromCookie = input.cookie?.get(input.app)
    // A dropped one is the live one, as anyone gets it (a canary still applies)
    if (fromCookie !== undefined && fromCookie !== CURRENT && input.has(fromCookie)) {
      return { id: fromCookie, why: 'override' }
    }
  }
  const { canary } = input
  if (canary && canary.release !== input.live && input.has(canary.release)) {
    if (canaryBucket(input.seed(), input.app) < canary.share) return { id: canary.release, why: 'canary' }
  }
  return input.live === null ? null : { id: input.live, why: 'live' }
}

/**
 * Where the override endpoint may send the browser back to: a URL on the origin it came from (its
 * `Referer`) or on the server's own. Undefined: nowhere (the endpoint answers a page with a link instead)
 */
export const allowedReturn = (target: string | null, referer: string | undefined, own: string) => {
  if (!target) return undefined
  let url: URL
  try {
    url = new URL(target, own)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  const origins = new Set([new URL(own).origin])
  try {
    if (referer) origins.add(new URL(referer).origin)
  } catch {
    // An unreadable Referer allows nothing more
  }
  return origins.has(url.origin) ? url.href : undefined
}
