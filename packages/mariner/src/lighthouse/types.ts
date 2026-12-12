// Lighthouse's public types. Type-only: the core entry (`index.ts`) imports nothing at run time
import type { LighthouseErrorDetail, LighthouseErrorInfo } from '../navigator/types'

export type { LighthouseErrorDetail, LighthouseErrorInfo }

declare global {
  /**
   * The page's beacons by key, for typed reads from any app: the app defining one declares it in one line,
   * `declare global { interface MarinerState { cart: typeof cart } }`, which type generation carries to the other
   * apps (`.mariner/mariner.d.ts`): `lighthouse('cart')` is then the beacon with its value, actions and tasks. A key
   * may also be declared with its value's type alone (`cart: CartItem[]`: a beacon without actions). Any other key
   * takes explicit types (`lighthouse<Cart>('cart')`) or is `unknown`
   */
  // oxlint-disable-next-line typescript/consistent-type-definitions -- merged by the apps' declarations
  interface MarinerState {}

  /**
   * The page's events by name, with their payloads: `declare global { interface MarinerEvents { 'cart:add': Item } }`
   * (`void` for none). Any other name takes an explicit payload type or is `unknown`
   */
  // oxlint-disable-next-line typescript/consistent-type-definitions -- merged by the apps' declarations
  interface MarinerEvents {}
}

/** `K` unless `MarinerState` declares it: a declared key takes its declared type, never another one */
export type UndeclaredKey<K extends string> = K extends keyof MarinerState ? never : K

/** `N` unless `MarinerEvents` declares it */
export type UndeclaredEvent<N extends string> = N extends keyof MarinerEvents ? never : N

/** An event's payload argument: optional when the payload is `void` (or `undefined`) */
export type PayloadArgs<P> = [P] extends [void] ? [payload?: P] : [payload: P]

/** Stops what returned it (a subscription, an effect, a listener); calling it again does nothing */
export type Stop = () => void

/**
 * Something to read and subscribe to: a beacon or a `computed`. `get` reads it and, inside an `effect` or a
 * `computed`, makes it a dependency; `peek` only reads it. `subscribe(fn)` is the Svelte store contract: `fn`
 * runs at once with the value, then after each change (`Object.is`), until the returned function is called
 */
export type Readable<T> = {
  get(): T
  peek(): T
  subscribe(fn: (value: T) => void): Stop
}

/**
 * A beacon's actions: each takes the current value (and what the caller passes) and returns the next one,
 * synchronously, without changing the value it got (`(items, item) => [...items, item]`)
 */
export type BeaconActions<T> = Record<string, (current: T, ...args: never) => T>

/** No actions */
export type NoActions = Record<never, never>

/**
 * The actions `defineBeacon` was given, as its beacon has them: none when it was given none (a type parameter
 * without a default, so TypeScript types each action's `current` from `initial`)
 */
export type DefinedActions<T, A> = BeaconActions<T> extends A ? NoActions : A

/** What an action takes after the current value */
export type ActionArgs<F> = F extends (current: never, ...args: infer P) => unknown ? P : never

/** The names a beacon's own members take: no action or task may have one */
export type BeaconMember = 'key' | 'owners' | 'get' | 'peek' | 'set' | 'update' | 'subscribe' | 'pending'

/**
 * The actions as a beacon offers them: `cart.add(item)` runs the definition's `add` with the current value and
 * writes what it returns. True when it ran; false when it did not (no app has defined the beacon on the page yet,
 * the definition has no such action, or it threw: a `mariner:error` with `info: 'action'`)
 */
export type ActionMethods<A> = { readonly [K in keyof A]: (...args: ActionArgs<A[K]>) => boolean }

/**
 * What a task gets before the caller's arguments. `signal`: aborted when a newer call of a `latest` task takes over
 * (pass it to `fetch`); never for any other task
 */
export type TaskContext = { readonly signal: AbortSignal }

/** What a task resolves to: the next value from the value at that moment, not from the one the call began with */
export type TaskUpdate<T> = (current: T) => T

/**
 * A task: an action that has to wait. It takes a {@link TaskContext} (and what the caller passes) and resolves to a
 * function making the next value (`(items) => [...items, item]`), or to nothing when there is nothing to change
 */
export type BeaconTask<T> = (context: TaskContext, ...args: never) => Promise<TaskUpdate<T> | void>

/**
 * A beacon's tasks, each a function or, for a call that takes over from the one before, `{ latest: true, run }`: a
 * newer call of the same task, from any app, aborts the one still running. Without it, calls that overlap all run, and
 * each changes the value as it ends
 */
export type BeaconTasks<T> = Record<string, BeaconTask<T> | { latest?: boolean; run: BeaconTask<T> }>

/** No tasks (written out, not `NoActions`: declarations print the name) */
export type NoTasks = Record<never, never>

/** The tasks `defineBeacon` was given, as its beacon has them: none when it was given none */
export type DefinedTasks<T, K> = BeaconTasks<T> extends K ? NoTasks : K

/** What a task takes after its context */
export type TaskArgs<F> = F extends { run: infer R }
  ? TaskArgs<R>
  : F extends (context: never, ...args: infer P) => unknown
    ? P
    : never

/**
 * The tasks as a beacon offers them: `await cart.addById('42')` runs the definition's `addById` and writes what its
 * function makes of the value. The promise never rejects: true when the task ran to its end; false when it did not (no
 * app has defined the beacon on the page yet, the definition has no such task, a newer call took over, or it failed: a
 * `mariner:error` with `info: 'action'`, the value kept)
 */
export type TaskMethods<K> = { readonly [N in keyof K]: (...args: TaskArgs<K[N]>) => Promise<boolean> }

/**
 * A beacon: one value under `key`, shared by every app on the page (one signal of the page's graph), with its
 * actions and tasks. Shallow: `set` replaces the value and notifies its readers when it is another value (`Object.is`); a
 * change made inside the value (`items.push(…)`) notifies no one, and in development throws (values are
 * deep-frozen there). Write a new value instead (an action, `update`, or Immer's `produce` in one).
 *
 * Any app may call its actions and tasks. `set` and `update` are for its owners (and the page itself, unattributed):
 * another app's direct write is refused (a `mariner:error` with `info: 'owner'`; development throws it at the writer)
 */
export type Beacon<T, A = NoActions, K = NoTasks> = Readable<T> &
  ActionMethods<A> &
  TaskMethods<K> & {
    readonly key: string
    /** The apps that may `set` and `update` it (anyone may call its actions and tasks); null: anyone */
    readonly owners: readonly string[] | null
    /** True while a call of one of its tasks runs, whichever app made it; the value stays what it was meanwhile */
    readonly pending: Readable<boolean>
    set(value: T): void
    /** `set(fn(current))`, `fn` untracked */
    update(fn: (current: T) => T): void
  }

/** What `defineBeacon` keeps the value in: `localStorage` or `sessionStorage`, under `key` */
export type PersistOptions = { storage: 'local' | 'session'; key?: string }

/** The `BroadcastChannel` `defineBeacon`'s `sync` shares the value on */
export type SyncOptions = { channel?: string }

/**
 * `defineBeacon(key, options)`: its first value, who may write it directly, where it is kept, its actions and its tasks.
 * The first definition on the page wins: its `initial`, its actions and tasks, its `persist` and `sync`
 */
export type BeaconOptions<T, A, K = NoTasks> = {
  /**
   * The value until something else is written (a value, not a factory). A JSON literal (`[]`, `{ open: false }`,
   * `0`, `'light'`, `[] as CartItem[]`) also reaches the page's import map, so another app reads it before the
   * defining app loads; anything else is `undefined` to them until then
   */
  initial: T
  /**
   * The apps that may `set` and `update` the beacon (the page itself always may): one name or a list. Every app
   * defining the beacon must be in it and give the same list (shared ownership). Omitted: anyone may write it
   */
  owner?: string | readonly string[]
  /**
   * Keeps the value in `localStorage` (`'local'`) or `sessionStorage` (`'session'`) as JSON, under
   * `mariner-lighthouse:{key}` (or `{ storage, key }`): a stored value is set when the beacon is defined, then each
   * change is stored (`undefined` removes it). A value JSON does not keep (a `Map`, a `Date`, a class, `NaN`, a
   * cycle) is not stored: a `mariner:error` with `info: 'persist'`
   */
  persist?: 'local' | 'session' | PersistOptions
  /**
   * Shares the value with the page's other tabs (`BroadcastChannel` `mariner-lighthouse:{key}`, or `{ channel }`):
   * each change goes to them whole, theirs are set here (the last write wins); what came from another tab is not
   * sent back. A value that cannot be cloned is not sent: a `mariner:error` with `info: 'sync'`
   */
  sync?: boolean | SyncOptions
  /**
   * The beacon's actions, `(current, ...args) => next`: any app on the page may call them (`cart.add(item)`,
   * `lighthouse('cart').add(item)`), and they run this code. The write is the caller's, logged with the action's
   * name. An action named like a member of the beacon (`set`, `get`, …) is not one
   */
  actions?: A & { readonly [N in BeaconMember]?: never }
  /**
   * The beacon's tasks, the actions that have to wait: `async ({ signal }, ...args) => (current) => next`. Any app may
   * call them as it calls an action and gets a promise of whether it ran; `pending` is true meanwhile. The write, as the
   * task ends, is the caller's, logged with the task's name. `{ latest: true, run }`: a newer call aborts the one before
   */
  tasks?: K & { readonly [N in BeaconMember]?: never }
}

/** `[V]` when it is a beacon, else a beacon of it: how `MarinerState` declares a key (`typeof cart`, or a value) */
type BeaconLike = { readonly key: string; readonly owners: readonly string[] | null; peek(): unknown }

/** The beacon `MarinerState` declares for `key`: the one declared (`typeof cart`), or a beacon of the value declared */
export type StateBeacon<K extends keyof MarinerState> = [MarinerState[K]] extends [BeaconLike]
  ? MarinerState[K]
  : Beacon<MarinerState[K]>

/** The value of a beacon (or of anything `Readable`) */
export type ValueOf<B> = B extends Readable<infer T> ? T : never

/** A value derived from beacons (or other computeds): computed when read, again only after what it read changed */
export type Computed<T> = Readable<T>

/** What an event listener gets besides the payload: the emitting app (null: unattributed) and when (`Date.now()`) */
export type EventMeta = { app: string | null; at: number }

/** An app's count of something, in `inspect()` (null: unattributed) */
export type AppCount = { app: string | null; count: number }

/** A beacon as `inspect()` sees it now */
export type BeaconInfo = {
  key: string
  /** Defined on the page (false: read or called before any app defined it) */
  defined: boolean
  /** The app whose definition won (null: the page); undefined: not defined */
  definer?: string | null
  /** Who may `set` it (null: anyone) */
  owners: readonly string[] | null
  /** Its actions, as the definition that won has them (before one, the names the import map notes) */
  actions: string[]
  /** Its tasks, alike */
  tasks: string[]
  /** How many calls of its tasks run now */
  pending: number
  /** The value last set (undefined: none yet; before a definition, the import map's `initial`) */
  value: unknown
  /** The app that last changed it, when, and with which action; undefined: never written */
  writer?: string | null
  at?: number
  action?: string
  /** The effects and subscriptions reading it, by app */
  subscribers: AppCount[]
  /** The computeds reading it (while something reads them, or since they were last read), by app */
  readers: AppCount[]
}

/**
 * An entry of `inspect()`'s log: a write of a beacon (`changed`: the top-level keys whose value changed, when the
 * old and the new value are plain objects; `source`: a write the definition's `initial`, `persist` or `sync` made,
 * or `server`: the value the page's server rendered with, restored from its state script; `action`: the action or the
 * task that wrote it, called by `app`; `ms`: how long the task ran before it wrote; `same`: a call that left the value
 * as it was) or an event
 */
export type LogEntry =
  | {
      type: 'write'
      key: string
      app: string | null
      at: number
      changed?: string[]
      source?: 'init' | 'persist' | 'sync' | 'server'
      action?: string
      ms?: number
      same?: true
    }
  | { type: 'event'; name: string; app: string | null; at: number }

/**
 * What `inspect()` gives (the overlay, tests): the beacons now, the log (the last 100 writes, action calls and
 * events, oldest first) while recording, `subscribe(listener)` for each new entry (and `undefined` when a beacon is
 * made or defined, or a call of a task starts or ends), and `record(on)`. Recording starts with the first `inspect()` (or the page's
 * `window.__MARINER__.lighthouse.record`); nothing is logged before
 */
export type Inspector = {
  beacons(): BeaconInfo[]
  log(): LogEntry[]
  subscribe(listener: (entry: LogEntry | undefined) => void): Stop
  record(on: boolean): void
  readonly recording: boolean
}

/**
 * Lighthouse, as one app (or the page) uses it: `mariner-fe/lighthouse`'s functions are the page's (unattributed),
 * `forApp(app)` gives the same functions attributed to `app` (its definitions, writes, action calls, emits, effects,
 * computeds, subscriptions and listeners: their errors and `inspect()` name it)
 */
export type Lighthouse = {
  /** The app this is attributed to; null: the page */
  readonly app: string | null
  /**
   * Defines the beacon `key` where it is owned, and returns it: its `initial`, who may write it directly
   * (`owner`), where it is kept (`persist`, `sync`), its actions and its tasks. The first definition on the page wins; another
   * app may define it too when both are listed owners with the same list (a mismatch is a `mariner:error` with
   * `info: 'owner'`). Declare it for the other apps with `declare global { interface MarinerState { key: typeof beacon } }`
   */
  defineBeacon<T, A extends BeaconActions<T>, K extends BeaconTasks<T>>(
    key: string,
    options: BeaconOptions<T, A, K>,
  ): Beacon<T, DefinedActions<T, A>, DefinedTasks<T, K>>
  /**
   * The beacon `key` from any app: its value (before any app defined it, the `initial` the page's import map
   * carries, else `undefined`), its actions and tasks (run by the definition) and, for its owners, `set`/`update`. Typed
   * by `MarinerState`; any other key takes explicit types (`lighthouse<Cart, CartActions, CartTasks>('cart')`) or is
   * `unknown`
   */
  lighthouse<K extends keyof MarinerState>(key: K): StateBeacon<K>
  lighthouse<T = unknown, A = NoActions, S = NoTasks, K extends string = string>(key: UndeclaredKey<K>): Beacon<T, A, S>
  /** A value derived from what `fn` reads with `get()`: lazy (computed when read) and cached until that changes */
  computed<T>(fn: () => T): Computed<T>
  /**
   * Runs `fn` now and again after anything it read with `get()` changed (once per `batch`). `fn` may return a
   * cleanup function, run before each re-run and when stopped. An error is reported (`mariner:error`), never thrown to the
   * writer. An effect created inside another one is independent: return its stop function as the cleanup to tie them
   */
  effect(fn: () => void): Stop
  /** Runs `fn` and returns its result; the effects and subscriptions its writes concern run once, at its end */
  batch<T>(fn: () => T): T
  /** Runs `fn` and returns its result, its reads no dependency of the effect or computed running it */
  untracked<T>(fn: () => T): T
  /** Calls the event's listeners with `payload` (not stored, not frozen) */
  emit<N extends keyof MarinerEvents>(name: N, ...payload: PayloadArgs<MarinerEvents[N]>): void
  emit<T = unknown, N extends string = string>(name: UndeclaredEvent<N>, payload?: T): void
  /** Calls `listener` for each `emit(name, …)` until the returned function is called */
  on<N extends keyof MarinerEvents>(name: N, listener: (payload: MarinerEvents[N], meta: EventMeta) => void): Stop
  on<T = unknown, N extends string = string>(
    name: UndeclaredEvent<N>,
    listener: (payload: T, meta: EventMeta) => void,
  ): Stop
  /** The page's beacons and its log (see {@link Inspector}); the first call starts recording */
  inspect(): Inspector
}

/**
 * What the first copy of `mariner-fe/lighthouse` to run installs at `globalThis[Symbol.for('mariner.lighthouse')]`,
 * and every later copy uses instead of its own (one reactive graph per page, whatever bundled each app). `protocol`:
 * what this object offers; a copy expecting another one warns and keeps its own. `version`: the mariner-fe version
 * of the copy that installed it
 */
export type LighthouseRuntime = {
  readonly protocol: number
  readonly version: string
  /** The functions attributed to `app` (null: the page), one object per app */
  forApp(app: string | null, options?: AppOptions): Lighthouse
  /** The page's inspector; the first call starts recording */
  inspect(): Inspector
  /**
   * What the page's server rendered `app`'s islands with for the beacon `key` (`serverValue`): `{ value }`, undefined
   * when it noted none. Optional: a runtime installed by an older copy has none
   */
  serverValue?(app: string | null, key: string): { value: unknown } | undefined
  /**
   * Takes what the page's server rendered `app`'s islands with, as its state script holds it: `state` (what its renders
   * wrote) written as the server's values (`source: 'server'`), and with `seen` (`[key]` for `undefined`, `[key,
   * value]`) kept for `serverValue`. The runtime does it for every script in the page when it is installed; the island
   * runtime for a script a streamed result brings later (server rendering, experimental). Optional: a runtime installed
   * by an older copy has none
   */
  restore?(app: string | null, state?: Record<string, unknown>, seen?: readonly (readonly [string, unknown])[]): void
  /**
   * A server's runtime (`mariner-fe/server`'s `installServerRuntimes()`): one graph per page view it renders, not
   * one per process
   */
  readonly scoped?: boolean
}

/**
 * What `forApp(app, options)` may be told besides the app. `source`: the module the calls come from (a server
 * module's URL: the build's facade passes it), which a server's runtime keeps definitions by, so a page view uses the
 * definitions of the release it renders; the browser's runtime ignores it
 */
export type AppOptions = { source?: string }
