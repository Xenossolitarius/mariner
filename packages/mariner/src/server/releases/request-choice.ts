import {
  chooseRelease,
  marinerCookies,
  newSeed,
  parseReleaseList,
  RELEASE_COOKIE,
  type ReleaseChoice,
  SEED_COOKIE,
} from './choice'
import type { AcceptRelease } from './signing'
import type { CanaryConfig } from './types'

// The release a request runs of each app, as `sail serve` chooses it and the render service does for a page view:
// one implementation for both. No imports of Node (the serve handler runs at the edge too)

/** What a request says about the releases it runs */
export type RequestChoiceInput = {
  /** Its `Cookie` header (the seed cookie, the override cookie) */
  cookie: string | undefined
  /** Its `Mariner-Release` header */
  header: string | undefined
  /** Releases its URL names (`navigator.js?mariner=app1@pr-123`): over the header's. Read only with overrides on */
  named?: string
  /** A canary seed its URL carries (`navigator.js?mariner_seed=`), taken when it has no seed cookie */
  urlSeed?: string
  /**
   * A seed drawn for it already (the render call's `seed`: the backend's, one per page view): what a canary takes in
   * place of a new one when the request has none. A canary that takes it draws it, as far as the cookie goes
   */
  drawnSeed?: string
  /** Overrides on (`--overrides`): the header, the cookie and `named` pick releases; off, nothing a request says does */
  overrides: boolean
  /** How an override's value is read (plain ids, or only values signed with the override secret) */
  accept: AcceptRelease
}

/** An app's releases, as the choice reads them */
export type ChoosableApp = {
  live: string | null
  records: { has: (id: string) => boolean }
  canary: CanaryConfig | null
}

export type RequestChoice = {
  /** The request's Mariner cookies (the seed, the overrides), by name */
  cookies: Record<string, string | undefined>
  /** The releases the request names in its header (with `named` over it); null with overrides off */
  header: Map<string, string> | null
  /** Its `Mariner-Release` header as it came */
  headerText: string | undefined
  /** The releases its override cookie names; null with overrides off */
  cookie: Map<string, string> | null
  /** The release the request runs of an app: an override it names, a canary, the live one. Null: none to give */
  choose: (app: string, served: ChoosableApp | undefined) => ReleaseChoice | null
  /** The canary seed: the request's, else one a canary drew for it (undefined: neither) */
  seed: () => string | undefined
  /** The request came with a seed (its cookie, or its URL's) */
  hadSeed: boolean
  /** A canary drew a seed for this request: the browser keeps it (a cookie), so it stays on its side */
  drewSeed: () => boolean
}

/**
 * The release choice of one request (one page view, for the render service): the overrides it names (header, then
 * cookie, read with `accept`), its canary seed (drawn once, when a canary first needs one). Every app it is asked
 * about is chosen with the same seed
 */
export const requestChoice = (input: RequestChoiceInput): RequestChoice => {
  const cookies = marinerCookies(input.cookie)
  const named = input.overrides && input.named ? parseReleaseList(input.named, input.accept) : null
  const asked = input.overrides ? parseReleaseList(input.header, input.accept) : null
  const header = named?.size ? new Map([...(asked ?? []), ...named]) : asked
  const cookie = input.overrides ? parseReleaseList(cookies[RELEASE_COOKIE], input.accept) : null
  let seed = cookies[SEED_COOKIE] ?? input.urlSeed
  const hadSeed = seed !== undefined
  const drawSeed = () => (seed ??= input.drawnSeed ?? newSeed())
  return {
    cookies,
    header,
    headerText: input.header,
    cookie,
    choose: (app, served) => {
      if (!served) return null
      return chooseRelease({
        app,
        live: served.live,
        has: (id) => served.records.has(id),
        canary: served.canary,
        header,
        cookie,
        seed: drawSeed,
      })
    },
    seed: () => seed,
    hadSeed,
    drewSeed: () => !hadSeed && seed !== undefined,
  }
}
