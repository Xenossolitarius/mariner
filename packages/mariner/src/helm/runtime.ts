// One Helm per page: the route a beacon in Lighthouse's graph, the apps' route tables, the page's one navigation
// listener and a navigation's phases (guards, loaders, one commit, after). `index.ts` installs the first one
// created on the page and every copy of the module uses it
// Named imports, never the namespace: a shared core's Helm imports Lighthouse's entry module, whose namespace object
// would split Lighthouse's code into a chunk of its own (a second request)
import { type Computed, forApp as lighthouseFor, type LighthouseRuntime, serverValue } from 'mariner-fe/lighthouse'
import type { HelmErrorDetail, HelmErrorInfo, MarinerPage } from '../navigator/types'
import {
  buildPath,
  byRank,
  compile,
  type Compiled,
  matchPath,
  problem,
  segmentsOf,
  type Value,
  valueOf,
  type ValueType,
  valueType,
} from './pattern'
import type {
  AskOptions,
  Guard,
  HandleMatch,
  Helm,
  HelmInspector,
  HelmRuntime,
  HelmServerData,
  LoaderContext,
  NavigateOptions,
  NavigateTarget,
  NavigationEntry,
  NavigationResult,
  NavigationStatus,
  NavigationType,
  Query,
  QueryInput,
  QueryKeys,
  Route,
  RouteDefinition,
  RouteHandle,
  Routes,
  RouteTable,
  Stop,
} from './types'

/** Params and query values as the runtime reads them: each the value of its type */
type Params = Record<string, Value>
/** Params as `href` takes them (a number or a boolean written as text) */
type GivenParams = Parameters<typeof buildPath>[1]

/** What the runtime object offers (`HelmRuntime`): a copy expecting another one keeps a Helm of its own */
export const PROTOCOL = 1

declare const __MARINER_VERSION__: string | undefined
/** mariner-fe's version, written in by the package build */
export const VERSION = typeof __MARINER_VERSION__ === 'string' ? __MARINER_VERSION__ : '0.0.0-dev'

/** The inspector's log keeps the last this many navigations */
export const LOG_SIZE = 50

/** The longest a commit waits for the apps to say they rendered (a subscriber's promise), in milliseconds */
export const RENDER_WAIT = 500

/** The Lighthouse beacon holding the page's route: owned by `mariner`, so no app may write it */
export const ROUTE_BEACON = 'mariner:helm'

/**
 * Server rendering (experimental): the key of an app's Helm data in its state script's `seen` (`HelmServerData`;
 * `exports.ts` `HELM_DATA`, which the core does not import)
 */
export const SERVER_DATA = 'mariner:helm:data'

/** Helm's own part of a history entry's state: `{ s: { [app]: state }, i: index (History fallback) }` */
const KEY = 'mariner'

/** Where an app is mounted: the adapters name it on the target (`navigator/instrument.ts`), for its plain links */
const MOUNTED = Symbol.for('mariner.app')

/** An `'app:name'` route name (not a URL: no `/`, `?` or `#`) */
const NAME = /^[^\s/?#:]+:[^\s/?#:]+$/
const KEYED = /^([^:]+):(.+)$/

declare const __MARINER_DEV__: boolean | undefined
/**
 * Whether this copy has its development checks: Mariner's own build of the shared core writes the answer in, so a
 * production build has none of their code; any other bundler keeps them, and {@link dev} decides when they run
 */
const DEV = typeof __MARINER_DEV__ === 'boolean' ? __MARINER_DEV__ : true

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
const now = () => (typeof performance === 'undefined' ? Date.now() : performance.now())

/**
 * Reports what failed in a callback Helm ran for an app: a `mariner:error` on `document` (it bubbles to
 * `window`) with the app's release when the page knows it; on the console too in development (or without a `document`)
 */
export const report = (
  error: unknown,
  app: string | null,
  info: HelmErrorInfo,
  where?: { route?: string; url?: string },
) => {
  const browser = typeof document !== 'undefined'
  if ((DEV && dev()) || !browser) console.error(`[mariner] helm: ${info} failed`, { app, ...where }, error)
  if (!browser) return
  const release = app ? page()?.releases?.[app] : undefined
  const detail: HelmErrorDetail = { app, phase: 'helm', error, info, ...where, ...(release && { release }) }
  document.dispatchEvent(new CustomEvent('mariner:error', { bubbles: true, detail }))
}

/** A page load, where Helm does not handle a navigation (the History fallback; the Navigation API loads by itself) */
const pageLoad = (url: string, replace: boolean) => (replace ? location.replace(url) : location.assign(url))

/** The base as a path prefix: a leading `/`, no trailing one (`''` for none) */
const normalize = (base = '') => {
  const trimmed = base.replace(/\/+$/, '')
  return trimmed && !trimmed.startsWith('/') ? `/${trimmed}` : trimmed
}

/** A path without its trailing slash, as patterns match it: a static host serves `/item/1` at `/item/1/` */
const unslashed = (path: string | null) => path?.replace(/(.)\/$/, '$1')

const sameParams = (a: Params, b: Params) => {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

/** A deferred result whose rejection nobody has to handle (as the Navigation API's own promises) */
const deferred = <T>() => {
  const result = Promise.withResolvers<T>()
  result.promise.catch(() => {})
  return result
}

/** What a navigation answers with, before it is known: {@link NavigationResult}'s promises */
type Outcome = { committed: PromiseWithResolvers<Route>; finished: PromiseWithResolvers<Route> }
const outcome = (): Outcome => ({ committed: deferred(), finished: deferred() })
const promises = ({ committed, finished }: Outcome): NavigationResult => ({
  committed: committed.promise,
  finished: finished.promise,
})
const done = ({ committed, finished }: Outcome, route: Route) => {
  committed.resolve(route)
  finished.resolve(route)
}
const fail = ({ committed, finished }: Outcome, error: unknown) => {
  committed.reject(error)
  finished.reject(error)
}

const quiet = (result: { committed?: Promise<unknown>; finished?: Promise<unknown> }) => {
  result.committed?.catch(() => {})
  result.finished?.catch(() => {})
}

/** Runs `fn` in a task of its own, after the current one (a message: not throttled in a background tab as a timer is) */
const nextTask = (fn: () => void) => {
  if (typeof MessageChannel === 'undefined') return void setTimeout(fn)
  const channel = new MessageChannel()
  channel.port1.onmessage = () => {
    channel.port1.close()
    fn()
  }
  channel.port2.postMessage(0)
}

type AnyLoader = (context: LoaderContext) => unknown

/** A match as the runtime builds it (typed per table by `Routes`) */
type Match = { name: string; params: Params; search: string; data: unknown }

/** A table's routes, most specific first */
type Compiling = [name: string, pattern: Compiled][]

const ranked = (routes: Compiling) => routes.sort((a, b) => byRank(a[1], b[1]))
const sources = (routes: Compiling) => Object.fromEntries(routes.map(([name, { source }]) => [name, source]))

/** A registered table: its routes most specific first, its loaders, its subscriptions, its match of the page's route */
type Table = {
  app: string | null
  routes: Compiling
  loaders: Readonly<Record<string, AnyLoader | undefined>>
  handle: Routes
  live: number
  match?: Computed<Match | null>
  last?: Match | null
  priming?: Route
}

/** An app's tables (the newest first), the query keys it declared, its route and query subscriptions */
type AppEntry = { tables: Table[]; keys: string[]; live: number }

/** A table's route matched: the table, the route's name, its params */
type Found = [table: Table, name: string, params: Params]

/** A navigation Helm handles, from its start to its end */
type Nav = Outcome & {
  id: number
  url: URL
  type: NavigationType
  app: string | null
  info: unknown
  /** The new entry's state, whole (the Navigation API's shape: `{ mariner: { s } }`) */
  entry: unknown
  from: Route
  fromKey?: string
  key?: string
  start: number
  controller: AbortController
  /** Its guards let it go (or an `ask()` did) */
  guarded?: boolean
  /** The Navigation API's `intercept` has it */
  intercepted?: boolean
  /** Only query keys an app `set`: the page stays where it is (no scroll, focus, announcement or View Transition) */
  still?: boolean
  route?: Route
  status?: NavigationStatus
  refusedBy?: string | null
}

type EntryState = { s?: Record<string, unknown>; i?: number } | undefined

/**
 * `createRuntime`'s options: `passive` (a copy of another protocol: follows the page's navigations, handles none),
 * `load` (tests); server rendering (experimental, `mariner-fe/server`'s runtime): `server`, the page view's URL, base,
 * the map's tables and the app's server data in place of the page's (no history, no listeners: a first load only), and
 * `lighthouse`, the `forApp` of the graph its route is a beacon of in place of the page's
 */
export type RuntimeOptions = {
  passive?: boolean
  load?: (url: string, replace: boolean) => void
  server?: { url?: string; data?: HelmServerData } & NonNullable<MarinerPage['helm']>
  lighthouse?: LighthouseRuntime['forApp']
}

/** A new Helm for the page; `close()` (tests) removes its listeners */
export const createRuntime = ({
  passive = false,
  load = pageLoad,
  server,
  lighthouse: lighthouseOf = lighthouseFor,
}: RuntimeOptions = {}): HelmRuntime & {
  close(): void
} => {
  const lighthouse = lighthouseOf('mariner')
  const browser = typeof location !== 'undefined' && typeof document !== 'undefined'
  const navigation = browser ? (globalThis as { navigation?: Navigation }).navigation : undefined
  const handling = browser && !passive
  const given = server ?? page()?.helm
  let base = normalize(given?.base)
  const apps = new Map<string | null, AppEntry>()
  /**
   * The tables the page's import map names (`window.__MARINER__.helm.routes`, from the apps' manifests), read once:
   * for `href` and route handles alone (`'app3:product'` for an app not on the page: its URL loads the page), after
   * the app's own, never matched for a navigation. A pattern Helm cannot compile is left out
   */
  const maps = new Map<string, Table>()
  for (const [app, table] of Object.entries(given?.routes ?? {})) {
    const routes: Compiling = []
    for (const [name, source] of Object.entries(table ?? {}))
      try {
        routes.push([name, compile(source, given?.params?.[app]?.[name])])
      } catch {
        // Left out
      }
    if (routes.length) maps.set(app, { routes: ranked(routes) } as Table)
  }
  const tables = new WeakMap<Routes, Table>()
  const guards = new Set<{ fn: Guard; app: string | null }>()
  /** The loaders' results of each route committed: by table */
  const loaded = new WeakMap<Route, Map<Table, unknown>>()
  const records = new Map<number, Nav>()
  const priming = new Set<AbortController>()
  const entries: NavigationEntry[] = []
  const watchers = new Set<() => void>()
  const warned = new Set<string>()
  const helms = new Map<string | null, Helm>()
  const cleanups: (() => void)[] = []
  let current: Nav | undefined
  /** The promises subscribers returned during a commit: the apps rendering it */
  let acks: PromiseLike<unknown>[] | undefined
  let ids = 0
  let restoring = false
  let region: HTMLElement | undefined
  let title = browser ? document.title : ''
  let queue: { to: NavigateTarget; options: NavigateOptions; app: string | null; still?: boolean }[] = []
  let batch: Outcome | undefined
  /** `settled()`'s callers, woken once no navigation is in progress */
  let idle: ((route: Route) => void)[] = []
  /** The guards' controllers of `ask()`s in progress: a navigation starting aborts them (the newest wins) */
  const asking = new Set<AbortController>()
  /** What an `ask()` the guards let go approved: the app's next navigation there, from the same route, skips them */
  let approved: { href: string; from: Route } | undefined
  /**
   * The traversal `go()` asked for: the next traversal to its entry (by key on the Navigation API; the next one in the
   * fallback) is it, with its promises and its app
   */
  let traversal: (Outcome & { app: string | null; key?: string }) | undefined

  /** Whether a traversal to the entry `key` is the one `go()` asked for */
  const asked = (key: string | undefined) => !!traversal && (!traversal.key || traversal.key === key)

  const tell = () => {
    for (const watcher of [...watchers]) {
      try {
        watcher()
      } catch (error) {
        report(error, null, 'inspect')
      }
    }
  }

  const under = (pathname: string) =>
    !base ? pathname : pathname === base || pathname.startsWith(`${base}/`) ? pathname.slice(base.length) || '/' : null

  /** Helm's part of the current entry's state */
  const ours = (): EntryState =>
    (navigation ? navigation.currentEntry?.getState() : browser && history.state)?.[KEY] as EntryState

  const locate = (type: Route['type']): Route => {
    const at = browser ? location.href : server?.url
    if (!at) return { href: '', path: null, search: '', index: 0, type }
    const url = new URL(at)
    const index = (navigation ? navigation.currentEntry?.index : ours()?.i) ?? 0
    return { href: url.href, path: under(url.pathname), search: url.search, index, type }
  }

  // Defined by `mariner` (the first Helm on the page), so no app may set it; a later one sets where the page is now
  const atLoad = locate('load')
  const route = lighthouse.defineBeacon(ROUTE_BEACON, { initial: atLoad, owner: 'mariner' })
  route.set(atLoad)

  const entryOf = (app: string | null) => {
    let entry = apps.get(app)
    if (!entry) apps.set(app, (entry = { tables: [], keys: [], live: 0 }))
    return entry
  }

  const isLive = (entry: AppEntry) => entry.live > 0 || entry.tables.some((table) => table.live > 0)

  const find = (table: Table, segments: string[] | undefined): Found | undefined => {
    if (segments)
      for (const [name, compiled] of table.routes) {
        const params = matchPath(compiled, segments)
        if (params) return [table, name, params]
      }
  }

  const liveApps = () => [...apps.values()].filter(isLive)

  /** The routes the path matches: each table of each live app */
  const matchesOf = (path: string | null) => {
    const segments = segmentsOf(path)
    return liveApps().flatMap(({ tables }) =>
      tables.map((table) => find(table, segments)).filter((found) => found !== undefined),
    )
  }

  /** Whether `url` is where the page is but for query keys live apps declared */
  const ownKeys = (url: URL) => {
    const keys = liveApps().flatMap((entry) => entry.keys)
    const [here, there] = [route.peek().href, url].map((at) => {
      const rest = new URL(at)
      for (const key of keys) rest.searchParams.delete(key)
      return rest.pathname + rest.searchParams
    })
    return here === there && url.search !== route.peek().search
  }

  const handles = (url: URL) =>
    handling && url.origin === location.origin && (matchesOf(under(url.pathname)).length > 0 || ownKeys(url))

  /** What the table matches of the page's route: a computed, the same object while name, params, search and data are */
  const matchOf = (table: Table) =>
    (table.match ??= lighthouse.computed(() => {
      const { path, search } = route.get()
      const found = find(table, segmentsOf(path))
      const next: Match | null = found
        ? { name: found[1], params: found[2], search, data: loaded.get(route.get())?.get(table) }
        : null
      const last = table.last
      return (table.last =
        last &&
        next &&
        last.name === next.name &&
        last.search === next.search &&
        Object.is(last.data, next.data) &&
        sameParams(last.params, next.params)
          ? last
          : next)
    }))

  /** Calls a subscriber: its error is reported, its promise (during a commit) is an app rendering */
  const call = (fn: (value: never) => unknown, value: unknown, app: string | null) => {
    try {
      const result = (fn as (value: unknown) => unknown)(value)
      if (acks && typeof (result as PromiseLike<unknown> | undefined)?.then === 'function')
        acks.push(result as PromiseLike<unknown>)
    } catch (error) {
      report(error, app, 'subscriber')
    }
  }

  /** The region the announcements go in: one per page, polite, visually hidden */
  const announcer = () => {
    if (!region?.isConnected && document.body) {
      region = document.createElement('div')
      region.setAttribute('aria-live', 'polite')
      region.setAttribute('aria-atomic', 'true')
      region.setAttribute('data-mariner-announcer', '')
      region.style.cssText =
        'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap'
      document.body.append(region)
    }
    return region
  }

  /** A subscription making its holder live: `read` in an effect attributed to `app`, `fn` called untracked */
  const watch = <T>(read: () => T, fn: (value: T) => unknown, app: string | null, holder: { live: number }): Stop => {
    holder.live++
    if (handling) announcer()
    tell()
    const stop = lighthouseOf(app).effect(() => {
      const value = read()
      lighthouse.untracked(() => call(fn, value, app))
    })
    let on = true
    return () => {
      if (!on) return
      on = false
      stop()
      holder.live--
      tell()
    }
  }

  /** The route again, from the page's URL, without a navigation's phases (a URL Helm did not handle, the base) */
  const follow = (type: Route['type']) => {
    const previous = route.peek()
    const next = locate(type)
    if (next.href !== previous.href || next.path !== previous.path) {
      const data = next.path === previous.path && next.search === previous.search && loaded.get(previous)
      if (data) loaded.set(next, data)
      route.set(next)
    }
    // A traversal `go()` asked for that Helm did not handle: done as the browser did it
    if (type === 'traverse' && traversal && asked(navigation?.currentEntry?.key)) {
      done(traversal, route.peek())
      traversal = undefined
    }
  }

  /** Runs the loader of the table's match of the page's route when it has not run for it (an app becoming live) */
  const prime = (table: Table) => {
    const at = route.peek()
    const found = find(table, segmentsOf(at.path))
    const loader = found && table.loaders[found[1]]
    if (!found || !loader || table.priming === at || loaded.get(at)?.has(table)) return
    table.priming = at
    const controller = new AbortController()
    priming.add(controller)
    const run = async () => {
      try {
        const data = await loader({ params: found[2] as never, url: new URL(at.href), signal: controller.signal })
        if (route.peek() !== at) return
        const next = { ...at }
        loaded.set(next, new Map(loaded.get(at)).set(table, data))
        route.set(next)
      } catch (error) {
        if (!controller.signal.aborted) report(error, table.app, 'loader', { route: found[1], url: at.href })
      } finally {
        priming.delete(controller)
        if (table.priming === at) table.priming = undefined
      }
    }
    void run()
  }

  const attach = (table: Table, app: string | null) => {
    table.app = app
    entryOf(app).tables.unshift(table)
    // What the server rendered the app's islands with (its state script's `seen`; a server's page view's): the first
    // app's gives the page its base when it has none of its own, and while the page is where it rendered (the same
    // path under the base, but for a trailing slash, the same search), its loaders' data is the table's: rendered as on the server, no loader run
    const data = server ? server.data : (serverValue(app, SERVER_DATA)?.value as HelmServerData | undefined)
    if (data) {
      if (!base) setBase(data.base)
      const at = route.peek()
      const here = unslashed(data.path) === unslashed(at.path) && data.search === at.search
      const found = here && find(table, segmentsOf(at.path))
      const own = data.loaded
      if (found && own && Object.hasOwn(own, found[1]))
        loaded.set(at, new Map(loaded.get(at)).set(table, own[found[1]]))
    }
    tell()
  }

  const define = (table: RouteTable, options: { load?: object } = {}, app: string | null): Routes => {
    const routes = ranked(
      Object.entries(table).map(([name, route]: [string, RouteDefinition]) => [
        name,
        typeof route === 'string' ? compile(route) : compile(route.path, route.params),
      ]),
    )
    const byName = new Map(routes)
    const record = { routes, loaders: options.load ?? {}, live: 0 } as Table
    const handle: Routes = {
      get app() {
        return record.app
      },
      names: Object.keys(table),
      table,
      href(name: string, params?: GivenParams) {
        const compiled = byName.get(name)
        if (!compiled) throw problem(`no route "${name}" in this table`)
        return base + buildPath(compiled, params)
      },
      match(url: string | URL) {
        const target = new URL(url, browser ? location.href : 'http://localhost/')
        const found = find(record, segmentsOf(under(target.pathname)))
        return found ? { name: found[1], params: found[2], search: target.search, data: undefined } : null
      },
      current: () => matchOf(record).get(),
      subscribe(fn: (match: Match | null) => unknown) {
        const stop = watch(() => matchOf(record).get(), fn, record.app, record)
        prime(record)
        return stop
      },
    } as Routes
    record.handle = handle
    tables.set(handle, record)
    attach(record, app)
    return handle
  }

  const register = (table: RouteTable | Routes, app: string | null) => {
    const record = tables.get(table as Routes)
    if (!record) return define(table as RouteTable, {}, app)
    if (record.app !== app) {
      const entry = entryOf(record.app)
      entry.tables = entry.tables.filter((other) => other !== record)
      attach(record, app)
    }
    return record.handle
  }

  /** The route `'app:name'`: the table of the app that has it (its own, newest first, then the map's) and its pattern */
  const routeIn = (key: string): [Table, Compiled] | undefined => {
    const [, app = '', name] = KEYED.exec(key) ?? []
    for (const table of [...(apps.get(app)?.tables ?? []), maps.get(app)]) {
      const found = table?.routes.find(([own]) => own === name)
      if (found) return [table!, found[1]]
    }
  }

  /** The app's query keys: their values in the page's URL, and a navigation that changes them alone */
  const query = (keys: QueryKeys, app: string | null): Query => {
    const types = Object.entries<ValueType>(keys)
    for (const [key, type] of types) if (!valueType(type)) throw problem(`the query key ${key} takes no such type`)
    const entry = entryOf(app)
    entry.keys.push(...Object.keys(keys))
    let last: Params = {}
    const read = (search: string) => {
      const given = new URLSearchParams(search)
      const next: Params = {}
      for (const [key, type] of types) {
        const text = given.get(key)
        const value = text === null ? undefined : valueOf(text, type)
        if (value !== undefined) next[key] = value
      }
      return (last = sameParams(last, next) ? last : next)
    }
    const values = lighthouse.computed(() => read(route.get().search))
    const change = (input: QueryInput) => {
      const changes = Object.entries(input)
      for (const [key, value] of changes)
        if (!Object.hasOwn(keys, key) || (value != null && valueOf(String(value), keys[key]) === undefined))
          throw problem(`the query key ${key} does not take "${value}"`)
      return (url: URL) => {
        for (const [key, value] of changes)
          if (value == null) url.searchParams.delete(key)
          else url.searchParams.set(key, String(value))
        return url
      }
    }
    return {
      app,
      keys,
      get: () => values.get(),
      peek: () => values.peek(),
      subscribe: (fn) => watch(() => values.get(), fn, app, entry),
      set: (input, options) => request(change(input), options, app, true),
      href(input) {
        const { pathname, search, hash } = change(input)(new URL(route.peek().href))
        return pathname + search + hash
      },
    }
  }

  /** The URL of `'app:name'`, under the base; throws when no table on the page has it */
  const href = (key: string, params?: GivenParams) => {
    const found = routeIn(key)
    if (!found) throw problem(`no route "${key}" on this page`)
    return base + buildPath(found[1], params)
  }

  const log = (entry: NavigationEntry) => {
    if (entries.push(entry) > LOG_SIZE) entries.shift()
    tell()
  }

  const create = (url: URL, type: NavigationType, app: string | null, info: unknown, entry: unknown): Nav => {
    const nav: Nav = {
      id: ++ids,
      url,
      type,
      app,
      info,
      entry,
      from: route.peek(),
      fromKey: navigation?.currentEntry?.key,
      start: now(),
      controller: new AbortController(),
      ...outcome(),
    }
    return nav
  }

  /** A traversal to the entry `key`: when it is the one `go()` asked for, its promises and its app */
  const adopt = (nav: Nav, key?: string) => {
    if (traversal && asked(key)) {
      Object.assign(nav, { committed: traversal.committed, finished: traversal.finished, app: traversal.app })
      traversal = undefined
    }
    return nav
  }

  /** Wakes `settled()`'s callers when no navigation is in progress (none current, none queued) */
  const wake = () => {
    if (current || batch) return
    const waiting = idle
    idle = []
    for (const resolve of waiting) resolve(route.peek())
  }

  const end = (nav: Nav, status: NavigationStatus, error?: unknown) => {
    if (nav.status) return
    nav.status = status
    if (current === nav) current = undefined
    records.delete(nav.id)
    wake()
    const { from, url, type, app, refusedBy } = nav
    const ms = Math.round(now() - nav.start)
    log({
      from: from.href,
      to: url.href,
      type,
      app,
      status,
      ...(refusedBy !== undefined && { refusedBy }),
      ms,
      at: Date.now(),
    })
    if (status === 'committed') return ms
    fail(nav, error ?? new DOMException(`mariner helm: the navigation to ${url.href} was ${status}`, 'AbortError'))
  }

  /**
   * The newest navigation wins: the one before is aborted (its signal, its loaders), and so are any initial load and
   * any `ask()`. The new one is current before the old one ends, so the old one's end does not look idle
   */
  const start = (nav: Nav) => {
    const before = current
    current = nav
    if (before && before !== nav) {
      before.controller.abort()
      end(before, 'aborted')
    }
    for (const controller of priming) controller.abort()
    for (const controller of asking) controller.abort()
    if (!nav.guarded) approved = undefined
  }

  /** Whether `app`'s match changes between the URLs (its first match, while it is live) */
  const leaving = (app: string | null, from: URL, to: URL) => {
    const [before, after] = [from, to].map((url) => matchesOf(under(url.pathname)).find(([table]) => table.app === app))
    return !(
      before === after ||
      (before && after && before[0] === after[0] && before[1] === after[1] && sameParams(before[2], after[2]))
    )
  }

  /** The guards, one after the other; the first `false` refuses. Their errors are reported and refuse nothing */
  const guard = async (nav: Nav, cancelable: boolean) => {
    const { signal } = nav.controller
    const from = new URL(nav.from.href)
    for (const { fn, app } of [...guards]) {
      let answer: unknown
      try {
        answer = await fn({
          from,
          to: new URL(nav.url),
          type: nav.type,
          app: nav.app,
          info: nav.info,
          signal,
          cancelable,
          leaving: leaving(app, from, nav.url),
        })
      } catch (error) {
        report(error, app, 'guard', { url: nav.url.href })
      }
      if (signal.aborted) return false
      if (answer === false) {
        nav.refusedBy = app
        end(nav, 'refused')
        return false
      }
    }
    return (nav.guarded = true)
  }

  const overlap = (found: Found[], path: string | null) => {
    if (!DEV || !dev()) return
    const names = [...new Set(found.map(([table]) => table.app))]
    for (let i = 0; i < names.length; i++)
      for (let j = i + 1; j < names.length; j++) {
        const key = `${path} ${names[i]} ${names[j]}`
        if (warned.has(key)) continue
        warned.add(key)
        console.warn(
          `[mariner] helm: ${path} matches routes of ${names[i] ?? 'the page'} and ${names[j] ?? 'the page'}: both render there`,
        )
      }
  }

  /** Waits for the apps' renders, at most {@link RENDER_WAIT} */
  const settle = (renders: PromiseLike<unknown>[]) =>
    renders.length
      ? new Promise<void>((done) => {
          const timer = setTimeout(done, RENDER_WAIT)
          void Promise.allSettled(renders).then(() => {
            clearTimeout(timer)
            done()
          })
        })
      : undefined

  /**
   * The fallback's scroll and focus, as the Navigation API's defaults for a new entry: the hash's target or the top,
   * the focus reset (back and forward keep the position the browser restored)
   */
  const view = (nav: Nav) => {
    if (nav.type !== 'traverse') {
      const id = nav.url.hash.slice(1)
      const target = id && document.getElementById(decodeURIComponent(id))
      if (target) target.scrollIntoView?.()
      else scrollTo(0, 0)
    }
    const autofocus = document.querySelector<HTMLElement>('[autofocus]')
    if (autofocus) autofocus.focus()
    else (document.activeElement as HTMLElement | null)?.blur?.()
  }

  const announce = (at: Route) => {
    const changed = document.title !== title
    title = document.title
    const text = (changed && title) || document.querySelector('h1')?.textContent?.trim() || at.path || at.href
    const target = announcer()
    if (target) target.textContent = text
  }

  /** Loaders, the commit, after: for a navigation its guards let go, the URL already the destination's */
  const run = async (nav: Nav) => {
    const { signal } = nav.controller
    const found = matchesOf(under(nav.url.pathname))
    overlap(found, under(nav.url.pathname))
    const data = new Map<Table, unknown>()
    await Promise.all(
      found.map(async ([table, name, params]) => {
        const loader = table.loaders[name]
        if (!loader) return
        try {
          data.set(table, await loader({ params: params as never, url: nav.url, signal }))
        } catch (error) {
          if (!signal.aborted) report(error, table.app, 'loader', { route: name, url: nav.url.href })
        }
      }),
    )
    if (signal.aborted) return
    // One write of the route, in a View Transition where there is one; the commit is done once the apps rendered
    const commit = () => {
      if (signal.aborted) return
      const next = locate(nav.type)
      loaded.set(next, data)
      const renders: PromiseLike<unknown>[] = (acks = [])
      try {
        lighthouse.batch(() => route.set(next))
      } finally {
        acks = undefined
      }
      nav.route = next
      nav.committed.resolve(next)
      return settle(renders)
    }
    if (!nav.still && typeof document.startViewTransition === 'function') {
      const transition = document.startViewTransition(commit)
      // Only the update is waited for. `ready` rejects when a newer transition skips this one (a second navigation
      // before this one's renders were in: back twice), `finished` when the update failed (`updateCallbackDone`
      // says so): no one else holds them, so neither may be an unhandled rejection on the page
      transition.ready.catch(() => {})
      transition.finished.catch(() => {})
      await transition.updateCallbackDone
    } else await commit()
    const committed = nav.route
    if (!committed || signal.aborted) return
    if (!nav.still) {
      if (!nav.intercepted) view(nav)
      announce(committed)
    }
    const ms = end(nav, 'committed') ?? 0
    document.dispatchEvent(
      new CustomEvent('mariner-helm:navigate', {
        bubbles: true,
        detail: { from: nav.from.href, to: committed.href, type: nav.type, app: nav.app, ms },
      }),
    )
    nav.finished.resolve(committed)
  }

  /** The History fallback: guards, the new entry, then the rest (a refused traversal goes back where it was) */
  const go = async (nav: Nav) => {
    start(nav)
    const traverse = nav.type === 'traverse'
    try {
      if (!nav.guarded && guards.size && !(await guard(nav, !traverse))) {
        if (traverse && nav.status === 'refused') {
          restoring = true
          history.go(nav.from.index - (ours()?.i ?? 0))
        }
        return
      }
      if (!traverse) {
        const index = nav.from.index + (nav.type === 'push' ? 1 : 0)
        const state = (nav.entry as { [KEY]?: EntryState } | undefined)?.[KEY]?.s
        history[nav.type === 'push' ? 'pushState' : 'replaceState']({ [KEY]: { i: index, s: state } }, '', nav.url)
      }
      await run(nav)
    } catch (error) {
      end(nav, 'failed', error)
    }
  }

  const flush = () => {
    const calls = queue
    const result = batch!
    queue = []
    batch = undefined
    let url = new URL(location.href)
    let replace = true
    let still = true
    let state: Record<string, unknown> | undefined
    let info: unknown
    try {
      for (const { to, options, app, still: own } of calls) {
        url = new URL(typeof to === 'function' ? to(new URL(url)) : to, url)
        still &&= !!own
        replace &&= !!options.replace
        if (options.state !== undefined) (state ??= {})[app ?? ''] = options.state
        if (options.info !== undefined) info = options.info
      }
    } catch (error) {
      report(error, calls[0].app, 'navigate')
      return fail(result, error)
    }
    // Query keys set to what they are: nothing to do (the browser would load the page again)
    if (still && url.href === location.href) {
      done(result, route.peek())
      return wake()
    }
    const type = replace || url.href === location.href ? 'replace' : 'push'
    // A replaced entry keeps the other apps' state: one app's never overwrites another's
    if (type === 'replace' && ours()?.s) state = { ...ours()?.s, ...state }
    const entry = state && { [KEY]: { s: state } }
    if (!handles(url)) {
      if (navigation) quiet(navigation.navigate(url, { history: type, state: entry, info }))
      else load(url.href, type === 'replace')
      return wake()
    }
    const nav: Nav = { ...create(url, type, calls[0].app, info, entry), ...result, still }
    // An `ask()` approved this navigation (from where the page still is): the guards were asked already
    nav.guarded = approved?.href === url.href && approved.from === route.peek()
    approved = undefined
    if (!navigation) return void go(nav)
    records.set(nav.id, nav)
    quiet(navigation.navigate(url, { history: type, state: entry, info: { [KEY]: nav.id } }))
    // The browser did not let Helm have it (another script took the event): nothing is in progress
    if (!current) wake()
  }

  const request = (
    to: NavigateTarget,
    options: NavigateOptions & { params?: GivenParams } = {},
    app: string | null,
    still?: boolean,
  ) => {
    if (!browser) throw problem('no page to navigate')
    queue.push({ to: typeof to === 'string' && NAME.test(to) ? href(to, options.params) : to, options, app, still })
    if (!batch) {
      batch = outcome()
      nextTask(flush)
    }
    return promises(batch)
  }

  /**
   * The handle of the route `'app:name'` for `app` (`helm(key)`), one per app and key (`own`): the route found by name
   * at each use (`routeIn`: a table registered later, or the map's), its match the same object while the params and
   * data are. Its subscriptions never make the route's app live; they are checked again when a table or liveness
   * changes (`tell`), so a route registered after them is followed at once
   */
  const handleOf = (key: string, app: string | null, own: Map<string, RouteHandle>) => {
    let handle = own.get(key)
    if (handle) return handle
    if (!NAME.test(key)) throw problem(`"${key}" is not a route key ('app:name')`)
    const [, owner, name] = KEYED.exec(key)!
    let last: HandleMatch<Params> | null = null
    const matchAt = (page: Route) => {
      const [table] = routeIn(key) ?? []
      const found = table && find(table, segmentsOf(page.path))
      const next = found?.[1] === name ? { params: found[2], data: loaded.get(page)?.get(table!) } : null
      return (last =
        last && next && Object.is(last.data, next.data) && sameParams(last.params, next.params) ? last : next)
    }
    own.set(
      key,
      (handle = {
        key,
        app: owner,
        name,
        get pattern() {
          return routeIn(key)?.[1].source
        },
        href: (params?: GivenParams) => href(key, params),
        navigate: (params?: GivenParams, options?: NavigateOptions) => request(href(key, params), options, app),
        get: () => matchAt(route.get()),
        peek: () => matchAt(route.peek()),
        subscribe(fn: (match: HandleMatch<Params> | null) => unknown) {
          let seen: unknown = own
          const deliver = (match: HandleMatch<Params> | null) => {
            if (!Object.is(match, seen)) call(fn, (seen = match), app)
          }
          const again = () => deliver(matchAt(route.peek()))
          watchers.add(again)
          const stop = lighthouseOf(app).effect(() => {
            const match = matchAt(route.get())
            lighthouse.untracked(() => deliver(match))
          })
          return () => {
            stop()
            watchers.delete(again)
          }
        },
      } as RouteHandle),
    )
    return handle
  }

  /**
   * Moves `delta` entries through the page's history, as back and forward do (the guards asked when a live app's
   * route is involved). Its promises: the traversal's, as a navigation's (resolved as the browser did it when
   * Helm does not handle it); `delta` 0 is the current route at once
   */
  const traverse = (delta: number, app: string | null): NavigationResult => {
    if (!browser) throw problem('no page to navigate')
    const result: NonNullable<typeof traversal> = { ...outcome(), app }
    if (!delta) done(result, route.peek())
    else {
      if (traversal) fail(traversal, new DOMException('mariner helm: a newer go() took its place', 'AbortError'))
      traversal = result
      // On the Navigation API, to the entry by its key (the document's own entries); else, or further, the History API's
      const target = navigation?.entries()[(navigation.currentEntry?.index ?? 0) + delta]
      result.key = target?.key
      if (target && navigation) quiet(navigation.traverseTo(target.key))
      else history.go(delta)
    }
    return promises(result)
  }

  /**
   * Asks the guards about a navigation to `to` without starting it: true when they let it go (or Helm would not
   * handle it), false when one refused or a navigation started meanwhile. Approved, the app's next navigation there
   * (from the same route) skips them
   */
  const ask = async (to: string | URL, options: AskOptions = {}, app: string | null) => {
    if (!browser) return true
    const url = new URL(to, location.href)
    if (!guards.size || !handles(url)) return true
    const type = options.replace || url.href === location.href ? 'replace' : 'push'
    const nav = create(url, type, app, options.info, undefined)
    asking.add(nav.controller)
    try {
      if (!(await guard(nav, true))) return false
    } finally {
      asking.delete(nav.controller)
    }
    approved = { href: url.href, from: nav.from }
    return true
  }

  /** Sets `app`'s state in the current entry, without a navigation (`undefined` removes it) */
  const setState = (state: unknown, app: string | null) => {
    if (!browser) return
    const own = ours()
    const s = { ...own?.s, [app ?? '']: state }
    if (state === undefined) delete s[app ?? '']
    const whole = navigation ? navigation.currentEntry?.getState() : history.state
    const next = { ...(whole && typeof whole === 'object' ? whole : {}), [KEY]: { ...own, s } }
    if (navigation) navigation.updateCurrentEntry({ state: next })
    else history.replaceState(next, '')
  }

  /** What `url` matches among `app`'s tables, newest first: the route's name and params (null: none) */
  const routeOf = (url: string | URL, app: string | null) => {
    for (const { handle } of apps.get(app)?.tables ?? []) {
      const found = handle.match(url)
      if (found) return { name: found.name, params: found.params }
    }
    return null
  }

  const listen = (target: EventTarget, type: string, listener: (event: never) => void) => {
    target.addEventListener(type, listener as EventListener)
    cleanups.push(() => target.removeEventListener(type, listener as EventListener))
  }

  /** The app a plain link is in: of the mount or the island around it, out of any shadow root too; null: the page's */
  const appOf = (element: Element | null | undefined) => {
    for (let at: Node | null | undefined = element; at; at = at.parentNode ?? (at as ShadowRoot).host) {
      const app =
        (at as { [MOUNTED]?: string })[MOUNTED] ??
        ((at as Element).localName === 'mariner-island' && (at as Element).getAttribute('name'))
      if (app) return app
    }
    return null
  }

  if (handling && navigation) {
    listen(navigation, 'navigate', (event: NavigateEvent) => {
      const info = event.info as { [KEY]?: number } | undefined
      const mark = typeof info === 'object' ? info?.[KEY] : undefined
      const type = event.navigationType
      const url = new URL(event.destination.url)
      // A back or forward within the document from a live app's route is Helm's whatever the destination (no
      // page loads there): the guards are asked (leaving the app), and the apps render nothing where none has a route
      if (
        mark === 0 ||
        type === 'reload' ||
        !event.canIntercept ||
        event.hashChange ||
        event.downloadRequest !== null ||
        event.formData ||
        !(handles(url) || (type === 'traverse' && event.destination.sameDocument && handles(new URL(location.href))))
      )
        return
      const nav =
        (mark && records.get(mark)) ||
        create(url, type, appOf(event.sourceElement), event.info, event.destination.getState())
      if (type === 'traverse' && !mark) adopt(nav, event.destination.key)
      nav.url = url
      nav.type = type
      nav.key = event.destination.key
      start(nav)
      if (!nav.guarded && guards.size && event.cancelable) {
        // Guards are asynchronous, the event is not: refuse it now, and start it again once they let it go
        event.preventDefault()
        void guard(nav, true).then((go) => {
          if (!go) return
          records.set(nav.id, nav)
          const again = { info: { [KEY]: nav.id } }
          quiet(
            type === 'traverse'
              ? navigation.traverseTo(nav.key!, again)
              : navigation.navigate(url, { ...again, history: type, state: nav.entry }),
          )
        })
        return
      }
      nav.intercepted = true
      event.signal.addEventListener('abort', () => {
        nav.controller.abort()
        end(nav, 'aborted')
      })
      const after = nav.still ? 'manual' : 'after-transition'
      event.intercept({
        scroll: after,
        focusReset: after,
        async handler() {
          try {
            // The browser would not let it be refused before: a refusal goes back to the entry it left
            if (!nav.guarded && guards.size && !(await guard(nav, false))) {
              if (nav.status === 'refused' && nav.fromKey)
                quiet(navigation.traverseTo(nav.fromKey, { info: { [KEY]: 0 } }))
              return
            }
            await run(nav)
          } catch (error) {
            end(nav, 'failed', error)
            throw error
          }
        },
      })
    })
    listen(navigation, 'currententrychange', (event: NavigationCurrentEntryChangeEvent) => {
      if (!current?.intercepted)
        follow(event.navigationType === 'reload' ? 'replace' : (event.navigationType ?? 'replace'))
    })
  } else if (handling) {
    listen(window, 'popstate', () => {
      if (restoring) return void (restoring = false)
      // Back or forward to or from a live app's route: Helm's (as with the Navigation API); a hash alone, the browser's
      const url = new URL(location.href)
      const from = new URL(route.peek().href)
      if ((url.pathname === from.pathname && url.search === from.search) || !(handles(url) || handles(from)))
        return follow('traverse')
      void go(adopt(create(url, 'traverse', null, undefined, undefined)))
    })
    listen(document, 'click', (event: MouseEvent) => {
      const anchor = event
        .composedPath()
        .find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement && node.hasAttribute('href'))
      if (
        !anchor ||
        event.defaultPrevented ||
        event.button ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        (anchor.target && anchor.target !== '_self') ||
        anchor.hasAttribute('download')
      )
        return
      const url = new URL(anchor.href)
      if ((url.hash && url.pathname === location.pathname && url.search === location.search) || !handles(url)) return
      event.preventDefault()
      void go(create(url, url.href === location.href ? 'replace' : 'push', appOf(anchor), undefined, undefined))
    })
    // A hash link the browser followed (a traversal's `popstate` came first: nothing changes then)
    listen(window, 'hashchange', () => follow('push'))
  } else if (browser) {
    // Another protocol's Helm handles the page's navigations: this one follows them
    listen(document, 'mariner-helm:navigate', (event: CustomEvent<{ type: NavigationType }>) =>
      follow(event.detail.type),
    )
    listen(window, 'popstate', () => follow('traverse'))
    listen(window, 'hashchange', () => follow('push'))
  }

  const setBase = (value: string) => {
    base = normalize(value)
    follow(route.peek().type)
    tell()
  }

  const inspector: HelmInspector = {
    // Each app's own tables, then the map's routes it did not register itself
    tables: () =>
      [...new Set([...maps.keys(), ...apps.keys()])].flatMap((app) => {
        const entry = apps.get(app)
        const own = entry?.tables ?? []
        const left = maps
          .get(app!)
          ?.routes.filter(
            ([name, { source }]) =>
              !own.some(({ routes }) =>
                routes.some(([other, compiled]) => other === name && compiled.source === source),
              ),
          )
        return [
          ...own.map(({ routes }) => ({ app, live: isLive(entry!), routes: sources(routes) })),
          ...(left?.length ? [{ app, live: false, routes: sources(left), fromMap: true as const }] : []),
        ]
      }),
    matches() {
      const seen = new Set<string | null>()
      return matchesOf(route.peek().path).flatMap(([table, name, params]) =>
        seen.has(table.app) ? [] : (seen.add(table.app), [{ app: table.app, name, params }]),
      )
    },
    log: () => entries.slice(),
    subscribe(listener) {
      watchers.add(listener)
      return () => {
        watchers.delete(listener)
      }
    },
  }

  const bind = (app: string | null, handles = new Map<string, RouteHandle>()) =>
    ({
      app,
      defineRoutes: (table: RouteTable, options?: { load?: object }) => define(table, options, app),
      defineQuery: (keys: QueryKeys) => query(keys, app),
      helm: (key: string) => handleOf(key, app, handles),
      register: (table: RouteTable | Routes) => register(table, app),
      navigate: (to: NavigateTarget, options?: NavigateOptions) => request(to, options, app),
      href,
      addGuard(fn: Guard) {
        const added = { fn, app }
        guards.add(added)
        return () => {
          guards.delete(added)
        }
      },
      subscribe: (fn: (route: Route) => unknown) => watch(() => route.get(), fn, app, entryOf(app)),
      route: () => route.get(),
      state: () => ours()?.s?.[app ?? ''],
      setState: (state: unknown) => setState(state, app),
      go: (delta: number) => traverse(delta, app),
      ask: (to: string | URL, options?: AskOptions) => ask(to, options, app),
      settled: () =>
        current || batch ? new Promise<Route>((resolve) => idle.push(resolve)) : Promise.resolve(route.peek()),
      match: (url: string | URL) => routeOf(url, app),
      get base() {
        return base
      },
      setBase,
      inspect: () => inspector,
    }) as Helm

  return {
    protocol: PROTOCOL,
    version: VERSION,
    forApp(app) {
      let helm = helms.get(app)
      if (!helm) helms.set(app, (helm = bind(app)))
      return helm
    },
    inspect: () => inspector,
    close() {
      for (const cleanup of cleanups) cleanup()
      current?.controller.abort()
      region?.remove()
    },
  }
}
