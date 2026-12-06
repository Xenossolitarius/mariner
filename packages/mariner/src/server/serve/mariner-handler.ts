import type { CargoLoader } from './cargo-cache'
import type { MarinerFiles } from './files'
import { createHandler, type MarinerHandler, type MarinerHandlerOptions } from './handler'

// `createMarinerHandler`: the handler with what Node (Bun, Deno) gives it: a dist dir on disk and the preview
// pages. Both are dynamic imports, loaded when first used, so the module imports no Node module itself: given
// `files` and `cargo`, it runs where only fetch's Request and Response are (Workers)

/** What a dist dir on disk needs (node-files.ts), loaded when the handler first reads it: `{dist}/{rootBase}` */
const onDisk = (dist: string, rootBase: string) => {
  let node: Promise<typeof import('./node-files')> | undefined
  const loaded = () => (node ??= import('./node-files'))
  let files: Promise<MarinerFiles> | undefined
  let cargo: Promise<CargoLoader> | undefined
  const filesOf = () => (files ??= loaded().then((module) => module.nodeFiles(module.servedDir(dist, rootBase))))
  const cargoOf = () => (cargo ??= loaded().then((module) => module.nodeCargo(module.servedDir(dist, rootBase))))
  return {
    files: {
      read: async (file) => (await filesOf()).read(file),
      stat: async (file) => (await filesOf()).stat(file),
      list: async (dir) => (await filesOf()).list(dir),
    } satisfies MarinerFiles,
    cargo: (async (file, info) => (await cargoOf())(file, info)) satisfies CargoLoader,
  }
}

/**
 * The handler of a built dist dir, as `sail serve` answers it: the apps' files (content-hashed ones
 * immutable), `navigator.js` and the import maps of the release each request runs (an override, a canary, the
 * live one), runtime cargo (`cargo-data.js`) and inline cargo (in `navigator.js`) run per request, the
 * override endpoint and, with `preview`, the preview pages. `dist` (`sail build`'s output on disk, default
 * `dist`: it reads `{dist}/{rootBase}`), `files` with `cargo`, or `origin` (the dir on a static host, read over
 * fetch: the handler at the edge in front of it), with `cargo` for runtime and inline cargo
 */
export const createMarinerHandler = (options: MarinerHandlerOptions): MarinerHandler =>
  createHandler(options, { disk: onDisk, preview: () => import('./preview-fetch') })
