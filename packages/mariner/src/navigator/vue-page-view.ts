// Server rendering (experimental): vue-router's `createRouter` and Pinia's `createPinia` in an `ssr` app's server
// module. A router or a pinia an app makes at module scope is the process's: every page view rendering at once would
// share its route and its stores. The server build (and `sail dev`'s SSR environment) resolves the app's own imports of
// `vue-router` and `pinia` to modules made of these (`server/build/server-module.ts`), so what the app keeps is a stable
// object instead: inside a render (`runRender`'s scope) each of its members goes to the page view's own router (pinia)
// for the app, made from the same options with what the module registered on it replayed (guards and routes; plugins);
// outside one, to an inert one, which records those registrations. The app's code does not change. Import-free: the
// render global is read through `globalThis` (`server/render/scope.ts`), the frameworks are given

/** What these read of a render scope (`RenderScope`, `server/render/scope.ts`) */
type Scope = {
  parent?: Scope
  island?: { index: number; app?: string }
  state?: Record<string, unknown>
  pinias?: Record<string, { index: number; state: () => unknown; shared?: true }[]>
}

type Members = Record<string, unknown>
type Method = (...args: unknown[]) => unknown

/** The render global's key: looked up once, since every member of a router or pinia reads the scope */
const RENDER = Symbol.for('mariner.render')

/** The scope of the page view being rendered (`globalThis[Symbol.for('mariner.render')]`), undefined outside one */
const scopeNow = () =>
  (globalThis as unknown as Record<symbol, { scope?: () => Scope | undefined } | undefined>)[RENDER]?.scope?.()

/**
 * A stable object over `inert`'s members (`keys`): inside a render each goes to the page view's own instance for the
 * app being rendered (`make`, once per page view and app: the app's islands share it), else `outside` (a method) or the
 * inert one (a value). Methods are called on their own object. No `Proxy`: Vue's reactivity never wraps one
 */
const perPageView = (
  inert: Members,
  keys: Iterable<string>,
  make: () => Members,
  outside: (key: string, args: unknown[]) => unknown,
  stable: Members = {},
) => {
  const made = new WeakMap<Scope, Map<string, Members>>()
  const current = () => {
    const scope = scopeNow()
    if (!scope) return undefined
    const page = scope.parent ?? scope
    const app = scope.island?.app ?? ''
    let apps = made.get(page)
    if (!apps) made.set(page, (apps = new Map()))
    let one = apps.get(app)
    if (!one) apps.set(app, (one = make()))
    return one
  }
  for (const key of keys) {
    if (typeof inert[key] === 'function') {
      stable[key] = (...args: unknown[]) => {
        const one = current()
        return one ? Reflect.apply(one[key] as Method, one, args) : outside(key, args)
      }
    } else {
      Object.defineProperty(stable, key, {
        get: () => (current() ?? inert)[key],
        set: (value: unknown) => {
          ;(current() ?? inert)[key] = value
        },
        enumerable: true,
      })
    }
  }
  return stable
}

/** What a module's registration on a router or pinia gives back, removing it from the replays too */
const recorded = (registrations: unknown[], entry: unknown, result: unknown) =>
  typeof result === 'function'
    ? () => {
        const at = registrations.indexOf(entry)
        if (at >= 0) registrations.splice(at, 1)
        return (result as Method)()
      }
    : result

/** The router methods a module's call of is replayed on every page view's router, in order */
const REPLAYED = new Set([
  'addRoute',
  'removeRoute',
  'clearRoutes',
  'beforeEach',
  'beforeResolve',
  'afterEach',
  'onError',
])

/** Where Helm's vue-router history keeps its link (`helm/history.ts` `HISTORY`) and the same history again */
const HISTORY = Symbol.for('mariner.helm.history')
const AGAIN = Symbol.for('mariner.helm.history.again')

type History = { base?: string; [HISTORY]?: { location(): string }; [AGAIN]?: () => History }
type Router = Members & {
  listening: boolean
  options: { history?: History }
  push(to: string): Promise<unknown>
}

/**
 * vue-router's `createRouter` in a server module (experimental): `pageViewRouter(vueRouter)` is what the app's
 * `createRouter` is there. Made at module scope, the router is a stable object: in each page view (`runRender`) a router
 * of its own for the app, from the same options, with the module's `addRoute`, `removeRoute`, `clearRoutes`,
 * `beforeEach`, `beforeResolve`, `afterEach` and `onError` replayed, its history the page view's: Helm's history made
 * again (`createHelmHistory`'s options), else a memory history at the same base. Made while rendering (in `setup`), it
 * is the render's own (on a history of the page view's when Helm's). A router on Helm's history starts at the page
 * view's location (the Vue adapter's `render` waits for `isReady()`); none follows its history (`listening` false:
 * one page view, one route)
 */
export const pageViewRouter = <F extends (options: never) => unknown>(vueRouter: {
  createRouter: F
  createMemoryHistory: (base?: string) => unknown
}): F => {
  const create = vueRouter.createRouter as unknown as (options: { history?: History }) => Router
  const again = (history: History | undefined) =>
    history?.[AGAIN]?.() ?? (vueRouter.createMemoryHistory(history?.base) as History)
  const start = (router: Router) => {
    router.listening = false
    const link = router.options.history?.[HISTORY]
    // Its `isReady()` settles with this first navigation (a guard's error rejects it)
    if (link) router.push(link.location()).catch(() => {})
    return router
  }
  return ((options: { history?: History }) => {
    if (scopeNow())
      return start(create(options.history?.[AGAIN] ? { ...options, history: again(options.history) } : options))
    const registrations: [string, unknown[]][] = []
    const inert = create(options)
    return perPageView(
      inert,
      Object.keys(inert),
      () => {
        const router = create({ ...options, history: again(options.history) })
        for (const [key, args] of registrations) Reflect.apply(router[key] as Method, router, args)
        return start(router)
      },
      (key, args) => {
        const result = Reflect.apply(inert[key] as Method, inert, args)
        if (!REPLAYED.has(key)) return result
        const entry: [string, unknown[]] = [key, args]
        registrations.push(entry)
        return recorded(registrations, entry, result)
      },
    )
  }) as unknown as F
}

/** The key of an app's pinia state in its state for the next call (`context`): `server/render/pinia.ts` */
const PINIA_STATE = 'mariner:pinia'

type Pinia = Members & { state: { value: unknown }; use(plugin: unknown): unknown }

/**
 * Pinia's `createPinia` in a server module (experimental): `pageViewPinia(pinia)` is what the app's `createPinia` is
 * there. Made at module scope, the pinia is a stable object (`__v_skip`, as `markRaw` makes a pinia): in each page view
 * a pinia of its own for the app, shared by its islands, with the module's `use(plugin)`s; outside one an inert pinia.
 * Made while rendering (in `setup`), it is the render's own. Each starts from the app's state an earlier call of the
 * page view carried, and is noted on the page view's scope (`pinias`), whose renderer embeds what its stores hold
 */
export const pageViewPinia = <F extends () => unknown>(pinia: { createPinia: F }): F => {
  const create = pinia.createPinia as unknown as () => Pinia
  // `shared`: the page view's pinia of a pinia made at module scope, which the app's islands share (one render's own
  // otherwise)
  const make = (plugins: unknown[], shared: boolean) => {
    const made = create()
    for (const plugin of plugins) made.use(plugin)
    const scope = scopeNow()
    const app = scope?.island?.app
    if (scope && app !== undefined) {
      const page = scope.parent ?? scope
      const carried = (page.state?.[app] as Members | undefined)?.[PINIA_STATE]
      if (carried && typeof carried === 'object') made.state.value = JSON.parse(JSON.stringify(carried))
      ;((page.pinias ??= {})[app] ??= []).push({
        index: scope.island!.index,
        state: () => made.state.value,
        ...(shared && { shared: true as const }),
      })
    }
    return made
  }
  return (() => {
    if (scopeNow()) return make([], false)
    const plugins: unknown[] = []
    const inert = create()
    const stable: Members = { __v_skip: true }
    return perPageView(
      inert,
      new Set([...Object.keys(inert).filter((key) => key !== '__v_skip'), 'install', 'use']),
      () => make(plugins, true),
      (key, args) => {
        if (key !== 'use') return Reflect.apply(inert[key] as Method, inert, args)
        plugins.push(args[0])
        inert.use(args[0])
        return stable
      },
      stable,
    )
  }) as unknown as F
}
