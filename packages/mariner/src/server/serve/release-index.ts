import type { AppManifest } from '../build/manifest'
import type { ServeState } from './state'

// `sail serve --release-index`: what `sail check --against <url>` reads of a server's releases. No Node: the
// handler runs at the edge too

/**
 * What the index tells of a version: the names it exports and imports, its declarations' files, its Lighthouse usage,
 * its routes and its links to routes (`helm`)
 */
export type IndexedManifest = Pick<AppManifest, 'name' | 'exports' | 'imports' | 'types' | 'lighthouse' | 'helm'>

/** One app of the index: its live manifest and release, its canary, every release the dir keeps */
export type IndexedApp = {
  /** `{app}/mariner-manifest.json`, as the index tells it (null: the app has only release records) */
  manifest: IndexedManifest | null
  live: string | null
  canary: { release: string; share: number } | null
  releases: { id: string; at: string; manifest: IndexedManifest }[]
}

/**
 * `/{rootBase}/_mariner/releases`: the apps' versions a page may run, for `sail check --against <url>` (a
 * static host serves no `_releases/`). Read-only, and only what a check needs: no cargo, no files beyond the
 * declarations' names (each a file of the app's dir, served as any other)
 */
export type ReleaseIndexAnswer = { version: 1; apps: Record<string, IndexedApp> }

const indexed = (manifest: AppManifest): IndexedManifest => ({
  name: manifest.name,
  exports: manifest.exports ?? [],
  ...(manifest.imports && { imports: manifest.imports }),
  ...(manifest.types && { types: manifest.types }),
  ...(manifest.lighthouse && { lighthouse: manifest.lighthouse }),
  ...(manifest.helm && { helm: manifest.helm }),
})

/** The index of what the handler read of the dir */
export const releaseIndexOf = (state: ServeState): ReleaseIndexAnswer => {
  const apps: Record<string, IndexedApp> = {}
  for (const app of [...state.apps.keys()].sort((a, b) => a.localeCompare(b))) {
    const served = state.apps.get(app)!
    apps[app] = {
      manifest: served.manifest ? indexed(served.manifest) : null,
      live: served.live,
      canary: served.canary ? { release: served.canary.release, share: served.canary.share } : null,
      releases: [...served.records.values()].map((record) => ({
        id: record.id,
        at: record.at,
        manifest: indexed(record.manifest),
      })),
    }
  }
  return { version: 1, apps }
}

/** An answer of `/_mariner/releases` (another server's: checked before use) */
export const isReleaseIndex = (value: unknown): value is ReleaseIndexAnswer =>
  (value as ReleaseIndexAnswer | null)?.version === 1 &&
  typeof (value as ReleaseIndexAnswer).apps === 'object' &&
  (value as ReleaseIndexAnswer).apps !== null
