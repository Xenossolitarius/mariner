import { S_BAR, S_BAR_END, S_STEP_SUBMIT } from '@clack/prompts'
import { stripVTControlCharacters } from 'node:util'
import {
  type AppBuildReport,
  type BuildEvent,
  type BuildEventListener,
  type BuildReport,
  type BuildWarning,
  type LinkReport,
  SHARED_TASK,
  type SharedBuildReport,
  type SourcedWarning,
} from '../../server/build/events'
import {
  BUILD_DONE,
  BUILD_FAILED,
  BUILDING,
  FAILED_IN,
  IMPORT_MAP_AT,
  IMPORT_MAP_ENTRIES,
  IMPORT_MAP_FAILED,
  IMPORT_MAP_SKIPPED,
  LINK_FAILED,
  LINK_PINNED,
  LINK_PINNED_IN,
  LINK_UNPINNED,
  SHARED_BUILD_FAILED,
  SHARED_BUILDING,
  SHARED_BUILT_PACKAGES,
  SHARED_BUILT_VERSIONS,
  SHARED_SKIPPED,
  SHARED_SKIPPED_LINKED,
  WAITING,
} from '../messages'
import { style } from '../ui'
import { formatBytes, formatDuration, SYMBOLS } from './format'
import { createTaskList, type TaskList, type TaskListOutput } from './task-list'

export { SYMBOLS } from './format'

/** Prints a build's progress: a live task list in a terminal, plain lines otherwise */
export type BuildPrinter = {
  event: BuildEventListener
  /** The summary; it also stops the live list */
  finish: (report: BuildReport) => void
  /** Stops the live list without a summary (Ctrl+C, a crash) */
  stop: () => void
}

export type BuildPrinterOptions = {
  /** A live task list (an interactive terminal), or plain lines */
  live: boolean
  /** Rows and the summary; stdout, or stderr with --json */
  stdout?: TaskListOutput
  /** Plain lines: warnings, failures and their output */
  stderr?: NodeJS.WritableStream
  /** The live list (tests pass their own) */
  list?: TaskList
}

const SIZE_WIDTH = 8

/** `  6.54 kB  gz  3.07 kB`: the entry and its gzip size, right-aligned; blank without an entry */
export const sizeColumns = (app: AppBuildReport) =>
  app.entry
    ? `${formatBytes(app.entry.bytes).padStart(SIZE_WIDTH)}  gz ${formatBytes(app.entry.gzip).padStart(SIZE_WIDTH)}`
    : ''.padEnd(SIZE_WIDTH * 2 + 5)

/** An app's row after its name: sizes, time, the shared fleet it was built with */
export const appColumns = (app: AppBuildReport) =>
  app.status === 'failed'
    ? FAILED_IN(app.ms)
    : `${sizeColumns(app)}  ${formatDuration(app.ms).padStart(7)}${app.fleet ? `  ${app.fleet}` : ''}`

/**
 * A text's lines (an error's code frame, a multi-line warning), without colors: the first after `first`,
 * the others indented as deep (`rest`, default: as many spaces as `first` is wide)
 */
const indented = (text: string, first: string, rest = ' '.repeat(stripVTControlCharacters(first).length)) =>
  stripVTControlCharacters(text)
    .replace(/\s+$/, '')
    .split('\n')
    .map((line, i) => `${i === 0 ? first : rest}${line}`)

/** The lines a task printed, kept for when it fails */
const createOutputs = () => {
  const outputs = new Map<string, string[]>()
  return {
    start: (task: string) => outputs.set(task, []),
    add: (task: string, message: string) => outputs.get(task)?.push(...stripVTControlCharacters(message).split('\n')),
    take: (task: string) => {
      const lines = outputs.get(task) ?? []
      outputs.delete(task)
      return lines.filter((line) => line.trim())
    },
  }
}

/**
 * In a terminal: the task list. `◇  Building 8 apps on 4 threads`, a row per app as it ends (✔ built,
 * ▲ with warnings, ✖ failed with its output kept), the running builds live with their last lines,
 * `◇  _shared: …   linked: …` (`import map: …` with --import-map), then `└  Done in …`.
 */
const liveBuildPrinter = (options: BuildPrinterOptions): BuildPrinter => {
  const output = options.stdout ?? process.stdout
  const list = options.list ?? createTaskList({ output })
  const s = (format: Parameters<typeof style>[0], text: string) => style(format, text, output)
  const bar = s('gray', S_BAR)
  const outputs = createOutputs()
  let nameWidth = 0
  let waiting: string[] = []
  let shared: SharedBuildReport | undefined
  let sharedWarnings: SourcedWarning[] = []
  let link: LinkReport | undefined

  const footer = () => list.footer(waiting.length > 0 ? WAITING(waiting) : undefined)
  /** Warnings under a row (`│      message`), or on their own (`│  ▲ source: message`) */
  const warningLines = (warnings: BuildWarning[], source?: string) =>
    warnings.flatMap((warning) =>
      source === undefined
        ? indented(warning.message, '      ').map((line) => `${bar}${s('yellow', line)}`)
        : indented(warning.message, `  ${SYMBOLS.warn} ${source}: `, '      ').map(
            (line) => `${bar}${s('yellow', line)}`,
          ),
    )
  const failureLines = (lines: string[], error: string) => [
    ...lines.map((line) => `${bar}      ${s('dim', line)}`),
    ...indented(error, '      ').map((line) => `${bar}${s('red', line)}`),
  ]

  const appRow = (app: AppBuildReport) => {
    const name = app.name.padEnd(nameWidth)
    if (app.status === 'failed')
      return `${bar}  ${s('red', SYMBOLS.fail)} ${s('bold', name)}  ${s('red', appColumns(app))}`
    const symbol = app.warnings.length > 0 ? s('yellow', SYMBOLS.warn) : s('green', SYMBOLS.ok)
    const fleet = app.fleet ? `  ${s('dim', app.fleet)}` : ''
    return `${bar}  ${symbol} ${s('bold', name)}  ${sizeColumns(app)}  ${s('dim', formatDuration(app.ms).padStart(7))}${fleet}`
  }

  const event = (event: BuildEvent) => {
    switch (event.type) {
      case 'start':
        nameWidth = Math.max(0, ...event.apps.map((app) => app.name.length))
        waiting = event.apps.map((app) => app.name)
        list.print(`${bar}\n${s('green', S_STEP_SUBMIT)}  ${BUILDING(event.apps.length, event.threads)}`)
        footer()
        return
      case 'task-start': {
        waiting = waiting.filter((app) => !event.apps.includes(app))
        outputs.start(event.task)
        const title = event.fleet
          ? `${s('bold', event.fleet)}  ${s('dim', event.apps.join(' · '))}`
          : s('bold', event.task.padEnd(nameWidth))
        list.start(event.task, title)
        footer()
        return
      }
      case 'log':
        outputs.add(event.task, event.message)
        if (event.task === '') list.print(`${bar}  ${stripVTControlCharacters(event.message)}`)
        else list.log(event.task, event.message)
        return
      case 'task-end': {
        const kept = outputs.take(event.task)
        const lines = event.apps.flatMap((app) => [appRow(app), ...warningLines(app.warnings)])
        for (const warning of event.warnings) lines.push(...warningLines([warning], warning.source))
        if (event.error !== undefined) lines.push(...failureLines(kept, event.error))
        list.end(event.task, lines.join('\n'))
        return
      }
      case 'shared-start':
        outputs.start(SHARED_TASK)
        list.start(SHARED_TASK, SHARED_BUILDING)
        return
      case 'shared-end': {
        const kept = outputs.take(SHARED_TASK)
        shared = event.shared
        sharedWarnings = event.warnings
        if (event.shared.status === 'failed') {
          const lines = [
            `${s('red', SYMBOLS.fail)}  ${s('red', SHARED_BUILD_FAILED(event.shared.error ?? ''))}`,
            ...kept.map((line) => `${bar}      ${s('dim', line)}`),
          ]
          list.end(SHARED_TASK, lines.join('\n'))
        } else {
          list.end(SHARED_TASK)
        }
        return
      }
      case 'link': {
        link = event.link
        const lines: string[] = []
        const failure = `${s('red', SYMBOLS.fail)}  ${s('red', LINK_FAILED(event.link.error ?? ''))}`
        if (event.link.mode === 'pointer') {
          // The import map's line follows; a failure cannot wait for it
          if (event.link.status === 'failed') list.print(failure)
          return
        }
        if (shared?.status === 'skipped')
          lines.push(`${s('yellow', SYMBOLS.warn)}  ${s('yellow', SHARED_SKIPPED_LINKED)}`)
        const pinned = LINK_PINNED(event.link.pinned, event.link.relinked)
        if (event.link.status === 'failed') lines.push(failure)
        else if (shared?.status === 'built')
          lines.push(`${s('green', S_STEP_SUBMIT)}  ${SHARED_BUILT_PACKAGES(shared.packages)}   ${pinned}`)
        else lines.push(`${s('green', S_STEP_SUBMIT)}  ${pinned}`)
        for (const warning of sharedWarnings) lines.push(...warningLines([warning], warning.source))
        for (const { app, warning } of event.warnings) lines.push(...warningLines([warning], app))
        list.print(lines.join('\n'))
        return
      }
      case 'import-map': {
        const lines: string[] = []
        if (shared?.status === 'skipped') lines.push(`${s('yellow', SYMBOLS.warn)}  ${s('yellow', SHARED_SKIPPED)}`)
        else if (event.importMap.status === 'skipped')
          lines.push(`${s('dim', S_STEP_SUBMIT)}  ${s('dim', IMPORT_MAP_SKIPPED)}`)
        else if (event.importMap.status === 'failed') {
          lines.push(`${s('red', SYMBOLS.fail)}  ${s('red', IMPORT_MAP_FAILED(event.importMap.error ?? ''))}`)
        } else {
          lines.push(
            `${s('green', S_STEP_SUBMIT)}  ${SHARED_BUILT_PACKAGES(shared?.packages ?? [])}   ${IMPORT_MAP_ENTRIES(event.importMap.entries)}`,
          )
        }
        if (link?.status === 'linked' && link.relinked > 0) {
          lines.push(`${bar}  ${s('dim', LINK_UNPINNED(link.relinked))}`)
        }
        for (const warning of sharedWarnings) lines.push(...warningLines([warning], warning.source))
        for (const { app, warning } of event.warnings) lines.push(...warningLines([warning], app))
        list.print(lines.join('\n'))
        return
      }
    }
  }

  return {
    event,
    finish: (report) => {
      list.stop()
      const { failed, apps, warnings } = report.totals
      const summary = report.ok
        ? BUILD_DONE(report.ms, warnings)
        : s('red', BUILD_FAILED(failed, apps, report.ms, warnings))
      output.write(`${bar}\n${s('gray', S_BAR_END)}  ${summary}\n\n`)
    },
    stop: () => list.stop(),
  }
}

/**
 * Without a terminal (CI, a pipe, --json): plain lines in a stable order, without colors or cursor
 * movement. A row per app as it ends; a failed app's output and error, and every warning, on stderr.
 */
const plainBuildPrinter = (options: BuildPrinterOptions): BuildPrinter => {
  const out = options.stdout ?? process.stdout
  const err = options.stderr ?? process.stderr
  const say = (text: string) => out.write(`${text}\n`)
  const complain = (text: string) => err.write(`${text}\n`)
  const outputs = createOutputs()
  let nameWidth = 0
  let shared: SharedBuildReport | undefined
  let sharedWarnings: SourcedWarning[] = []
  const warn = (who: string, warning: BuildWarning) =>
    complain(indented(warning.message, `warning: ${who}: `, '  ').join('\n'))

  const event = (event: BuildEvent) => {
    switch (event.type) {
      case 'start':
        nameWidth = Math.max(0, ...event.apps.map((app) => app.name.length))
        say(BUILDING(event.apps.length, event.threads))
        return
      case 'task-start':
      case 'shared-start':
        outputs.start(event.type === 'shared-start' ? SHARED_TASK : event.task)
        return
      case 'log':
        if (event.task === '') say(stripVTControlCharacters(event.message))
        else outputs.add(event.task, event.message)
        return
      case 'task-end': {
        const kept = outputs.take(event.task)
        for (const app of event.apps) {
          say(`${app.status === 'failed' ? 'failed' : 'built '}  ${app.name.padEnd(nameWidth)}  ${appColumns(app)}`)
          for (const warning of app.warnings) warn(app.name, warning)
        }
        for (const warning of event.warnings) warn(warning.source, warning)
        if (event.error !== undefined) {
          for (const line of kept) complain(`  ${line}`)
          complain(indented(event.error, `error: ${event.task}: `, '  ').join('\n'))
        }
        return
      }
      case 'shared-end': {
        const kept = outputs.take(SHARED_TASK)
        shared = event.shared
        sharedWarnings = event.warnings
        if (event.shared.status === 'failed') {
          for (const line of kept) complain(`  ${line}`)
          complain(`error: ${SHARED_BUILD_FAILED(event.shared.error ?? '')}`)
        } else if (event.shared.status === 'built') {
          say(SHARED_BUILT_VERSIONS(event.shared.packages, event.shared.ms))
        }
        return
      }
      case 'link': {
        const { link } = event
        if (link.mode === 'pinned' && shared?.status === 'skipped') complain(`warning: ${SHARED_SKIPPED_LINKED}`)
        if (link.status === 'failed') complain(`error: ${LINK_FAILED(link.error ?? '')}`)
        else if (link.mode === 'pinned') say(LINK_PINNED_IN(link.pinned, link.relinked, link.ms))
        else if (link.relinked > 0) say(LINK_UNPINNED(link.relinked))
        if (link.mode === 'pinned') {
          for (const warning of sharedWarnings) warn(warning.source, warning)
          for (const { app, warning } of event.warnings) warn(app, warning)
        }
        return
      }
      case 'import-map':
        if (shared?.status === 'skipped') complain(`warning: ${SHARED_SKIPPED}`)
        else if (event.importMap.status === 'skipped') say(IMPORT_MAP_SKIPPED)
        else if (event.importMap.status === 'failed')
          complain(`error: ${IMPORT_MAP_FAILED(event.importMap.error ?? '')}`)
        else say(IMPORT_MAP_AT(event.importMap.path, event.importMap.entries))
        for (const warning of sharedWarnings) warn(warning.source, warning)
        for (const { app, warning } of event.warnings) warn(app, warning)
        return
    }
  }

  return {
    event,
    finish: (report) => {
      const { failed, apps, warnings } = report.totals
      if (report.ok) say(BUILD_DONE(report.ms, warnings))
      else complain(BUILD_FAILED(failed, apps, report.ms, warnings))
    },
    stop: () => {},
  }
}

export const createBuildPrinter = (options: BuildPrinterOptions): BuildPrinter =>
  options.live ? liveBuildPrinter(options) : plainBuildPrinter(options)
