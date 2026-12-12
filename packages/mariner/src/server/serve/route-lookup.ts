import { askedUrl, type AppRouteMatch, matchApps } from '../helm/match'
import type { HelmUsage } from '../helm/types'
import { isPageBase } from '../proxy/options'
import { headersOf, type RenderRequestInfo, SEED_PATTERN } from '../render/call'
import { cssLink, modulePreload, renderOrigin } from '../render/page'
import { pageSeedCookie, RELEASE_HEADER } from '../releases/choice'
import { requestChoice } from '../releases/request-choice'
import type { AcceptRelease } from '../releases/signing'
import { chosenReleases, mapEntry } from './chosen'
import { insideDist } from './files'
import type { ServeState } from './state'

// Which app has a page at a URL, for a backend: `GET /{rootBase}/_mariner/route` and the renderer's `matchRoutes`. The
// answer is of the releases the visitor runs, so it names the module the page will load. No Node

/** What a route lookup takes besides the URL */
export type MatchRoutesOptions = {
  /** The page base the apps' routes are under (`window.__MARINER__.helm.base`); default none */
  base?: string
  /** The visitor's request: its `headers` (`cookie`, `mariner-release`, `x-forwarded-proto`) choose the releases */
  request?: RenderRequestInfo
  /** A canary seed the backend drew for a visitor without one (the render call's `seed`: one per page view) */
  seed?: string
  /** The page's CSP nonce: on the `head`'s tags */
  nonce?: string
  /** The origin the browser loads the apps from (`https://cdn.example.com`); default the renderer's, else none */
  origin?: string
}

/** An app with a page at the URL */
export type MatchedRoute = AppRouteMatch & {
  /** The release the visitor runs (absent: the dir has no release records, or `sail dev`) */
  release?: string
  /** That release's module: the island's `src`, and what `head` preloads */
  src: string
}

/** What a route lookup answers */
export type MatchedRoutes = {
  /** The apps whose routes match, most specific first, each with its most specific route */
  matches: MatchedRoute[]
  /**
   * The apps part of whose routes the build could not read (registered at run time, TanStack Router's). With no match
   * and nothing here, no app has a page at the URL: a 404
   */
  unread: string[]
  /** For the page's `<head>`: the matching apps' stylesheets and their modules preloaded */
  head: string
  /** `Set-Cookie` values for the page's response: the canary seed drawn for the visitor (`Path=/`) */
  cookies: string[]
}

/** The options as a lookup takes them; a `TypeError` names what is wrong */
const checkedOptions = ({ base = '', seed, nonce = '', origin }: MatchRoutesOptions) => {
  if (typeof base !== 'string' || !isPageBase(base))
    throw new TypeError("base: a path starting with / (no query or hash), or ''")
  if (seed !== undefined && !(typeof seed === 'string' && SEED_PATTERN.test(seed)))
    throw new TypeError('seed: 1 to 64 characters of A-Z, a-z, 0-9, - and _')
  if (typeof nonce !== 'string') throw new TypeError('nonce: a string')
  return { base, nonce, seed, origin: renderOrigin(origin) }
}

/** An app a lookup asks about: what it declares, and what the page loads of it */
export type LookupApp = { name: string; helm?: HelmUsage; release?: string; src: string; css?: string[] }

/**
 * The answer about a URL over these apps (the URLs of `src` and `css` relative to the server's root: the options'
 * origin goes before them); no cookies. Throws a `TypeError` for a URL or an option it cannot take
 */
export const lookupRoutes = (apps: LookupApp[], url: string | URL, options: MatchRoutesOptions): MatchedRoutes => {
  const { base, nonce, origin } = checkedOptions(options)
  const byName = new Map(apps.map((app) => [app.name, app]))
  const { matches, unread } = matchApps(apps, askedUrl(url), base)
  const head: string[] = []
  const matched = matches.map((match): MatchedRoute => {
    const { release, src, css = [] } = byName.get(match.app)!
    for (const file of css) head.push(cssLink(match.app, `${origin}${file}`, nonce))
    head.push(modulePreload(`${origin}${src}`, nonce))
    return { ...match, ...(release !== undefined && { release }), src: `${origin}${src}` }
  })
  return { matches: matched, unread, head: head.join('\n'), cookies: [] }
}

/**
 * The answer about a URL for a visitor of a built dist dir: each app's release chosen as `sail serve` chooses it (an
 * override, a canary by the seed, else the live one), its routes, module and stylesheets that release's
 */
export const matchDistRoutes = (
  current: ServeState,
  url: string | URL,
  options: MatchRoutesOptions,
  { root, overrides, accept }: { root: string; overrides: boolean; accept: AcceptRelease },
): MatchedRoutes => {
  const headers = headersOf(options.request)
  const { seed } = checkedOptions(options)
  const requested = requestChoice({
    cookie: headers.get('cookie'),
    header: headers.get(RELEASE_HEADER),
    ...(seed !== undefined && { drawnSeed: seed }),
    overrides,
    accept,
  })
  const { chosen, inline } = chosenReleases(current, requested)
  const apps: LookupApp[] = []
  for (const [name, served] of current.apps) {
    const record = chosen.get(name)
    // A dir without release records (`--no-release`): the live build; an app with records and none live has no page
    const manifest = record?.manifest ?? (served.records.size === 0 ? served.manifest : null)
    if (!manifest) continue
    const css = (manifest.ssr?.css ?? []).map((file) => insideDist(name, file)).filter((file) => file !== null)
    const entry = record ? mapEntry(name, record, inline).entry : manifest.entry
    apps.push({
      name,
      ...(manifest.helm && { helm: manifest.helm }),
      ...(record && { release: record.id }),
      src: `${root}/${name}/${entry}`,
      css: css.map((file) => `${root}/${file}`),
    })
  }
  const answer = lookupRoutes(apps, url, options)
  if (!requested.drewSeed()) return answer
  const secure = headers.get('x-forwarded-proto') === 'https' || askedUrl(url).protocol === 'https:'
  return { ...answer, cookies: [pageSeedCookie(requested.seed()!, secure)] }
}

/**
 * `GET {root}/_mariner/route?url=/shop/42`'s answer as its body: the query's `url`, `base`, `seed`, `nonce` and
 * `origin` given to `lookup`; a bad one a 400 saying which
 */
export const routeAnswer = async (
  query: URLSearchParams,
  lookup: (url: string, options: MatchRoutesOptions) => MatchedRoutes | Promise<MatchedRoutes>,
): Promise<{ status: number; body: string }> => {
  try {
    const options: MatchRoutesOptions = {}
    for (const name of ['base', 'seed', 'nonce', 'origin'] as const) {
      const value = query.get(name)
      if (value !== null) options[name] = value
    }
    const url = query.get('url')
    if (url === null) throw new TypeError('url: the path to look up, as in ?url=/shop/42')
    return { status: 200, body: JSON.stringify(await lookup(url, options)) }
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    return { status: 400, body: JSON.stringify({ error: error.message }) }
  }
}
