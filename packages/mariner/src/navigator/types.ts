import type { CargoMode } from '../config/cargo'

/** Props of a navigator that does not say which it takes: any object */
export type AnyProps = Record<string, unknown>

/** One mount of a navigator: what `mount()` returns */
export type MountedNavigator<Props extends object = AnyProps> = {
  /**
   * Gives the app new props. They replace the current ones as a whole (a key left out is gone), as a
   * React re-render with new props would; the app keeps its state, it is never mounted again
   */
  update(props: Props): void
  /** Removes the app from its element and releases it */
  unmount(): void
  /**
   * Optional, for a navigator whose first render is on the page only after `mount()` returned (React commits
   * later): resolves once it is (or once unmounted first), rejects with the error when that first render
   * failed. `<mariner-island>` waits for it before `mariner-island:mount` (and `mountIsland`'s `ready`). A
   * navigator that renders within `mount()` leaves it out: `await handle.ready` goes on at once then
   */
  ready?: Promise<void>
}

/**
 * What a microfrontend exports as `navigator` (contract v2). `mount` renders one instance of the app
 * into `target` (a CSS selector, or an element) with `props`, and returns the handle of that instance;
 * mounting again renders another instance, so one page can show the app several times.
 *
 * Server rendering (experimental, being built: Mariner's server builds and render service come next) adds two
 * optional members, so a navigator without them is still a navigator. `render` runs on the server (a server build
 * of the app, no DOM) and resolves to the app's HTML for `props`; `hydrate` runs in the browser on a `target`
 * holding that HTML and adopts it instead of rendering again, returning the same handle as `mount`. The
 * adapters (`mariner-fe/navigator/vue`, `/react`) have `hydrate`; their server entries (`/vue/server`,
 * `/react/server`) add `render`
 */
export type Navigator<Props extends object = AnyProps> = {
  mount(target: string | Element, props?: Props): MountedNavigator<Props>
  /**
   * Server rendering (experimental): the app's HTML for `props`, rendered on the server with everything it
   * waits for (Suspense, async setup) resolved. Rejects with the app's error: the page then keeps the island's
   * fallback and the app renders in the browser
   */
  render?(props?: Props, context?: RenderContext): Promise<RenderResult>
  /**
   * Server rendering (experimental): starts the app on `target` (a CSS selector, or an element) holding the HTML
   * `render` gave for these props, adopting that HTML instead of rendering it again, and returns the instance's
   * handle as `mount` does. When it fails, the target shows that HTML again (not interactive)
   */
  hydrate?(target: string | Element, props?: Props): MountedNavigator<Props>
}

/**
 * What a server render (`render`, experimental) knows of the request the page answers. More comes with the
 * server builds (the request's own Lighthouse graph, the cargo)
 */
export type RenderContext = {
  /** The request the page answers (its URL, headers, cookies), as the renderer got it */
  request?: Request
  /** Aborted when the render is no longer wanted (the request went away, a timeout) */
  signal?: AbortSignal
  /**
   * The `id` of the element the HTML goes into (the island's), when it has one. The app's ids (`useId`) include
   * it, as they include the target's `id` in the browser, so two instances of an app on a page give other ids:
   * give it whenever the island has an `id`, or hydrating finds other ids than the server rendered (a mismatch)
   */
  id?: string
  /**
   * The page is written in order and can take the HTML in parts (a page streamed in order, or the render endpoint's
   * NDJSON for one): `render` may resolve with its first part (React: the shell, each Suspense boundary still waiting
   * showing its fallback) and give the rest in {@link RenderResult.rest}. Without it, `render` resolves with the whole
   * HTML. An app whose release keeps its renders (`ssr: { cache }`) is never asked for parts
   */
  stream?: boolean
  /**
   * The page's CSP nonce, for the inline scripts the rest needs (React's, which put each Suspense part in place). Only
   * with `stream`
   */
  nonce?: string
}

/**
 * What `render` resolves to (experimental): the app's HTML, to go inside the island, and what the page's
 * `<head>` needs for it, if anything
 */
export type RenderResult = {
  html: string
  head?: string
  /**
   * Only when the context asked for parts (`stream`): what completes `html`, as it comes (React: each Suspense part
   * once it resolved, hidden, and the inline script that puts it in place, with the context's nonce). The page writes
   * it right after the island (outside it), in order: the island hydrates once `html` is in, each part as it arrives.
   * It ends when the render is done or its signal aborted (React then hands the parts still waiting to the browser);
   * it throws, after the parts it gave, for an error after the first part (that part renders in the browser)
   */
  rest?: AsyncIterable<string>
}

/** The props a navigator mounts with: `NavigatorProps<typeof navigator>` */
export type NavigatorProps<N> = N extends Navigator<infer Props> ? Props : never

/**
 * Where a navigator of the adapters failed, as `mariner:error` says. `mount`: its first render (or `setup`)
 * threw, and the target shows what it held before `mount()` again. `hydrate` (server rendering, experimental):
 * starting the app on the server's HTML failed, and the target shows that HTML again, as it was; with
 * `info: 'mismatch'` the HTML did not match what the app renders, the framework fixed it, and the app runs.
 * `render`: a later render or lifecycle hook threw (Vue: also a watcher or an event handler); a Vue app keeps
 * running, a React app is gone and the target shows what it held before `mount()`. `update`, `unmount`: the
 * handle's call threw
 */
export type MountErrorPhase = 'mount' | 'hydrate' | 'render' | 'update' | 'unmount'

/**
 * Where `mariner:error` says something failed: a mount of an adapter ({@link MountErrorPhase}), `lighthouse`: a
 * callback the page-wide store (`mariner-fe/lighthouse`) ran for an app ({@link LighthouseErrorDetail}), or
 * `helm`: a callback Helm, the page router (`mariner-fe/helm`), ran for an app ({@link HelmErrorDetail})
 */
export type NavigatorErrorPhase = MountErrorPhase | 'lighthouse' | 'helm'

/**
 * What an adapter's `mariner:error` carries: the app (the adapter's `name`, else the `<mariner-island>` it
 * mounts in, else `navigator`), the mount it happened in (1 for the page's first mount of the app, 2, …), where
 * it failed, the error, and what the framework says about it (Vue's `info`, React's component stack). Dispatched
 * on the mount target (it bubbles). A hydration mismatch the framework recovered from is `phase: 'hydrate'` with
 * `info: 'mismatch'` (the message, or React's error, in `error`)
 */
export type MountErrorDetail = {
  app: string
  instance: number
  phase: MountErrorPhase
  error: unknown
  info?: string
  /** The release the app runs, when the page's import map knows it (see {@link MarinerPage}) */
  release?: string
}

/**
 * What failed in Lighthouse (`mariner-fe/lighthouse`): an `effect` (or its cleanup), a `subscriber` (a
 * `subscribe` callback), a `computed` getter a subscriber read, an event `listener`, an `action` that threw, a
 * write refused by the beacon's owners (or a definition whose owners do not match: `owner`), `persist` (storage, or
 * a value JSON does not keep), `sync` (a value `BroadcastChannel` cannot clone), or an `inspect` listener
 */
export type LighthouseErrorInfo =
  | 'effect'
  | 'subscriber'
  | 'computed'
  | 'listener'
  | 'action'
  | 'owner'
  | 'persist'
  | 'sync'
  | 'inspect'

/**
 * What Lighthouse's `mariner:error` carries, dispatched on `document`: the app of the callback that failed (the
 * one it was attributed to, `forApp`; for an action, the app that called it; null: unattributed), the error, what
 * failed (`info`), the beacon's `key` (and the `action`'s name) or the `event`'s name when there is one. The
 * callback's error never reaches the app that wrote the value, called the action or emitted the event: the other
 * callbacks still run
 */
export type LighthouseErrorDetail = {
  app: string | null
  phase: 'lighthouse'
  error: unknown
  info: LighthouseErrorInfo
  key?: string
  action?: string
  event?: string
  /** The release the app runs, when the page's import map knows it (see {@link MarinerPage}) */
  release?: string
}

/**
 * What failed in Helm (`mariner-fe/helm`): a `guard` (it threw: the navigation goes on), a `loader`
 * (it threw or rejected: the navigation commits without its data), a `subscriber` (a `subscribe` callback, a
 * binding's), `navigate` (a function given to `navigate` threw, or named no route), or an `inspect` listener
 */
export type HelmErrorInfo = 'guard' | 'loader' | 'subscriber' | 'navigate' | 'inspect'

/**
 * What Helm's `mariner:error` carries, dispatched on `document`: the app of the callback that failed
 * (the one it was attributed to, `forApp`; null: unattributed), the error, what failed (`info`), the route's
 * name and the URL when there are. The error never reaches the app that started the navigation
 */
export type HelmErrorDetail = {
  app: string | null
  phase: 'helm'
  error: unknown
  info: HelmErrorInfo
  route?: string
  url?: string
  /** The release the app runs, when the page's import map knows it (see {@link MarinerPage}) */
  release?: string
}

/**
 * What `mariner:error` carries: a mount's error (`phase` `mount`, …), Lighthouse's (`phase: 'lighthouse'`) or
 * Helm's (`phase: 'helm'`)
 */
export type NavigatorErrorDetail = MountErrorDetail | LighthouseErrorDetail | HelmErrorDetail

/**
 * What Mariner's scripts keep on the page, as `window.__MARINER__`. `releases`: the release each app runs,
 * by its id, when the import map the page loaded knows it (a build's map: the live releases; `sail serve`'s:
 * the request's; `?mariner=app1@pr-123`: the override). The adapters and `<mariner-island>` put it in their
 * errors and performance measures, so monitoring can tell a canary from the live release. `cargo`: how each
 * app with a cargo gets it, from a build's map (`build`, `runtime`, `inline`; `sail dev`'s map names none: dev
 * runs every cargo on each page load): `<mariner-island>` starts loading a `runtime` app's `cargo-data.js` with
 * its `navigator.js`. `island`: the island runtime the map's dir serves (see {@link MarinerIslandRuntime}).
 * `helm`: the page base and the apps' route tables, for Helm.
 * `nonce`: set by the page, not by Mariner (see {@link MarinerPage.nonce})
 */
export type MarinerPage = {
  releases?: Record<string, string>
  cargo?: Record<string, CargoMode>
  island?: MarinerIslandRuntime
  /**
   * The page's CSP nonce, for a page that has no `<meta property="csp-nonce" nonce="…">` and loads Mariner's
   * scripts from a module of its own: set it before they run (`window.__MARINER__ = { nonce }`). Mariner's
   * scripts read the meta tag first, then this, then their own `<script>` tag's nonce, then the first script's
   * with one
   */
  nonce?: string
  /**
   * Lighthouse (`mariner-fe/lighthouse`), read when it starts. `record: true` starts its inspection log with the
   * page (otherwise it starts when `inspect()` is first called). `initial`: each beacon's `initial` (a JSON literal in
   * its definition), set by the import map from the apps' manifests (`sail dev`: from their source), so an app reads
   * it before the app defining the beacon loads; `actions` and `tasks`: each beacon's action and task names, so they
   * can be called (and do nothing: a task gives a promise of `false`) before then
   */
  lighthouse?: {
    record?: boolean
    initial?: Record<string, unknown>
    actions?: Record<string, string[]>
    tasks?: Record<string, string[]>
  }
  /**
   * Helm (`mariner-fe/helm`), read when it starts. `base`: the path every app's routes are under on this page (a
   * host mounting the apps under `/app`, the preview pages' `/_preview/{app}`; `setHelmBase()` changes it later).
   * `routes`: the named routes of the apps the import map names (app → route name → pattern, under the app's router
   * base), from their manifests (`sail dev`: from their source), set by the import map: `href('app3:product', …)`
   * then works for an app that is not on the page (its URL loads the page). An app's own registration comes first.
   * `params`: the types those routes' params were given (app → route name → param: `'number'`, or the values of a
   * list; a param not here is text), beside the patterns, so an older Helm on the page reads those as before
   */
  helm?: {
    base?: string
    routes?: Record<string, Record<string, string>>
    params?: Record<string, Record<string, Record<string, 'number' | 'string' | string[]>>>
  }
}

/**
 * The `<mariner-island>` runtime as the page's `importmap.js` knows it (`window.__MARINER__.island`): a build's
 * content-hashed copy (`mariner-island-[hash].js`, immutable, with its integrity), or `sail dev`'s readable one
 * (`mariner-island.js`, no integrity). `version`: the mariner-fe version that wrote it
 */
export type MarinerIslandRuntime = { url: string; integrity?: string; version: string }

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- the DOM's map, merged
  interface GlobalEventHandlersEventMap {
    'mariner:error': CustomEvent<NavigatorErrorDetail>
  }
}
