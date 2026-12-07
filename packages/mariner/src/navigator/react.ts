import { Component, createElement, type ErrorInfo, type JSXElementConstructor, type ReactNode } from 'react'
import { createRoot, type Root, type RootOptions } from 'react-dom/client'
import { appName, knownAppName, measure, nextInstance, now, reportError } from './instrument'
import { AppContext } from './react-app'
import { resolveTarget } from './target'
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
} from './types'

export type ReactNavigatorOptions = {
  /** Options of every root the navigator creates (`identifierPrefix`, `onRecoverableError`, …) */
  root?: RootOptions
  /**
   * The app's name in `mariner:error` and the performance measures (`mariner:{name}:mount`). Without it,
   * the `name` of the `<mariner-island>` it mounts in, else `navigator`
   */
  name?: string
}

type BoundaryProps = {
  children?: ReactNode
  /** The first commit, when it rendered the app */
  onMount: () => void
  /** A later commit rendering the app */
  onUpdate: () => void
  /** A render or lifecycle error; `mounted`: after the app's first commit */
  onError: (error: unknown, info: ErrorInfo, mounted: boolean) => void
}

/** The root of every mount: catches what the app throws while rendering, renders nothing after it */
class Boundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false }
  /** Committed with the app rendered */
  mounted = false

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidMount() {
    if (this.state.failed) return
    this.mounted = true
    this.props.onMount()
  }

  componentDidUpdate() {
    if (!this.state.failed) this.props.onUpdate()
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    this.props.onError(error, info, this.mounted)
  }

  render() {
    return this.state.failed ? null : this.props.children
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
 * Props are the component's (`function App(props: { title?: string })`), or given explicitly:
 * `createReactNavigator<{ title?: string }>(App)`. Wrap the component in a component of your own for
 * providers or `<StrictMode>`.
 */
export function createReactNavigator<Props extends object = Record<string, never>>(
  component: JSXElementConstructor<Props>,
  options: ReactNavigatorOptions = {},
): Navigator<Props> {
  const navigator: Navigator<AnyProps> = {
    mount(target, props) {
      const element = resolveTarget(target)
      const name = appName(options.name, element)
      const instance = nextInstance(name)
      const report = (phase: MountErrorPhase, error: unknown, info?: string) =>
        reportError(element, { app: name, instance, phase, error, ...(info && { info }) })
      // What the target holds (a fallback, server HTML): shown again when the app fails
      const fallback = [...element.childNodes]
      const start = now()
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
        if (phase === 'mount') settle.reject(error)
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
          measure(name, 'mount', start, instance, element)
          settle.resolve()
        },
        onUpdate: () => {
          if (updating !== undefined) measure(name, 'update', updating, instance, element)
          updating = undefined
        },
        onError: (error, info, committed) => fail(committed ? 'render' : 'mount', error, info.componentStack ?? ''),
      }
      // The app's name around the tree: `mariner-fe/lighthouse/react` attributes what it does to the app. Only a
      // name the page gave (`name`, the island's): without one the tree is the page's (unattributed), as
      // `navigator` is no app and its writes to a beacon its own app owns would be refused
      const lighthouseApp = knownAppName(options.name, element)
      const render = (next: AnyProps) =>
        root?.render(
          createElement(
            AppContext.Provider,
            { value: lighthouseApp },
            createElement(Boundary, boundary, createElement(component as JSXElementConstructor<AnyProps>, { ...next })),
          ),
        )

      try {
        root = createRoot(element, options.root)
        render(props ?? {})
      } catch (error) {
        fail('mount', error)
      }

      const handle: MountedNavigator<AnyProps> = {
        ready,
        update(next) {
          if (!mounted) return
          updating ??= now()
          try {
            render(next ?? {})
          } catch (error) {
            report('update', error)
          }
        },
        unmount() {
          if (!mounted) return
          mounted = false
          // Unmounted before its first commit: nothing to wait for
          settle.resolve()
          const begin = now()
          try {
            root?.unmount()
          } catch (error) {
            report('unmount', error)
          }
          measure(name, 'unmount', begin, instance, element)
        },
      }
      return handle
    },
  }
  return navigator as unknown as Navigator<Props>
}
