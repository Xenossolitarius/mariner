/**
 * The `shared` option of a Mariner config: dependencies loaded from one URL by every app that
 * lists them, instead of being bundled into each app. Bundling stays the default.
 *
 * - `['vue', 'pinia']`: the range each app accepts comes from its package.json
 * - `{ vue: '^3.5.0' }`: the range is given here
 */
export type SharedConfig = string[] | Record<string, string>

/** How one app uses one dependency it shares by URL (recorded in its mariner-manifest.json) */
export type SharedUsage = {
  /** Package name */
  name: string
  /** Semver range the app accepts, from its config or package.json (null when neither says) */
  range: string | null
  /** Version installed for the app: the one it was built against */
  version: string
  /** Compatibility line the URL is keyed by: the major version, or `0.minor` / `0.0.patch` below 1.0 */
  line: string
  /** Specifiers the app imports from the package (`react`, `react/jsx-runtime`, …) */
  specifiers: string[]
}

/** One package (at one compatibility line) built into the shared dir */
export type SharedPackageBuild = {
  name: string
  /** Version that was built: the highest installed version on the line */
  version: string
  line: string
  /** Specifier → stable pointer, relative to the shared dir (`react/jsx-runtime` → `react@19/jsx-runtime.js`) */
  pointers: Record<string, string>
  /** Specifier → content-hashed module the pointer re-exports, relative to the shared dir */
  entries: Record<string, string>
  /** Apps that load this package from the shared dir (directly or through another shared package) */
  apps: string[]
}

/**
 * `_shared/{name}@{line}/mariner-package.json`: one package's build. Each package carries its own,
 * so a dist dir merged from separate builds can be indexed again (`sail map`)
 */
export type SharedPackageManifest = SharedPackageBuild & {
  /** The package's immutable files, relative to the shared dir */
  files: string[]
  /** Subresource integrity (sha384) of every JavaScript module in `files` */
  integrity: Record<string, string>
}

/** `_shared/mariner-shared.json`: what the shared dir holds, indexed from the package manifests */
export type SharedManifest = {
  version: 1
  packages: SharedPackageBuild[]
  /** Every immutable (content-hashed) file, relative to the shared dir */
  files: string[]
  /** Subresource integrity (sha384) of every JavaScript module in `files` */
  integrity: Record<string, string>
}
