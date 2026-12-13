import type { UserConfig } from 'vite'
import type { SharedConfig } from '../server/shared/types'
import type { CargoConfig, CargoMode } from './cargo'
import type { SsrConfig } from './ssr'

// The workspace's config (`fleet.config.ts`, `.js` or `.json`): its types and `defineFleetConfig`. What a file may hold
// is checked against `setup/fleet.schema.json`, which names the same keys (a test compares them)

/**
 * What apps get unless their own `mariner.config` says otherwise: Mariner's options and Vite's. An app's config is
 * merged over it as Vite merges configs (objects key by key, lists joined), with these differences:
 *
 * - `shared`: the packages of both; the app's range wins, and `shared: { vue: false }` in an app leaves one out
 * - `cargo`: the app's mode wins
 * - `ssr`: the app's `true` takes the options given here, its `false` turns server rendering off
 * - `plugins`: the app's plugin replaces one of the same name given here
 *
 * `mariner` and `mountId` are each app's own
 */
export type FleetAppDefaults = Omit<UserConfig, 'ssr' | 'plugins'> & {
  /** Dependencies every app loads from one URL instead of bundling its own copy, as an app's `shared` */
  shared?: SharedConfig
  /** How `sail build` delivers the apps' cargo, as an app's `cargo` */
  cargo?: CargoConfig
  /** Server rendering (experimental), as an app's `ssr` */
  ssr?: SsrConfig
  /**
   * The apps' Vite plugins: a function that makes them, called once for each app, since a plugin object belongs to the
   * one Vite build or server it was made for (`plugins: () => [vue()]`). Not in a JSON file
   */
  plugins?: () => UserConfig['plugins']
}

/** A fleet: its apps by name, how they run together, and what they have in common */
export type FleetDefinition = {
  /** The apps' names, as their `mariner.config` gives them */
  apps: string[]
  /** `isolated` (the default): each app has its own Vite; `shared`: one Vite for the fleet */
  mode?: 'shared' | 'isolated'
  /**
   * What this fleet's apps get, over the workspace's `defaults`. The one Vite of a `shared` fleet takes its options
   * (`define`, `css`, …) from here: an option of that kind in an app's own config has no effect there
   */
  defaults?: FleetAppDefaults
}

/** What stands in front of the site: `sail dev --proxy` and `sail serve --proxy` (server rendering, experimental) */
type ProxySettings = {
  /** The site's origin Mariner stands in front of (`http://localhost:8000`, or `unix:/run/site.sock`); needs `rootBase` */
  proxy?: string
  /** How a page goes out when its `Mariner-Stream` header says nothing (default `buffered`) */
  proxyMode?: 'buffered' | 'in-order' | 'any-order'
  /** The pages' Helm base when their `Mariner-Base` header says nothing */
  proxyBase?: string
  /** A buffered page whose island redirects while it renders is a 302 to its target */
  islandRedirects?: boolean
  /** A form of an app's sent before the app runs runs its route's action on the server */
  islandActions?: boolean
}

/** A Unix domain socket for callers on this host: `--socket` */
type SocketSettings = {
  /** The socket's path */
  socket?: string
  /** The socket file's mode, octal, as text (default `'660'`) */
  socketMode?: string
  /** The size its connections' buffers are raised to (default `'128k'`); `false`: the system's */
  socketBuffer?: string | number | false
}

/** Which apps a command runs when the command line names none */
type SelectionSettings = {
  /** The fleet the command runs */
  fleet?: string
  /** Every app of the workspace (with `fleet`: grouped by that fleet) */
  all?: boolean
  /** Vite's mode (loads `.env.<mode>`) */
  mode?: string
}

/** `sail dev`'s options */
export type FleetDevSettings = SelectionSettings &
  ProxySettings &
  SocketSettings & {
    /** The dev server's own base path, when it is not the workspace's `rootBase` */
    rootBase?: string
    /** Default 3000 */
    port?: number
    /** Default `localhost` */
    hostname?: string
    /** Where browsers reach the dev server, for its URLs */
    origin?: string
    /** Serve over HTTPS with a self-signed certificate */
    https?: boolean
    /** Open this page when ready (a URL, or a path on the dev server); `true`: the dev index */
    open?: boolean | string
    /** `false` leaves `.mariner/mariner.d.ts` alone when an app's files change */
    types?: boolean
    /** `false` renders the preview pages' islands in the browser only */
    ssr?: boolean
    /** Log every request */
    debug?: boolean
  }

/** `sail build`'s options */
export type FleetBuildSettings = SelectionSettings & {
  /** The cargo mode of the apps whose config (and `defaults`) set none */
  cargo?: CargoMode
  /** Stable pointers and an import map, instead of linked code */
  importMap?: boolean
  /** The built import map takes `?mariner=app1@<release>` (a staging dir) */
  overrides?: boolean
  /** Write `mariner-overlay.js`, opened with Alt+Shift+M (a staging dir) */
  overlay?: boolean
  /** Write each TypeScript app's declarations next to its code, for `sail check --types` */
  types?: boolean
  /** Write the `ssr` apps' HTML next to their code (server rendering, experimental) */
  prerender?: boolean
  /** The release's id (default: the time and a hash of the code); `false`: record none */
  release?: string | false
  /** `false` records the releases without making them live */
  promote?: boolean
}

/** `sail serve`'s options */
export type FleetServeSettings = ProxySettings &
  SocketSettings & {
    /** Default 3000 */
    port?: number
    /** Default `localhost` */
    hostname?: string
    /** Serve the preview pages too */
    preview?: boolean
    /** Testers pick releases */
    overrides?: boolean
    /** Answer `/_mariner/releases`, for `sail check --against <url>` */
    releaseIndex?: boolean
    /** Answer the render endpoint (server rendering, experimental) */
    render?: boolean
    /** The origin the browser loads the rendered islands' apps from */
    renderOrigin?: string
    /** How long a render may take, in milliseconds (default 3000) */
    renderTimeout?: number
    /** The size of the cache of islands' renders in each process (default `'64m'`); `false`: none */
    renderCache?: string | number | false
    /** Render in this many worker threads in each process */
    renderThreads?: number
    /** A cache store the processes share (`redis://host:port`, `fs:<dir>`) */
    cacheStore?: string
    /** The size of the proxy's cache of whole pages in each process (default `'64m'`); `false`: none */
    proxyCache?: string | number | false
    /** Processes serving the port; `'auto'`: one per core (default 1) */
    workers?: number | 'auto'
    /** What each process loads before it says it is ready (default `modules`) */
    warm?: 'none' | 'modules' | 'render'
  }

/** The workspace's config: the fleets, what the apps have in common, and the commands' options */
export type FleetUserConfig = {
  /** A JSON file's schema, for the editor */
  $schema?: string
  /** The fleets by name: their apps, or an object that also gives the mode and defaults */
  fleets?: Record<string, string[] | FleetDefinition>
  /** What every app of the workspace gets unless its own config says otherwise */
  defaults?: FleetAppDefaults
  /** The path the apps are served under (`mfe`: `/mfe/app1/navigator.js`), for every command */
  rootBase?: string
  /** The directory `sail build` writes and the other commands read (default `dist`) */
  dist?: string
  /** The origin the built files are served from (`https://cdn.example.com`) */
  publicUrl?: string
  /** The path of the pages that include the prerendered files (`/shop`) */
  prerenderBase?: string
  /** Parallel threads (`sail build`, `sail generate`) */
  threads?: number
  /** `sail dev`'s options */
  dev?: FleetDevSettings
  /** `sail build`'s options */
  build?: FleetBuildSettings
  /** `sail serve`'s options */
  serve?: FleetServeSettings
}

/** The workspace's config, typed: `export default defineFleetConfig({ … })` in `fleet.config.ts` */
export const defineFleetConfig = (config: FleetUserConfig): FleetUserConfig => config
