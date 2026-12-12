import { LRUCache } from 'lru-cache'
import { type CacheStore, guardStore, type StoreStats, storedBytes } from '../render/store'
import { sha256Hex } from '../utils/sha256'

// The proxy's cache of whole pages (server rendering, experimental): a buffered page as it went out (its bytes, status
// and headers), or a streamed one in its buffered form, made once it ended (`streamed-keep.ts`). Kept when the site's
// answer says a shared cache may keep it and every app rendered on it keeps its renders (`ssr: { cache }`), for the
// shortest of their times. Looked up before the site is asked: per URL what the last page kept there was made of (its
// apps, the request headers the site's `Vary` names, its base), then the page under the key those give (the URL, those
// headers' values, and the render service's key of the apps: their releases, the request parts their `vary` names, the
// beacons and routes noted). No imports of Node: Workers run it too.
//
// With a store (`{ store }`, a cache store shared between processes: `render/store.ts`) both are written there too and
// read from it when the process has none: the descriptor as JSON text under the URL's SHA-256, the page as bytes (a
// header of JSON, then the body) under the key's (`mariner:page:v1:d:…`, `…:p:…`: the keys never carry a header's or a
// cookie's value), each with its expiry. A URL the store has no descriptor for is not asked about again for
// {@link STORE_ABSENT_FOR} ms. And the page views of one process asking for a page whose render is in flight wait for it
// (single-flight): the first renders, the others take what it kept

/** What a URL's last kept page was made of: what its next lookup needs before the site answers */
export type PageDescriptor = {
  /** The apps whose islands it rendered, in page order */
  apps: string[]
  /** The request headers the site's `Vary` named, lower case */
  vary: string[]
  /** The page's Helm base (the site's `Mariner-Base`, else the proxy's) */
  base?: string
}

/** A kept page's key: its URL and base, the request headers the site's `Vary` names, its apps' key */
export const keptKey = (url: string, descriptor: PageDescriptor, headers: Headers, apps: string) =>
  JSON.stringify([url, descriptor.base ?? null, descriptor.vary.map((name) => headers.get(name)), apps])

/** A page as it went out */
export type KeptPage = {
  body: Uint8Array
  status: number
  statusText: string
  headers: [string, string][]
  /** When it was kept (`Date.now()`): its `Age` */
  at: number
}

/**
 * The page cache's counts: lookups that found a page and those that did not, its pages and their bytes; with a store,
 * its counts (`hits`: pages and descriptors read from it)
 */
export type PageCacheStats = {
  hits: number
  misses: number
  entries: number
  size: number
  maxSize: number
  store?: StoreStats
}

/** URLs whose descriptor is kept at most */
const DESCRIPTORS = 4096

/** The store's keys: `mariner:page:v1:d:` (a URL's descriptor) or `p:` (a page), then 2 hex digits and 62 more */
export const PAGE_STORE_PREFIX = 'mariner:page:v1:'

/** How long a URL the store had no descriptor for is not asked about again, in ms */
export const STORE_ABSENT_FOR = 1000

/** A store key: the kind, then the SHA-256 of the text */
const storeKeyOf = (kind: 'd' | 'p', text: string) => {
  const digest = sha256Hex(text)
  return `${PAGE_STORE_PREFIX}${kind}:${digest.slice(0, 2)}:${digest.slice(2)}`
}

/** A descriptor in the store: its version, when it expires (ms since the epoch), its apps, `Vary` names and base */
type StoredDescriptor = { v: 1; e: number; a: string[]; y: string[]; b?: string }

/** A page's header in the store: its version, expiry, status, status text, headers and when it was kept */
type StoredPage = { v: 1; e: number; s: number; t: string; h: [string, string][]; a: number }

const isText = (value: unknown): value is string => typeof value === 'string'

/** A descriptor the store gave back (its JSON text, or what unstorage parsed it into); undefined: none of this version's */
export const descriptorOfStored = (value: unknown, now: number) => {
  let stored: unknown = value
  if (typeof value === 'string') {
    try {
      stored = JSON.parse(value)
    } catch {
      return undefined
    }
  }
  if (typeof stored !== 'object' || stored === null) return undefined
  const { v, e, a, y, b } = stored as Partial<StoredDescriptor>
  if (v !== 1 || typeof e !== 'number' || !(e > now)) return undefined
  if (!Array.isArray(a) || !a.every(isText) || !Array.isArray(y) || !y.every(isText)) return undefined
  if (b !== undefined && typeof b !== 'string') return undefined
  const descriptor: PageDescriptor = { apps: a, vary: y, ...(b !== undefined && { base: b }) }
  return { descriptor, expires: e }
}

/** A page as the store keeps it: the header's length (4 bytes, big-endian), the header (JSON), the body */
export const storedPage = (page: KeptPage, expires: number) => {
  const header: StoredPage = { v: 1, e: expires, s: page.status, t: page.statusText, h: page.headers, a: page.at }
  const head = new TextEncoder().encode(JSON.stringify(header))
  const bytes = new Uint8Array(4 + head.byteLength + page.body.byteLength)
  new DataView(bytes.buffer).setUint32(0, head.byteLength)
  bytes.set(head, 4)
  bytes.set(page.body, 4 + head.byteLength)
  return bytes
}

/** A page the store gave back, with its expiry; undefined: not one of this version's, or expired */
export const pageOfStored = (value: unknown, now: number) => {
  const bytes = storedBytes(value)
  if (!bytes || bytes.byteLength < 4) return undefined
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0)
  if (4 + length > bytes.byteLength) return undefined
  let header: Partial<StoredPage>
  try {
    header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + length))) as Partial<StoredPage>
  } catch {
    return undefined
  }
  const { v, e, s, t, h, a } = header ?? {}
  if (v !== 1 || typeof e !== 'number' || !(e > now) || typeof s !== 'number' || typeof t !== 'string') return undefined
  if (typeof a !== 'number' || !Array.isArray(h)) return undefined
  if (!h.every((entry) => Array.isArray(entry) && entry.length === 2 && isText(entry[0]) && isText(entry[1]))) {
    return undefined
  }
  const page: KeptPage = { body: bytes.slice(4 + length), status: s, statusText: t, headers: h, at: a }
  return { page, expires: e }
}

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

/** A page's size in the cache: its key, body and headers */
const sizeOf = (key: string, page: KeptPage) => {
  let size = key.length + page.body.byteLength
  for (const [name, value] of page.headers) size += name.length + value.length
  return size
}

export const createPageCache = (options: { maxSize: number; store?: CacheStore; storeTimeout?: number }) => {
  const maxSize = Math.max(1024, Math.floor(options.maxSize))
  const descriptors = new LRUCache<string, PageDescriptor>({ max: DESCRIPTORS })
  const pages = new LRUCache<string, KeptPage>({ maxSize })
  let hits = 0
  let misses = 0
  const store = options.store
    ? guardStore(options.store, {
        label: 'page cache',
        ...(options.storeTimeout !== undefined && { timeout: options.storeTimeout }),
      })
    : undefined
  /** The URLs the store had no descriptor for a moment ago */
  const absent = store ? new LRUCache<string, true>({ max: DESCRIPTORS, ttl: STORE_ABSENT_FOR }) : undefined
  /** The renders in flight to be kept, by page key: a page view asking for one meanwhile waits for it */
  const flights = new Map<string, Promise<KeptPage | undefined>>()
  return {
    /** A store shared between processes is behind it */
    shared: store !== undefined,
    /** What the URL's last kept page was made of (undefined: none kept, or it aged out) */
    describe: (url: string) => descriptors.get(url),
    /**
     * What the store says the URL's last kept page was made of (kept in the process for the time it has left);
     * undefined: none, or no store. Never rejects
     */
    describeShared: async (url: string) => {
      if (!store || absent!.has(url)) return undefined
      const value = await store.get(storeKeyOf('d', url))
      const now = Date.now()
      const found = value === undefined ? undefined : descriptorOfStored(value, now)
      if (!found) {
        if (value !== undefined) store.unusable()
        absent!.set(url, true)
        return undefined
      }
      store.hit()
      descriptors.set(url, found.descriptor, { ttl: Math.max(1, found.expires - now) })
      return found.descriptor
    },
    /** The page kept under the key (undefined: none, or it is too old) */
    get: (key: string) => pages.get(key),
    /**
     * The page the store keeps under the key (kept in the process for the time it has left); undefined: none, or no
     * store. Never rejects
     */
    find: async (key: string) => {
      if (!store) return undefined
      const value = await store.getRaw(storeKeyOf('p', key))
      if (value === undefined) return undefined
      const now = Date.now()
      const found = pageOfStored(value, now)
      if (!found) {
        store.unusable()
        return undefined
      }
      store.hit()
      const size = sizeOf(key, found.page)
      if (size <= maxSize) pages.set(key, found.page, { ttl: Math.max(1, found.expires - now), size })
      return found.page
    },
    /** The render in flight for the key, whose page a page view may wait for (undefined: none) */
    flight: (key: string) => flights.get(key),
    /**
     * Marks a render of the page under the key in flight, and what it is made of for its URL (`maxAge` seconds), so a
     * page view asking meanwhile finds it: `land` with the page kept, or undefined (not kept: the waiting ones go on
     * to the site). Only with a store: without one, a page's renders are as they always were
     */
    takeOff: (url: string, descriptor: PageDescriptor, key: string, maxAge: number) => {
      if (!store || flights.has(key)) return undefined
      let land!: (page: KeptPage | undefined) => void
      const promise = new Promise<KeptPage | undefined>((resolve) => {
        land = resolve
      })
      flights.set(key, promise)
      descriptors.set(url, descriptor, { ttl: Math.max(1, maxAge * 1000) })
      absent!.delete(url)
      return (page: KeptPage | undefined) => {
        if (flights.get(key) === promise) flights.delete(key)
        land(page)
      }
    },
    /** Keeps a page for `maxAge` seconds, and what it was made of for its URL (in the store too) */
    set: (url: string, descriptor: PageDescriptor, key: string, page: KeptPage, maxAge: number) => {
      const size = sizeOf(key, page)
      if (size > maxSize) return
      const ttl = Math.max(1, Math.round(maxAge * 1000))
      pages.set(key, page, { ttl, size })
      descriptors.set(url, descriptor, { ttl })
      if (!store) return
      absent!.delete(url)
      const expires = page.at + ttl
      const stored: StoredDescriptor = {
        v: 1,
        e: expires,
        a: descriptor.apps,
        y: descriptor.vary,
        ...(descriptor.base !== undefined && { b: descriptor.base }),
      }
      store.set(storeKeyOf('d', url), JSON.stringify(stored), maxAge)
      store.set(storeKeyOf('p', key), storedPage(page, expires), maxAge)
    },
    hit: () => {
      hits++
    },
    miss: () => {
      misses++
    },
    stats: (): PageCacheStats => ({
      hits,
      misses,
      entries: pages.size,
      size: pages.calculatedSize,
      maxSize,
      ...(store && { store: store.stats() }),
    }),
    clear: () => {
      descriptors.clear()
      pages.clear()
      absent?.clear()
    },
  }
}

export type PageCache = ReturnType<typeof createPageCache>
