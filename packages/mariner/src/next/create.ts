import type http from 'node:http'
import { headers as requestHeaders } from 'next/headers.js'
import type { ReactElement } from 'react'
import type { IslandTagOptions } from '../navigator/island-tag'
import { isPageBase } from '../server/proxy/options'
import type { RenderIslandInput } from '../server/render/call'
import {
  createHttpRenderer,
  type HttpRenderOptions,
  httpRenderSettings,
  nodeOnlyRenderer,
  rootBaseOfUrl,
  type SocketFetch,
} from '../server/render/http-renderer'
import { embeddedCargo } from '../server/render/page'
import {
  createPageView,
  createPageViewCalls,
  nonceOf,
  type PageView,
  plainHeaders,
  seedOf,
} from '../server/render/page-view'
import type { MarinerRenderer, MarinerRendererOptions } from '../server/render/renderer'
import { urlBase } from '../server/utils/url'
import { clientView, islandElements, type IslandView, runtimeElement } from './elements'
import { headTags } from './head'
import { URL_HEADER } from './proxy-headers'

// `mariner-fe/next` (server rendering, experimental): Mariner's islands in a Next.js app, the code its two entries
// share (`index.ts` in Node's runtime, `edge.ts` in the edge runtime: the package's `edge-light` condition). The App
// Router: `MarinerIsland`, an async Server Component, and `MarinerRuntime`, the island runtime's script; the Pages
// Router: `pageIslands` in `getServerSideProps`, whose JSON-safe answer the components of `mariner-fe/next/pages`
// write. Two ways to render, by the options: `dist` in Next's own process (`createMarinerRenderer` over a `sail build`
// dir, which the entry loads on first use; Node's runtime only, and Next must leave the package to Node:
// `serverExternalPackages: ['mariner-fe']`), else `url` (`MARINER_RENDER_URL`) over HTTP, a Mariner server's render
// endpoint called with `fetch` (no renderer, no `node:` module, no dir: either runtime). Server only: it imports
// `next/headers.js` by its file
//
// One page view per request: the islands of one request share its seed (the visitor's `mariner_seed` cookie, else one
// drawn for the request, which `marinerProxy` in `proxy.ts` makes the visitor's), and each app's islands are calls
// chained by their `context` (its release and cargo chosen once, its head part written once): the islands of an app
// that React renders in one pass are one call, an island React meets later (a Suspense boundary, a nested component)
// a call carrying the earlier ones' context. Apps never wait for each other. Never takes the page down: an island its
// render failed holds its fallback and mounts in the browser

export type { HeadTag } from './head'
export type { IslandView } from './elements'

/**
 * What renders the islands: `createMarinerRenderer`'s (`dist`), a render endpoint's over HTTP (`url`), or one of your
 * own
 */
export type NextRenderer = Pick<MarinerRenderer, 'renderIslands'>

/**
 * In process: `createMarinerRenderer`'s options (`dist`, …). Over HTTP: `url`, `secret`, `timeout`, `forwardHeaders`,
 * `socket`, `socketBuffer` (each defaulting to its `MARINER_RENDER_*` variable). Not both: `dist` and `url` together are refused
 */
export type MarinerNextOptions = MarinerRendererOptions &
  HttpRenderOptions & {
    /** The renderer to use in place of one made from the options */
    renderer?: NextRenderer
    /** The pages' Helm base (`/shop`): the apps' routes match the page's path under it. An island's `base` wins */
    base?: string
  }

/** An island's props in a Server Component (or `pageIslands`'s islands) */
export type MarinerIslandProps<Name extends string = string> = Omit<IslandTagOptions<Name>, 'name' | 'src'> & {
  /** The app */
  name: Name
  /** The island element's `class` */
  className?: string
  /** `false`: a client-only island (no render on the server; it mounts in the browser) */
  ssr?: boolean
  /**
   * The app's cargo for the page view, from your code (its `useCargo()` on the server and in the browser; no run of its
   * `cargo.mjs`): an app whose cargo is the page view's (`runtime`, `inline`, `page`). Give it on one of its islands
   */
  cargo?: unknown
  /** The page's Helm base for this island's app (default: the option) */
  base?: string
}

/** What `pageIslands` gives a Pages Router page (JSON-safe, for its props) */
export type MarinerPageData = {
  /** The island runtime's URL */
  runtime: string
  /** The page's CSP nonce (the request's `Content-Security-Policy`, else `x-nonce`) */
  nonce?: string
  /** The islands, in the order asked (each app's head part before its first) */
  islands: IslandView[]
}

/** What `getServerSideProps` gets as its context (the parts `pageIslands` reads) */
export type PageContextLike = {
  req: http.IncomingMessage
  res: http.ServerResponse
  /** The page's path and query as the visitor asked for it (not `/_next/data/…`) */
  resolvedUrl?: string
}

export type MarinerNext = {
  /**
   * An island (an async Server Component): `<MarinerIsland name="catalog" props={{ category }} />`. Rendered on the
   * server with the request's page view; its stylesheet hoisted into `<head>`. Wrap it in `<Suspense>` to stream the
   * page around it
   */
  MarinerIsland: <Name extends string>(props: MarinerIslandProps<Name>) => Promise<ReactElement[]>
  /** The island runtime's script, for the root layout (`<MarinerRuntime />`; hoisted into `<head>`) */
  MarinerRuntime: (props?: { nonce?: string }) => Promise<ReactElement>
  /**
   * The Pages Router: the islands rendered in one call for `getServerSideProps` (the seed cookie set on `res` when a
   * canary drew one); write them with `mariner-fe/next/pages`
   */
  pageIslands: (
    context: PageContextLike,
    islands: readonly MarinerIslandProps[],
    options?: { base?: string },
  ) => Promise<MarinerPageData>
  /** The renderer it renders with */
  renderer: NextRenderer
  /** Forgets what the renderer it made imported and kept (in process; none: the one given stays as it is) */
  close: () => void
}

/** The page's URL: the one `marinerProxy` noted, else the host's root (the path is not known to a Server Component) */
const pageUrl = (headers: Record<string, string>, path?: string) => {
  const noted = headers[URL_HEADER]
  if (noted && path === undefined) return noted
  const protocol = headers['x-forwarded-proto']?.split(',')[0]?.trim() || 'http'
  return `${protocol}://${headers['x-forwarded-host'] ?? headers.host ?? 'localhost'}${path ?? '/'}`
}

const checkName = (name: unknown) => {
  if (typeof name !== 'string' || !name) throw new TypeError('[mariner] next: an island needs its app as name')
}

/** One renderer per options in a process: a module Next evaluates again (dev, a route's chunk) makes no second one */
const RENDERERS = Symbol.for('mariner.next.renderers')
const shared = () =>
  ((globalThis as { [RENDERERS]?: Map<string, Promise<MarinerRenderer>> })[RENDERERS] ??= new Map<
    string,
    Promise<MarinerRenderer>
  >())

/** Options with nothing but JSON in them: the key of the process's renderer */
const plainKey = (options: MarinerRendererOptions) => {
  for (const value of Object.values(options)) if (typeof value === 'function') return undefined
  if (options.files || options.cargo || options.serverModules) return undefined
  // A store object (its methods are no JSON): a renderer of its own; a spec (a string) is JSON
  if (options.cache && options.cache.store !== undefined && typeof options.cache.store !== 'string') return undefined
  return JSON.stringify(options)
}

let seedWarned = false

/** A failed call the renderer has warned about itself (no endpoint at all, `dist` on the edge): no warning per call */
const quiet = (error: unknown) => (error as { quiet?: boolean } | undefined)?.quiet === true

/** What renders `dist` in process: the renderer's module, which an entry imports on first use */
export type InProcessRenderer = () => Promise<{
  createMarinerRenderer: (options: MarinerRendererOptions) => MarinerRenderer
}>

/**
 * `createMariner` with the entry's way of loading the renderer in process and of calling over a socket (none: the edge
 * runtime's)
 */
export const createMarinerWith = (
  options: MarinerNextOptions,
  inProcessRenderer?: InProcessRenderer,
  socketFetch?: SocketFetch,
): MarinerNext => {
  const {
    renderer: given,
    base: defaultBase,
    url,
    secret,
    forwardHeaders,
    socket,
    socketBuffer,
    fetch: send,
    ...rendering
  } = options
  if (defaultBase !== undefined && !isPageBase(defaultBase)) {
    throw new TypeError("[mariner] next: base is a path starting with / (no query or hash), or ''")
  }
  const inProcess = rendering.dist !== undefined || rendering.files !== undefined
  if (inProcess && url !== undefined) {
    throw new TypeError(
      '[mariner] next: dist and url are both given: dist renders in this process, url calls a Mariner server’s render endpoint; give one',
    )
  }
  let made: Promise<MarinerRenderer> | undefined
  let renderer: NextRenderer
  let rootBase = rendering.rootBase?.replace(/^\/+|\/+$/g, '')
  if (given) renderer = given
  else if (inProcess && !inProcessRenderer) renderer = nodeOnlyRenderer('next', 'the edge runtime')
  else if (inProcess && inProcessRenderer) {
    // Loaded on first use: the HTTP mode never loads the renderer (nor Node's modules, nor the dir)
    const key = plainKey(rendering)
    const make = () => {
      if (made) return made
      made = key === undefined ? undefined : shared().get(key)
      if (!made) {
        made = inProcessRenderer().then(({ createMarinerRenderer }) => createMarinerRenderer(rendering))
        if (key !== undefined) shared().set(key, made)
      }
      return made
    }
    renderer = { renderIslands: async (input, call) => (await make()).renderIslands(input, call) }
  } else {
    const settings = httpRenderSettings(
      {
        ...(url !== undefined && { url }),
        ...(secret !== undefined && { secret }),
        ...(rendering.timeout !== undefined && { timeout: rendering.timeout }),
        ...(forwardHeaders !== undefined && { forwardHeaders }),
        ...(socket !== undefined && { socket }),
        ...(socketBuffer !== undefined && { socketBuffer }),
        ...(send !== undefined && { fetch: send }),
      },
      'next',
    )
    rootBase ??= rootBaseOfUrl(settings.url)
    renderer = createHttpRenderer(settings, 'next', socketFetch)
  }
  const runtimeSrc = `${options.origin ?? ''}${urlBase(rootBase)}/mariner-island.js`

  /** The request's page view, one per `headers()` object (Next's own per request) */
  const views = new WeakMap<object, PageView>()
  const viewOf = async () => {
    const request = await requestHeaders()
    let view = views.get(request)
    if (!view) {
      const headers = plainHeaders(request.entries())
      view = createPageView(pageUrl(headers), headers)
      views.set(request, view)
    }
    return view
  }

  const calls = createPageViewCalls(renderer, {
    label: 'next',
    answered: (view, result) => {
      if (result.cookies.length === 0 || !view.drawn || seedWarned) return
      seedWarned = true
      console.warn(
        "[mariner] next: a canary drew this visitor's seed, which a Server Component cannot set as a cookie: call marinerProxy (mariner-fe/next/proxy) in proxy.ts to keep each visitor on one side",
      )
    },
  })

  const MarinerIsland = async <Name extends string>(props: MarinerIslandProps<Name>): Promise<ReactElement[]> => {
    checkName(props.name)
    const { name, ssr = true, cargo, base = defaultBase } = props
    if (base !== undefined && !isPageBase(base)) {
      throw new TypeError("[mariner] next: base is a path starting with / (no query or hash), or ''")
    }
    const view = await viewOf()
    const id = props.id ?? `mariner-${++view.ids}`
    const client = clientView({ ...props, id } as IslandTagOptions & { name: string; className?: string })
    if (!ssr) {
      // Its cargo for the browser, once: a later call of the app leaves its own out
      const script = calls.clientCargo(view, name, cargo)
      if (script !== undefined) client.head = headTags(script)
      return islandElements(client)
    }
    const input: RenderIslandInput = { app: name, id, ...(props.props !== undefined && { props: props.props }) }
    const result = await calls.island(view, input, cargo, base)
    const island = result.rendered
    return islandElements({
      ...client,
      attributes: { ...client.attributes, ...island?.attributes },
      ...(island?.html !== undefined && { html: island.html }),
      head: headTags(result.head),
    })
  }

  const MarinerRuntime = async ({ nonce }: { nonce?: string } = {}) =>
    runtimeElement(runtimeSrc, nonce ?? (await viewOf()).nonce)

  const pageIslands: MarinerNext['pageIslands'] = async (context, islands, { base = defaultBase } = {}) => {
    for (const island of islands) checkName(island.name)
    const headers = plainHeaders(Object.entries(context.req.headers))
    const url = pageUrl(headers, context.resolvedUrl ?? context.req.url ?? '/')
    const { seed } = seedOf(headers)
    const nonce = nonceOf(headers)
    const views = islands.map((island, index) =>
      clientView({ ...island, id: island.id ?? `mariner-${index + 1}` } as IslandTagOptions & {
        name: string
        className?: string
      }),
    )
    const asked = islands.flatMap((island, index) =>
      island.ssr === false
        ? []
        : [{ index, app: island.name, id: views[index]!.id!, ...(island.props && { props: island.props }) }],
    )
    const cargo: Record<string, unknown> = {}
    for (const island of islands) if (island.cargo !== undefined) cargo[island.name] ??= island.cargo
    // An app given cargo with no island rendered here: its script before its first island, for the browser
    const calling = new Set(asked.map((one) => one.app))
    islands.forEach((island, index) => {
      if (calling.has(island.name) || !Object.hasOwn(cargo, island.name)) return
      calling.add(island.name)
      views[index]!.head = headTags(embeddedCargo(island.name, cargo[island.name]))
    })
    const data: MarinerPageData = { runtime: runtimeSrc, ...(nonce !== undefined && { nonce }), islands: views }
    if (asked.length === 0) return data
    try {
      const result = await renderer.renderIslands(
        {
          islands: asked.map(({ app, id, props }) => ({ app, id, ...(props && { props }) })),
          request: { url, headers },
          seed,
          ...(Object.keys(cargo).length > 0 && { cargo }),
          ...(nonce !== undefined && { nonce }),
          ...(base !== undefined && { base }),
        },
        { context: false },
      )
      if (result.cookies.length > 0) {
        const set = context.res.getHeader('set-cookie')
        const cookies = set === undefined ? [] : Array.isArray(set) ? set : [String(set)]
        context.res.setHeader('Set-Cookie', [...cookies, ...result.cookies])
      }
      const failed = result.islands.filter((island) => island.error !== undefined)
      if (failed.length > 0) {
        console.warn(
          `[mariner] next ${new URL(url).pathname}: islands left to the browser: ${failed.map((island) => `${island.app} (${island.error})`).join('; ')}`,
        )
      }
      asked.forEach(({ index }, at) => {
        const island = result.islands[at]
        const view = views[index]!
        Object.assign(view.attributes, island?.attributes)
        if (island?.html !== undefined) view.html = island.html
      })
      // The call's head before its first island rendered here
      views[asked[0]!.index]!.head = headTags(result.head)
    } catch (error) {
      if (!quiet(error))
        console.warn(`[mariner] next ${new URL(url).pathname}: every island left to the browser:`, error)
    }
    return data
  }

  return {
    MarinerIsland,
    MarinerRuntime,
    pageIslands,
    renderer,
    close: () => {
      const closing = made
      if (!closing) return
      for (const [key, value] of shared()) if (value === closing) shared().delete(key)
      made = undefined
      closing.then((one) => one.close()).catch(() => {})
    },
  }
}
