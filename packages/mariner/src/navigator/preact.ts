import { type ComponentType, hydrate as preactHydrate, options as preactOptions, render } from 'preact'
import { appName, knownAppName, measure, nextInstance, now, reportError } from './instrument'
import { ISLAND_ELEMENT } from './island-tag'
import type { PreactMount } from './preact-app'
import { appTree, Boundary, type BoundaryProps, preactIdPrefix } from './preact-tree'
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

// An island inside a Preact app (client-only), the same on the server
export { MarinerIsland, type MarinerIslandProps } from './preact-island'
export type { IslandTagOptions } from './island-tag'

export type PreactNavigatorOptions = {
  /**
   * The app's name in `mariner:error`, the performance measures (`mariner:{name}:mount`), Lighthouse and Helm.
   * Mariner's builds and `sail dev` give it the app's own name: set it only for another one. Without either, the
   * `name` of the `<mariner-island>` it mounts in, else `navigator`
   */
  name?: string
}

/** A vnode as Preact keeps it (mangled names, Preact 11): its parent and its component */
type InternalVNode = { __?: InternalVNode | null; __c?: unknown; type?: unknown }
type MismatchHook = (vnode: InternalVNode, excess: (Node | null)[]) => void

/** The mismatch hook this module put on Preact's options */
let watching: MismatchHook | undefined

/**
 * Preact's hook for an element hydration had to create, finding no node of its tag in the server's HTML (its
 * mangled `options._hydrationMismatch`; `preact/debug` logs it there): put on the options before a hydration, over
 * what is there (`preact/debug` replaces it without keeping the one before), and calling it. The mount whose tree
 * the element is in reports it
 */
const watchMismatches = () => {
  const hooks = preactOptions as { __m?: MismatchHook }
  if (watching && hooks.__m === watching) return
  const before = hooks.__m
  watching = hooks.__m = (vnode, excess) => {
    for (let at: InternalVNode | null | undefined = vnode; at; at = at.__) {
      if (at.__c instanceof Boundary) {
        at.__c.props.onMismatch?.(vnode, excess)
        break
      }
    }
    before?.(vnode, excess)
  }
}

/** A mismatch as an error: what Preact created, what the server's HTML had there (`preact/debug`'s words) */
const mismatchError = (vnode: InternalVNode, excess: (Node | null)[]) => {
  const found = excess.flatMap((node) => (node && 'localName' in node ? [(node as Element).localName] : []))
  const type = typeof vnode.type === 'string' ? vnode.type : 'node'
  return new Error(
    `Hydration mismatch: Preact created a <${type}> where the server's HTML has ${found.length > 0 ? found.map((name) => `<${name}>`).join(', ') : 'none'}`,
  )
}

/** The islands the app's server HTML holds itself: not those inside one of them, another app's */
const serverIslands = (element: Element) =>
  [...element.querySelectorAll(ISLAND_ELEMENT)].filter(
    (island) => island.parentElement!.closest(ISLAND_ELEMENT) === element.closest(ISLAND_ELEMENT),
  )

/**
 * One instance of the app on `target`: `mount` renders it (`render`), `hydrate` adopts the server's HTML
 * (`hydrate`). Everything else is the same
 */
const start = (
  component: ComponentType<AnyProps>,
  options: PreactNavigatorOptions,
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
  // nodes, so it keeps a copy of them as they were. Preact renders into the nodes a target holds (it takes one of
  // the same tag for an element): a mount starts on an empty target, the fallback's nodes left as they are
  const fallback = hydrating ? [...element.childNodes].map((node) => node.cloneNode(true)) : [...element.childNodes]
  if (!hydrating) element.replaceChildren()
  const begin = now()
  let mounted = true
  let leaving = false
  // The first commit: `ready` resolves then, or rejects when the first render failed
  let settle!: { resolve: () => void; reject: (error: unknown) => void }
  const ready = new Promise<void>((resolve, reject) => (settle = { resolve, reject }))
  // Handled here, so a page that never awaits it sees no unhandled rejection (whoever awaits it gets it)
  ready.catch(() => {})

  const fail = (phase: MountErrorPhase, error: unknown, info?: string) => {
    if (!mounted) return
    mounted = false
    report(phase, error, info)
    if (phase === first) settle.reject(error)
    // Preact is rendering: unmount the app once it is done, then show the fallback
    queueMicrotask(() => {
      try {
        render(null, element)
      } catch {
        // The fallback goes back either way
      }
      element.replaceChildren(...fallback)
    })
  }

  const boundary: BoundaryProps = {
    ids: preactIdPrefix(instanceId(element)),
    onMount: () => {
      measure(name, first, begin, instance, element)
      settle.resolve()
    },
    onError: (error, info, committed) => {
      const stack = info?.componentStack ?? ''
      // A cleanup that throws while the app unmounts
      if (leaving) report('unmount', error, stack)
      else fail(committed ? 'render' : first, error, stack)
    },
    // Hydrating: an element the server's HTML did not have (the app runs on)
    ...(hydrating && {
      onMismatch: (vnode, excess) => {
        if (mounted) report('hydrate', mismatchError(vnode as InternalVNode, excess), 'mismatch')
      },
    }),
  }
  // The mount around the tree: `mariner-fe/lighthouse/preact` and `mariner-fe/helm/preact` attribute what it does to
  // the app (only a name the page gave: `name`, the island's; else the page's, as `navigator` is no app) and know
  // it hydrates; `MarinerIsland` which of the server's islands wait for it. One object for the mount's life
  const mount: PreactMount = {
    app: knownAppName(options.name, element),
    hydrating,
    islands: new Set(hydrating ? serverIslands(element) : []),
  }
  const tree = (next: AnyProps) => appTree(component, next, mount, Boundary, boundary)

  try {
    if (hydrating) {
      watchMismatches()
      preactHydrate(tree(props ?? {}), element)
    } else {
      render(tree(props ?? {}), element)
    }
  } catch (error) {
    fail(first, error)
  } finally {
    // Preact hydrates in one pass: what renders from now on is the app's own
    mount.hydrating = false
  }

  return {
    ready,
    update(next) {
      if (!mounted) return
      const at = now()
      try {
        render(tree(next ?? {}), element)
      } catch (error) {
        report('update', error)
        return
      }
      // Preact renders at once: done unless the render failed
      if (mounted) measure(name, 'update', at, instance, element)
    },
    unmount() {
      if (!mounted) return
      mounted = false
      leaving = true
      // Unmounted before its first commit: nothing to wait for
      settle.resolve()
      const at = now()
      try {
        render(null, element)
      } catch (error) {
        report('unmount', error)
      }
      measure(name, 'unmount', at, instance, element)
    },
  }
}

/**
 * A navigator rendering a Preact component. Each `mount` renders `h(component, props)` into its target (Preact's
 * `render`), so a page can mount the component several times; `update` renders it again with the new props, and the
 * component keeps its state. Preact renders at once: the app is on the page when `mount()` returns, and `ready`
 * resolves then.
 *
 * It never takes the page down: the component renders inside an error boundary. A render, effect or lifecycle error
 * unmounts the app, puts back what the target held before `mount()` and dispatches a `mariner:error` event on the
 * target (phase `mount` before the first commit, `render` after it); `ready` rejects when the first render failed.
 * `mount()` throws only when the target matches nothing. It measures `mariner:{name}:mount`, `:update` and
 * `:unmount` (`performance.measure`).
 *
 * Server rendering (experimental): `hydrate(target, props)` starts the app on a target holding the HTML the server
 * rendered for these props (Preact's `hydrate`; `useId` gives what `render` gave on that island: each instance
 * counts from `P-{id}` with its target's `id`, as `render` does with its context's `id`) and adopts it; it measures
 * `mariner:{name}:hydrate`. An element Preact has to create, not finding its tag in the server's HTML, is a
 * `mariner:error` with `phase: 'hydrate'` and `info: 'mismatch'` (the app runs on; Preact fixes text without a word,
 * and keeps the server's attributes). When hydrating fails, the target gets the server's HTML back as it was.
 * `render` is in `mariner-fe/navigator/preact/server`, the same navigator for the server.
 *
 * Props are the component's (`function App(props: { title?: string })`), or given explicitly:
 * `createPreactNavigator<{ title?: string }>(App)`. Preact 11
 */
export function createPreactNavigator<Props extends object = Record<string, never>>(
  component: ComponentType<Props>,
  options: PreactNavigatorOptions = {},
): Navigator<Props> {
  const app = component as unknown as ComponentType<AnyProps>
  const navigator: Navigator<AnyProps> = {
    mount: (target, props) => start(app, options, target, props, false),
    hydrate: (target, props) => start(app, options, target, props, true),
  }
  return navigator as unknown as Navigator<Props>
}
