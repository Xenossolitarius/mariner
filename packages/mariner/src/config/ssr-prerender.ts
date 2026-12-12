// Prerendering's list (server rendering, experimental): `ssr: { prerender }` checked, and what `sail build --prerender`
// renders of an app. Loaded by the build only for an `ssr: { … }` app, as `ssr-cache.ts`, and by the prerender step
import { isPlainObject, type SsrPrerenderEntry } from './ssr'

/** The name of an app's only render when its config lists none */
export const PRERENDER_DEFAULT = 'default'

/** A render's name: a file name of its own, no path */
const NAME = /^[A-Za-z0-9][\w.-]*$/

const LOADING = ['eager', 'visible', 'idle']
const KEYS = ['name', 'props', 'url', 'cargo', 'id', 'loading']

const entryProblem = (entry: unknown, at: string): string | undefined => {
  if (!isPlainObject(entry)) return `${at} must be { name, props?, url?, cargo?, id?, loading? }`
  const other = Object.keys(entry).find((key) => !KEYS.includes(key))
  if (other !== undefined) return `${at} has no option ${other}: { name, props?, url?, cargo?, id?, loading? }`
  const { name, props, url, id, loading } = entry
  if (typeof name !== 'string' || !NAME.test(name)) {
    return `${at}.name must be a file name of letters, digits, "-", "_" and ".", got ${JSON.stringify(name)}`
  }
  if (props !== undefined && !isPlainObject(props)) return `${at}.props must be an object`
  if (url !== undefined && (typeof url !== 'string' || !/^\/(?!\/)/.test(url))) {
    return `${at}.url must be a path on the page's site, such as /shop/42, got ${JSON.stringify(url)}`
  }
  if (id !== undefined && (typeof id !== 'string' || id === '')) return `${at}.id must be a string`
  if (loading !== undefined && !LOADING.includes(loading as string)) {
    return `${at}.loading must be eager, visible or idle, got ${JSON.stringify(loading)}`
  }
  return undefined
}

/** What is wrong with a config's `ssr.prerender` (undefined: nothing) */
export const prerenderProblem = (prerender: unknown): string | undefined => {
  if (prerender === undefined || typeof prerender === 'boolean') return undefined
  if (!Array.isArray(prerender)) {
    return `ssr.prerender must be true, false or a list of renders ({ name, props?, url? }), got ${JSON.stringify(prerender)}`
  }
  const names = new Set<string>()
  for (const [index, entry] of (prerender as unknown[]).entries()) {
    const problem = entryProblem(entry, `ssr.prerender[${index}]`)
    if (problem) return problem
    // Two names that differ in case alone are one file on macOS and Windows
    const name = (entry as SsrPrerenderEntry).name.toLowerCase()
    if (names.has(name)) return `ssr.prerender names ${JSON.stringify((entry as SsrPrerenderEntry).name)} twice`
    names.add(name)
  }
  return undefined
}

/**
 * The renders `sail build --prerender` makes of an app: its list, one named `default` without props when it has none
 * (`ssr: true`, `prerender: true`), nothing with `prerender: false` or for an app that does not render on the server.
 * Throws on a list `prerenderProblem` refuses
 */
export const prerenderEntries = (config: { ssr?: unknown }): SsrPrerenderEntry[] => {
  const { ssr } = config
  if (ssr === true) return [{ name: PRERENDER_DEFAULT }]
  if (!isPlainObject(ssr)) return []
  const problem = prerenderProblem(ssr.prerender)
  if (problem) throw new TypeError(problem)
  if (ssr.prerender === false) return []
  return Array.isArray(ssr.prerender) ? (ssr.prerender as SsrPrerenderEntry[]) : [{ name: PRERENDER_DEFAULT }]
}
