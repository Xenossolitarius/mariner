// What the adapters (`mariner-fe/navigator/vue`, `/react`) share: the app's name, its instance number,
// `mariner:error` and the performance measures. The island runtime has its own copy of the few lines it
// needs: it imports nothing
import type { MarinerPage, MountErrorDetail } from './types'

/**
 * The app a mount is of when the page says: the adapter's `name`, else the `<mariner-island>` it mounts in. Noted on
 * the element (`Symbol.for('mariner.app')`): Helm attributes a plain link inside it to that app
 */
export const knownAppName = (name: string | undefined, element: Element): string | null =>
  ((element as Element & Record<symbol, string | null>)[Symbol.for('mariner.app')] =
    name || element.closest('mariner-island')?.getAttribute('name') || null)

/** The app a mount is of, for errors and measures: {@link knownAppName}, else `navigator` */
export const appName = (name: string | undefined, element: Element) => knownAppName(name, element) ?? 'navigator'

const instances = new Map<string, number>()

/** The number of a new mount of `app` on this page: 1, 2, … */
export const nextInstance = (app: string) => {
  const instance = (instances.get(app) ?? 0) + 1
  instances.set(app, instance)
  return instance
}

/** The release `app` runs, when the page's import map says (`window.__MARINER__.releases`, {@link MarinerPage}) */
export const releaseOf = (app: string): string | undefined =>
  (globalThis as { __MARINER__?: MarinerPage }).__MARINER__?.releases?.[app]

/**
 * Dispatches `mariner:error` on the mount target (it bubbles: a page listens on `document`), with the app's
 * release when the page knows it
 */
export const reportError = (element: Element, detail: MountErrorDetail) => {
  const release = releaseOf(detail.app)
  element.dispatchEvent(
    new CustomEvent<MountErrorDetail>('mariner:error', {
      bubbles: true,
      detail: release ? { ...detail, release } : detail,
    }),
  )
}

/** `performance.now()`, or 0 without `performance` */
export const now = () => (typeof performance === 'undefined' ? 0 : performance.now())

/**
 * Measures `mariner:{app}:{phase}` from `start` until now, with `{ app, instance }` as its detail, the `id` of
 * the element the app mounts in when it has one (an island's: the preview panel finds its instance by it), and
 * the app's `release` when the page knows it (DevTools' Performance panel shows it under Timings; a
 * `PerformanceObserver` of `measure` entries gets it). Never throws: without `performance` (or `measure`
 * options, in an old browser) it does nothing
 */
export const measure = (app: string, phase: string, start: number, instance: number, element: Element) => {
  try {
    const release = releaseOf(app)
    performance.measure(`mariner:${app}:${phase}`, {
      start,
      detail: { app, instance, ...(element.id && { id: element.id }), ...(release && { release }) },
    })
  } catch {
    // No performance timeline here: a measure is never worth an error
  }
}
