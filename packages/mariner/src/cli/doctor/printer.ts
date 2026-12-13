import { S_BAR, S_BAR_END, S_STEP_SUBMIT, unicodeOr } from '@clack/prompts'
import { DOCTOR_DONE, FIX, GROUP_TITLES, STATUS_WORDS } from '../messages/doctor'
import { SYMBOLS } from '../progress/format'
import { createTaskList, type TaskList, type TaskListOutput } from '../progress/task-list'
import { style } from '../ui'
import type { DoctorCheck, DoctorGroup, DoctorReport } from './types'

/** Prints the checklist as the checks run: a live list in a terminal, plain lines otherwise */
export type DoctorPrinter = {
  /** A group's checks start */
  start: (group: DoctorGroup) => void
  /** A group's checks are done */
  end: (group: DoctorGroup, checks: DoctorCheck[]) => void
  /** The summary; it also stops the live list */
  finish: (report: DoctorReport) => void
  /** Stops the live list without a summary (Ctrl+C, a crash) */
  stop: () => void
}

export type DoctorPrinterOptions = {
  /** A live list (an interactive terminal), or plain lines */
  live: boolean
  /** The checklist and the summary; stdout, or stderr with --json */
  stdout?: TaskListOutput
  /** Plain output: the summary when a check failed */
  stderr?: NodeJS.WritableStream
  /** The live list (tests pass their own) */
  list?: TaskList
}

const SKIP = unicodeOr('–', '-')

const TITLE_COLORS = { warn: 'yellow', fail: 'red', skip: 'dim' } as const

/**
 * The checks of a group as printed: a skipped check saying what one before it in the group said already
 * (both shared checks with no app sharing a package, the build's checks without a build) is left out. The
 * report (`--json`) keeps every check
 */
export const printedChecks = (checks: DoctorCheck[]): DoctorCheck[] => {
  const skipped = new Set<string>()
  return checks.filter((check) => {
    if (check.status !== 'skip' || check.fix) return true
    if (skipped.has(check.title)) return false
    skipped.add(check.title)
    return true
  })
}

/** A problem's details, and the settings in effect: what the list is for */
const printedDetails = ({ id, status, details }: DoctorCheck) =>
  status === 'warn' || status === 'fail' || id === 'settings' ? details : []

/**
 * In a terminal: `◇  Environment` per group, then a line per check (✔ ▲ ✖ –), a problem's details and its
 * fix under it, the running group with a spinner, and `└  No problems · 1 warning`.
 */
const liveDoctorPrinter = (options: DoctorPrinterOptions): DoctorPrinter => {
  const output = options.stdout ?? process.stdout
  const list = options.list ?? createTaskList({ output })
  const s = (format: Parameters<typeof style>[0], text: string) => style(format, text, output)
  const bar = s('gray', S_BAR)
  const symbol = (check: DoctorCheck) =>
    ({
      ok: s('green', SYMBOLS.ok),
      warn: s('yellow', SYMBOLS.warn),
      fail: s('red', SYMBOLS.fail),
      skip: s('dim', SKIP),
    })[check.status]
  const lines = (check: DoctorCheck) => {
    const title = check.status === 'ok' ? check.title : s(TITLE_COLORS[check.status], check.title)
    return [
      `${bar}  ${symbol(check)} ${title}`,
      ...printedDetails(check).map((detail) => `${bar}      ${detail}`),
      ...(check.fix ? [`${bar}      ${s('dim', FIX(check.fix))}`] : []),
    ]
  }

  return {
    start: (group) => list.start(group, GROUP_TITLES[group]),
    end: (group, checks) => {
      const failed = checks.some((check) => check.status === 'fail')
      const warned = checks.some((check) => check.status === 'warn')
      const mark = s(failed ? 'red' : warned ? 'yellow' : 'green', S_STEP_SUBMIT)
      list.end(group, [`${bar}`, `${mark}  ${GROUP_TITLES[group]}`, ...printedChecks(checks).flatMap(lines)].join('\n'))
    },
    finish: (report) => {
      list.stop()
      const summary = DOCTOR_DONE(report.totals)
      output.write(`${bar}\n${s('gray', S_BAR_END)}  ${report.ok ? summary : s('red', summary)}\n\n`)
    },
    stop: () => list.stop(),
  }
}

/** Without a terminal (CI, a pipe, --json): `Environment`, then `  ok    Node 26.14.0 …` per check, in order */
const plainDoctorPrinter = (options: DoctorPrinterOptions): DoctorPrinter => {
  const out = options.stdout ?? process.stdout
  const err = options.stderr ?? process.stderr
  return {
    start: () => {},
    end: (group, checks) => {
      const lines = [GROUP_TITLES[group]]
      for (const check of printedChecks(checks)) {
        lines.push(`  ${STATUS_WORDS[check.status].padEnd(4)}  ${check.title}`)
        lines.push(...printedDetails(check).map((detail) => `        ${detail}`))
        if (check.fix) lines.push(`        ${FIX(check.fix)}`)
      }
      out.write(`${lines.join('\n')}\n`)
    },
    finish: (report) => (report.ok ? out : err).write(`${DOCTOR_DONE(report.totals)}\n`),
    stop: () => {},
  }
}

export const createDoctorPrinter = (options: DoctorPrinterOptions): DoctorPrinter =>
  options.live ? liveDoctorPrinter(options) : plainDoctorPrinter(options)
