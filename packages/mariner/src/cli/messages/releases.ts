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

export const UNKNOWN_RELEASE_HINT = 'sail releases <app> lists them (sail releases _shared: the shared packages)'

export const UNKNOWN_PACKAGE = (dir: string, pkg: string, packages: string[]) =>
  `No releases of a shared package "${pkg}" in ${dir}${packages.length > 0 ? ` (packages: ${packages.join(', ')})` : ''}`

export const SHARED_ALREADY_LIVE = (pkg: string, id: string) => `${pkg} ${id} is live already: nothing changed`

export const SHARED_NO_CANARY =
  'A shared package has no canary: the apps on a page load one build of it, pinned in their code'

export const SHARED_NO_CANARY_HINT =
  'sail promote <package> <id> makes a release live for every app; a canary of an app that needs it: sail promote <app> <id> --canary <percent>'

export const WITH_SHARED_PACKAGE =
  "--with-shared puts an app's release back with the shared packages of its build: a shared package is one build for every app"

export const WITH_SHARED_CANARY =
  '--with-shared makes a release live: a canary runs with the shared packages the dir has (sail serve chooses the release, not its packages)'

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

/** With `--with-shared`: the shared releases it runs with */
const withShared = (shared: string[]) =>
  shared.length > 0 ? `, with the shared packages of its build (${shared.join(', ')})` : ''

/** `sail rollback`: the app goes back */
export const ROLLED_BACK = (
  app: string,
  id: string,
  previous: string | null,
  canary: string | null,
  shared: string[] = [],
) => `${app} is back on ${id}${withShared(shared)}${changes(previous, canary)}`

/** `sail rollback` while a canary runs: the canary stops, the live release stays */
export const CANARY_ROLLED_BACK = (app: string, canary: string, live: string | null) =>
  `${app}'s canary ${canary} stopped` + style('dim', live ? ` (${live} stays live for everyone)` : '')

/** `sail promote`: the release is live */
export const PROMOTED = (
  app: string,
  id: string,
  previous: string | null,
  canary: string | null,
  shared: string[] = [],
) => `${app}@${id} is live${withShared(shared)}${changes(previous === id ? null : previous, canary)}`

/** `sail rollback vue@3`: every app runs the earlier build of the package */
export const SHARED_ROLLED_BACK = (pkg: string, id: string, previous: string | null) =>
  `${pkg} is back on ${id} for every app${changes(previous, null)}` +
  style('dim', ' (the next sail build builds it from what is installed again)')

/** `sail promote vue@3 <id>` */
export const SHARED_PROMOTED = (pkg: string, id: string, previous: string | null) =>
  `${pkg} ${id} is live for every app${changes(previous === id ? null : previous, null)}`

export const CANARY_SET = (app: string, id: string, share: number) =>
  `${app}@${id} is a canary for ${share}% of users` +
  style('dim', ' (sail serve gives it out; sail promote without --canary makes it live)')

export const CANARY_STOPPED = (app: string, id: string | null) =>
  id ? `${app}'s canary ${id} stopped` : `${app} has no canary: nothing changed`

const date = (iso: string) => iso.replace('T', ' ').replace(/:\d\d(\.\d+)?Z$/, ' UTC')

/** `sail releases`: each app's releases, newest first, the live one and a canary marked; then the shared packages' */
export const RELEASES_LIST = (
  index: ReleaseIndex,
  missing: Record<string, string[]>,
  sharedMissing: Record<string, Record<string, string[]>> = {},
) =>
  [
    ...appReleaseLists(index, missing),
    ...Object.entries(index.shared ?? {}).map(([pkg, { current, releases }]) => {
      const width = Math.max(...releases.map((release) => release.id.length))
      const version = Math.max(...releases.map((release) => release.packageVersion.length))
      const lines = releases.map((release) => {
        const lacks = sharedMissing[pkg]?.[release.id]?.length
        const marks = [
          release.id === current && style('green', 'live'),
          !!lacks && style('red', `${plural(lacks, 'file')} missing`),
        ].filter(Boolean)
        const bullet = release.id === current ? style('green', '●') : '○'
        return `  ${bullet} ${release.id.padEnd(width)}  ${release.packageVersion.padEnd(version)}  ${style('dim', date(release.at))}${marks.length > 0 ? `  ${marks.join(', ')}` : ''}`
      })
      return [`${style('bold', pkg)} ${style('dim', '(shared)')}`, ...lines].join('\n')
    }),
  ].join('\n\n')

const appReleaseLists = (index: ReleaseIndex, missing: Record<string, string[]>) =>
  Object.entries(index.apps).map(([app, { current, canary, releases }]) => {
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

/** `sail build`: the line of the releases it recorded */
export const RELEASES_RECORDED = (report: ReleasesReport) => {
  const recorded = report.apps.filter((app) => app.recorded)
  const same = report.apps.length - recorded.length
  const shared = (report.shared ?? []).filter((one) => one.recorded)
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
    shared.length > 0 && `shared: ${shared.map((one) => `${one.package} ${one.id}`).join(', ')}`,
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
    report.sharedReleases.length > 0 && plural(report.sharedReleases.length, 'shared release'),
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
    ...report.sharedReleases.map(({ package: pkg, id }) => `  - release ${pkg} ${id}`),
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
