// The page's history as one app's router sees it: one implementation over Helm (`forApp(app)`: its route,
// its navigations, the app's own state in each entry), shaped for vue-router (`vue-router.ts`) and React Router
// (`react-router.ts`). Imports the core by its package name (the app's copy, or the page's shared one) and the
// normalizers (import-free); never `window.history`
import { forApp, type Route, type Stop } from 'mariner-fe/helm'
import { ELSEWHERE_PATH, type NormalizedRoutes, tableUnder, underBase } from './normalize'

/** Where a router's Helm history is found: on its history (vue-router's `options.history`) or on the router (React Router's) */
export const HISTORY = Symbol.for('mariner.helm.history')

/** A router's routes as Helm's table: patterns alone (types of params are `defineRoutes`'s) */
export type PatternTable = Readonly<Record<string, string>>

/** What `registerRoutes(router)` and the guard pre-hooks find there */
export type HistoryLink = {
  readonly app: string | null
  /**
   * The router on this history, for one that cannot say when it rendered a change it heard (vue-router): the Vue
   * adapter hands it over, so the page's commit waits for it
   */
  use?(router: object): void
  /** Registers the routes of `router` (one on this history) that the app has not registered yet; issues warned in development */
  registerRouter(router: object): NormalizedRoutes
  /** Asks the page's guards about a navigation to `href` (see `Helm.ask`) */
  ask(href: string, replace: boolean): Promise<boolean>
  /** Whether the page is at `href` already (a navigation there is the page's, its guards asked) */
  at(href: string): boolean
  /** The router's location for the page's URL now */
  location(): string
}

/** What a history's listeners hear: the router's location now and the one it had, how the page moved there */
export type Change = {
  to: string
  from: string
  /** The commit's type (`load`: a URL the page followed without a navigation) */
  type: Route['type']
  /** Entries moved (`Route.index`); 0 for a resync */
  delta: number
  /**
   * The router learns where the page is without a navigation having taken it there: its own navigation refused or
   * overtaken (rolled back), or it was not listening when the page moved
   */
  resync: boolean
}

export type PageHistoryOptions = {
  /** The app: its routes, its state in each entry, its navigations, its liveness. null: the page's */
  app?: string | null
  /** The router's base under the page's, stripped from its locations and added to its hrefs (vue-router's) */
  base?: string
  /** The router's base its locations keep, as the router strips it itself (React Router's `basename`) */
  basename?: string
  /** What makes the app live: `listen`ing (vue-router, `unstable_HistoryRouter`), or `hold()` (a data router) */
  live: 'listen' | 'hold'
  /** The router hears its own navigations too, once committed (`history` v5's listeners: React Router's declarative mode) */
  own?: boolean
  /** A router of this kind's routes as a table (`registerRoutes(router)`) */
  normalize(router: object): NormalizedRoutes
}

/** The base as a path prefix: a leading `/`, no trailing one (`''` for none) */
export const normalizeBase = (base = '') => {
  const trimmed = base.replace(/\/+$/, '')
  return trimmed && !trimmed.startsWith('/') ? `/${trimmed}` : trimmed
}

/** `path` under `base` (`/` for the base itself), or null outside it */
const under = (path: string, base: string) =>
  !base ? path : path === base || path.startsWith(`${base}/`) ? path.slice(base.length) || '/' : null

const dev = () => {
  try {
    return process.env.NODE_ENV !== 'production'
  } catch {
    return false
  }
}

const warned = new Set<string>()
const warn = (key: string, message: string) => {
  if (!dev() || warned.has(key)) return
  warned.add(key)
  console.warn(`[mariner] helm: ${message}`)
}

/** A history over Helm for one app's router; the adapters shape it as their router's interface */
export const createPageHistory = (options: PageHistoryOptions) => {
  const app = options.app ?? null
  const page = forApp(app)
  const base = normalizeBase(options.base)
  const basename = normalizeBase(options.basename)
  /** Where the router's routes are under the page base: the table's prefix */
  const prefix = base + basename
  /** The router's location for a URL that is not the app's: a path only `elsewhereRoute()` matches */
  const elsewhere = underBase(basename, ELSEWHERE_PATH)
  const listeners = new Set<(change: Change) => PromiseLike<unknown> | void>()
  let holders = 0
  let stop: Stop | undefined
  let first = false
  let tables = false
  /** The traversal `go(delta, true)` started, whose commit the router does not hear */
  let pausing: object | undefined
  /** The latest navigation the router started: only its failure rolls the router back */
  let latest = 0

  /** Whether the app has a table on the page (once it has, it always has: tables are not removed) */
  const registered = () =>
    tables ||
    (tables = page
      .inspect()
      .tables()
      .some((table) => table.app === app && !table.fromMap && Object.keys(table.routes).length > 0))

  /**
   * The router's location for the page's `route`: its path under the router's base, with the search and the hash,
   * when the URL is the app's (one of its routes matches; with no table registered, anything under its base), else
   * `elsewhere`
   */
  const locate = (route: Route) => {
    const path = route.path === null ? null : under(route.path, base)
    if (path === null) return elsewhere
    const url = new URL(route.href)
    const owned = registered() ? page.match(url) !== null : under(path, basename) !== null
    return owned ? path + url.search + url.hash : elsewhere
  }

  /** The location the router shows: what it read first, then its own navigations and what it heard */
  let known: string | undefined
  /** The location it showed before the last change it heard: where it stays when it refuses that change */
  let before: string | undefined
  let last = page.route()

  /** The router's location now; the first read is what the router starts on */
  const location = () => {
    const now = locate(page.route())
    known ??= now
    return now
  }

  /** Tells the listeners; a promise while their routers render the change (a commit of the page waits for it) */
  const emit = (change: Change) => {
    const renders = [...listeners].map((listener) => listener(change)).filter((render) => render !== undefined)
    return renders.length ? Promise.all(renders) : undefined
  }

  /** Tells the router where the page is, when that is not where it is */
  const sync = (route: Route, resync: boolean) => {
    const to = locate(route)
    const from = known
    const delta = resync ? 0 : route.index - last.index
    last = route
    // A router that has not read its location yet starts where the page is when it does
    if (from === undefined || to === from) return
    before = from
    known = to
    return emit({ to, from, type: route.type, delta, resync })
  }

  /**
   * A commit of the page: the router hears it unless it was its own navigation or a traversal it asked not to hear.
   * Returns the router's render, which Helm's commit waits for
   */
  const commit = (route: Route) => {
    if (first) {
      // At once (subscribing): the page may have moved while the router was not listening. In a microtask, so the
      // router finishes subscribing first
      first = false
      queueMicrotask(() => {
        if (stop) void sync(page.route(), true)
      })
      return
    }
    if (pausing && route.type === 'traverse') {
      // The router refused a change and took the page back: the entry it is at is the router's, unless a redirect of
      // the router's was still on its way when the refused navigation took over
      pausing = undefined
      known = before
      return sync(route, true)
    }
    return sync(route, false)
  }

  /** Live while held: subscribed to the page's route (round 1's rule: Helm intercepts only live apps' URLs) */
  const hold = (): Stop => {
    holders++
    if (!stop) {
      if (!registered())
        warn(
          `${app} tables`,
          `${app ?? 'the page'}'s history has no routes registered: none of its URLs is intercepted (give the history ` +
            'its routes, or call registerRoutes(router))',
        )
      first = true
      stop = page.subscribe(commit)
    }
    let on = true
    return () => {
      if (!on) return
      on = false
      if (--holders) return
      // Let go a little later: a router subscribing again in the same task (React's layout effects) stays live
      queueMicrotask(() => {
        if (holders || !stop) return
        stop()
        stop = undefined
      })
    }
  }

  /** `listener` may return a promise: its router's render of the change */
  const listen = (listener: (change: Change) => PromiseLike<unknown> | void): Stop => {
    listeners.add(listener)
    const release = options.live === 'listen' ? hold() : undefined
    return () => {
      listeners.delete(listener)
      release?.()
    }
  }

  const href = (location: string) => page.base + base + location

  /**
   * The router's own navigation to `location`: a page navigation (the guards, the newest wins, one commit). Where the
   * page is already, only the app's state changes. When the page does not commit it (a guard refused, a newer one
   * took over), the router is rolled back to where the page is once it settles
   */
  const navigate = (location: string, state: unknown, replace: boolean) => {
    if (location === locate(page.route())) {
      // Where the page is (vue-router's first navigation replaces with its location): the state only, of the app's URLs
      if (location !== elsewhere) page.setState(state)
      if (options.own) {
        const from = known ?? location
        void emit({ to: location, from, type: replace ? 'replace' : 'push', delta: 0, resync: false })
      }
      known = location
      return
    }
    if (location === elsewhere) return
    const id = ++latest
    if (!options.own) known = location
    const { committed } = page.navigate(href(location), { replace, state })
    void committed.catch(() =>
      page.settled().then((route) => {
        if (id === latest) void sync(route, true)
      }),
    )
  }

  /** Back or forward by `delta`; `quiet`: the router does not hear the traversal's commit (vue-router reverting itself) */
  const go = (delta: number, quiet = false) => {
    const { committed } = page.go(delta)
    if (!quiet) return void committed.catch(() => {})
    const token = {}
    pausing = token
    const done = () => {
      if (pausing === token) pausing = undefined
    }
    void committed.then(done, done)
  }

  /** Registers `table` (under the router's bases) for the app: only the routes it has not registered yet */
  const register = (table: PatternTable) => {
    const full = tableUnder(prefix, table)
    const have = new Set(
      page
        .inspect()
        .tables()
        .filter((other) => other.app === app && !other.fromMap)
        .flatMap((other) => Object.entries(other.routes).map(([name, pattern]) => `${name} ${pattern}`)),
    )
    const fresh = Object.entries(full).filter(([name, pattern]) => !have.has(`${name} ${pattern}`))
    if (fresh.length) {
      page.register(Object.fromEntries(fresh))
      tables = true
    }
  }

  const link: HistoryLink = {
    app,
    registerRouter(router) {
      const normalized = options.normalize(router)
      for (const issue of normalized.issues)
        warn(
          `${app} ${issue.path} ${issue.problem}`,
          `${app ?? 'the page'}'s route ${issue.path}${issue.name ? ` (${issue.name})` : ''} ${issue.problem}: ` +
            (issue.outcome === 'skipped'
              ? 'not registered, its URLs load the page'
              : 'registered with a pattern that matches more'),
        )
      register(normalized.table)
      return normalized
    },
    ask: (target, replace) => page.ask(target, { replace }),
    at: (target) => new URL(target, page.route().href).href === page.route().href,
    location: () => locate(page.route()),
  }

  return {
    app,
    link,
    /** The page base and the router's: what its hrefs start with */
    base: () => page.base + base,
    location,
    /** The app's state in the current entry */
    state: () => page.state(),
    href,
    navigate,
    go,
    /** Tells the router where the page is, even where it is already (React Router's `go(0)`, which it waits on) */
    announce() {
      const to = location()
      void emit({ to, from: to, type: last.type, delta: 0, resync: true })
    },
    listen,
    hold,
    register,
    destroy() {
      listeners.clear()
      holders = 0
      stop?.()
      stop = undefined
    },
  }
}

export type PageHistory = ReturnType<typeof createPageHistory>
