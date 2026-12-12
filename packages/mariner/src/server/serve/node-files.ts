import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ServerModule, ServerModuleLoader } from '../render/service'
import type { CargoLoader, CargoModule } from './cargo-cache'
import type { MarinerFileInfo, MarinerFiles } from './files'

// A dist dir on disk (Node, and Bun and Deno through their Node APIs): what `sail serve` and
// `createMarinerHandler({ dist })` read. `createMarinerHandler` loads this when its first request comes

/** The dir a build serves: `{dist}/{rootBase}` (`sail build --rootBase` writes there) */
export const servedDir = (dist: string, rootBase = '') => path.join(dist, rootBase)

/** What `nodeFiles` takes besides the dir */
export type NodeFilesOptions = {
  /** How many bytes of files it keeps in memory (default 32 MiB), the least recently read dropped first */
  maxBytes?: number
}

type Kept = { info: MarinerFileInfo; bytes?: Uint8Array; hashed: boolean }

/**
 * The dist dir on disk: every path checked to stay inside it, each file's entity tag kept while its size and time do.
 * What it reads is kept in memory, so most requests do no disk work (each `stat` and `read` was a round trip through
 * libuv's threadpool, two for every file a page loads, and a `stat` per app of every render call): the content-hashed
 * files the handler names (`immutable`) for as long as it names them, the others (`navigator.js`, `cargo.mjs`, …) until
 * the handler reads the dir again (`reading`, at most once per `releaseTtl`), so a file changed on disk is served from
 * the same reading as the manifests (none before the first `reading`). The bytes it returns are shared: never change them
 */
export const nodeFiles = (dist: string, options: NodeFilesOptions = {}): MarinerFiles => {
  const root = path.resolve(dist)
  const maxBytes = options.maxBytes ?? 32 * 1024 * 1024
  const tags = new Map<string, { mtimeMs: number; size: number; etag: string }>()
  const inside = root + path.sep
  const resolve = (file: string) => {
    const full = path.resolve(root, file)
    return full === root || full.startsWith(inside) ? full : null
  }
  const tagOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('base64url').slice(0, 8)

  let unchanging: ReadonlySet<string> = new Set()
  // Whether the handler reads the dir again now and then (`reading`): until then only content-hashed files are kept
  let rereads = false
  // Each file's size and tag, and its bytes once read, in order of use (the last used last)
  const kept = new Map<string, Kept>()
  let held = 0
  const drop = (file: string, entry: Kept) => {
    kept.delete(file)
    held -= entry.bytes?.length ?? 0
  }
  const keep = (file: string, entry: Omit<Kept, 'hashed'>) => {
    const hashed = unchanging.has(file)
    if (!hashed && !rereads) return
    const old = kept.get(file)
    if (old) drop(file, old)
    // Every entry the same shape (a spread of a `stat`'s entry had no `bytes` key)
    kept.set(file, { info: entry.info, bytes: entry.bytes, hashed })
    held += entry.bytes?.length ?? 0
    if (held <= maxBytes) return
    for (const [oldest, one] of kept) {
      if (held <= maxBytes) break
      if (oldest !== file && one.bytes) drop(oldest, one)
    }
  }
  /** A file it has kept, as the most recently used */
  const known = (file: string) => {
    const entry = kept.get(file)
    if (!entry) return undefined
    kept.delete(file)
    kept.set(file, entry)
    return entry
  }

  return {
    read: async (file) => {
      // A path it kept was read through the checks below
      const entry = known(file)
      if (entry?.bytes) return entry.bytes
      const full = resolve(file)
      if (!full || full === root) return null
      try {
        const bytes = await fsp.readFile(full)
        keep(file, { info: entry?.info ?? { size: bytes.length, etag: tagOf(bytes) }, bytes })
        return bytes
      } catch {
        return null
      }
    },
    stat: async (file) => {
      const entry = known(file)
      if (entry) return entry.info
      const full = resolve(file)
      if (!full || full === root) return null
      try {
        const stat = await fsp.stat(full)
        if (!stat.isFile()) return null
        const tagged = tags.get(full)
        let etag: string
        if (tagged && tagged.mtimeMs === stat.mtimeMs && tagged.size === stat.size) etag = tagged.etag
        else {
          etag = tagOf(await fsp.readFile(full))
          tags.set(full, { mtimeMs: stat.mtimeMs, size: stat.size, etag })
        }
        const info = { size: stat.size, etag }
        keep(file, { info })
        return info
      } catch {
        return null
      }
    },
    list: async (dir) => {
      const full = resolve(dir)
      if (!full) return []
      try {
        // By name, as Node gives them (Bun and Deno do not)
        return (await fsp.readdir(full)).sort()
      } catch {
        return []
      }
    },
    reading: () => {
      rereads = true
      for (const [file, entry] of kept) if (!entry.hashed) drop(file, entry)
    },
    immutable: (paths) => {
      unchanging = paths
      // A content-hashed file no manifest lists any more (pruned, or replaced by a build) is read from the disk again
      for (const [file, entry] of kept) if (entry.hashed && !paths.has(file)) drop(file, entry)
    },
  }
}

/**
 * Imports a built cargo of the dir (`cargo.mjs`, or `cargo.js` of an earlier build) with its entity tag in the URL: the same file is the same module (the
 * handler keeps it, and runs its function per request), a changed one a new module. Node keeps every module
 * it imported, so memory grows by one module per version of a file, not per request
 */
export const nodeCargo = (dist: string): CargoLoader => {
  const root = path.resolve(dist)
  return async (file, info) =>
    (await import(`${pathToFileURL(path.join(root, file)).href}?v=${encodeURIComponent(info.etag)}`)) as CargoModule
}

/**
 * Imports an `ssr` app's server module of the dir (`{app}/server-[hash].mjs`, server rendering, experimental):
 * content-hashed, so one file is one module, imported once (the render service keeps it)
 */
export const nodeServerModules = (dist: string): ServerModuleLoader => {
  const root = path.resolve(dist)
  return async (file) => (await import(pathToFileURL(path.join(root, file)).href)) as ServerModule
}
