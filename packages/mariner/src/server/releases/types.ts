import type { AppManifest } from '../build/navigator-output'
import type { LinkMode } from '../link/types'
import type { SharedPackageManifest } from '../shared/types'

/**
 * `_releases/{app}/{id}/release.json`: one release of one app, the app's code from one build. Its entry
 * module is in the app's dir under a content-hashed name (`navigator-[hash].js`: in a linked build, and for
 * inline cargo, a copy of `navigator.js`; with `--import-map` the module the pointer names), so it loads by its
 * own URL (an inline cargo release: by `navigator.js`, where `sail serve` puts its data); the link step
 * keeps it linked with the rest of the dir.
 */
export type ReleaseRecord = {
  version: 1
  app: string
  /** `--release <id>`, or the build's time and a hash of the code (`20261206-101500-3fa94c1e`) */
  id: string
  /** When the build recorded it (ISO) */
  at: string
  /** When it first went live (a build, `sail promote`); absent: never live (`--no-promote`) */
  live?: string
  /** When it last stopped being live (another release went live): what prune's grace period counts from */
  replaced?: string
  /** Its cargo runs per request on `sail serve` (runtime, inline): kept as `cargo.mjs` next to the record (`cargo.js` in a record an earlier mariner-fe wrote) */
  cargo?: boolean
  /**
   * The release's modules as recorded, pinned to the shared packages of its build: what `sail rollback
   * <app> <id> --with-shared` puts back. `manifest` follows every link (an earlier release runs the shared
   * packages the dir has now); this never changes, and its files stay while the release is kept. Absent: a
   * release that pins no shared package, or an `--import-map` one (it loads them by their pointers)
   */
  own?: OwnPins
  /**
   * The app's manifest as built and linked, with the entry by its hashed name: `entry` is the release's
   * entry module (`navigator-[hash].js`), listed in `files` and `integrity`; never a `pointer`
   */
  manifest: AppManifest
}

/** A release's modules as its build linked them, and the shared releases they pin */
export type OwnPins = Pick<AppManifest, 'entry' | 'files' | 'integrity'> & {
  /** Each stable `_shared` URL → the hashed URL the modules import */
  pins: Record<string, string>
  /** The shared releases they pin: package (`vue@3`) → its release id (none: the package was not recorded) */
  shared: Record<string, string>
}

/** A canary: `share` percent of users (0–100) get `release` instead of the live one (`sail serve`) */
export type CanaryConfig = { release: string; share: number }

/** One release in the index */
export type ReleaseSummary = {
  id: string
  at: string
  live?: string
  replaced?: string
  /** Its entry module, in the app's dir */
  entry: string
  links: LinkMode
  cargo?: boolean
}

/** One app's releases in the index */
export type AppReleases = {
  /** The live release (the one `{app}/mariner-manifest.json` names); null: none recorded */
  current: string | null
  canary: CanaryConfig | null
  /** Newest first */
  releases: ReleaseSummary[]
}

/**
 * `_releases/_shared/{name}@{line}/{id}/release.json`: one build of a shared package's compatibility line
 * (`vue@3`), recorded when a build or `sail link` leaves the package's files different from its live release.
 * Its modules stay in `_shared/{name}@{line}/` under their content-hashed names, so `sail rollback vue@3`
 * puts its manifest back and links every app to it again
 */
export type SharedReleaseRecord = {
  version: 1
  /** `{name}@{line}`: the package's dir in `_shared/` */
  package: string
  /** `--release <id>`, or the time and a hash of its entries (`20261206-101500-3fa94c1e`) */
  id: string
  at: string
  live?: string
  replaced?: string
  /** The package's manifest as built and linked (`mariner-package.json`) */
  manifest: SharedPackageManifest
}

/** One release of a shared package in the index */
export type SharedReleaseSummary = {
  id: string
  at: string
  live?: string
  replaced?: string
  /** The package version it built */
  packageVersion: string
}

/** One shared package's releases in the index */
export type PackageReleases = {
  /** The live release (the one `_shared/{name}@{line}/mariner-package.json` names); null: none recorded */
  current: string | null
  /** Newest first */
  releases: SharedReleaseSummary[]
}

/**
 * `_releases/mariner-releases.json`: the release history of the dist dir, indexed from the records (and each
 * app's manifest, for the live release). A dist dir merged from separate builds keeps every record, so
 * indexing it again (`sail link`) restores the whole picture
 */
export type ReleaseIndex = {
  version: 1
  apps: Record<string, AppReleases>
  /** Each shared package's releases (`vue@3`), when the dir has any */
  shared?: Record<string, PackageReleases>
}
