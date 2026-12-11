import { LRUCache } from 'lru-cache'

// The proxy's cache of whole pages (server rendering, experimental): a buffered page as it went out (its bytes, status
// and headers), kept when the site's answer says a shared cache may keep it and every app rendered on it keeps its
// renders (`ssr: { cache }`), for the shortest of their times. Looked up before the site is asked: per URL what the
// last page kept there was made of (its apps, the request headers the site's `Vary` names, its base), then the page
// under the key those give (the URL, those headers' values, and the render service's key of the apps: their releases,
// the request parts their `vary` names, the beacons and routes noted). No imports of Node: Workers run it too

/** What a URL's last kept page was made of: what its next lookup needs before the site answers */
export type PageDescriptor = {
  /** The apps whose islands it rendered, in page order */
  apps: string[]
  /** The request headers the site's `Vary` named, lower case */
  vary: string[]
  /** The page's Helm base (the site's `Mariner-Base`, else the proxy's) */
  base?: string
}

/** A page as it went out */
export type KeptPage = {
  body: Uint8Array
  status: number
  statusText: string
  headers: [string, string][]
  /** When it was kept (`Date.now()`): its `Age` */
  at: number
}

/** The page cache's counts: lookups that found a page and those that did not, its pages and their bytes */
export type PageCacheStats = { hits: number; misses: number; entries: number; size: number; maxSize: number }

/** URLs whose descriptor is kept at most */
const DESCRIPTORS = 4096

/** A directive's seconds (`60`, `"60"`), undefined for anything else */
const seconds = (value: string | undefined) => {
  if (value === undefined) return undefined
  const plain = value.length > 1 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value
  return /^\d+$/.test(plain) ? Number(plain) : undefined
}

/**
 * How many more seconds a shared cache may keep the site's answer (its `s-maxage`, else `max-age`, less its `Age`):
 * undefined when it may not: no `public` or `s-maxage`, a `private`, `no-store` or `no-cache` (with or without
 * names), a `Set-Cookie`, a `Vary: *`, or no lifetime of its own (`Expires` alone is not read)
 */
export const siteFreshness = (headers: Headers): number | undefined => {
  if (headers.has('set-cookie')) return undefined
  if (
    headers
      .get('vary')
      ?.split(',')
      .some((name) => name.trim() === '*')
  )
    return undefined
  const control = headers.get('cache-control')
  if (!control) return undefined
  let shared = false
  let maxAge: number | undefined
  let sharedMaxAge: number | undefined
  for (const part of control.toLowerCase().split(',')) {
    const trimmed = part.trim()
    const eq = trimmed.indexOf('=')
    const name = (eq < 0 ? trimmed : trimmed.slice(0, eq)).trim()
    const value = eq < 0 ? undefined : trimmed.slice(eq + 1).trim()
    if (name === 'private' || name === 'no-store' || name === 'no-cache') return undefined
    if (name === 'public') shared = true
    else if (name === 's-maxage') {
      shared = true
      sharedMaxAge = seconds(value) ?? 0
    } else if (name === 'max-age') maxAge = seconds(value) ?? 0
  }
  if (!shared) return undefined
  const lifetime = sharedMaxAge ?? maxAge
  if (lifetime === undefined) return undefined
  const left = lifetime - (seconds(headers.get('age') ?? undefined) ?? 0)
  return left > 0 ? left : undefined
}

/**
 * What the request lets the cache do: `lookup` and `keep` (a GET without `Authorization`), `keep` alone for a request
 * that asks for a fresh page (`Cache-Control: no-cache`, `Pragma: no-cache`), neither for `no-store`
 */
export const requestCaching = (request: Request) => {
  if (request.method !== 'GET' || request.headers.has('authorization')) return { lookup: false, keep: false }
  const control = request.headers.get('cache-control')?.toLowerCase() ?? ''
  const names = new Set(control.split(',').map((part) => part.split('=')[0]!.trim()))
  if (names.has('no-store')) return { lookup: false, keep: false }
  const fresh = names.has('no-cache') || (!control && /no-cache/i.test(request.headers.get('pragma') ?? ''))
  return { lookup: !fresh, keep: true }
}

/** The request headers a site's `Vary` names, lower case (`Accept-Encoding` too: the proxy asks for `identity`) */
export const varyNames = (headers: Headers) =>
  (headers.get('vary') ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)

export const createPageCache = (options: { maxSize: number }) => {
  const maxSize = Math.max(1024, Math.floor(options.maxSize))
  const descriptors = new LRUCache<string, PageDescriptor>({ max: DESCRIPTORS })
  const pages = new LRUCache<string, KeptPage>({ maxSize })
  let hits = 0
  let misses = 0
  return {
    /** What the URL's last kept page was made of (undefined: none kept, or it aged out) */
    describe: (url: string) => descriptors.get(url),
    /** The page kept under the key (undefined: none, or it is too old) */
    get: (key: string) => pages.get(key),
    /** Keeps a page for `maxAge` seconds, and what it was made of for its URL */
    set: (url: string, descriptor: PageDescriptor, key: string, page: KeptPage, maxAge: number) => {
      let size = key.length + page.body.byteLength
      for (const [name, value] of page.headers) size += name.length + value.length
      if (size > maxSize) return
      const ttl = Math.max(1, maxAge * 1000)
      pages.set(key, page, { ttl, size })
      descriptors.set(url, descriptor, { ttl })
    },
    hit: () => {
      hits++
    },
    miss: () => {
      misses++
    },
    stats: (): PageCacheStats => ({ hits, misses, entries: pages.size, size: pages.calculatedSize, maxSize }),
    clear: () => {
      descriptors.clear()
      pages.clear()
    },
  }
}

export type PageCache = ReturnType<typeof createPageCache>
