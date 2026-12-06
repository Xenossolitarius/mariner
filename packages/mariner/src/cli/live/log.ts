import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { type DevEvent, type DevLogLevel, SERVER_SOURCE } from '../../server/dev/events'
import {
  CARGO_FAILED,
  CARGO_RAN,
  NAVIGATOR_RELOADED,
  REQUEST_LINE,
  SHARED_BUILT,
  SHARED_FAILED,
  TYPES_CHANGED,
  TYPES_KEPT,
  TYPES_UPDATED,
} from '../messages'
import { hasColors, type LabelColor, labelColor, style } from '../ui'

/** One line of the dev console: who it is about, how bad it is, what it says */
export type LiveLine = { source: string; level: DevLogLevel; text: string }

/** `12:01:03`: the local time a line was printed */
export const timestamp = (date: Date) => date.toTimeString().slice(0, 8)

/** The color of a source's label: the dev server's own lines are gray, the rest by name */
export const sourceColor = (source: string): LabelColor | 'gray' =>
  source === SERVER_SOURCE ? 'gray' : labelColor(source)

/** What a dev server event says, as a line (the CLI's words for the server's data) */
export const describeEvent = (event: DevEvent): LiveLine => {
  switch (event.type) {
    case 'log':
      return { source: event.source, level: event.level, text: event.message }
    case 'request':
      return { source: event.source, level: 'info', text: REQUEST_LINE(event) }
    case 'cargo':
      return event.error === undefined
        ? { source: event.source, level: 'info', text: CARGO_RAN(event.ms) }
        : { source: event.source, level: 'warn', text: CARGO_FAILED(event.ms, event.error) }
    case 'navigator-reload':
      return { source: event.source, level: 'info', text: NAVIGATOR_RELOADED(path.basename(event.file)) }
    case 'shared-build':
      return {
        source: event.source,
        level: 'info',
        text: SHARED_BUILT(event.package, event.added, event.ms, event.reload),
      }
    case 'shared-error':
      return { source: event.source, level: 'error', text: SHARED_FAILED(event.package, event.message) }
    case 'types': {
      // Labeled with the one app it generated, else the server's label and the apps in the text
      const one = event.source !== SERVER_SOURCE
      const generated = event.apps.filter((app) => !event.failed.some((failure) => failure.app === app))
      const lines = [
        ...(event.file ? [TYPES_UPDATED(event.file, event.ms, one ? undefined : generated)] : []),
        ...event.failed.map(({ app, error }) => TYPES_KEPT(error, one ? undefined : app)),
      ]
      return {
        source: event.source,
        level: event.failed.length > 0 ? 'warn' : 'info',
        text: (event.changed ? TYPES_CHANGED(path.basename(event.changed)) : '') + lines.join('\n'),
      }
    }
  }
}

export type LivePrinterOptions = {
  /** Every label the console may print (apps, fleets, `_shared`, `mariner`): labels are padded to the longest */
  labels: string[]
  /** Info lines; warnings and errors go to `stderr` */
  stdout?: NodeJS.WritableStream
  stderr?: NodeJS.WritableStream
  now?: () => Date
}

export type LivePrinter = {
  /** Prints a line: `12:01:03 [app1]    text` */
  line: (line: LiveLine) => void
  /** Prints a dev server event */
  event: (event: DevEvent) => void
  /** The labels to pad to from now on (the dev console's `r` changed the apps) */
  setLabels: (labels: string[]) => void
}

/**
 * The dev console's log: every line starts with the time and the label of its source, in the source's
 * own color, padded so the texts line up; warnings are yellow and errors red. Without colors (not a
 * terminal, `NO_COLOR`) the same lines are plain: Vite's colors are dropped too, and warnings and errors
 * say so (`warning: …`). A line of several lines (an error's code frame) keeps them under its text.
 */
export const createLivePrinter = ({
  labels,
  stdout = process.stdout,
  stderr = process.stderr,
  now = () => new Date(),
}: LivePrinterOptions): LivePrinter => {
  const widthOf = (labels: string[]) => Math.max(0, ...labels.map((label) => label.length + 2))
  let width = widthOf(labels)

  const line = ({ source, level, text }: LiveLine) => {
    const stream = level === 'info' ? stdout : stderr
    const colors = hasColors(stream)
    let body = (colors ? text : stripVTControlCharacters(text)).replace(/\s+$/, '')
    if (!colors && level !== 'info') body = `${level === 'warn' ? 'warning' : 'error'}: ${body}`
    if (level === 'warn') body = style('yellow', body, stream)
    if (level === 'error') body = style('red', body, stream)

    const label = `[${source}]`
    const prefix = `${style('dim', timestamp(now()), stream)} ${style(sourceColor(source), label, stream)}${' '.repeat(Math.max(0, width - label.length))} `
    const indent = ' '.repeat(stripVTControlCharacters(prefix).length)
    stream.write(`${prefix}${body.split('\n').join(`\n${indent}`)}\n`)
  }

  return {
    line,
    event: (event) => line(describeEvent(event)),
    setLabels: (labels) => {
      width = widthOf(labels)
    },
  }
}
