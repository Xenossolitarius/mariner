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
  type RenderedRest,
  type RenderedIsland,
  type RenderIslandsInput,
  type RenderIslandsResult,
  requestOf,
  sentCargo,
  type Submission,
  submissionOf,
  varyCookies,
} from '../render/call'
import type { HelmRoutes } from '../helm/types'
import type { PageBeacons } from '../lighthouse/page-beacons'
import {
  CARGO_NOT_TAKEN,
  cssLink,
  describeError as describe,
  embeddedCargo,
  IMPORT_FAILED,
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
  submissions,
  usesRoutes,
} from '../render/runtimes'
import { provideNavigator, renderIsland, type RenderScope, runRender } from '../render/scope'
import { afterTurn, checkStreamInput, drainRest, type RenderStreamPart, streamParts } from '../render/stream'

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
  routes?: () => Promise<HelmRoutes | undefined>
  /**
   * The app's render cache policy (its config's `ssr: { cache }`): its renders see the request a build's render
   * service gives them (the origin, the path only with routes, the headers and cookies its `vary` names), and an island
   * that renders other HTML or state for the same inputs as an earlier page view is warned about (a kept render would
   * show the earlier one). `sail dev` keeps no render
   */
  cachePolicy?: (app: string) => SsrCachePolicy | undefined
  /**
   * The other apps the app's code imports (`navigator:{app}`; `server-imports.ts` `importedApps`): a page view of it
   * loads each one's navigator from that app's own Vite server (its `ssr: true` needed) and runs its cargo, which its
   * code on the server reads; one in the app's shared fleet (the same Vite server) is in the app's own module graph,
   * its cargo run. None given: the apps import none
   */
  needs?: (app: string) => Promise<string[]>
}

/**
 * An app a page view's app needs: one it imports (its navigator module, from its own Vite server) or one of its shared
 * fleet whose code its graph holds (`bundle`), with its cargo for the page view
 */
type DevNeeded = {
  app: string
  kind: 'import' | 'bundle'
  target: DevRenderTarget
  module?: Record<string, unknown>
  cargo?: { data: unknown }
}

/**
 * What a page view loads once for every app of it: each app's cargo (`carried`: the call's or the context's value,
 * else a run) and navigator module (the modules it imports first), and the apps each app needs
 */
type PageNeeds = {
  cargoOf: (app: string, target: DevRenderTarget) => Promise<{ data: unknown } | undefined>
  moduleOf: (app: string, target: DevRenderTarget) => Promise<Record<string, unknown>>
  neededOf: (app: string) => Promise<{ needed: DevNeeded[] } | { error: string }>
  /**
   * Which app of the page view gives each app the others need its head part (its CSS when imported, its cargo): the
   * first in the page's order that needs it, unless it is an app of the page view itself (its own part gives them)
   */
  owners: (apps: string[]) => Promise<Map<string, NeedOwner>>
}

/** An app a page view's app needs, and through which app (the one importing it) */
type Need = { app: string; kind: DevNeeded['kind']; via: string }

/** The app of a page view giving a needed app's head part, and whether any app of it imports that app */
type NeedOwner = { by: string; kind: DevNeeded['kind'] }

type ServerNavigator = { render?: (props: AnyProps, context: RenderContext) => Promise<RenderResult> }

/** A routed app whose server render failed: what the panel says */
export const ROUTED_NOTE = (app: string, router: string) =>
  `${app} uses ${router}, which does not render on the server yet (Helm's defineRoutes tables, vue-router, React Router and TanStack Router for React do)`

/**
 * The routers whose modules on the server tell why a render failed (no window there). Not Helm itself (its
 * `defineRoutes` tables render on the server), vue-router (a router per page view), React Router or TanStack Router
 * for React (their server entries)
 */
const ROUTERS: [RegExp, string][] = [
  [/(?:^|\/node_modules\/)@tanstack\/(?!react-router(?:\/|$))[\w-]*router(?:\/|$)/, 'TanStack Router'],
]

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
  | {
      app: string
      ok: true
      target: DevRenderTarget
      navigator: ServerNavigator
      cargo?: { data: unknown }
      /** The apps its code needs, loaded for the page view */
      needed: DevNeeded[]
    }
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
type ViewRender = {
  html?: string
  head?: string
  error?: string
  redirect?: string
  ms: number
  varies?: string
  /** A call in order: what follows its first part (React's Suspense parts) */
  rest?: AsyncIterable<string>
}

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
type AppDone = {
  app: string
  one: Prepared
  indexes: number[]
  renders: ViewRender[]
  state: PageState
  /** Its router ran an action for the page's form */
  submitted?: boolean
}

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
   * A page view's loads, each once: every app's cargo (`carried(app)`: the call's or the context's value, `null` for
   * none; undefined: it runs), every navigator module (after the modules it imports, unless they import it back: its
   * code at module scope may read them), and the apps each app needs (`options.needs`, followed through the apps it
   * imports and its shared fleet's apps it holds)
   */
  const pageNeeds = (carried: (app: string) => { data: unknown } | null | undefined = () => undefined) => {
    const cargos = new Map<string, Promise<{ data: unknown } | undefined>>()
    const modules = new Map<string, Promise<Record<string, unknown>>>()
    const neededs = new Map<string, Promise<{ needed: DevNeeded[] } | { error: string }>>()
    const importsOf = (app: string) => options.needs?.(app).catch(() => []) ?? Promise.resolve([])
    const reaches = async (from: string, to: string, seen = new Set<string>()): Promise<boolean> => {
      if (from === to) return true
      if (seen.has(from)) return false
      seen.add(from)
      for (const other of await importsOf(from)) if (await reaches(other, to, seen)) return true
      return false
    }
    const closures = new Map<string, Promise<{ needs: Need[] } | { error: string }>>()
    /**
     * The apps an app's code needs, followed through the apps it imports and its shared fleet's apps its graph holds:
     * `import` (another Vite server: its navigator from there, its `ssr: true` needed) once any of them imports it,
     * else `bundle`; or why one cannot be (not running, no `ssr: true`)
     */
    const needsFor = (app: string) => {
      let found = closures.get(app)
      if (!found) {
        found = (async () => {
          const kinds = new Map<string, { kind: DevNeeded['kind']; via: string }>()
          const queue = [app]
          for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
            const from = options.target(at)
            for (const other of await importsOf(at)) {
              if (other === app) continue
              const target = options.target(other)
              if (!target) return { error: IMPORT_FAILED(at, other, NOT_RUNNING(other)) }
              // In the importer's shared fleet (its Vite server): in its module graph, as a fleet's build bundles it
              const kind = from && target.vite === from.vite ? 'bundle' : 'import'
              if (kind === 'import' && !options.renders(other))
                return { error: IMPORT_FAILED(at, other, NOT_SSR(other)) }
              const before = kinds.get(other)
              if (before && (before.kind === 'import' || kind === 'bundle')) continue
              kinds.set(other, { kind, via: at })
              queue.push(other)
            }
          }
          return { needs: [...kinds].map(([other, { kind, via }]) => ({ app: other, kind, via })) }
        })()
        closures.set(app, found)
      }
      return found
    }
    const needs: PageNeeds = {
      cargoOf: (app, target) => {
        let found = cargos.get(app)
        if (!found) {
          const value = carried(app)
          found =
            value !== undefined
              ? Promise.resolve(value ?? undefined)
              : target.cargo?.hasCargo(app)
                ? target.cargo.run(app).then((run) => run && { data: run.data })
                : Promise.resolve(undefined)
          cargos.set(app, found)
        }
        return found
      },
      moduleOf: (app, target) => {
        let found = modules.get(app)
        if (!found) {
          found = (async () => {
            const runner = target.vite.environments.ssr.runner
            if (!runner) throw new Error(`${app}'s Vite server has no module runner for its SSR environment`)
            const first = await importsOf(app)
            await Promise.allSettled(
              first.map(async (other) => {
                const at = options.target(other)
                if (!at || at.vite === target.vite || (await reaches(other, app))) return
                await needs.moduleOf(other, at)
              }),
            )
            const module = await runner.import(target.navigator)
            provideNavigator(app, module)
            return module
          })()
          modules.set(app, found)
        }
        return found
      },
      neededOf: (app) => {
        let found = neededs.get(app)
        if (!found) {
          found = (async () => {
            const closure = await needsFor(app)
            if ('error' in closure) return closure
            const loaded = await Promise.all(
              closure.needs.map(async ({ app: other, kind, via }): Promise<DevNeeded | { error: string }> => {
                const target = options.target(other)!
                try {
                  const [module, cargo] = await Promise.all([
                    kind === 'import' ? needs.moduleOf(other, target) : undefined,
                    needs.cargoOf(other, target),
                  ])
                  return { app: other, kind, target, ...(module && { module }), ...(cargo && { cargo }) }
                } catch (error) {
                  return { error: IMPORT_FAILED(via, other, describe(error)) }
                }
              }),
            )
            const failed = loaded.find((one): one is { error: string } => 'error' in one)
            return failed ?? { needed: loaded as DevNeeded[] }
          })()
          neededs.set(app, found)
        }
        return found
      },
      owners: async (apps) => {
        const own = new Set(apps)
        const owner = new Map<string, NeedOwner>()
        for (const [app, closure] of await Promise.all(apps.map(async (app) => [app, await needsFor(app)] as const))) {
          if ('error' in closure) continue
          for (const need of closure.needs) {
            if (own.has(need.app)) continue
            const before = owner.get(need.app)
            if (!before) owner.set(need.app, { by: app, kind: need.kind })
            // Its CSS once an app imports it (a bundled app's CSS modules are in the graph of the app bundling it)
            else if (need.kind === 'import') before.kind = 'import'
          }
        }
        return owner
      },
    }
    return needs
  }

  /**
   * The app's target, cargo, navigator and the apps it needs for the page view (`needs`: the page view's loads; its
   * cargo the context's or the call's value when it gives one, else a run)
   */
  const prepare = async (
    app: string,
    signal: AbortSignal,
    needs: PageNeeds,
    imported?: (ok: boolean, needed?: DevNeeded[]) => void,
  ): Promise<Prepared> => {
    const started = performance.now()
    const target = options.target(app)
    if (!target) return { app, ok: false, error: NOT_RUNNING(app), ms: 0 }
    // Its cargo once for the page view, while the navigator loads
    const cargo = needs.cargoOf(app, target)
    const needing = needs.neededOf(app)
    try {
      const importing = needs.moduleOf(app, target)
      // A streamed call's start part waits for the navigators, not the cargo
      void Promise.all([importing, needing]).then(
        ([module, found]) =>
          imported?.(
            typeof (module.navigator as ServerNavigator | undefined)?.render === 'function' && 'needed' in found,
            'needed' in found ? found.needed : undefined,
          ),
        () => imported?.(false),
      )
      const [module, run, found] = await within(signal, Promise.all([importing, cargo, needing]))
      const navigator = module.navigator as ServerNavigator | undefined
      if (typeof navigator?.render !== 'function') throw new Error(NO_RENDER(app))
      if ('error' in found) throw new Error(found.error)
      return { app, ok: true, target, navigator, ...(run && { cargo: { data: run.data } }), needed: found.needed }
    } catch (error) {
      imported?.(false)
      const run = await within(signal, cargo).catch(() => undefined)
      return {
        app,
        ok: false,
        target,
        error: describe(error),
        ms: Math.round(performance.now() - started),
        ...(run && { cargo: { data: run.data } }),
        ...(!run && target.cargo?.hasCargo(app) && signal.aborted && { cargoMissing: true as const }),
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
      /** A streamed call in order: the renders may give their HTML in parts (not an app keeping its renders) */
      parts?: { nonce?: string }
      /** The form the page answers: its route's action runs first */
      submission?: Submission
    } = {},
    done?: (part: AppDone) => void | Promise<void>,
  ): Promise<{
    renders: ViewRender[]
    state: PageState
    prepared: Map<string, Prepared>
    /** What the form's action set (`Set-Cookie` values) */
    cookies: readonly string[]
  }> => {
    const { request, url, base, state, submission } = page
    const timedOut = () => (signal.aborted ? RENDER_TIMED_OUT(page.timeout ?? timeout) : undefined)
    // Each app's cargo as its preparation gives it (the object made up front: the scoped runtimes hold it)
    const scope: RenderScope = {
      cargo: {},
      navigators: {},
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
          ...(page.parts && !policy && { stream: true, ...(page.parts.nonce && { nonce: page.parts.nonce }) }),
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
        const rest = result?.rest
        if (rest && (redirect || !context.stream)) {
          // Not asked for (or no use): stopped
          void Promise.resolve(rest[Symbol.asyncIterator]().return?.()).catch(() => {})
        }
        if (redirect) return { error: REDIRECTED(redirect), redirect, ms }
        const varies = made && checked(one, island, made)
        return {
          html: result!.html,
          head: result!.head,
          ms,
          ...(varies && { varies }),
          ...(rest && context.stream && { rest }),
        }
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
          // The apps its code needs: their cargo and modules, which its code reads while it renders
          for (const need of one.ok ? one.needed : []) {
            if (need.cargo) scope.cargo![need.app] = need.cargo.data
            if (need.module) scope.navigators![need.app] = need.module
          }
          // Its routes: its loaders for the URL
          if (one.ok) {
            const routes = { apps: [app], signal, ...(request && { request }), ...(submission && { submission }) }
            await within(signal, prepareRoutes(routes)).catch(() => {})
          }
          await Promise.all(
            indexes.map(async (index) => (renders[index] = await renderOne(one, islands[index]!, index))),
          )
          await done?.({
            app,
            one,
            indexes,
            renders: indexes.map((index) => renders[index]!),
            state: pageState(scope, [app]),
            ...(submissions(scope)?.apps.has(app) && { submitted: true }),
          })
        }),
      )
    })
    // Every preparation is settled: in the page's app order
    const prepared = new Map<string, Prepared>()
    for (const [app, one] of preparing) prepared.set(app, await one)
    return { renders, state: pageState(scope), prepared, cookies: submissions(scope)?.cookies ?? [] }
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

  /** The apps an app of the page view needs whose head part it gives (`owner`), and whether one imports each */
  const ownedNeeds = (one: Prepared, owner: Map<string, NeedOwner>) =>
    one.ok ? one.needed.flatMap((need) => (owner.get(need.app)?.by === one.app ? [need] : [])) : []
  /**
   * An app's CSS modules on its Vite server when an app of the page view imports it (a bundled app's are in the graph
   * of the app bundling it), linked under the name of the app giving them: the dev client removes them once that app
   * mounts (the imported app's styles are then its Vite's own, which the importer's code loaded)
   */
  const neededCss = (app: string, need: DevNeeded, owner: Map<string, NeedOwner>, nonce: string | undefined) =>
    owner.get(need.app)?.kind === 'import'
      ? cssLinks(app, need.target.vite, reachedModules(need.target.vite, need.target.navigator), options.origin, nonce)
      : []

  const render: PreviewRenderer['render'] = async (islands, { nonce, request, base }) => {
    const signal = AbortSignal.timeout(timeout)
    const apps = [...new Set(islands.map((island) => island.name))]
    // Each app's cargo and navigator, started at once outside the page view's scope
    const needs = pageNeeds()
    const preparing = new Map(apps.map((app) => [app, prepare(app, signal, needs)]))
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
    const owner = await needs.owners(apps)
    for (const one of prepared.values()) {
      const modules = one.target ? reachedModules(one.target.vite, one.target.navigator) : []
      // Styled before any JS runs: the CSS the server render's modules import
      if (rendered.has(one.app)) head.push(...cssLinks(one.app, one.target!.vite, modules, options.origin, nonce))
      // The page view's cargo, once per app: the browser reads it instead of running the cargo again
      if (one.cargo) head.push(embeddedCargo(one.app, one.cargo.data))
      // The apps its code needs: the CSS of those it imports (its HTML holds theirs), their cargo
      for (const need of ownedNeeds(one, owner)) {
        if (rendered.has(one.app)) head.push(...neededCss(one.app, need, owner, nonce))
        if (need.cargo) head.push(embeddedCargo(need.app, need.cargo.data))
      }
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
      onRest,
      signal: outer,
      timeout: ms = timeout,
    }: DevCallOptions & {
      onStart?: (head: string) => void
      onApp?: (part: RenderedApp) => void
      onRest?: (part: RenderedRest) => void
    } = {},
  ): Promise<RenderIslandsResult> => {
    const input = checkRenderInput(call)
    const previous = decodeContexts(input.context)
    const listed = new Set(previous?.apps ?? [])
    const signal = outer ? AbortSignal.any([AbortSignal.timeout(ms), outer]) : AbortSignal.timeout(ms)
    const apps = [...new Set(input.islands.map((island) => island.app))]
    const nonce = input.nonce ?? ''
    const base = `${options.origin}${options.root ?? ''}`
    /**
     * Each app's cargo for the page view: the call's, for an app whose code reads the page view's (an app the call
     * renders that cannot take it is refused below; one only needed runs its own); else, for an app the context lists,
     * its value as the page embedded it (`null`: none), no run; undefined: it runs
     */
    const carriedOf = (app: string) => {
      const sent = sentCargo(input, app)
      if (sent && (!options.cargoMode || takesCallCargo(options.cargoMode(app)))) return { data: sent.value }
      if (!listed.has(app)) return undefined
      return previous && Object.hasOwn(previous.cargo, app) ? { data: previous.cargo[app] } : null
    }
    const needs = pageNeeds(carriedOf)
    const owners = needs.owners(apps)
    /**
     * Each app's navigator imported (with a render) and the apps it needs, for a streamed call's start part; false
     * past the timeout or when it cannot render
     */
    const imports = new Map<string, Promise<DevNeeded[] | false>>()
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
        let imported: ((ok: boolean, needed?: DevNeeded[]) => void) | undefined
        if (onStart && !listed.has(app)) {
          imports.set(
            app,
            new Promise<DevNeeded[] | false>((resolve) => {
              imported = (ok, needed) => resolve(ok ? (needed ?? []) : false)
              signal.addEventListener('abort', () => resolve(false), { once: true })
            }),
          )
        }
        return [app, prepare(app, signal, needs, imported)]
      }),
    )
    // Streamed: the start part once the navigators are imported (no cargo, no render): each app's CSS modules and its
    // navigator.js, in first-island order, for the running ssr apps the context does not list, and the CSS modules of
    // the apps it imports whose head part it gives
    /**
     * Streamed: a turn of the event loop after the start part, before the call's first render, as the render service's
     * `started`. A render is synchronous work on this thread, and what the start part's reader wrote meanwhile (the
     * render endpoint's start line; `sail dev --proxy`'s page up to its first island) would wait in the socket until
     * the renders' task ended. So an app whose navigator is ready renders once the start part went out, not while
     * another app's navigator loads. Buffered calls and the preview pages render as before
     */
    let started: Promise<void> | undefined
    if (onStart) {
      let gave!: () => void
      started = new Promise<void>((resolve) => (gave = resolve))
      const turned = () => afterTurn(gave)
      void Promise.all([Promise.all(apps.map(async (app) => [app, await imports.get(app)] as const)), owners]).then(
        ([ready, owner]) => {
          try {
            const early: string[] = []
            for (const [app, needed] of ready) {
              const target = options.target(app)
              if (!needed || !target) continue
              early.push(
                ...cssLinks(app, target.vite, reachedModules(target.vite, target.navigator), options.origin, nonce),
                modulePreload(`${base}/${app}/${FILES.navigator}.js`, nonce),
              )
              for (const need of needed) {
                if (owner.get(need.app)?.by === app && !listed.has(need.app))
                  early.push(...neededCss(app, need, owner, nonce))
              }
            }
            onStart(early.join('\n'))
          } finally {
            turned()
          }
        },
        turned,
      )
    }
    await note()
    const headers = headersOf(input.request)
    const request = requestOf(input.request?.url, headers)
    const submission = submissionOf(input.request, headers)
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
    /** In order: the islands' rests being given; the call ends once they did */
    const rests: Promise<void>[] = []
    const parts = new Map<
      string,
      RenderedApp & { given: boolean; head: string; cargo?: { data: unknown }; gave: DevNeeded[] }
    >()
    const partOf = async ({ app, one, indexes, renders, state, submitted }: AppDone) => {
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
      // The apps its code needs whose head part no other app of the call gives: the CSS of those it imports (its HTML
      // holds theirs; streamed, the start part's) and their cargo, which their code in the browser reads
      const gave: DevNeeded[] = []
      if (one.ok && one.needed.length > 0) {
        const owner = await owners
        for (const need of ownedNeeds(one, owner)) {
          gave.push(need)
          if (listed.has(need.app)) continue
          if (!onStart) head.push(...neededCss(app, need, owner, nonce))
          if (need.cargo && !input.embedded?.includes(need.app))
            head.push(embeddedCargo(need.app, need.cargo.data, nonce))
        }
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
          ...(submitted && { submitted: true as const }),
          ...(result.rest && island.id !== undefined && { rest: true as const }),
        }
      })
      const part = {
        app,
        islands,
        head: head.join('\n'),
        given,
        gave,
        ...(given && one.cargo && { cargo: one.cargo }),
      }
      parts.set(app, part)
      onApp?.({ app, islands, head: part.head })
      // In order: each island's rest after it, piece by piece (the call ends once every rest did)
      indexes.forEach((index, i) => {
        const { rest } = renders[i]!
        const id = input.islands[index]!.id
        if (!rest || id === undefined) return
        rests.push(
          drainRest(rest, signal, (html) => onRest?.({ app, id, html })).then((error) =>
            onRest?.({ app, id, html: '', last: true, ...(error !== undefined && { error }) }),
          ),
        )
      })
    }

    const { state, cookies } = await renderView(
      input.islands.map((island) => ({ app: island.app, props: island.props ?? {}, id: island.id })),
      started ? new Map([...preparing].map(([app, one]) => [app, started.then(() => one)])) : preparing,
      signal,
      {
        ...(request && { request }),
        ...(input.request?.url && { url: input.request.url }),
        ...(input.base !== undefined && { base: input.base }),
        ...(previous?.state && { state: previous.state }),
        timeout: ms,
        // A form's page is never kept, nor taken as kept: its renders see the whole request
        ...((input.cache === false || submission) && { cache: false }),
        ...(submission && { submission }),
        ...(onApp && input.inOrder === true && { parts: { nonce } }),
      },
      partOf,
    )
    // In order: the islands' rests, within the call's timeout
    if (rests.length > 0) await Promise.all(rests)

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
      // The apps the call's apps needed too: the next call gives their head part no more, and takes their cargo
      cargo: {
        ...previous?.cargo,
        ...Object.fromEntries(
          ordered.flatMap((part) => [
            ...(part.cargo ? [[part.app, part.cargo.data] as const] : []),
            ...part.gave.flatMap((need) => (need.cargo ? [[need.app, need.cargo.data] as const] : [])),
          ]),
        ),
      },
      apps: [
        ...new Set([
          ...listed,
          ...ordered.flatMap((part) => [...(part.given ? [part.app] : []), ...part.gave.map((need) => need.app)]),
        ]),
      ],
      ...(Object.keys(lighthouse.state).length > 0 && { state: lighthouse.state }),
    }
    return {
      islands,
      head: ordered.flatMap((part) => (part.head ? [part.head] : [])).join('\n'),
      context: encodeContext(context),
      cacheControl: 'no-store',
      cookies: [...cookies],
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
