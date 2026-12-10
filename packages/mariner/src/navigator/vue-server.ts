// `mariner-fe/navigator/vue/server` (server rendering, experimental): the Vue adapter with `render`. The same
// `createVueNavigator` as `mariner-fe/navigator/vue`, so a server build of the app takes this entry in its place
// and the app's code does not change. Only this entry imports `vue/server-renderer`: the browser's never does
import { type Component, createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { AnyProps, Navigator, RenderContext, RenderResult } from './types'
import { vueIdPrefix } from './target'
import { createVueNavigator as createBrowserNavigator, type VueNavigatorOptions } from './vue'

// What a server build gives an `ssr` app in place of vue-router's `createRouter` and Pinia's `createPinia`: a router and
// a pinia per page view (`vue-page-view.ts`)
export { pageViewPinia, pageViewRouter } from './vue-page-view'

// The same types as the browser entry: a server build resolves the app's import of either to this one
export type {
  AnyProps,
  MountErrorDetail,
  MountErrorPhase,
  MountedNavigator,
  Navigator,
  NavigatorErrorDetail,
  NavigatorErrorPhase,
  NavigatorProps,
  RenderContext,
  RenderResult,
} from './types'
export type { VueComponentProps, VueNavigatorOptions } from './vue'
export type { IslandTagOptions } from './island-tag'

// An island inside a Vue app: the browser's component, whose server render is its fallback
export { MarinerIsland } from './vue'

/** Rejects with the signal's reason once it aborted */
const checkSignal = (signal: AbortSignal | undefined) => {
  if (signal?.aborted) throw signal.reason ?? new Error('render aborted')
}

/**
 * Settles as `render` does, or rejects with the signal's reason as soon as it aborts: Vue cannot stop a render, so
 * the render runs on and what it gives is dropped
 */
const untilAborted = <T>(render: Promise<T>, signal: AbortSignal | undefined) => {
  if (!signal) return render
  const aborted = new Promise<never>((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason ?? new Error('render aborted')), { once: true }),
  )
  // An abort after the render settled rejects nobody's promise
  aborted.catch(() => {})
  return Promise.race([render, aborted])
}

/** Where Helm's vue-router history keeps its link (`helm/history.ts` `HISTORY`) */
const HISTORY = Symbol.for('mariner.helm.history')
/** What `mariner-fe/lighthouse/vue` injects the app's name by: looked up once, not in every render */
const APP = Symbol.for('mariner.app')

type HelmRouter = {
  isReady(): Promise<unknown>
  resolve(to: string): { fullPath: string }
  currentRoute: { value: { fullPath: string } }
  options: { history: { replace(to: string): void; [HISTORY]?: { location(): string } } }
}

/**
 * Waits for the app's router on Helm's history (`$router`) to be at the page view's location (its first navigation,
 * which the server's `createRouter` starts). Whether it is: when a guard redirected, the router tells Helm it went
 * elsewhere, which makes it the island's redirect (the renderer leaves the island to the browser)
 */
const routed = async (router: HelmRouter, link: { location(): string }, signal: AbortSignal | undefined) => {
  await untilAborted(router.isReady(), signal)
  const now = router.currentRoute.value.fullPath
  if (now === router.resolve(link.location()).fullPath) return true
  router.options.history.replace(now)
  return false
}

/** The component's HTML for `props`, from an app of its own (`createSSRApp`, `setup` run on it) */
const renderApp = async (
  component: Component,
  options: VueNavigatorOptions,
  props: AnyProps | undefined,
  context: RenderContext | undefined,
): Promise<RenderResult> => {
  checkSignal(context?.signal)
  const app = createSSRApp({ render: () => h(component, { ...props }) })
  // As in the browser: the app's name for `mariner-fe/lighthouse/vue`. No element here, so only `name` gives it
  app.provide(APP, options.name ?? null)
  options.setup?.(app)
  // As in the browser, where the target's `id` is the island's: `useId`'s prefix with the island's id
  app.config.idPrefix = vueIdPrefix(app.config.idPrefix, context?.id)
  // Vue may log an error during a server render and resolve with what it rendered: the first one fails it
  let failed: { error: unknown } | undefined
  const own = app.config.errorHandler
  app.config.errorHandler = (error, vm, info) => {
    failed ??= { error }
    own?.(error, vm, info)
  }
  const router = app.config.globalProperties.$router as HelmRouter | undefined
  const link = router?.options?.history?.[HISTORY]
  if (router && link) {
    if (!(await routed(router, link, context?.signal))) return { html: '' }
    checkSignal(context?.signal)
  }
  const html = await untilAborted(renderToString(app), context?.signal)
  if (failed) throw failed.error
  return { html }
}

/**
 * `createVueNavigator` with `render` (server rendering, experimental): `mount` and `hydrate` as in
 * `mariner-fe/navigator/vue`, and `render(props, context)` resolving to the component's HTML for `props`.
 * Each render creates its own app (`createSSRApp`) and runs `options.setup` on it, so every request gets its own
 * plugins and state. It waits for what the app waits for (async `setup`, Suspense, a router on Helm's history being at
 * the page view's location) and rejects with the app's first error, even one Vue would only log, and as soon as
 * `context.signal` aborts. A router whose guard redirected renders nothing: the island's redirect (Helm's), which the
 * renderer leaves to the browser.
 *
 * In a server build a router or a pinia the app's module keeps is the page view's own (`createRouter`, `createPinia`:
 * `pageViewRouter`, `pageViewPinia`), and with `installServerRuntimes()` so are Lighthouse and Helm
 */
export const createVueNavigator = ((component: Component, options?: VueNavigatorOptions) => {
  // Once, not an empty object in every render
  const own = options ?? {}
  const navigator: Navigator<AnyProps> = {
    ...(createBrowserNavigator(component, options) as Navigator<AnyProps>),
    render: (props, context) => renderApp(component, own, props, context),
  }
  return navigator
}) as typeof createBrowserNavigator
