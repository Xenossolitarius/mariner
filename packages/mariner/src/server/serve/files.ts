// The files the serve handler answers from: a dist dir on disk (node-files.ts), or files a bundler put in a
// server build (the Nitro module), behind one small interface. No imports of Node

/** What the handler needs of a file besides its bytes */
export type MarinerFileInfo = {
  /** Its size in bytes */
  size: number
  /**
   * Its entity tag, without quotes: changes when its content does (Mariner's: the first 8 characters of the
   * bytes' SHA-256 in base64url, as a build names hashed files). A cargo module is imported again when it changes
   */
  etag: string
}

/**
 * The dist dir the handler serves. Paths are relative to it, with `/` between segments and none in front
 * (`app1/navigator.js`, `_releases/app1/v1/release.json`; `''` is the dir itself). The handler asks only for
 * paths inside it (no `.` or `..` segments); an implementation that reads a real directory checks again
 */
export type MarinerFiles = {
  /** The file's bytes; null when there is none (or the path is a directory) */
  read: (file: string) => Promise<Uint8Array | null>
  /** The file's size and entity tag; null when there is none (or the path is a directory) */
  stat: (file: string) => Promise<MarinerFileInfo | null>
  /** The names of what a directory holds (files and directories); empty when there is none */
  list: (dir: string) => Promise<string[]>
  /**
   * Optional: the handler says which paths are content-hashed (they never change) each time it reads the dir.
   * A remote implementation keeps those without asking again
   */
  immutable?: (paths: ReadonlySet<string>) => void
  /**
   * Optional: the handler is about to read the dir again (at most once per `releaseTtl`). An implementation that
   * keeps the other files (`navigator.js`, `cargo.mjs`, …) between readings drops them here, so what it answers next
   * comes from the same reading as the manifests (`nodeFiles` does)
   */
  reading?: () => void
}

/** A file of a bundled table: its size and tag, known when it was bundled, and its bytes when asked */
export type BundledFile = {
  size: number
  etag: string
  /**
   * The bytes, or the text (UTF-8), as the bundler inlined them. None: a file known by its size and tag alone,
   * never read (a release's built cargo, which runs from the bundled cargo modules)
   */
  load?: () => Promise<Uint8Array | string | { default: Uint8Array | string }>
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/**
 * Files from a table a bundler wrote (path → its size, tag and a lazy import of its content): what the Nitro
 * module serves from on every preset, Workers included. A file's bytes are loaded the first time it is asked
 * for, then kept
 */
export const bundledFiles = (table: Record<string, BundledFile>): MarinerFiles => {
  const loaded = new Map<string, Promise<Uint8Array>>()
  const dirs = new Map<string, Set<string>>()
  for (const file of Object.keys(table)) {
    const parts = file.split('/')
    for (let i = 0; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/')
      let names = dirs.get(dir)
      if (!names) dirs.set(dir, (names = new Set()))
      names.add(parts[i])
    }
  }
  const own = (file: string) => (Object.hasOwn(table, file) ? table[file] : undefined)
  return {
    read: async (file) => {
      const entry = own(file)
      if (!entry?.load) return null
      let bytes = loaded.get(file)
      if (!bytes) {
        bytes = entry.load().then((value) => {
          const content = typeof value === 'object' && 'default' in value ? value.default : value
          return typeof content === 'string' ? encoder.encode(content) : content
        })
        loaded.set(file, bytes)
      }
      return bytes
    },
    stat: async (file) => {
      const entry = own(file)
      return entry ? { size: entry.size, etag: entry.etag } : null
    },
    list: async (dir) => [...(dirs.get(dir) ?? [])],
  }
}

/** The JSON of a file; null when there is none or it is not JSON */
export const readJson = async <T>(files: MarinerFiles, file: string): Promise<T | null> => {
  const bytes = await files.read(file)
  if (!bytes) return null
  try {
    return JSON.parse(decoder.decode(bytes)) as T
  } catch {
    return null
  }
}

/** Every segment holds a character and none starts with `.`: nothing for `insideDist` to normalize */
const PLAIN_PATH = /^[^/.][^/]*(?:\/[^/.][^/]*)*$/

/**
 * A path inside the dist dir, from segments that may hold `.` and `..` (a manifest's `../chunks/…`, a request's
 * path): normalized, or null when it leaves the dir or is the dir itself
 */
export const insideDist = (...parts: string[]): string | null => {
  const joined = parts.length === 1 ? parts[0] : parts.join('/')
  // Already normal (the usual request path): no segment empty or starting with a dot, so none to drop or resolve
  if (PLAIN_PATH.test(joined)) return joined
  const segments: string[] = []
  for (const segment of joined.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (segments.length === 0) return null
      segments.pop()
    } else segments.push(segment)
  }
  return segments.length > 0 ? segments.join('/') : null
}
