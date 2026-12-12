// Server rendering (experimental): a cache store shared between processes, the second level behind each process's
// own caches (the render cache's islands, the proxy's whole pages): asked only when the process has nothing, filled
// with what the process makes. Any object with unstorage's `getItem` and `setItem` (and `getItemRaw`/`setItemRaw` for
// bytes) is one: `createStorage()` from `unstorage` with a driver (Redis, a directory), Nitro's `useStorage(name)`.
// Mariner never imports unstorage: the caller makes the store (`sail serve --cache-store` imports it then).
//
// A store is a help, never a need: each call is bounded by a short timeout, a failure or a late answer is a miss
// (a warning once per problem), and after `STORE_FAILURES` failures in a row the store is left alone for
// `STORE_PAUSE`, then asked again once (a failure leaves it alone again). A write is never waited for. No imports of
// Node

/**
 * A cache store shared between processes: the part of unstorage's `Storage` Mariner uses (unstorage 1.17 and 2, a
 * Nitro storage mount). `ttl` is in seconds; a store whose driver keeps no expiry still never gives an expired
 * record: each record carries its own
 */
export type CacheStore = {
  getItem(key: string): Promise<unknown>
  setItem(key: string, value: string, options?: { ttl?: number }): Promise<void>
  /** Bytes as they were written (a driver without bytes gives them as unstorage's `base64:` text) */
  getItemRaw?(key: string): Promise<unknown>
  setItemRaw?(key: string, value: Uint8Array, options?: { ttl?: number }): Promise<void>
}

/** How long a read of the store may take before the page goes on without it, in ms */
export const STORE_TIMEOUT = 50

/** How long a write may take before it counts as a failure, in ms (never waited for) */
export const STORE_WRITE_TIMEOUT = 1000

/** Failures in a row (errors, late answers) after which the store is left alone for {@link STORE_PAUSE} */
export const STORE_FAILURES = 5

/** How long the store is left alone after {@link STORE_FAILURES} failures in a row, in ms */
export const STORE_PAUSE = 10_000

/** Writes in flight at most: more are dropped (a store slower than the pages fill it) */
export const STORE_WRITES = 64

/** Distinct problems warned about at most, per store and use */
const WARNINGS = 16

/** A store's counts: reads that found a record, reads that did not, failures, reads skipped while paused, writes */
export type StoreStats = {
  hits: number
  misses: number
  failures: number
  skipped: number
  writes: number
  dropped: number
}

const TIMED_OUT = Symbol('timed out')

/** Bytes as unstorage writes them for a driver that keeps text only (`serializeRaw`): `base64:` and their base64 */
const BASE64_PREFIX = 'base64:'

/** Bytes as base64 (`btoa`: Node, Bun, Deno, Workers) */
const base64Of = (bytes: Uint8Array) => {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  }
  return btoa(text)
}

/**
 * The bytes a store gave back for `getItemRaw` (or `getItem` where it has none): bytes as they are, unstorage's
 * `base64:` text decoded; undefined for anything else
 */
export const storedBytes = (value: unknown): Uint8Array | undefined => {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (typeof value !== 'string' || !value.startsWith(BASE64_PREFIX)) return undefined
  try {
    const text = atob(value.slice(BASE64_PREFIX.length))
    const bytes = new Uint8Array(text.length)
    for (let at = 0; at < text.length; at++) bytes[at] = text.charCodeAt(at)
    return bytes
  } catch {
    return undefined
  }
}

/**
 * Runs `run` once the event loop has read what came meanwhile: Node runs the timers before the I/O, so after a render
 * held the loop past a read's time its answer, already there, would lose to the timer (`setImmediate` runs after the
 * I/O; elsewhere a timer of 0)
 */
const afterIo = (run: () => void) => {
  const immediate = (globalThis as { setImmediate?: (run: () => void) => unknown }).setImmediate
  if (immediate) immediate(run)
  else setTimeout(run, 0)
}

/** The promise, or `TIMED_OUT` once `ms` passed (and what came meanwhile was read) */
const bounded = <T>(promise: Promise<T>, ms: number) =>
  new Promise<T | typeof TIMED_OUT>((resolve, reject) => {
    const timer = setTimeout(() => afterIo(() => resolve(TIMED_OUT)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })

/** An error's first line */
const problemOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).split('\n')[0]!

/** What is wrong with a store given as an option, in words (undefined: nothing) */
export const storeProblem = (store: unknown, name: string) => {
  if (typeof store !== 'object' || store === null) return `${name}: an unstorage storage (getItem, setItem)`
  const methods = store as Record<string, unknown>
  if (typeof methods.getItem !== 'function' || typeof methods.setItem !== 'function') {
    return `${name}: an unstorage storage (getItem, setItem), got an object without them`
  }
  return undefined
}

/** What is wrong with a store timeout, in words (undefined: nothing) */
export const storeTimeoutProblem = (value: unknown, name: string) =>
  value === undefined || (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 60_000)
    ? undefined
    : `${name}: a number of ms from 1 to 60000, got ${JSON.stringify(value) ?? typeof value}`

export type GuardedStore = ReturnType<typeof guardStore>

/**
 * A store behind its guard: `get` resolves to the value, or undefined for none, a failure, a late answer or a paused
 * store (never rejects); `set` writes without being waited for. `label` names it in warnings (`render cache`)
 */
export const guardStore = (
  store: CacheStore,
  { label, timeout = STORE_TIMEOUT }: { label: string; timeout?: number },
) => {
  const counts: StoreStats = { hits: 0, misses: 0, failures: 0, skipped: 0, writes: 0, dropped: 0 }
  let failuresInRow = 0
  /** Until when the store is left alone (0: asked) */
  let pausedUntil = 0
  let writing = 0
  const warned = new Set<string>()

  const warn = (problem: string) => {
    if (warned.has(problem) || warned.size >= WARNINGS) return
    warned.add(problem)
    console.warn(`[mariner] ${label} store: ${problem}`)
  }

  const failed = (what: string, error: unknown) => {
    counts.failures++
    warn(
      error === TIMED_OUT
        ? `a ${what} took longer than ${what === 'read' ? timeout : Math.max(timeout, STORE_WRITE_TIMEOUT)} ms (the page goes on without it)`
        : `a ${what} failed: ${problemOf(error)} (the page goes on without it)`,
    )
    if (++failuresInRow >= STORE_FAILURES) {
      pausedUntil = Date.now() + STORE_PAUSE
      warn(`${STORE_FAILURES} failures in a row: left alone for ${STORE_PAUSE / 1000} s at a time until it answers`)
    }
  }

  /** A read answered: the failures in a row are over (a write that works says nothing of reads) */
  const worked = () => {
    failuresInRow = 0
    pausedUntil = 0
  }

  /** Asked now: not paused, or the pause is over (one call goes through; its failure pauses it again) */
  const asked = () => {
    if (pausedUntil === 0) return true
    if (Date.now() < pausedUntil) return false
    pausedUntil = 0
    failuresInRow = STORE_FAILURES - 1
    return true
  }

  const get = async (key: string, raw: boolean): Promise<unknown> => {
    if (!asked()) {
      counts.skipped++
      return undefined
    }
    try {
      const read = raw && store.getItemRaw ? store.getItemRaw(key) : store.getItem(key)
      const value = await bounded(Promise.resolve(read), timeout)
      if (value === TIMED_OUT) {
        // Answered later: nothing to do with it (a rejection then is not unhandled)
        Promise.resolve(read).catch(() => {})
        failed('read', TIMED_OUT)
        return undefined
      }
      worked()
      if (value === null || value === undefined) {
        counts.misses++
        return undefined
      }
      return value
    } catch (error) {
      failed('read', error)
      return undefined
    }
  }

  const set = (key: string, value: string | Uint8Array, ttl: number) => {
    if (!asked()) {
      counts.skipped++
      return
    }
    if (writing >= STORE_WRITES) {
      counts.dropped++
      return
    }
    writing++
    counts.writes++
    // Whole seconds: Redis's EX takes no fraction
    const options = { ttl: Math.max(1, Math.ceil(ttl)) }
    let write: Promise<void>
    try {
      write = Promise.resolve(
        typeof value === 'string'
          ? store.setItem(key, value, options)
          : store.setItemRaw
            ? store.setItemRaw(key, value, options)
            : // unstorage's own way for a driver without bytes: base64 text
              store.setItem(key, `${BASE64_PREFIX}${base64Of(value)}`, options),
      )
    } catch (error) {
      write = Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
    void bounded(write, Math.max(timeout, STORE_WRITE_TIMEOUT))
      .then(
        (done) => {
          if (done === TIMED_OUT) {
            write.catch(() => {})
            failed('write', TIMED_OUT)
          }
        },
        (error: unknown) => failed('write', error),
      )
      .finally(() => {
        writing--
      })
  }

  return {
    /** The value under the key (undefined: none, a failure, a late answer, paused) */
    get: (key: string) => get(key, false),
    /** The bytes under the key, as the store gives them (`getItemRaw`; else `getItem`) */
    getRaw: (key: string) => get(key, true),
    /** Writes a value (text) or bytes, kept `ttl` seconds; never waited for */
    set,
    /** A record read that the caller found usable */
    hit: () => {
      counts.hits++
    },
    /** A record read that the caller could not use (another version, expired, not one): a miss */
    unusable: () => {
      counts.misses++
    },
    stats: (): StoreStats => ({ ...counts }),
  }
}
