import type { AppManifest } from '../build/navigator-output'
import type { LinkMode } from '../link/types'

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
  /** Its cargo runs per request on `sail serve` (runtime, inline): kept as `cargo.js` next to the record */
  cargo?: boolean
  /**
   * The app's manifest as built and linked, with the entry by its hashed name: `entry` is the release's
   * entry module (`navigator-[hash].js`), listed in `files` and `integrity`; never a `pointer`
   */
  manifest: AppManifest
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
 * `_releases/mariner-releases.json`: the release history of the dist dir, indexed from the records (and each
 * app's manifest, for the live release). A dist dir merged from separate builds keeps every record, so
 * indexing it again (`sail link`) restores the whole picture
 */
export type ReleaseIndex = {
  version: 1
  apps: Record<string, AppReleases>
}
