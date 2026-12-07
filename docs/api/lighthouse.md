# Lighthouse API

The page-wide store and event hub: `mariner-fe/lighthouse` (the core), `mariner-fe/lighthouse/vue` and `mariner-fe/lighthouse/react` (the bindings). See the [Lighthouse guide](../guide/lighthouse) for how to use it.

```ts
import {
  lighthouse,
  computed,
  effect,
  batch,
  untracked,
  emit,
  on,
  persist,
  sync,
  inspect,
  forApp,
} from 'mariner-fe/lighthouse'
import { useLighthouse, useLighthouseEvent } from 'mariner-fe/lighthouse/vue'
import { useLighthouse, useLighthouseEvent } from 'mariner-fe/lighthouse/react'
```

In an app built by Mariner, the core's functions are attributed to the app (the build binds them to its name); on the host page, through the import map, they are the page's (unattributed, `app: null`).

## lighthouse

```ts
function lighthouse<K extends keyof MarinerState>(
  key: K,
  init: () => MarinerState[K],
  options?: SliceOptions,
): Slice<MarinerState[K]>
function lighthouse<K extends keyof MarinerState>(
  key: K,
  init?: () => MarinerState[K],
  options?: SliceOptions,
): Slice<MarinerState[K] | undefined>
function lighthouse<T = unknown>(key: string, init: () => T, options?: SliceOptions): Slice<T>
function lighthouse<T = unknown>(key: string, init?: () => T, options?: SliceOptions): Slice<T | undefined>

type SliceOptions = { owner?: true | string }
```

The slice `key`, the same one for every app on the page. It is created on the first call (value `undefined`); `init` runs (untracked) only while the slice has no value: the first app to give one wins. A key declared in [`MarinerState`](#marinerstate-and-marinerevents) has its declared type and takes no other; any other key takes the explicit type or is `unknown`.

`owner`: `true` claims the slice for the calling app, a string for the app named. Once owned, a write from another app is refused (the value stays; a [`mariner:error`](#errors) with `info: 'owner'`; development also throws it); the page's writes are not. A second, different claim is reported and ignored.

### Slice

```ts
type Slice<T> = {
  readonly key: string
  readonly owner: string | null
  get(): T // a dependency inside effect/computed
  peek(): T // never a dependency
  set(value: T): void // notifies when !Object.is(old, new)
  update(fn: (current: T) => T): void // set(fn(peek())), fn untracked
  subscribe(fn: (value: T) => void): () => void // now, then after each change
}
```

Shallow: `set` replaces the value; a change inside it notifies no one. In development every value set is deep-frozen (plain objects and arrays).

## computed

```ts
function computed<T>(fn: () => T): Readable<T>

type Readable<T> = { get(): T; peek(): T; subscribe(fn: (value: T) => void): () => void }
```

A value derived from what `fn` reads with `get()`: computed when read, cached until one of those changes. An error in `fn` is thrown to whoever reads it (a subscriber's read: a `mariner:error` with `info: 'computed'`).

## effect

```ts
function effect(fn: () => void | (() => void)): () => void
```

Runs `fn` now and again after anything it read with `get()` changed (once per `batch`). A function `fn` returns is its cleanup, run before each re-run and on stop. An error is a `mariner:error` (`info: 'effect'`), never thrown to the writer. An effect created inside another is independent: return its stop as the cleanup to tie them.

## batch, untracked

```ts
function batch<T>(fn: () => T): T
function untracked<T>(fn: () => T): T
```

`batch`: the effects and subscriptions its writes concern run once, at its end. `untracked`: `fn`'s reads are no dependency of the effect or computed running it.

## emit, on

```ts
function emit<N extends keyof MarinerEvents>(name: N, ...payload: PayloadArgs<MarinerEvents[N]>): void
function emit<T = unknown>(name: string, payload?: T): void
function on<N extends keyof MarinerEvents>(
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): () => void
function on<T = unknown>(name: string, listener: (payload: T, meta: EventMeta) => void): () => void

type EventMeta = { app: string | null; at: number } // the emitter (null: the page), Date.now()
```

`emit` calls the event's listeners (a snapshot: a listener added meanwhile hears the next one) with the payload, which is neither stored nor frozen. A `void` payload is optional. A listener's error is a `mariner:error` (`info: 'listener'`, `event`); the others still run.

## persist, sync

```ts
function persist<T>(slice: Slice<T>, options: { storage: 'local' | 'session'; key?: string }): () => void
function sync<T>(slice: Slice<T>, options?: { channel?: string }): () => void
```

`persist` sets the value stored under `key` (default `mariner-lighthouse:{slice key}`, JSON) at once, then stores each change (`undefined` removes it). A value JSON would change (a `Map`, `Date`, class, function, `NaN`, bigint, a cycle), a storage error or stored text that is not JSON is reported (`info: 'persist'`), not stored.

`sync` shares each change with the page's other tabs over a `BroadcastChannel` (default `mariner-lighthouse:{slice key}`) and sets theirs (the last write wins; a value received is not posted back). A value that cannot be cloned is reported (`info: 'sync'`).

Both write through the slice's handle, as its app: call them in the slice's owner.

## inspect

```ts
function inspect(): Inspector

type Inspector = {
  slices(): SliceInfo[]
  log(): LogEntry[] // the last 100, oldest first
  subscribe(listener: (entry: LogEntry | undefined) => void): () => void // undefined: a slice created or claimed
  record(on: boolean): void
  readonly recording: boolean
}

type SliceInfo = {
  key: string
  owner: string | null
  value: unknown
  writer?: string | null // who changed it last, and when
  at?: number
  subscribers: AppCount[] // effects and subscriptions reading it, by app
  readers: AppCount[] // computeds reading it, by app
}

type AppCount = { app: string | null; count: number }

type LogEntry =
  | {
      type: 'write'
      key: string
      app: string | null
      at: number
      changed?: string[]
      source?: 'init' | 'persist' | 'sync'
    }
  | { type: 'event'; name: string; app: string | null; at: number }
```

What the [overlay](../guide/lighthouse#the-overlay) shows, for tools and tests. The first call starts recording (nothing is logged before); `window.__MARINER__.lighthouse.record = true`, which `sail dev`'s `importmap.js` sets, records from the page's start. `changed`: the top-level keys whose values changed, when both values are plain objects.

## forApp

```ts
function forApp(app: string | null): Lighthouse

type Lighthouse = {
  readonly app: string | null
  lighthouse: typeof lighthouse
  computed: typeof computed
  effect: typeof effect
  batch: typeof batch
  untracked: typeof untracked
  emit: typeof emit
  on: typeof on
  persist: typeof persist
  sync: typeof sync
  inspect: typeof inspect
}
```

The same API attributed to `app` (`null`: the page): its writes, emits, claims, effects and listeners carry the name. Mariner's builds do this for each app; use it in tests, or in code Mariner does not build that acts for an app.

## MarinerState and MarinerEvents

```ts
declare global {
  interface MarinerState {
    cart: CartItem[]
  }
  interface MarinerEvents {
    'cart:add': CartItem
    'cart:clear': void
  }
}
```

Global interfaces the apps augment: a declared key or event is typed everywhere (and takes no other type); [type generation](../guide/type-generation) carries the blocks to `.mariner/mariner.d.ts`, and [`sail check --types`](../guide/check#lighthouse) compares two apps' declarations of one key.

## Vue: `mariner-fe/lighthouse/vue`

```ts
function useLighthouse<K extends keyof MarinerState>(
  key: K,
  options?: { init?: () => MarinerState[K]; owner?: true | string },
): Ref<MarinerState[K] | undefined>
function useLighthouseEvent<N extends keyof MarinerEvents>(
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): () => void
```

`useLighthouse` returns a ref (`Ref<MarinerState[K]>` with an `init`; a key not declared takes a type argument): `.value` reads the slice (tracked by Vue), assigning it sets the slice. Both end with the component's (or effect scope's) end; `useLighthouseEvent` also returns the function that removes the listener sooner. Attributed to the app `createVueNavigator` mounted (its `name`), else the page.

## React: `mariner-fe/lighthouse/react`

```ts
function useLighthouse<K extends keyof MarinerState, S = MarinerState[K] | undefined>(
  key: K,
  options?: { init?: () => MarinerState[K]; owner?: true | string; select?: (value: MarinerState[K] | undefined) => S },
): [S, SetLighthouse<MarinerState[K] | undefined>]
function useLighthouseEvent<N extends keyof MarinerEvents>(
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): void

type SetLighthouse<T> = (value: T | ((current: T) => T)) => void
```

`useLighthouse` is `useState` for the page (`useSyncExternalStore`): the component renders again when the value, or with `select` the selection, changes (`Object.is`). `set` takes a value or an updater. React hears of a write one microtask later. `useLighthouseEvent` keeps the latest listener without subscribing again. Attributed to the app `createReactNavigator` mounted (its `name`), else the page.

## Errors

Lighthouse reports on `document` with the adapters' event, [`mariner:error`](./navigator#mariner-error), `phase: 'lighthouse'`:

```ts
type LighthouseErrorDetail = {
  app: string | null // the app the callback or write belongs to; null: the page
  phase: 'lighthouse'
  error: unknown
  info: 'effect' | 'subscriber' | 'computed' | 'listener' | 'owner' | 'persist' | 'sync' | 'inspect'
  key?: string // the slice
  event?: string // the event
  release?: string // the release the app runs, when the page's import map knows it
}
```

`NavigatorErrorDetail` (`mariner-fe/navigator`) is `MountErrorDetail | LighthouseErrorDetail`; `LighthouseErrorDetail` and `LighthouseErrorInfo` are exported by `mariner-fe/navigator` and `mariner-fe/lighthouse`.

## Types

Exported by `mariner-fe/lighthouse` (type-only): `Slice`, `Readable`, `Computed`, `SliceOptions`, `EventMeta`, `PayloadArgs`, `PersistOptions`, `SyncOptions`, `Stop`, `Inspector`, `SliceInfo`, `LogEntry`, `AppCount`, `Lighthouse`, `LighthouseRuntime` (what is installed at `globalThis[Symbol.for('mariner.lighthouse')]`: `{ protocol, version, forApp, inspect }`), `LighthouseErrorDetail`, `LighthouseErrorInfo`. The bindings export `UseLighthouseOptions` (and React's `SetLighthouse`).
