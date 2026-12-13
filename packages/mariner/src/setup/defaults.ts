import { mergeConfig, type Plugin, type PluginOption, type UserConfig } from 'vite'
import type { CargoConfig } from '../config/cargo'
import type { FleetAppDefaults, FleetUserConfig } from '../config/fleet'
import type { MarinerUserConfig } from '../config/mariner'
import type { SsrConfig } from '../config/ssr'
import type { SharedConfig } from '../server/shared/types'

// What the workspace's fleet config gives the apps (`defaults`, a fleet's `defaults`), under an app's own config. A
// chunk of its own: only a workspace with defaults loads it

/** Vite's `mergeConfig` leaves its `rollupOptions` alias on what it merged: `rolldownOptions` is the one Mariner reads */
const withoutAliases = (config: UserConfig): UserConfig => {
  for (const key of ['build', 'worker'] as const) {
    const options = config[key]
    if (options && 'rollupOptions' in options) {
      const { rollupOptions: _alias, ...rest } = options
      if (rest.rolldownOptions === undefined) delete rest.rolldownOptions
      config[key] = rest
    }
  }
  return config
}

const merge = (under: UserConfig, over: UserConfig) => withoutAliases(mergeConfig(under, over))

type Ranges = Record<string, string | boolean>

const ranges = (shared: SharedConfig): Ranges =>
  Array.isArray(shared) ? Object.fromEntries(shared.map((name) => [name, true])) : shared

/** The packages of both; a range says more than a name alone, the app's `false` leaves a package out */
const mergeSharedConfig = (under: SharedConfig | undefined, over: SharedConfig | undefined) => {
  if (!under || !over) return over ?? under
  const merged: Ranges = { ...ranges(under) }
  for (const [name, range] of Object.entries(ranges(over))) {
    if (range !== true || !merged[name]) merged[name] = range
  }
  return merged
}

/** An app's `cargo: {}` sets no mode */
const mergeCargo = (under: CargoConfig | undefined, over: CargoConfig | undefined) =>
  over === undefined || (under && typeof over === 'object' && over?.mode === undefined) ? under : over

/** `true` over options keeps them, options over options are joined key by key, `false` turns server rendering off */
const mergeSsr = (under: SsrConfig | undefined, over: SsrConfig | undefined): SsrConfig | undefined => {
  if (typeof under !== 'object') return over ?? under
  if (over === undefined || over === true) return under
  return typeof over === 'object' ? { ...under, ...over } : over
}

/** The plugins one by one, lists and promises opened */
const flatten = async (option: PluginOption): Promise<PluginOption[]> => {
  const plugin = await option
  return Array.isArray(plugin) ? (await Promise.all(plugin.map(flatten))).flat() : [plugin]
}

const nameOf = (plugin: PluginOption) => (plugin && 'name' in plugin ? (plugin as Plugin).name : undefined)

/** The plugins of both, the ones below first; one below whose name is there above goes */
const mergePlugins = async (under: UserConfig['plugins'], over: UserConfig['plugins']) => {
  const [below, above] = await Promise.all([flatten(under), flatten(over)])
  const names = new Set(above.map(nameOf))
  return [...below.filter((plugin) => plugin && !names.has(nameOf(plugin))), ...above.filter((plugin) => !!plugin)]
}

/** Mariner's own options, merged by rules of their own */
const split = ({ shared, cargo, ssr, plugins, ...vite }: FleetAppDefaults) => ({
  mariner: { shared, cargo, ssr, plugins },
  vite: vite as UserConfig,
})

type Joined = Pick<MarinerUserConfig, 'shared' | 'cargo' | 'ssr'>

/** An app's config over the layers of defaults it gets (the workspace's, then its fleet's) */
export const withDefaults = async (own: MarinerUserConfig, layers: FleetAppDefaults[]): Promise<MarinerUserConfig> => {
  const { mariner, mountId, shared, cargo, ssr, plugins, ...app } = own
  const below = layers.map(split)

  let made: UserConfig['plugins']
  for (const layer of below) if (layer.mariner.plugins) made = await mergePlugins(made, layer.mariner.plugins())
  const { ssr: _viteSsr, ...vite } = [...below.map((layer) => layer.vite), app as UserConfig].reduce(merge, {})
  const merged: MarinerUserConfig = {
    ...vite,
    mariner,
    ...(mountId !== undefined && { mountId }),
  }
  const joined = [...below.map((layer) => layer.mariner), { shared, cargo, ssr }].reduce<Joined>(
    (under, over) => ({
      shared: mergeSharedConfig(under.shared, over.shared),
      cargo: mergeCargo(under.cargo, over.cargo),
      ssr: mergeSsr(under.ssr, over.ssr),
    }),
    {},
  )
  if (joined.shared !== undefined) merged.shared = joined.shared
  if (joined.cargo !== undefined) merged.cargo = joined.cargo
  if (joined.ssr !== undefined) merged.ssr = joined.ssr
  if (made) merged.plugins = await mergePlugins(made, plugins)
  else if (plugins !== undefined) merged.plugins = plugins
  return merged
}

/**
 * The Vite options a shared fleet's one Vite gets from the workspace's `defaults` and the fleet's own: all but what
 * each app's config brings along already (its plugins, aliases, externals and Mariner's options, the defaults in them)
 */
export const fleetViteOptions = ({ defaults, fleets = {} }: FleetUserConfig, fleet: string): UserConfig => {
  const entry = fleets[fleet]
  const own = Array.isArray(entry) ? undefined : entry?.defaults
  const merged = [defaults, own]
    .filter((layer) => !!layer)
    .map((layer) => split(layer).vite)
    .reduce(merge, {})
  const { resolve: { alias: _alias, tsconfigPaths: _paths, ...resolve } = {}, build, ...vite } = merged
  const { rolldownOptions: { external: _external, ...rolldownOptions } = {}, ...rest } = build ?? {}
  return { ...vite, ...(merged.resolve && { resolve }), ...(build && { build: { ...rest, rolldownOptions } }) }
}

/** What a shared fleet takes from an app's own config: the rest is the fleet's to say (its `defaults`) */
const TAKEN = ['mariner', 'mountId', 'shared', 'cargo', 'ssr', 'plugins', 'resolve', 'build']

/**
 * The options in an app's own config that have no effect while its shared fleet's one Vite runs it (`define`,
 * `build.sourcemap`): the plugins, aliases, externals and Mariner's options are taken, nothing else
 */
export const ignoredInFleet = (own: MarinerUserConfig): string[] => {
  const set = (value: object | undefined, taken: string[], path = '') =>
    Object.entries(value ?? {})
      .filter(([key, item]) => item !== undefined && !taken.includes(key))
      .map(([key]) => `${path}${key}`)
  // `defineMarinerConfig` sets some itself
  const { rolldownOptions = {}, ...build } = own.build ?? {}
  const { output } = rolldownOptions
  return [
    ...set(own, TAKEN),
    ...set(own.resolve, ['alias', 'tsconfigPaths'], 'resolve.'),
    ...set(build, ['manifest', 'modulePreload'], 'build.'),
    ...set(
      rolldownOptions,
      ['input', 'preserveEntrySignatures', 'external', ...(output && Object.keys(output).length > 0 ? [] : ['output'])],
      'build.rolldownOptions.',
    ),
  ]
}
