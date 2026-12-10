import { importSpecifiers, loadParser } from '../../src/server/link/specifiers'
import { RENDER_SECRET, ROOT } from './config'
import type { View, ViewPart } from './k6'
import { fetchOnce, type LoadRequest } from './load'
import { HEAVY, THREE } from './pages.mjs'

// What a page view asks Mariner for, in each mode, on the light page (the playground's three apps) and the heavy one
// (ledger and roster at HEAVY_ROWS, about 25 ms of render):
//
// - client cold / warm: the islands mount in the browser, nothing rendered. Cold: the island runtime, the names-only
//   map, each app's navigator.js (logbook's filled per request) and every module they import, each runtime app's
//   cargo-data.js. Warm: the immutable files cached, the no-cache ones revalidated (304), the per-request ones again;
// - rendered cold / warm: the render call a backend makes (POST /_mariner/render), and the browser's requests for the
//   page it wrote (the pinned navigators, the stylesheets, their modules; no cargo request: the page embeds it);
// - the render call alone;
// - the proxy, buffered, in order and in any order: the page through Mariner, then the warm requests of its scripts.
//
// The files are found by fetching each once and reading the modules' imports (`importSpecifiers`), and classed by their
// `Cache-Control`. A view's requests are sent together (bench/k6/views.js): the servers' work for a view, not a
// browser's waterfall; a streamed view's first byte is the page's

export const MODES = [
  'client-cold',
  'client-warm',
  'rendered-cold',
  'rendered-warm',
  'render',
  'proxy-buffered',
  'proxy-in-order',
  'proxy-any-order',
] as const
export type Mode = (typeof MODES)[number]
export const PAGE_NAMES = ['light', 'heavy'] as const
export type Page = (typeof PAGE_NAMES)[number]
export type Order = 'buffered' | 'in-order' | 'any-order'

export const PAGES: Record<Page, { islands: typeof THREE; path: string; apps: string[] }> = {
  light: { islands: THREE, path: '/three', apps: ['tides', 'logbook', 'buoy'] },
  heavy: { islands: HEAVY, path: '/heavy', apps: ['ledger', 'roster'] },
}
export const ORDER: Partial<Record<Mode, Order>> = {
  'proxy-buffered': 'buffered',
  'proxy-in-order': 'in-order',
  'proxy-any-order': 'any-order',
}
export const STREAMED = new Set<Mode>(['proxy-in-order', 'proxy-any-order'])

/** Each rendered island's status line */
export const marks = (apps: readonly string[]) => apps.map((app) => `${app}-status`)
/** The island runtime, under Mariner's root: a file the server answers itself */
export const RUNTIME_PATH = `${ROOT}/mariner-island.js`
const IMPORT_MAP = `${ROOT}/importmap.js`

export const renderCall = (islands: typeof THREE): ViewPart & LoadRequest => ({
  method: 'POST',
  path: `${ROOT}/_mariner/render`,
  headers: { 'content-type': 'application/json', authorization: `Bearer ${RENDER_SECRET}` },
  body: JSON.stringify({
    islands: islands.map(({ app, id, props }) => ({ app, id, props })),
    request: { url: 'http://localhost/bench', headers: { 'accept-language': 'en' } },
  }),
})

/** The site's page (`order`: how Mariner streams it) as the proxy gets it: every island rendered, the page ended */
export const pageRequest = (page: Page, order: Order): ViewPart => {
  const { path, apps } = PAGES[page]
  return { path: order === 'buffered' ? path : `${path}/${order}`, expect: [...marks(apps), '</html>'] }
}

type Cache = 'immutable' | 'revalidate' | 'per-request'
type Asset = { path: string; bytes: number; cache: Cache; etag?: string }
export type Views = {
  /** What a page of client-only islands asks Mariner for */
  client: Asset[]
  /** What a page the render call (or the proxy) wrote asks for: no cargo */
  rendered: Asset[]
  /** The render call's answer, bytes */
  renderBytes: number
  /** The page through the proxy, bytes */
  pageBytes: Record<Order, number>
}

const cacheOf = (control: string | undefined, etag: string | undefined): Cache =>
  control?.includes('immutable') ? 'immutable' : control?.includes('no-store') || !etag ? 'per-request' : 'revalidate'

/** Every file the browser asks for from `roots`, following the modules' imports under Mariner's root */
const crawl = async (port: number, roots: string[], skip: (path: string) => boolean = () => false) => {
  const parser = await loadParser()
  const assets: Asset[] = []
  const queue = [...roots]
  const seen = new Set(queue)
  while (queue.length) {
    const at = queue.shift()!
    const answer = await fetchOnce(port, { path: at })
    if (answer.status !== 200) throw new Error(`${at}: status ${answer.status}`)
    const header = (name: string) => [answer.headers[name]].flat()[0]
    const etag = header('etag')
    assets.push({
      path: at,
      bytes: Buffer.byteLength(answer.body),
      cache: cacheOf(header('cache-control'), etag),
      etag,
    })
    const file = at.split('?')[0]!
    // The names-only map is a classic script: it imports nothing
    if (!file.endsWith('.js') || at === IMPORT_MAP) continue
    for (const { value } of importSpecifiers(parser, file, answer.body)) {
      if (!/^(\.|\/|https?:)/.test(value)) continue
      const url = new URL(value, `http://localhost${at}`)
      const next = `${url.pathname}${url.search}`
      if (url.hostname !== 'localhost' || !url.pathname.startsWith(`${ROOT}/`) || seen.has(next) || skip(next)) continue
      seen.add(next)
      queue.push(next)
    }
  }
  return assets
}

/** The islands' pinned `src`s and the stylesheets a rendered page's HTML (or a render call's head) names */
const pinned = (html: string, sources: string[]) => {
  const local = (href: string) => {
    const url = new URL(href.replace(/&amp;/g, '&'), 'http://localhost')
    return `${url.pathname}${url.search}`
  }
  const stylesheets = [...html.matchAll(/<link\b[^>]*>/g)]
    .map(([tag]) => tag)
    .filter((tag) => /rel="stylesheet"/.test(tag))
    .map((tag) => local(/href="([^"]+)"/.exec(tag)![1]!))
  return [...new Set([...sources.map(local), ...stylesheets])]
}

/**
 * A page's views on the server at `port` (its files, their caching, the bytes), checked: every island rendered. A
 * server without the render endpoint (the Nitro module's proxy) gives the rendered page's files from the proxied page
 */
export const viewsOf = async (port: number, page: Page): Promise<Views> => {
  const { islands } = PAGES[page]
  const apps = [...new Set(islands.map((island) => island.app))]
  const client = await crawl(port, [IMPORT_MAP, RUNTIME_PATH, ...apps.map((app) => `${ROOT}/${app}/navigator.js`)])
  const pageBytes = {} as Record<Order, number>
  let buffered = ''
  for (const order of ['buffered', 'in-order', 'any-order'] as const) {
    const pageAnswer = await fetchOnce(port, pageRequest(page, order))
    const missing = pageRequest(page, order).expect!.filter((mark) => !pageAnswer.body.includes(mark))
    if (pageAnswer.status !== 200 || missing.length)
      throw new Error(`${PAGES[page].path} (${order}): ${pageAnswer.status}, no ${missing.join(', ')}`)
    pageBytes[order] = Buffer.byteLength(pageAnswer.body)
    if (order === 'buffered') buffered = pageAnswer.body
  }
  const answer = await fetchOnce(port, renderCall(islands))
  let files: string[]
  let renderBytes = 0
  if (answer.status === 404) {
    const sources = [...buffered.matchAll(/<mariner-island\b[^>]*\ssrc="([^"]+)"/g)].map((match) => match[1]!)
    if (sources.length !== islands.length) throw new Error(`${PAGES[page].path}: ${sources.length} islands with a src`)
    files = pinned(buffered, sources)
  } else {
    if (answer.status !== 200) throw new Error(`the render call: status ${answer.status}: ${answer.body.slice(0, 200)}`)
    const result = JSON.parse(answer.body) as {
      islands: Array<{ app: string; html?: string; attributes: Record<string, string>; error?: string }>
      head: string
    }
    const failed = result.islands.find((island) => !island.html)
    if (failed) throw new Error(`the render call: ${failed.app} not rendered (${failed.error})`)
    files = pinned(
      result.head,
      result.islands.map((island) => island.attributes.src!),
    )
    renderBytes = Buffer.byteLength(answer.body)
  }
  const rendered = await crawl(port, [IMPORT_MAP, RUNTIME_PATH, ...files], (path) => path.endsWith('/cargo-data.js'))
  return { client, rendered, renderBytes, pageBytes }
}

const cold = (assets: Asset[]): ViewPart[] => assets.map(({ path }) => ({ path }))
const warm = (assets: Asset[]): ViewPart[] =>
  assets
    .filter((asset) => asset.cache !== 'immutable')
    .map(({ path, cache, etag }) =>
      cache === 'revalidate' ? { path, headers: { 'if-none-match': etag! }, status: 304 } : { path },
    )

/** A mode's view on a page */
export const viewOf = (mode: Mode, page: Page, views: Views): View => {
  const call: ViewPart = { ...renderCall(PAGES[page].islands), expect: marks(PAGES[page].apps) }
  switch (mode) {
    case 'client-cold':
      return { parts: cold(views.client) }
    case 'client-warm':
      return { parts: warm(views.client) }
    case 'rendered-cold':
      return { parts: [call, ...cold(views.rendered)] }
    case 'rendered-warm':
      return { parts: [call, ...warm(views.rendered)] }
    case 'render':
      return { parts: [call] }
    default:
      return { parts: [pageRequest(page, ORDER[mode]!), ...warm(views.rendered)], ttfb: STREAMED.has(mode) }
  }
}

/** What the browser (or the backend, for the render call) receives in a view, bytes */
export const bytesOf = (mode: Mode, views: Views) => {
  const all = (assets: Asset[]) => assets.reduce((sum, asset) => sum + asset.bytes, 0)
  const again = (assets: Asset[]) => all(assets.filter((asset) => asset.cache === 'per-request'))
  if (mode === 'client-cold') return all(views.client)
  if (mode === 'client-warm') return again(views.client)
  if (mode === 'rendered-cold') return views.renderBytes + all(views.rendered)
  if (mode === 'rendered-warm') return views.renderBytes + again(views.rendered)
  if (mode === 'render') return views.renderBytes
  return views.pageBytes[ORDER[mode]!] + again(views.rendered)
}

/** What each view holds, one line: its requests and how they are cached */
export const viewsLine = (page: Page, of: Views) => {
  const count = (assets: Asset[], cache: Cache) => assets.filter((asset) => asset.cache === cache).length
  const line = (assets: Asset[]) =>
    `${assets.length} requests (${count(assets, 'immutable')} immutable, ${count(assets, 'revalidate')} revalidated, ` +
    `${count(assets, 'per-request')} per request)`
  return `${page} page: client ${line(of.client)}; rendered ${line(of.rendered)}`
}
