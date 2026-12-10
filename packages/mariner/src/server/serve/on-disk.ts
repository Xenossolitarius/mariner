import type { ServerModuleLoader } from '../render/service'
import type { CargoLoader } from './cargo-cache'
import type { MarinerFiles } from './files'

// A dist dir on disk through Node's parts (node-files.ts), loaded with a dynamic import when first used: what
// `createMarinerHandler` and `createMarinerRenderer` read with `dist`. The module imports no Node module itself

/** `{dist}/{rootBase}` on disk: its files, its cargo modules and its server modules, Node's loaded on first use */
export const onDisk = (dist: string, rootBase: string) => {
  let node: Promise<typeof import('./node-files')> | undefined
  const loaded = () => (node ??= import('./node-files'))
  let files: Promise<MarinerFiles> | undefined
  let cargo: Promise<CargoLoader> | undefined
  let modules: Promise<ServerModuleLoader> | undefined
  const filesOf = () => (files ??= loaded().then((module) => module.nodeFiles(module.servedDir(dist, rootBase))))
  const cargoOf = () => (cargo ??= loaded().then((module) => module.nodeCargo(module.servedDir(dist, rootBase))))
  const modulesOf = () =>
    (modules ??= loaded().then((module) => module.nodeServerModules(module.servedDir(dist, rootBase))))
  return {
    files: {
      read: async (file) => (await filesOf()).read(file),
      stat: async (file) => (await filesOf()).stat(file),
      list: async (dir) => (await filesOf()).list(dir),
      // In order: each call's `then` runs after the one before it (the files are loaded by the time the state is read)
      immutable: (paths) => void filesOf().then((loaded) => loaded.immutable?.(paths)),
      reading: () => void filesOf().then((loaded) => loaded.reading?.()),
    } satisfies MarinerFiles,
    cargo: (async (file, info) => (await cargoOf())(file, info)) satisfies CargoLoader,
    serverModules: (async (file, info) => (await modulesOf())(file, info)) satisfies ServerModuleLoader,
  }
}
