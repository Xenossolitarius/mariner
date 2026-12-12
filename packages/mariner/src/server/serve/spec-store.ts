import type { CacheStore } from '../render/store'

// A cache store named by its spec (`redis://…`, `fs:<dir>`: `cache-store.ts`), made on first use: what
// `createMarinerRenderer` and `createMarinerHandler` take as `cache.store`/`renderCache.store` when it is a string, and
// what each render thread makes from the spec it is given (a store object cannot reach a thread). No imports of Node:
// `cache-store.ts` (unstorage, `node:path`) is imported only then, so the server entry's static graph stays without them

/** A store made from a spec on first use, closed with `dispose()` */
export type SpecStore = CacheStore & { dispose: () => Promise<void> }

/**
 * The store a spec names, made on first use: until it is made each call waits for it; a spec that cannot be used or a
 * package that is not installed rejects every call with its message (the render cache's guard warns once and goes on
 * without it)
 */
export const specStore = (spec: string): SpecStore => {
  let opened: ReturnType<typeof open> | undefined
  const open = async () => {
    const { cacheStoreSpec, openCacheStore } = await import('./cache-store')
    return openCacheStore(cacheStoreSpec(spec))
  }
  const store = () => (opened ??= open())
  return {
    getItem: async (key) => (await store()).getItem(key),
    setItem: async (key, value, options) => (await store()).setItem(key, value, options),
    getItemRaw: async (key) => {
      const made = await store()
      return made.getItemRaw ? made.getItemRaw(key) : made.getItem(key)
    },
    setItemRaw: async (key, value, options) => {
      const made = await store()
      if (!made.setItemRaw) throw new Error('the store has no setItemRaw')
      return made.setItemRaw(key, value, options)
    },
    dispose: async () => {
      if (!opened) return
      const made = await opened.catch(() => undefined)
      await made?.dispose()
    },
  }
}
