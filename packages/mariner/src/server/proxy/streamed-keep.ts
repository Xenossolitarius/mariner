import type { RenderedIsland } from '../render/call'
import type { PageKey } from '../render/service'
import {
  addVary,
  bufferedBody,
  directives,
  placeAnswers,
  readBufferedPage,
  strictestCache,
  VARY_COOKIE,
  VARY_OVERRIDES,
} from './buffered'
import { joinedBytes } from './bytes'
import { keptKey, type KeptPage, type PageCache, type PageDescriptor, siteFreshness, varyNames } from './page-cache'

// A streamed page kept whole (server rendering, experimental): its headers go out before anything rendered, so its own
// answer is always `no-store, private`. What it was made of is gathered as it goes by, and once it ended the page is
// made again from those parts in its buffered form (each island's HTML in place, the head parts before `</head>`) and
// kept by the rules of a buffered page (`page-cache.ts`): the next visitor gets it whole, with no site and no render
// asked. Nothing is rendered twice, and the visitor whose page view it was waits for none of it. No imports of Node

/** A streamed page on its way to the page cache */
export type StreamedKeep = {
  /** The site's next bytes, as they came */
  bytes: (chunk: Uint8Array) => void
  /** An app's call begins: the key its islands are kept under, before its first render */
  asked: (app: string) => void
  /** A call's head: the early one, then its app part's */
  head: (app: string, head: string) => void
  /** An island's answer, by its tag's offset in the page; `id`: the id the proxy gave it */
  answer: (at: number, result: RenderedIsland, id?: string) => void
  /** A call ended: its `Cache-Control` and cookies (a page with a call that never said is not kept) */
  ended: (part: { cacheControl: string; cookies: readonly string[] }) => void
  /** The page ended with every island rendered: kept, unless something rules it out. Never rejects */
  keep: () => Promise<void>
}

/**
 * Gathers a streamed page for the cache; undefined when the site's answer says a shared cache may not keep it
 * ({@link siteFreshness}). `headers`: the answer's for the visitor, copied before the streamed page changes them;
 * `keyOf`: the render service's key of apps for this request; `maxBody`: a longer page is not kept
 */
export const keepStreamed = (options: {
  pages: PageCache
  url: string
  request: Request
  response: Response
  headers: Headers
  base?: string
  maxBody: number
  overrides: boolean
  keyOf: (apps: readonly string[]) => Promise<PageKey | undefined>
  /** A bug in here is logged, never the page's */
  failed: (error: unknown) => void
}): StreamedKeep | undefined => {
  const { pages, request, response } = options
  const freshness = siteFreshness(response.headers)
  if (freshness === undefined) return undefined
  const since = Date.now()
  const headers = new Headers(options.headers)
  /** The site's bytes so far; undefined: the page is not kept */
  let chunks: Uint8Array[] | undefined = []
  let size = 0
  let cacheControl = 'no-cache'
  /** The calls that have not said yet how the page may be cached */
  let open = 0
  const keys = new Map<string, Promise<PageKey | undefined>>()
  const heads = new Map<string, string[]>()
  const answers = new Map<number, RenderedIsland>()
  const drop = () => {
    chunks = undefined
    heads.clear()
    answers.clear()
  }

  const made = async () => {
    if (open > 0) return
    const read = chunks && readBufferedPage(joinedBytes(chunks))
    if (!read || read.refused) return
    const islands: RenderedIsland[] = []
    for (const island of read.sent) {
      const answer = answers.get(island.tag.start)
      if (!answer) return
      islands.push(answer)
    }
    const apps = [...new Set(read.asked.map((island) => island.app))]
    const keyed = await options.keyOf(apps)
    if (!keyed) return
    // Each app's key as before its first render: a release put live meanwhile would be named by a page it did not make
    for (const app of apps) if ((await keys.get(app))?.key !== (await options.keyOf([app]))?.key) return
    if (!islands.every((answer) => (answer.release ?? null) === keyed.releases[answer.app])) return
    const descriptor: PageDescriptor = {
      apps: Object.keys(keyed.releases),
      vary: varyNames(response.headers),
      ...(options.base !== undefined && { base: options.base }),
    }
    const key = keptKey(options.url, descriptor, request.headers, keyed.key)
    // Another page view of this process kept it while this one went out
    if ((pages.get(key)?.at ?? 0) >= since) return
    // What is left of the site's time and the renders': the page took a while to go out
    const maxAge = Math.min(keyed.maxAge, freshness) - (Date.now() - since) / 1000
    if (maxAge <= 0) return

    placeAnswers(read, { islands })
    headers.delete('content-length')
    headers.delete('etag')
    headers.set('cache-control', strictestCache(headers.get('cache-control'), cacheControl))
    addVary(headers, options.overrides ? VARY_OVERRIDES : VARY_COOKIE)
    const page: KeptPage = {
      body: bufferedBody(read, apps.flatMap((app) => heads.get(app) ?? []).join('')),
      status: response.status,
      statusText: response.statusText,
      headers: [...headers],
      at: Date.now(),
    }
    pages.miss()
    pages.set(options.url, descriptor, key, page, maxAge)
  }

  return {
    bytes: (chunk) => {
      if (!chunks) return
      size += chunk.byteLength
      if (size > options.maxBody) drop()
      else chunks.push(chunk)
    },
    asked: (app) => {
      open++
      if (!chunks || keys.has(app)) return
      const key = options.keyOf([app]).catch(() => undefined)
      keys.set(app, key)
      // An app that keeps no renders, a canary, an override: the page is never kept
      void key.then((found) => {
        if (!found) drop()
      })
    },
    head: (app, head) => {
      if (!chunks || !head) return
      const had = heads.get(app)
      if (had) had.push(head)
      else heads.set(app, [head])
    },
    answer: (at, result, id) => {
      if (!chunks) return
      // Its HTML's first part alone (`rest`) is no whole island: an app that keeps its renders never gives it in parts
      if (result.html === undefined || result.error !== undefined || result.redirect !== undefined || result.rest) {
        drop()
      } else answers.set(at, id === undefined ? result : { ...result, attributes: { id, ...result.attributes } })
    },
    ended: (part) => {
      open--
      if (part.cookies.length > 0 || directives(part.cacheControl).has('no-store')) drop()
      else cacheControl = strictestCache(cacheControl, part.cacheControl)
    },
    keep: () => made().catch(options.failed).finally(drop),
  }
}
