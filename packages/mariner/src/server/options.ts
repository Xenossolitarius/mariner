import type { ConfigEnv } from 'vite'
import type { MarinerOptions, MarinerProject } from '../setup'
import type { ResolvedFleetGroup } from '../setup/types'

/** The apps a server command runs */
export type AppSelection = {
  /** Every app discovered in the workspace */
  setup: MarinerOptions
  /** The apps selected for this run */
  projects: MarinerProject[]
  /** How the selected apps are grouped; without it every app is isolated */
  fleetGroups?: ResolvedFleetGroup[]
}

/** What every server command (dev, build, generate) takes */
export type ServerOptions = AppSelection & {
  /** Vite's command and mode: the apps' configs are loaded with them */
  env: ConfigEnv
  /** Path segment the apps are served under, without surrounding slashes (`cdn`, `static/mfe`) */
  rootBase?: string
}

export type DevServerOptions = ServerOptions & {
  port?: number
  hostname?: string
  https?: boolean
  /** Logs every request the dev server routes to an app */
  debug?: boolean
}

export type BuildServerOptions = ServerOptions & {
  /** Cargo runs per request on the serve server instead of at build time */
  ssr?: boolean
  /** Origin the built files are served from, for absolute URLs in the import map */
  publicUrl?: string
  /** Build worker threads */
  threads?: number
}

export type GenerateTypesOptions = ServerOptions & {
  /** Type generation worker threads */
  threads?: number
}

/** The selected apps by group: `fleetGroups`, or one isolated group per app */
export const groupsOf = (options: AppSelection): ResolvedFleetGroup[] =>
  options.fleetGroups ??
  options.projects.map((project) => ({ name: project.mariner!, mode: 'isolated', projects: [project] }))

/**
 * Every app name `navigator:<name>` may import: all apps discovered, not just the selected ones, so
 * `sail build --navigator app1` still resolves app1's `navigator:shared`, built and deployed on its own
 */
export const navigatorNames = (options: AppSelection): string[] =>
  [...new Set([...(options.setup?.projects ?? []), ...options.projects].map((project) => project.mariner))]
    .filter((name): name is string => !!name)
    .sort()
