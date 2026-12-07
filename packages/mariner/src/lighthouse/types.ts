// Lighthouse's public types. Type-only: the core entry (`index.ts`) imports nothing at run time
import type { LighthouseErrorDetail, LighthouseErrorInfo } from '../navigator/types'

export type { LighthouseErrorDetail, LighthouseErrorInfo }

declare global {
  /**
   * The page's slices by key, for typed slices: `declare global { interface MarinerState { cart: Cart } }`. A key
   * declared here is typed everywhere (`lighthouse('cart')` is a `Slice<Cart | undefined>`); any other key takes an
   * explicit type (`lighthouse<Cart>('cart')`) or is `unknown`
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

/** Stops what returned it (a subscription, an effect, a listener, `persist`, `sync`); calling it again does nothing */
export type Stop = () => void

/**
 * Something to read and subscribe to: a slice or a `computed`. `get` reads it and, inside an `effect` or a
 * `computed`, makes it a dependency; `peek` only reads it. `subscribe(fn)` is the Svelte store contract: `fn`
 * runs at once with the value, then after each change (`Object.is`), until the returned function is called
 */
export type Readable<T> = {
  get(): T
  peek(): T
  subscribe(fn: (value: T) => void): Stop
}

/**
 * One slice of the page's state: a single value under `key`, shared by every app on the page. Shallow: `set`
 * replaces the value and notifies its readers when it is another value (`Object.is`); a change made inside the
 * value (`cart.items.push(…)`) notifies no one, and in development throws (values are deep-frozen there). Write a
 * new value instead (`update((cart) => ({ ...cart, items: [...cart.items, item] }))`, or Immer's `produce`)
 */
export type Slice<T> = Readable<T> & {
  readonly key: string
  /** The app that owns the slice: only it (and the page itself, unattributed) may write it. null: anyone */
  readonly owner: string | null
  set(value: T): void
  /** `set(fn(current))`, `fn` untracked */
  update(fn: (current: T) => T): void
}

/** A value derived from slices (or other computeds): computed when read, again only after what it read changed */
export type Computed<T> = Readable<T>

/**
 * `lighthouse(key, init, options)`. `owner`: claim the slice for the attributed app (`true`, see `forApp`) or the
 * app named. Once owned, a write from another app is refused: a `mariner:error` with `info: 'owner'` and the value
 * stays (development also throws it at the writer); the page's own writes (unattributed) are not. A second,
 * different claim is reported the same way and ignored
 */
export type SliceOptions = { owner?: true | string }

/** What an event listener gets besides the payload: the emitting app (null: unattributed) and when (`Date.now()`) */
export type EventMeta = { app: string | null; at: number }

/** `persist`'s options: the storage, and the storage key (default `mariner-lighthouse:{slice key}`) */
export type PersistOptions = { storage: 'local' | 'session'; key?: string }

/** `sync`'s options: the `BroadcastChannel`'s name (default `mariner-lighthouse:{slice key}`) */
export type SyncOptions = { channel?: string }

/** An app's count of something, in `inspect()` (null: unattributed) */
export type AppCount = { app: string | null; count: number }

/** A slice as `inspect()` sees it now */
export type SliceInfo = {
  key: string
  owner: string | null
  /** The value last set (undefined: none yet) */
  value: unknown
  /** The app that last changed it, and when (`Date.now()`); undefined: never written */
  writer?: string | null
  at?: number
  /** The effects and subscriptions reading it, by app */
  subscribers: AppCount[]
  /** The computeds reading it (while something reads them, or since they were last read), by app */
  readers: AppCount[]
}

/**
 * An entry of `inspect()`'s log: a change of a slice (`changed`: the top-level keys whose value changed, when the
 * old and the new value are plain objects; `source`: a write `init`, `persist` or `sync` made) or an event
 */
export type LogEntry =
  | {
      type: 'write'
      key: string
      app: string | null
      at: number
      changed?: string[]
      source?: 'init' | 'persist' | 'sync'
    }
  | { type: 'event'; name: string; app: string | null; at: number }

/**
 * What `inspect()` gives (the overlay, tests): the slices now, the log (the last 100 writes and events, oldest
 * first) while recording, `subscribe(listener)` for each new entry (and `undefined` when a slice is created or
 * claimed), and `record(on)`. Recording starts with the first `inspect()` (or the page's
 * `window.__MARINER__.lighthouse.record`); nothing is logged before
 */
export type Inspector = {
  slices(): SliceInfo[]
  log(): LogEntry[]
  subscribe(listener: (entry: LogEntry | undefined) => void): Stop
  record(on: boolean): void
  readonly recording: boolean
}

/**
 * Lighthouse, as one app (or the page) uses it: `mariner-fe/lighthouse`'s functions are the page's (unattributed),
 * `forApp(app)` gives the same functions attributed to `app` (writes, emits, slices it creates or claims, effects,
 * computeds, subscriptions and listeners: their errors and `inspect()` name it)
 */
export type Lighthouse = {
  /** The app this is attributed to; null: the page */
  readonly app: string | null
  /**
   * The slice `key`, the same one for every app on the page. `init` gives its first value when it has none yet (the
   * first app to create it wins); without one (or before any app gave it one) its value is `undefined`, so an app
   * may read a slice before the app owning it loaded. Typed: a key `MarinerState` declares has its type (`T | undefined`
   * without `init`), any other one the explicit type (`lighthouse<Cart>('cart')`) or `unknown`
   */
  lighthouse<K extends keyof MarinerState>(
    key: K,
    init: () => MarinerState[K],
    options?: SliceOptions,
  ): Slice<MarinerState[K]>
  lighthouse<K extends keyof MarinerState>(
    key: K,
    init?: () => MarinerState[K],
    options?: SliceOptions,
  ): Slice<MarinerState[K] | undefined>
  lighthouse<T = unknown, K extends string = string>(
    key: UndeclaredKey<K>,
    init: () => T,
    options?: SliceOptions,
  ): Slice<T>
  lighthouse<T = unknown, K extends string = string>(
    key: UndeclaredKey<K>,
    init?: () => T,
    options?: SliceOptions,
  ): Slice<T | undefined>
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
  /**
   * Keeps the slice in `localStorage` or `sessionStorage` (as JSON): a stored value is set at once, then each change
   * is stored (`undefined` removes it). A value JSON does not keep (a `Map`, a `Date`, a class, `NaN`, a cycle) is
   * not stored: a `mariner:error` with `info: 'persist'`
   */
  persist<T>(slice: Slice<T>, options: PersistOptions): Stop
  /**
   * Shares the slice's changes with the page's other tabs (`BroadcastChannel`): each change goes to them whole,
   * theirs are set here (the last write wins); what came from another tab is not sent back. A value that cannot be
   * cloned is not sent: a `mariner:error` with `info: 'sync'`
   */
  sync<T>(slice: Slice<T>, options?: SyncOptions): Stop
  /** The page's slices and its log (see {@link Inspector}); the first call starts recording */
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
  forApp(app: string | null): Lighthouse
  /** The page's inspector; the first call starts recording */
  inspect(): Inspector
}
