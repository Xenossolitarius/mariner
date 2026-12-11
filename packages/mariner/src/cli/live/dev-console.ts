import type { DevServer } from '../../server/dev/dev'
import { SERVER_SOURCE } from '../../server/dev/events'
import type { AppSelection } from '../../server/options'
import {
  APP_CHANGES,
  BUSY,
  DEV_READY,
  GENERATING_TYPES_FOR,
  NO_TYPESCRIPT_APPS,
  OPEN_FAILED,
  OPEN_HINT,
  OPENING,
  REQUEST_LOG,
  RESTART_FAILED,
  RESTARTED,
  RESTARTING,
  SHORTCUTS_HELP,
  SHORTCUTS_HINT,
  TYPES_FAILED,
} from '../messages/dev'
import { exit, onExit } from '../steps/exit'
import { isInteractive } from '../ui'
import type { LivePrinter } from './log'
import { openBrowser, openTarget } from './open'
import { appChanges, type Reselection } from './reselect'
import { bindShortcuts, type KeyInput } from './shortcuts'

export type DevConsoleOptions = {
  printer: LivePrinter
  /** `--open`: a URL or path, `true` for the dev index page; opened once the server is ready */
  open?: string | boolean
  /** The TypeScript apps `t` generates types for (the apps running now) */
  typeApps: () => string[]
  /** Generates those apps' types (the dev server's `generateTypes`, which reports the outcome as an event) */
  generateTypes: () => Promise<unknown>
  /**
   * `r`: the apps to run, discovered and selected again (`--all`, `--fleet`, `-n` as `sail dev` started).
   * Without it `r` reloads the configs of the same apps
   */
  reselect?: () => Promise<Reselection>
  /** The restart with a new selection is done: the apps it runs now */
  onRestarted?: (selection: AppSelection) => void
  interactive?: boolean
  input?: KeyInput
  /** Prints the ready box and the help (console.log) */
  print?: (text: string) => void
  /** Opens a URL in the browser; resolves false when it could not */
  openUrl?: (url: string) => Promise<boolean>
  clear?: () => void
  quit?: () => void
}

/** What each key of the dev console does */
export type DevConsoleActions = {
  help: () => void
  open: () => Promise<void>
  urls: () => void
  restart: () => Promise<void>
  types: () => Promise<void>
  requestLog: () => void
  clear: () => void
  quit: () => void
}

const elapsed = (started: number) => Math.round(performance.now() - started)

/** The ready box of a running dev server: its URL, apps, shared packages, previews, render endpoint and proxy */
const devReady = (server: DevServer) =>
  DEV_READY(
    server.url,
    server.apps,
    server.sharedPackages(),
    server.previewUrl,
    server.renderUrl,
    server.proxy && { ...server.proxy, root: new URL(server.indexUrl).pathname.replace(/\/$/, '') },
    server.socket,
  )

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The actions of the keys, on a running dev server */
export const devConsoleActions = (server: DevServer, options: DevConsoleOptions): DevConsoleActions => {
  const { printer } = options
  const print = options.print ?? ((text: string) => console.log(text))
  const interactive = options.interactive ?? isInteractive()
  const say = (text: string) => printer.line({ source: SERVER_SOURCE, level: 'info', text })
  const warn = (text: string) => printer.line({ source: SERVER_SOURCE, level: 'warn', text })
  const fail = (text: string) => printer.line({ source: SERVER_SOURCE, level: 'error', text })
  const target = openTarget(options.open, server)
  let restarting = false

  return {
    help: () => print(SHORTCUTS_HELP(target, server.requestLog)),

    open: async () => {
      say(OPENING(target))
      if (typeof options.open !== 'string') say(OPEN_HINT)
      if (!(await (options.openUrl ?? openBrowser)(target))) {
        warn(OPEN_FAILED(target))
      }
    },

    urls: () => {
      print(devReady(server))
      if (interactive) print(SHORTCUTS_HINT)
    },

    restart: async () => {
      if (restarting) return say(BUSY('a restart'))
      restarting = true
      const started = performance.now()
      say(RESTARTING)
      try {
        const before = server.apps
        if (options.reselect) {
          const { selection, notes } = await options.reselect()
          for (const note of notes) warn(note)
          await server.restart(selection)
          options.onRestarted?.(selection)
        } else {
          await server.restart()
        }
        say(RESTARTED(elapsed(started)))
        for (const change of APP_CHANGES(appChanges(before, server.apps))) say(change)
      } catch (error) {
        fail(RESTART_FAILED(messageOf(error)))
      } finally {
        restarting = false
      }
    },

    // One generation at a time: pressed while one runs, it runs next (the outcome is the server's types line)
    types: async () => {
      const apps = options.typeApps()
      if (apps.length === 0) return say(NO_TYPESCRIPT_APPS)
      say(GENERATING_TYPES_FOR(apps))
      try {
        await options.generateTypes()
      } catch (error) {
        fail(TYPES_FAILED(messageOf(error)))
      }
    },

    requestLog: () => {
      server.setRequestLog(!server.requestLog)
      say(REQUEST_LOG(server.requestLog))
    },

    clear: options.clear ?? (() => console.clear()),

    quit: options.quit ?? exit,
  }
}

/**
 * `sail dev` once its server listens: prints the ready box and, in an interactive terminal, the
 * shortcuts line, then reads the keys (raw mode, restored on exit); opens `--open`'s page. Without a
 * terminal it prints the plain ready lines only and never touches stdin. Returns the actions and the
 * function that unbinds the keys.
 */
export const startDevConsole = (server: DevServer, options: DevConsoleOptions) => {
  const interactive = options.interactive ?? isInteractive()
  const actions = devConsoleActions(server, { ...options, interactive })

  // Raw mode before the box: a key typed as soon as the shortcuts line shows is read, not echoed
  const unbind = bindShortcuts(
    [
      { key: 'h', action: actions.help },
      { key: 'o', action: actions.open },
      { key: 'u', action: actions.urls },
      { key: 'r', action: actions.restart },
      { key: 't', action: actions.types },
      { key: 'l', action: actions.requestLog },
      { key: 'c', action: actions.clear },
      { key: 'q', action: actions.quit },
    ],
    {
      input: options.input,
      interactive,
      onInterrupt: actions.quit,
      onError: (error) => options.printer.line({ source: SERVER_SOURCE, level: 'error', text: messageOf(error) }),
    },
  )
  // Ctrl+C, q, or anything that exits through the CLI's exit path: the terminal leaves raw mode first
  onExit(unbind)
  actions.urls()

  if (options.open !== undefined && options.open !== false) void actions.open()
  return { actions, unbind }
}
