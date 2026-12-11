// The tree every Preact mount renders: the mount (`AppContext`), a root setting `useId`'s prefix (an error boundary in
// the browser), the component. The adapter (`mariner-fe/navigator/preact`) and its server entry (`/preact/server`)
// render the same tree, so what the server rendered is what hydrating finds
import { Component, type ComponentChildren, type ComponentType, type ErrorInfo, h } from 'preact'
import { AppContext, type PreactMount } from './preact-app'
import type { AnyProps } from './types'

/**
 * Preact's `useId` mask on a component (its mangled `_mask`, Preact 11): `[prefix, count]`. `useId` walks up from
 * its component to the nearest one holding a mask and gives `{prefix}-{count++}`; the tree's root gets `['P0', 0]`
 * when no component above has one
 */
type Masked = { __m?: [string, number] }

/**
 * `useId`'s prefix for one instance: `P-{id}` with the island's id (the target's in the browser, the render context's
 * on the server), so two instances on a page give other ids; Preact's own `P0` without one
 */
export const preactIdPrefix = (id: string | undefined) => (id ? `P-${id}` : 'P0')

export type RootProps = { ids: string; children?: ComponentChildren }

/**
 * The root of a server render: counts `useId`'s ids from `{ids}-0`, renders the app. No error boundary: the first
 * error fails the render (`preact-render-to-string` renders a boundary's fallback instead)
 */
export class IdRoot<P extends RootProps = RootProps> extends Component<P> {
  constructor(props: P) {
    super(props)
    // Once per instance: a later render would count from 0 again
    ;(this as Masked).__m = [props.ids, 0]
  }

  render() {
    return this.props.children
  }
}

export type BoundaryProps = RootProps & {
  /** The first commit, when it rendered the app */
  onMount: () => void
  /** A render, effect or lifecycle error; `mounted`: after the app's first commit */
  onError: (error: unknown, info: ErrorInfo | undefined, mounted: boolean) => void
  /** Hydrating: an element Preact created, finding none of its tag in the server's HTML (the vnode, what was there) */
  onMismatch?: (vnode: unknown, excess: (Node | null)[]) => void
}

/**
 * The root of every mount in the browser: `IdRoot`, and an error boundary catching what the app throws while
 * rendering and in its effects and lifecycles (`componentDidCatch`), rendering nothing after it
 */
export class Boundary extends IdRoot<BoundaryProps> {
  failed = false
  /** Committed with the app rendered */
  mounted = false

  componentDidMount() {
    if (this.failed) return
    this.mounted = true
    this.props.onMount()
  }

  componentDidCatch(error: unknown, info?: ErrorInfo) {
    if (this.failed) return
    this.failed = true
    this.props.onError(error, info, this.mounted)
    // A render queued: Preact takes the error as handled here
    this.forceUpdate()
  }

  render() {
    return this.failed ? null : this.props.children
  }
}

/**
 * The tree of one mount: the mount around it (the bindings attribute what it does to its app and know whether it
 * hydrates), the root (`IdRoot` or `Boundary`), the component with a copy of the props
 */
export const appTree = <P extends RootProps>(
  component: ComponentType<AnyProps>,
  props: AnyProps,
  mount: PreactMount,
  root: ComponentType<P>,
  rootProps: P,
) => h(AppContext.Provider, { value: mount }, h(root, rootProps, h(component, { ...props })))
