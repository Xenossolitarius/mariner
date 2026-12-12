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

/** What is wrong with a list of renders (undefined: nothing); `at`: what gave it, for the message */
const listProblem = (list: unknown[], at: string): string | undefined => {
  const names = new Set<string>()
  for (const [index, entry] of list.entries()) {
    const problem = entryProblem(entry, `${at}[${index}]`)
    if (problem) return problem
    // Two names that differ in case alone are one file on macOS and Windows
    const name = (entry as SsrPrerenderEntry).name.toLowerCase()
    if (names.has(name)) return `${at} names ${JSON.stringify((entry as SsrPrerenderEntry).name)} twice`
    names.add(name)
  }
  return undefined
}

/**
 * What is wrong with a config's `ssr.prerender` (undefined: nothing). A function is not called: its list is checked when
 * it gives one (`prerenderEntries`)
 */
export const prerenderProblem = (prerender: unknown): string | undefined => {
  if (prerender === undefined || typeof prerender === 'boolean' || typeof prerender === 'function') return undefined
  return Array.isArray(prerender)
    ? listProblem(prerender as unknown[], 'ssr.prerender')
    : `ssr.prerender must be true, false, a list of renders ({ name, props?, url? }) or a function that gives one, got ${JSON.stringify(prerender)}`
}

/**
 * The renders `sail build --prerender` makes of an app: its list, or what its function gives (called here), one named
 * `default` without props when it has neither (`ssr: true`, `prerender: true`). Undefined: none, with `prerender: false`
 * or for an app that does not render on the server. Rejects with what is wrong with the list, or why the function failed
 */
export const prerenderEntries = async (config: { ssr?: unknown }): Promise<SsrPrerenderEntry[] | undefined> => {
  const { ssr } = config
  if (ssr === true) return [{ name: PRERENDER_DEFAULT }]
  if (!isPlainObject(ssr)) return undefined
  const { prerender } = ssr
  const problem = prerenderProblem(prerender)
  if (problem) throw new TypeError(problem)
  if (prerender === false) return undefined
  if (Array.isArray(prerender)) return prerender as SsrPrerenderEntry[]
  if (typeof prerender !== 'function') return [{ name: PRERENDER_DEFAULT }]
  let given: unknown
  try {
    given = await (prerender as () => unknown)()
  } catch (error) {
    // A refused connection is an AggregateError without a message of its own
    const { message, errors } = error as { message?: string; errors?: { message?: string }[] }
    throw new Error(`ssr.prerender() failed: ${message || errors?.[0]?.message || String(error)}`, { cause: error })
  }
  const wrong = Array.isArray(given)
    ? listProblem(given as unknown[], 'ssr.prerender()')
    : `ssr.prerender() must give a list of renders ({ name, props?, url? }), got ${JSON.stringify(given)}`
  if (wrong) throw new TypeError(wrong)
  return given as SsrPrerenderEntry[]
}
