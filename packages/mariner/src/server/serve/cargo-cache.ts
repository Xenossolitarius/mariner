import type { MarinerFileInfo } from './files'

/** A built cargo (`cargo.mjs`): its `cargo` or default export is the function each request runs */
export type CargoModule = { cargo?: unknown; default?: unknown }

/**
 * Imports a built cargo of the dist dir (its path in the dir, and its size and tag). Node's: `import()` of the
 * file with the tag in its URL, so a changed file is a new module. A bundled server's: the module it bundled
 */
export type CargoLoader = (file: string, info: MarinerFileInfo) => Promise<CargoModule>

/**
 * Each cargo module, imported once per version of its file (its path and entity tag) and kept while that
 * version is served: a request runs the module's function, a changed file is imported again. `max` bounds
 * how many it keeps (the least recently run go first), and `keep` drops the files no longer in use. A version
 * it drops is imported again when asked for (Node keeps a module it imported: each new version costs one)
 */
export const createCargoCache = (load: CargoLoader, max: number) => {
  const modules = new Map<string, { etag: string; module: Promise<CargoModule> }>()
  return {
    get: (file: string, info: MarinerFileInfo) => {
      const known = modules.get(file)
      modules.delete(file)
      if (known && known.etag === info.etag) {
        modules.set(file, known)
        return known.module
      }
      const module = load(file, info)
      modules.set(file, { etag: info.etag, module })
      for (const oldest of modules.keys()) {
        if (modules.size <= max) break
        modules.delete(oldest)
      }
      return module
    },
    /** Drops every module but those of these files */
    keep: (files: Set<string>) => {
      for (const file of modules.keys()) if (!files.has(file)) modules.delete(file)
    },
    get size() {
      return modules.size
    },
  }
}

/** A cache of cargo modules (`createCargoCache`): the handler's, which the render service shares */
export type CargoCache = ReturnType<typeof createCargoCache>

/** Calls the module's `cargo` or default export; null when it exports no function */
export const callCargo = async (mod: CargoModule): Promise<unknown> => {
  const cargoFn = mod.cargo ?? mod.default
  if (typeof cargoFn !== 'function') return null
  return (cargoFn as () => unknown)()
}
