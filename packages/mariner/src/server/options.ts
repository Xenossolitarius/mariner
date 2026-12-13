import type { ConfigEnv } from 'vite'
import type { CargoMode } from '../config/cargo'
import type { MarinerOptions, MarinerProject } from '../setup'
import type { ResolvedFleetGroup } from '../setup/types'
import type { BuildEventListener } from './build/events'
import type { DevEventListener } from './dev/events'
import type { GenerateEventListener } from './generate-types/events'
import type { HelmRoutes } from './helm/types'
import type { MarinerProxyOptions } from './proxy/options'
import type { ServeSocket } from './serve/socket'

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
  /**
   * Where browsers reach the dev server (`http://192.168.1.20:3000`): the origin of every dev URL (imports
   * of other apps and shared packages, Vite's asset URLs). Default: from the hostname and port, with the
   * machine's network address for a hostname that binds every interface (`0.0.0.0`, `::`)
   */
  origin?: string
  /** Reports every request the dev server answers as a `request` event, from the start (`setRequestLog` toggles it) */
  requestLog?: boolean
  /** The preview pages' host template; default `mariner.host.html` in the working directory (read per page) */
  previewTemplate?: string
  /**
   * Generates a TypeScript app's declarations into `.mariner/mariner.d.ts` (in the working directory) when
   * its navigator or a file its declarations can come from changes, keeping the other apps' (`sail dev`
   * turns it on, `--no-types` off). `generateTypes()` works either way
   */
  types?: boolean
  /**
   * Server rendering in the preview pages (experimental): the islands of apps built with `ssr: true` hold the app's
   * server HTML when the page arrives, and hydrate. Default on (`sail dev --no-ssr`, `SAIL_SSR=0`: off); a page's
   * `?ssr=0`/`?ssr=1` overrides it
   */
  ssr?: boolean
  /**
   * Mariner in front of the site (server rendering, experimental; `sail dev --proxy`): every path outside
   * `/{rootBase}/` goes to the site's server (an origin, or the options `createMarinerHandler`'s `proxy` takes), its
   * pages' `ssr` islands rendered through the apps' Vite servers, as the render endpoint renders them (no releases, the
   * CSS links marked dev). Needs a `rootBase`
   */
  proxy?: string | MarinerProxyOptions
  /**
   * The path the pages are under that include a prerendered file (`/{app}/prerendered/{name}.html`, rendered when asked
   * for; server rendering, experimental): `sail build --prerender-base`'s in development
   */
  prerenderBase?: string
  /**
   * `sail dev --socket <path>`: the render and page endpoints on a Unix domain socket too, for a backend on this host
   * (any other path there a 404: the browser's modules and the preview pages stay on the port). The caller claimed the
   * path (`serve/socket.ts` `claimSocket`); the file goes when the server closes
   */
  socket?: ServeSocket
  /**
   * Notes this server where `next dev` and `nuxt dev` on this machine find it (server rendering, experimental:
   * `mariner-fe/next` and `mariner-fe/nuxt` in development render through its render endpoint; `dev/registry.ts`), the
   * note removed when it closes. `sail dev` turns it on
   */
  note?: boolean
  /**
   * Receives what the dev server reports: its Vite servers' lines (each server gets a `customLogger`),
   * requests, cargo runs, cross-app reloads, shared dependency builds and type generations, each with its
   * source (app, fleet, `_shared`, `mariner`). Without it, Vite logs as it does by default.
   */
  onEvent?: DevEventListener
}

export type BuildServerOptions = ServerOptions & {
  /** `--dist`: the directory the build writes, `{dist}/{rootBase}` (default `dist`, from the working directory) */
  dist?: string
  /**
   * `--cargo`: how the apps whose `mariner.config` sets no `cargo.mode` deliver their cargo (default `build`:
   * once, at build time). An app's own `cargo.mode` wins
   */
  cargo?: CargoMode
  /**
   * `--import-map`: the import-map mode. Every app and shared entry is a stable pointer + a content-hashed
   * module, the code imports the pointers, and `importmap.json`/`importmap.js` map them to the hashes.
   * Without it (the default), `navigator.js` is each app's code and the link step pins every import of a
   * shared package to its content-hashed module
   */
  importMap?: boolean
  /** Origin the built files are served from, for absolute URLs in the import map */
  publicUrl?: string
  /**
   * `--overrides`: the built `importmap.js` carries the releases the dir keeps, so `?mariner=app1@pr-123` on a
   * page picks one (a staging dir). Off by default: the map has no release list and ignores `?mariner=`
   */
  overrides?: boolean
  /**
   * `--overlay`: the build writes `mariner-overlay.js` and its `importmap.js` sets up the overlay (Alt+Shift+M,
   * `?mariner-overlay`), with each app's releases in place of the cargo. Off by default: no overlay file, and
   * the map never reads the shortcut or the parameter
   */
  overlay?: boolean
  /**
   * The release each app built is recorded as (`_releases/{app}/{id}/`, on by default): `id` (`--release`;
   * default the build's time and a hash of the app's code), `promote: false` (`--no-promote`: the release
   * live before stays live). `false` (`--no-release`): nothing is recorded
   */
  release?: false | { id?: string; promote?: boolean }
  /**
   * `--types`: each TypeScript app's declarations, and those of the apps it imports or takes types from, are
   * written next to its code and named in its manifest (`types`), for `sail check --types`; the build warns
   * (`breaking-type`) when an app it built changes the type of a name another app of the dir imports
   */
  types?: boolean
  /**
   * `--prerender` (server rendering, experimental): each app built with `ssr: true` is rendered too, and its HTML
   * written next to its code (`{app}/prerendered/{name}.html`, `.json`), for a page that includes it: its config's
   * `ssr: { prerender }` lists its renders. `base` (`--prerender-base`): the path the pages are under (`/shop`), which
   * the apps' routes match below and link with
   */
  prerender?: boolean | { base?: string }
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
  /**
   * The apps whose blocks in `.mariner/mariner.d.ts` stay when they are not generated now (`sail dev`
   * generates the apps whose files changed): the file is written when any app succeeded, and an app that
   * failed keeps its last declarations. Without it the file has the generated apps only, and is written
   * only when every app succeeded
   */
  keep?: string[]
  /**
   * Where each app's declarations go (`{typesDir}/{app}/index.d.ts`), left uncombined: `sail build --types`.
   * Default: `.mariner/` in the working directory, combined into `.mariner/mariner.d.ts`
   */
  typesDir?: string
  /**
   * Every app's named routes for the file's `MarinerRoutes` (`sail dev`: its scans, kept current). Default: read from
   * the source of the apps given (`projects`), JavaScript apps too
   */
  routes?: () => Promise<HelmRoutes>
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
