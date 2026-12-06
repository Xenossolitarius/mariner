import type { CargoMode } from '../../config/cargo'
import type { NavigatorImports } from '../check/imports'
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
  /** Dependencies this app loads from `/_shared/` instead of bundling */
  shared: Record<string, SharedUsage>
  /**
   * How the app's cargo is delivered: in the code by the build (`build`), as `cargo-data.js` per request
   * (`runtime`), in `navigator.js` per request (`inline`), or not at all (null: no `cargo.ts`)
   */
  cargo: CargoMode | null
  /** How the code reaches `_shared/`: hashed URLs (`pinned`, the default) or pointers (`--import-map`). Absent: `pointer` */
  links?: LinkMode
  /** What the link step pinned in the app's modules: each stable `_shared` URL → the hashed URL imported instead */
  pins?: Record<string, string>
  /**
   * The release this is (`_releases/{app}/{id}/`): what `sail build` recorded, or `sail rollback`/`sail
   * promote` put back. Absent: not recorded (`--no-release`, or a build that is not the CLI's)
   */
  release?: { id: string; at: string }
}

/** `sail serve` runs the app's cargo per request (runtime, inline): its `cargo.js` is built and released with it */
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
