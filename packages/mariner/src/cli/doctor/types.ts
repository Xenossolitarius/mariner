/*
 * The shape of `sail doctor --json` (exported type-only from mariner-fe). No imports: the library's
 * declarations include this file as it is.
 */

/** `ok` ✓, `warn` ▲ (works, but probably not as meant), `fail` ✖ (breaks a command), `skip` – (nothing to check) */
export type DoctorStatus = 'ok' | 'warn' | 'fail' | 'skip'

/** The groups, in the order they are checked and printed */
export type DoctorGroup = 'environment' | 'workspace' | 'shared' | 'dev' | 'types' | 'build'

export type DoctorCheck = {
  /** Stable name of the check: `node`, `fleet-config`, `shared-ranges`, … */
  id: string
  group: DoctorGroup
  status: DoctorStatus
  /** One line: what was found */
  title: string
  /** The problems one by one (an app each), or more about what was found */
  details: string[]
  /** What to do about a `warn` or `fail` */
  fix?: string
}

export type DoctorReport = {
  /** The shape's version */
  version: 1
  /** No check failed (warnings are fine): the exit code is 0 */
  ok: boolean
  /** The workspace checked */
  cwd: string
  totals: Record<DoctorStatus, number>
  checks: DoctorCheck[]
}
