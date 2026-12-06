import type { CanaryConfig, ReleaseRecord } from './types'

// What a release record and a canary file must hold to count, with no imports of Node: the CLI reads them
// from disk (records.ts), the serve handler through its files (serve/state.ts)

/** The JSON of `_releases/{app}/{id}/release.json` is that release's record */
export const isRecordOf = (
  record: ReleaseRecord | null | undefined,
  app: string,
  id: string,
): record is ReleaseRecord => record?.id === id && record.app === app && !!record.manifest?.entry

/** A canary file's JSON, when it names a release with a share above 0 (the share at most 100); else null */
export const canaryOf = (canary: CanaryConfig | null | undefined): CanaryConfig | null =>
  canary && typeof canary.release === 'string' && typeof canary.share === 'number' && canary.share > 0
    ? { release: canary.release, share: Math.min(canary.share, 100) }
    : null

/** Oldest first, by build time (then id) */
export const byTime = (a: { at: string; id: string }, b: { at: string; id: string }) =>
  a.at.localeCompare(b.at) || a.id.localeCompare(b.id)
