import type http from 'node:http'
import { headTags } from '../next/head'
import { redirectLocation, strictestCache, VARY_COOKIE, VARY_OVERRIDES, varyAdded } from '../server/proxy/buffered'
import { escapeHtml } from '../navigator/escape'
import type { DevServerFinder } from '../server/dev/registry'
import { isPageBase } from '../server/proxy/options'
import { devRenderer, devRuntimeSrc } from '../server/render/dev-renderer'
import {
  createHttpRenderer,
  environment,
  type HttpRenderOptions,
  httpRenderSettings,
  nodeOnlyRenderer,
  type SocketFetch,
} from '../server/render/http-renderer'
import {
  createPageView,
  createPageViewCalls,
  type PageView,
  type PageViewRenderer,
  plainHeaders,
} from '../server/render/page-view'
import type { MarinerRenderer, MarinerRendererOptions } from '../server/render/renderer'
import { NUXT_CONTEXT, type NuxtIslandAnswer, type NuxtIslandRequest, type NuxtIslandServer } from './context'

// `mariner-fe/nuxt/server` (server rendering, experimental): the Nitro side of the Nuxt module, imported by the plugin
// and the handler it writes into Nuxt's server build; the code its two entries share (`server.ts` on Node's presets,
// `server-edge.ts` on the edge's: the export's `workerd` and `edge-light` conditions). Two ways to render, by the
// module's options: `dist` in the Nuxt server's own process (`createMarinerRenderer`, which the Node entry imports on
// first use; Nitro leaves the package to Node: it imports the apps' server modules with `import()`), else over HTTP
// (`url`, else `MARINER_RENDER_URL` at run time: a Mariner server's render endpoint called with `fetch`; no renderer,
// no `node:` module, no dir). One page view per request (`event`): the islands Vue renders in one pass are one call per
// app, a later one chained with its `context`; the seed from the visitor's cookie, else drawn per request and set as a
// cookie when a canary drew it; the page's `Cache-Control` the strictest of its own and the render's, `Vary: Cookie`
// (and `Mariner-Release` with `overrides`, or over HTTP, where the server decides) unless `no-store`. Works with Nuxt
// 4's h3 (the Node request on `event.node`) and with a fetch request on `event.req`

/**
 * What the module writes into the server build: `createMarinerRenderer`'s options as JSON (in process: `dist`), or the
 * render endpoint's (over HTTP: `url`, `secret`, `timeout`, `forwardHeaders`, `socket`, `socketBuffer`, each defaulting to its
 * `MARINER_RENDER_*` variable at run time), and the page base
 */
export type NuxtServerOptions = Omit<MarinerRendererOptions, 'files' | 'cargo' | 'serverModules' | 'onCargoRun'> &
  Omit<HttpRenderOptions, 'fetch'> & {
    /** The pages' Helm base (`/shop`): an island's `base` wins */
    base?: string
    /** An island's redirect is the page's: a `302`, through Nuxt's `navigateTo` (default `false`) */
    islandRedirects?: boolean
    /**
     * `nuxt dev` (the module sets it): without `url` (`MARINER_RENDER_URL`), the islands render through a `sail dev`
     * running on this machine (found by itself), `dist` only while none runs; each page gets the island runtime's
     * script from the plugin (`render:html`): sail dev's `importmap.js` while one runs, else `runtime`
     */
    dev?: boolean
    /** With `dev`: the island runtime's URL while no `sail dev` runs (none: no script, the module's `runtime: false`) */
    runtime?: string
  }

/** What Mariner reads of an h3 event: Nuxt 4's (`node`) or a fetch request's (`req`, `res`) */
export type EventLike = {
  node?: { req: http.IncomingMessage; res: http.ServerResponse }
  req?: Request
  res?: { headers: Headers }
  path?: string
  context: Record<PropertyKey, unknown>
}

/** The response's headers, whichever the event has */
const responseOf = (event: EventLike) => {
  // h3 1's `event.res` is the `node:http` response, which on Bun has a `headers` object of its own (no `Headers`)
  const fetchHeaders = event.res?.headers
  if (typeof fetchHeaders?.get === 'function') {
    return {
      get: (name: string) => fetchHeaders.get(name),
      set: (name: string, value: string) => fetchHeaders.set(name, value),
      append: (name: string, value: string) => fetchHeaders.append(name, value),
    }
  }
  const res = event.node!.res
  const text = (value: ReturnType<http.ServerResponse['getHeader']>) =>
    value === undefined ? null : Array.isArray(value) ? value.join(', ') : String(value)
  return {
    get: (name: string) => text(res.getHeader(name)),
    set: (name: string, value: string) => res.setHeader(name, value),
    append: (name: string, value: string) => {
      const set = res.getHeader(name)
      res.setHeader(name, set === undefined ? [value] : [...(Array.isArray(set) ? set : [String(set)]), value])
    },
  }
}

/** The request's URL as the visitor asked it, and its headers */
const requestOf = (event: EventLike) => {
  if (event.req instanceof Request) {
    return { url: event.req.url, headers: plainHeaders(event.req.headers.entries()) }
  }
  const req = event.node!.req
  const headers = plainHeaders(Object.entries(req.headers))
  const encrypted = (req.socket as { encrypted?: boolean } | undefined)?.encrypted
  const protocol = headers['x-forwarded-proto']?.split(',')[0]?.trim() || (encrypted ? 'https' : 'http')
  const host = headers['x-forwarded-host']?.split(',')[0]?.trim() || headers.host || 'localhost'
  // With an `app.baseURL`, h3 1 takes the base off the event's path and the request's `url`
  const { originalUrl } = req as { originalUrl?: string }
  return { url: `${protocol}://${host}${originalUrl ?? event.path ?? req.url ?? '/'}`, headers }
}

const checkBase = (base: string | undefined) => {
  if (base !== undefined && !isPageBase(base)) {
    throw new TypeError("[mariner] nuxt: base is a path starting with / (no query or hash), or ''")
  }
}

const BOTH =
  '[mariner] nuxt: dist and url are both given: dist renders in the Nuxt server’s process, url calls a Mariner server’s render endpoint; give one'

/** What renders `dist` in process: the renderer's module, which the Node entry imports on first use */
export type InProcessRenderer = () => Promise<{
  createMarinerRenderer: (options: MarinerRendererOptions) => MarinerRenderer
}>

/**
 * `createNuxtServer` with the entry's way of loading the renderer in process and of calling over a socket (none: an
 * edge preset's, where `dist` leaves the islands to the browser with one warning, and a socket is not used)
 */
export const createNuxtServerWith = (
  inProcessRenderer: InProcessRenderer | undefined,
  options: NuxtServerOptions,
  renderer?: PageViewRenderer,
  env: Record<string, string | undefined> = environment(),
  socketFetch?: SocketFetch,
  findDevServer?: DevServerFinder,
) => {
  const {
    base: defaultBase,
    islandRedirects,
    url,
    secret,
    forwardHeaders,
    socket,
    socketBuffer,
    dev,
    runtime,
    ...rendering
  } = options
  checkBase(defaultBase)
  const inProcess = rendering.dist !== undefined
  if (inProcess && url !== undefined) throw new TypeError(BOTH)
  let made: Promise<MarinerRenderer> | undefined
  // In process: made on first use (an `import()`: the HTTP mode never loads it), with the override secret from the
  // server's environment when the options name none
  const rendererOf = (load: InProcessRenderer) =>
    (made ??= load().then(({ createMarinerRenderer }) =>
      createMarinerRenderer({
        ...rendering,
        ...(rendering.overrideSecret === undefined &&
          env.SAIL_OVERRIDE_SECRET && { overrideSecret: env.SAIL_OVERRIDE_SECRET }),
      }),
    ))
  const lazy: PageViewRenderer =
    renderer ??
    (inProcess
      ? inProcessRenderer
        ? { renderIslands: async (input, call) => (await rendererOf(inProcessRenderer)).renderIslands(input, call) }
        : nodeOnlyRenderer('nuxt', 'this preset')
      : createHttpRenderer(
          httpRenderSettings(
            {
              ...(url !== undefined && { url }),
              ...(secret !== undefined && { secret }),
              ...(rendering.timeout !== undefined && { timeout: rendering.timeout }),
              ...(forwardHeaders !== undefined && { forwardHeaders }),
              ...(socket !== undefined && { socket }),
              ...(socketBuffer !== undefined && { socketBuffer }),
            },
            'nuxt',
            env,
          ),
          'nuxt',
          socketFetch,
        ))
  // In development without an endpoint of its own: the running sail dev's, while one runs
  const devFinder = dev && !renderer && url === undefined && !env.MARINER_RENDER_URL?.trim() ? findDevServer : undefined
  const rootBase = rendering.rootBase?.replace(/^\/+|\/+$/g, '')
  const calling = devFinder
    ? devRenderer(devFinder, lazy, {
        label: 'nuxt',
        inProcess,
        ...(rootBase !== undefined && { rootBase }),
        ...(rendering.timeout !== undefined && { timeout: rendering.timeout }),
        ...(forwardHeaders !== undefined && { forwardHeaders }),
      })
    : lazy
  // Over HTTP the server decides the overrides: the page varies on their header too
  const vary = rendering.overrides || (!inProcess && !renderer) ? VARY_OVERRIDES : VARY_COOKIE

  const views = new WeakMap<object, PageView>()
  const events = new WeakMap<PageView, EventLike>()
  const cookies = new WeakSet<PageView>()
  /** The page views one of whose islands redirected: the first to say so decides where to */
  const redirected = new WeakSet<PageView>()
  const viewOf = (event: EventLike) => {
    let view = views.get(event)
    if (!view) {
      const { url, headers } = requestOf(event)
      view = createPageView(url, headers)
      views.set(event, view)
      events.set(view, event)
    }
    return view
  }

  const calls = createPageViewCalls(calling, {
    label: 'nuxt',
    answered: (view, result) => {
      const event = events.get(view)
      if (!event) return
      const response = responseOf(event)
      // The seed a canary drew, once per page view
      if (result.cookies.length > 0 && !cookies.has(view)) {
        cookies.add(view)
        for (const cookie of result.cookies) response.append('set-cookie', cookie)
      }
      const cacheControl = strictestCache(response.get('cache-control'), result.cacheControl)
      response.set('cache-control', cacheControl)
      if (/(^|,)\s*no-store\s*(,|$)/i.test(cacheControl)) return
      const varies = response.get('vary')
      const added = varyAdded(varies, vary)
      if (added.length) response.set('vary', varies ? `${varies}, ${added.join(', ')}` : added.join(', '))
    },
  })

  const island = async (event: unknown, request: NuxtIslandRequest): Promise<NuxtIslandAnswer> => {
    const { name, id, props, cargo, ssr = true, base = defaultBase } = request
    checkBase(base)
    const view = viewOf(event as EventLike)
    if (!ssr) {
      // Its cargo for the browser, once: a later call of the app leaves its own out
      const script = calls.clientCargo(view, name, cargo)
      return { attributes: {}, head: script === undefined ? [] : headTags(script) }
    }
    const result = await calls.island(view, { app: name, id, ...(props !== undefined && { props }) }, cargo, base)
    const rendered = result.rendered
    const redirect =
      islandRedirects && rendered?.redirect !== undefined && !redirected.has(view)
        ? redirectLocation(rendered.redirect, view.url)
        : undefined
    if (redirect !== undefined) {
      redirected.add(view)
      responseOf(event as EventLike).set('cache-control', 'no-store')
    }
    return {
      attributes: rendered?.attributes ?? {},
      ...(rendered?.html !== undefined && { html: rendered.html }),
      head: headTags(result.head),
      ...(redirect !== undefined && { redirect }),
    }
  }

  /** Development: the island runtime's script for a page, first in its `<head>` (sail dev's while one runs) */
  const runtimeScript = () => {
    const found = devFinder?.(rootBase)
    // A classic script, before the page's modules: the map, React's refresh preamble, then the runtime
    if (found) return `<script src="${escapeHtml(devRuntimeSrc(found))}"></script>`
    return runtime === undefined ? '' : `<script type="module" async src="${escapeHtml(runtime)}"></script>`
  }

  const server: NuxtIslandServer & { close: () => void; runtimeScript: () => string } = {
    island,
    runtimeScript,
    close: () => {
      made?.then((one) => one.close()).catch(() => {})
      made = undefined
    },
  }
  return server
}

/**
 * The dist dir as the server runs, in process: `SAIL_DIST` in its environment (as `sail serve --dist` reads it), else
 * the one the module resolved when Nuxt built (an absolute path: the server's output moved to another machine reads it
 * there). Over HTTP (built without `dist`) none: `SAIL_DIST` never turns that build into one rendering in process
 */
export const runningDist = (dist: string | undefined) =>
  dist === undefined ? undefined : environment().SAIL_DIST || dist

/** What Nitro calls a plugin with: its hooks */
type NitroAppLike = { hooks: { hook: (name: string, run: (...args: never[]) => unknown) => unknown } }

/** What Nuxt's `render:html` hook gets: the page's parts */
type RenderedHtml = { head: string[] }

/**
 * The Nitro plugin: the Mariner server on every request's `event.context` (Vue's component reads it there); with
 * `dev`, the island runtime's script first in each page's `<head>`
 */
export const marinerNitroPluginWith = (
  inProcessRenderer: InProcessRenderer | undefined,
  options: NuxtServerOptions,
  socketFetch?: SocketFetch,
  findDevServer?: DevServerFinder,
) => {
  const dist = runningDist(options.dist)
  const server = createNuxtServerWith(
    inProcessRenderer,
    { ...options, ...(dist !== undefined && { dist }) },
    undefined,
    environment(),
    socketFetch,
    findDevServer,
  )
  return (nitroApp: NitroAppLike) => {
    nitroApp.hooks.hook('request', (event: EventLike) => {
      event.context[NUXT_CONTEXT] = server
    })
    if (options.dev) {
      nitroApp.hooks.hook('render:html', (html: RenderedHtml) => {
        const script = server.runtimeScript()
        if (script) html.head.unshift(script)
      })
    }
    nitroApp.hooks.hook('close', () => server.close())
  }
}
