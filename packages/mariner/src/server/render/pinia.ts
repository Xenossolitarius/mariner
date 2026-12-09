import { PINIA_STATE } from '../../constants/render'
import { jsonLoss, sameValue } from './json'
import type { RenderScope } from './scope'

// Server rendering (experimental): Pinia's state after a page view's renders. A server build gives an `ssr` app's
// `createPinia` a pinia per page view (`navigator/vue-page-view.ts`), which notes itself on the page view's scope; the
// renderers embed what its stores hold for the browser, which hydrates with it, and carry it to the next call of the
// page view. No imports of Node

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const warned = new Set<string>()

/**
 * Each app's Pinia state after a page view's renders: its islands' pinias merged in their order (a later island's store
 * wins), only the stores JSON keeps (another is left out of the page, warned once per store: the browser starts it from
 * its own state), and whether it is not what the page view's context carried. An app no island of which rendered a
 * pinia carries what it carried. `apps`: only those apps'
 */
export const pagePinia = (scope: RenderScope, apps?: readonly string[]) => {
  const page = scope.parent ?? scope
  const result: Record<string, { state: Record<string, unknown>; changed: boolean }> = {}
  const asked = (app: string) => !apps || apps.includes(app)
  for (const [app, carried] of Object.entries(page.state ?? {})) {
    const state = isRecord(carried) ? carried[PINIA_STATE] : undefined
    if (asked(app) && isRecord(state)) result[app] = { state, changed: false }
  }
  for (const [app, pinias] of Object.entries(page.pinias ?? {})) {
    if (!asked(app)) continue
    const merged: Record<string, unknown> = {}
    for (const one of [...pinias].sort((a, b) => a.index - b.index)) Object.assign(merged, one.state())
    const state: Record<string, unknown> = {}
    for (const [id, value] of Object.entries(merged)) {
      const lost = jsonLoss(value)
      if (lost === undefined) state[id] = JSON.parse(JSON.stringify(value) ?? 'null')
      else if (!warned.has(`${app}\0${id}`)) {
        warned.add(`${app}\0${id}`)
        console.warn(
          `[mariner] ${app}'s pinia store "${id}" is left out of the page: JSON does not keep ${lost} (the browser starts the store from its own state)`,
        )
      }
    }
    const carried = result[app]?.state
    if (!carried && !Object.keys(state).length) continue
    result[app] = { state, changed: !sameValue(carried ?? {}, state) }
  }
  return result
}
