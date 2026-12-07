import type { BuildWarning } from '../build/events'
import { type AppVersion, type CheckOrigin, type CheckReport, isReleaseVersion, versionName } from './compare'

/**
 * `sail check`'s Lighthouse section and `sail build`'s `lighthouse-owner` warning: what the apps do with the page's
 * store, from each version's manifest (`lighthouse`), over the versions `sail check` compares. A slice two apps own
 * is a problem (on a page with both, the second claim is refused and that app's writes with it); a slice read that
 * no app creates, or an event listened to that no app emits, is a warning only (the host page may do it)
 */

/** A version of an app, as the section names it */
export type LighthouseVersion = { app: string; version: string; origin: CheckOrigin }

/** A slice two apps that can be on a page together both own */
export type LighthouseOwnerProblem = { key: string; owners: [LighthouseVersion, LighthouseVersion] }

/**
 * A slice read that no app creates (with an `init`) or owns (`not-created`), an event listened to that no app emits
 * (`not-emitted`)
 */
export type LighthouseWarning = LighthouseVersion & { kind: 'not-created' | 'not-emitted'; key: string }

export type LighthouseReport = {
  /** The versions whose manifest records what they do with Lighthouse */
  apps: LighthouseVersion[]
  /** The slices and events they name */
  slices: number
  events: number
  problems: LighthouseOwnerProblem[]
  warnings: LighthouseWarning[]
  /**
   * Versions with keys or names the build could not read: they may create or emit any, so no `not-created` or
   * `not-emitted` warning is given while one is there
   */
  dynamic: LighthouseVersion[]
}

const named = ({ app, version, origin }: LighthouseVersion): LighthouseVersion => ({ app, version, origin })

const byVersion = (a: LighthouseVersion, b: LighthouseVersion) =>
  a.app.localeCompare(b.app) || a.version.localeCompare(b.version) || a.origin.localeCompare(b.origin)

/**
 * Two versions of different apps a page may run together, as `compareImports` pairs them: not two deployed ones
 * (how things are, not what deploying the dist dir changes), not two releases only an override runs
 */
const together = (a: AppVersion, b: AppVersion) =>
  a.app !== b.app &&
  !(a.origin === 'deployed' && b.origin === 'deployed') &&
  !(isReleaseVersion(a.version) && isReleaseVersion(b.version))

/** The Lighthouse section of the versions' check; null when none of them uses Lighthouse */
export const checkLighthouse = (versions: AppVersion[]): LighthouseReport | null => {
  const using = versions.filter((version) => version.lighthouse)
  if (using.length === 0) return null

  const problems: LighthouseOwnerProblem[] = []
  using.forEach((a, i) => {
    for (const b of using.slice(i + 1)) {
      if (!together(a, b)) continue
      const owned = new Set(b.lighthouse!.owns)
      for (const key of a.lighthouse!.owns.filter((key) => owned.has(key))) {
        problems.push({ key, owners: [named(a), named(b)].sort(byVersion) as [LighthouseVersion, LighthouseVersion] })
      }
    }
  })

  // An owner sets its slice: a slice owned is created, init or not
  const created = new Set(using.flatMap((version) => [...version.lighthouse!.creates, ...version.lighthouse!.owns]))
  const emitted = new Set(using.flatMap((version) => version.lighthouse!.emits))
  const dynamic = using.filter((version) => version.lighthouse!.dynamic).map(named)
  const warnings: LighthouseWarning[] = []
  if (dynamic.length === 0) {
    for (const version of using) {
      for (const key of version.lighthouse!.reads) {
        if (!created.has(key)) warnings.push({ kind: 'not-created', key, ...named(version) })
      }
      for (const name of version.lighthouse!.listens) {
        if (!emitted.has(name)) warnings.push({ kind: 'not-emitted', key: name, ...named(version) })
      }
    }
  }

  const slices = new Set(
    using.flatMap(({ lighthouse }) => [...lighthouse!.creates, ...lighthouse!.reads, ...lighthouse!.owns]),
  )
  const events = new Set(using.flatMap(({ lighthouse }) => [...lighthouse!.emits, ...lighthouse!.listens]))
  return {
    apps: using.map(named),
    slices: slices.size,
    events: events.size,
    problems: problems.sort((a, b) => a.key.localeCompare(b.key) || byVersion(a.owners[0], b.owners[0])),
    warnings: warnings.sort((a, b) => a.kind.localeCompare(b.kind) || a.key.localeCompare(b.key) || byVersion(a, b)),
    dynamic,
  }
}

/** With the Lighthouse section: not ok when a slice has two owners */
export const withLighthouse = (report: CheckReport, lighthouse: LighthouseReport | null): CheckReport =>
  lighthouse ? { ...report, ok: report.ok && lighthouse.problems.length === 0, lighthouse } : report

const versionOf = ({ app, version, origin }: LighthouseVersion) => versionName(app, version, origin)

/** `sail check`: a slice two apps own */
export const LIGHTHOUSE_OWNERS = ({ key, owners: [a, b] }: LighthouseOwnerProblem) =>
  `${versionOf(a)} and ${versionOf(b)} both own the Lighthouse slice "${key}": on a page with both, the second claim is refused, and its app's writes with it`

/** `sail check`: a slice read that no app creates, an event listened to that no app emits */
export const LIGHTHOUSE_WARNING = (warning: LighthouseWarning) =>
  warning.kind === 'not-created'
    ? `${versionOf(warning)} reads the Lighthouse slice "${warning.key}", which no app creates (fine if the host page creates it)`
    : `${versionOf(warning)} listens to the Lighthouse event "${warning.key}", which no app emits (fine if the host page emits it)`

/** `sail build`: an app it built owns a slice another app of the dir owns too */
export const OWNED_TOO = (key: string, other: LighthouseVersion) =>
  `owns the Lighthouse slice "${key}", which ${versionOf(other)} owns too: on a page with both, the second claim is refused (sail check)`

/**
 * `sail build`'s `lighthouse-owner` warnings, one per problem the apps built now take part in: the first owner (by
 * name) that was built and is live
 */
export const ownerWarnings = (lighthouse: LighthouseReport | null, built: ReadonlySet<string>) => {
  const warnings: { app: string; warning: BuildWarning }[] = []
  for (const { key, owners } of lighthouse?.problems ?? []) {
    const index = owners.findIndex((owner) => built.has(owner.app) && owner.version === 'live')
    if (index === -1) continue
    warnings.push({
      app: owners[index].app,
      warning: { code: 'lighthouse-owner', message: OWNED_TOO(key, owners[1 - index]) },
    })
  }
  return warnings
}
