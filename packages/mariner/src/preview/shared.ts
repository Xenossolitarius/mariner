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
  /** The apps on this page */
  apps: string[]
  /** Every app there is to preview */
  available: string[]
  /**
   * The version of the host template the page was rendered from: the event stream names it (`@events?v=`),
   * so the server reloads the page only for a template it does not have yet
   */
  template?: string
}

/** The last run of an app's cargo, as the panel shows it */
export type PanelCargoRun = { data: unknown; ms: number; at: number; error?: string }

/**
 * An app's cargo as `{base}/@cargo/{app}` answers it: none, in a build's code (cargo mode `build`), or (dev,
 * and `runtime` or `inline` builds served, which name their `mode`) its last run, `null` before the first
 */
export type PanelCargo =
  | { cargo: false }
  | { cargo: 'build' }
  | { cargo: true; mode?: 'runtime' | 'inline'; run: PanelCargoRun | null }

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
 * What `sail dev`'s `importmap.js` keeps for the dev overlay in `window.__MARINER__.dev`, from the moment it
 * runs (before any app): the running apps and the errors, island states and navigator loads since. The
 * overlay module (`/{rootBase}/mariner-overlay.js`) loads the first time the overlay opens and reads it
 */
export type DevOverlayPage = {
  /** The dev server's `/{rootBase}/` as the page reached it (`http://localhost:3000/`) */
  dir: string
  /** The running apps */
  apps: string[]
  /** Each app's version (its package.json) */
  versions: Record<string, string>
  /** The preview pages' base, relative to `dir` (`_preview`): `{dir}{preview}/@cargo/{app}` is an app's cargo */
  preview: string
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
