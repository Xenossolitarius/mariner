// What the preview panel (a browser module) and the servers that render its pages agree on. Constants and
// types only: each side bundles its own copy

/** The element the page renders the panel into (before `</body>`), its settings in `config` (JSON) */
export const PANEL_TAG = 'mariner-preview-panel'

/** The attribute marking a preview page's islands, naming the app: `<mariner-island data-mariner-preview="app1">` */
export const PREVIEW_ATTRIBUTE = 'data-mariner-preview'

export type PanelConfig = {
  /** `dev` (`sail dev`) or `serve` (`sail serve --preview`) */
  mode: 'dev' | 'serve'
  /** The preview pages' base: `/{rootBase}/_preview` */
  base: string
  /**
   * The page's Helm base, its own path (`/_preview/app1`, `/_preview/app1,app3`, `/_preview/@all`): a path below it
   * is a route of the apps. The panel sets it (`window.__MARINER__.helm.base`) before they load
   */
  helmBase?: string
  /** The apps on this page */
  apps: string[]
  /** Every app there is to preview */
  available: string[]
  /**
   * The version of the host template the page was rendered from: the event stream names it (`@events?v=`),
   * so the server reloads the page only for a template it does not have yet
   */
  template?: string
  /** Server rendering on the page (`sail dev`, apps built with `ssr: true` on it) */
  ssr?: PanelSsr
}

/**
 * The attribute of a server render's CSS links (`<link rel="stylesheet" data-mariner-css="{app}">`), as
 * `CSS_LINK_ATTRIBUTE` (constants) names it
 */
export const CSS_LINK = 'data-mariner-css'

/**
 * The mark of `sail dev`'s CSS links (`data-mariner-dev`, `CSS_DEV_ATTRIBUTE` in constants): the panel removes an
 * app's once it ran in the browser (as the dev client does); a build's CSS file link stays, the app's styles skipped for it
 */
export const CSS_DEV_LINK = 'data-mariner-dev'

/** A preview page's query parameter turning server rendering on (`?ssr=1`) or off (`?ssr=0`) for that page */
export const SSR_PARAM = 'ssr'

/**
 * One island's server render: how long it took, or why the island renders in the browser instead (the error, what may
 * explain it, and that the island fell back); `cached`: the render service gave a kept render (`sail serve --preview`,
 * `ssr: { cache }`); `varies`: `sail dev` found it rendered other HTML or state for the same inputs (a kept render
 * would not stand for it)
 */
export type PanelRender = { ms: number; error?: string; cached?: true; varies?: string }

/**
 * Server rendering on a preview page: whether it was on for this page view (`sail dev`'s default, `--no-ssr`, the
 * page's `?ssr=`), the page's apps built with `ssr: true`, and the render of each of their islands, by id
 */
export type PanelSsr = { on: boolean; apps: string[]; renders: Record<string, PanelRender> }

/** The last run of an app's cargo, as the panel shows it */
export type PanelCargoRun = { data: unknown; ms: number; at: number; error?: string }

/**
 * An app's cargo as `{base}/@cargo/{app}` answers it: none, in a build's code (cargo mode `build`), from the page
 * (cargo mode `page`: a render call's, the backend's script; no run), or (dev, and `runtime` or `inline` builds served,
 * which name their `mode`; dev's `page` app with a sample `cargo.ts`, mode `page`) its last run, `null` before the first
 */
export type PanelCargo =
  | { cargo: false }
  | { cargo: 'build' }
  | { cargo: 'page' }
  | { cargo: true; mode?: 'runtime' | 'inline' | 'page'; run: PanelCargoRun | null }

/** The dev overlay's custom element: a shadow root on the page, its own styles inside */
export const OVERLAY_TAG = 'mariner-dev-overlay'

/** An error `sail dev`'s `importmap.js` recorded: a `mariner:error` or `mariner-island:error` */
export type DevOverlayError = {
  /** `Date.now()` when it happened */
  at: number
  type: 'mariner:error' | 'mariner-island:error'
  /** The app (an island's `name`, else its `src`) */
  app: string
  phase: string
  release?: string
  message: string
}

/**
 * One app's releases as the overlay of a build shows them (`sail build --overlay`), from what its import map
 * knows: the live release, a canary, the releases the dir keeps
 */
export type OverlayReleases = {
  /** The live release's id (null: none recorded) */
  live: string | null
  /** A canary: the release a share (percent) of users gets */
  canary: { release: string; share: number } | null
  /** The releases the dir keeps, newest first (at most {@link OVERLAY_RELEASES}): id and build time (ISO) */
  recent: { id: string; at: string }[]
}

/** How many of an app's releases the overlay of a build lists */
export const OVERLAY_RELEASES = 10

/**
 * What `importmap.js` keeps for the dev overlay in `window.__MARINER__.dev`, from the moment it runs (before
 * any app): the apps and the errors, island states and navigator loads since. `sail dev`'s always; a build's
 * when built with `--overlay`. The overlay module (`/{rootBase}/mariner-overlay.js`) loads the first time the
 * overlay opens and reads it
 */
export type DevOverlayPage = {
  /** `dev` (`sail dev`: each app's cargo) or `build` (a build's `importmap.js`: each app's releases) */
  mode: 'dev' | 'build'
  /** The dir's `/{rootBase}/` as the page reached it (`http://localhost:3000/`): where `mariner-overlay.js` is */
  dir: string
  /** The apps the map names */
  apps: string[]
  /** Each app's version (its package.json; dev) */
  versions: Record<string, string>
  /** Dev: the preview pages' base, relative to `dir` (`_preview`): `{dir}{preview}/@cargo/{app}` is an app's cargo */
  preview?: string
  /** A build: each app's releases, as its map knows them (the release the page runs is `window.__MARINER__.releases`) */
  history?: Record<string, OverlayReleases>
  /** The page's CSP nonce, `''` without one */
  nonce: string
  /** The last errors, oldest first (at most 50) */
  errors: DevOverlayError[]
  /** Each island's state once it mounted or failed (`mounted`, `import failed`) */
  islands: WeakMap<Element, string>
  /** The apps whose `navigator.js` the page loaded, with when (ms since the page started) */
  loaded: Record<string, number>
  /** Whether the overlay is open (it opens with `show`) */
  open?: boolean
  /** Opens or closes the overlay: the first open loads its module */
  show?: (open: boolean) => void
  /** Set by the overlay module: shows or hides it */
  render?: (open: boolean) => void
  /** Set by the overlay module: called when something it shows changed */
  notify?: () => void
}
