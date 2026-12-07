import type { AppManifest } from '../build/manifest'
import type { HelmUsage } from './types'

// The tables the import maps carry for the page (`window.__MARINER__.helm.routes`). No Node: the serve handler
// writes them per request, outside Node too. Imports nothing at run time: the build worker and the CLI's chunks that
// write maps take it without the normalizers (`helm/normalize.ts`, the lazy reader's)

/** A router's base as a path prefix, as the histories take it (`history.ts` `normalizeBase`) */
const prefixOf = (base = '') => {
  const trimmed = base.replace(/\/+$/, '')
  return trimmed && !trimmed.startsWith('/') ? `/${trimmed}` : trimmed
}

/** `pattern` under `prefix`, as the histories register it (`normalize.ts` `underBase`) */
const under = (prefix: string, pattern: string) => (!prefix ? pattern : pattern === '/' ? prefix : prefix + pattern)

/**
 * An app's named routes as Helm registers them: every table under its router's base, in one table (the
 * first pattern a name has wins; a route without a name, a key starting with `/`, left out: no `'app:name'` links to
 * it); empty when the app declares none
 */
export const pageTableOf = (helm: HelmUsage | undefined): Record<string, string> => {
  const table: Record<string, string> = {}
  for (const record of helm?.tables ?? []) {
    const prefix = prefixOf(record.base)
    for (const [name, pattern] of Object.entries(record.routes)) {
      if (!name.startsWith('/') && !Object.hasOwn(table, name)) table[name] = under(prefix, pattern)
    }
  }
  return table
}

/**
 * Every route of an app as Helm matches it: each table's routes under its router's base, a route without a
 * name (a key starting with `/`) too, each name or unnamed pattern once (the first). `route` is the name, or the
 * pattern as the table has it for an unnamed route; `pattern` the one the page matches
 */
export const pageRoutesOfApp = (helm: HelmUsage | undefined): { route: string; pattern: string }[] => {
  const seen = new Set<string>()
  const found: { route: string; pattern: string }[] = []
  for (const record of helm?.tables ?? []) {
    const prefix = prefixOf(record.base)
    for (const [route, pattern] of Object.entries(record.routes)) {
      const registered = under(prefix, pattern)
      const key = route.startsWith('/') ? registered : route
      if (seen.has(key)) continue
      seen.add(key)
      found.push({ route, pattern: registered })
    }
  }
  return found
}

/**
 * Each app's routes for the page (`window.__MARINER__.helm.routes`): app → name → pattern, the apps with routes
 * only
 */
export const pageRoutesOf = (manifests: Pick<AppManifest, 'name' | 'helm'>[]): Record<string, Record<string, string>> =>
  Object.fromEntries(
    manifests
      .map((manifest) => [manifest.name, pageTableOf(manifest.helm)] as const)
      .filter(([, table]) => Object.keys(table).length > 0)
      .sort(([a], [b]) => a.localeCompare(b)),
  )
