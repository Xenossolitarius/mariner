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
 * mounting again renders another instance, so one page can show the app several times
 */
export type Navigator<Props extends object = AnyProps> = {
  mount(target: string | Element, props?: Props): MountedNavigator<Props>
}

/** The props a navigator mounts with: `NavigatorProps<typeof navigator>` */
export type NavigatorProps<N> = N extends Navigator<infer Props> ? Props : never

/**
 * Where a navigator of the adapters failed, as `mariner:error` says. `mount`: its first render (or `setup`)
 * threw, and the target shows what it held before `mount()` again. `render`: a later render or lifecycle
 * hook threw (Vue: also a watcher or an event handler); a Vue app keeps running, a React app is gone and the
 * target shows what it held before `mount()`. `update`, `unmount`: the handle's call threw
 */
export type MountErrorPhase = 'mount' | 'render' | 'update' | 'unmount'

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
 * on the mount target (it bubbles)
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
   * it before the app defining the beacon loads; `actions`: each beacon's action names, so they can be called (and
   * do nothing) before then
   */
  lighthouse?: { record?: boolean; initial?: Record<string, unknown>; actions?: Record<string, string[]> }
  /**
   * Helm (`mariner-fe/helm`), read when it starts. `base`: the path every app's routes are under on this page (a
   * host mounting the apps under `/app`, the preview pages' `/_preview/{app}`; `setHelmBase()` changes it later).
   * `routes`: the named routes of the apps the import map names (app → route name → pattern, under the app's router
   * base), from their manifests (`sail dev`: from their source), set by the import map: `href('app3:product', …)`
   * then works for an app that is not on the page (its URL loads the page). An app's own registration comes first
   */
  helm?: { base?: string; routes?: Record<string, Record<string, string>> }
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
