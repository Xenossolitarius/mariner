import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Plugin, PluginOption } from 'vite'

/** The main plugin of `@solidjs/vite-plugin` (`solid()` returns it among others; `solid-plugin.ts` checks it too) */
const SOLID_PLUGIN = 'solid'

type ModuleParsed = Extract<NonNullable<Plugin['moduleParsed']>, (...args: never[]) => unknown>

/** Whether a module id names a module of the build: a file, or a virtual id. An absolute id that is no file is a URL */
const isModule = (id: string) => {
  const file = id.split('?')[0] ?? id
  return !path.isAbsolute(file) || existsSync(file)
}

/** A `moduleParsed` hook that sees only the dynamic imports that are modules of the build */
const modulesOnly = (handler: ModuleParsed): ModuleParsed =>
  function (this: ThisParameterType<ModuleParsed>, info) {
    const ids = info.dynamicallyImportedIds.filter(isModule)
    if (ids.length === info.dynamicallyImportedIds.length) return handler.call(this, info)
    // Rolldown's info holds getters over its own state: the rest is read through it
    return handler.call(this, Object.assign(Object.create(info) as typeof info, { dynamicallyImportedIds: ids }))
  }

/**
 * A browser build's plugins, `@solidjs/vite-plugin`'s `solid` with a `moduleParsed` hook that leaves out external
 * dynamic imports. With `ssr: true` (3.0.1) it emits every module the client build imports dynamically as a chunk of its
 * own, for its asset manifest, and skips only `node_modules` and `\0` ids: a URL Mariner makes external (an `ssr` app's
 * `cargo-data.js`, `navigator:…`, a shared package) becomes an entry the build cannot resolve (`UNRESOLVED_ENTRY`).
 * Every other plugin is left as it is; the user's objects are copied, never changed
 */
export const withoutExternalLazyChunks = (option: PluginOption): PluginOption => {
  if (Array.isArray(option)) return option.map(withoutExternalLazyChunks)
  if (option instanceof Promise) return option.then(withoutExternalLazyChunks)
  if (!option || typeof option !== 'object' || !('name' in option) || option.name !== SOLID_PLUGIN) return option
  const plugin = option as Plugin
  const hook = plugin.moduleParsed
  if (!hook) return option
  return {
    ...plugin,
    moduleParsed: typeof hook === 'function' ? modulesOnly(hook) : { ...hook, handler: modulesOnly(hook.handler) },
  }
}
