import { S_BAR, S_BAR_END, S_STEP_SUBMIT } from '@clack/prompts'
import { stripVTControlCharacters } from 'node:util'
import type { GenerateEvent, GenerateEventListener, GenerateReport } from '../../server/generate-types/events'
import {
  FAILED_IN,
  GENERATE_DONE,
  GENERATE_FAILED,
  GENERATING,
  NO_TYPES_FOR_JS,
  TYPES_NOT_WRITTEN,
  TYPES_WRITTEN,
  VUE_DECLARATIONS,
  WAITING,
} from '../messages'
import { style } from '../ui'
import { formatDuration, SYMBOLS } from './format'
import { createTaskList, type TaskList, type TaskListOutput } from './task-list'

export type GeneratePrinter = {
  event: GenerateEventListener
  finish: (report: GenerateReport) => void
  stop: () => void
}

export type GeneratePrinterOptions = {
  live: boolean
  stdout?: TaskListOutput
  stderr?: NodeJS.WritableStream
  list?: TaskList
}

/**
 * `sail generate`'s progress, as `sail build`'s: in a terminal a row per app as it ends (✔, ✖ with its
 * output, – for JavaScript apps), the running ones live; plain lines otherwise
 */
export const createGeneratePrinter = (options: GeneratePrinterOptions): GeneratePrinter => {
  const out = options.stdout ?? process.stdout
  const err = options.stderr ?? process.stderr
  const live = options.live
  const list = live ? (options.list ?? createTaskList({ output: out })) : undefined
  const s = (format: Parameters<typeof style>[0], text: string) => style(format, text, out)
  const bar = s('gray', S_BAR)
  const outputs = new Map<string, string[]>()
  let nameWidth = 0
  let waiting: string[] = []

  const say = (text: string) => (list ? list.print(text) : out.write(`${text}\n`))
  const footer = () => list?.footer(waiting.length > 0 ? WAITING(waiting) : undefined)

  const event = (event: GenerateEvent) => {
    switch (event.type) {
      case 'start':
        nameWidth = Math.max(0, ...[...event.apps, ...event.skipped].map((app) => app.length))
        waiting = [...event.apps]
        if (list) {
          list.print(`${bar}\n${s('green', S_STEP_SUBMIT)}  ${GENERATING(event.apps.length, event.threads)}`)
          for (const app of event.skipped)
            list.print(`${bar}  ${s('dim', `– ${app.padEnd(nameWidth)}  ${NO_TYPES_FOR_JS}`)}`)
        } else {
          say(GENERATING(event.apps.length, event.threads))
          for (const app of event.skipped) say(`skipped  ${app.padEnd(nameWidth)}  ${NO_TYPES_FOR_JS}`)
        }
        footer()
        return
      case 'task-start':
        waiting = waiting.filter((app) => app !== event.task)
        outputs.set(event.task, [])
        list?.start(event.task, s('bold', event.task.padEnd(nameWidth)))
        footer()
        return
      case 'log':
        outputs.get(event.task)?.push(...stripVTControlCharacters(event.message).split('\n'))
        if (event.task === '') say(stripVTControlCharacters(event.message))
        else list?.log(event.task, event.message)
        return
      case 'task-end': {
        const kept = (outputs.get(event.task) ?? []).filter((line) => line.trim())
        outputs.delete(event.task)
        const name = event.task.padEnd(nameWidth)
        // A navigator with .vue components: the tool that read them, and why a fallback ran
        const tool = event.tool && event.tool !== 'typescript' ? `  ${VUE_DECLARATIONS(event.tool)}` : ''
        if (list) {
          const note = event.note ? [`${bar}      ${s('yellow', event.note)}`] : []
          const lines =
            event.error === undefined
              ? [
                  `${bar}  ${s('green', SYMBOLS.ok)} ${s('bold', name)}  ${s('dim', formatDuration(event.ms) + tool)}`,
                  ...note,
                ]
              : [
                  `${bar}  ${s('red', SYMBOLS.fail)} ${s('bold', name)}  ${s('red', FAILED_IN(event.ms))}`,
                  ...kept.map((line) => `${bar}      ${s('dim', line)}`),
                  ...stripVTControlCharacters(event.error)
                    .split('\n')
                    .map((line) => `${bar}      ${s('red', line)}`),
                  ...note,
                ]
          list.end(event.task, lines.join('\n'))
        } else if (event.error === undefined) {
          say(`done     ${name}  ${formatDuration(event.ms)}${tool}`)
          if (event.note) err.write(`note: ${event.task}: ${event.note}\n`)
        } else {
          say(`failed   ${name}  ${FAILED_IN(event.ms)}`)
          for (const line of kept) err.write(`  ${line}\n`)
          err.write(`error: ${event.task}: ${stripVTControlCharacters(event.error).split('\n').join('\n  ')}\n`)
        }
        return
      }
      case 'combined':
        if (event.file)
          say(
            list
              ? `${s('green', S_STEP_SUBMIT)}  ${TYPES_WRITTEN(event.file, event.apps.length, event.routes)}`
              : TYPES_WRITTEN(event.file, event.apps.length, event.routes),
          )
        return
    }
  }

  return {
    event,
    finish: (report) => {
      list?.stop()
      const failed = report.apps.filter((app) => app.status === 'failed').length
      const generated = report.apps.filter((app) => app.status !== 'skipped').length
      if (list) {
        const summary = report.ok
          ? GENERATE_DONE(report.ms)
          : `${s('yellow', TYPES_NOT_WRITTEN)}\n${s('gray', S_BAR_END)}  ${s('red', GENERATE_FAILED(failed, generated, report.ms))}`
        out.write(report.ok ? `${bar}\n${s('gray', S_BAR_END)}  ${summary}\n\n` : `${bar}  ${summary}\n\n`)
      } else if (report.ok) {
        out.write(`${GENERATE_DONE(report.ms)}\n`)
      } else {
        err.write(`${TYPES_NOT_WRITTEN}\n${GENERATE_FAILED(failed, generated, report.ms)}\n`)
      }
    },
    stop: () => list?.stop(),
  }
}
