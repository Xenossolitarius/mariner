import fs from 'node:fs'
import path from 'node:path'
import type { ConfigEnv, Plugin, PluginOption } from 'vite'
import type { MarinerUserConfig } from '../../config/mariner'
import type { MarinerProject } from '../../setup/setup'
import { loadMarinerConfigFile } from '../../setup/utils'

/** Every app in a shared fleet with its config, in order (apps without one are skipped) */
export const loadFleetConfigs = async (configEnv: ConfigEnv, projects: MarinerProject[]) => {
  const apps: { root: string; config: MarinerUserConfig }[] = []
  for (const { root } of projects) {
    const configFile = await loadMarinerConfigFile(configEnv, root)
    if (configFile) apps.push({ root, config: configFile.config })
  }
  return apps
}

const hasName = (plugin: PluginOption): plugin is Plugin => typeof plugin === 'object' && !!plugin && 'name' in plugin

/** The plugins of every app in the fleet, each plugin name once (the first app's copy wins) */
export const mergeFleetPlugins = (configs: MarinerUserConfig[]): PluginOption[] => {
  const seen = new Set<string>()
  const plugins: PluginOption[] = []
  for (const config of configs) {
    for (const plugin of (config.plugins ?? []).flat()) {
      if (!plugin || typeof plugin === 'boolean') continue
      if (hasName(plugin) && plugin.name) {
        if (seen.has(plugin.name)) continue
        seen.add(plugin.name)
      }
      plugins.push(plugin)
    }
  }
  return plugins
}

/** The `build.rolldownOptions.external` of every app in the fleet (function forms cannot be merged and are dropped) */
export const mergeFleetExternals = (configs: MarinerUserConfig[]): (string | RegExp)[] => {
  const seen = new Set<string>()
  const externals: (string | RegExp)[] = []
  for (const config of configs) {
    const external = config.build?.rolldownOptions?.external
    if (!external || typeof external === 'function') continue
    for (const entry of Array.isArray(external) ? external : [external]) {
      if (seen.has(String(entry))) continue
      seen.add(String(entry))
      externals.push(entry)
    }
  }
  return externals
}

const POSTCSS_CONFIG_FILES = ['postcss.config.js', 'postcss.config.cjs', 'postcss.config.mjs', 'postcss.config.ts']

/**
 * The first app directory in the fleet with a PostCSS config. A shared fleet's Vite root is the
 * apps' common ancestor, where Vite would not find a config that sits in an app directory.
 */
export const findPostcssConfigDir = (projects: MarinerProject[]): string | undefined =>
  projects.find((project) => POSTCSS_CONFIG_FILES.some((file) => fs.existsSync(path.join(project.root, file))))?.root
