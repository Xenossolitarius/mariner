// Server rendering's opt-in (experimental). Imports nothing. What every build reads (the build worker holds it): the
// field's shape; its `cache` checked and made a policy by `ssr-cache.ts`, its `prerender` checked by
// `ssr-prerender.ts`, both loaded only for an `ssr: { … }` app

/**
 * How the render service keeps an `ssr` app's islands' renders (`ssr: { cache }`): each island's render is replayed for
 * the next page view that gives it the same inputs (its release, props, `id`, cargo, Lighthouse state, route, and the
 * request parts `vary` names), for `maxAge` seconds at most
 */
export type SsrCacheConfig = {
  /** How long an island's render is kept, in seconds (default 60) */
  maxAge?: number
  /**
   * The request parts the app's renders read (`context.request`): the headers and cookies named here reach them and
   * key the cache; no other does. None: the renders see no header and no cookie
   */
  vary?: { headers?: string[]; cookies?: string[] }
}

/**
 * One render `sail build --prerender` makes of an app (`ssr: { prerender: [...] }`): its HTML as files beside the app's
 * other files, for a page that includes them (`{app}/prerendered/{name}.html`, and the same as data, `{name}.json`)
 */
export type SsrPrerenderEntry = {
  /** The files' name, without extension: letters, digits, `-`, `_` and `.` (`default`, `compass`, `product-42`) */
  name: string
  /** The app's props for this render: JSON, written on the island's tag (the browser hydrates with the same) */
  props?: Record<string, unknown>
  /** The page's path this render is for, for an app with routes (`/shop/42`), without the page base. Default `/` */
  url?: string
  /**
   * The app's cargo for this render, in place of a run (cargo modes `runtime`, `inline` and `page`; `page` cargo has no
   * function to run, so without this it is `null`)
   */
  cargo?: unknown
  /** The island's `id` on the page (default `{app}-{name}`): what `useId` starts with, so one per island of a page */
  id?: string
  /** When the island hydrates: `eager` (the default), `visible`, `idle` */
  loading?: 'eager' | 'visible' | 'idle'
}

/**
 * An app's renders for `sail build --prerender` (`ssr: { prerender }`): a list, or a function that gives it, async when
 * it asks a database or an API for it. The function runs only when the files are written (and when a page asks
 * `sail dev` for one); a list is made each time a command reads the config
 */
export type SsrPrerender = boolean | SsrPrerenderEntry[] | (() => SsrPrerenderEntry[] | Promise<SsrPrerenderEntry[]>)

/**
 * The `ssr` field of an app's `mariner.config`: `true` makes `sail build` also build the app's server module
 * (`server-[hash].mjs`, `navigator.render()`) and its CSS file (`style-[hash].css`). An object does the same, with
 * `cache` letting the render service keep its islands' renders (`cache: true` with the defaults) and `prerender` the
 * renders `sail build --prerender` writes: a list or a function that gives it, `true` (the default: one, named `default`,
 * without props) or `false` (none). Vite's own `ssr` options have no use in Mariner's builds: `environments.ssr` sets
 * them for the server build
 */
export type SsrConfig = boolean | { cache?: true | SsrCacheConfig; prerender?: SsrPrerender }

/** An `ssr` app's cache policy as its manifest records it (`AppSsr.cache`): `maxAge` set, names lower case, sorted */
export type SsrCachePolicy = {
  /** Seconds */
  maxAge: number
  vary?: { headers?: string[]; cookies?: string[] }
}

/** An island's render is kept this long by default, in seconds */
export const SSR_CACHE_MAX_AGE = 60

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null)

const VITE_SSR = "Vite's ssr options go in environments.ssr"

const SSR_OPTIONS = '{ cache?, prerender? }'

/** What is wrong with a config's `ssr` field but its `cache` and `prerender` (undefined: nothing; absent is fine) */
export const ssrFieldProblem = (ssr: unknown): string | undefined => {
  if (ssr === undefined || typeof ssr === 'boolean') return undefined
  if (!isPlainObject(ssr))
    return `ssr must be true, false or ${SSR_OPTIONS} (server rendering), got ${JSON.stringify(ssr)}`
  const other = Object.keys(ssr).find((key) => key !== 'cache' && key !== 'prerender')
  return other === undefined
    ? undefined
    : `ssr has no option ${other}: true, false or ${SSR_OPTIONS} (server rendering). ${VITE_SSR}`
}

/**
 * The app renders on the server: its config says `ssr: true` or `ssr: { … }`. Throws on a value that is neither (its
 * `cache` and `prerender` are `ssr-cache.ts` `ssrCachePolicy`'s to check)
 */
export const rendersOnServer = (config: { ssr?: unknown }): boolean => {
  const problem = ssrFieldProblem(config.ssr)
  if (problem) throw new TypeError(problem)
  return config.ssr === true || isPlainObject(config.ssr)
}

/** A config as Vite takes it: Mariner's `ssr` (a boolean, or `{ cache, prerender }`) is no Vite option */
export const withoutSsrFlag = <Config extends { ssr?: unknown }>(config: Config): Omit<Config, 'ssr'> => {
  const { ssr, ...rest } = config
  return ssr !== undefined && ssrFieldProblem(ssr) === undefined ? rest : config
}
