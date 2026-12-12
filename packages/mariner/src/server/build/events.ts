import type { CargoMode } from '../../config/cargo'
import type { DeclarationTool } from '../generate-types/emitter'
import type { LinkMode } from '../link/types'

/** How bad a line of a build's output is: Vite's log types */
export type BuildLogLevel = 'info' | 'warn' | 'error'

/** The task of the shared dependencies' build (`dist/{rootBase}/_shared/`) */
export const SHARED_TASK = '_shared'

/** The task of the declarations step (`--types`), in the CLI's task list */
export const TYPES_TASK = '_types'

/** The task of the prerender step (`--prerender`), in the CLI's task list */
export const PRERENDER_TASK = '_prerender'

/**
 * Why a build warned. `vite`: a warning of the app's Vite build (a plugin's, Rolldown's); `cargo`: the
 * app's cargo failed at build time, so `useCargo()` returns null; `shared-range`: the app's declared range
 * does not accept the shared version; `missing-navigator` / `missing-shared`: the app imports a navigator
 * or a shared package the dist dir does not have (its import cannot be linked, or mapped);
 * `link-cycle`: shared packages import each other, so those imports keep a pointer URL; `missing-file`: the
 * app's (or package's) manifest lists a file the dist dir does not have; `import-map-removed`: a pinned
 * build removed the import map an `--import-map` build left in the dist dir; `island`: `mariner-island.js`
 * (the `<mariner-island>` runtime) could not be written into the dist dir, or an app of it was built by a
 * newer mariner-fe than the runtime it has; `overlay`: `mariner-overlay.js` (`--overlay`) could not be
 * written or removed; `import-map`: a linked build's
 * names-only `importmap.js` could not be written; `breaking-export`: an app no longer exports a name another
 * app of the dist dir (or its canary) imports, or imports one the other does not export (`sail check`);
 * `breaking-type` (`--types`): a name another app imports kept with a type that app was not built against,
 * or the reverse, or a Lighthouse beacon or event another app declares with another type (`sail check --types`);
 * `lighthouse-owner`: the app defines a Lighthouse beacon with other owners than another app of the dist dir (or its
 * canary) defining it, or without owners as another does, or with owners that leave it out (`sail check`);
 * `lighthouse-action`: the app defines a beacon without an action another app calls, or calls one a definer lacks
 * (`sail check`); `lighthouse-initial`: the app defines a beacon whose `initial` is no JSON literal, which the import
 * maps cannot carry; `helm-table`: the build could not read part of the app's routes (a computed list, routes added at run time,
 * a module relative imports from the navigator do not reach): what it read is in the manifest, the rest registers at
 * run time; `helm-pattern`: a route of the app's router a Helm pattern cannot say (skipped: its URLs load the
 * page; loosened: it matches more); `helm-conflict`: the app declares a route whose pattern matches the same URLs as a
 * route of another app of the dist dir (or its canary) (`sail check`); `helm-query`: the app owns a query key another
 * app of the dist dir owns, and a page may show both (`sail check`); `helm-link`: the app links by name to a route
 * another app of the dist dir does not have, or without a param its pattern requires, or with one that holds something
 * else there, or it changed so a route another app links to (`sail check`); `types` (`--types`): the app's declarations could not
 * be written; `ssr-cargo` (server rendering, experimental): an `ssr` app with per-request cargo calls `useCargo()`
 * outside a function, which its server module runs once per process (no page view's cargo); `prerender` (`--prerender`,
 * server rendering, experimental): nothing to prerender, an app's prerendered HTML this build took away (built without
 * the flag), or HTML that holds another app as it was before this build
 */
export type BuildWarningCode =
  | 'vite'
  | 'cargo'
  | 'shared-range'
  | 'missing-navigator'
  | 'missing-shared'
  | 'link-cycle'
  | 'missing-file'
  | 'import-map-removed'
  | 'island'
  | 'overlay'
  | 'import-map'
  | 'breaking-export'
  | 'breaking-type'
  | 'lighthouse-owner'
  | 'lighthouse-action'
  | 'lighthouse-initial'
  | 'helm-table'
  | 'helm-pattern'
  | 'helm-conflict'
  | 'helm-query'
  | 'helm-link'
  | 'types'
  | 'ssr-cargo'
  | 'prerender'

export type BuildWarning = { code: BuildWarningCode; message: string }

/**
 * A warning no app of the build is responsible for. `source`: the shared fleet whose build warned, `_shared`
 * (the shared dependencies), or an app of the dist dir this build did not build
 */
export type SourcedWarning = BuildWarning & { source: string }

/** The entry module of a built app: `navigator.js` (`navigator-[hash].js` with `--import-map`), what a page loads first */
export type EntryReport = {
  /** File name, relative to the app's directory */
  file: string
  bytes: number
  /** Size gzipped (level 9) */
  gzip: number
}

/** An `ssr` app's server module (server rendering, experimental) */
export type ServerModuleReport = {
  /** File name, relative to the app's directory: `server-[hash].mjs` */
  file: string
  bytes: number
}

/** One app of `sail build` */
export type AppBuildReport = {
  name: string
  /** The shared fleet it was built with (one Vite build for the fleet's apps); absent: built on its own */
  fleet?: string
  status: 'built' | 'failed'
  /** How long its build took (a shared fleet's apps share their fleet's), without the time it waited for a thread */
  ms: number
  /** The entry module, as linked; null when the app failed or has no `mariner-manifest.json` */
  entry: EntryReport | null
  /** Its files (entry, chunks, assets) and their total size */
  files: number
  bytes: number
  /**
   * How its cargo is delivered, as its manifest says (null: it has no `cargo.ts`). Absent when it failed.
   * `runtime` and `inline` need `sail serve`
   */
  cargo?: CargoMode | null
  /**
   * Its server module (`ssr: true`, server rendering, experimental): `server-[hash].mjs` (relative to the app's
   * directory) and its size, as its manifest's `ssr.server` names it. Absent for an app without one, or that failed.
   * Not in `files` and `bytes`, which count what a page loads
   */
  server?: ServerModuleReport
  warnings: BuildWarning[]
  /** Why it failed (the build error's message) */
  error?: string
}

/** A dependency built into `_shared/`, at one compatibility line */
export type SharedPackageReport = { name: string; line: string; version: string; apps: string[] }

export type SharedBuildReport = {
  /** `skipped`: an app failed, so the shared dependencies (and the import map) were left as they were */
  status: 'built' | 'failed' | 'skipped'
  ms: number
  /** Empty when no app shares a dependency */
  packages: SharedPackageReport[]
  error?: string
}

/**
 * The link step, over the whole dist dir (not only this build's apps). `pinned` (the default): every import
 * of a shared package names its content-hashed module. `pointer` (`--import-map`): every such import names
 * the stable pointer; it only rewrites what an earlier pinned build left
 */
export type LinkReport = {
  status: 'linked' | 'failed'
  mode: LinkMode
  /** Imports of shared packages that name a content-hashed module (0 with `--import-map`) */
  pinned: number
  /** Modules this step rewrote (renamed after their new content, but `navigator.js`) */
  relinked: number
  /** Apps and shared packages in the dist dir */
  apps: number
  packages: number
  ms: number
  error?: string
}

export type ImportMapReport = {
  status: 'written' | 'failed' | 'skipped'
  /** `importmap.json`, relative to the working directory */
  path: string
  /** Entries of its `imports` */
  entries: number
  /** Apps in the map: every built app in the dist dir, not only this build's */
  apps: number
  error?: string
}

/**
 * `--types`: each TypeScript app's declarations written next to its code (`navigator-[hash].d.ts`, and
 * `imports-[hash].d.ts`: the apps it imports or takes types from, as its build saw them), named in its manifest's
 * `types`
 */
export type TypesReport = {
  /** `failed`: type generation could not run (no app got declarations); an app's own failure is its `types` warning */
  status: 'written' | 'failed'
  /** The built apps that got declarations, with the apps they were built against */
  apps: { name: string; file: string; against: string[]; tool?: DeclarationTool }[]
  /** The workspace's apps generated only for what the built apps import or take types from (not built now) */
  providers: string[]
  ms: number
  error?: string
}

/** One render of `sail build --prerender` */
export type PrerenderedFileReport = {
  /** Its name in the app's `ssr: { prerender }` (`default` without a list) */
  name: string
  /** The path it was rendered for, when the list gives one */
  url?: string
  /** Its HTML, relative to `outDir`: `{app}/prerendered/{name}.html` (the same as data next to it: `{name}.json`) */
  file: string
  /** The HTML's size (0: it failed) */
  bytes: number
  ms: number
  /** The app rendered nothing there (its routes match another path): the island mounts in the browser */
  empty?: true
  /** Why it has no file: what its render threw, its cargo's failure, a redirect, a timeout */
  error?: string
}

/** One app's prerendered HTML */
export type PrerenderedAppReport = {
  name: string
  /** The release the files belong to (absent: `--no-release`) */
  release?: string
  /** The app's dir has them (false: `--no-promote`, they are in the release's dir until it goes live) */
  live: boolean
  files: PrerenderedFileReport[]
  /** Why it has none: its list of renders could not be made (`ssr: { prerender }` is a function that failed) */
  error?: string
}

/**
 * `--prerender` (server rendering, experimental): each `ssr` app built, rendered by the build and written as HTML
 * (`{app}/prerendered/{name}.html`) and as data (`{name}.json`). `failed`: a render failed (its file's `error`), an
 * app's list of them (the app's `error`), or the step (`error`). `skipped`: the link step or the releases failed
 */
export type PrerenderReport = {
  status: 'written' | 'failed' | 'skipped'
  apps: PrerenderedAppReport[]
  ms: number
  error?: string
}

/** One app's release, recorded by the build */
export type AppReleaseReport = {
  name: string
  id: string
  /** A record was written (false: the app's output is the live release's, recorded before) */
  recorded: boolean
  /** It is the app's live release now (false: `--no-promote`) */
  live: boolean
  /** The release live before the build (null: none) */
  previous: string | null
}

/**
 * The releases the build recorded (`_releases/{app}/{id}/`), after the link step. `skipped`: the link step
 * failed, so nothing was recorded
 */
export type ReleasesReport = {
  status: 'recorded' | 'skipped' | 'failed'
  /** The releases went live (false: `--no-promote`) */
  promoted: boolean
  apps: AppReleaseReport[]
  /**
   * The shared packages' releases (`_releases/_shared/{name}@{line}/{id}/`): a package the build changed is a
   * new release, live for every app (`--no-promote` too: the shared dir has one build of each)
   */
  shared?: SharedReleaseReport[]
  ms: number
  error?: string
}

export type SharedReleaseReport = {
  /** `vue@3` */
  package: string
  id: string
  /** A record was written (false: the package's build is the live release's, or an earlier one's) */
  recorded: boolean
  /** The release live before the build (null: none) */
  previous: string | null
}

/**
 * What `sail build` did, as `sail build --json` prints it (the same object `createBuildServer` resolves
 * with). `ok` is false when any app, the shared dependencies, the link step or the import map failed: the
 * exit code is 1.
 */
export type BuildReport = {
  /** Version of this report's shape */
  version: 1
  ok: boolean
  /** Vite mode */
  mode: string
  /**
   * `--cargo`: the cargo mode of the apps whose `mariner.config` sets none (`build` by default). Each app's own
   * is its report's `cargo`
   */
  cargo: CargoMode
  rootBase: string
  /** `dist/{rootBase}`, relative to the working directory */
  outDir: string
  /** Build worker threads (0: no app was built on its own, only shared fleets) */
  threads: number
  /** Wall time of the whole build */
  ms: number
  /** The apps built, in build order: isolated apps, then each shared fleet's */
  apps: AppBuildReport[]
  shared: SharedBuildReport
  /** How the code links: `pinned` (the default) or `pointer` (`--import-map`) */
  links: LinkMode
  link: LinkReport
  /** The import map: `--import-map` only (null without it) */
  importMap: ImportMapReport | null
  /** The releases recorded (null: `--no-release`) */
  releases: ReleasesReport | null
  /** The declarations written: `--types` only (null without it) */
  types: TypesReport | null
  /** The prerendered HTML written: `--prerender` only (null without it) */
  prerender: PrerenderReport | null
  /** Warnings no single app of this build is responsible for (a shared fleet's own, the shared dependencies') */
  warnings: SourcedWarning[]
  totals: { apps: number; built: number; failed: number; warnings: number; errors: number }
}

/** An app the build starts with: its name, and the shared fleet it is built with */
export type PlannedApp = { name: string; fleet?: string }

/**
 * What `sail build` reports while it runs, as data: the CLI draws its task list (or prints plain lines)
 * from them. A task is one Vite build: an app on a worker thread, a shared fleet's apps in one build,
 * or the shared dependencies (`_shared`).
 */
export type BuildEvent =
  /** The build starts: the apps in build order, and the worker threads (0: shared fleets only) */
  | { type: 'start'; threads: number; apps: PlannedApp[] }
  /** A task took a thread (isolated apps may wait for one): `apps` are the apps it builds */
  | { type: 'task-start'; task: string; apps: string[]; fleet?: string }
  /**
   * A line of a task's output: Vite's lines, and what plugins or the cargo print. `task` is empty for a
   * line a worker printed before it took any task
   */
  | { type: 'log'; task: string; level: BuildLogLevel; message: string }
  /**
   * A task ended: each of its apps' report (all failed when the task did, with its `error`), and the
   * warnings of the task that no app of it is responsible for
   */
  | { type: 'task-end'; task: string; apps: AppBuildReport[]; warnings: SourcedWarning[]; error?: string }
  /** The shared dependencies start building (after every app built) */
  | { type: 'shared-start' }
  | { type: 'shared-end'; shared: SharedBuildReport; warnings: SourcedWarning[] }
  /**
   * The dist dir was linked (after the shared dependencies; also when an app failed: the dir must stay
   * consistent). `warnings` (pinned mode): what it found about the apps and packages (missing navigators
   * or shared modules, range mismatches, cycles), by app or package; also in each app's report. `apps`:
   * the reports of the apps this build built, their sizes read again from the linked output (as the
   * `BuildReport` has them)
   */
  | {
      type: 'link'
      link: LinkReport
      warnings: { app: string; warning: BuildWarning }[]
      apps: AppBuildReport[]
    }
  /** After `link` (unless `--no-release`): the release each app built was recorded, live or not */
  | { type: 'releases'; releases: ReleasesReport }
  /** `--types`: the declarations step starts (after the shared dependencies, before the link step) */
  | { type: 'types-start' }
  /** Its outcome; its warnings are the apps' (on their rows) */
  | { type: 'types-end'; types: TypesReport }
  /** `--prerender`: the prerender step starts (after the releases) */
  | { type: 'prerender-start' }
  /** Its outcome. `warnings`: what it found about the apps, by app (`prerender` null: those alone, a build without it) */
  | { type: 'prerender-end'; prerender: PrerenderReport | null; warnings: { app: string; warning: BuildWarning }[] }
  /**
   * `--import-map` only, after `link`: the import map was written (or skipped, or failed). `warnings`: what
   * it found about the apps (range mismatches, missing navigators or shared packages), by app
   */
  | { type: 'import-map'; importMap: ImportMapReport; warnings: { app: string; warning: BuildWarning }[] }

/** Receives the build's events */
export type BuildEventListener = (event: BuildEvent) => void

/** What a build worker posts while it builds an app */
export type BuildWorkerEvent =
  | { type: 'log'; level: BuildLogLevel; message: string }
  | { type: 'cargo'; app: string; ms: number; error?: string }
  | { type: 'warning'; warning: BuildWarning }
