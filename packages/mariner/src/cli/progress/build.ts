import { S_BAR, S_BAR_END, S_STEP_SUBMIT } from '@clack/prompts'
import { stripVTControlCharacters } from 'node:util'
import {
  type AppBuildReport,
  type BuildEvent,
  type BuildEventListener,
  type BuildReport,
  type BuildWarning,
  type LinkReport,
  PRERENDER_TASK,
  type PrerenderReport,
  SHARED_TASK,
  type SharedBuildReport,
  type SourcedWarning,
  TYPES_TASK,
  type TypesReport,
} from '../../server/build/events'
import {
  BUILD_DONE,
  CARGO_FROM_PAGE,
  CARGO_PER_REQUEST,
  BUILD_FAILED,
  BUILDING,
  BUILT_UNLINKED,
  BUILD_TYPES_BUILDING,
  BUILD_TYPES_FAILED,
  BUILD_TYPES_WRITTEN,
  FAILED_IN,
  FLEET_BUILT,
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
  SSR_NOTE,
  WAITING,
} from '../messages'
import {
  PRERENDERED,
  PRERENDERED_CARGO,
  PRERENDER_FAILED,
  PRERENDERING,
  PRERENDER_SKIPPED,
  PRERENDER_STEP_FAILED,
} from '../messages/prerender'
import { RELEASES_FAILED, RELEASES_RECORDED, RELEASES_RECORDED_IN, RELEASES_SKIPPED } from '../messages/releases'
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

const TIME_WIDTH = 7

/** `ssr server-[hash].mjs 41.2 kB`: an `ssr` app's server module (server rendering), last on its row; '' without one */
export const serverColumn = (app: AppBuildReport) =>
  app.server ? `${SSR_NOTE} ${app.server.file} ${formatBytes(app.server.bytes)}` : ''

/**
 * An app's row after its name: sizes, time, the shared fleet it was built with, an `ssr` app's server module.
 * Without `time` (the apps of a shared fleet's one build: `fleetLine` says the fleet's time once) the time column is
 * blank
 */
export const appColumns = (app: AppBuildReport, { time = true } = {}) =>
  app.status === 'failed'
    ? FAILED_IN(app.ms)
    : `${sizeColumns(app)}  ${(time ? formatDuration(app.ms) : '').padStart(TIME_WIDTH)}${app.fleet ? `  ${app.fleet}` : ''}${app.server ? `  ${serverColumn(app)}` : ''}`

/** The apps of a task that built, waiting for the link step to print their rows */
type BuiltTask = { apps: AppBuildReport[]; warnings: SourcedWarning[] }

/** A shared fleet's task builds several apps at once: their rows leave the time out, this line says it */
const fleetLine = (task: BuiltTask) => {
  const [first] = task.apps
  return task.apps.length > 1 && first?.fleet ? FLEET_BUILT(first.fleet, task.apps.length, first.ms) : undefined
}

/**
 * The rows of the apps that built print once the dist dir is linked, with their sizes as linked (the
 * report's): each held task's apps, updated from the `link` event's reports
 */
const createHeldRows = () => {
  let held: BuiltTask[] = []
  return {
    // A copy: the server adds the link step's findings to the same reports, and those print under the link
    hold: (task: BuiltTask) =>
      held.push({ ...task, apps: task.apps.map((app) => ({ ...app, warnings: [...app.warnings] })) }),
    names: () => held.flatMap((task) => task.apps.map((app) => app.name)),
    take: (linked: AppBuildReport[]) => {
      const byName = new Map(linked.map((app) => [app.name, app]))
      const sizes = ({ entry, files, bytes, server }: AppBuildReport) => ({
        entry,
        files,
        bytes,
        ...(server && { server }),
      })
      const tasks = held.map((task) => ({
        ...task,
        apps: task.apps.map((app) => {
          const after = byName.get(app.name)
          return after ? { ...app, ...sizes(after) } : app
        }),
      }))
      held = []
      return tasks
    },
  }
}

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
  let types: TypesReport | undefined

  const held = createHeldRows()
  const footer = () => {
    const parts = [
      waiting.length > 0 ? WAITING(waiting) : '',
      held.names().length > 0 ? BUILT_UNLINKED(held.names()) : '',
    ]
    list.footer(parts.filter(Boolean).join(' · ') || undefined)
  }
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

  const appRow = (app: AppBuildReport, time = true) => {
    const name = app.name.padEnd(nameWidth)
    if (app.status === 'failed')
      return `${bar}  ${s('red', SYMBOLS.fail)} ${s('bold', name)}  ${s('red', appColumns(app))}`
    const symbol = app.warnings.length > 0 ? s('yellow', SYMBOLS.warn) : s('green', SYMBOLS.ok)
    const fleet = app.fleet ? `  ${s('dim', app.fleet)}` : ''
    const server = app.server
      ? `  ${s('cyan', SSR_NOTE)} ${s('dim', app.server.file)} ${formatBytes(app.server.bytes)}`
      : ''
    const ms = (time ? formatDuration(app.ms) : '').padStart(TIME_WIDTH)
    return `${bar}  ${symbol} ${s('bold', name)}  ${sizeColumns(app)}  ${s('dim', ms)}${fleet}${server}`
  }
  /** A task's rows: its apps, each with its warnings, the fleet's time, then the task's own warnings */
  const taskLines = (task: BuiltTask) => {
    const fleet = fleetLine(task)
    const lines = task.apps.flatMap((app) => [appRow(app, fleet === undefined), ...warningLines(app.warnings)])
    if (fleet) lines.push(`${bar}    ${s('dim', fleet)}`)
    for (const warning of task.warnings) lines.push(...warningLines([warning], warning.source))
    return lines
  }
  const printHeld = (linked: AppBuildReport[]) => {
    const lines = held.take(linked).flatMap(taskLines)
    if (lines.length > 0) list.print(lines.join('\n'))
    footer()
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
        if (event.error === undefined) {
          // Its rows wait for the link step, which may change the sizes
          held.hold({ apps: event.apps, warnings: event.warnings })
          list.end(event.task)
          footer()
          return
        }
        const lines = [...taskLines({ apps: event.apps, warnings: event.warnings }), ...failureLines(kept, event.error)]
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
      case 'types-start':
        outputs.start(TYPES_TASK)
        list.start(TYPES_TASK, BUILD_TYPES_BUILDING)
        return
      case 'types-end':
        // Its line follows the apps' rows, which wait for the link step
        outputs.take(TYPES_TASK)
        types = event.types
        list.end(TYPES_TASK)
        return
      case 'link': {
        link = event.link
        printHeld(event.apps)
        if (types) {
          list.print(
            types.status === 'failed'
              ? `${s('red', SYMBOLS.fail)}  ${s('red', BUILD_TYPES_FAILED(types.error ?? ''))}`
              : `${s('green', S_STEP_SUBMIT)}  ${BUILD_TYPES_WRITTEN(types)}`,
          )
          types = undefined
        }
        const lines: string[] = []
        const failure = `${s('red', SYMBOLS.fail)}  ${s('red', LINK_FAILED(event.link.error ?? ''))}`
        if (event.link.mode === 'pointer') {
          // The import map's line follows (with what it found); a failure, or missing files, cannot wait for it
          if (event.link.status === 'failed') lines.push(failure)
          for (const { app, warning } of event.warnings) lines.push(...warningLines([warning], app))
          if (lines.length > 0) list.print(lines.join('\n'))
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
      case 'releases': {
        const { releases } = event
        if (releases.status === 'failed') {
          list.print(`${s('red', SYMBOLS.fail)}  ${s('red', RELEASES_FAILED(releases.error ?? ''))}`)
        } else if (releases.status === 'skipped') {
          list.print(`${s('yellow', SYMBOLS.warn)}  ${s('yellow', RELEASES_SKIPPED)}`)
        } else if (releases.apps.length > 0) {
          list.print(`${s('green', S_STEP_SUBMIT)}  ${RELEASES_RECORDED(releases)}`)
        }
        return
      }
      case 'prerender-start':
        outputs.start(PRERENDER_TASK)
        list.start(PRERENDER_TASK, PRERENDERING)
        return
      case 'prerender-end': {
        const kept = outputs.take(PRERENDER_TASK)
        const { prerender } = event
        const lines: string[] = []
        if (prerender?.status === 'skipped') {
          lines.push(`${s('yellow', SYMBOLS.warn)}  ${s('yellow', PRERENDER_SKIPPED)}`)
        } else if (prerender) {
          const failures = prerenderFailures(prerender)
          const symbol = failures.length > 0 ? s('red', SYMBOLS.fail) : s('green', S_STEP_SUBMIT)
          if (prerender.error === undefined && prerender.apps.length > 0) {
            lines.push(`${symbol}  ${PRERENDERED(prerender)}`)
          }
          if (failures.length > 0) lines.push(...kept.map((line) => `${bar}      ${s('dim', line)}`))
          for (const failure of failures) {
            lines.push(...indented(failure, '      ').map((line) => `${bar}${s('red', line)}`))
          }
        }
        for (const { app, warning } of event.warnings) lines.push(...warningLines([warning], app))
        if (prerender) list.end(PRERENDER_TASK, lines.join('\n') || undefined)
        else if (lines.length > 0) list.print(lines.join('\n'))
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
      printHeld(report.apps)
      list.stop()
      const served = servedCargo(report)
      if (served.length > 0) output.write(`${bar}\n${s('green', S_STEP_SUBMIT)}  ${CARGO_PER_REQUEST(served)}\n`)
      const fromPage = pageCargo(report)
      if (fromPage.length > 0) output.write(`${bar}\n${s('green', S_STEP_SUBMIT)}  ${CARGO_FROM_PAGE(fromPage)}\n`)
      const snapshot = prerenderedCargo(report)
      if (snapshot.length > 0) output.write(`${bar}\n${s('green', S_STEP_SUBMIT)}  ${PRERENDERED_CARGO(snapshot)}\n`)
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
  let types: TypesReport | undefined
  let sharedWarnings: SourcedWarning[] = []
  let sharedSaid = false
  const held = createHeldRows()
  const warn = (who: string, warning: BuildWarning) =>
    complain(indented(warning.message, `warning: ${who}: `, '  ').join('\n'))
  const sayTask = (task: BuiltTask) => {
    const fleet = fleetLine(task)
    for (const app of task.apps) {
      const columns = appColumns(app, { time: fleet === undefined })
      say(`${app.status === 'failed' ? 'failed' : 'built '}  ${app.name.padEnd(nameWidth)}  ${columns}`.trimEnd())
      for (const warning of app.warnings) warn(app.name, warning)
    }
    if (fleet) say(`fleet   ${fleet}`)
    for (const warning of task.warnings) warn(warning.source, warning)
  }
  /** The rows that waited for the link step, then the shared packages built before it */
  const sayHeld = (linked: AppBuildReport[]) => {
    for (const task of held.take(linked)) sayTask(task)
    if (shared?.status === 'built' && !sharedSaid) say(SHARED_BUILT_VERSIONS(shared.packages, shared.ms))
    sharedSaid = true
  }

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
        // Built: the line waits for the link step, which may change the sizes
        if (event.error === undefined) return void held.hold({ apps: event.apps, warnings: event.warnings })
        sayTask({ apps: event.apps, warnings: event.warnings })
        for (const line of kept) complain(`  ${line}`)
        complain(indented(event.error, `error: ${event.task}: `, '  ').join('\n'))
        return
      }
      case 'shared-end': {
        const kept = outputs.take(SHARED_TASK)
        shared = event.shared
        sharedWarnings = event.warnings
        if (event.shared.status === 'failed') {
          for (const line of kept) complain(`  ${line}`)
          complain(`error: ${SHARED_BUILD_FAILED(event.shared.error ?? '')}`)
        }
        return
      }
      case 'types-start':
        outputs.start(TYPES_TASK)
        return
      case 'types-end':
        outputs.take(TYPES_TASK)
        types = event.types
        return
      case 'link': {
        const { link } = event
        sayHeld(event.apps)
        if (types) {
          if (types.status === 'failed') complain(`error: ${BUILD_TYPES_FAILED(types.error ?? '')}`)
          else say(BUILD_TYPES_WRITTEN(types))
          types = undefined
        }
        if (link.mode === 'pinned' && shared?.status === 'skipped') complain(`warning: ${SHARED_SKIPPED_LINKED}`)
        if (link.status === 'failed') complain(`error: ${LINK_FAILED(link.error ?? '')}`)
        else if (link.mode === 'pinned') say(LINK_PINNED_IN(link.pinned, link.relinked, link.ms))
        else if (link.relinked > 0) say(LINK_UNPINNED(link.relinked))
        if (link.mode === 'pinned') for (const warning of sharedWarnings) warn(warning.source, warning)
        for (const { app, warning } of event.warnings) warn(app, warning)
        return
      }
      case 'releases': {
        const { releases } = event
        if (releases.status === 'failed') complain(`error: ${RELEASES_FAILED(releases.error ?? '')}`)
        else if (releases.status === 'skipped') complain(`warning: ${RELEASES_SKIPPED}`)
        else if (releases.apps.length > 0) say(RELEASES_RECORDED_IN(releases))
        return
      }
      case 'prerender-start':
        outputs.start(PRERENDER_TASK)
        return
      case 'prerender-end': {
        const kept = outputs.take(PRERENDER_TASK)
        const { prerender } = event
        if (prerender?.status === 'skipped') complain(`warning: ${PRERENDER_SKIPPED}`)
        else if (prerender) {
          const failures = prerenderFailures(prerender)
          if (prerender.error === undefined && prerender.apps.length > 0) say(PRERENDERED(prerender))
          if (failures.length > 0) for (const line of kept) complain(`  ${line}`)
          for (const failure of failures) complain(indented(failure, 'error: ', '  ').join('\n'))
        }
        for (const { app, warning } of event.warnings) warn(app, warning)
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
      sayHeld(report.apps)
      const served = servedCargo(report)
      if (served.length > 0) say(CARGO_PER_REQUEST(served))
      const fromPage = pageCargo(report)
      if (fromPage.length > 0) say(CARGO_FROM_PAGE(fromPage))
      const snapshot = prerenderedCargo(report)
      if (snapshot.length > 0) say(PRERENDERED_CARGO(snapshot))
      const { failed, apps, warnings } = report.totals
      if (report.ok) say(BUILD_DONE(report.ms, warnings))
      else complain(BUILD_FAILED(failed, apps, report.ms, warnings))
    },
    stop: () => {},
  }
}

/** The apps built whose cargo `sail serve` runs per request: `app1 (inline)` */
const servedCargo = (report: BuildReport) =>
  report.apps
    .filter((app) => app.status === 'built' && (app.cargo === 'runtime' || app.cargo === 'inline'))
    .map((app) => `${app.name} (${app.cargo})`)

/** The apps with prerendered HTML holding the data of a cargo `sail serve` runs per request: `app1 (runtime)` */
const prerenderedCargo = (report: BuildReport) => {
  const prerendered = new Set(
    report.prerender?.apps.filter((app) => app.files.some((file) => !file.error)).map((app) => app.name),
  )
  return report.apps
    .filter((app) => prerendered.has(app.name) && (app.cargo === 'runtime' || app.cargo === 'inline'))
    .map((app) => `${app.name} (${app.cargo})`)
}

/** Each render that failed, with why; or why the step did */
const prerenderFailures = (prerender: PrerenderReport) => [
  ...(prerender.error === undefined ? [] : [PRERENDER_STEP_FAILED(prerender.error)]),
  ...prerender.apps.flatMap((app) => (app.error === undefined ? [] : [PRERENDER_FAILED(app.name, app.error)])),
  ...prerender.apps.flatMap((app) =>
    app.files.flatMap((file) => (file.error === undefined ? [] : [PRERENDER_FAILED(file.file, file.error)])),
  ),
]

/** The apps built whose cargo the page gives (`page`): no `sail serve` run, a render call's or the backend's */
const pageCargo = (report: BuildReport) =>
  report.apps.filter((app) => app.status === 'built' && app.cargo === 'page').map((app) => app.name)

export const createBuildPrinter = (options: BuildPrinterOptions): BuildPrinter =>
  options.live ? liveBuildPrinter(options) : plainBuildPrinter(options)
