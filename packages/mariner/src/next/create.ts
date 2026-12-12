import type http from 'node:http'
import { headers as requestHeaders } from 'next/headers.js'
import type { ReactElement } from 'react'
import type { IslandTagOptions } from '../navigator/island-tag'
import { pageRedirect, redirectLocation } from '../server/proxy/buffered'
import { isPageBase } from '../server/proxy/options'
import type { RenderIslandInput } from '../server/render/call'
import type { DevServerFinder } from '../server/dev/registry'
import {
  createHttpRenderer,
  environment,
  type HttpRenderOptions,
  httpRenderSettings,
  nodeOnlyRenderer,
  rootBaseOfUrl,
  type SocketFetch,
} from '../server/render/http-renderer'
import { devRenderer, devRuntimeSrc } from '../server/render/dev-renderer'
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
import { islandElements, type IslandView, runtimeElement } from './elements'
import { clientView, trustedView } from './views'
import { headTags } from './head'
import { BASE_PATH_HEADER, URL_HEADER } from './proxy-headers'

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
    /**
     * In development (`next dev`; default: `NODE_ENV` is `development`), without `url` (`MARINER_RENDER_URL`) or
     * `renderer`: the islands render through a `sail dev` running on this machine (found by itself; its sources, no
     * build), which also gives the page the island runtime and its import map; `dist` only while none runs. `false`:
     * never (the options as in production). Node's runtime only
     */
    dev?: boolean
    /**
     * Pages under Trusted Types (`require-trusted-types-for 'script'`): what React creates in the browser after a client
     * navigation never goes through `innerHTML` (the islands mount in the browser, the cargo in a `<template>`). Default:
     * when the request's `Content-Security-Policy` requires them (Next's CSP recipe sets it on the request too); `true`
     * for a policy the request does not carry (a header from `next.config` or a CDN), `false` never
     */
    trustedTypes?: boolean
    /**
     * An island that redirects while it renders (a route guard, a loader's `redirect()`) redirects the visitor through
     * Next's `redirect()`: a `307` while nothing of the page was sent, else the page navigates in the browser (inside a
     * Suspense boundary, on a client navigation). Default `false`: the page goes out, the island's app navigates in the
     * browser. Needs `marinerProxy` (the page's URL: the app redirects by it). The Pages Router: `pageIslands`'s
     * `redirect`, whatever this says
     */
    islandRedirects?: boolean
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
  /** `runtime` is a running `sail dev`'s `importmap.js` (development): a classic script that loads the runtime */
  dev?: true
  /** The page's CSP nonce (the request's `Content-Security-Policy`, else `x-nonce`) */
  nonce?: string
  /** The islands, in the order asked (each app's head part before its first) */
  islands: IslandView[]
  /**
   * An island redirected while it rendered: where to, for `getServerSideProps` to answer with
   * (`{ redirect: { destination: data.redirect, statusCode: 302 } }`). Ignored, the island's app navigates in the browser
   */
  redirect?: string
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

/** A path Next's `redirect()` sends to `location`: it puts the app's `basePath` before it, so one without it */
const nextLocation = (headers: Record<string, string>, location: string) => {
  const basePath = headers[BASE_PATH_HEADER]
  if (!basePath || !location.startsWith('/')) return location
  // Outside the app: its whole URL, which Next leaves alone
  if (!location.startsWith(basePath) || !['', '/', '?', '#'].includes(location.charAt(basePath.length))) {
    return pageUrl(headers, location)
  }
  const rest = location.slice(basePath.length)
  return rest.startsWith('/') ? rest : `/${rest}`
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
let redirectWarned = false

/** A policy that requires Trusted Types for scripts (React's `innerHTML` is then refused) */
const requiresTrustedTypes = (policy: string | undefined) =>
  policy !== undefined && /(?:^|;)\s*require-trusted-types-for\s[^;]*'script'/i.test(policy)

/**
 * Whether React creates the request's elements in the browser: its Fetch Metadata says it is no navigation (a client
 * navigation's payload, App Router or Pages Router, a prefetch, a server action's), where a document's first load is
 * `navigate`. Next hides its own `RSC` header from `headers()`; every browser that enforces Trusted Types sends
 * `Sec-Fetch-Mode`
 */
const createdInBrowser = (headers: Record<string, string>) => {
  const mode = headers['sec-fetch-mode']
  return mode !== undefined && mode !== 'navigate'
}

/** A failed call the renderer has warned about itself (no endpoint at all, `dist` on the edge): no warning per call */
const quiet = (error: unknown) => (error as { quiet?: boolean } | undefined)?.quiet === true

/** What renders `dist` in process: the renderer's module, which an entry imports on first use */
export type InProcessRenderer = () => Promise<{
  createMarinerRenderer: (options: MarinerRendererOptions) => MarinerRenderer
}>

/**
 * `createMariner` with the entry's way of loading the renderer in process, of calling over a socket and of finding a
 * running `sail dev` (none: the edge runtime's)
 */
export const createMarinerWith = (
  options: MarinerNextOptions,
  inProcessRenderer?: InProcessRenderer,
  socketFetch?: SocketFetch,
  findDevServer?: DevServerFinder,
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
    dev,
    trustedTypes,
    islandRedirects = false,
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
  // In development without an endpoint of its own: the running sail dev's, while one runs
  const env = environment()
  const devFinder =
    (dev ?? env.NODE_ENV === 'development') && !given && url === undefined && !env.MARINER_RENDER_URL?.trim()
      ? findDevServer
      : undefined
  if (devFinder) {
    renderer = devRenderer(devFinder, renderer, {
      label: 'next',
      inProcess,
      ...(rendering.rootBase !== undefined && { rootBase: rootBase! }),
      ...(rendering.timeout !== undefined && { timeout: rendering.timeout }),
      ...(forwardHeaders !== undefined && { forwardHeaders }),
    })
  }
  /** The runtime's script: the running sail dev's `importmap.js` in development, else the runtime */
  const runtimeOf = () => {
    const found = devFinder?.(rendering.rootBase === undefined ? undefined : rootBase)
    return found ? { src: devRuntimeSrc(found), dev: true as const } : { src: runtimeSrc }
  }

  /** Whether React creates a request's elements in the browser under Trusted Types */
  const trustedOf = (headers: Record<string, string>) =>
    createdInBrowser(headers) && (trustedTypes ?? requiresTrustedTypes(headers['content-security-policy']))

  /** The request's page view, one per `headers()` object (Next's own per request) */
  const views = new WeakMap<object, PageView>()
  /** The page views whose elements React creates in the browser under Trusted Types */
  const trusted = new WeakSet<PageView>()
  const viewOf = async () => {
    const request = await requestHeaders()
    let view = views.get(request)
    if (!view) {
      const headers = plainHeaders(request.entries())
      view = createPageView(pageUrl(headers), headers)
      views.set(request, view)
      if (trustedOf(headers)) trusted.add(view)
    }
    return view
  }
  /** The island's elements, as React may create them in the browser under the page view's policy */
  const elementsOf = (view: PageView, island: IslandView) =>
    islandElements(trusted.has(view) ? trustedView(island) : island)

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

  /** Throws Next's redirect to an island's target, where there is one to go to */
  const redirected = async (view: PageView, target: string) => {
    if (view.headers[URL_HEADER] === undefined) {
      if (redirectWarned) return
      redirectWarned = true
      console.warn(
        `[mariner] next: an island redirected to ${target}, but the page's URL is not known: call marinerProxy (mariner-fe/next/proxy) in proxy.ts for islandRedirects`,
      )
      return
    }
    const location = redirectLocation(target, view.url)
    if (location === undefined) return
    // Loaded for the first redirect only
    const { redirect } = await import('next/navigation.js')
    redirect(nextLocation(view.headers, location))
  }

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
      return elementsOf(view, client)
    }
    const input: RenderIslandInput = { app: name, id, ...(props.props !== undefined && { props: props.props }) }
    const result = await calls.island(view, input, cargo, base)
    const island = result.rendered
    if (islandRedirects && island?.redirect !== undefined) await redirected(view, island.redirect)
    return elementsOf(view, {
      ...client,
      attributes: { ...client.attributes, ...island?.attributes },
      ...(island?.html !== undefined && { html: island.html }),
      head: headTags(result.head),
    })
  }

  const MarinerRuntime = async ({ nonce }: { nonce?: string } = {}) => {
    const { src, dev: classic } = runtimeOf()
    return runtimeElement(src, nonce ?? (await viewOf()).nonce, classic)
  }

  const pageIslands: MarinerNext['pageIslands'] = async (context, islands, { base = defaultBase } = {}) => {
    for (const island of islands) checkName(island.name)
    const headers = plainHeaders(Object.entries(context.req.headers))
    const url = pageUrl(headers, context.resolvedUrl ?? context.req.url ?? '/')
    const { seed } = seedOf(headers)
    const nonce = nonceOf(headers)
    // A client navigation's data under Trusted Types: views React creates without innerHTML
    const done = trustedOf(headers)
      ? (data: MarinerPageData) => ({ ...data, islands: data.islands.map(trustedView) })
      : (data: MarinerPageData) => data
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
    const runtime = runtimeOf()
    const data: MarinerPageData = {
      runtime: runtime.src,
      ...(runtime.dev && { dev: true }),
      ...(nonce !== undefined && { nonce }),
      islands: views,
    }
    if (asked.length === 0) return done(data)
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
      const redirect = pageRedirect(result.islands, url)?.location
      if (redirect !== undefined) data.redirect = redirect
      const failed = result.islands.filter((island) => island.error !== undefined && island.redirect === undefined)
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
    return done(data)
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
