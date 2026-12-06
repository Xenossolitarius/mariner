import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { createLogger, type LogLevel, type LogOptions, type Logger } from 'vite'
import type { DevEvent, DevLogLevel } from './events'

/** A line a logger reports */
export type LogEvent = Extract<DevEvent, { type: 'log' }>

/** Who a Vite server's lines are about: an app's name, or a function of the line (a shared fleet's server) */
export type LogSource = string | ((message: string) => string)

/** Vite's environment loggers name their environment (`(client)`); a line of any other one keeps it */
const withEnvironment = (message: string, options?: LogOptions) => {
  const environment = options?.environment
  if (!environment || stripVTControlCharacters(environment) === '(client)') return message
  return `${environment} ${message}`
}

/**
 * A Vite logger, for `customLogger`, that reports every line as a `log` event attributed to its source
 * instead of printing it. Vite's own `createLogger` keeps its level threshold, `warnOnce` and
 * `hasErrorLogged`; it gets neither timestamps nor screen clearing, which the CLI does its own way.
 * The dev server's servers use it, and the build's (`sail build`'s task list shows their lines).
 */
export const createDevLogger = (
  source: LogSource,
  emit: (event: LogEvent) => void,
  level: LogLevel = 'info',
): Logger => {
  const sourceOf = typeof source === 'string' ? () => source : source
  const report = (logLevel: DevLogLevel) => (message: unknown) => {
    const text = String(message)
    // Vite logs empty lines to space its own output
    if (!stripVTControlCharacters(text).trim()) return
    emit({ type: 'log', source: sourceOf(stripVTControlCharacters(text)), level: logLevel, message: text })
  }
  const output = { log: report('info'), warn: report('warn'), error: report('error') } as unknown as Console
  const base = createLogger(level, { allowClearScreen: false, console: output })
  const plain = <T extends LogOptions>(options?: T): T => ({ ...options, timestamp: false, clear: false }) as T

  return {
    info: (message, options) => base.info(withEnvironment(message, options), plain(options)),
    warn: (message, options) => base.warn(withEnvironment(message, options), plain(options)),
    warnOnce: (message, options) => base.warnOnce(withEnvironment(message, options), plain(options)),
    error: (message, options) => base.error(withEnvironment(message, options), plain(options)),
    clearScreen: () => {},
    hasErrorLogged: (error) => base.hasErrorLogged(error),
    get hasWarned() {
      return base.hasWarned
    },
    set hasWarned(value) {
      base.hasWarned = value
    },
  }
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Who a line of a shared fleet's Vite server is about: the app whose files it names, else the fleet.
 * A file shows up as an absolute path, as a path from the fleet's root (`hmr update /app1/src/App.vue`,
 * `page reload app1/navigator.ts`) or as a URL on the fleet's server (`/_fleet/shared-vue/app1/…`);
 * each has the app's directory, relative to the fleet's root, as whole path segments. The deepest app
 * wins (an app nested in another); an app at the fleet's root itself takes what names no other app.
 */
export const fleetSource = (fleet: string, fleetRoot: string, apps: { name: string; root: string }[]) => {
  let fallback = fleet
  const matchers: { name: string; pattern: RegExp }[] = []
  for (const app of apps) {
    const relative = path.relative(fleetRoot, app.root).split(path.sep).join('/')
    if (relative === '') fallback = app.name
    else if (!relative.startsWith('..')) {
      matchers.push({ name: app.name, pattern: new RegExp(`(?:^|[\\s'"\`(/,=])${escapeRegExp(relative)}/`) })
    }
  }
  matchers.sort((a, b) => b.pattern.source.length - a.pattern.source.length)

  return (message: string) => {
    const text = message.replaceAll('\\', '/')
    return matchers.find(({ pattern }) => pattern.test(text))?.name ?? fallback
  }
}
