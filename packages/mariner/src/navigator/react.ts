import type { JSXElementConstructor } from 'react'
import { createRoot, hydrateRoot, type Root, type RootOptions } from 'react-dom/client'
import { appName, knownAppName, measure, nextInstance, now, reportError } from './instrument'
import { appTree, type BoundaryProps } from './react-tree'
import { instanceId, reactIdPrefix, resolveTarget } from './target'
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

// An island inside a React app (client-only), the same on the server
export { MarinerIsland, type MarinerIslandProps } from './react-island'
export type { IslandTagOptions } from './island-tag'

export type ReactNavigatorOptions = {
  /**
   * Options of every root the navigator creates (`identifierPrefix`, `onRecoverableError`, …), for `hydrateRoot`
   * too; the server entry's `render` uses its `identifierPrefix`. Each instance adds its id to `identifierPrefix`
   * (the target's `id`; on the server the render context's), so two instances' `useId`s differ
   */
  root?: RootOptions
  /**
   * The app's name in `mariner:error`, the performance measures (`mariner:{name}:mount`), Lighthouse and Helm.
   * Mariner's builds and `sail dev` give it the app's own name: set it only for another one. Without either, the
   * `name` of the `<mariner-island>` it mounts in, else `navigator`
   */
  name?: string
}

/** What holds an app's hydration: a router that must load first (`mariner-fe/helm/react-router`'s, a `lazy` route) */
const HOLDS = Symbol.for('mariner.hydration.holds')

/** The promises `app`'s hydration waits for (none: it hydrates at once) */
const holdsOf = (app: string | null) => {
  const all = (globalThis as Record<symbol, Map<string, Set<Promise<void>>> | undefined>)[HOLDS]
  const holds = app === null ? undefined : all?.get(app)
  return holds?.size ? Promise.all(holds) : undefined
}

/** React's own report of a recoverable error, when the app's root options have no `onRecoverableError` */
const reportRecoverable = (error: unknown) => {
  // The page's `reportError` (the window's, not the adapter's `mariner:error` helper of the same name)
  const report = (globalThis as { reportError?: (error: unknown) => void }).reportError
  if (typeof report === 'function') report(error)
  else console.error(error)
}

/**
 * One instance of the app on `target`: `mount` renders it (`createRoot`), `hydrate` adopts the server's HTML
 * (`hydrateRoot`). Everything else is the same
 */
const start = (
  component: JSXElementConstructor<AnyProps>,
  options: ReactNavigatorOptions,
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
  // What the target holds (a fallback, server HTML): shown again when the app fails. Hydrating adopts the
  // server's nodes (and renders over them when they do not match), so it keeps a copy of them as they were
  const fallback = hydrating ? [...element.childNodes].map((node) => node.cloneNode(true)) : [...element.childNodes]
  const begin = now()
  let root: Root | undefined
  let mounted = true
  /** When the update React has yet to commit was asked for (one measure for the updates of one commit) */
  let updating: number | undefined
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
    // React is committing: unmount the root once it is done, then show the fallback
    queueMicrotask(() => {
      try {
        root?.unmount()
      } catch {
        // The fallback goes back either way
      }
      element.replaceChildren(...fallback)
    })
  }

  const boundary: BoundaryProps = {
    onMount: () => {
      measure(name, first, begin, instance, element)
      settle.resolve()
    },
    onUpdate: () => {
      if (updating !== undefined) measure(name, 'update', updating, instance, element)
      updating = undefined
    },
    onError: (error, info, committed) => fail(committed ? 'render' : first, error, info.componentStack ?? ''),
  }
  // The app's name around the tree: `mariner-fe/lighthouse/react` attributes what it does to the app. Only a
  // name the page gave (`name`, the island's): without one the tree is the page's (unattributed), as
  // `navigator` is no app and its writes to a beacon its own app owns would be refused
  const lighthouseApp = knownAppName(options.name, element)
  const tree = (next: AnyProps) => appTree(component, next, lighthouseApp, boundary)
  // The root options, `useId`'s prefix with the target's id: two instances on a page give other ids, and the
  // server (given the island's id) gave these
  const rootOptions: RootOptions = {
    ...options.root,
    identifierPrefix: reactIdPrefix(options.root?.identifierPrefix, instanceId(element)),
  }

  const createRootNow = () => {
    try {
      if (hydrating) {
        // React renders over what does not match (or what threw while hydrating, when rendering again works) and
        // says so here: the app runs on
        const own = options.root?.onRecoverableError
        root = hydrateRoot(element, tree(props ?? {}), {
          ...rootOptions,
          onRecoverableError: (error, info) => {
            report('hydrate', error, 'mismatch')
            if (own) own(error, info)
            else reportRecoverable(error)
          },
        })
      } else {
        root = createRoot(element, rootOptions)
        root.render(tree(props ?? {}))
      }
    } catch (error) {
      fail(first, error)
    }
  }
  // Hydrating, the app's router may have to load first (a `lazy` route): the server's HTML is what it renders once
  // it did, so the root hydrates then (meanwhile the server's HTML stays)
  const hold = hydrating ? holdsOf(lighthouseApp) : undefined
  if (hold) void hold.then(() => mounted && createRootNow())
  else createRootNow()

  const update = (next: AnyProps | undefined): void => {
    if (!mounted) return
    // Hydration held: rendered once hydrated (an update before React hydrated makes it render the whole root again)
    if (!root)
      return void ready.then(
        () => update(next),
        () => {},
      )
    updating ??= now()
    try {
      root.render(tree(next ?? {}))
    } catch (error) {
      report('update', error)
    }
  }

  return {
    ready,
    update,
    unmount() {
      if (!mounted) return
      mounted = false
      // Unmounted before its first commit: nothing to wait for
      settle.resolve()
      const at = now()
      try {
        root?.unmount()
      } catch (error) {
        report('unmount', error)
      }
      measure(name, 'unmount', at, instance, element)
    },
  }
}

/**
 * A navigator rendering a React component. Each `mount` creates its own root (`createRoot`) and renders
 * `createElement(component, props)` into it, so a page can mount the component several times; `update`
 * renders it again with the new props, and the component keeps its state.
 *
 * It never takes the page down: the root renders the component inside an error boundary. A render or
 * lifecycle error (React still logs it) unmounts the app, puts back what the target held before `mount()`
 * and dispatches a `mariner:error` event on the target (phase `mount` before the first commit, `render`
 * after it). React renders after `mount()` returns, so the handle's `ready` says when the first render is
 * on the page: it resolves at the first commit and rejects when that render failed (after `mariner:error`);
 * `<mariner-island>` waits for it before `mariner-island:mount`. `mount()` throws only when the target
 * matches nothing. It measures `mariner:{name}:mount` and `:update` until React committed, and `:unmount`
 * (`performance.measure`).
 *
 * Server rendering (experimental): `hydrate(target, props)` starts the app on a target holding the HTML the
 * server rendered for these props (`hydrateRoot`, with the root options; `useId` matches when `render` had the
 * same `identifierPrefix` and, for a target with an `id`, that id as its context's `id`) and adopts it; `ready` and the measure (`mariner:{name}:hydrate`) are at its first commit.
 * What React recovers from (a mismatch: it renders over the server's HTML) is a `mariner:error` with
 * `phase: 'hydrate'` and `info: 'mismatch'`, and still goes to the root's `onRecoverableError`, else React's own
 * report; the app runs on. When hydrating fails, the target gets the server's HTML back as it was and `ready`
 * rejects. A router of the app's that must load before it renders (`mariner-fe/helm/react-router`'s, with a `lazy`
 * route) holds the hydration until it did, the server's HTML on the page meanwhile. `render` is in
 * `mariner-fe/navigator/react/server`, the same navigator for the server.
 *
 * Props are the component's (`function App(props: { title?: string })`), or given explicitly:
 * `createReactNavigator<{ title?: string }>(App)`. Wrap the component in a component of your own for
 * providers or `<StrictMode>`.
 */
export function createReactNavigator<Props extends object = Record<string, never>>(
  component: JSXElementConstructor<Props>,
  options: ReactNavigatorOptions = {},
): Navigator<Props> {
  const app = component as JSXElementConstructor<AnyProps>
  const navigator: Navigator<AnyProps> = {
    mount: (target, props) => start(app, options, target, props, false),
    hydrate: (target, props) => start(app, options, target, props, true),
  }
  return navigator as unknown as Navigator<Props>
}
