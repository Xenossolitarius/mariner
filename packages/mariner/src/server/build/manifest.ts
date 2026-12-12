import type { SsrCachePolicy } from '../../config/ssr'
import type { CargoMode } from '../../config/cargo'
import type { NavigatorImports } from '../check/imports'
import type { HelmUsage } from '../helm/types'
import type { LighthouseUsage } from '../lighthouse/usage'
import type { LinkMode } from '../link/types'
import type { SharedUsage } from '../shared/types'

// The app manifest and what reads it, with no runtime imports: the serve handler (which runs outside Node
// too) and the build share them

/**
 * Per-app build manifest, written next to the navigator as `mariner-manifest.json`.
 * Paths are relative to the app's own output directory (they may start with `../` for chunks a
 * shared fleet keeps in `dist/chunks/`).
 */
export type AppManifest = {
  version: 1
  /** Slugified app name (the `navigator:<name>` it is imported as) */
  name: string
  /**
   * The navigator module, the code a page loads first: `navigator.js` itself (the default, and an app with
   * inline cargo in any mode), or a content-hashed `navigator-[hash].js` that `pointer` re-exports
   * (`--import-map`)
   */
  entry: string
  /**
   * `--import-map` only: the stable `navigator.js` that re-exports `entry`. Absent in the default mode,
   * where `entry` is `navigator.js`, and for an app with inline cargo (`sail serve` fills its data into
   * `navigator.js` per request, so its code stays there, never in an immutable hashed module)
   */
  pointer?: string
  /** Names the navigator exports */
  exports: string[]
  /**
   * Every immutable (content-hashed) file of the app: chunks and assets, and `entry` when it is hashed
   * (`--import-map`). Never `navigator.js`, which changes with every build
   */
  files: string[]
  /**
   * Subresource integrity (sha384) of every JavaScript module of the app: `entry` and the modules in `files`.
   * Not `entry` with inline cargo: `sail serve` changes it per request
   */
  integrity: Record<string, string>
  /** Other navigators this one imports (statically or lazily) */
  navigators: string[]
  /**
   * What the app imports from each of them: app → the names (`*`: a namespace import, `export *` or
   * `import()`, every name). `sail check` and `sail build` compare them with the other apps' `exports`.
   * Absent in a manifest of a build before Mariner recorded them
   */
  imports?: NavigatorImports
  /**
   * Dependencies this app loads from `/_shared/` instead of bundling (Lighthouse's and Helm's cores,
   * `mariner-fe@{line}`, when its modules import `mariner-fe/lighthouse` or `mariner-fe/helm`, directly or through a
   * binding or a history)
   */
  shared: Record<string, SharedUsage>
  /**
   * What the app's code does with Lighthouse, read from its source (`sail check` compares the apps'): the beacons it
   * defines (owners, action names, a JSON-literal `initial`), reads and whose actions it calls, the events it emits
   * and listens to. Absent: it names no beacon and no event (or it was built before Mariner recorded them)
   */
  lighthouse?: LighthouseUsage
  /**
   * What the app's code does with Helm, read from its source: its route tables (`tables`: vue-router's, React
   * Router's, `helm`'s; the import maps carry them for the page, `window.__MARINER__.helm.routes`), what the build
   * could not read of them (`unread`), and the routes it links to by name (`links`: `href`, `navigate`, `HelmLink`
   * with `'app:name'`, with the param keys each gives). Absent: the app declares no route the build saw and links to
   * none (or it was built before Mariner recorded them)
   */
  helm?: HelmUsage
  /**
   * How the app's cargo is delivered: in the code by the build (`build`), as `cargo-data.js` per request
   * (`runtime`), in `navigator.js` per request (`inline`), or not at all (null: no `cargo.ts`)
   */
  cargo: CargoMode | null
  /**
   * Server rendering (experimental): the app is built with `ssr: true`. Its server module and CSS file, both in
   * `files` (a release keeps them), relative to its dir. Absent: the app renders in the browser only
   */
  ssr?: AppSsr
  /** How the code reaches `_shared/`: hashed URLs (`pinned`, the default) or pointers (`--import-map`). Absent: `pointer` */
  links?: LinkMode
  /** What the link step pinned in the app's modules: each stable `_shared` URL → the hashed URL imported instead */
  pins?: Record<string, string>
  /**
   * The release this is (`_releases/{app}/{id}/`): what `sail build` recorded, or `sail rollback`/`sail
   * promote` put back. Absent: not recorded (`--no-release`, or a build that is not the CLI's)
   */
  release?: { id: string; at: string }
  /**
   * The release runs with the shared packages it was built with (`sail rollback <app> <id> --with-shared`):
   * its modules as recorded, pinned to those packages' files. The link step leaves the app as it is (it pins
   * no other packages) until a build, a rollback or a promote without `--with-shared` replaces it
   */
  ownPins?: true
  /**
   * `sail build --types`: the app's declarations, files of `files` (content-hashed, so each release keeps its
   * own). `sail check --types` compares them. Absent: built without `--types`, a JavaScript app, or its
   * declarations failed
   */
  types?: AppTypes
  /**
   * The mariner-fe version that built the app: `sail build`, `sail link` and `sail doctor` warn when it is newer
   * than the dist dir's island runtime (`mariner-island.json`). Absent in a manifest of a build before 3.0
   */
  mariner?: string
}

/**
 * What `sail build` writes for an `ssr` app (server rendering, experimental): the server module a renderer imports
 * (`navigator.render(props, context)`) and the CSS file the page links (`data-mariner-css="{app}"`). Servers answer 404
 * for the server module and its map (`sail serve`, `mariner-fe/server`, the Nitro module); a static host serves them,
 * the app's code like `navigator.js`, without the cargo function
 */
export type AppSsr = {
  /** `server-[hash].mjs`: one self-contained ES module (its dependencies bundled, `node:` built-ins aside) */
  server: string
  /** `style-[hash].css`: the app's CSS, the same its `navigator.js` injects on a page without the link; none without CSS */
  css: string[]
  /**
   * Its cache policy (`ssr: { cache }`): the render service keeps its islands' renders `maxAge` seconds, each for the
   * inputs that gave it, and its renders see only the request parts `vary` names. Absent: never kept
   */
  cache?: SsrCachePolicy
  /**
   * The other apps its server module imports (`navigator:{app}`, outside its shared fleet): a renderer loads each one's
   * server module of the release the page view runs for it, and runs its cargo. Absent: none
   */
  imports?: string[]
  /**
   * The apps of its shared fleet whose code its server module bundles (`navigator:{app}` in the fleet): a renderer runs
   * their cargo for the page view. Absent: none
   */
  bundles?: string[]
  /**
   * Its renders `sail build --prerender` wrote: `{app}/prerendered/{name}.html` and `{name}.json`, each naming the
   * release's module (a rollback or a promote puts the release's files back). Absent: none
   */
  prerendered?: AppPrerendered[]
}

/** One prerendered file of an app: its name, and the path it was rendered for (an app with routes; absent: none given) */
export type AppPrerendered = { name: string; url?: string }

/** What `sail build --types` records of an app's declarations (paths relative to its dir, as `files`) */
export type AppTypes = {
  /** `navigator-[hash].d.ts`: what the navigator exports, as `sail generate` writes it for the app */
  file: string
  /**
   * `imports-[hash].d.ts`: the declarations of the TypeScript apps it imports, and of the ones its own declarations
   * or theirs take types from, as its build saw them in the workspace (`declare module 'navigator:{app}'` blocks, as
   * in `.mariner/mariner.d.ts`), and those apps. Absent: there are none
   */
  against?: { file: string; apps: string[] }
}

/** A server module (or its map) in an app's dir, as a path relative to the dist dir: `{app}/server-[hash].mjs` */
export const SERVER_MODULE_FILE = /^[^/]+\/server-[\w-]+\.mjs(?:\.map)?$/

/** The files of an app's server module no browser gets: the module and its sourcemap, relative to its dir */
export const serverOnlyFiles = (manifest: Pick<AppManifest, 'ssr'> | null | undefined) =>
  manifest?.ssr?.server ? [manifest.ssr.server, `${manifest.ssr.server}.map`] : []

/** `sail serve` runs the app's cargo per request (runtime, inline): its `cargo.mjs` is built and released with it */
export const servesCargo = (manifest: Pick<AppManifest, 'cargo'>) =>
  manifest.cargo === 'runtime' || manifest.cargo === 'inline'

/**
 * The app's code is `navigator.js` itself, no pointer: a linked build's, and an app with inline cargo (in any
 * mode: `sail serve` fills its data in there). A release keeps it as a content-hashed copy
 */
export const codeAtNavigator = (manifest: Pick<AppManifest, 'links' | 'cargo'>) =>
  manifest.links === 'pinned' || manifest.cargo === 'inline'

/** The stable navigator.js: re-exports the hashed module, so every importer shares one instance */
export const createPointerSource = (hashedFileName: string, exportNames: string[]) => {
  const target = JSON.stringify(`./${hashedFileName}`)
  const lines = [`export * from ${target}`]
  if (exportNames.includes('default')) lines.push(`export { default } from ${target}`)
  return lines.join('\n') + '\n'
}
