# Lighthouse API

The page-wide store and event hub: `mariner-fe/lighthouse` (the core), `mariner-fe/lighthouse/vue`, `mariner-fe/lighthouse/react`, `mariner-fe/lighthouse/preact`, `mariner-fe/lighthouse/svelte`, `mariner-fe/lighthouse/solid` and `mariner-fe/lighthouse/lit` (the bindings). See the [Lighthouse guide](../guide/lighthouse) for how to use it.

```ts
import {
  defineBeacon,
  lighthouse,
  computed,
  effect,
  batch,
  untracked,
  emit,
  on,
  inspect,
  forApp,
  serverValue,
} from 'mariner-fe/lighthouse'
import { useLighthouse, useLighthousePending, useLighthouseEvent } from 'mariner-fe/lighthouse/vue'
import { useLighthouse, useLighthousePending, useLighthouseEvent } from 'mariner-fe/lighthouse/react'
import { useLighthouse, useLighthousePending, useLighthouseEvent } from 'mariner-fe/lighthouse/preact'
import { useLighthouse, useLighthousePending, useLighthouseEvent } from 'mariner-fe/lighthouse/svelte'
import { useLighthouse, useLighthousePending, useLighthouseEvent } from 'mariner-fe/lighthouse/solid'
import { useLighthouse, useLighthousePending, useLighthouseEvent } from 'mariner-fe/lighthouse/lit'
```

In an app built by Mariner, the core's functions are attributed to the app (the build binds them to its name); on the host page, through the import map, they are the page's (unattributed, `app: null`).

## defineBeacon

```ts
function defineBeacon<T, A extends BeaconActions<T>, K extends BeaconTasks<T>>(
  key: string,
  options: BeaconOptions<T, A, K>,
): Beacon<T, DefinedActions<T, A>, DefinedTasks<T, K>>

type BeaconOptions<T, A, K = NoTasks> = {
  initial: T
  owner?: string | readonly string[]
  persist?: 'local' | 'session' | PersistOptions
  sync?: boolean | SyncOptions
  actions?: A // no key named like a Beacon member
  tasks?: K // alike
}

type BeaconActions<T> = Record<string, (current: T, ...args: never) => T>
type BeaconTasks<T> = Record<string, BeaconTask<T> | { latest?: boolean; run: BeaconTask<T> }>
type BeaconTask<T> = (context: TaskContext, ...args: never) => Promise<TaskUpdate<T> | void>
type TaskContext = { readonly signal: AbortSignal }
type TaskUpdate<T> = (current: T) => T
type PersistOptions = { storage: 'local' | 'session'; key?: string }
type SyncOptions = { channel?: string }
```

Defines the beacon `key` and returns it. `T` comes from `initial` (`[] as CartItem[]`), and each action's and task update's `current` is a `T`.

- `initial`: the value until something else is written (a value, not a factory). Written as the definer's (`source: 'init'`) unless the beacon has a value written already. A JSON literal (or a module-level `const` of one, through `as` and `satisfies`) is read by the build into the manifest and carried by the import maps ([`window.__MARINER__.lighthouse`](#the-import-maps-notes)).
- `owner`: the apps that may `set` and `update` it, one name or a list (sorted, without repeats); the page always may. Omitted (`owners: null`): anyone may.
- `actions`: `(current, ...args) => next`, each a method of the beacon for every app ([`Beacon`](#beacon)).
- `tasks`: the actions that wait, `async ({ signal }, ...args) => (current) => next`, each a method returning a promise ([`Beacon`](#beacon), [the guide](../guide/lighthouse#tasks-actions-that-wait)). `{ latest: true, run }`: a newer call of the task, from any app, aborts the one before. A name both maps have is the action's (development warns).
- `persist`: the value stored as JSON in `localStorage` (`'local'`) or `sessionStorage` (`'session'`), under `mariner-lighthouse:{key}` or `{ storage, key }`: a stored value is set when the beacon is defined, then each change is stored (`undefined` removes it). A value JSON would change (a `Map`, `Date`, class, function, `NaN`, bigint, a cycle), a storage error or stored text that is not JSON is reported (`info: 'persist'`), not stored.
- `sync`: each change shared with the page's other tabs over a `BroadcastChannel` (`mariner-lighthouse:{key}` or `{ channel }`), theirs set here (the last write wins; a value received is not posted back). A value that cannot be cloned is reported (`info: 'sync'`).

The first definition on the page wins: its `initial`, actions, tasks, `persist` and `sync`. A later one:

| Who defines it again                                             | What happens                                                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| The same app (its module run again: a hot update)                | Its actions, tasks and owners replace the first definition's                    |
| Another app listed in both owner lists, with the same list       | Joins: its action and task names are added (development warns when they differ) |
| Another app: other owners, not among them, or neither has owners | Refused: a `mariner:error` with `info: 'owner'`, the first definition kept      |
| The page (`app: null`)                                           | Joins (development warns when the actions differ)                               |

The first definition is refused the same way (and still made) when its app is not among its own owners. The returned beacon is the calling app's handle either way.

## lighthouse

```ts
function lighthouse<K extends keyof MarinerState>(key: K): StateBeacon<K>
function lighthouse<T = unknown, A = NoActions, K = NoTasks>(key: string): Beacon<T, A, K> // a key MarinerState does not declare

type StateBeacon<K> = MarinerState[K] extends Beacon ? MarinerState[K] : Beacon<MarinerState[K]>
```

The beacon `key`, the same one for every app on the page, whichever app asks and whether or not it is defined yet. Before a definition it holds the `initial` the page's import map carries for the key (`window.__MARINER__.lighthouse.initial`), else `undefined`, and has a method for each action and task the map names (calling one returns `false`, a task's a promise of it). A key declared in [`MarinerState`](#marinerstate-and-marinerevents) is typed by its declaration: `typeof cart` gives the beacon with its actions and tasks, a value type a beacon without either. Any other key takes explicit types or is `unknown`.

### Beacon

```ts
type Beacon<T, A = NoActions, K = NoTasks> = {
  readonly key: string
  readonly owners: readonly string[] | null // who may set it; null: anyone
  get(): T // a dependency inside effect/computed
  peek(): T // never a dependency
  set(value: T): void // owners and the page; notifies when !Object.is(old, new)
  update(fn: (current: T) => T): void // set(fn(peek())), fn untracked
  subscribe(fn: (value: T) => void): () => void // now, then after each change
  readonly pending: Readable<boolean> // true while a call of one of its tasks runs
} & { readonly [N in keyof A]: (...args: ActionArgs<A[N]>) => boolean } & {
  // the actions
  readonly [N in keyof K]: (...args: TaskArgs<K[N]>) => Promise<boolean> // the tasks
}

type ValueOf<B> = B extends Readable<infer T> ? T : never
```

One handle per app and key. Shallow: a write replaces the value; a change inside it notifies no one. In development every value written is deep-frozen (plain objects and arrays).

`set`/`update` by an app that is not among `owners` is refused: the value stays, a [`mariner:error`](#errors) with `info: 'owner'`, and in development the call throws. The page's writes (`app: null`) are never refused.

An action method, `beacon.add(item)`, may be called by any app: it runs the definition's action with the current value (untracked) and writes what it returns as the calling app's, logged with the action's name (`action: 'add'`; a call that returns the same value is logged with `same: true` and notifies no one). It returns `true` when it ran, `false` when it did not: no definition on the page yet or no such action in it (development warns), or the action threw (`info: 'action'`, `action` named; the value unchanged). Action names are learned from the definitions and the import map's notes; an action named like a member is skipped (development warns).

A task method, `await beacon.addById('42')`, may be called by any app too: it runs the definition's task (untracked) with `{ signal }` and the arguments. When the task resolves to a function, that function's result for the value at that moment is written as the calling app's, logged with the task's name and `ms`; resolved to nothing, nothing is written (to anything else neither: development warns). The promise never rejects: `true` when the task ran to its end; `false` when there is no definition yet or no such task in it (development warns), when a newer call of a `latest` task took over (at once; the older call's `signal` is aborted, and only then), or when the task or its update threw (`info: 'action'`, `action` named; the value unchanged). Calls of a task without `latest` run side by side, each changing the value as it ends.

`pending` is a [`Readable`](#computed): true while any call of the beacon's tasks runs, whichever app made it. It ends in the same batch as the call's write. A core of mariner-fe 3.0 installed first on the page knows no tasks: its beacons have no `pending` and no task methods.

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

## inspect

```ts
function inspect(): Inspector

type Inspector = {
  beacons(): BeaconInfo[]
  log(): LogEntry[] // the last 100, oldest first
  subscribe(listener: (entry: LogEntry | undefined) => void): () => void // undefined: a beacon made or defined, a task's call started or ended
  record(on: boolean): void
  readonly recording: boolean
}

type BeaconInfo = {
  key: string
  defined: boolean // false: read or called before any app defined it
  definer?: string | null // the app whose definition won (null: the page)
  owners: readonly string[] | null
  actions: string[] // the winning definition's (before one: the map's)
  tasks: string[] // alike
  pending: number // the calls of its tasks running now
  value: unknown
  writer?: string | null // who changed it last, when, and with which action
  at?: number
  action?: string
  subscribers: AppCount[] // effects and subscriptions reading it, by app
  readers: AppCount[] // computeds reading it, by app
}

type AppCount = { app: string | null; count: number }

type LogEntry =
  | {
      type: 'write'
      key: string
      app: string | null // the writer, or the action's caller
      at: number
      changed?: string[]
      source?: 'init' | 'persist' | 'sync' | 'server' // server: the page's server state, restored at the start
      action?: string // the action or the task
      ms?: number // a task's: how long it ran before this write
      same?: true // a call that left the value as it was
    }
  | { type: 'event'; name: string; app: string | null; at: number }
```

What the [overlay](../guide/lighthouse#the-overlay) shows, for tools and tests. The first call starts recording (nothing is logged before); `window.__MARINER__.lighthouse.record = true`, which `sail dev`'s `importmap.js` sets, records from the page's start. `changed`: the top-level keys whose values changed, when both values are plain objects.

## forApp

```ts
function forApp(app: string | null, options?: { source?: string }): Lighthouse

type Lighthouse = {
  readonly app: string | null
  defineBeacon: typeof defineBeacon
  lighthouse: typeof lighthouse
  computed: typeof computed
  effect: typeof effect
  batch: typeof batch
  untracked: typeof untracked
  emit: typeof emit
  on: typeof on
  inspect: typeof inspect
}
```

The same API attributed to `app` (`null`: the page): its definitions, writes, action and task calls, emits, effects and listeners carry the name. Mariner's builds do this for each app; use it in tests, or in code Mariner does not build that acts for an app. `source` is for the server (an app's server module passes its URL, so two releases of the app in one process keep their definitions apart); the browser ignores it.

## serverValue

```ts
function serverValue(app: string | null, key: string): { value: unknown } | undefined
```

[Server rendering](../guide/ssr-state-and-routes#lighthouse-on-the-server) (experimental): what the server rendered `app`'s islands with for `key`, from the app's state script in the page's head (`{ value }`; `value` is `undefined` for a persisted beacon, or another app's without a literal `initial`). `undefined` when the server noted nothing: the page's value is what it rendered. The Vue and React bindings (Lighthouse's `useLighthouse`) hydrate an island with it: exactly what its server render read, then the page's value.

The page's state itself needs no call: when the core creates the page's runtime, every beacon starts at the value the server's scripts give it (`source: 'server'` in the log), and a definition keeps it. A [streamed result](../guide/islands#streamed-results-stream)'s state arrives later: the island runtime hands it to the runtime's `restore(app, state, seen)`, which does the same then.

## MarinerState and MarinerEvents

```ts
declare global {
  interface MarinerState {
    cart: typeof cart // the beacon: its value, its actions and its tasks
    theme: 'light' | 'dark' // or a value type: a beacon without actions
  }
  interface MarinerEvents {
    'cart:add': CartItem
    'cart:opened': void
  }
}
```

Global interfaces the apps augment: a declared key or event is typed everywhere (and takes no other type); [type generation](../guide/type-generation) carries the blocks, and the declarations they name, to `.mariner/mariner.d.ts`, and [`sail check --types`](../guide/check#lighthouse) compares two apps' declarations of one key.

## Vue: `mariner-fe/lighthouse/vue`

```ts
function useLighthouse<K extends keyof MarinerState>(key: K): ComputedRef<ValueOf<StateBeacon<K>>>
function useLighthouse<K extends keyof MarinerState, S>(
  key: K,
  select: (value: ValueOf<StateBeacon<K>>) => S,
): ComputedRef<S>
function useLighthousePending(key: string): ComputedRef<boolean>
function useLighthouseEvent<N extends keyof MarinerEvents>(
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): () => void
```

`useLighthouse` returns a read-only ref of the beacon's value, or of `select`'s result (computed again only for another value): `.value` is tracked by Vue. A key not declared takes type arguments (`useLighthouse<Theme>('theme')`). Write through the beacon's actions (`lighthouse(key).add(item)`) or, for its owners, its `set`. `useLighthousePending` returns a read-only ref of the beacon's [`pending`](#beacon): whether one of its tasks runs. All end with the component's (or effect scope's) end; `useLighthouseEvent` also returns the function that removes the listener sooner. Attributed to the app `createVueNavigator` mounted ([its name](../guide/navigators#the-app-s-name)), else the page.

## React: `mariner-fe/lighthouse/react`

```ts
function useLighthouse<K extends keyof MarinerState>(key: K): ValueOf<StateBeacon<K>>
function useLighthouse<K extends keyof MarinerState, S>(key: K, select: (value: ValueOf<StateBeacon<K>>) => S): S
function useLighthouseEvent<N extends keyof MarinerEvents>(
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): void
```

`useLighthouse` returns the beacon's value, or `select`'s result (`useSyncExternalStore`): the component renders again only when that changes (`Object.is`). React hears of a write one microtask later. A key not declared takes type arguments. Write through the beacon's actions in event handlers. `useLighthousePending` returns the beacon's [`pending`](#beacon): whether one of its tasks runs. `useLighthouseEvent` keeps the latest listener without subscribing again. Attributed to the app `createReactNavigator` mounted ([its name](../guide/navigators#the-app-s-name)), else the page.

## Preact: `mariner-fe/lighthouse/preact`

```ts
function useLighthouse<K extends keyof MarinerState>(key: K): ValueOf<StateBeacon<K>>
function useLighthouse<K extends keyof MarinerState, S>(key: K, select: (value: ValueOf<StateBeacon<K>>) => S): S
function useLighthouseEvent<N extends keyof MarinerEvents>(
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): void
```

React's, for Preact 11 (`preact/hooks`): `useLighthouse` returns the beacon's value, or `select`'s result, and the component renders again only when that changes (`Object.is`); hydrating, it starts from what the app's server render read (`serverValue`). Both subscribe in a layout effect, since Preact runs `useEffect` only after the next frame: a write or an event right after the render that subscribed is heard. `useLighthousePending` returns the beacon's [`pending`](#beacon) the same way. `useLighthouseEvent` keeps the latest listener without subscribing again. Attributed to the app `createPreactNavigator` mounted ([its name](../guide/navigators#the-app-s-name)), else the page.

## Svelte: `mariner-fe/lighthouse/svelte`

```ts
function useLighthouse<K extends keyof MarinerState>(key: K): LighthouseValue<ValueOf<StateBeacon<K>>>
function useLighthouse<K extends keyof MarinerState, S>(
  key: K,
  select: (value: ValueOf<StateBeacon<K>>) => S,
): LighthouseValue<S>
function useLighthousePending(key: string): LighthouseValue<boolean>
function useLighthouseEvent<N extends keyof MarinerEvents>(
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): void

type LighthouseValue<T> = { readonly current: T }
```

For Svelte 5, called while a component initialises (its `<script>`). `useLighthouse` returns an object whose `current` is the beacon's value, or `select`'s result: Svelte updates what reads it (markup, `$derived`, `$effect`) when the beacon changes (`Object.is`), subscribed while something reactive reads it (`createSubscriber`). Hydrating, `current` is what the app's server render read (`serverValue`) until the component is mounted, then the page's value. `useLighthousePending` returns such an object for the beacon's [`pending`](#beacon): whether one of its tasks runs. `useLighthouseEvent` listens from the component's mount until it is destroyed. Attributed to the app `createSvelteNavigator` mounted ([its name](../guide/navigators#the-app-s-name)), else the page.

## Solid: `mariner-fe/lighthouse/solid`

```ts
function useLighthouse<K extends keyof MarinerState>(key: K): Accessor<ValueOf<StateBeacon<K>>>
function useLighthouse<K extends keyof MarinerState, S>(
  key: K,
  select: (value: ValueOf<StateBeacon<K>>) => S,
): Accessor<S>
function useLighthousePending(key: string): Accessor<boolean>
function useLighthouseEvent<N extends keyof MarinerEvents>(
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): void
```

For Solid 2, called while a component runs. `useLighthouse` returns an accessor of the beacon's value, or `select`'s result: what reads it (JSX, a memo, an effect) follows it when it changes (`Object.is`; with `select`, only when the result does), subscribed from when the component settled until it is disposed. Hydrating, it gives what the app's server render read (`serverValue`) until the component settled, then the page's value. `useLighthousePending` returns an accessor of the beacon's [`pending`](#beacon): whether one of its tasks runs. `useLighthouseEvent` listens from when the component settled until it is disposed. Attributed to the app `createSolidNavigator` mounted ([its name](../guide/navigators#the-app-s-name)), else the page.

## Lit: `mariner-fe/lighthouse/lit`

```ts
function useLighthouse<K extends keyof MarinerState>(host: LitHost, key: K): LighthouseValue<ValueOf<StateBeacon<K>>>
function useLighthouse<K extends keyof MarinerState, S>(
  host: LitHost,
  key: K,
  select: (value: ValueOf<StateBeacon<K>>) => S,
): LighthouseValue<S>
function useLighthousePending(host: LitHost, key: string): LighthouseValue<boolean>
function useLighthouseEvent<N extends keyof MarinerEvents>(
  host: LitHost,
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): void

type LitHost = ReactiveControllerHost & object // a LitElement: `this`
type LighthouseValue<T> = { readonly value: T }
```

For Lit 3, reactive controllers of the element `host`, made as it is made (`#cart = useLighthouse(this, 'cart')`). `useLighthouse` returns an object whose `value` is the beacon's value, or `select`'s result, read in `render`: the element updates when it changes (`Object.is`; with `select`, only when the result does), subscribed while the element is in the page (from its first update). Hydrating, `value` is what the app's server render read (`serverValue`), then the page's value. On the server it reads the value as `render` asks, subscribing to nothing. `useLighthousePending` returns such an object for the beacon's [`pending`](#beacon): whether one of its tasks runs. `useLighthouseEvent` listens while the element is in the page (from its first update). Attributed to the app `createLitNavigator` mounted ([its name](../guide/navigators#the-app-s-name)), found from the host through the elements around it, else the page. They import nothing of Lit's.

## The Import Maps' Notes

Every `importmap.js` (`sail dev`'s, a linked build's, an `--import-map` build's, `sail serve`'s) notes the beacons the apps define, merged into what the page set:

```ts
window.__MARINER__.lighthouse = {
  record: true, // sail dev only: log from the page's start
  initial: { cart: [] }, // each literal initial, by key
  actions: { cart: ['add', 'clear'] }, // each beacon's action names
  tasks: { cart: ['addById'] }, // and its task names; only when an app defines a task
}
```

`sail dev` reads them from the running apps' sources (each app's navigator and the modules it imports, read again when they change); a build from the live apps' manifests (`lighthouse.defines`: the first app by name with a literal `initial` gives it, the action and task names are every definer's); `sail serve` from the releases the request runs. A page that set `initial`, `actions` or `tasks` for a key keeps its own.

## Errors

Lighthouse reports on `document` with the adapters' event, [`mariner:error`](./navigator#mariner-error), `phase: 'lighthouse'`:

```ts
type LighthouseErrorDetail = {
  app: string | null // the app the callback, write or action call belongs to; null: the page
  phase: 'lighthouse'
  error: unknown
  info: 'action' | 'effect' | 'subscriber' | 'computed' | 'listener' | 'owner' | 'persist' | 'sync' | 'inspect'
  key?: string // the beacon
  action?: string // the action or the task that failed
  event?: string // the event
  release?: string // the release the app runs, when the page's import map knows it
}
```

`NavigatorErrorDetail` (`mariner-fe/navigator`) is `MountErrorDetail | LighthouseErrorDetail | HelmErrorDetail` ([Helm's](./helm#errors)); `LighthouseErrorDetail` and `LighthouseErrorInfo` are exported by `mariner-fe/navigator` and `mariner-fe/lighthouse`.

## Types

Exported by `mariner-fe/lighthouse` (type-only): `Beacon`, `BeaconOptions`, `BeaconActions`, `DefinedActions`, `ActionMethods`, `ActionArgs`, `BeaconTask`, `BeaconTasks`, `TaskContext`, `TaskUpdate`, `DefinedTasks`, `TaskMethods`, `TaskArgs`, `BeaconMember`, `NoActions`, `NoTasks`, `StateBeacon`, `ValueOf`, `Readable`, `Computed`, `EventMeta`, `PayloadArgs`, `PersistOptions`, `SyncOptions`, `Stop`, `Inspector`, `BeaconInfo`, `LogEntry`, `AppCount`, `UndeclaredKey`, `UndeclaredEvent`, `Lighthouse`, `LighthouseRuntime` (what is installed at `globalThis[Symbol.for('mariner.lighthouse')]`: `{ protocol, version, forApp, inspect, serverValue?, restore?, scoped? }`; `scoped`: the server's, `installServerRuntimes()`), `AppOptions` (`forApp`'s `{ source? }`), `LighthouseErrorDetail`, `LighthouseErrorInfo`.
