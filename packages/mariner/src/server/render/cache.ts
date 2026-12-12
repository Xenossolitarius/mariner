import { LRUCache } from 'lru-cache'
import { sha256Hex } from '../utils/sha256'
import type { IslandState } from './runtimes'
import { type CacheStore, guardStore, type StoreStats, storeProblem, storeTimeoutProblem } from './store'

// Server rendering (experimental): the render service's cache of islands' renders, per process. An app opts in
// (`ssr: { cache }` in its `mariner.config`, the manifest's `ssr.cache`); the service keeps each of its islands' render
// as data (its HTML, its head, what it left in its Lighthouse graph and the pinias it made) and replays it for the next
// page view that gives the island the same inputs. The key is the inputs' JSON text, not a hash of it: no collision
// can give one visitor another's HTML. Two levels, so a key is not the whole page view's inputs once per island: an
// app part's inputs (its release's module, cargo, Lighthouse snapshot, route, the request parts it varies on) get an
// id, and an island's key is that id with its props and `id`. An id is never given again: a part the cache dropped
// gets a new one, and the islands kept under the old one age out.
//
// With a store (`{ store }`: a cache store shared between processes, `store.ts`) each record is also written there,
// and a process with nothing kept asks it before it renders: a record found is replayed as a kept one and kept in the
// process too. The store's keys must be the same in every process and must not carry the inputs themselves (a cookie's
// value, a header's): the SHA-256 of the same inputs (`storeKey`), prefixed and versioned (`mariner:render:v1:`). The
// record is JSON with its expiry, which a read checks too. No imports of Node

/** The cache's size by default, in bytes (about: a string's length counts as its bytes) */
export const RENDER_CACHE_SIZE = 64 * 1024 * 1024

/** How long an island's render is kept by default, in seconds (an app's `maxAge`) */
export const RENDER_CACHE_MAX_AGE = 60

/**
 * The render service's cache: `false` none, else its size in bytes in each process (default
 * {@link RENDER_CACHE_SIZE}), and a store shared between processes behind it (`store`: an unstorage storage, or with
 * Node's `createMarinerRenderer` and `createMarinerHandler` a spec, `redis://…` or `fs:<dir>`, which each process and
 * each render thread makes its store from (the only way to the threads: a storage object cannot reach them); none by
 * default), each read of it bounded by `storeTimeout` ms (default 50)
 */
export type RenderCacheOptions = false | { maxSize?: number; store?: CacheStore | string; storeTimeout?: number }

/** The render cache's options as the render service takes them: a store made already */
export type ServiceCacheOptions = false | { maxSize?: number; store?: CacheStore; storeTimeout?: number }

/** The store's keys: `mariner:render:v1:{2 hex digits}:{62 more}` (a directory store: 256 directories) */
export const RENDER_STORE_PREFIX = 'mariner:render:v1:'

/** A value in a message: its JSON, else its type (a function, a symbol) */
const shown = (value: unknown) => JSON.stringify(value) ?? typeof value

/**
 * What is wrong with a render cache option, in words (undefined: nothing); `specs`: a store may be a spec (a string:
 * Node's renderer and handler make it)
 */
export const renderCacheProblem = (value: unknown, { specs = false }: { specs?: boolean } = {}) => {
  if (value === undefined || value === false) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return `renderCache: false or { maxSize, store }, got ${shown(value)}`
  }
  const other = Object.keys(value).find((key) => key !== 'maxSize' && key !== 'store' && key !== 'storeTimeout')
  if (other !== undefined) return `renderCache has no option ${other}: false or { maxSize, store, storeTimeout }`
  const { maxSize: size, store, storeTimeout } = value as { maxSize?: unknown; store?: unknown; storeTimeout?: unknown }
  if (size !== undefined && !(typeof size === 'number' && Number.isFinite(size) && size >= 1024)) {
    return `renderCache.maxSize: a number of bytes from 1024, got ${shown(size)}`
  }
  if (typeof store === 'string') {
    if (!specs) {
      return 'renderCache.store: a spec (a string) is made into a store by createMarinerRenderer and createMarinerHandler (Node): give an unstorage storage here'
    }
    if (!store.trim()) return 'renderCache.store: a spec (redis://host:port, fs:<dir>), got ""'
  } else if (store !== undefined) {
    const problem = storeProblem(store, 'renderCache.store')
    if (problem) return problem
  }
  return storeTimeoutProblem(storeTimeout, 'renderCache.storeTimeout')
}

/** One island's render as the cache keeps it */
export type IslandRecord = {
  html: string
  head?: string
  /** What it left in its app's Lighthouse graph (none: it never used Lighthouse) */
  lighthouse?: IslandState
  /** The pinias it made for itself, their stores' state (none: it made none) */
  pinias?: unknown[]
  /** About its bytes: its HTML, head and state as JSON text */
  size: number
}

/**
 * The cache's counts: renders replayed (from the process or the store), renders made to be kept, what it holds; with a
 * store, its counts (`hits`: records replayed from it)
 */
export type RenderCacheStats = {
  hits: number
  misses: number
  entries: number
  size: number
  maxSize: number
  store?: StoreStats
}

/** The size of an island's record, about its bytes; undefined when its state is not JSON (it is not kept) */
export const recordSize = (record: Omit<IslandRecord, 'size'>) => {
  let size = record.html.length + (record.head?.length ?? 0)
  try {
    if (record.lighthouse) size += JSON.stringify(record.lighthouse).length
    if (record.pinias) size += JSON.stringify(record.pinias).length
  } catch {
    return undefined
  }
  return size
}

/** A part's id and an island's props and `id`: the island's key */
export const islandKey = (part: number, props: unknown, id: string | undefined) =>
  `${part}\n${id ?? ''}\n${JSON.stringify(props ?? {})}`

/**
 * An app part's digest for the store: the SHA-256 of what the service is (`service`: its root base and origin, which
 * the HTML may hold) and the part's inputs (its key's JSON text)
 */
export const partDigest = (service: string, inputs: string) => sha256Hex(`${service}\n${inputs}`)

/** An island's key in the store: the digest of its part's digest, its `id` and its props */
export const storeKey = (part: string, props: unknown, id: string | undefined) => {
  const digest = sha256Hex(`${part}\n${id ?? ''}\n${JSON.stringify(props ?? {})}`)
  return `${RENDER_STORE_PREFIX}${digest.slice(0, 2)}:${digest.slice(2)}`
}

/** A Lighthouse state in the store: each value after its key, none when it is `undefined` (JSON has no `undefined`) */
type StoredState = [
  writes: ([key: string] | [key: string, value: unknown])[],
  reads: ([key: string, own: 0 | 1] | [key: string, own: 0 | 1, value: unknown])[],
  unset: string[],
]

/** A record in the store: its version, when it expires (ms since the epoch), the HTML, head, state and pinias */
type StoredIsland = { v: 1; e: number; h: string; d?: string; l?: StoredState; p?: unknown[] }

/** A record as the store keeps it (JSON text); undefined when JSON cannot write it */
export const storedRecord = (record: IslandRecord, expires: number) => {
  const stored: StoredIsland = {
    v: 1,
    e: expires,
    h: record.html,
    ...(record.head !== undefined && { d: record.head }),
    ...(record.lighthouse && {
      l: [
        record.lighthouse.writes.map(([key, value]) => (value === undefined ? [key] : [key, value])),
        record.lighthouse.reads.map(([key, value, own]) =>
          value === undefined ? [key, own ? 1 : 0] : [key, own ? 1 : 0, value],
        ),
        [...record.lighthouse.unset],
      ],
    }),
    ...(record.pinias && { p: record.pinias }),
  }
  try {
    return JSON.stringify(stored)
  } catch {
    return undefined
  }
}

const isKey = (value: unknown): value is string => typeof value === 'string'

/** A Lighthouse state the store gave back (undefined: not one) */
const lighthouseOf = (value: unknown): IslandState | undefined => {
  if (!Array.isArray(value) || value.length !== 3) return undefined
  const [writes, reads, unset] = value as unknown[]
  if (!Array.isArray(writes) || !Array.isArray(reads) || !Array.isArray(unset) || !unset.every(isKey)) return undefined
  const state: IslandState = { writes: [], reads: [], unset: unset as string[] }
  for (const entry of writes as unknown[]) {
    if (!Array.isArray(entry) || !isKey(entry[0]) || entry.length < 1 || entry.length > 2) return undefined
    state.writes.push([entry[0], entry[1]])
  }
  for (const entry of reads as unknown[]) {
    if (!Array.isArray(entry) || !isKey(entry[0]) || entry.length < 2 || entry.length > 3) return undefined
    if (entry[1] !== 0 && entry[1] !== 1) return undefined
    state.reads.push([entry[0], entry[2], entry[1] === 1])
  }
  return state
}

/**
 * A record the store gave back (its JSON text, or the object unstorage parsed it into), with its expiry; undefined
 * when it is not one of this version's or has expired: a miss
 */
export const recordOfStored = (value: unknown, now: number) => {
  let stored: unknown = value
  if (typeof value === 'string') {
    try {
      stored = JSON.parse(value)
    } catch {
      return undefined
    }
  }
  if (typeof stored !== 'object' || stored === null) return undefined
  const { v, e, h, d, l, p } = stored as Partial<Record<keyof StoredIsland, unknown>>
  if (v !== 1 || typeof e !== 'number' || !(e > now) || typeof h !== 'string') return undefined
  if (d !== undefined && typeof d !== 'string') return undefined
  if (p !== undefined && !Array.isArray(p)) return undefined
  const lighthouse = l === undefined ? undefined : lighthouseOf(l)
  if (l !== undefined && !lighthouse) return undefined
  const made = {
    html: h,
    ...(d !== undefined && { head: d }),
    ...(lighthouse && { lighthouse }),
    ...(p !== undefined && { pinias: p as unknown[] }),
  }
  const size = recordSize(made)
  if (size === undefined) return undefined
  return { record: { ...made, size } satisfies IslandRecord, expires: e }
}

export const createRenderCache = (options: { maxSize?: number; store?: CacheStore; storeTimeout?: number } = {}) => {
  const maxSize = Math.max(1024, Math.floor(options.maxSize ?? RENDER_CACHE_SIZE))
  // A quarter for the parts' keys (each a page view's inputs of one app), the rest for the islands
  const partsSize = Math.floor(maxSize / 4)
  const parts = new LRUCache<string, number>({ maxSize: partsSize, sizeCalculation: (_, key) => key.length + 16 })
  const islands = new LRUCache<string, IslandRecord>({
    maxSize: maxSize - partsSize,
    sizeCalculation: (record, key) => Math.max(1, key.length + record.size),
  })
  /** The renders in flight to be kept, by island key: a page view asking for one meanwhile waits for it */
  const pending = new Map<string, Promise<IslandRecord | undefined>>()
  let lastPart = 0
  let hits = 0
  let misses = 0
  const store = options.store
    ? guardStore(options.store, {
        label: 'render cache',
        ...(options.storeTimeout !== undefined && { timeout: options.storeTimeout }),
      })
    : undefined

  return {
    /** A store shared between processes is behind it */
    shared: store !== undefined,
    /**
     * The store's record for an island's store key, with how long it has left in ms (undefined: none, expired, not
     * this version's, a failure, a late answer). Never rejects
     */
    lookup: async (key: string) => {
      if (!store) return undefined
      const value = await store.get(key)
      if (value === undefined) return undefined
      const now = Date.now()
      const found = recordOfStored(value, now)
      if (!found) {
        store.unusable()
        return undefined
      }
      store.hit()
      return { record: found.record, ttl: found.expires - now }
    },
    /** Writes an island's record to the store, kept `maxAge` seconds (never waited for) */
    keep: (key: string, record: IslandRecord, maxAge: number) => {
      if (!store) return
      const text = storedRecord(record, Date.now() + maxAge * 1000)
      if (text !== undefined) store.set(key, text, maxAge)
    },
    /** The id of an app part's inputs (its key's JSON text): the same text, the same id while the cache keeps it */
    part: (inputs: string) => {
      let id = parts.get(inputs)
      if (id === undefined) parts.set(inputs, (id = ++lastPart))
      return id
    },
    /** The record kept for an island's key (undefined: none, or it is too old) */
    get: (key: string) => islands.get(key),
    /** The render in flight for the key, whose record a page view may wait for (undefined: none) */
    pending: (key: string) => pending.get(key),
    /**
     * Marks a render of the key in flight: the page views asking for it wait for its record. `settle` with the record
     * to keep (kept `maxAge` seconds), or undefined (it failed, or cannot be kept: the waiting ones render)
     */
    claim: (key: string) => {
      let settle!: (record: IslandRecord | undefined) => void
      const promise = new Promise<IslandRecord | undefined>((resolve) => {
        settle = resolve
      })
      pending.set(key, promise)
      return (record: IslandRecord | undefined, maxAge: number) => {
        if (pending.get(key) === promise) pending.delete(key)
        if (record) islands.set(key, record, { ttl: Math.max(1, maxAge * 1000) })
        settle(record)
      }
    },
    hit: () => {
      hits++
    },
    miss: () => {
      misses++
    },
    stats: (): RenderCacheStats => ({
      hits,
      misses,
      entries: islands.size,
      size: islands.calculatedSize + parts.calculatedSize,
      maxSize,
      ...(store && { store: store.stats() }),
    }),
    clear: () => {
      parts.clear()
      islands.clear()
    },
  }
}

export type RenderCache = ReturnType<typeof createRenderCache>
