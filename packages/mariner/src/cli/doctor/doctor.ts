import { program } from 'commander'
import path from 'node:path'
import { commandEnv } from '../commands/options'
import { readChoices } from '../prompt/choices'
import type { SelectionFlags } from '../prompt/selection'
import type { Workspace } from '../../setup/workspace'
import { workspaceConfig } from '../settings'
import { onExit } from '../steps/exit'
import { isInteractive, writeStdout } from '../ui'
import { cliPackage } from '../version'
import { DOCTOR_GROUPS, type DoctorContext, type DoctorSettings } from './checks'
import { createDoctorPrinter } from './printer'
import { settingsInUse } from './settings'
import type { DoctorCheck, DoctorGroup, DoctorReport, DoctorStatus } from './types'
import { readDoctorWorkspace } from './workspace'

/** `sail doctor`'s options, as commander parses them */
export type DoctorOptions = {
  port: number
  hostname: string
  dist: string
  rootBase: string
  json?: true
}

export type DoctorHooks = {
  start?: (group: DoctorGroup) => void
  end?: (group: DoctorGroup, checks: DoctorCheck[]) => void
}

/** The report of a list of checks: the totals, and `ok` unless one failed */
export const doctorReport = (cwd: string, checks: DoctorCheck[]): DoctorReport => {
  const totals: Record<DoctorStatus, number> = { ok: 0, warn: 0, fail: 0, skip: 0 }
  for (const check of checks) totals[check.status]++
  return { version: 1, ok: totals.fail === 0, cwd, totals, checks }
}

/**
 * Runs every check, group by group (the workspace is read first: each app's mariner.config loaded as
 * `sail dev` loads it). Nothing starts a server or builds; the dev ports are only probed.
 */
export const runDoctor = async (
  cwd: string,
  settings: DoctorSettings,
  hooks: DoctorHooks = {},
): Promise<DoctorReport> => {
  const checks: DoctorCheck[] = []
  let context: DoctorContext | undefined
  for (const [group, run] of DOCTOR_GROUPS) {
    hooks.start?.(group)
    // Under the first group's spinner
    context ??= { ...settings, ...(await readDoctorWorkspace(cwd, commandEnv('dev'))) }
    const results = await run(context)
    checks.push(...results)
    hooks.end?.(group, results)
  }
  return doctorReport(cwd, checks)
}

/** The selection `sail dev` remembered (prompts, the guided flow), as flags; undefined when there is none */
export const rememberedDevSelection = (cwd: string): SelectionFlags | undefined => {
  const values = readChoices(cwd).commands.dev
  if (!values) return undefined
  const flags: SelectionFlags = {
    ...(typeof values.fleet === 'string' && { fleet: values.fleet }),
    ...(values.all === true && { all: true as const }),
    ...(Array.isArray(values.navigator) && {
      navigator: values.navigator.filter((name): name is string => typeof name === 'string'),
    }),
  }
  return flags.fleet || flags.all || flags.navigator?.length ? flags : undefined
}

/** `--json`: the report as one JSON document on stdout, with a newline */
export const doctorJson = (report: DoctorReport) => `${JSON.stringify(report, null, 2)}\n`

/** `sail doctor` */
export const doctor = async (options: DoctorOptions) => {
  const cwd = process.cwd()
  // A live checklist in a terminal; plain lines otherwise, on stderr with --json (stdout is the report's)
  const printer = createDoctorPrinter({
    live: !options.json && isInteractive(),
    stdout: options.json ? process.stderr : process.stdout,
  })
  const stopOnExit = onExit(() => printer.stop())
  const workspace: Pick<Workspace, 'config'> = (await workspaceConfig()) ?? {}
  let report: DoctorReport
  try {
    report = await runDoctor(
      cwd,
      {
        node: process.versions.node,
        cli: cliPackage(),
        port: options.port,
        hostname: options.hostname,
        distRoot: path.resolve(cwd, options.dist, options.rootBase),
        rootBase: options.rootBase,
        now: Date.now(),
        devSelection: rememberedDevSelection(cwd),
        cacheStore: process.env.SAIL_CACHE_STORE ?? workspace.config?.serve?.cacheStore,
        settings: settingsInUse(program.commands, workspace),
        marinerRoot: cliPackage().root,
      },
      printer,
    )
  } catch (error) {
    printer.stop()
    throw error
  } finally {
    stopOnExit()
  }
  printer.finish(report)
  if (options.json) writeStdout(doctorJson(report))
  process.exitCode = report.ok ? 0 : 1
}
