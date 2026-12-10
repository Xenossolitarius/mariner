import { FILES } from '../../constants'
import { type CargoMode, takesCallCargo } from '../../config/cargo'
import type { SsrCachePolicy } from '../../config/ssr'
import { PINIA_STATE } from '../../constants/render'
import type { AnyProps, RenderContext, RenderResult } from '../../navigator/types'
import type { ResolveCargoApi } from '../plugins/resolve-cargo'
import type { IslandRender, PreviewRenderer } from '../preview/handler'
import {
  checkRenderInput,
  decodeContexts,
  encodeContext,
  headersOf,
  narrowedRequest,
  type PageViewContext,
  type RenderedApp,
  type RenderedIsland,
  type RenderIslandsInput,
  type RenderIslandsResult,
  requestOf,
  sentCargo,
  varyCookies,
} from '../render/call'
import type { PageBeacons } from '../lighthouse/page-beacons'
import {
  CARGO_NOT_TAKEN,
  cssLink,
  describeError as describe,
  embeddedCargo,
  lighthouseParts,
  modulePreload,
  NO_RENDER,
  REDIRECTED,
  RENDER_TIMED_OUT,
  within,
} from '../render/page'
import { islandPinias } from '../render/pinia'
import {
  appRouteData,
  installServerRuntimes,
  islandInputs,
  islandState,
  noteBeacons,
  noteRoutes,
  type PageState,
  pageState,
  prepareRoutes,
  renderRedirect,
  usesRoutes,
} from '../render/runtimes'
import { renderIsland, type RenderScope, runRender } from '../render/scope'
import { checkStreamInput, type RenderStreamPart, streamParts } from '../render/stream'

export { embeddedCargo, NO_RENDER, REDIRECTED, RENDER_TIMED_OUT } from '../render/page'

// Server rendering in `sail dev` (experimental): the preview pages' islands of apps with `ssr: true` and the render
// endpoint's (`POST /{rootBase}/_mariner/render`, a backend's call as `sail serve --render` takes it) hold the app's
// server HTML when the page arrives and hydrate. Rendered through the app's own Vite dev server, in its SSR environment
// (its module runner), resolved as the app's server module is built (`build/server-module.ts`)

/** How long a page view's server render may take (its cargo runs, the navigators' imports, the renders) */
export const RENDER_TIMEOUT = 5000

/** The parts of a Vite dev server the renderer uses (its SSR environment and the base its files are served at) */
export type DevRenderVite = {
  config: { base: string }
  environments: {
    ssr: {
      runner?: { import: (url: string) => Promise<Record<string, unknown>> }
      moduleGraph: { getModulesByFile: (file: string) => Set<DevRenderModule> | undefined }
    }
  }
}

/** A module of the SSR environment's graph, as the renderer walks it */
export type DevRenderModule = {
  id: string | null
  url: string
  importedModules: Set<DevRenderModule>
  transformResult?: { deps?: string[] } | null
}

/** What renders one app: its Vite server, its navigator file (absolute), its cargo plugin */
export type DevRenderTarget = { vite: DevRenderVite; navigator: string; cargo?: ResolveCargoApi }

export type DevRendererOptions = {
  /** A page renders on the server unless its `?ssr=` says otherwise (`sail dev --no-ssr`: false) */
  enabled: boolean
  /** The app's config says `ssr: true` */
  renders: (app: string) => boolean
  /** The running app's target (the current session's); undefined when it is not running */
  target: (app: string) => DevRenderTarget | undefined
  /** The dev server's origin: the CSS links are on it, as the apps' asset URLs are (Vite's `server.origin`) */
  origin: string
  /** The apps' URL base on it (`''`, `/mfe`): the endpoint's islands' `src` is `{origin}{root}/{app}/navigator.js` */
  root?: string
  /** Default {@link RENDER_TIMEOUT} */
  timeout?: number
  /**
   * How the app gets its cargo, as its build would (its config's `cargo.mode`, else `build`; `null`: no cargo, a `page`
   * app aside): a call's `cargo` reaches an app whose mode takes it (`runtime`, `inline`, `page`), the others' islands
   * fail with `CARGO_NOT_TAKEN`. None given: every app takes it
   */
  cargoMode?: (app: string) => CargoMode | null
  /**
   * The beacons the running apps' source defines, as `importmap.js` notes them for the browser (`createDevBeacons`):
   * a page view's Lighthouse has them too (a handle's action methods before its definer's module loaded)
   */
  beacons?: () => Promise<PageBeacons | undefined>
  /**
   * The running apps' routes, as `importmap.js` notes them for the browser (`createDevRoutes`): a page view's Helm
   * has them too (`href` and route handles to an app not rendered)
   */
  routes?: () => Promise<Record<string, Record<string, string>> | undefined>
  /**
   * The app's render cache policy (its config's `ssr: { cache }`): its renders see the request a build's render
   * service gives them (the origin, the path only with routes, the headers and cookies its `vary` names), and an island
   * that renders other HTML or state for the same inputs as an earlier page view is warned about (a kept render would
   * show the earlier one). `sail dev` keeps no render
   */
  cachePolicy?: (app: string) => SsrCachePolicy | undefined
}

type ServerNavigator = { render?: (props: AnyProps, context: RenderContext) => Promise<RenderResult> }

/** A routed app whose server render failed: what the panel says */
export const ROUTED_NOTE = (app: string, router: string) =>
  `${app} uses ${router}, which does not render on the server yet (Helm's defineRoutes tables, vue-router and React Router do)`

/**
 * The routers whose modules on the server tell why a render failed (no window there). Not Helm itself (its
 * `defineRoutes` tables render on the server), vue-router (a router per page view) or React Router (its server entry)
 */
const ROUTERS: [RegExp, string][] = [[/(?:^|\/node_modules\/)@tanstack\/[\w-]*router(?:\/|$)/, 'TanStack Router']]

/** The SSR environment's modules the navigator reaches, itself first (breadth first, each once) */
export const reachedModules = (vite: DevRenderVite, navigator: string) => {
  const seen = new Set<DevRenderModule>(vite.environments.ssr.moduleGraph.getModulesByFile(navigator) ?? [])
  for (const mod of seen) for (const imported of mod.importedModules) seen.add(imported)
  return [...seen]
}

/** The router the modules use (an import of one, Helm's modules), if any */
export const routerOf = (modules: DevRenderModule[]) => {
  for (const mod of modules) {
    for (const name of [mod.id ?? '', ...(mod.transformResult?.deps ?? [])]) {
      const found = ROUTERS.find(([pattern]) => pattern.test(name))
      if (found) return found[1]
    }
  }
  return undefined
}

/** A CSS module that injects styles (not `?inline`, `?url` or `?raw`) */
const STYLE_MODULE = /\.(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)(?:$|\?)/
const NOT_INJECTED = /[?&](?:inline|url|raw)(?:&|=|$)/

/**
 * The app's CSS as links on the dev server: the CSS modules its server render's graph reaches, each at its URL on the
 * app's Vite server, which answers a stylesheet's request (`Accept: text/css`) with the CSS itself. Marked
 * `data-mariner-dev`: the dev client and the panel remove them once the app ran in the browser (its styles are then
 * Vite's own, which CSS HMR updates)
 */
export const cssLinks = (app: string, vite: DevRenderVite, modules: DevRenderModule[], origin: string, nonce = '') => {
  const base = vite.config.base.replace(/\/$/, '')
  return modules
    .filter((mod) => STYLE_MODULE.test(mod.url) && !NOT_INJECTED.test(mod.url))
    .map((mod) => cssLink(app, `${origin}${base}${mod.url}`, nonce, true))
}

/** An app's part of a page view: its target, its cargo, its navigator that renders (or why there is none) */
type Prepared =
  | { app: string; ok: true; target: DevRenderTarget; navigator: ServerNavigator; cargo?: { data: unknown } }
  | {
      app: string
      ok: false
      target?: DevRenderTarget
      error: string
      ms: number
      cargo?: { data: unknown }
      /** Its cargo was asked for and the page view ran out of time first */
      cargoMissing?: true
    }

/** An island as the renderer renders it: its app, its props, its id (the app's `useId` ids include it) */
type ViewIsland = { app: string; props: AnyProps; id?: string }

/**
 * One island's render: its HTML (else why not, and where it navigated), what it gives the head, how long it took, and
 * for an app whose renders a build keeps, why a kept one would not stand for it (`varies`)
 */
type ViewRender = { html?: string; head?: string; error?: string; redirect?: string; ms: number; varies?: string }

/**
 * An island of an app whose renders a build keeps (`ssr: { cache }`) rendered other HTML or state than an earlier page
 * view with the same inputs: the panel's and the console's words
 */
export const NOT_CACHEABLE = (app: string) =>
  `${app}: an island rendered other HTML or state than an earlier page view with the same inputs (its props, id, cargo, state, route and the request parts its ssr.cache varies on), so a kept render would show the earlier one: its render reads something else (Date.now(), Math.random(), a fetch, a header or cookie not in ssr.cache.vary)`

/** How many renders per module the check of kept renders remembers */
const REMEMBERED = 256

/** The app is not running in `sail dev`, or its config has no `ssr: true` */
export const NOT_RUNNING = (app: string) => `${app} is not running`
export const NOT_SSR = (app: string) => `${app} does not render on the server: set ssr: true in its mariner.config`

/** `sail dev`'s renderer: the preview pages' (`PreviewRenderer`) and the render endpoint's (`renderIslands`) */
export type DevRenderer = PreviewRenderer & {
  /**
   * A backend's call, as the render endpoint takes it: the same JSON as `sail serve --render`'s. Each island's `src`
   * is the app's dev `navigator.js` (no releases, no `release`), the head part links the CSS modules on the apps'
   * Vite servers (marked `data-mariner-dev`), `context` carries the cargo values (a call with it runs no cargo for
   * the apps it lists and leaves their head part out), the call's `cargo` replaces an app's run (a `build` app, or one
   * without cargo, refuses it: `CARGO_NOT_TAKEN`), `no-store`, no cookies. It renders whatever `enabled` says
   * (`--no-ssr` is the preview pages'); never rejects for what the apps do, a bad input throws a `TypeError`
   */
  renderIslands: (input: RenderIslandsInput, options?: DevCallOptions) => Promise<RenderIslandsResult>
  /**
   * The same call streamed, as the render endpoint's NDJSON answer gives it: the start part once every app's navigator
   * is imported (its CSS modules, its `navigator.js` preloaded), each app's part as it finishes (its islands, its head
   * part without the CSS, its `markup`), then the end part; every island needs its `id` (a `TypeError` otherwise)
   */
  renderIslandsStream: (input: RenderIslandsInput, options?: DevCallOptions) => AsyncIterableIterator<RenderStreamPart>
}

/**
 * A call's options (`sail dev --proxy`'s, as the render service takes them): the caller's abort, and a timeout in
 * place of the renderer's
 */
export type DevCallOptions = { signal?: AbortSignal; timeout?: number }

/** The positions of an app's islands in a call */
const positionsOf = (islands: readonly { app: string }[], app: string) =>
  islands.flatMap((island, index) => (island.app === app ? [index] : []))

/** An app's part of a page view, once its islands rendered: its preparation, their positions and renders, its state */
type AppDone = { app: string; one: Prepared; indexes: number[]; renders: ViewRender[]; state: PageState }

/**
 * `sail dev`'s server renderer: one page view (a preview page, a call of the render endpoint) renders as one context
 * (the ROADMAP's atomicity): each app's cargo runs once, then every island of the app renders with it
 * (`runRender({ cargo })`), each in a snapshot of its app's Lighthouse (`renderIsland`: each app renders as if it were
 * alone on the page), whose state the head embeds. A failure, or a page view past the timeout, leaves the island's fallback (the app mounts in the browser) and
 * says why; it never rejects
 */
export const createDevRenderer = (options: DevRendererOptions): DevRenderer => {
  const timeout = options.timeout ?? RENDER_TIMEOUT
  // Lighthouse per page view, before any app's server render imports its core (each copy keeps the runtime it finds)
  installServerRuntimes()
  /**
   * The check of kept renders: per navigator module (a code change makes a new one), what each island's inputs
   * rendered last, as JSON text; the apps warned about, per module
   */
  const remembered = new WeakMap<object, Map<string, string>>()
  const warned = new WeakMap<object, true>()

  /** The beacons and routes the apps' source defines now, for the page view's Lighthouse and Helm */
  const note = async () => {
    const [beacons, routes] = await Promise.all([
      options.beacons?.().catch(() => undefined),
      options.routes?.().catch(() => undefined),
    ])
    if (options.beacons) noteBeacons(beacons)
    if (options.routes) noteRoutes(routes)
  }

  /**
   * The app's target, cargo and navigator for the page view. `carried`: the page view's cargo value from an earlier
   * call (no run; null: the call's context lists the app without one), else its cargo runs now
   */
  const prepare = async (
    app: string,
    signal: AbortSignal,
    carried?: { data: unknown } | null,
    imported?: (ok: boolean) => void,
  ): Promise<Prepared> => {
    const started = performance.now()
    const target = options.target(app)
    if (!target) return { app, ok: false, error: NOT_RUNNING(app), ms: 0 }
    // Its cargo once for the page view, while the navigator loads
    const cargo =
      carried !== undefined
        ? carried && Promise.resolve(carried)
        : target.cargo?.hasCargo(app)
          ? target.cargo.run(app)
          : undefined
    try {
      const runner = target.vite.environments.ssr.runner
      if (!runner) throw new Error(`${app}'s Vite server has no module runner for its SSR environment`)
      const importing = runner.import(target.navigator)
      // A streamed call's start part waits for the navigators, not the cargo
      void importing.then(
        (module) => imported?.(typeof (module.navigator as ServerNavigator | undefined)?.render === 'function'),
        () => imported?.(false),
      )
      const [module, run] = await within(signal, Promise.all([importing, cargo]))
      const navigator = module.navigator as ServerNavigator | undefined
      if (typeof navigator?.render !== 'function') throw new Error(NO_RENDER(app))
      return { app, ok: true, target, navigator, ...(run && { cargo: { data: run.data } }) }
    } catch (error) {
      imported?.(false)
      const run = cargo && (await within(signal, cargo).catch(() => undefined))
      return {
        app,
        ok: false,
        target,
        error: describe(error),
        ms: Math.round(performance.now() - started),
        ...(run && { cargo: { data: run.data } }),
        ...(cargo && !run && { cargoMissing: true as const }),
      }
    }
  }

  /**
   * Every island of the page view in one render scope, with each app's cargo and the Lighthouse state it starts from
   * (`state`: a call's context, by app), each island in a snapshot of its app's; Helm at the page's URL under `base`,
   * each app's loaders run first; and the state after the renders
   */
  const renderView = async (
    islands: ViewIsland[],
    preparing: Map<string, Promise<Prepared>>,
    signal: AbortSignal,
    page: {
      request?: Request
      url?: string
      base?: string
      state?: Record<string, Record<string, unknown>>
      timeout?: number
      /** `false`: the call says `cache: false` (its renders see the whole request) */
      cache?: boolean
    } = {},
    done?: (part: AppDone) => void,
  ): Promise<{ renders: ViewRender[]; state: PageState; prepared: Map<string, Prepared> }> => {
    const { request, url, base, state } = page
    const timedOut = () => (signal.aborted ? RENDER_TIMED_OUT(page.timeout ?? timeout) : undefined)
    // Each app's cargo as its preparation gives it (the object made up front: the scoped runtimes hold it)
    const scope: RenderScope = {
      cargo: {},
      ...(state && { state }),
      ...(url && { url }),
      ...(base !== undefined && { base }),
    }
    const headers = new Map<string, string>(request ? [...request.headers] : [])
    /**
     * What an island of an app whose renders a build keeps renders from, as the render service's key holds it (its
     * props and id, the page's origin, with routes its path, search, base and Helm data, its cargo, its Lighthouse
     * snapshot and the notes, the carried Pinia state, the request parts it varies on); undefined when one is not JSON
     */
    const keyOf = (island: ViewIsland, policy: SsrCachePolicy, routed: boolean) => {
      const app = island.app
      const inputs = islandInputs(scope, app)
      let at: URL | undefined
      try {
        at = url ? new URL(url) : undefined
      } catch {
        at = undefined
      }
      const route = routed
        ? [at ? `${at.pathname}${at.search}` : null, base ?? '', appRouteData(scope, app) ?? null]
        : null
      const carried = scope.state?.[app]
      const cookies = varyCookies(headers.get('cookie'), policy.vary?.cookies)
      try {
        return JSON.stringify([
          island.props ?? {},
          island.id ?? null,
          at?.origin ?? null,
          route,
          scope.cargo?.[app] ?? null,
          inputs?.snapshot ?? null,
          inputs?.notes ?? null,
          carried && Object.hasOwn(carried, PINIA_STATE) ? carried[PINIA_STATE] : null,
          (policy.vary?.headers ?? []).map((name) => headers.get(name) ?? null),
          (policy.vary?.cookies ?? []).map((name) => cookies[name] ?? null),
        ])
      } catch {
        return undefined
      }
    }
    /** Whether the island's render matches what the same inputs rendered before (remembered now); the warning once */
    const checked = (one: Prepared & { ok: true }, island: ViewIsland, made: { key: string; value: string }) => {
      const module = one.navigator as object
      let renders = remembered.get(module)
      if (!renders) remembered.set(module, (renders = new Map()))
      const before = renders.get(made.key)
      renders.delete(made.key)
      renders.set(made.key, made.value)
      if (renders.size > REMEMBERED) renders.delete(renders.keys().next().value!)
      if (before === undefined || before === made.value) return undefined
      if (!warned.has(module)) {
        warned.set(module, true)
        console.warn(`[mariner] ${NOT_CACHEABLE(island.app)}`)
      }
      return NOT_CACHEABLE(island.app)
    }
    /** One island, in a snapshot of its app's Lighthouse */
    const renderOne = async (one: Prepared, island: ViewIsland, index: number): Promise<ViewRender> => {
      if (!one.ok) return { ms: one.ms, error: timedOut() ?? one.error }
      const { navigator } = one
      const started = performance.now()
      // An app whose renders a build keeps sees the request its render service gives it (with routes, its path), and
      // what it renders is checked against what the same inputs rendered before
      const policy = page.cache === false ? undefined : options.cachePolicy?.(island.app)
      const routed = policy !== undefined && usesRoutes(scope, island.app)
      const seen = policy ? narrowedRequest(url, headers, policy.vary, routed) : request
      const key = policy && keyOf(island, policy, routed)
      try {
        const context: RenderContext = {
          signal,
          ...(island.id !== undefined && { id: island.id }),
          ...(seen && { request: seen }),
        }
        const info = { index, app: island.app, ...(island.id !== undefined && { id: island.id }) }
        // A redirect (a navigation while it rendered) leaves the island to the browser
        const { result, redirect, made } = await within(
          signal,
          renderIsland(scope, info, async () => {
            const before = renderRedirect(island.app)
            if (before) return { redirect: before }
            const result = await navigator.render!(island.props, context)
            const redirect = renderRedirect(island.app)
            // What it gave, for the check of kept renders (none when it read a route its key holds none of: the
            // render service never keeps it)
            let made: { key: string; value: string } | undefined
            if (key && !redirect && (routed || !usesRoutes(scope, island.app))) {
              try {
                const given = [result.html, result.head ?? null, islandState() ?? null]
                made = { key, value: JSON.stringify([...given, islandPinias(scope, island.app, index) ?? null]) }
              } catch {
                made = undefined
              }
            }
            return { result, redirect, made }
          }),
        )
        const ms = Math.round(performance.now() - started)
        if (redirect) return { error: REDIRECTED(redirect), redirect, ms }
        const varies = made && checked(one, island, made)
        return { html: result!.html, head: result!.head, ms, ...(varies && { varies }) }
      } catch (error) {
        return { ms: Math.round(performance.now() - started), error: timedOut() ?? describe(error) }
      }
    }
    // Each app's islands by their position: each app renders on its own, as soon as it is prepared (its routes, then
    // its islands), whatever the others are doing
    const positions = new Map<string, number[]>()
    islands.forEach((island, index) => positions.set(island.app, [...(positions.get(island.app) ?? []), index]))
    const renders: ViewRender[] = []
    await runRender(scope, async () => {
      await Promise.all(
        [...positions].map(async ([app, indexes]) => {
          const one = await preparing.get(app)!
          if (one.cargo) scope.cargo![app] = one.cargo.data
          // Its routes: its loaders for the URL
          if (one.ok) {
            await within(signal, prepareRoutes({ apps: [app], signal, ...(request && { request }) })).catch(() => {})
          }
          await Promise.all(
            indexes.map(async (index) => (renders[index] = await renderOne(one, islands[index]!, index))),
          )
          done?.({
            app,
            one,
            indexes,
            renders: indexes.map((index) => renders[index]!),
            state: pageState(scope, [app]),
          })
        }),
      )
    })
    // Every preparation is settled: in the page's app order
    const prepared = new Map<string, Prepared>()
    for (const [app, one] of preparing) prepared.set(app, await one)
    return { renders, state: pageState(scope), prepared }
  }

  /** Why a routed app's render failed (its router on the server), once per app */
  const routedNotes = (prepared: Map<string, Prepared>) => {
    const notes = new Map<string, string | undefined>()
    return (app: string) => {
      if (!notes.has(app)) {
        const target = prepared.get(app)?.target
        const router = target && routerOf(reachedModules(target.vite, target.navigator))
        notes.set(app, router && ROUTED_NOTE(app, router))
      }
      return notes.get(app)
    }
  }

  const render: PreviewRenderer['render'] = async (islands, { nonce, request, base }) => {
    const signal = AbortSignal.timeout(timeout)
    const apps = [...new Set(islands.map((island) => island.name))]
    // Each app's cargo and navigator, started at once outside the page view's scope
    const preparing = new Map(apps.map((app) => [app, prepare(app, signal)]))
    await note()
    // The preview page's URL under its base (`/_preview/app1/shop/42`) is the route its islands render
    const {
      renders: results,
      state,
      prepared,
    } = await renderView(
      islands.map((island) => ({ app: island.name, props: island.props, id: island.id })),
      preparing,
      signal,
      {
        ...(request && { url: request.url }),
        ...(request && { request: requestOf(request.url, headersOf(request)) }),
        ...(base !== undefined && { base }),
      },
    )

    const rendered = new Set(islands.filter((_, i) => results[i].html !== undefined).map((island) => island.name))
    const head: string[] = []
    for (const one of prepared.values()) {
      const modules = one.target ? reachedModules(one.target.vite, one.target.navigator) : []
      // Styled before any JS runs: the CSS the server render's modules import
      if (rendered.has(one.app)) head.push(...cssLinks(one.app, one.target!.vite, modules, options.origin, nonce))
      // The page view's cargo, once per app: the browser reads it instead of running the cargo again
      if (one.cargo) head.push(embeddedCargo(one.app, one.cargo.data))
    }
    // Each app's Lighthouse state: the page's Lighthouse starts from what they wrote
    head.push(...lighthouseParts(state, apps, nonce).head)
    const noteOf = routedNotes(prepared)
    const byId = new Map<string, IslandRender>()
    islands.forEach((island, i) => {
      const { head: own, ...result } = results[i]
      if (own) head.push(own)
      const note = result.error === undefined || result.redirect ? undefined : noteOf(island.name)
      const { redirect: _, ...shown } = result
      byId.set(island.id, note ? { ...shown, note } : shown)
    })
    return { head: head.map((tag) => `\n${tag}`).join(''), islands: byId }
  }

  const renderCall = async (
    call: RenderIslandsInput,
    {
      onStart,
      onApp,
      signal: outer,
      timeout: ms = timeout,
    }: DevCallOptions & { onStart?: (head: string) => void; onApp?: (part: RenderedApp) => void } = {},
  ): Promise<RenderIslandsResult> => {
    const input = checkRenderInput(call)
    const previous = decodeContexts(input.context)
    const listed = new Set(previous?.apps ?? [])
    const signal = outer ? AbortSignal.any([AbortSignal.timeout(ms), outer]) : AbortSignal.timeout(ms)
    const apps = [...new Set(input.islands.map((island) => island.app))]
    const nonce = input.nonce ?? ''
    const base = `${options.origin}${options.root ?? ''}`
    /** Each app's navigator imported (with a render), for a streamed call's start part; false past the timeout */
    const imports = new Map<string, Promise<boolean>>()
    // Each app's cargo and navigator, started at once outside the page view's scope
    const preparing = new Map(
      apps.map((app): [string, Promise<Prepared>] => {
        if (!options.target(app)) return [app, Promise.resolve({ app, ok: false, error: NOT_RUNNING(app), ms: 0 })]
        if (!options.renders(app)) return [app, Promise.resolve({ app, ok: false, error: NOT_SSR(app), ms: 0 })]
        // The call's cargo, for an app whose code reads the page view's: else its islands fall back (`src` kept)
        const sent = sentCargo(input, app)
        const mode = options.cargoMode?.(app)
        if (sent && options.cargoMode && !takesCallCargo(mode)) {
          const target = options.target(app)!
          return [app, Promise.resolve({ app, ok: false, target, error: CARGO_NOT_TAKEN(app, mode), ms: 0 })]
        }
        // The call's cargo, else (an app the context lists) its value as the page embedded it: no run
        const carried = sent
          ? { data: sent.value }
          : !listed.has(app)
            ? undefined
            : previous && Object.hasOwn(previous.cargo, app)
              ? { data: previous.cargo[app] }
              : null
        let imported: ((ok: boolean) => void) | undefined
        if (onStart && !listed.has(app)) {
          imports.set(
            app,
            new Promise<boolean>((resolve) => {
              imported = resolve
              signal.addEventListener('abort', () => resolve(false), { once: true })
            }),
          )
        }
        return [app, prepare(app, signal, carried, imported)]
      }),
    )
    // Streamed: the start part once the navigators are imported (no cargo, no render): each app's CSS modules and its
    // navigator.js, in first-island order, for the running ssr apps the context does not list
    if (onStart) {
      void Promise.all(apps.map(async (app) => ((await imports.get(app)) ? app : null))).then((ready) =>
        onStart(
          ready
            .flatMap((app) => {
              const target = app === null ? undefined : options.target(app)
              if (!app || !target) return []
              return [
                ...cssLinks(app, target.vite, reachedModules(target.vite, target.navigator), options.origin, nonce),
                modulePreload(`${base}/${app}/${FILES.navigator}.js`, nonce),
              ]
            })
            .join('\n'),
        ),
      )
    }
    await note()
    const request = requestOf(input.request?.url, headersOf(input.request))
    const notes = new Map<string, string | undefined>()
    /** Why a routed app's render failed (its router on the server), once per app */
    const noteOf = (one: Prepared) => {
      if (!notes.has(one.app)) {
        const router = one.target && routerOf(reachedModules(one.target.vite, one.target.navigator))
        notes.set(one.app, router && ROUTED_NOTE(one.app, router))
      }
      return notes.get(one.app)
    }

    /**
     * An app's part: new to the page view (its cargo came in time), the CSS its server modules import, on its Vite
     * server, and its cargo; its Lighthouse state; then what its renders gave. Its islands with their attributes
     */
    const parts = new Map<string, RenderedApp & { given: boolean; head: string; cargo?: { data: unknown } }>()
    const partOf = ({ app, one, indexes, renders, state }: AppDone) => {
      const head: string[] = []
      const given = !!one.target && !listed.has(app) && (one.ok || !one.cargoMissing)
      if (given) {
        // Streamed: the CSS is the start part's
        if (one.ok && !onStart)
          head.push(
            ...cssLinks(
              app,
              one.target.vite,
              reachedModules(one.target.vite, one.target.navigator),
              options.origin,
              nonce,
            ),
          )
        // The page's own cargo script (`embedded`): not a second one
        if (one.cargo && !input.embedded?.includes(app)) head.push(embeddedCargo(app, one.cargo.data, nonce))
      }
      head.push(...lighthouseParts(Object.hasOwn(state, app) ? { [app]: state[app]! } : {}, [app], nonce).head)
      for (const render of renders) if (render.head) head.push(render.head)
      const islands = indexes.map((index, i): RenderedIsland => {
        const island = input.islands[index]!
        const result = renders[i]!
        // The app's dev navigator.js: what the island loads in dev (no releases to pin)
        const attributes: Record<string, string> = one.target ? { src: `${base}/${app}/${FILES.navigator}.js` } : {}
        if (result.html !== undefined) attributes.ssr = ''
        const note = result.error === undefined || result.redirect ? undefined : noteOf(one)
        return {
          app,
          ...(island.id !== undefined && { id: island.id }),
          ...(result.html !== undefined && { html: result.html }),
          attributes,
          ms: result.ms,
          ...(result.error !== undefined && { error: note ? `${result.error}; ${note}` : result.error }),
          ...(result.redirect !== undefined && { redirect: result.redirect }),
        }
      })
      const part = { app, islands, head: head.join('\n'), given, ...(given && one.cargo && { cargo: one.cargo }) }
      parts.set(app, part)
      onApp?.({ app, islands, head: part.head })
    }

    const { state } = await renderView(
      input.islands.map((island) => ({ app: island.app, props: island.props ?? {}, id: island.id })),
      preparing,
      signal,
      {
        ...(request && { request }),
        ...(input.request?.url && { url: input.request.url }),
        ...(input.base !== undefined && { base: input.base }),
        ...(previous?.state && { state: previous.state }),
        timeout: ms,
        ...(input.cache === false && { cache: false }),
      },
      partOf,
    )

    // In the page's app order: one call per app, joined in that order, gives the same head
    const ordered = apps.map((app) => parts.get(app)!)
    const islands: RenderedIsland[] = []
    for (const part of ordered) {
      positionsOf(input.islands, part.app).forEach((index, i) => (islands[index] = part.islands[i]!))
    }
    const lighthouse = lighthouseParts(state, apps, nonce)
    const context: PageViewContext = {
      v: 1,
      releases: {},
      cargo: {
        ...previous?.cargo,
        ...Object.fromEntries(ordered.flatMap((part) => (part.cargo ? [[part.app, part.cargo.data]] : []))),
      },
      apps: [...new Set([...listed, ...ordered.filter((part) => part.given).map((part) => part.app)])],
      ...(Object.keys(lighthouse.state).length > 0 && { state: lighthouse.state }),
    }
    return {
      islands,
      head: ordered.flatMap((part) => (part.head ? [part.head] : [])).join('\n'),
      context: encodeContext(context),
      cacheControl: 'no-store',
      cookies: [],
    }
  }

  const renderIslands = (call: RenderIslandsInput, options: DevCallOptions = {}) => renderCall(call, options)

  const renderIslandsStream = (call: RenderIslandsInput, { signal, timeout: ms }: DevCallOptions = {}) => {
    const checked = checkStreamInput(call)
    return streamParts(
      (hooks, inner) => renderCall(checked, { ...hooks, signal: inner, ...(ms !== undefined && { timeout: ms }) }),
      signal,
    )
  }

  return { enabled: options.enabled, renders: options.renders, render, renderIslands, renderIslandsStream }
}
