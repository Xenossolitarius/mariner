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
export type NavigatorErrorPhase = 'mount' | 'render' | 'update' | 'unmount'

/**
 * What `mariner:error` carries: the app (the adapter's `name`, else the `<mariner-island>` it mounts in, else
 * `navigator`), the mount it happened in (1 for the page's first mount of the app, 2, …), where it failed,
 * the error, and what the framework says about it (Vue's `info`, React's component stack)
 */
export type NavigatorErrorDetail = {
  app: string
  instance: number
  phase: NavigatorErrorPhase
  error: unknown
  info?: string
  /** The release the app runs, when the page's import map knows it (see {@link MarinerPage}) */
  release?: string
}

/**
 * What Mariner's scripts keep on the page, as `window.__MARINER__`. `releases`: the release each app runs,
 * by its id, when the import map the page loaded knows it (a build's map: the live releases; `sail serve`'s:
 * the request's; `?mariner=app1@pr-123`: the override). The adapters and `<mariner-island>` put it in their
 * errors and performance measures, so monitoring can tell a canary from the live release. `cargo`: how each
 * app with a cargo gets it, from a build's map (`build`, `runtime`, `inline`; `sail dev`'s map names none: dev
 * runs every cargo on each page load): `<mariner-island>` starts loading a `runtime` app's `cargo-data.js` with
 * its `navigator.js`. `island`: the island runtime the map's dir serves (see {@link MarinerIslandRuntime}).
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
