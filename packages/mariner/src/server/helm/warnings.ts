import type { BuildWarning } from '../build/events'
import type { AppManifest } from '../build/manifest'
import type { HelmIssue, HelmTable } from './types'

// `sail build`'s warnings about an app's routes, from what its manifest records (no Node)

/** What happens to a route a pattern cannot say, as the histories warn it at run time */
const outcome = (issue: HelmIssue) =>
  issue.outcome === 'skipped' ? 'not registered, its URLs load the page' : 'registered with a pattern that matches more'

const patternWarning = (table: HelmTable, issue: HelmIssue): BuildWarning => ({
  code: 'helm-pattern',
  message: `${table.file}: the ${table.kind} route ${issue.path}${issue.name ? ` (${issue.name})` : ''} ${issue.problem}: ${outcome(issue)}`,
})

/**
 * An app's route warnings: `helm-table` for what the build could not read of its routes (a computed list, routes
 * added at run time, a module it did not reach: no `MarinerRoutes` or link checks for them, its history registers
 * them at run time), `helm-pattern` for a route a Helm pattern cannot say (skipped or loosened)
 */
export const routeWarnings = (manifest: Pick<AppManifest, 'helm'> | null | undefined): BuildWarning[] => [
  ...(manifest?.helm?.unread ?? []).map(({ file, message }): BuildWarning => ({
    code: 'helm-table',
    message: `${file}: ${message}`,
  })),
  ...(manifest?.helm?.tables ?? []).flatMap((table) =>
    (table.issues ?? []).map((issue) => patternWarning(table, issue)),
  ),
]
