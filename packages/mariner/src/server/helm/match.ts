import { byRank, compile, type Compiled, matchPath, segmentsOf } from '../../helm/pattern'
import { pageRoutesOfApp, pathUnder, prefixOf } from './tables'
import type { HelmUsage } from './types'

// Which apps' routes match a URL, for a server (`GET /{rootBase}/_mariner/route`, `createMarinerRenderer().matchRoutes`):
// the manifests' tables (or `sail dev`'s scans) matched with Helm's own pattern code. No Node. The library's build gives
// this module a copy of `helm/pattern.ts` of its own (`build.config.ts`): shared, Rolldown would move it out of Helm's
// core into a chunk every page would load beside it

/** An app's route as a URL matches it */
export type AppRouteMatch = {
  app: string
  /** The route's name (`helm('app:name')`), null for a route without one */
  name: string | null
  /** The pattern that matched, under the router's own base */
  pattern: string
  /** The URL's params: a number for one typed `Number`, else text; a missing optional one left out */
  params: Record<string, string | number>
}

type AppTable = {
  /** Its routes, most specific first */
  routes: { name: string | null; pattern: string; compiled: Compiled }[]
  /** Part of its routes is not here: the build could not read it, or this Helm cannot read its pattern */
  unread: boolean
}

/** Each app's table, compiled once per reading of its manifest */
const tables = new WeakMap<HelmUsage, AppTable>()

const tableOf = (helm: HelmUsage): AppTable => {
  let table = tables.get(helm)
  if (!table) {
    table = { routes: [], unread: (helm.unread?.length ?? 0) > 0 }
    for (const { route, pattern, params } of pageRoutesOfApp(helm)) {
      try {
        table.routes.push({ name: route.startsWith('/') ? null : route, pattern, compiled: compile(pattern, params) })
      } catch {
        // A pattern of a newer mariner-fe's build
        table.unread = true
      }
    }
    table.routes.sort((a, b) => byRank(a.compiled, b.compiled))
    tables.set(helm, table)
  }
  return table
}

/** The URL a backend asks about: a path (`/shop/42?color=red`) or a whole http(s) URL; a `TypeError` for anything else */
export const askedUrl = (url: unknown): URL => {
  const text = url instanceof URL ? url.href : url
  if (typeof text === 'string') {
    try {
      // A path as it is: `//shop` is a path of this site, not another host's
      const parsed = new URL(text.startsWith('/') ? `http://localhost${text}` : text)
      if (/^https?:$/.test(parsed.protocol)) return parsed
    } catch {
      // below
    }
  }
  throw new TypeError(`url: a path such as /shop/42, or an http(s) URL, got ${JSON.stringify(url)}`)
}

/**
 * The apps whose routes match the URL's path under the page base, most specific first, one route each (its most
 * specific), and the apps part of whose routes the build could not read (`unread`): with no match and nothing unread, no
 * app has a page there
 */
export const matchApps = (
  apps: Iterable<{ name: string; helm?: HelmUsage }>,
  url: URL,
  base = '',
): { matches: AppRouteMatch[]; unread: string[] } => {
  const segments = segmentsOf(pathUnder(prefixOf(base), url.pathname))
  const found: (AppRouteMatch & { compiled: Compiled })[] = []
  const unread: string[] = []
  for (const { name: app, helm } of apps) {
    if (!helm) continue
    const table = tableOf(helm)
    if (table.unread) unread.push(app)
    for (const { name, pattern, compiled } of segments ? table.routes : []) {
      const params = matchPath(compiled, segments!)
      if (!params) continue
      found.push({ app, name, pattern, params, compiled })
      break
    }
  }
  found.sort((a, b) => byRank(a.compiled, b.compiled) || a.app.localeCompare(b.app))
  return {
    matches: found.map(({ app, name, pattern, params }) => ({ app, name, pattern, params })),
    unread: unread.sort((a, b) => a.localeCompare(b)),
  }
}
