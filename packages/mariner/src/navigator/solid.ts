import { type Component, createSignal, flush, onHydrationEnd } from 'solid-js'
import { hydrate as solidHydrate, render as solidRender } from '@solidjs/web'
import { appName, knownAppName, measure, nextInstance, now, reportError } from './instrument'
import type { SolidMount } from './solid-app'
import { appTree, solidRenderId } from './solid-tree'
import { instanceId, resolveTarget } from './target'
import type { AnyProps, MountErrorPhase, MountedNavigator, Navigator } from './types'

// The contract's types, from the adapter too: a navigator's declarations can name them by the module it imports
export type {
  AnyProps,
  MountErrorDetail,
  MountErrorPhase,
  MountedNavigator,
  Navigator,
  NavigatorErrorDetail,
  NavigatorErrorPhase,
  NavigatorProps,
  RenderContext,
  RenderResult,
} from './types'

// An island inside a Solid app (client-only), the same on the server
export { MarinerIsland, type MarinerIslandProps } from './solid-island'
export type { IslandTagOptions } from './island-tag'

export type SolidNavigatorOptions = {
  /**
   * The app's name in `mariner:error`, the performance measures (`mariner:{name}:mount`), Lighthouse and Helm.
   * Mariner's builds and `sail dev` give it the app's own name: set it only for another one. Without either, the
   * `name` of the `<mariner-island>` it mounts in, else `navigator`
   */
  name?: string
}

/**
 * Solid's hydration state on the page (`globalThis._$HY`, which its hydration script makes): the nodes hydrating
 * claimed (`completed`), the events to replay, the values a server serialized (`r`), and `done` once a hydration
 * ended (Solid's later `hydrate` calls then render)
 */
type HydrationState = {
  completed?: WeakSet<Node> | null
  events?: unknown[] | null
  r?: Record<string, unknown>
  done?: boolean
  fe?: () => void
}

/**
 * The page's hydration state, ready for one more hydration: made when no hydration script did (Mariner's server
 * renders write none), its `done` cleared (an island hydrates later than the page did), its claimed nodes and events
 * made again once Solid cleared them
 */
const hydrationState = (): HydrationState => {
  const page = globalThis as { _$HY?: HydrationState }
  const state = (page._$HY ??= { r: {}, fe() {} })
  state.done = false
  state.completed ??= new WeakSet()
  state.events ??= []
  state.r ??= {}
  return state
}

/** The server's nodes Solid hydrates: the elements whose key is this instance's (`_hk`, its `renderId` first) */
const serverNodes = (element: Element, renderId: string) => [
  ...element.querySelectorAll(renderId ? `[_hk^="${renderId.replace(/["\\]/g, '\\$&')}"]` : '[_hk]'),
]

/**
 * Solid's updates, applied at once (`flush`): the app is on the page, and what fails fails, when `mount` or `update`
 * returns. Inside one of Solid's own flushes (a mount started there: a navigator mounting another app) Solid applies
 * them as its flush goes on
 */
const settle = () => flush()

/**
 * One instance of the app on `target`: `mount` renders it (Solid's `render`), `hydrate` adopts the server's HTML
 * (Solid's `hydrate`). Everything else is the same
 */
const start = (
  component: Component<AnyProps>,
  options: SolidNavigatorOptions,
  target: string | Element,
  props: AnyProps | undefined,
  hydrating: boolean,
): MountedNavigator<AnyProps> => {
  const element = resolveTarget(target)
  const name = appName(options.name, element)
  const instance = nextInstance(name)
  const first: MountErrorPhase = hydrating ? 'hydrate' : 'mount'
  const report = (phase: MountErrorPhase, error: unknown, info?: string) =>
    reportError(element, { app: name, instance, phase, error, ...(info && { info }) })
  // What the target holds (a fallback, server HTML): shown again when the app fails. Hydrating adopts the server's
  // nodes, so it keeps a copy of them as they were. Solid renders after what a target holds: a mount starts on an
  // empty target, the fallback's nodes kept
  const fallback = hydrating ? [...element.childNodes].map((node) => node.cloneNode(true)) : [...element.childNodes]
  if (!hydrating) element.replaceChildren()
  const begin = now()
  // `starting` until the mount returned, `running` after it, `gone` once unmounted or failed
  let state: 'starting' | 'running' | 'gone' = 'starting'
  let failure: { error: unknown } | undefined
  let dispose: (() => void) | undefined

  /** The app is gone: disposed (its nodes removed) */
  const stop = () => {
    const running = dispose
    dispose = undefined
    running?.()
  }

  /** The app is broken: disposed, the fallback back on the target */
  const takeDown = () => {
    try {
      stop()
    } catch {
      // The fallback goes back either way
    }
    element.replaceChildren(...fallback)
  }

  // The boundary around the app (`Errored`): an error of a render, a computation or an effect once the app was
  // created. While it starts, the start fails with it; once it runs, it is a `render` error, and the app comes off
  // the page
  const onError = (error: unknown) => {
    if (state === 'starting') {
      failure ??= { error }
      return
    }
    if (state !== 'running') return
    state = 'gone'
    report('render', error)
    // Solid is flushing: dispose of the app once it is done
    queueMicrotask(takeDown)
  }

  // The props: one signal, replaced as a whole by `update` (made outside any owner: the instance's own)
  const [current, setCurrent] = createSignal<AnyProps>({ ...props })
  const mount: SolidMount = { app: knownAppName(options.name, element), hydrating }
  const tree = appTree(component, current, mount, onError)
  const renderId = solidRenderId(instanceId(element)) ?? ''

  /** One attempt: Solid's `render` (or `hydrate`) of the tree, its updates applied */
  const run = (attempt: () => () => void) => {
    failure = undefined
    try {
      dispose = attempt()
      settle()
    } catch (error) {
      failure ??= { error }
    }
  }
  const renderTree = () => run(() => solidRender(tree, element as HTMLElement))

  // Hydrating: the server's nodes, which a hydration that matched claimed all of
  let server: Element[] = []
  let claimed: WeakSet<Node> | null | undefined
  // Why hydrating failed when a mount then worked: server HTML Solid could not take
  let discarded: { error: unknown } | undefined
  // Hydrating a target that holds no server HTML of Solid's (no element with this instance's key): Solid would
  // create the app's nodes without putting them on the page. It is mounted in the content's place
  let foreign = false
  if (hydrating) {
    const page = hydrationState()
    claimed = page.completed
    server = serverNodes(element, renderId)
    foreign = server.length === 0 && (element.children.length > 0 || element.textContent.trim() !== '')
  }
  if (foreign) {
    mount.hydrating = false
    element.replaceChildren()
    renderTree()
  } else if (hydrating) {
    run(() => solidHydrate(tree, element as HTMLElement, { renderId }))
    // What Solid creates from now on is mounted, not hydrated
    mount.hydrating = false
    if (failure) {
      // An error while hydrating: the app's own, or HTML Solid could not take. As Svelte does when hydrating throws,
      // the app is mounted again in its place: an app that fails again failed
      discarded = failure
      try {
        stop()
      } catch {
        // Mounted again either way
      }
      element.replaceChildren()
      renderTree()
    }
  } else renderTree()
  mount.hydrating = false

  if (failure) {
    state = 'gone'
    takeDown()
    report(first, failure.error)
    return { update() {}, unmount() {} }
  }
  state = 'running'
  measure(name, first, begin, instance, element)

  /** The server's HTML did not match: the app runs on, rendered again (`discarded`: why) */
  const mismatch = (message: string) =>
    report('hydrate', new Error(message, discarded && { cause: discarded.error }), 'mismatch')
  if (foreign) {
    mismatch(
      "Hydration mismatch: the target holds no server HTML of Solid's (no element with the instance's hydration key)",
    )
  } else if (discarded) {
    mismatch("Hydration mismatch: Solid could not hydrate the server's HTML, the app was rendered again")
  } else if (hydrating && server.length > 0) {
    // Hydration ends once Solid's boundaries settled: a server node no part of the app claimed by then is HTML that
    // did not match (Solid created its own nodes, which the page does not show): the app is rendered again in its place
    onHydrationEnd(() => {
      if (state !== 'running' || server.every((node) => claimed?.has(node))) return
      try {
        stop()
      } catch {
        // Rendered again either way
      }
      element.replaceChildren()
      renderTree()
      if (failure) {
        state = 'gone'
        takeDown()
        report('hydrate', failure.error)
        return
      }
      mismatch("Hydration mismatch: the server's HTML did not match the app's, the app was rendered again")
    })
  }

  return {
    update(next) {
      if (state !== 'running') return
      const at = now()
      try {
        setCurrent({ ...next })
        settle()
      } catch (error) {
        report('update', error)
        return
      }
      if (state === 'running') measure(name, 'update', at, instance, element)
    },
    unmount() {
      if (state !== 'running') return
      state = 'gone'
      const at = now()
      try {
        stop()
      } catch (error) {
        report('unmount', error)
      }
      measure(name, 'unmount', at, instance, element)
    },
  }
}

/**
 * A navigator rendering a Solid 2 component. Each `mount` renders the component into its target (Solid's `render`,
 * the target's content replaced), so a page can mount it several times; `update` gives it new props (as a whole: a
 * key left out is gone; the component reads them through `props`, so what reads `props.title` follows), and the
 * component keeps its state. Solid's updates are applied at once (`flush`), so the app is on the page when `mount()`
 * returns.
 *
 * It never takes the page down: the component renders inside an error boundary (`Errored`: an error no boundary
 * takes would halt Solid's reactivity on the page). An error while it starts puts back what the target held before
 * `mount()` and dispatches a `mariner:error` event on the target (phase `mount`); an error of a render, computation or
 * effect later is phase `render`, and the app comes off the page the same way. `mount()` throws only when the target
 * matches nothing. It measures `mariner:{name}:mount`, `:update` and `:unmount` (`performance.measure`). The mount
 * (the app's name, whether it hydrates) is in a context the Solid bindings read.
 *
 * Server rendering (experimental): `hydrate(target, props)` starts the app on a target holding the HTML the server
 * rendered for these props (Solid's `hydrate`, its `renderId` `solid-{id}-` with the target's `id`, as the server's
 * was with the island's) and adopts it; it measures `mariner:{name}:hydrate`. Server HTML that does not match (a node
 * Solid did not claim once its hydration ended, or a hydration that threw) is rendered again in its place: a
 * `mariner:error` with `phase: 'hydrate'` and `info: 'mismatch'` (the app runs on). When hydrating fails, the target
 * gets the server's HTML back as it was. `render` is in `mariner-fe/navigator/solid/server`, the same navigator for
 * the server.
 *
 * Props are the component's (`Component<{ title?: string }>`), or given explicitly:
 * `createSolidNavigator<{ title?: string }>(App)`. Solid 2
 */
export function createSolidNavigator<Props extends object = Record<string, never>>(
  component: Component<Props>,
  options: SolidNavigatorOptions = {},
): Navigator<Props> {
  const app = component as unknown as Component<AnyProps>
  const navigator: Navigator<AnyProps> = {
    mount: (target, props) => start(app, options, target, props, false),
    hydrate: (target, props) => start(app, options, target, props, true),
  }
  return navigator as unknown as Navigator<Props>
}
