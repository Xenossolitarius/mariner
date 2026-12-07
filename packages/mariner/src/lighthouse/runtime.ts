// One Lighthouse: the page's slices, events and inspector on one reactive graph, and the functions each app uses
// (`forApp`). `index.ts` installs the first one created on the page and every copy of the module uses it
import type { LighthouseErrorDetail, LighthouseErrorInfo, MarinerPage } from '../navigator/types'
import { COMPUTED, createGraph, type SignalNode, subscribersOf } from './graph'
import type {
  AppCount,
  Inspector,
  Lighthouse,
  LighthouseRuntime,
  LogEntry,
  PersistOptions,
  Slice,
  SliceOptions,
  SyncOptions,
} from './types'
import { changedKeys, deepFreeze, notJson } from './values'

/** What the runtime object offers (`LighthouseRuntime`): a copy expecting another one keeps its own */
export const PROTOCOL = 1

declare const __MARINER_VERSION__: string | undefined
/** mariner-fe's version, written in by the package build */
export const VERSION = typeof __MARINER_VERSION__ === 'string' ? __MARINER_VERSION__ : '0.0.0-dev'

/** The inspector's log keeps the last this many writes and events */
export const LOG_SIZE = 100

/**
 * Development, as the app's bundler (or Mariner's shared build) wrote `process.env.NODE_ENV` in. A module nothing
 * replaced it in, in a browser, has no `process`: production
 */
export const dev = () => {
  try {
    return process.env.NODE_ENV !== 'production'
  } catch {
    return false
  }
}

const page = () => (globalThis as { __MARINER__?: MarinerPage }).__MARINER__

/** Where a failure was: the slice's key, or the event's name */
type Where = { key?: string; event?: string }

/**
 * Reports what failed in a callback Lighthouse ran: a `mariner:error` on `document` (it bubbles to `window`), with
 * the app's release when the page knows it; on the console too in development (or without a `document`), unless
 * `thrown` (the caller throws it next: the console hears of it then)
 */
export const report = (
  error: unknown,
  app: string | null,
  info: LighthouseErrorInfo,
  where?: Where,
  thrown = false,
) => {
  const browser = typeof document !== 'undefined'
  if (!thrown && (dev() || !browser)) console.error(`[mariner] lighthouse: ${info} failed`, { app, ...where }, error)
  if (!browser) return
  const release = app ? page()?.releases?.[app] : undefined
  const detail: LighthouseErrorDetail = { app, phase: 'lighthouse', error, info, ...where, ...(release && { release }) }
  document.dispatchEvent(new CustomEvent('mariner:error', { bubbles: true, detail }))
}

/** A slice: its signal, and what Lighthouse knows of it */
type SliceNode = SignalNode & {
  key: string
  owner: string | null
  /** It has a value: an `init` gave it one, or a write */
  has: boolean
  /** The app of the last change, and when */
  writer?: string | null
  at?: number
}

type Listener = { fn: (payload: unknown, meta: { app: string | null; at: number }) => void; app: string | null }

type Source = 'init' | 'persist' | 'sync'

/** What `sync` posts on its channel: `from` the page that posted it */
type SyncMessage = { lighthouse: number; from: string; key: string; value: unknown }

/** Counts one more for `app` */
const count = (counts: AppCount[], app: string | null) => {
  const found = counts.find((counted) => counted.app === app)
  if (found) found.count++
  else counts.push({ app, count: 1 })
}

/** `fn` with each value the handle takes after the one it has now */
const changes = (handle: Slice<unknown>, fn: (value: unknown) => void) => {
  let first = true
  return handle.subscribe((value) => (first ? (first = false) : fn(value)))
}

/** A new Lighthouse with a graph of its own */
export const createRuntime = (): LighthouseRuntime => {
  const {
    signal,
    read,
    peek,
    write: change,
    computed: node,
    readComputed,
    effect,
    batch,
    untracked,
  } = createGraph((error, failed) => report(error, failed.app, failed.info))
  const slices = new Map<string, SliceNode>()
  const listeners = new Map<string, Set<Listener>>()
  const apps = new Map<string | null, Lighthouse>()
  /** Where the next write comes from (`init`, `persist`, `sync`), for the log: taken by that write */
  let source: Source | undefined
  /** This page, on `sync`'s channels: a message it posted is not its to take */
  const id = Math.random().toString(36).slice(2)

  let recording = page()?.lighthouse?.record === true
  let inspected = false
  const entries: LogEntry[] = []
  const watchers = new Set<(entry: LogEntry | undefined) => void>()

  /** Logs the entry and tells the inspector's listeners; `undefined`: a slice created or claimed */
  const tell = (entry?: LogEntry) => {
    if (entry && entries.push(entry) > LOG_SIZE) entries.shift()
    for (const watcher of [...watchers]) {
      try {
        watcher(entry)
      } catch (error) {
        report(error, null, 'inspect')
      }
    }
  }

  const write = (slice: SliceNode, value: unknown, app: string | null) => {
    // This write's source, not the writes of the effects it runs
    const from = source
    source = undefined
    const { key, owner } = slice
    if (owner !== null && app !== null && app !== owner) {
      const error = new Error(`mariner lighthouse: "${key}" is owned by ${owner}, ${app} may not write it`)
      // A mariner:error in every mode (the overlay, the page's monitoring); development throws it at the writer too
      const thrown = dev()
      report(error, app, 'owner', { key }, thrown)
      if (thrown) throw error
      return
    }
    if (dev()) deepFreeze(value)
    slice.has = true
    const before = slice.pending
    if (Object.is(before, value)) return
    const at = (slice.at = Date.now())
    slice.writer = app
    if (recording) {
      const changed = changedKeys(before, value)
      tell({ type: 'write', key, app, at, ...(changed && { changed }), ...(from && { source: from }) })
    }
    change(slice, value)
  }

  /** Sets the slice through its handle (its app's write), as `from` in the log */
  const writeAs = (from: Source, handle: Slice<unknown>, value: unknown) => {
    source = from
    try {
      handle.set(value)
    } finally {
      source = undefined
    }
  }

  const claim = (slice: SliceNode, owner: true | string, app: string | null) => {
    const name = owner === true ? app : owner
    const { key } = slice
    if (name === null || (slice.owner !== null && slice.owner !== name)) {
      const why = name === null ? 'owner: true needs an app (forApp)' : `owned by ${slice.owner}, not ${name}`
      report(new Error(`mariner lighthouse: "${key}": ${why}`), app, 'owner', { key })
    } else if (slice.owner === null) {
      slice.owner = name
      if (watchers.size) tell()
    }
  }

  const bind = (app: string | null): Lighthouse => {
    const own = new Map<string, Slice<unknown>>()

    /** A subscription: `fn` with the value now, then after each change. `from`: the app of a computed read */
    const subscribe = <T>(read: () => T, fn: (value: T) => void, where?: Where, from = app) =>
      effect(
        () => {
          let value: T
          try {
            value = read()
          } catch (error) {
            return report(error, from, 'computed', where)
          }
          untracked(() => {
            try {
              fn(value)
            } catch (error) {
              report(error, app, 'subscriber', where)
            }
          })
        },
        app,
        'subscriber',
      )

    const handleOf = (slice: SliceNode): Slice<unknown> => {
      const where = { key: slice.key }
      const get = () => read(slice)
      return {
        key: slice.key,
        get owner() {
          return slice.owner
        },
        get,
        peek: () => peek(slice),
        set: (value) => write(slice, value, app),
        update: (fn) =>
          write(
            slice,
            untracked(() => fn(peek(slice))),
            app,
          ),
        subscribe: (fn) => subscribe(get, fn, where),
      }
    }

    const lighthouse = (key: string, init?: () => unknown, options?: SliceOptions) => {
      let slice = slices.get(key)
      if (!slice) {
        slices.set(key, (slice = Object.assign(signal(undefined, app), { key, owner: null, has: false })))
        if (watchers.size) tell()
      }
      if (options?.owner) claim(slice, options.owner, app)
      if (init && !slice.has) {
        const value = untracked(init)
        source = 'init'
        write(slice, value, app)
      }
      let handle = own.get(key)
      if (!handle) own.set(key, (handle = handleOf(slice)))
      return handle
    }

    const computed = (fn: () => unknown) => {
      const computed = node(fn, app)
      const get = () => readComputed(computed, true)
      return {
        get,
        peek: () => readComputed(computed, false),
        subscribe: (listener: (value: unknown) => void) => subscribe(get, listener),
      }
    }

    const emit = (name: string, payload?: unknown) => {
      const at = Date.now()
      if (recording) tell({ type: 'event', name, app, at })
      const set = listeners.get(name)
      if (set)
        untracked(() => {
          for (const listener of [...set]) {
            try {
              listener.fn(payload, { app, at })
            } catch (error) {
              report(error, listener.app, 'listener', { event: name })
            }
          }
        })
    }

    const on = (name: string, fn: Listener['fn']) => {
      const listener: Listener = { fn, app }
      let set = listeners.get(name)
      if (!set) listeners.set(name, (set = new Set()))
      const added = set.add(listener)
      return () => {
        added.delete(listener)
        if (!added.size && listeners.get(name) === added) listeners.delete(name)
      }
    }

    const persist = (handle: Slice<unknown>, { storage, key = `mariner-lighthouse:${handle.key}` }: PersistOptions) => {
      const fail = (error: unknown) => report(error, app, 'persist', { key: handle.key })
      let store: Storage | undefined
      let saved: [unknown] | undefined
      try {
        store = storage === 'session' ? sessionStorage : localStorage
        const text = store.getItem(key)
        if (text !== null) saved = [JSON.parse(text)]
      } catch (error) {
        fail(error)
      }
      const target = store
      if (!target) return () => {}
      if (saved) writeAs('persist', handle, saved[0])
      return changes(handle, (value) => {
        try {
          if (value === undefined) return target.removeItem(key)
          const text = JSON.stringify(value)
          const lost = notJson(value)
          if (lost) throw new Error(`mariner lighthouse: "${handle.key}": JSON does not keep ${lost}`)
          target.setItem(key, text)
        } catch (error) {
          fail(error)
        }
      })
    }

    const sync = (handle: Slice<unknown>, options: SyncOptions = {}) => {
      const fail = (error: unknown) => report(error, app, 'sync', { key: handle.key })
      let channel: BroadcastChannel
      try {
        channel = new BroadcastChannel(options.channel ?? `mariner-lighthouse:${handle.key}`)
      } catch (error) {
        fail(error)
        return () => {}
      }
      // The value last taken from another tab: not sent back
      let received: unknown = channel
      channel.onmessage = ({ data }: MessageEvent<SyncMessage | null>) => {
        if (data?.lighthouse !== PROTOCOL || data.key !== handle.key || data.from === id) return
        try {
          writeAs('sync', handle, (received = data.value))
        } catch (error) {
          fail(error)
        }
      }
      const stop = changes(handle, (value) => {
        if (Object.is(value, received)) return
        try {
          channel.postMessage({ lighthouse: PROTOCOL, from: id, key: handle.key, value } satisfies SyncMessage)
        } catch (error) {
          fail(error)
        }
      })
      return () => {
        stop()
        channel.close()
      }
    }

    return {
      app,
      lighthouse,
      computed,
      effect: (fn: () => unknown) => effect(fn, app, 'effect'),
      batch,
      untracked,
      emit,
      on,
      persist,
      sync,
      inspect: () => runtime.inspect(),
    } as Lighthouse
  }

  const inspector: Inspector = {
    slices: () =>
      [...slices.values()].map((slice) => {
        const subscribers: AppCount[] = []
        const readers: AppCount[] = []
        for (const sub of subscribersOf(slice)) count(sub.kind === COMPUTED ? readers : subscribers, sub.app)
        const { key, owner, pending: value, writer, at } = slice
        return { key, owner, value, ...(at !== undefined && { writer, at }), subscribers, readers }
      }),
    log: () => entries.slice(),
    subscribe(listener) {
      watchers.add(listener)
      return () => {
        watchers.delete(listener)
      }
    },
    record(on) {
      recording = on
    },
    get recording() {
      return recording
    },
  }

  const runtime: LighthouseRuntime = {
    protocol: PROTOCOL,
    version: VERSION,
    forApp(app) {
      let api = apps.get(app)
      if (!api) apps.set(app, (api = bind(app)))
      return api
    },
    inspect() {
      if (!inspected) inspected = recording = true
      return inspector
    },
  }
  return runtime
}
