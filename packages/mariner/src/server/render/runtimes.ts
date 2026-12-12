import {
  type AppOptions,
  type BeaconOptions,
  type Computed,
  createRuntime,
  type Lighthouse,
  type LighthouseRuntime,
  type Stop,
} from 'mariner-fe/lighthouse'
import { HELM_BEACON, HELM_DATA, HELM_GLOBAL } from '../../helm/exports'
import { BEACON_MEMBERS, LIGHTHOUSE_GLOBAL, LIGHTHOUSE_PROTOCOL } from '../../lighthouse/exports'
import type { HelmRoutes } from '../helm/types'
import type { PageBeacons } from '../lighthouse/page-beacons'
import { createScopedHelm, type PrepareRoutesOptions, type ScopedHelm } from './helm-runtime'
import { PINIA_STATE } from '../../constants/render'
import { sha256Hex } from '../utils/sha256'
import { hasKeys, jsonLoss, sameValue } from './json'
import { pagePinia } from './pinia'
import { development, type PageIsland, renderScope, type RenderScope } from './scope'

// Server rendering (experimental): Lighthouse on the server. In the browser a page has one Lighthouse every
// microfrontend shares; on a server each microfrontend renders as if it were alone on the page, so its HTML depends on
// nothing but itself and the URL, and one call per page or one per microfrontend give the same HTML. The process's
// runtime (at the same global, protocol 1: every server module's bundled core delegates to it, as a page's copies do)
// gives each app of a page view (`runRender`'s scope) a graph of its own, holding the app's own beacons (those whose
// owner list names it, or that it defines with none) at the values the page view's earlier calls carried, and each
// island (`renderIsland`'s scope) a graph made from a snapshot of its app's: an island sees its app's prepared state
// and its own writes, never another island's (they render interleaved: that would be a race). Another app's beacon
// reads as the import map's literal `initial`, else `undefined`, and a write to it is dropped; a persisted one is
// `undefined`. After the renders each app's islands' writes are merged in their order (`pageState`). Its objects are
// stable (one per app and module, one handle per app and key, a `computed` per call), so what a module keeps at module
// scope works in every graph. Definitions are kept for the process by the app and module they came from; a graph
// replays its app's own, from the module the page view renders the app with. No Node: the core comes by its bare
// name, the package's own copy (kept external), whose `createRuntime` makes each graph

type Action = (current: unknown, ...args: unknown[]) => unknown
type Options = BeaconOptions<unknown, Record<string, Action>>
type Call = (...args: unknown[]) => unknown

/** A beacon of one graph, as the scoped runtime uses it */
type GraphBeacon = {
  readonly owners: readonly string[] | null
  get(): unknown
  peek(): unknown
  set(value: unknown): void
  update(fn: (current: unknown) => unknown): void
  subscribe(fn: (value: unknown) => void): Stop
  [action: string]: unknown
}

/** One graph's functions for an app, as the scoped runtime calls them */
type GraphApi = {
  defineBeacon(key: string, options: Options): unknown
  lighthouse(key: string): GraphBeacon
  computed(fn: () => unknown): Computed<unknown>
  effect(fn: () => unknown): Stop
  batch<T>(fn: () => T): T
  untracked<T>(fn: () => T): T
  emit(name: string, payload?: unknown): void
  on(name: string, listener: (payload: unknown, meta: { app: string | null; at: number }) => void): Stop
}

const graphApi = (runtime: LighthouseRuntime, app: string | null) => runtime.forApp(app) as unknown as GraphApi

/** A definition as the process keeps it */
type Registration = {
  app: string | null
  /** The module it came from (a server module's URL); undefined: not said (`sail dev`, a hand-written module) */
  source: string | undefined
  /** Its options without `persist` and `sync` (what the process's own graph gets) */
  options: Options
  /** What an app's graph gets: no action named like a member (the process's graph warned of it once), no task */
  replay: Options
  /** Its owners name its app, or it has none (or the page defines it): its app's own beacon */
  owned: boolean
}

/** A graph of one app in a page view: the app's own (what it prepared, before its islands), or one island's */
type Graph = {
  runtime: LighthouseRuntime
  view: PageView
  /** The app whose state it holds: the island's, or the caller's in the page view's scope; null: the page's */
  app: string | null
  /** The values its app's own beacons start from: written as the page's before their definition is replayed */
  restored: Record<string, unknown>
  /** The keys whose definition was looked for in this graph */
  touched: Set<string>
  /** Its app's own beacons: their definition replayed in this graph */
  own: Set<string>
  /** The keys written in this graph (a `set`, an `update`, an action changing the value); in the app's own, its seed's */
  written: Set<string>
  /** The keys read in this graph */
  reads: Set<string>
  /** The persisted beacons read in this graph (`undefined` on the server) */
  unset: Set<string>
  /** An island's graph: which island (undefined: an app's prepared graph) */
  island: PageIsland | undefined
  /**
   * A replayed island's (`replayIsland`): the values its render left, by key (its writes and reads). Its runtime is
   * never used: no render acts on it
   */
  recorded?: Map<string, unknown>
}

/** One app of a page view */
type AppView = {
  /** What the page view's earlier calls carried for it (`RenderScope.state[app]`), persisted beacons left out */
  seed: Record<string, unknown>
  /** Its graph in the page view's scope: the seed, and what the app wrote before its islands rendered */
  prepared: Graph
  /** Its prepared graph's written values when its first island's graph was made: every island of it starts there */
  snapshot: Record<string, unknown> | undefined
  /** Its islands' graphs, as they were made */
  islands: Graph[]
}

/** One page view's Lighthouse */
type PageView = {
  /** App → the module rendering it (`RenderScope.sources`) */
  sources: Record<string, string>
  /** App → what the page view's earlier calls carried (`RenderScope.state`) */
  state: Record<string, unknown>
  apps: Map<string | null, AppView>
  warned: Set<string>
}

/** A value an app's islands read: `[key]` for `undefined`, else `[key, value]` */
export type SeenEntry = [key: string] | [key: string, value: unknown]

/** One app's Lighthouse state after a page view's renders (`pageState`) */
export type AppState = {
  /**
   * Its own beacons it started with or wrote (prepared, then its islands' writes merged in their order): JSON-safe,
   * never a persisted one, never Helm's route (the browser takes it from its URL). The next call's `context`
   */
  state: Record<string, unknown>
  /** Those whose value is not the one it started with: its state script's `state` */
  changed: Record<string, unknown>
  /**
   * What its islands read that the page's graph may hold at another value: other apps' beacons (their noted
   * `initial`, else `undefined`), persisted ones (`undefined`) and its own ones nothing wrote (their `initial`), by key.
   * Its state script's `seen`, for the bindings' hydration (`serverValue`)
   */
  seen: SeenEntry[]
  /** Its pinia state, when it is not what the page view's context carried: its Pinia script (`embeddedPinia`) */
  pinia?: Record<string, unknown>
}

/** A page view's Lighthouse state by app (`pageState`): each app with a state or a value seen */
export type PageState = Record<string, AppState>

/**
 * What one island's render left in its Lighthouse graph (`islandState`), as a cached render keeps it and a page view
 * replays it (`replayIsland`): its own beacons it wrote with their values, the keys it read with their values and
 * whether they were its own, and the persisted ones it read. Its app's state merges it as it merges a rendered island's
 */
export type IslandState = {
  writes: [key: string, value: unknown][]
  reads: [key: string, value: unknown, own: boolean][]
  unset: string[]
}

/**
 * What an app's islands render from in a page view, besides their props (`islandInputs`): its prepared state's
 * snapshot (the state the page view's earlier calls carried, and what the app wrote before its islands) and the
 * digest of the beacons the process has noted (another app's beacon reads as its noted `initial`): the same in every
 * process that noted the same, so a store shared between processes keys by it too
 */
export type IslandInputs = { snapshot: Record<string, unknown>; notes: string }

/** The scoped runtime: Lighthouse's runtime object (protocol 1) and what the renderers use of it */
export type ScopedRuntime = LighthouseRuntime & {
  readonly scoped: true
  /** `apps`: only those apps' (one app of a call, as its part of the page is given: calls per microfrontend) */
  pageState(scope: RenderScope, apps?: readonly string[]): PageState
  noteBeacons(beacons: PageBeacons | undefined): void
  islandInputs(scope: RenderScope, app: string): IslandInputs
  islandState(): IslandState | undefined
  replayIsland(scope: RenderScope, island: PageIsland & { app: string }, state: IslandState): void
}

const MEMBERS: readonly string[] = BEACON_MEMBERS

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The owners a definition names (null: none, anyone) */
const ownersOf = (owner: Options['owner']) => (owner === undefined ? null : typeof owner === 'string' ? [owner] : owner)

/**
 * A server's Lighthouse runtime: a graph per app of a page view (`runRender`'s scope) and per island (`renderIsland`'s,
 * from a snapshot of its app's), stable objects over them, definitions kept for the process by the app and module they
 * came from. An app's graph holds its own beacons; another app's reads as the noted `initial` and drops writes.
 * Persisted beacons are the visitor's state, which a server never has: `undefined` there, their writes ignored
 */
export const createScopedRuntime = (): ScopedRuntime => {
  /** The initial values and action names the browser's import map notes (`noteBeacons`) */
  const notes = { initial: {} as Record<string, unknown>, actions: {} as Record<string, string[]> }
  /** What the notes were made from, as JSON: a call with the same notes keeps the digest */
  let notedText = 'null'
  /** The notes' digest (what a cached render was read with): their JSON's SHA-256, made when they change */
  let notesDigest = sha256Hex(notedText)
  /**
   * The process's own graph: what is read outside any page view, and where every definition meets the others once
   * (its problems, owners and actions, reported once for the process)
   */
  const outside = createRuntime(notes)
  /** Key → its definitions, in the order their app and module first gave one */
  const registry = new Map<string, Registration[]>()
  /** The keys a definition persists */
  const persisted = new Set<string>()
  /** The keys the apps' builds say a definition persists (`noteBeacons`): before, or without, their definer's module */
  let notedPersisted = new Set<string>()
  const isPersisted = (key: string) => persisted.has(key) || notedPersisted.has(key)
  /** Key → the names its handles have: true for a task's, false for an action's */
  const names = new Map<string, Map<string, boolean>>()
  /** Key → app → its stable handle */
  const handles = new Map<string, Map<string | null, Record<string, unknown>>>()
  const views = new WeakMap<RenderScope, PageView>()
  const islands = new WeakMap<RenderScope, Graph>()
  const apis = new Map<string, Lighthouse>()
  const warned = new Set<string>()

  /** A warning once per process (`seen`: else once per that set): in development, or `always` */
  const warn = (id: string, message: string, always = false, seen = warned) => {
    if (seen.has(id) || !(always || development())) return
    seen.add(id)
    console.warn(`[mariner] lighthouse: ${message}`)
  }

  /**
   * A key an app's state may hold: not persisted, not Helm's route (the browser takes it from its URL) nor its data
   * (Helm's own: `pageState` adds it)
   */
  const kept = (key: string) => !isPersisted(key) && key !== HELM_BEACON && key !== HELM_DATA && key !== PINIA_STATE

  const graph = (
    view: PageView,
    app: string | null,
    restored: Record<string, unknown>,
    island?: PageIsland,
    runtime: LighthouseRuntime = createRuntime(notes),
  ) => {
    const made: Graph = {
      runtime,
      view,
      app,
      restored,
      touched: new Set(),
      own: new Set(),
      written: new Set(),
      reads: new Set(),
      unset: new Set(),
      island,
    }
    return made
  }

  const viewOf = (scope: RenderScope) => {
    let view = views.get(scope)
    if (!view) {
      view = { sources: scope.sources ?? {}, state: scope.state ?? {}, apps: new Map(), warned: new Set() }
      views.set(scope, view)
    }
    return view
  }

  const appViewOf = (view: PageView, app: string | null) => {
    let found = view.apps.get(app)
    if (!found) {
      const carried = app === null ? undefined : view.state[app]
      const seed = Object.fromEntries(Object.entries(isRecord(carried) ? carried : {}).filter(([key]) => kept(key)))
      found = { seed, prepared: graph(view, app, seed), snapshot: undefined, islands: [] }
      for (const key of Object.keys(seed)) found.prepared.written.add(key)
      view.apps.set(app, found)
    }
    return found
  }

  /** A graph gets the key's definition when it first touches it, when it is its app's own beacon */
  const touch = (one: Graph, key: string) => {
    if (one.touched.has(key)) return
    one.touched.add(key)
    const registration = ownDefinition(one.view, one.app, key)
    if (registration) apply(one, key, registration)
  }

  /** The value of `key` in a graph, as the page (no read recorded); a replayed island's, as its render left it */
  const valueIn = (one: Graph, key: string) => {
    if (one.recorded) return one.recorded.get(key)
    touch(one, key)
    return graphApi(one.runtime, null).lighthouse(key).peek()
  }

  /**
   * The graph a call of `app` acts on (made on first use): in an island (`renderIsland`) the island's, from a snapshot
   * of its app's prepared state; else, in a page view (`runRender`), the app's; undefined outside one
   */
  const current = (app: string | null): Graph | undefined => {
    const scope = renderScope()
    if (!scope) return undefined
    const page = scope.parent ?? scope
    const view = viewOf(page)
    if (scope === page || !scope.island) return appViewOf(view, app).prepared
    let one = islands.get(scope)
    if (!one) {
      const owner = scope.island.app ?? app
      const appView = appViewOf(view, owner)
      one = graph(view, owner, snapshotOf(appView), scope.island)
      appView.islands.push(one)
      islands.set(scope, one)
    }
    return one
  }

  /**
   * Where every island of the app starts: its prepared graph's written values when its first island's graph is made
   * (or a cached render's inputs are read: `islandInputs`), persisted beacons left out
   */
  const snapshotOf = (appView: AppView) => {
    if (!appView.snapshot) {
      const entries: [string, unknown][] = []
      for (const key of appView.prepared.written) {
        if (!isPersisted(key)) entries.push([key, valueIn(appView.prepared, key)])
      }
      appView.snapshot = Object.fromEntries(entries)
    }
    return appView.snapshot
  }

  /**
   * `app`'s own definition of `key` in a page view: its last from the module the page view renders it with (any of
   * its modules when the page view names none), when its owners name it. Never another app's: what another app defines
   * is not this one's to render with
   */
  const ownDefinition = (view: PageView, app: string | null, key: string) => {
    const source = app === null ? undefined : view.sources[app]
    const found = registry
      .get(key)
      ?.findLast((one) => one.app === app && (source === undefined || one.source === source))
    return found?.owned ? found : undefined
  }

  /** Replays an own beacon's definition in a graph, with its restored value first (the definition keeps it) */
  const apply = (one: Graph, key: string, registration: Registration) => {
    if (!one.own.has(key) && Object.hasOwn(one.restored, key)) {
      graphApi(one.runtime, null).lighthouse(key).set(one.restored[key])
    }
    graphApi(one.runtime, registration.app).defineBeacon(key, registration.replay)
    one.own.add(key)
  }

  /** The beacon in the graph `app` acts on (else the process's): a read of it */
  const read = (app: string | null, key: string) => {
    const one = current(app)
    if (!one) return graphApi(outside, app).lighthouse(key)
    touch(one, key)
    one.reads.add(key)
    return graphApi(one.runtime, app).lighthouse(key)
  }

  /** A read of a persisted beacon: `undefined`, noted in the graph for the app's state script */
  const unset = (app: string | null, key: string) => {
    current(app)?.unset.add(key)
    return undefined
  }

  /**
   * A write as `app` (`change` does it) to the graph it acts on, the key marked written when its value changed.
   * Dropped (`none`), with a development warning, for a persisted beacon and outside a page view (once per key), and
   * for a beacon not the graph's app's own (once per page view and key)
   */
  const write = <T>(app: string | null, key: string, change: (beacon: GraphBeacon) => T, none: T): T => {
    if (isPersisted(key)) {
      warn(
        `persist:${key}`,
        `"${key}" is persisted (the visitor's state, which a server does not have): it is undefined on the server and a write there does nothing`,
      )
      return none
    }
    const one = current(app)
    if (!one) {
      warn(`outside:${key}`, `"${key}" was written outside a server render (runRender): no page view sees it`)
      return none
    }
    touch(one, key)
    if (!one.own.has(key)) {
      warn(
        `foreign:${key}`,
        `"${key}" is not ${one.app ?? 'the page'}'s own beacon (its owners do not name it, or it does not define it): a write or an action call on it while rendering on the server is dropped, since each microfrontend renders as if it were alone on the page. Change another app's state in the browser`,
        false,
        one.view.warned,
      )
      return none
    }
    const beacon = graphApi(one.runtime, app).lighthouse(key)
    const before = beacon.peek()
    const result = change(beacon)
    if (!Object.is(beacon.peek(), before)) one.written.add(key)
    return result
  }

  /** A task's method runs nothing (a render answers with what there is): a promise of false, as an action's false */
  const method =
    (app: string | null, key: string, name: string) =>
    (...args: unknown[]) => {
      if (names.get(key)?.get(name)) {
        warn(
          `task:${key}:${name}`,
          `"${key}".${name}() did nothing: no task runs on the server. Load what the render needs before it (the app's cargo, a route's loader)`,
        )
        return Promise.resolve(false)
      }
      return write(
        app,
        key,
        (beacon) => (typeof beacon[name] === 'function' ? (beacon[name] as Call)(...args) === true : false),
        false,
      )
    }

  /** A subscription to what never changes on the server: called once */
  const once = (app: string | null, key: string, fn: (value: unknown) => void, value: unknown): Stop => {
    try {
      fn(value)
    } catch (error) {
      console.error(`[mariner] lighthouse: subscriber failed`, { app, key }, error)
    }
    return () => {}
  }

  /** One handle per app and key, for every graph: each call acts on the graph of what is being rendered */
  const handleOf = (app: string | null, key: string) => {
    let byApp = handles.get(key)
    if (!byApp) handles.set(key, (byApp = new Map()))
    let handle = byApp.get(app)
    if (handle) return handle
    handle = {
      key,
      get owners() {
        return read(app, key).owners
      },
      get: () => (isPersisted(key) ? unset(app, key) : read(app, key).get()),
      peek: () => (isPersisted(key) ? unset(app, key) : read(app, key).peek()),
      set: (value: unknown) => write(app, key, (beacon) => beacon.set(value), undefined),
      update: (fn: (current: unknown) => unknown) => write(app, key, (beacon) => beacon.update(fn), undefined),
      subscribe: (fn: (value: unknown) => void): Stop =>
        isPersisted(key) ? once(app, key, fn, unset(app, key)) : read(app, key).subscribe(fn),
      // No task runs on the server
      pending: {
        get: () => false,
        peek: () => false,
        subscribe: (fn: (value: unknown) => void): Stop => once(app, key, fn, false),
      },
    }
    for (const name of names.get(key)?.keys() ?? []) handle[name] = method(app, key, name)
    byApp.set(app, handle)
    return handle
  }

  /** The names (a task's: `task`) become methods of every handle of the key (those made later get them too) */
  const learn = (key: string, list: Iterable<string>, task: boolean) => {
    let known = names.get(key)
    if (!known) names.set(key, (known = new Map()))
    for (const name of list) {
      if (MEMBERS.includes(name)) continue
      const had = known.has(name)
      known.set(name, task)
      if (had) continue
      for (const [app, handle] of handles.get(key) ?? []) handle[name] = method(app, key, name)
    }
  }

  /** Keeps a definition for the process (the same app and module again replaces its own: a module run again) */
  const register = (app: string | null, source: string | undefined, key: string, given: Options) => {
    const { persist, sync: _sync, ...options } = given
    if (persist) persisted.add(key)
    const actions = Object.fromEntries(
      Object.entries(options.actions ?? {}).filter(([name]) => !MEMBERS.includes(name)),
    )
    const owners = ownersOf(options.owner)
    const registration: Registration = {
      app,
      source,
      options,
      replay: { ...options, actions, tasks: undefined },
      owned: app === null || owners === null || owners.includes(app),
    }
    let list = registry.get(key)
    if (!list) registry.set(key, (list = []))
    const at = list.findIndex((one) => one.app === app && one.source === source)
    if (at === -1) list.push(registration)
    else list[at] = registration
    learn(key, Object.keys(options.tasks ?? {}), true)
    learn(key, Object.keys(actions), false)
    graphApi(outside, app).defineBeacon(key, options)
    return registration
  }

  const define = (app: string | null, source: string | undefined, key: string, options: Options) => {
    const registration = register(app, source, key, options)
    // Made during a render: the graph being rendered has it too, when it is that graph's app's own
    const one = current(app)
    if (one && one.app === app && !one.own.has(key) && ownDefinition(one.view, app, key) === registration) {
      one.touched.add(key)
      apply(one, key, registration)
    }
    return handleOf(app, key)
  }

  /** A `computed` for every graph: one per graph (and one outside), made on its first read there */
  const computedOf = (app: string | null, fn: () => unknown): Computed<unknown> => {
    const perGraph = new WeakMap<Graph, Computed<unknown>>()
    let own: Computed<unknown> | undefined
    const now = () => {
      const one = current(app)
      if (!one) return (own ??= graphApi(outside, app).computed(fn))
      let made = perGraph.get(one)
      if (!made) perGraph.set(one, (made = graphApi(one.runtime, app).computed(fn)))
      return made
    }
    return {
      get: () => now().get(),
      peek: () => now().peek(),
      subscribe: (listener) => now().subscribe(listener),
    }
  }

  const runtimeNow = (app: string | null) => current(app)?.runtime ?? outside

  const forApp = (app: string | null, options?: AppOptions): Lighthouse => {
    const source = options?.source
    const id = JSON.stringify([app, source ?? null])
    let api = apis.get(id)
    if (api) return api
    const own = () => graphApi(runtimeNow(app), app)
    api = {
      app,
      defineBeacon: (key: string, given: Options) => define(app, source, key, given),
      lighthouse: (key: string) => handleOf(app, key),
      computed: (fn: () => unknown) => computedOf(app, fn),
      effect: (fn: () => unknown) => own().effect(fn),
      batch: <T>(fn: () => T) => own().batch(fn),
      untracked: <T>(fn: () => T) => own().untracked(fn),
      emit: (name: string, payload?: unknown) => own().emit(name, payload),
      on: (name: string, listener: Parameters<GraphApi['on']>[1]) => own().on(name, listener),
      inspect: () => runtimeNow(app).inspect(),
    } as unknown as Lighthouse
    apis.set(id, api)
    return api
  }

  /** An island in words, for the warnings */
  const named = (one: Graph) => {
    const { index, app, id } = one.island!
    return `island ${index + 1}${app ? ` (${app}${id ? ` #${id}` : ''})` : ''}`
  }

  /**
   * In development, once per page view, app and key: two islands of the app wrote other values (the browser runs them
   * in mount order: one will not match), or one wrote a beacon another read (that one rendered the value from before
   * the renders; in the browser it may read the writer's)
   */
  const raced = (view: PageView, app: string, appView: AppView, writers: Map<string, Graph[]>) => {
    const advice = `write state ${app}'s other islands read in its cargo or a loader, before the islands render`
    for (const [key, list] of writers) {
      const first = list[0]!
      const other = list.find((one) => !sameValue(valueIn(one, key), valueIn(first, key)))
      if (other) {
        warn(
          `values:${app}:${key}`,
          `"${key}": ${named(first)} and ${named(other)} wrote other values while rendering; the page's state takes ${named(list.at(-1)!)}'s, the last one's, and in the browser they run in mount order: ${advice}`,
          false,
          view.warned,
        )
        continue
      }
      const reader = appView.islands.find((one) => !list.includes(one) && one.reads.has(key))
      if (reader) {
        warn(
          `read:${app}:${key}`,
          `"${key}": ${named(first)} wrote it while rendering and ${named(reader)} read it, which rendered the value from before the renders (in the browser it may read the written one): ${advice}`,
          false,
          view.warned,
        )
      }
    }
  }

  /** One app's state after the renders: its prepared graph's, then its islands' writes in their order */
  const appState = (view: PageView, app: string, appView: AppView): AppState | undefined => {
    const graphs = [appView.prepared, ...appView.islands.toSorted((a, b) => a.island!.index - b.island!.index)]
    const merged = new Map<string, unknown>()
    const writers = new Map<string, Graph[]>()
    for (const one of graphs) {
      for (const key of one.written) {
        merged.set(key, valueIn(one, key))
        if (one.island) {
          const list = writers.get(key)
          if (list) list.push(one)
          else writers.set(key, [one])
        }
      }
    }
    if (development()) raced(view, app, appView, writers)
    // A kept render replayed (`replayIsland`) says which beacons were its app's own when it rendered: a process that
    // never rendered the app (its definition made in a render, a store shared between processes) takes its word
    const replayedOwn = new Set<string>()
    for (const one of graphs) if (one.recorded) for (const key of one.own) replayedOwn.add(key)
    const state: Record<string, unknown> = {}
    const changed: Record<string, unknown> = {}
    for (const [key, value] of merged) {
      touch(appView.prepared, key)
      if (!kept(key) || !(appView.prepared.own.has(key) || replayedOwn.has(key))) continue
      const lost = jsonLoss(value)
      if (lost !== undefined) {
        warn(
          `json:${key}`,
          `"${key}" is left out of the page's state: JSON does not keep ${lost} (the browser starts from its definition's initial)`,
          true,
        )
        continue
      }
      state[key] = value
      if (!Object.hasOwn(appView.seed, key) || !sameValue(appView.seed[key], value)) changed[key] = value
    }
    // What its renders read that the page may hold at another value when the islands hydrate: another app's beacon (its
    // noted `initial`), a persisted one (`undefined`), and its own one no graph wrote (its definition's `initial`, which
    // the page may have changed by then); a value JSON cannot keep is left out (the page's value hydrates)
    const read = new Map<string, unknown>()
    for (const one of graphs) {
      for (const key of one.reads) {
        if (!kept(key) || (one.own.has(key) && merged.has(key))) continue
        const value = valueIn(one, key)
        if (value === undefined || jsonLoss(value) === undefined) read.set(key, value)
      }
      for (const key of one.unset) read.set(key, undefined)
    }
    const seen: SeenEntry[] = []
    for (const key of [...read.keys()].sort()) {
      const value = read.get(key)
      seen.push(value === undefined ? [key] : [key, value])
    }
    if (!hasKeys(state) && !seen.length) return undefined
    return { state, changed, seen }
  }

  const pageState = (scope: RenderScope, only?: readonly string[]): PageState => {
    const page = scope.parent ?? scope
    const view = views.get(page)
    const result: PageState = {}
    const asked = (app: string | null) => app !== null && (!only || only.includes(app))
    // An app no call of this page view touched Lighthouse for: what it carried, carried on
    for (const [app, carried] of Object.entries(page.state ?? {})) {
      if (!asked(app) || view?.apps.has(app) || !isRecord(carried)) continue
      const state = Object.fromEntries(Object.entries(carried).filter(([key]) => kept(key)))
      if (hasKeys(state)) result[app] = { state, changed: {}, seen: [] }
    }
    if (view) {
      for (const [app, appView] of view.apps) {
        const found = !asked(app) ? undefined : appState(view, app!, appView)
        if (found) result[app!] = found
      }
    }
    return result
  }

  const noteBeacons = (beacons: PageBeacons | undefined) => {
    const text = JSON.stringify(beacons ?? null)
    if (text !== notedText) {
      notedText = text
      notesDigest = sha256Hex(text)
    }
    notes.initial = beacons?.initial ?? {}
    notes.actions = beacons?.actions ?? {}
    notedPersisted = new Set(beacons?.persisted)
    for (const [key, list] of Object.entries(beacons?.tasks ?? {})) learn(key, list, true)
    for (const [key, list] of Object.entries(notes.actions)) learn(key, list, false)
  }

  const islandInputs = (scope: RenderScope, app: string): IslandInputs => {
    const page = scope.parent ?? scope
    const appView = views.get(page)?.apps.get(app)
    if (appView) return { snapshot: snapshotOf(appView), notes: notesDigest }
    // Nothing of this page view touched the app's Lighthouse yet and nothing it keeps was carried: its islands start
    // from nothing, as `snapshotOf` would say, with no graph made for it (a runtime per app per page view, about 1 µs)
    const carried = page.state?.[app]
    if (!isRecord(carried) || !Object.keys(carried).some(kept)) return { snapshot: {}, notes: notesDigest }
    return { snapshot: snapshotOf(appViewOf(viewOf(page), app)), notes: notesDigest }
  }

  /**
   * What the island being rendered (`renderIsland`'s scope) left in its graph: undefined outside an island, an empty
   * state for an island that never used Lighthouse
   */
  const islandState = (): IslandState | undefined => {
    const scope = renderScope()
    if (!scope?.island) return undefined
    const one = islands.get(scope)
    if (!one) return { writes: [], reads: [], unset: [] }
    const writes: IslandState['writes'] = []
    for (const key of one.written) writes.push([key, valueIn(one, key)])
    const reads: IslandState['reads'] = []
    for (const key of one.reads) reads.push([key, valueIn(one, key), one.own.has(key)])
    return { writes, reads, unset: [...one.unset] }
  }

  /**
   * Puts an island's recorded state (`islandState` of an earlier render with the same inputs) in its app's state for
   * the page view, as if it had rendered: `pageState` merges it in its order with the others
   */
  const replayIsland = (scope: RenderScope, island: PageIsland & { app: string }, state: IslandState) => {
    if (state.writes.length === 0 && state.reads.length === 0 && state.unset.length === 0) return
    const view = viewOf(scope.parent ?? scope)
    const appView = appViewOf(view, island.app)
    const recorded = new Map<string, unknown>()
    const own = new Set<string>()
    for (const [key, value, owned] of state.reads) {
      recorded.set(key, value)
      if (owned) own.add(key)
    }
    for (const [key, value] of state.writes) {
      recorded.set(key, value)
      own.add(key)
    }
    // No runtime of its own: no render acts on it (the process's stands in)
    const one = graph(view, island.app, {}, island, outside)
    for (const key of recorded.keys()) one.touched.add(key)
    for (const key of own) one.own.add(key)
    for (const [key] of state.writes) one.written.add(key)
    for (const [key] of state.reads) one.reads.add(key)
    for (const key of state.unset) one.unset.add(key)
    one.recorded = recorded
    appView.islands.push(one)
  }

  return {
    protocol: LIGHTHOUSE_PROTOCOL,
    version: outside.version,
    scoped: true,
    forApp,
    inspect: () => runtimeNow(null).inspect(),
    serverValue: () => undefined,
    pageState,
    noteBeacons,
    islandInputs,
    islandState,
    replayIsland,
  }
}

const KEY = Symbol.for(LIGHTHOUSE_GLOBAL)
const HELM_KEY = Symbol.for(HELM_GLOBAL)

type Holder = Record<symbol, (LighthouseRuntime & Partial<ScopedRuntime>) | undefined>
type HelmHolder = Record<symbol, ({ scoped?: boolean } & Partial<ScopedHelm>) | undefined>

/** The process's scoped runtime, when `installServerRuntimes()` installed one */
const scopedRuntime = (): ScopedRuntime | undefined => {
  const found = (globalThis as unknown as Holder)[KEY]
  return found?.scoped === true && typeof found.pageState === 'function' ? (found as ScopedRuntime) : undefined
}

/** The process's scoped Helm, when `installServerRuntimes()` installed one */
const scopedHelm = (): ScopedHelm | undefined => {
  const found = (globalThis as unknown as HelmHolder)[HELM_KEY]
  return found?.scoped === true && typeof found.pageRoutes === 'function' ? (found as ScopedHelm) : undefined
}

const warnedTaken = new Set<string>()

/** A runtime of `what` was installed before the server's (a server module imported first): it stays, warned once */
const taken = (what: string) => {
  if (warnedTaken.has(what)) return
  warnedTaken.add(what)
  console.warn(
    `[mariner] installServerRuntimes(): a ${what} runtime was installed before it (a server module imported first): it stays, and its state is the process's, shared by every request`,
  )
}

/**
 * Installs the server's runtimes (experimental): Lighthouse's at `globalThis[Symbol.for('mariner.lighthouse')]`, so
 * each app of a page view (`runRender`) has a graph of its own, and each island (`renderIsland`) one made from a
 * snapshot of its app's; Helm's at `globalThis[Symbol.for('mariner.helm')]`, so each app of a page view has a Helm
 * of its own at the page view's URL (`RenderScope.url`, `base`) with its own loaders' data (`prepareRoutes`): every
 * microfrontend renders as if it were alone on the page. Call it before the first server module is imported (each
 * module's bundled cores keep the runtimes they find on first use); the renderers (`createMarinerRenderer`, the serve
 * handler's endpoint, `sail dev`) call it themselves. Calling it again does nothing; a runtime installed already by a
 * server module's core is left alone, with a warning (its state is the process's, shared by every request)
 */
export const installServerRuntimes = () => {
  const holder = globalThis as unknown as Holder
  const found = holder[KEY]
  if (found?.scoped !== true) {
    if (found) taken('Lighthouse')
    else holder[KEY] = createScopedRuntime()
  }
  const helms = globalThis as unknown as HelmHolder
  const helm = helms[HELM_KEY]
  if (helm?.scoped !== true) {
    if (helm) taken('Helm')
    else helms[HELM_KEY] = createScopedHelm()
  }
}

/**
 * The state of the page view of `scope`, by app (`PageState`; `apps`: only those apps', one app's part of a call):
 * its Lighthouse state, with Helm's data
 * (`mariner:helm:data`: in `state` for the next call's context, in `seen` for the page when this call gave or changed
 * it); without the scoped runtimes, what it carried
 */
export const pageState = (scope: RenderScope, apps?: readonly string[]): PageState => {
  const found = scopedRuntime()
  const result: PageState = {}
  if (found) Object.assign(result, found.pageState(scope, apps))
  else {
    for (const [app, state] of Object.entries(scope.state ?? {})) {
      if ((!apps || apps.includes(app)) && isRecord(state) && hasKeys(state)) {
        result[app] = { state, changed: {}, seen: [] }
      }
    }
  }
  const routes = scopedHelm()?.pageRoutes(scope, apps)
  for (const [app, { data, changed }] of Object.entries(routes?.apps ?? {})) {
    const one = (result[app] ??= { state: {}, changed: {}, seen: [] })
    one.state = { ...one.state, [HELM_DATA]: data }
    if (changed) one.seen = [...one.seen, [HELM_DATA, data]]
  }
  // Each app's pinias (a server build's `createPinia`): their stores for the next call, and for the page when changed
  for (const [app, { state, changed }] of Object.entries(pagePinia(scope, apps))) {
    const one = (result[app] ??= { state: {}, changed: {}, seen: [] })
    one.state = { ...one.state, [PINIA_STATE]: state }
    if (changed) one.pinia = state
  }
  return result
}

/**
 * Prepares the page view's routes (experimental; inside `runRender`, before its islands render): Helm's route at the
 * page view's URL under its base (`RenderScope.url`, `base`), and for each app its `defineRoutes` loaders whose route
 * the URL matches and its router's preparation, each app on its own. Their data is the app's islands' (another app's
 * route has none on the server), embedded for the browser, which runs no loader again for it. A call whose context
 * carries an app's data for the same URL runs none. The renderers call it; nothing without `installServerRuntimes()`
 */
export const prepareRoutes = async (options: PrepareRoutesOptions) => {
  await scopedHelm()?.prepareRoutes(options)
}

/**
 * Whether a loader (or a router's preparation) ran in the page view of `scope` (`apps`: for those apps): the page is
 * per request
 */
export const routesRan = (scope: RenderScope, apps?: readonly string[]) =>
  scopedHelm()?.pageRoutes(scope, apps).ran === true

/**
 * The redirect of the island being rendered (inside `renderIsland`): a navigation to another URL while it rendered,
 * or its app's (a router's preparation); undefined when none
 */
export const renderRedirect = (app?: string) => scopedHelm()?.renderRedirect(app)

/**
 * The apps whose router ran an action for the page's form in the page view of `scope` (`prepareRoutes`' `submission`),
 * and the `Set-Cookie` values its response gave
 */
export const submissions = (scope: RenderScope) => scopedHelm()?.submissions(scope)

/** Gives the scoped Helm the apps' routes, as the browser's import map notes them (`pageRoutesOf`, `createDevRoutes`) */
export const noteRoutes = (routes: HelmRoutes | undefined) => scopedHelm()?.noteRoutes(routes)

/** Gives the scoped runtime the beacons' `initial` values and action names, as the browser's import map notes them */
export const noteBeacons = (beacons: PageBeacons | undefined) => scopedRuntime()?.noteBeacons(beacons)

/**
 * What the islands of `app` render from in the page view of `scope`, besides their props (a cached render's key):
 * its Lighthouse snapshot and the notes' version; undefined without the scoped runtime
 */
export const islandInputs = (scope: RenderScope, app: string) => scopedRuntime()?.islandInputs(scope, app)

/** What the island being rendered left in its Lighthouse graph (inside `renderIsland`, after its render) */
export const islandState = () => scopedRuntime()?.islandState()

/** Replays a cached island's Lighthouse state in the page view of `scope`, as if it had rendered there */
export const replayIsland = (scope: RenderScope, island: PageIsland & { app: string }, state: IslandState) =>
  scopedRuntime()?.replayIsland(scope, island, state)

/**
 * Whether the app has a Helm in the page view of `scope` (routes, or a route read while rendering): its renders depend
 * on the page's URL
 */
export const usesRoutes = (scope: RenderScope, app: string) => scopedHelm()?.usesRoutes(scope, app) ?? false

/** The app's Helm data in the page view of `scope` (its route and loaders' data): undefined when it has none */
export const appRouteData = (scope: RenderScope, app: string): unknown =>
  scopedHelm()?.pageRoutes(scope, [app]).apps[app]?.data
