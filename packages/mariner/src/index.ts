export * from './setup'
export * from './config'
export * from './navigator'
/** The shape of `sail build --json` (types only) */
export type {
  AppBuildReport,
  AppReleaseReport,
  BuildReport,
  BuildWarning,
  BuildWarningCode,
  EntryReport,
  ImportMapReport,
  LinkReport,
  ReleasesReport,
  SharedBuildReport,
  SharedPackageReport,
  SourcedWarning,
  TypesReport,
} from './server/build/events'
export type { LinkMode } from './server/link/types'
/** Releases: `_releases/` in a dist dir, `sail releases --json` (index + `missing`), `sail link --prune --json` */
export type { AppReleases, CanaryConfig, ReleaseIndex, ReleaseRecord, ReleaseSummary } from './server/releases/types'
export type { KeptReason, PruneReport } from './server/releases/prune'
/** The shape of `sail doctor --json` (types only) */
export type { DoctorCheck, DoctorGroup, DoctorReport, DoctorStatus } from './cli/doctor/types'
/**
 * The shape of `sail check --json` (with `--types`), and the `imports` and `types` a `mariner-manifest.json`
 * records (types only)
 */
export type { CheckOrigin, CheckReport, ImportProblem } from './server/check/compare'
export type { TypeCheckReport, TypeProblem, TypeSkip } from './server/check/types'
export type { NavigatorImports } from './server/check/imports'
export type { AppTypes } from './server/build/manifest'
