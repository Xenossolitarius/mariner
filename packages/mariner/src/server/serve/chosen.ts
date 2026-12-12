import { FILES } from '../../constants'
import { OVERRIDE_PARAMETER } from '../import-map/scripts'
import { parseReleaseList, RELEASE_COOKIE, type ReleaseChoice, SEED_COOKIE } from '../releases/choice'
import type { RequestChoice } from '../releases/request-choice'
import type { ReleaseRecord } from '../releases/types'
import type { ServedApp, ServeState } from './state'

// The releases a request runs, of every app at once: what its import map, its release choice and a route lookup name.
// No Node

const NAVIGATOR_JS = `${FILES.navigator}.js`

/** A canary of the app is on: who gets which release depends on the seed */
export const canaryOn = (served: ServedApp | undefined): boolean =>
  !!served?.canary && served.canary.release !== served.live && served.records.has(served.canary.release)

/**
 * The URL an import map names an inline cargo release by (relative to its app's dir): `navigator.js`, with the
 * choice the map made (the override as the request gave it, signed ones signed, or the canary seed), so a
 * module request of another origin, which sends no cookie, gets the same release
 */
const inlineEntry = (requested: RequestChoice, served: ServedApp, app: string, choice: ReleaseChoice) => {
  const { header, headerText, cookies } = requested
  if (choice.why === 'override') {
    const asGiven = (text: string | undefined) => parseReleaseList(text, (_app, value) => value).get(app)
    const value = header?.get(app) === choice.id ? asGiven(headerText) : asGiven(cookies[RELEASE_COOKIE])
    if (value !== undefined) return `${NAVIGATOR_JS}?${OVERRIDE_PARAMETER}=${encodeURIComponent(`${app}@${value}`)}`
  }
  const seed = requested.seed()
  return served.canary && seed !== undefined ? `${NAVIGATOR_JS}?${SEED_COOKIE}=${seed}` : NAVIGATOR_JS
}

/** The releases a request runs: app → its record */
export type ChosenReleases = {
  chosen: Map<string, ReleaseRecord>
  /** App → why that one */
  why: Map<string, ReleaseChoice['why']>
  /** The URLs an inline cargo release goes by (app → `navigator.js` with the choice in its query) */
  inline: Record<string, string>
}

/** The release the request runs of every app (an app without release records has none) */
export const chosenReleases = (current: ServeState, requested: RequestChoice): ChosenReleases => {
  const chosen = new Map<string, ReleaseRecord>()
  const why = new Map<string, ReleaseChoice['why']>()
  const inline: Record<string, string> = {}
  for (const [app, served] of current.apps) {
    const choice = requested.choose(app, served)
    const record = served.records.get(choice?.id ?? '')
    if (!choice || !record) continue
    chosen.set(app, record)
    why.set(app, choice.why)
    if (record.manifest.cargo === 'inline') inline[app] = inlineEntry(requested, served, app, choice)
  }
  return { chosen, why, inline }
}

/**
 * The entry an import map names a release by: its hashed entry, with its integrity; an inline cargo release
 * (`inline`: app → its URL in the map, relative to the app's dir): `navigator.js`, without, as the handler
 * answers it per request
 */
export const mapEntry = (app: string, record: ReleaseRecord, inline: Record<string, string>) =>
  inline[app] !== undefined
    ? { entry: inline[app] }
    : { entry: record.manifest.entry, integrity: record.manifest.integrity[record.manifest.entry] }
