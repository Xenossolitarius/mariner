import path from 'node:path'
import type { CacheStore } from '../render/store'

// `sail serve --cache-store <spec>` (server rendering, experimental): the cache store shared between processes that
// the render cache keeps its islands' renders in behind each process's own, made from a spec with unstorage. Each
// process (each `--workers` worker) makes its own from the spec. unstorage is an optional peer of mariner-fe, imported
// here only when a spec is given, as its Redis driver's client (ioredis): a missing one is a message naming the
// package, never a stack trace

/** A spec read: Redis at a URL (unstorage's `redis` driver), or a directory (its `fs-lite` driver) */
export type CacheStoreSpec = { kind: 'redis'; url: string } | { kind: 'fs'; dir: string }

/** A store made from a spec, closed with `dispose()` (its connection) */
export type OpenedStore = CacheStore & { dispose: () => Promise<void> }

/** A spec that cannot be used, or a package it needs that is not installed: its message is the whole story */
export class CacheStoreError extends Error {}

/** The redis spec's name in messages: its URL without a password */
const shownUrl = (url: string) => {
  try {
    const parsed = new URL(url)
    if (parsed.password) parsed.password = '***'
    return parsed.href
  } catch {
    return url
  }
}

/**
 * Reads `--cache-store` (`SAIL_CACHE_STORE`): `redis://…` or `rediss://…` (Redis, a URL ioredis takes: user,
 * password, database), `fs:<dir>` or a path (a directory, relative to the working directory). Throws a
 * `CacheStoreError` for anything else
 */
export const cacheStoreSpec = (value: string, cwd = process.cwd()): CacheStoreSpec => {
  const spec = value.trim()
  if (/^rediss?:\/\//i.test(spec)) {
    try {
      new URL(spec)
    } catch {
      throw new CacheStoreError(`--cache-store: ${spec} is not a URL`)
    }
    return { kind: 'redis', url: spec }
  }
  const dir = spec.startsWith('fs:') ? spec.slice(3) : spec
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(dir) || dir === '') {
    throw new CacheStoreError(
      `--cache-store: redis://host:port (Redis), or fs:<dir> or a path (a directory), got ${JSON.stringify(spec)}`,
    )
  }
  return { kind: 'fs', dir: path.resolve(cwd, dir) }
}

/** The spec in words, for the ready box (no password) */
export const specText = (spec: CacheStoreSpec) => (spec.kind === 'redis' ? shownUrl(spec.url) : `fs:${spec.dir}`)

/** A module not found: the package it names (undefined: another error) */
const missingPackage = (error: unknown): string | undefined => {
  const text =
    error instanceof Error ? `${error.message} ${error.cause instanceof Error ? error.cause.message : ''}` : ''
  const code = (error as { code?: string; cause?: { code?: string } } | undefined)?.code
  const causeCode = (error as { cause?: { code?: string } } | undefined)?.cause?.code
  const notFound =
    code === 'ERR_MODULE_NOT_FOUND' ||
    causeCode === 'ERR_MODULE_NOT_FOUND' ||
    /Cannot (find|import) [`'"]?(package |module )?['"`]?(unstorage|ioredis)/.test(text)
  if (!notFound) return undefined
  if (/ioredis/.test(text)) return 'ioredis'
  if (/unstorage/.test(text)) return 'unstorage'
  return undefined
}

const needs = (spec: CacheStoreSpec, name: string) =>
  new CacheStoreError(
    name === 'unstorage'
      ? `--cache-store needs unstorage (an optional peer of mariner-fe): install it next to mariner-fe (npm install unstorage${spec.kind === 'redis' ? ' ioredis' : ''})`
      : `--cache-store ${specText(spec)} needs ioredis (unstorage's Redis driver's client): install it next to unstorage (npm install ioredis)`,
  )

/**
 * Makes the store a spec names: `createStorage` with the spec's driver, its Redis client made (so a missing ioredis is
 * known now), its connection errors a warning once per message. Throws a `CacheStoreError` for a missing package
 */
export const openCacheStore = async (
  spec: CacheStoreSpec,
  warn: (message: string) => void = (message) => console.warn(message),
): Promise<OpenedStore> => {
  try {
    const { createStorage } = await import('unstorage')
    if (spec.kind === 'fs') {
      const { default: fsDriver } = await import('unstorage/drivers/fs-lite')
      return createStorage({ driver: fsDriver({ base: spec.dir }) })
    }
    const { default: redisDriver } = await import('unstorage/drivers/redis')
    // A command fails after one retry while Redis is away (the pages go on without it; the guard leaves it alone)
    const driver = redisDriver({ url: spec.url, maxRetriesPerRequest: 1 })
    // unstorage 1 makes the client at once, 2 imports ioredis then: either way a missing one throws here
    const client = (await (driver as { getInstance?: () => unknown }).getInstance?.()) as
      | { on?: (event: 'error', listener: (error: Error) => void) => void }
      | undefined
    const warned = new Set<string>()
    client?.on?.('error', (error) => {
      const message = error.message.split('\n')[0]!
      if (warned.has(message) || warned.size >= 16) return
      warned.add(message)
      warn(`[mariner] cache store ${specText(spec)}: ${message} (the pages render without it meanwhile)`)
    })
    return createStorage({ driver })
  } catch (error) {
    const name = missingPackage(error)
    if (name) throw needs(spec, name)
    throw error
  }
}
