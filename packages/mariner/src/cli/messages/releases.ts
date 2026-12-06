import type { ReleasesReport } from '../../server/build/events'
import type { PruneReport } from '../../server/releases/prune'
import type { ReleaseIndex } from '../../server/releases/types'
import { formatBytes, formatDuration, joinParts, plural } from '../progress/format'
import { style } from '../ui'

// Releases (sail releases, rollback, promote; sail build's line; sail link --prune)

export const NO_RELEASES = (dir: string, app?: string) =>
  app ? `${app} has no releases in ${dir}` : `No releases in ${dir}`

export const NO_RELEASES_HINT =
  'sail build records a release of each app it builds (unless --no-release); pass --dist and --rootBase where the build is'

export const UNKNOWN_APP = (dir: string, app: string, apps: string[]) =>
  `No app "${app}" in ${dir}${apps.length > 0 ? ` (apps: ${apps.join(', ')})` : ''}`

export const UNKNOWN_RELEASE = (app: string, id: string, ids: string[]) =>
  `${app} has no release "${id}"${ids.length > 0 ? ` (releases: ${ids.join(', ')})` : ''}`

export const UNKNOWN_RELEASE_HINT = 'sail releases <app> lists them'

/** A release that cannot go live: what it needs that the dir lacks */
export const RELEASE_FILES_MISSING = (message: string, missing: string[]) =>
  `${message}:\n${missing.map((file) => `  ✗ ${file}`).join('\n')}`

export const RELEASE_FILES_MISSING_HINT =
  'Nothing changed. Copy the missing files back (from the build that wrote them), or pick another release'

export const NO_PREVIOUS_RELEASE = (app: string, live: string | null) =>
  live === null ? `${app} has no live release to roll back from` : `${app} has no release live before ${live}`

export const NO_PREVIOUS_RELEASE_HINT = 'sail releases <app> lists its releases; sail rollback <app> <id> picks one'

export const ALREADY_LIVE = (app: string, id: string) => `${app}@${id} is live already: nothing changed`

/** What else changed: the release live before, a canary that stopped (dim, in parentheses) */
const changes = (previous: string | null, canary: string | null) => {
  const parts = joinParts([!!previous && `was ${previous}`, !!canary && `canary ${canary} stopped`])
  return parts ? style('dim', ` (${parts})`) : ''
}

/** `sail rollback`: the app goes back */
export const ROLLED_BACK = (app: string, id: string, previous: string | null, canary: string | null) =>
  `${app} is back on ${id}${changes(previous, canary)}`

/** `sail rollback` while a canary runs: the canary stops, the live release stays */
export const CANARY_ROLLED_BACK = (app: string, canary: string, live: string | null) =>
  `${app}'s canary ${canary} stopped` + style('dim', live ? ` (${live} stays live for everyone)` : '')

/** `sail promote`: the release is live */
export const PROMOTED = (app: string, id: string, previous: string | null, canary: string | null) =>
  `${app}@${id} is live${changes(previous === id ? null : previous, canary)}`

export const CANARY_SET = (app: string, id: string, share: number) =>
  `${app}@${id} is a canary for ${share}% of users` +
  style('dim', ' (sail serve gives it out; sail promote without --canary makes it live)')

export const CANARY_STOPPED = (app: string, id: string | null) =>
  id ? `${app}'s canary ${id} stopped` : `${app} has no canary: nothing changed`

const date = (iso: string) => iso.replace('T', ' ').replace(/:\d\d(\.\d+)?Z$/, ' UTC')

/** `sail releases`: each app's releases, newest first, the live one and a canary marked */
export const RELEASES_LIST = (index: ReleaseIndex, missing: Record<string, string[]>) =>
  Object.entries(index.apps)
    .map(([app, { current, canary, releases }]) => {
      const width = Math.max(...releases.map((release) => release.id.length))
      const lines = releases.map((release) => {
        const marks = [
          release.id === current && style('green', 'live'),
          release.id === canary?.release && style('yellow', `canary ${canary.share}%`),
          !release.live && style('dim', 'never live'),
          missing[`${app}@${release.id}`]?.length &&
            style('red', `${plural(missing[`${app}@${release.id}`].length, 'file')} missing`),
        ].filter(Boolean)
        const bullet = release.id === current ? style('green', '●') : '○'
        return `  ${bullet} ${release.id.padEnd(width)}  ${style('dim', date(release.at))}${marks.length > 0 ? `  ${marks.join(', ')}` : ''}`
      })
      return [style('bold', app), ...lines].join('\n')
    })
    .join('\n\n')

/** `sail build`: the line of the releases it recorded */
export const RELEASES_RECORDED = (report: ReleasesReport) => {
  const recorded = report.apps.filter((app) => app.recorded)
  const same = report.apps.length - recorded.length
  const ids = [...new Set(recorded.map((app) => app.id))]
  const named =
    ids.length === 1 && recorded.length > 1
      ? `${ids[0]} of ${plural(recorded.length, 'app')}`
      : recorded.length > 3
        ? `${plural(recorded.length, 'app')} (sail releases lists them)`
        : recorded.map((app) => `${app.name}@${app.id}`).join(', ')
  return joinParts([
    recorded.length > 0 && `${report.promoted ? 'released' : 'recorded, not live'}: ${named}`,
    same > 0 && `${plural(same, 'app')} unchanged`,
  ])
}

export const RELEASES_RECORDED_IN = (report: ReleasesReport) =>
  joinParts([RELEASES_RECORDED(report), formatDuration(report.ms)])

export const RELEASES_FAILED = (error: string) => `releases not recorded: ${error}`

export const RELEASES_SKIPPED = 'releases not recorded: the link step failed'

/** `sail link --prune` */
export const PRUNED = (dir: string, report: PruneReport) => {
  const verb = report.dryRun ? 'Would delete' : 'Deleted'
  const what = joinParts([
    `${plural(report.files.length, 'file')} (${formatBytes(report.bytes)})`,
    report.releases.length > 0 && plural(report.releases.length, 'release'),
  ])
  const kept = style(
    'dim',
    ` (kept ${plural(report.kept.length, 'release')}${report.held.length > 0 ? `; ${plural(report.held.length, 'file')} within the grace period` : ''})`,
  )
  return `${verb} from ${dir}: ${what}${kept}`
}

/** Every file and release a prune deletes (or would) */
export const PRUNE_LIST = (report: PruneReport) =>
  [
    ...report.releases.map(({ app, id }) => `  - release ${app}@${id}`),
    ...report.files.map((file) => `  - ${file}`),
  ].join('\n')

export const NOTHING_TO_PRUNE = (dir: string, report: PruneReport) =>
  `Nothing to delete in ${dir}` +
  style(
    'dim',
    ` (kept ${plural(report.kept.length, 'release')}${report.held.length > 0 ? `; ${plural(report.held.length, 'file')} within the grace period` : ''})`,
  )

// sail releases sign

export const NO_OVERRIDE_SECRET = 'SAIL_OVERRIDE_SECRET is not set: there is no secret to sign the override with'

export const NO_OVERRIDE_SECRET_HINT =
  'Set SAIL_OVERRIDE_SECRET to the secret sail serve --overrides runs with (the same value on both)'

export const INVALID_EXPIRES = 'Expected a duration from 1m: 30m, 12h, 7d'

/** Signing a release the dir does not have (it may be deployed later) */
export const SIGN_UNKNOWN_RELEASE = (dir: string, app: string, id: string) =>
  `${dir} has no release ${app}@${id} (yet): signed anyway`

/** A signed override and how to use it */
export const SIGNED_OVERRIDE = (signed: { value: string; expires: string; header: string; endpoint: string }) =>
  [
    `${style('bold', signed.value)}`,
    `${style('dim', 'expires:')}  ${signed.expires}`,
    `${style('dim', 'header:')}   ${signed.header}`,
    `${style('dim', 'endpoint:')} ${signed.endpoint}`,
  ].join('\n')
