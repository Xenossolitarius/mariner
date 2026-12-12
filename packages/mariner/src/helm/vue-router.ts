// `mariner-fe/helm/vue-router`: vue-router on Helm. `createHelmHistory()` is vue-router's public `RouterHistory`
// over the page's one Helm: `push`/`replace` are page navigations (the page's guards, the newest
// wins, one commit), `listen` hears every commit (another app's, back and forward), the app's state is its own in each
// entry. Imports nothing of vue-router at run time (its types only) and the core by its package name
import type { HistoryState, NavigationGuardWithThis, RouteRecordRaw, Router, RouterHistory } from 'vue-router'
import { createPageHistory, HISTORY, type HistoryLink } from './history'
import { ELSEWHERE, ELSEWHERE_PATH, vueRouterTable } from './normalize'

/** What `listen`'s callbacks get: vue-router's `NavigationInformation` (not exported by it) */
type Information = Parameters<Parameters<RouterHistory['listen']>[0]>[2]

/** `createHelmHistory`'s options. Mariner's build fills `app` and `routes` (the table it read from the app's source) */
export type HelmHistoryOptions = {
  /** The app the router is: its routes, its state in each entry, its navigations (null: the page's) */
  app?: string | null
  /** The app's routes as Helm's table (paths under `base`), registered at once */
  routes?: Readonly<Record<string, string>>
  /** The router's own base, under the page's (as `createWebHistory(base)`'s) */
  base?: string
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/**
 * A vue-router history over Helm: `createRouter({ history: createHelmHistory(), routes })`. Its
 * locations are the page's URL under the page base and `base`; a URL that is not the app's (none of its routes) is
 * `elsewhereRoute()`'s, where the app renders nothing. While vue-router listens (its app mounted), the app is live:
 * Helm handles navigations to its routes
 */
export const createHelmHistory = (options: HelmHistoryOptions = {}): RouterHistory => {
  /** The router on this history, once something handed it over (the Vue adapter, `registerRoutes`, `pageGuardsFirst`) */
  let router: Router | undefined
  const core = createPageHistory({
    app: options.app,
    base: options.base,
    live: 'listen',
    normalize: (its) => vueRouterTable((router = its as Router).getRoutes(), { flat: true }),
  })
  if (options.routes) core.register(options.routes)
  const history: RouterHistory = {
    get base() {
      return core.base()
    },
    get location() {
      return core.location()
    },
    get state() {
      return (core.state() ?? {}) as HistoryState
    },
    push(to, data) {
      core.navigate(to, data, false)
    },
    // As vue-router's web history: the entry's state merged with `data`
    replace(to, data) {
      const state = core.state()
      core.navigate(to, isObject(state) && isObject(data) ? { ...state, ...data } : (data ?? state), true)
    },
    // `triggerListeners` false: vue-router reverting the page after refusing a change; it does not hear the revert
    go(delta, triggerListeners = true) {
      if (delta) core.go(delta, !triggerListeners)
    },
    listen(callback) {
      return core.listen(({ to, from, type, delta, resync }) => {
        // `pop` only for a traversal: vue-router reverts a refused `pop` with go(-1) when it moved no entry
        const information = {
          type: type === 'traverse' && !resync ? 'pop' : 'push',
          direction: delta > 0 ? 'forward' : delta < 0 ? 'back' : '',
          delta,
        } as Information
        callback(to, from, information)
        // vue-router renders where the page is once its own guards let it (a lazy page loaded): the page's commit
        // waits until it did. Vue's flush is queued by then
        if (router?.listening)
          return new Promise<void>((rendered) => {
            const stop = router!.afterEach(() => {
              stop()
              rendered()
            })
          })
      })
    },
    createHref: (location) => core.base() + location,
    destroy: () => core.destroy(),
  }
  Object.defineProperties(history, {
    [HISTORY]: { value: { ...core.link, use: (its) => void (router = its as Router) } satisfies HistoryLink },
    // The same history again: a server's router per page view (`mariner-fe/navigator/vue/server` `pageViewRouter`)
    [Symbol.for('mariner.helm.history.again')]: { value: () => createHelmHistory(options) },
  })
  return history
}

/**
 * The route of a URL that is not the app's: add it to the router's routes (`routes: [...routes, elsewhereRoute()]`).
 * The history gives vue-router its path for any URL none of the app's routes matches, so the app renders nothing
 * there and vue-router does not warn of a missing match. It renders no component, is never registered with Helm,
 * and its name is `Symbol.for('mariner:elsewhere')`
 */
export const elsewhereRoute = (): RouteRecordRaw => ({
  path: ELSEWHERE_PATH,
  name: Symbol.for(ELSEWHERE),
  components: {},
})

const linkOf = (router: Router) => {
  const link = (router.options.history as unknown as Partial<Record<symbol, HistoryLink>>)[HISTORY]
  if (!link) throw new Error('mariner helm: this router does not use createHelmHistory()')
  return link
}

/**
 * Asks the page's guards (the other apps') before vue-router starts a navigation of its own: one line,
 * `pageGuardsFirst(router)`, before the app's own `beforeEach`. Without it they are asked after vue-router's guards,
 * and a refusal rolls the router back. Navigations the page made already (another app's, back and forward) are not
 * asked again. Returns the function that removes it
 */
export const pageGuardsFirst = (router: Router): (() => void) => {
  const link = linkOf(router)
  link.use?.(router)
  const guard: NavigationGuardWithThis<undefined> = async (to) => {
    const href = router.options.history.createHref(to.fullPath)
    if (to.name === Symbol.for(ELSEWHERE) || to.fullPath === link.location() || link.at(href)) return true
    return link.ask(href, false)
  }
  return router.beforeEach(guard)
}
