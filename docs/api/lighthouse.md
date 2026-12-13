# Lighthouse API

[Lighthouse](../guide/lighthouse) is the store and event hub every app on a page shares, whatever its framework. A piece of shared state is a **beacon**: one app defines it, and any app reads it.

```ts
import { defineBeacon, lighthouse } from 'mariner-fe/lighthouse'

// In catalog: the beacon, where it is owned
export const cart = defineBeacon('cart', {
  initial: [] as CartItem[],
  owner: 'catalog',
  actions: {
    add: (items, item: CartItem) => [...items, item],
  },
})

// In any app: the same beacon, by its key
lighthouse('cart').add(item)
```

In a component, read it with your framework's [`useLighthouse`](#in-components).

## The Exports

**From `mariner-fe/lighthouse`**, for any app and the host page:

| Export                                                   | What it does                                            |
| -------------------------------------------------------- | ------------------------------------------------------- |
| [`defineBeacon(key, options)`](#definebeacon)            | Defines a beacon, in the app that owns it               |
| [`lighthouse(key)`](#lighthouse)                         | The beacon of that key, from any app                    |
| [`emit(name, payload?)`, `on(name, listener)`](#emit-on) | Events, for what happened rather than what is           |
| [`computed(fn)`](#computed)                              | A value derived from beacons                            |
| [`effect(fn)`](#effect)                                  | Runs code again when a beacon it read changes           |
| [`batch(fn)`, `untracked(fn)`](#batch-untracked)         | Several writes as one, and reads that are no dependency |
| [`forApp(app)`](#forapp)                                 | The same API in an app's name                           |
| [`inspect()`](#inspect)                                  | What the overlay shows: beacons and the log             |
| [`serverValue(app, key)`](#servervalue)                  | What the server rendered an app with (experimental)     |

**From `mariner-fe/lighthouse/vue`**, `/react`, `/preact`, `/svelte`, `/solid` and `/lit`, [for components](#in-components):

| Export                               | What it does                                            |
| ------------------------------------ | ------------------------------------------------------- |
| `useLighthouse(key, select?)`        | Follows a beacon, or what `select` takes from its value |
| `useLighthousePending(key)`          | Whether one of the beacon's tasks runs                  |
| `useLighthouseEvent(name, listener)` | Listens to an event while the component is there        |

**Calls are the app's.** In an app built by Mariner, the core's functions are bound to the app's name. On the host page, through the import map, they are the page's (unattributed, `app: null`).

## defineBeacon

Defines the beacon `key` and returns it.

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

`T` comes from `initial` (`[] as CartItem[]`), and each action's and task update's `current` is a `T`.

| Option    | What it does                                                                                                                                                                      |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initial` | The value until something else is written. A value, not a factory                                                                                                                 |
| `owner`   | The apps that may `set` and `update` it, one name or a list (sorted, without repeats). The page always may. Left out (`owners: null`), anyone may                                 |
| `actions` | `(current, ...args) => next`, each a [method of the beacon](#actions) for every app                                                                                               |
| `tasks`   | The actions that wait: `async ({ signal }, ...args) => (current) => next`, each a [method returning a promise](#tasks) ([the guide](../guide/lighthouse#tasks-actions-that-wait)) |
| `persist` | Keeps the value in `localStorage` (`'local'`) or `sessionStorage` (`'session'`), as JSON                                                                                          |
| `sync`    | Shares each change with the page's other tabs                                                                                                                                     |

**`initial`** is written as the definer's (`source: 'init'`), unless the beacon has a value written already. The build reads a JSON literal (or a module-level `const` of one, through `as` and `satisfies`) into the manifest, and the import maps carry it ([The Import Maps' Notes](#the-import-maps-notes)).

**`tasks`**: with `{ latest: true, run }`, a newer call of the task, from any app, aborts the one before. A name both maps have is the action's (development warns).

**`persist`** stores under `mariner-lighthouse:{key}`, or `{ storage, key }`. A stored value is set when the beacon is defined, then each change is stored. `undefined` removes it. These are reported (`info: 'persist'`) and not stored: a value JSON would change (a `Map`, `Date`, class, function, `NaN`, bigint, a cycle), a storage error, stored text that is not JSON.

**`sync`** uses a `BroadcastChannel`: `mariner-lighthouse:{key}`, or `{ channel }`. The other tabs' changes are set here. The last write wins, and a value received is not posted back. A value that cannot be cloned is reported (`info: 'sync'`).

### A Key Defined Twice

The first definition on the page wins: its `initial`, actions, tasks, `persist` and `sync`. A later one:

| Who defines it again                                             | What happens                                                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| The same app (its module run again: a hot update)                | Its actions, tasks and owners replace the first definition's                    |
| Another app listed in both owner lists, with the same list       | Joins: its action and task names are added (development warns when they differ) |
| Another app: other owners, not among them, or neither has owners | Refused: a `mariner:error` with `info: 'owner'`, the first definition kept      |
| The page (`app: null`)                                           | Joins (development warns when the actions differ)                               |

The first definition is refused the same way (and still made) when its app is not among its own owners. The returned beacon is the calling app's handle either way.

## lighthouse

The beacon `key`, the same one for every app on the page, whichever app asks and whether or not it is defined yet.

```ts
function lighthouse<K extends keyof MarinerState>(key: K): StateBeacon<K>
function lighthouse<T = unknown, A = NoActions, K = NoTasks>(key: string): Beacon<T, A, K> // a key MarinerState does not declare

type StateBeacon<K> = MarinerState[K] extends Beacon ? MarinerState[K] : Beacon<MarinerState[K]>
```

**Before a definition** it holds the `initial` the page's import map carries for the key (`window.__MARINER__.lighthouse.initial`), else `undefined`. It has a method for each action and task the map names. Calling one returns `false`, or a promise of it for a task.

**Its type** comes from [`MarinerState`](#marinerstate-and-marinerevents): `typeof cart` gives the beacon with its actions and tasks, a value type a beacon without either. Any other key takes explicit types or is `unknown`.

### Beacon

What `defineBeacon` and `lighthouse` return. There is one handle per app and key.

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

- **Values are shallow.** A write replaces the value. A change inside it notifies no one. In development every value written is deep-frozen (plain objects and arrays).
- **`set` and `update` are the owners'.** One by an app that is not among `owners` is refused: the value stays, a [`mariner:error`](#errors) says `info: 'owner'`, and in development the call throws. The page's writes (`app: null`) are never refused.

#### Actions

Any app may call an action: `beacon.add(item)`. It runs the definition's action with the current value (untracked) and writes what it returns as the calling app's, logged with the action's name (`action: 'add'`). A call that returns the same value is logged with `same: true` and notifies no one.

| Returns | When                                                                                                                                                            |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `true`  | The action ran                                                                                                                                                  |
| `false` | There is no definition on the page yet or no such action in it (development warns), or the action threw (`info: 'action'`, `action` named, the value unchanged) |

Action names are learned from the definitions and the import map's notes. An action named like a member is skipped (development warns).

#### Tasks

Any app may call a task too: `await beacon.addById('42')`. It runs the definition's task (untracked) with `{ signal }` and the arguments. When the task resolves to a function, that function's result for the value at that moment is written as the calling app's, logged with the task's name and `ms`. When it resolves to nothing, nothing is written. Anything else writes nothing either, and development warns.

The promise never rejects:

| Resolves to | When                                                                                                                                                                                                                                                                       |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `true`      | The task ran to its end                                                                                                                                                                                                                                                    |
| `false`     | There is no definition yet or no such task in it (development warns). Or a newer call of a `latest` task took over (at once, the older call's `signal` is aborted, and only then). Or the task or its update threw (`info: 'action'`, `action` named, the value unchanged) |

Calls of a task without `latest` run side by side, each changing the value as it ends.

**`pending`** is a [`Readable`](#computed): true while any call of the beacon's tasks runs, whichever app made it. It ends in the same batch as the call's write. A core of mariner-fe 3.0 installed first on the page knows no tasks: its beacons have no `pending` and no task methods.

## In Components

The bindings, one entry per framework.

::: code-group

```ts [Vue]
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

```ts [React]
function useLighthouse<K extends keyof MarinerState>(key: K): ValueOf<StateBeacon<K>>
function useLighthouse<K extends keyof MarinerState, S>(key: K, select: (value: ValueOf<StateBeacon<K>>) => S): S
function useLighthousePending(key: string): boolean
function useLighthouseEvent<N extends keyof MarinerEvents>(
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): void
```

```ts [Preact]
function useLighthouse<K extends keyof MarinerState>(key: K): ValueOf<StateBeacon<K>>
function useLighthouse<K extends keyof MarinerState, S>(key: K, select: (value: ValueOf<StateBeacon<K>>) => S): S
function useLighthousePending(key: string): boolean
function useLighthouseEvent<N extends keyof MarinerEvents>(
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): void
```

```ts [Svelte]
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

```ts [Solid]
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

```ts [Lit]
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

:::

In every one:

- **The component updates only when the value is another one** (`Object.is`). With `select`, only when its result is.
- **They only read.** Write through the beacon's actions (`lighthouse(key).add(item)`), in event handlers, or through `set` in an app that owns it.
- **A key not declared** in `MarinerState` takes type arguments: `useLighthouse<Theme>('theme')`.
- **`useLighthousePending`** follows the beacon's [`pending`](#tasks).
- **The subscription ends** with the component.
- **What a component does is its app's**: the one the [navigator's adapter](./navigator#the-adapters) mounted ([its name](../guide/navigators#the-app-s-name)), else the page.
- **An island rendered on the server hydrates** with what its server render read ([`serverValue`](#servervalue)), then takes the page's value.

| Framework | `useLighthouse` gives                                                                                                            | Subscribed                                                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Vue       | A read-only ref: Vue tracks `.value`                                                                                             | Until the component's, or the effect scope's, end. `useLighthouseEvent` returns the function that removes the listener sooner         |
| React     | The value (`useSyncExternalStore`). React hears of a write one microtask later                                                   | While mounted. `useLighthouseEvent` keeps the latest listener without subscribing again                                               |
| Preact 11 | The value, as React's                                                                                                            | From a layout effect, as Preact runs `useEffect` only after the next frame: a write or an event right after the render is heard       |
| Svelte 5  | An object: Svelte tracks its `current` in markup, `$derived` and `$effect`. Call it in the component's `<script>`                | While something reactive reads it (`createSubscriber`). Events from the component's mount until it is destroyed                       |
| Solid 2   | An accessor, which JSX, a memo or an effect follows. Call it while the component runs                                            | From when the component settled until it is disposed                                                                                  |
| Lit 3     | A reactive controller of `host`: read `value` in `render`. Make it as the element is made: `#cart = useLighthouse(this, 'cart')` | While the element is in the page, from its first update. On the server it reads the value as `render` asks, and subscribes to nothing |

In Lit the app is found from the host, through the elements around it. Lit's binding imports nothing of Lit's.

## emit, on

Events between apps. `emit` calls the event's listeners with the payload.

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

- The payload is neither stored nor frozen. A `void` payload is optional.
- The listeners are a snapshot: one added meanwhile hears the next event.
- A listener's error is a `mariner:error` (`info: 'listener'`, `event`), and the others still run.

## MarinerState and MarinerEvents

The types of the page's beacons and events: global interfaces the apps augment.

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

A declared key or event is typed everywhere, and takes no other type. [Type generation](../guide/type-generation) carries the blocks, and the declarations they name, to `.mariner/mariner.d.ts`. [`sail check --types`](../guide/check#lighthouse) compares two apps' declarations of one key.

## computed

A value derived from what `fn` reads with `get()`.

```ts
function computed<T>(fn: () => T): Readable<T>

type Readable<T> = { get(): T; peek(): T; subscribe(fn: (value: T) => void): () => void }
```

It is computed when read, and cached until something it read changes. An error in `fn` is thrown to whoever reads it. In a subscriber's read it is a `mariner:error` with `info: 'computed'`.

## effect

Runs `fn` now, and again after anything it read with `get()` changed.

```ts
function effect(fn: () => void | (() => void)): () => void
```

- It runs once per `batch`.
- A function `fn` returns is its cleanup, run before each re-run and on stop.
- An error is a `mariner:error` (`info: 'effect'`), never thrown to the writer.
- An effect created inside another is independent. Return its stop as the cleanup to tie them.

## batch, untracked

```ts
function batch<T>(fn: () => T): T
function untracked<T>(fn: () => T): T
```

`batch`: the effects and subscriptions its writes concern run once, at its end. `untracked`: what `fn` reads is no dependency of the effect or computed running it.

## forApp

The same API attributed to `app` (`null`: the page): its definitions, writes, action and task calls, emits, effects and listeners carry the name.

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

Mariner's builds do this for each app. Use it in tests, or in code Mariner does not build that acts for an app. `source` is for the server: an app's server module passes its URL, so two releases of the app in one process keep their definitions apart. The browser ignores it.

## inspect

What the [overlay](../guide/lighthouse#the-overlay) shows, for tools and tests.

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

The first call starts recording: nothing is logged before. `window.__MARINER__.lighthouse.record = true`, which `sail dev`'s `importmap.js` sets, records from the page's start. `changed` has the top-level keys whose values changed, when both values are plain objects.

## Errors

Lighthouse reports on `document` with the adapters' event, [`mariner:error`](./navigator#mariner-error), `phase: 'lighthouse'`:

```ts
type LighthouseErrorDetail = {
  app: string | null // the app the callback, write or action call belongs to; null: the page
  phase: 'lighthouse'
  error: unknown
  // LighthouseErrorInfo
  info: 'action' | 'effect' | 'subscriber' | 'computed' | 'listener' | 'owner' | 'persist' | 'sync' | 'inspect'
  key?: string // the beacon
  action?: string // the action or the task that failed
  event?: string // the event
  release?: string // the release the app runs, when the page's import map knows it
}
```

`NavigatorErrorDetail` (`mariner-fe/navigator`) is `MountErrorDetail | LighthouseErrorDetail | HelmErrorDetail` ([Helm's](./helm#errors)). `LighthouseErrorDetail` and `LighthouseErrorInfo` are exported by `mariner-fe/navigator` and `mariner-fe/lighthouse`.

## Types

Exported by `mariner-fe/lighthouse`, types only:

| About             | Types                                                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Beacons           | `Beacon`, `BeaconOptions`, `BeaconMember`, `StateBeacon`, `ValueOf`, `Readable`, `Computed`, `PersistOptions`, `SyncOptions`, `Stop`, `UndeclaredKey` |
| Actions           | `BeaconActions`, `DefinedActions`, `ActionMethods`, `ActionArgs`, `NoActions`                                                                         |
| Tasks             | `BeaconTask`, `BeaconTasks`, `TaskContext`, `TaskUpdate`, `DefinedTasks`, `TaskMethods`, `TaskArgs`, `NoTasks`                                        |
| Events            | `EventMeta`, `PayloadArgs`, `UndeclaredEvent`                                                                                                         |
| Inspecting        | `Inspector`, `BeaconInfo`, `LogEntry`, `AppCount`                                                                                                     |
| Errors            | `LighthouseErrorDetail`, `LighthouseErrorInfo`                                                                                                        |
| Lighthouse itself | `Lighthouse`, `LighthouseRuntime`, `AppOptions` (`forApp`'s `{ source? }`)                                                                            |

`LighthouseRuntime` is what is installed at `globalThis[Symbol.for('mariner.lighthouse')]`: `{ protocol, version, forApp, inspect, serverValue?, restore?, scoped? }`. `scoped` marks the server's, which `installServerRuntimes()` installs.

## Advanced

### The Import Maps' Notes

Every `importmap.js` (`sail dev`'s, a linked build's, an `--import-map` build's, `sail serve`'s) notes the beacons the apps define, merged into what the page set:

```ts
window.__MARINER__.lighthouse = {
  record: true, // sail dev only: log from the page's start
  initial: { cart: [] }, // each literal initial, by key
  actions: { cart: ['add', 'clear'] }, // each beacon's action names
  tasks: { cart: ['addById'] }, // and its task names; only when an app defines a task
}
```

- **`sail dev`** reads them from the running apps' sources: each app's navigator and the modules it imports, read again when they change.
- **A build** reads them from the live apps' manifests (`lighthouse.defines`). The first app by name with a literal `initial` gives it. The action and task names are every definer's.
- **`sail serve`** reads them from the releases the request runs.

A page that set `initial`, `actions` or `tasks` for a key keeps its own.

### serverValue

[Server rendering](../guide/ssr-state-and-routes#lighthouse-on-the-server) (experimental): what the server rendered `app`'s islands with for `key`, from the app's state script in the page's head.

```ts
function serverValue(app: string | null, key: string): { value: unknown } | undefined
```

`value` is `undefined` for a persisted beacon, or another app's without a literal `initial`. The result itself is `undefined` when the server noted nothing: the page's value is what it rendered.

The bindings' `useLighthouse` hydrates an island with it: exactly what its server render read, then the page's value.

**The page's state needs no call.** When the core creates the page's runtime, every beacon starts at the value the server's scripts give it (`source: 'server'` in the log), and a definition keeps it. The state of a [streamed result](../guide/islands#streamed-results-stream) arrives later: the island runtime hands it to the runtime's `restore(app, state, seen)`, which does the same then.
