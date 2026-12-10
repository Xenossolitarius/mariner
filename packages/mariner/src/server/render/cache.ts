import { LRUCache } from 'lru-cache'
import type { IslandState } from './runtimes'

// Server rendering (experimental): the render service's cache of islands' renders, per process. An app opts in
// (`ssr: { cache }` in its `mariner.config`, the manifest's `ssr.cache`); the service keeps each of its islands' render
// as data (its HTML, its head, what it left in its Lighthouse graph and the pinias it made) and replays it for the next
// page view that gives the island the same inputs. The key is the inputs' JSON text, not a hash of it: no collision
// can give one visitor another's HTML. Two levels, so a key is not the whole page view's inputs once per island: an
// app part's inputs (its release's module, cargo, Lighthouse snapshot, route, the request parts it varies on) get an
// id, and an island's key is that id with its props and `id`. An id is never given again: a part the cache dropped
// gets a new one, and the islands kept under the old one age out. No imports of Node

/** The cache's size by default, in bytes (about: a string's length counts as its bytes) */
export const RENDER_CACHE_SIZE = 64 * 1024 * 1024

/** How long an island's render is kept by default, in seconds (an app's `maxAge`) */
export const RENDER_CACHE_MAX_AGE = 60

/** The render service's cache: `false` none, else its size in bytes (default {@link RENDER_CACHE_SIZE}) */
export type RenderCacheOptions = false | { maxSize?: number }

/** A value in a message: its JSON, else its type (a function, a symbol) */
const shown = (value: unknown) => JSON.stringify(value) ?? typeof value

/** What is wrong with a render cache option, in words (undefined: nothing) */
export const renderCacheProblem = (value: unknown) => {
  if (value === undefined || value === false) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return `renderCache: false or { maxSize }, got ${shown(value)}`
  }
  const other = Object.keys(value).find((key) => key !== 'maxSize')
  if (other !== undefined) return `renderCache has no option ${other}: false or { maxSize }`
  const size = (value as { maxSize?: unknown }).maxSize
  if (size !== undefined && !(typeof size === 'number' && Number.isFinite(size) && size >= 1024)) {
    return `renderCache.maxSize: a number of bytes from 1024, got ${shown(size)}`
  }
  return undefined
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

/** The cache's counts: renders replayed, renders made to be kept, what it holds */
export type RenderCacheStats = { hits: number; misses: number; entries: number; size: number; maxSize: number }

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

export const createRenderCache = (options: { maxSize?: number } = {}) => {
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

  return {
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
    }),
    clear: () => {
      parts.clear()
      islands.clear()
    },
  }
}

export type RenderCache = ReturnType<typeof createRenderCache>
