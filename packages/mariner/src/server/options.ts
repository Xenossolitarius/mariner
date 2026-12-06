import type { ConfigEnv } from 'vite'
import type { MarinerOptions, MarinerProject } from '../setup'
import type { ResolvedFleetGroup } from '../setup/types'
import type { BuildEventListener } from './build/events'
import type { DevEventListener } from './dev/events'
import type { GenerateEventListener } from './generate-types/events'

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
  /** Reports every request the dev server answers as a `request` event, from the start (`setRequestLog` toggles it) */
  requestLog?: boolean
  /**
   * Receives what the dev server reports: its Vite servers' lines (each server gets a `customLogger`),
   * requests, cargo runs, cross-app reloads and shared dependency builds, each with its source (app,
   * fleet, `_shared`, `mariner`). Without it, Vite logs as it does by default.
   */
  onEvent?: DevEventListener
}

export type BuildServerOptions = ServerOptions & {
  /** Cargo runs per request on the serve server instead of at build time */
  ssr?: boolean
  /**
   * `--import-map`: the import-map mode. Every app and shared entry is a stable pointer + a content-hashed
   * module, the code imports the pointers, and `importmap.json`/`importmap.js` map them to the hashes.
   * Without it (the default), `navigator.js` is each app's code and the link step pins every import of a
   * shared package to its content-hashed module
   */
  importMap?: boolean
  /** Origin the built files are served from, for absolute URLs in the import map */
  publicUrl?: string
  /** Build worker threads */
  threads?: number
  /**
   * Receives the build's progress: each app's start, output lines and outcome, the shared dependencies,
   * the link step, the import map (the CLI's task list). Without it, the build prints its lines as Vite would.
   */
  onEvent?: BuildEventListener
}

export type GenerateTypesOptions = ServerOptions & {
  /** Type generation worker threads */
  threads?: number
  /**
   * Receives each app's start, output lines and outcome, and the combined file (the CLI's task list).
   * With it, every app is generated even when one fails, and the outcome is in the resolved report
   */
  onEvent?: GenerateEventListener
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
