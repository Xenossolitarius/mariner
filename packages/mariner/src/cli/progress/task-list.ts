import { S_BAR, unicode } from '@clack/prompts'
import { stripVTControlCharacters } from 'node:util'
import { replaceWrite, style } from '../ui'
import { fitLine, formatDuration } from './format'

/** clack's spinner frames */
const FRAMES = unicode ? ['◒', '◐', '◓', '◑'] : ['•', 'o', 'O', '0']

/** A terminal stream: where the list draws */
export type TaskListOutput = NodeJS.WritableStream & { columns?: number; rows?: number; isTTY?: boolean }

export type TaskListOptions = {
  output?: TaskListOutput
  /** Lines of its output shown under a running task (the last ones) */
  limit?: number
  /** Milliseconds between spinner frames */
  interval?: number
  now?: () => number
  /**
   * Takes over the process's stdout and stderr (when they are terminals) while it draws: a line written
   * there by anything else (a plugin's console.log) is printed above the live part instead of into it
   */
  capture?: boolean
}

/**
 * A live task list inside clack's frame (`│`): lines printed for good grow from the top, and a live
 * part at the bottom shows each running task with a spinner, its time and the last lines of its
 * output. A task that ends leaves its own lines (a row, or a row and its whole output); the live part
 * is redrawn in place, every line cut to the terminal's width so the redraw knows its height.
 */
export type TaskList = {
  /** Prints lines for good, above the live part */
  print: (text: string) => void
  /** A task runs: its row (`│  ◒ title  1.2 s`) and its last lines of output stay in the live part */
  start: (id: string, title: string) => void
  /** A line of a running task's output */
  log: (id: string, line: string) => void
  /** A task is over: its row leaves the live part, and `text` (its outcome) is printed for good */
  end: (id: string, text?: string) => void
  /** A dim line under the running tasks (`waiting: app5, app6`); none without text */
  footer: (text?: string) => void
  /** Removes the live part and gives stdout and stderr back; prints what was waiting to be */
  stop: () => void
}

type Running = { title: string; lines: string[]; started: number }

export const createTaskList = ({
  output = process.stdout,
  limit = 3,
  interval = 80,
  now = () => performance.now(),
  capture = true,
}: TaskListOptions = {}): TaskList => {
  const bar = style('gray', S_BAR, output)
  const running = new Map<string, Running>()
  const write = output.write.bind(output) as (text: string) => boolean
  let footerText: string | undefined
  let pending = ''
  let drawn = 0
  let frame = 0
  let stopped = false
  let timer: ReturnType<typeof setInterval> | undefined

  // Other writers (a plugin's console.log, a stray warning) print above the live part
  const restores: (() => void)[] = []
  if (capture) {
    for (const stream of new Set([process.stdout, process.stderr])) {
      if (!stream.isTTY) continue
      const restore = replaceWrite(
        stream,
        (original) =>
          ((chunk: string | Uint8Array, ...rest: unknown[]) => {
            if (stopped) return Reflect.apply(original, stream, [chunk, ...rest]) as boolean
            pending += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
            const callback = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined
            callback?.()
            render()
            return true
          }) as typeof stream.write,
      )
      restores.push(restore)
    }
  }

  /** The live part: every running task with its last lines, then the footer, within the terminal's height */
  const liveLines = () => {
    const width = Math.max(20, (output.columns || 80) - 1)
    const height = Math.max(4, (output.rows || 24) - 2)
    const tasks = [...running.values()]
    const shown = tasks.slice(0, Math.max(1, height - (footerText ? 2 : 1)))
    const spare = height - shown.length - (footerText ? 1 : 0) - (shown.length < tasks.length ? 1 : 0)
    const perTask = Math.max(0, Math.min(limit, Math.floor(spare / Math.max(1, shown.length))))
    const spinner = style('magenta', FRAMES[frame % FRAMES.length], output)
    const lines: string[] = []
    for (const task of shown) {
      lines.push(`${bar}  ${spinner} ${task.title}  ${style('dim', formatDuration(now() - task.started), output)}`)
      for (const line of perTask > 0 ? task.lines.slice(-perTask) : []) {
        lines.push(`${bar}    ${style('dim', line, output)}`)
      }
    }
    if (shown.length < tasks.length)
      lines.push(`${bar}  ${style('dim', `… ${tasks.length - shown.length} more`, output)}`)
    if (footerText) lines.push(`${bar}  ${style('dim', footerText, output)}`)
    return lines.map((line) => fitLine(line, width))
  }

  const render = () => {
    if (stopped) return
    const lines = liveLines()
    let text = drawn > 0 ? `\x1b[${drawn}F\x1b[J` : ''
    if (pending) text += pending.endsWith('\n') ? pending : `${pending}\n`
    pending = ''
    text += lines.map((line) => `${line}\n`).join('')
    drawn = lines.length
    if (text) write(text)
  }

  const tick = () => {
    frame++
    render()
  }

  // The cursor would blink inside the redrawn part
  write('\x1b[?25l')

  return {
    print: (text) => {
      // After stop (Ctrl+C prints on its way out), straight to the terminal
      if (stopped) write(`${text}\n`)
      else {
        pending += `${text}\n`
        render()
      }
    },
    start: (id, title) => {
      running.set(id, { title, lines: [], started: now() })
      timer ??= setInterval(tick, interval)
      timer.unref?.()
      render()
    },
    log: (id, line) => {
      const task = running.get(id)
      if (!task) return
      // Vite's colors would mix with the dim; a task's own blank lines take room for nothing
      const plain = stripVTControlCharacters(line).trimEnd()
      if (plain.trim()) task.lines.push(...plain.split('\n').filter((part) => part.trim()))
      if (task.lines.length > limit) task.lines.splice(0, task.lines.length - limit)
    },
    end: (id, text) => {
      running.delete(id)
      if (text !== undefined) pending += `${text}\n`
      render()
    },
    footer: (text) => {
      footerText = text
      render()
    },
    stop: () => {
      if (stopped) return
      running.clear()
      footerText = undefined
      render()
      stopped = true
      if (timer) clearInterval(timer)
      for (const restore of restores) restore()
      write('\x1b[?25h')
    },
  }
}
