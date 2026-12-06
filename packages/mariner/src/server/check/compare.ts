import type { BuildWarning } from '../build/events'
import { ALL_NAMES, type NavigatorImports } from './imports'

/**
 * `sail check` and `sail build`'s `breaking-export` warning: what each app imports from other apps'
 * navigators (`imports` in `mariner-manifest.json`) against what those export (`exports`). An app counts
 * with every version a page may run: the live one and its canary
 */

/** Where a version comes from: the dist dir being checked, or what is deployed (`--against`) */
export type CheckOrigin = 'dist' | 'deployed'

/** One version of an app a page may load */
export type AppVersion = {
  app: string
  /** Which one: `live`, or `canary {id}` */
  version: string
  origin: CheckOrigin
  exports: string[]
  /** Absent: the manifest is of a build before Mariner recorded imports */
  imports?: NavigatorImports
}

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
 * versions is not compared: it is how things are, not what deploying the dist dir changes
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

/** `app1`, or `app1 (canary pr-12)`, `app1 (deployed)` */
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
