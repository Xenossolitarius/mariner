import type { RouteIssue } from '../../helm/normalize'

// What the build reads of an app's routes and links, as its `mariner-manifest.json` records them (`helm`). Types
// only: the manifest, the serve handler (outside Node too) and `mariner-fe`'s report types import them

/** What a pattern cannot say of a route the build read (the normalizers' `RouteIssue`) */
export type HelmIssue = RouteIssue

/** Where a table comes from: vue-router's `createRouter`, React Router's (a data router, or `<Route>`s), `defineRoutes` */
export type HelmTableKind = 'vue-router' | 'react-router' | 'defineRoutes'

/**
 * A route table an app's code declares, as the build read it from the source: vue-router's `createRouter({ history:
 * createHelmHistory(), routes })`, React Router's `createHelmRouter(routes)` (or the `<Route>`s of the module that
 * makes `createHelmHistory()`), or `defineRoutes({ … })`; the paths normalized into Helm's patterns as the run time does
 * (`helm/normalize.ts`)
 */
export type HelmTable = {
  kind: HelmTableKind
  /** The module it is declared in, relative to the app's root (`/` separators) */
  file: string
  /**
   * Route name → pattern, under `base`. A key that starts with `/` is a route with no usable name (a vue-router route
   * without a string `name`, a React Router route without an `id`): the key is its pattern, its URLs are the app's,
   * and no `'app:name'` names it (`MarinerRoutes` and the link checks skip such keys)
   */
  routes: Record<string, string>
  /** The router's own base when the build read it: vue-router's history `base`, React Router's `basename` */
  base?: string
  /** What a pattern cannot say (the normalizers'): a route `skipped` (its URLs load the page) or `loosened` */
  issues?: HelmIssue[]
}

/** Something about an app's routes the build could not read (`file`: as {@link HelmTable}'s) */
export type HelmUnread = { file: string; message: string }

/**
 * A link to a route by name: `helm('app:name').href(params)` (and `.navigate(params)`), `href('app:name', params)`,
 * `navigate('app:name', { params })`, `<HelmLink to="app:name" :params>`. `params`: the keys given (sorted), null when
 * the params are not an object literal, or for a route handle used without them (`helm('app:name').get()`,
 * `useHelm('app:name')`: the route must exist, its params are not checked)
 */
export type HelmLinkTarget = { to: string; params: string[] | null }

/**
 * The links an app's code makes to routes by name, each target with its param keys once (sorted by target), and how
 * many calls name a target the build could not read (`dynamic`)
 */
export type HelmLinks = { targets: HelmLinkTarget[]; dynamic?: number }

/**
 * What the build read of an app's routing (`mariner-manifest.json`'s `helm`): its route tables (`tables`, empty when
 * the build saw none), what it could not read (`unread`: a computed list, routes added at run time, a module it did
 * not reach), and the links it makes to routes by name (`links`; absent: none). Absent: the app declares no route the
 * build saw and links to none
 */
export type HelmUsage = {
  tables: HelmTable[]
  unread?: HelmUnread[]
  links?: HelmLinks
}
