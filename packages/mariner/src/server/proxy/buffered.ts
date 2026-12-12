import { RENDERED_ATTRIBUTE } from '../../constants/render'
import type { RenderedIsland, RenderIslandsInput, RenderIslandsResult, RenderRequestInfo } from '../render/call'
import { describeError } from '../render/page'
import { attributeOf, createHtmlScanner, type HtmlStartTag, mentionsTag, tagAttribute } from './html'
import {
  applyEdits,
  createPageReader,
  type Edit,
  islandInput,
  type PageIsland,
  removeSsr,
  replaceContent,
  setAttributes,
} from './page'

// A page rendered whole (server rendering, experimental): its `ssr` islands read from its bytes, one call of the render
// service, each answer put in place and the head part before `</head>`. The proxy's buffered pages (`proxy.ts`) and
// the page endpoint (`page-endpoint.ts`: a backend posts its page) run the same steps: `readBufferedPage`,
// `bufferedInput`, then `placeAnswers` (or `dropRenders` when the call failed), then `bufferedBody`. No imports of Node

const NO_ATTRIBUTES: Readonly<Record<string, string>> = {}

/** An answer's attributes without `ssr` (a copy: the rest of an object pattern, no `delete`) */
export const withoutSsr = (attributes: Readonly<Record<string, string>> | undefined) => {
  const { ssr: _ssr, ...rest } = attributes ?? NO_ATTRIBUTES
  return rest
}

/** An island rendered here: `ssr`, not one the page has rendered (`data-mariner-rendered`) or streams (`stream`) */
export const rendersHere = (tag: HtmlStartTag) =>
  tagAttribute(tag, 'ssr') !== undefined &&
  tagAttribute(tag, RENDERED_ATTRIBUTE) === undefined &&
  tagAttribute(tag, 'stream') === undefined

/**
 * The page's embedded cargo of the apps it renders, as the call takes it: `cargo` (each app's value, its script's JSON)
 * and `embedded` (those apps: their head part leaves the script out). A script that is no JSON is left to the browser
 */
export const pageCargo = (scripts: ReadonlyMap<string, string>, apps: Iterable<string>) => {
  if (scripts.size === 0) return {} // no cargo script on the page: the usual one
  const cargo: Record<string, unknown> = {}
  for (const app of new Set(apps)) {
    const text = scripts.get(app)
    if (text === undefined) continue
    try {
      cargo[app] = JSON.parse(text)
    } catch {
      // The app's browser code finds it no JSON either: its server render runs the app's own cargo
    }
  }
  const embedded = Object.keys(cargo)
  return embedded.length ? { cargo, embedded } : {}
}

/** Cache directives by name */
export const directives = (value: string) => {
  const names = new Set<string>()
  for (const one of value.toLowerCase().split(',')) {
    const trimmed = one.trim()
    const eq = trimmed.indexOf('=')
    const name = eq < 0 ? trimmed : trimmed.slice(0, eq)
    if (name) names.add(name)
  }
  return names
}
const strictness = (names: Set<string>) => (names.has('no-store') ? 2 : names.has('no-cache') ? 1 : 0)

/** The stricter of the origin's `Cache-Control` and the render's (`no-store`, `no-cache`), the origin's `private` kept */
export const strictestCache = (origin: string | null, render: string) => {
  const own = directives(origin ?? '')
  if (origin && strictness(own) >= strictness(directives(render))) return origin
  return own.has('private') ? `${render}, private` : render
}

/** The names a `Vary` lacks (none for `*`) */
export const varyAdded = (vary: string | null | undefined, names: readonly string[]) => {
  // The usual page: the origin said none
  if (!vary) return names
  if (vary.trim() === '*') return []
  const have = new Set(vary.split(',').map((one) => one.trim().toLowerCase()))
  return names.filter((name) => !have.has(name.toLowerCase()))
}

/** Adds names to `Vary` that it lacks */
export const addVary = (headers: Headers, names: readonly string[]) => {
  const vary = headers.get('vary')
  const added = varyAdded(vary, names)
  if (added.length) headers.set('vary', vary ? `${vary}, ${added.join(', ')}` : added.join(', '))
}

/** What `Vary` a rendered page needs: the seed's cookie, and with overrides their header (unless it is `no-store`) */
export const VARY_COOKIE = ['Cookie'] as const
export const VARY_OVERRIDES = ['Cookie', 'Mariner-Release'] as const

/** A policy's CSP nonce (the first `'nonce-…'`) */
export const policyNonce = (policy: string | null | undefined) =>
  // Most pages have no policy: no match to try
  policy ? /'nonce-([^']+)'/.exec(policy)?.[1] : undefined

/** A page's islands to render, read from its bytes */
export type BufferedPage = {
  bytes: Uint8Array
  /** Where the head part goes: before `</head>`, else after `<body>`, else before the first island asked for */
  headAt: number
  /** The page's edits so far (an island that could not be asked for: its `ssr` removed) */
  edits: Edit[]
  /** Every island that renders here, in page order */
  islands: PageIsland[]
  /** Those asked for, in page order, with their inputs */
  sent: PageIsland[]
  asked: RenderIslandsInput['islands']
  /** Those that could not be asked for (their props are no JSON object), and why; none: undefined */
  refused?: Map<PageIsland, unknown>
  /** The page's own cargo scripts, by app (their JSON text) */
  cargo: ReadonlyMap<string, string>
}

/**
 * The page's islands that render here (`rendersHere`), each one's input (one that has none loses `ssr`: `refused`);
 * undefined when the page has none: it goes as it came. Throws when the page cannot be read
 */
export const readBufferedPage = (bytes: Uint8Array): BufferedPage | undefined => {
  if (!mentionsTag(bytes, 'mariner-island')) return undefined
  const page = createPageReader()
  const scanner = createHtmlScanner()
  for (const token of scanner.write(bytes)) page.read(token)
  for (const token of scanner.end()) page.read(token)
  const islands = page.islands.filter((island) => rendersHere(island.tag))
  if (islands.length === 0) return undefined

  const edits: Edit[] = []
  const sent: PageIsland[] = []
  const asked: RenderIslandsInput['islands'] = []
  let refused: Map<PageIsland, unknown> | undefined
  for (const island of islands) {
    try {
      asked.push(islandInput(island, page.ids))
      sent.push(island)
    } catch (error) {
      ;(refused ??= new Map()).set(island, error)
      removeSsr(edits, island.tag, bytes)
    }
  }
  return {
    bytes,
    headAt: page.headEnd ?? page.bodyStart ?? sent[0]?.tag.start ?? 0,
    edits,
    islands,
    sent,
    asked,
    ...(refused && { refused }),
    cargo: page.cargo,
  }
}

/** An island's app, as its tag names it */
export const islandApp = (island: PageIsland) => attributeOf(island.tag, 'name')?.trim() ?? ''

/**
 * The call for the page: its islands, the request, the page base, its own cargo scripts of the apps asked for (`cargo`
 * and `embedded`), the CSP nonce
 */
export const bufferedInput = (
  read: BufferedPage,
  request: RenderRequestInfo,
  base?: string,
  nonce?: string,
): RenderIslandsInput => {
  const input: RenderIslandsInput = {
    islands: read.asked,
    request,
    ...(base !== undefined && { base }),
    ...(read.cargo.size > 0 &&
      pageCargo(
        read.cargo,
        read.asked.map((island) => island.app),
      )),
  }
  if (nonce) input.nonce = nonce
  return input
}

/** The islands that could not be asked for, as the log says them: `{app} ({why})` */
export const refusals = (read: BufferedPage) => {
  const failed: string[] = []
  for (const [island, error] of read.refused ?? [])
    failed.push(`${islandApp(island) || 'an island'} (${describeError(error)})`)
  return failed
}

/** The call failed (never for what an app does): every island asked for loses `ssr`, and mounts in the browser */
export const dropRenders = (read: BufferedPage) => {
  for (const island of read.sent) removeSsr(read.edits, island.tag, read.bytes)
}

/**
 * Each answer in place: its attributes, and its HTML where it has some (else `ssr` removed: the app mounts over the
 * fallback). Returns the failures, `{app}: {error}` (a redirect is none)
 */
export const placeAnswers = (read: BufferedPage, result: Pick<RenderIslandsResult, 'islands'>) => {
  const failed: string[] = []
  for (let i = 0; i < read.sent.length; i++) {
    const island = read.sent[i]!
    const answer = result.islands[i]
    const attributes =
      answer?.html === undefined ? withoutSsr(answer?.attributes) : (answer.attributes ?? NO_ATTRIBUTES)
    setAttributes(read.edits, island.tag, attributes, read.bytes)
    if (answer?.html !== undefined) replaceContent(read.edits, island, answer.html)
    if (answer?.error !== undefined && answer.redirect === undefined) failed.push(`${answer.app}: ${answer.error}`)
  }
  return failed
}

/** What a page base a call gives no URL is resolved against: never in an answer */
const NO_URL = 'http://mariner.invalid/'

/**
 * Where an island's redirect sends the visitor of the page at `url`, as a `Location`: a path on the page's own origin
 * (what is in front may have another scheme or host than this server sees), else the target's http(s) URL. Undefined
 * when there is nowhere to go: the page itself (its hash aside: the visitor would come back for ever), or no http(s)
 * URL. `submitted`: the page answers a form (a `POST`), and the page itself is somewhere to go: a `GET` of it
 */
export const redirectLocation = (target: string, url?: string, submitted?: boolean) => {
  const page = new URL(url ?? NO_URL)
  if (!URL.canParse(target, page)) return undefined
  const to = new URL(target, page)
  if (to.protocol !== 'http:' && to.protocol !== 'https:') return undefined
  if (to.origin !== page.origin) return to.href
  if (url !== undefined && !submitted && to.pathname === page.pathname && to.search === page.search) return undefined
  // One slash: `//host/…` in a Location is another host's
  return to.pathname.replace(/^\/+/, '/') + to.search + to.hash
}

/** Where the page is answered to go in place of its HTML, and how: `303` (a `GET` there) after a form, else `302` */
export type PageRedirect = { location: string; status: 302 | 303 }

/**
 * The page's redirect: the first island's, in page order, that has somewhere to go ({@link redirectLocation}); one
 * whose app ran an action for the page's form before any other (nothing in the browser runs the action again), and
 * with `all: false` only such a one
 */
export const pageRedirect = (
  islands: readonly Pick<RenderedIsland, 'redirect' | 'submitted'>[],
  url?: string,
  all = true,
): PageRedirect | undefined => {
  let other: PageRedirect | undefined
  for (const { redirect, submitted } of islands) {
    if (redirect === undefined || !(submitted || (all && !other))) continue
    const location = redirectLocation(redirect, url, submitted)
    if (location === undefined) continue
    if (submitted) return { location, status: 303 }
    other = { location, status: 302 }
  }
  return other
}

/** The page's headers that say what its body is: a redirect has none */
export const BODY_HEADERS = [
  'content-disposition',
  'content-encoding',
  'content-language',
  'content-length',
  'content-type',
  'etag',
  'last-modified',
] as const

/** The page with its edits, and the head part (if any) where it goes */
export const bufferedBody = (read: BufferedPage, head?: string) => {
  if (head) read.edits.push({ start: read.headAt, end: read.headAt, text: head })
  return applyEdits(read.bytes, read.edits)
}
