// One Lighthouse: the page's beacons, events and inspector on one reactive graph, and the functions each app uses
// (`forApp`). `index.ts` installs the first one created on the page and every copy of the module uses it
import type { LighthouseErrorDetail, LighthouseErrorInfo, MarinerPage } from '../navigator/types'
import { COMPUTED, createGraph, type SignalNode, subscribersOf } from './graph'
import type {
  AppCount,
  BeaconOptions,
  Inspector,
  Lighthouse,
  LighthouseRuntime,
  LogEntry,
  PersistOptions,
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
 * The names a beacon's own members take: an action named so is not one (`exports.ts` `BEACON_MEMBERS`, for the
 * usage reader; written out here so the core imports nothing: `exports.test.ts` checks they agree)
 */
export const MEMBERS: readonly string[] = ['key', 'owners', 'get', 'peek', 'set', 'update', 'subscribe', 'pending']

declare const __MARINER_DEV__: boolean | undefined
/**
 * False in Mariner's production build of the core (`server/shared/build-shared.ts` writes `__MARINER_DEV__` in), so its
 * minifier leaves every development check out (`DEV && dev()`). True in a development build, and in a copy another
 * bundler builds, where {@link dev} says
 */
const DEV = typeof __MARINER_DEV__ === 'boolean' ? __MARINER_DEV__ : true

/**
 * Development, as the app's bundler (or Mariner's shared build) wrote `process.env.NODE_ENV` in. A module nothing
 * replaced it in, in a browser, has no `process`: production. Asked as `DEV && dev()`
 */
export const dev = () => {
  try {
    return process.env.NODE_ENV !== 'production'
  } catch {
    return false
  }
}

const page = () => (globalThis as { __MARINER__?: MarinerPage }).__MARINER__

/** Where a failure was: the beacon's key (and the action's name), or the event's name */
type Where = { key?: string; action?: string; event?: string }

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
  if (!thrown && ((DEV && dev()) || !browser))
    console.error(`[mariner] lighthouse: ${info} failed`, { app, ...where }, error)
  if (!browser) return
  const release = app ? page()?.releases?.[app] : undefined
  const detail: LighthouseErrorDetail = { app, phase: 'lighthouse', error, info, ...where, ...(release && { release }) }
  document.dispatchEvent(new CustomEvent('mariner:error', { bubbles: true, detail }))
}

type Action = (current: unknown, ...args: unknown[]) => unknown

type Run = (context: { signal: AbortSignal }, ...args: unknown[]) => unknown

/** A task as a definition gives it: its function, or with `latest` the newest call aborting the one before */
type Task = Run | { latest?: boolean; run: Run }

/** The definition that won: its app, its owners, its actions, its tasks */
type Definition = {
  app: string | null
  owners: readonly string[] | null
  actions: Record<string, Action>
  tasks: Record<string, Task>
}

/** A handle of a beacon (one per app): its members, and a method per action and task name the page knows */
type Handle = Record<string, unknown>

/** A beacon: its signal, and what Lighthouse knows of it */
type BeaconNode = SignalNode & {
  key: string
  def?: Definition
  /** Who may `set` it (the definition's); null: anyone */
  owners: readonly string[] | null
  /** It has a value: a definition's `initial` gave it one, or a write */
  has: boolean
  /** The app of the last change, when, and the action (or the task) that made it */
  writer?: string | null
  at?: number
  action?: string
  /** Each app's handle, with its app: a name learned later becomes a method of each */
  handles: [Handle, string | null][]
  /** The names its handles have, every definition's and the import map's: true for a task's, false for an action's */
  names: Map<string, boolean>
  /** The calls of its tasks running now, whether there are any (`pending`), and each `latest` task's call */
  running: number
  busy: SignalNode
  latest: Map<string, AbortController>
}

type Listener = { fn: (payload: unknown, meta: { app: string | null; at: number }) => void; app: string | null }

type Source = 'init' | 'persist' | 'sync' | 'server'

/** What `sync` posts on its channel: `from` the page that posted it */
type SyncMessage = { lighthouse: number; from: string; key: string; value: unknown }

/** Counts one more for `app` */
const count = (counts: AppCount[], app: string | null) => {
  const found = counts.find((counted) => counted.app === app)
  if (found) found.count++
  else counts.push({ app, count: 1 })
}

/** The owners as a sorted list without repeats; null: none given (anyone) */
const ownersOf = (owner: string | readonly string[] | undefined) =>
  owner === undefined ? null : [...new Set(typeof owner === 'string' ? [owner] : owner)].sort()

const listed = (owners: readonly string[] | null) => (owners ? owners.join(', ') : 'none (anyone)')

/** A definition's names, for the warning about two that differ */
const namesOf = ({ actions, tasks }: Pick<Definition, 'actions' | 'tasks'>) => [
  ...Object.keys(actions),
  ...Object.keys(tasks),
]

/**
 * A new Lighthouse with a graph of its own. `notes`: the beacons' `initial` values, action and task names, in place of the
 * page's `window.__MARINER__.lighthouse` (a server's graphs take their renderer's). What the page's server rendered
 * with comes in through its `restore`
 */
export const createRuntime = (notes?: NonNullable<MarinerPage['lighthouse']>): LighthouseRuntime => {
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
  const beacons = new Map<string, BeaconNode>()
  const listeners = new Map<string, Set<Listener>>()
  const apps = new Map<string | null, Lighthouse>()
  /** App → key → what the server rendered the app's islands with (`restore`, for `serverValue`) */
  const seen = new Map<string | null, Map<string, unknown>>()
  /** This page, on `sync`'s channels: a message it posted is not its to take */
  const id = Math.random().toString(36).slice(2)

  let recording = page()?.lighthouse?.record === true
  let inspected = false
  const entries: LogEntry[] = []
  const watchers = new Set<(entry: LogEntry | undefined) => void>()

  /** Logs the entry and tells the inspector's listeners; `undefined`: a beacon made or defined */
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

  /**
   * Writes the value as `app`: its source (`init`, `persist`, `sync`, `server`) or its action for the log (a task's
   * with how long it ran)
   */
  const write = (
    beacon: BeaconNode,
    value: unknown,
    app: string | null,
    source?: Source,
    action?: string,
    ms?: number,
  ) => {
    if (DEV && dev()) deepFreeze(value)
    beacon.has = true
    const before = beacon.pending
    const same = Object.is(before, value)
    // A write of the same value changes nothing; an action call is logged all the same
    if (same && !action) return
    const at = Date.now()
    if (!same) {
      beacon.at = at
      beacon.writer = app
      beacon.action = action
    }
    if (recording) {
      const changed = same ? undefined : changedKeys(before, value)
      tell({
        type: 'write',
        key: beacon.key,
        app,
        at,
        ...(changed && { changed }),
        ...(source && { source }),
        ...(action && { action }),
        ...(ms !== undefined && { ms }),
        ...(same && { same: true as const }),
      })
    }
    if (!same) change(beacon, value)
  }

  /**
   * Whether `app` may `set` the beacon: the page, any app while it has no owners, else its owners. A refused write
   * is reported in every mode (the overlay, the page's monitoring); development throws it at the writer too
   */
  const allowed = (beacon: BeaconNode, app: string | null) => {
    const { owners, key } = beacon
    if (app === null || !owners || owners.includes(app)) return true
    const error = new Error(
      `mariner lighthouse: "${key}" is owned by ${owners.join(', ')}: ${app} may not set it (its actions it may call)`,
    )
    const thrown = DEV && dev()
    report(error, app, 'owner', { key }, thrown)
    if (thrown) throw error
    return false
  }

  /** Writes what the action `name` (or a task's update function) makes of the value, as `app`; false: it threw */
  const apply = (
    beacon: BeaconNode,
    name: string,
    action: Action,
    args: unknown[],
    app: string | null,
    ms?: number,
  ) => {
    const { key } = beacon
    let next: unknown
    try {
      next = untracked(() => action(peek(beacon), ...args))
    } catch (error) {
      report(error, app, 'action', { key, action: name })
      return false
    }
    if (DEV && dev() && next instanceof Promise) {
      console.warn(
        `[mariner] lighthouse: "${key}".${name}() wrote a promise: an action returns the next value itself; what has to wait is a task (tasks: { ${name}: async (…) => (current) => next })`,
      )
    }
    write(beacon, next, app, undefined, name, ms)
    return true
  }

  /** A call of one of the beacon's tasks starts (1) or ended (-1): `pending` is true while any runs */
  const running = (beacon: BeaconNode, by: number) => {
    change(beacon.busy, (beacon.running += by) > 0)
    if (watchers.size) tell()
  }

  /**
   * Runs the definition's task as `app`, then writes what its update function makes of the value at that moment, as
   * the call ends (one batch: whoever reads both sees them change together). True when it ran to its end; false when
   * it failed (reported, the value kept) or a newer call of a `latest` task aborted it (it ends at once). Never rejects
   */
  const perform = async (beacon: BeaconNode, name: string, task: Task, args: unknown[], app: string | null) => {
    const { run, latest = false } = typeof task === 'function' ? { run: task } : task
    const controller = new AbortController()
    const { signal } = controller
    const at = Date.now()
    if (latest) {
      beacon.latest.get(name)?.abort()
      beacon.latest.set(name, controller)
    }
    running(beacon, 1)
    let update: unknown
    try {
      update = await Promise.race([
        untracked(() => run({ signal }, ...args)),
        new Promise((resolve) => {
          signal.onabort = resolve
        }),
      ])
    } catch (error) {
      update = () => {
        throw error
      }
    }
    return batch(() => {
      running(beacon, -1)
      if (signal.aborted) return false
      if (latest) beacon.latest.delete(name)
      if (typeof update === 'function') return apply(beacon, name, update as Action, [], app, Date.now() - at)
      if (DEV && dev() && update !== undefined) {
        console.warn(
          `[mariner] lighthouse: "${beacon.key}".${name}() wrote nothing: a task returns a function, (current) => next (or nothing)`,
        )
      }
      return true
    })
  }

  /**
   * Calls the definition's action `name` as `app`, or its task (a promise): false, or a promise of it, when it did not
   * run. A name only noted as a task's (the app defining the beacon not loaded yet) gives a promise too
   */
  const call = (beacon: BeaconNode, name: string, args: unknown[], app: string | null) => {
    const { def, key } = beacon
    const own = <T>(of: Record<string, T> | undefined) => (of && Object.hasOwn(of, name) ? of[name] : undefined)
    const action = own(def?.actions)
    if (action) return apply(beacon, name, action, args, app)
    const task = own(def?.tasks)
    if (task) return perform(beacon, name, task, args, app)
    if (DEV && dev()) {
      console.warn(
        `[mariner] lighthouse: "${key}".${name}() did nothing: ${def ? 'its definition has no such action' : 'no app has defined it on the page yet'}`,
      )
    }
    return beacon.names.get(name) ? Promise.resolve(false) : false
  }

  /** The names (a task's: `task`) become methods of every handle of the beacon (those made later get them too) */
  const learn = (beacon: BeaconNode, names: Iterable<string>, task: boolean) => {
    for (const name of names) {
      if (MEMBERS.includes(name)) {
        if (DEV && dev()) console.warn(`[mariner] lighthouse: "${beacon.key}": an action may not be named ${name}`)
        continue
      }
      const known = beacon.names.has(name)
      beacon.names.set(name, task)
      if (known) continue
      for (const [handle, app] of beacon.handles) {
        handle[name] = (...args: unknown[]) => call(beacon, name, args, app)
      }
    }
  }

  /**
   * The beacon `key`, made when the page has none: its value the `initial` the import map carries for it (else
   * undefined), its methods the action and task names the map knows, until an app defines it
   */
  const beaconOf = (key: string, app: string | null) => {
    let beacon = beacons.get(key)
    if (!beacon) {
      const noted = notes ?? page()?.lighthouse
      const value = noted?.initial && Object.hasOwn(noted.initial, key) ? noted.initial[key] : undefined
      if (DEV && dev()) deepFreeze(value)
      const made = Object.assign(signal(value, app), {
        key,
        owners: null,
        has: false,
        handles: [],
        names: new Map(),
        running: 0,
        busy: signal(false, app),
        latest: new Map(),
      })
      beacons.set(key, (beacon = made))
      learn(beacon, noted?.tasks?.[key] ?? [], true)
      learn(beacon, noted?.actions?.[key] ?? [], false)
      if (watchers.size) tell()
    }
    return beacon
  }

  const bind = (app: string | null): Lighthouse => {
    const own = new Map<string, Handle>()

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

    const readable = (get: () => unknown, peek: () => unknown, where?: Where) => ({
      get,
      peek,
      subscribe: (fn: (value: unknown) => void) => subscribe(get, fn, where),
    })

    /** `fn` with each value the beacon takes after the one it has now */
    const changes = (beacon: BeaconNode, fn: (value: unknown) => void) => {
      let first = true
      return subscribe(
        () => read(beacon),
        (value) => (first ? (first = false) : fn(value)),
        { key: beacon.key },
      )
    }

    const handleOf = (beacon: BeaconNode) => {
      let handle = own.get(beacon.key)
      if (handle) return handle
      const { key, busy } = beacon
      const of = (node: SignalNode) =>
        readable(
          () => read(node),
          () => peek(node),
          { key },
        )
      handle = {
        ...of(beacon),
        key,
        get owners() {
          return beacon.owners
        },
        pending: of(busy),
        set: (value: unknown) => {
          if (allowed(beacon, app)) write(beacon, value, app)
        },
        update: (fn: (current: unknown) => unknown) => {
          if (allowed(beacon, app))
            write(
              beacon,
              untracked(() => fn(peek(beacon))),
              app,
            )
        },
      }
      for (const name of beacon.names.keys()) handle[name] = (...args: unknown[]) => call(beacon, name, args, app)
      beacon.handles.push([handle, app])
      own.set(key, handle)
      return handle
    }

    /** `persist`: the stored value set now (the definer's write), then each change stored */
    const keep = (beacon: BeaconNode, options: 'local' | 'session' | PersistOptions) => {
      const { storage, key = `mariner-lighthouse:${beacon.key}` } =
        typeof options === 'string' ? { storage: options } : options
      const fail = (error: unknown) => report(error, app, 'persist', { key: beacon.key })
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
      if (!target) return
      if (saved) write(beacon, saved[0], app, 'persist')
      changes(beacon, (value) => {
        try {
          if (value === undefined) return target.removeItem(key)
          const text = JSON.stringify(value)
          const lost = notJson(value)
          if (lost) throw new Error(`mariner lighthouse: "${beacon.key}": JSON does not keep ${lost}`)
          target.setItem(key, text)
        } catch (error) {
          fail(error)
        }
      })
    }

    /** `sync`: each change posted to the page's other tabs, theirs written here (not posted back) */
    const share = (beacon: BeaconNode, options: SyncOptions) => {
      const fail = (error: unknown) => report(error, app, 'sync', { key: beacon.key })
      let channel: BroadcastChannel
      try {
        // A property of globalThis: a server build's Node polyfills (unenv's, for Workers) replace the bare name
        channel = new globalThis.BroadcastChannel(options.channel ?? `mariner-lighthouse:${beacon.key}`)
      } catch (error) {
        return fail(error)
      }
      // The value last taken from another tab: not sent back
      let received: unknown = channel
      channel.onmessage = ({ data }: MessageEvent<SyncMessage | null>) => {
        if (data?.lighthouse !== PROTOCOL || data.key !== beacon.key || data.from === id) return
        try {
          write(beacon, (received = data.value), app, 'sync')
        } catch (error) {
          fail(error)
        }
      }
      changes(beacon, (value) => {
        if (Object.is(value, received)) return
        try {
          channel.postMessage({ lighthouse: PROTOCOL, from: id, key: beacon.key, value } satisfies SyncMessage)
        } catch (error) {
          fail(error)
        }
      })
    }

    const defineBeacon = (
      key: string,
      options: BeaconOptions<unknown, Record<string, Action>, Record<string, never>>,
    ) => {
      const beacon = beaconOf(key, app)
      const owners = ownersOf(options.owner)
      const actions = (options.actions ?? {}) as Record<string, Action>
      const tasks = (options.tasks ?? {}) as Record<string, Task>
      const def = beacon.def
      if (DEV && dev()) {
        for (const name in tasks) {
          if (Object.hasOwn(actions, name)) {
            console.warn(`[mariner] lighthouse: "${key}": ${name} is an action and a task: calls run the action`)
          }
        }
      }
      const refuse = (why: string) => report(new Error(`mariner lighthouse: "${key}": ${why}`), app, 'owner', { key })
      if (!def) {
        beacon.def = { app, owners, actions, tasks }
        beacon.owners = owners
        if (app !== null && owners && !owners.includes(app)) {
          refuse(`${app} defines it, but its owners (${listed(owners)}) leave ${app} out`)
        }
        if (!beacon.has) write(beacon, options.initial, app, 'init')
        if (options.persist) keep(beacon, options.persist)
        if (options.sync) share(beacon, options.sync === true ? {} : options.sync)
      } else if (app === def.app) {
        // The same app again (its module run again: a hot update): its latest actions, tasks and owners
        def.actions = actions
        def.tasks = tasks
        def.owners = beacon.owners = owners
      } else if (app !== null && (listed(owners) !== listed(def.owners) || !owners?.includes(app))) {
        refuse(
          `${app} defines it with owners ${listed(owners)}, ${def.app ?? 'the page'} with ${listed(def.owners)}: every app defining a beacon must be one of its owners and list the same ones`,
        )
      } else if (DEV && dev() && namesOf({ actions, tasks }).sort().join() !== namesOf(def).sort().join()) {
        console.warn(
          `[mariner] lighthouse: "${key}": ${app ?? 'the page'} defines the actions ${namesOf({ actions, tasks }).join(', ') || 'none'}, ${def.app ?? 'the page'} (whose definition runs) ${namesOf(def).join(', ') || 'none'}`,
        )
      }
      learn(beacon, Object.keys(tasks), true)
      learn(beacon, Object.keys(actions), false)
      if (watchers.size) tell()
      return handleOf(beacon)
    }

    const computed = (fn: () => unknown) => {
      const computed = node(fn, app)
      return readable(
        () => readComputed(computed, true),
        () => readComputed(computed, false),
      )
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

    return {
      app,
      defineBeacon,
      lighthouse: (key: string) => handleOf(beaconOf(key, app)),
      computed,
      effect: (fn: () => unknown) => effect(fn, app, 'effect'),
      batch,
      untracked,
      emit,
      on,
      inspect: () => runtime.inspect(),
    } as unknown as Lighthouse
  }

  const inspector: Inspector = {
    beacons: () =>
      [...beacons.values()].map((beacon) => {
        const subscribers: AppCount[] = []
        const readers: AppCount[] = []
        for (const sub of subscribersOf(beacon)) count(sub.kind === COMPUTED ? readers : subscribers, sub.app)
        const { key, def, owners, pending: value, writer, at, action, names, running } = beacon
        const noted = (task: boolean) => [...names.keys()].filter((name) => names.get(name) === task)
        return {
          key,
          defined: !!def,
          ...(def && { definer: def.app }),
          owners,
          actions: def ? Object.keys(def.actions) : noted(false),
          tasks: def ? Object.keys(def.tasks) : noted(true),
          pending: running,
          value,
          ...(at !== undefined && { writer, at, ...(action && { action }) }),
          subscribers,
          readers,
        }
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
    restore(app, state = {}, read = []) {
      if (app) seen.set(app, new Map([...(seen.get(app) ?? []), ...Object.entries(state), ...read]))
      // Written as the page's server's: a definition keeps them (it writes `initial` only to a beacon without a value)
      for (const key in state) write(beaconOf(key, null), state[key], null, 'server')
    },
    serverValue(app, key) {
      const values = seen.get(app)
      return values?.has(key) ? { value: values.get(key) } : undefined
    },
  }
  return runtime
}
