import type { BuildWarning } from '../build/events'
import type { HelmUsage } from '../helm/types'
import type { LighthouseUsage } from '../lighthouse/usage'
import { ALL_NAMES, type NavigatorImports } from './imports'
import type { HelmReport } from './helm'
import type { LighthouseReport } from './lighthouse'
import type { TypeCheckReport, TypeProblem, VersionTypes } from './types'

/**
 * `sail check` and `sail build`'s `breaking-export` warning: what each app imports from other apps'
 * navigators (`imports` in `mariner-manifest.json`) against what those export (`exports`). An app counts
 * with every version a page may run: the live one and its canary (and with `--all-releases` every release
 * the dir keeps, which an override may run)
 */

/** Where a version comes from: the dist dir being checked, or what is deployed (`--against`) */
export type CheckOrigin = 'dist' | 'deployed'

/** One version of an app a page may load */
export type AppVersion = {
  app: string
  /** Which one: `live`, `canary {id}`, or `release {id}` (a release only an override runs: `--all-releases`) */
  version: string
  origin: CheckOrigin
  exports: string[]
  /** Absent: the manifest is of a build before Mariner recorded imports */
  imports?: NavigatorImports
  /** Its declarations and what it was built against (`sail build --types`), when the check reads types */
  types?: VersionTypes
  /** What it does with Lighthouse (the manifest's `lighthouse`); absent: nothing */
  lighthouse?: LighthouseUsage
  /** The routes it declares and links to by name (the manifest's `helm`); absent: none the build saw */
  helm?: HelmUsage
}

/** A release only an override runs (`--all-releases`): never compared with another such release */
export const isReleaseVersion = (version: string) => version.startsWith('release ')

/**
 * Two versions of different apps a page may run together, as `compareImports` pairs them: not two deployed ones
 * (how things are, not what deploying the dist dir changes), not two releases only an override runs
 */
export const together = (a: AppVersion, b: AppVersion) =>
  a.app !== b.app &&
  !(a.origin === 'deployed' && b.origin === 'deployed') &&
  !(isReleaseVersion(a.version) && isReleaseVersion(b.version))

/** An app importing names another app's version does not export */
export type ImportProblem = {
  consumer: string
  consumerVersion: string
  consumerOrigin: CheckOrigin
  provider: string
  providerVersion: string
  providerOrigin: CheckOrigin
  /** The names it imports that the provider does not export */
  missing: string[]
}

export type CheckReport = {
  version: 1
  /** No problem: every import is exported */
  ok: boolean
  /** The apps (and versions) compared */
  apps: { app: string; version: string; origin: CheckOrigin }[]
  /** Consumer and provider versions compared */
  checked: number
  problems: ImportProblem[]
  /** Apps imported that no version here has (a dist dir of some apps: `--against` brings the others) */
  unknown: { consumer: string; version: string; provider: string }[]
  /** Versions whose manifest records no imports (a build before Mariner recorded them): not checked as importers */
  unrecorded: { app: string; version: string; origin: CheckOrigin }[]
  /** `--types`: the names imported whose types changed (each a problem too: `ok` is false) */
  types?: TypeCheckReport
  /**
   * What the apps do with Lighthouse (`lighthouse.ts`): definers that list different owners or define outside them,
   * a beacon owned by apps none of which defines it, an action or task called that no definer has are problems (`ok`
   * is false); a beacon read that no app defines, an event no app emits, definers' different actions or tasks
   * warnings. Absent: no version uses Lighthouse
   */
  lighthouse?: LighthouseReport
  /**
   * What the apps declare of routes and query keys and link to by name (`helm.ts`): two apps' patterns matching the
   * same URLs, two apps owning one query key, a link to a route a version of its app does not have, without a param its
   * pattern requires or built when a param held something else are problems (`ok` is false); routes that only overlap, a link to a route an app may register at run time, a param no pattern has,
   * warnings. Absent: no version routes
   */
  helm?: HelmReport
}

/**
 * The versions a page may load once the dist dir is deployed over what is: each app of the dist dir, and the
 * deployed apps it does not have
 */
export const deployedOver = (dist: AppVersion[], deployed: AppVersion[]) => {
  const inDist = new Set(dist.map((version) => version.app))
  return [...dist, ...deployed.filter((version) => !inDist.has(version.app))]
}

/**
 * Compares every version's imports with every version of the apps it imports from. A pair of two deployed
 * versions is not compared: it is how things are, not what deploying the dist dir changes; nor a pair of two
 * releases only an override runs (an override runs one app's release with the others as they are served)
 */
export const compareImports = (versions: AppVersion[]): CheckReport => {
  const byApp = new Map<string, AppVersion[]>()
  for (const version of versions) byApp.set(version.app, [...(byApp.get(version.app) ?? []), version])

  const problems: ImportProblem[] = []
  const unknown: CheckReport['unknown'] = []
  const unrecorded: CheckReport['unrecorded'] = []
  let checked = 0
  for (const consumer of versions) {
    if (!consumer.imports) {
      unrecorded.push({ app: consumer.app, version: consumer.version, origin: consumer.origin })
      continue
    }
    for (const [provider, names] of Object.entries(consumer.imports)) {
      const providers = byApp.get(provider)
      if (!providers) {
        if (consumer.origin === 'dist') unknown.push({ consumer: consumer.app, version: consumer.version, provider })
        continue
      }
      for (const target of providers) {
        if (consumer.origin === 'deployed' && target.origin === 'deployed') continue
        if (isReleaseVersion(consumer.version) && isReleaseVersion(target.version)) continue
        checked++
        const exported = new Set(target.exports)
        const missing = names.filter((name) => name !== ALL_NAMES && !exported.has(name))
        if (missing.length === 0) continue
        problems.push({
          consumer: consumer.app,
          consumerVersion: consumer.version,
          consumerOrigin: consumer.origin,
          provider,
          providerVersion: target.version,
          providerOrigin: target.origin,
          missing,
        })
      }
    }
  }
  return {
    version: 1,
    ok: problems.length === 0,
    apps: versions.map(({ app, version, origin }) => ({ app, version, origin })),
    checked,
    problems,
    unknown,
    unrecorded,
  }
}

/** With the types compared (`sail check --types`): not ok when a type changed */
export const withTypes = (report: CheckReport, types: TypeCheckReport): CheckReport => ({
  ...report,
  ok: report.ok && types.problems.length === 0,
  types,
})

/** `app1`, or `app1 (canary pr-12)`, `app1 (release pr-12)`, `app1 (deployed)` */
export const versionName = (app: string, version: string, origin: CheckOrigin) => {
  const marks = [version !== 'live' && version, origin === 'deployed' && 'deployed'].filter(Boolean)
  return marks.length > 0 ? `${app} (${marks.join(', ')})` : app
}

/** `sail build`: an app it built no longer exports what another app of the dir imports (the builder's warning) */
export const BREAKING_EXPORT = (problem: ImportProblem) =>
  `no longer exports ${problem.missing.join(', ')}, which ${versionName(problem.consumer, problem.consumerVersion, problem.consumerOrigin)} imports (sail check)`

/** `sail build`: an app it built imports what another app of the dir does not export (the importer's warning) */
export const MISSING_EXPORT = (problem: ImportProblem) =>
  `imports ${problem.missing.join(', ')} from navigator:${problem.provider}, which ${versionName(problem.provider, problem.providerVersion, problem.providerOrigin)} does not export (sail check)`

/** `sail build --types`: an app it built changed the type of a name another app imports (the provider's warning) */
export const BREAKING_TYPE = (problem: TypeProblem) =>
  `changed the ${problem.props ? 'props of navigator' : problem.methods ? `parameters of ${problem.name}'s methods` : `type of ${problem.name}`}, which ${versionName(problem.consumer, problem.consumerVersion, problem.consumerOrigin)} imports (sail check --types): ${firstLine(problem.message)}`

/** `sail build --types`: an app it built was built against another type of a name it imports (the importer's warning) */
export const IMPORTED_TYPE = (problem: TypeProblem) =>
  `imports ${problem.name} from navigator:${problem.provider}${problem.props ? ' (its props)' : problem.methods ? " (its methods' parameters)" : ''}, whose type in ${versionName(problem.provider, problem.providerVersion, problem.providerOrigin)} is another (sail check --types): ${firstLine(problem.message)}`

/**
 * `sail build --types`: an app it built declares a Lighthouse beacon or event with another type than another app
 * (`other`, its version) does
 */
export const LIGHTHOUSE_TYPE = (problem: TypeProblem, other: 'consumer' | 'provider') =>
  `declares ${problem.lighthouse}'s "${problem.name}" with another type than ${
    other === 'provider'
      ? versionName(problem.provider, problem.providerVersion, problem.providerOrigin)
      : versionName(problem.consumer, problem.consumerVersion, problem.consumerOrigin)
  } does (sail check --types): ${firstLine(problem.message)}`

const firstLine = (message: string) => message.split('\n')[0]

/**
 * `sail build --types`'s `breaking-type` warnings, as `exportWarnings`: the provider's when it was built,
 * else the importer's (a Lighthouse key two apps type differently: the first of them that was built)
 */
export const typeWarnings = (types: TypeCheckReport, built: ReadonlySet<string>) => {
  const warnings: { app: string; warning: BuildWarning }[] = []
  for (const problem of types.problems) {
    if (problem.lighthouse) {
      if (built.has(problem.consumer) && problem.consumerVersion === 'live') {
        warnings.push({
          app: problem.consumer,
          warning: { code: 'breaking-type', message: LIGHTHOUSE_TYPE(problem, 'provider') },
        })
      } else if (built.has(problem.provider) && problem.providerVersion === 'live') {
        warnings.push({
          app: problem.provider,
          warning: { code: 'breaking-type', message: LIGHTHOUSE_TYPE(problem, 'consumer') },
        })
      }
      continue
    }
    if (built.has(problem.provider) && problem.providerVersion === 'live') {
      warnings.push({ app: problem.provider, warning: { code: 'breaking-type', message: BREAKING_TYPE(problem) } })
    } else if (built.has(problem.consumer) && problem.consumerVersion === 'live') {
      warnings.push({ app: problem.consumer, warning: { code: 'breaking-type', message: IMPORTED_TYPE(problem) } })
    }
  }
  return warnings
}

/**
 * `sail build`'s `breaking-export` warnings: the problems of the dir an app built now takes part in, the
 * provider's when it was built (it dropped the names), else the importer's
 */
export const exportWarnings = (report: CheckReport, built: ReadonlySet<string>) => {
  const warnings: { app: string; warning: BuildWarning }[] = []
  for (const problem of report.problems) {
    if (built.has(problem.provider) && problem.providerVersion === 'live') {
      warnings.push({ app: problem.provider, warning: { code: 'breaking-export', message: BREAKING_EXPORT(problem) } })
    } else if (built.has(problem.consumer) && problem.consumerVersion === 'live') {
      warnings.push({ app: problem.consumer, warning: { code: 'breaking-export', message: MISSING_EXPORT(problem) } })
    }
  }
  return warnings
}
