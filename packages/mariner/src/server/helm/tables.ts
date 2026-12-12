import type { AppManifest } from '../build/manifest'
import type { HelmParamTypes, HelmRoute, HelmRoutes, HelmUsage } from './types'

// The tables the import maps carry for the page (`window.__MARINER__.helm.routes`, `.params`). No Node: the serve handler
// writes them per request, outside Node too. Imports nothing at run time: the build worker and the CLI's chunks that
// write maps take it without the normalizers (`helm/normalize.ts`, the lazy reader's)

/**
 * A base (a router's, the page's) as a path prefix: a leading `/`, no trailing one, `''` for none (`history.ts`
 * `normalizeBase`, Helm's runtime)
 */
export const prefixOf = (base = '') => {
  const trimmed = base.replace(/\/+$/, '')
  return trimmed && !trimmed.startsWith('/') ? `/${trimmed}` : trimmed
}

/** The part of a path under a prefix (`/` for the prefix itself), null outside it */
export const pathUnder = (prefix: string, path: string) =>
  !prefix ? path : path === prefix || path.startsWith(`${prefix}/`) ? path.slice(prefix.length) || '/' : null

/** `pattern` under `prefix`, as the histories register it (`normalize.ts` `underBase`) */
const under = (prefix: string, pattern: string) => (!prefix ? pattern : pattern === '/' ? prefix : prefix + pattern)

/**
 * An app's named routes as Helm registers them: every table under its router's base, in one table (the
 * first route a name has wins; a route without a name, a key starting with `/`, left out: no `'app:name'` links to
 * it), each with its params' types when it has some; empty when the app declares none
 */
export const pageTableOf = (helm: HelmUsage | undefined): Record<string, HelmRoute> => {
  const table: Record<string, HelmRoute> = {}
  for (const record of helm?.tables ?? []) {
    const prefix = prefixOf(record.base)
    for (const [name, pattern] of Object.entries(record.routes)) {
      if (name.startsWith('/') || Object.hasOwn(table, name)) continue
      const path = under(prefix, pattern)
      const params = record.params?.[name]
      table[name] = params ? { path, params } : path
    }
  }
  return table
}

/** A route's pattern and its params' types (none: all text) */
export const routeParts = (route: HelmRoute): { path: string; params: HelmParamTypes } =>
  typeof route === 'string' ? { path: route, params: {} } : route

/**
 * The apps' routes as the page's import map notes them: the patterns (`window.__MARINER__.helm.routes`, all a Helm before
 * the types reads) and the params' types beside them (`helm.params`; undefined when no route has one)
 */
export const routeNotes = (routes: HelmRoutes) => {
  const patterns: Record<string, Record<string, string>> = {}
  const types: Record<string, Record<string, HelmParamTypes>> = {}
  for (const [app, table] of Object.entries(routes)) {
    patterns[app] = {}
    for (const [name, route] of Object.entries(table)) {
      const { path, params } = routeParts(route)
      patterns[app][name] = path
      if (Object.keys(params).length > 0) (types[app] ??= {})[name] = params
    }
  }
  return { routes: patterns, params: Object.keys(types).length > 0 ? types : undefined }
}

/**
 * Every route of an app as Helm matches it: each table's routes under its router's base, a route without a
 * name (a key starting with `/`) too, each name or unnamed pattern once (the first). `route` is the name, or the
 * pattern as the table has it for an unnamed route; `pattern` the one the page matches, `params` its params' types
 */
export const pageRoutesOfApp = (
  helm: HelmUsage | undefined,
): { route: string; pattern: string; params?: HelmParamTypes }[] => {
  const seen = new Set<string>()
  const found: { route: string; pattern: string; params?: HelmParamTypes }[] = []
  for (const record of helm?.tables ?? []) {
    const prefix = prefixOf(record.base)
    for (const [route, pattern] of Object.entries(record.routes)) {
      const registered = under(prefix, pattern)
      const key = route.startsWith('/') ? registered : route
      if (seen.has(key)) continue
      seen.add(key)
      const params = record.params?.[route]
      found.push({ route, pattern: registered, ...(params && { params }) })
    }
  }
  return found
}

/** Each app's named routes for the page ({@link pageTableOf}), the apps with routes only */
export const pageRoutesOf = (manifests: Pick<AppManifest, 'name' | 'helm'>[]): HelmRoutes =>
  Object.fromEntries(
    manifests
      .map((manifest) => [manifest.name, pageTableOf(manifest.helm)] as const)
      .filter(([, table]) => Object.keys(table).length > 0)
      .sort(([a], [b]) => a.localeCompare(b)),
  )
