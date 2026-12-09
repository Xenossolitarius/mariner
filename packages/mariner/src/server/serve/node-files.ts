import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ServerModule, ServerModuleLoader } from '../render/service'
import type { CargoLoader, CargoModule } from './cargo-cache'
import type { MarinerFiles } from './files'

// A dist dir on disk (Node, and Bun and Deno through their Node APIs): what `sail serve` and
// `createMarinerHandler({ dist })` read. `createMarinerHandler` loads this when its first request comes

/** The dir a build serves: `{dist}/{rootBase}` (`sail build --rootBase` writes there) */
export const servedDir = (dist: string, rootBase = '') => path.join(dist, rootBase)

/** The dist dir on disk: every path checked to stay inside it, each file's entity tag kept while its size and time do */
export const nodeFiles = (dist: string): MarinerFiles => {
  const root = path.resolve(dist)
  const tags = new Map<string, { mtimeMs: number; size: number; etag: string }>()
  const resolve = (file: string) => {
    const full = path.resolve(root, file)
    return full === root || full.startsWith(root + path.sep) ? full : null
  }
  return {
    read: async (file) => {
      const full = resolve(file)
      if (!full || full === root) return null
      try {
        return await fsp.readFile(full)
      } catch {
        return null
      }
    },
    stat: async (file) => {
      const full = resolve(file)
      if (!full || full === root) return null
      try {
        const stat = await fsp.stat(full)
        if (!stat.isFile()) return null
        const known = tags.get(full)
        if (known && known.mtimeMs === stat.mtimeMs && known.size === stat.size) {
          return { size: stat.size, etag: known.etag }
        }
        const etag = createHash('sha256')
          .update(await fsp.readFile(full))
          .digest('base64url')
          .slice(0, 8)
        tags.set(full, { mtimeMs: stat.mtimeMs, size: stat.size, etag })
        return { size: stat.size, etag }
      } catch {
        return null
      }
    },
    list: async (dir) => {
      const full = resolve(dir)
      if (!full) return []
      try {
        return await fsp.readdir(full)
      } catch {
        return []
      }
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
