// The tree every React mount renders: the app's name (`AppContext`), an error boundary, the component. The
// adapter (`mariner-fe/navigator/react`) and its server entry (`/react/server`) render the same tree, so what the
// server rendered is what hydrating finds (React's `useId` counts every component above the app's)
import { Component, createElement, type ErrorInfo, type JSXElementConstructor, type ReactNode } from 'react'
import { AppContext } from './react-app'
import type { AnyProps } from './types'

export type BoundaryProps = {
  children?: ReactNode
  /** The first commit, when it rendered the app */
  onMount: () => void
  /** A later commit rendering the app */
  onUpdate: () => void
  /** A render or lifecycle error; `mounted`: after the app's first commit */
  onError: (error: unknown, info: ErrorInfo, mounted: boolean) => void
}

/**
 * The root of every mount: catches what the app throws while rendering, renders nothing after it. A server
 * render never commits, so its callbacks never run there
 */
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
 * The tree of one mount: the app's name around it (`mariner-fe/lighthouse/react` attributes what it does to the
 * app; null: the page's), the boundary, the component with a copy of the props
 */
export const appTree = (
  component: JSXElementConstructor<AnyProps>,
  props: AnyProps,
  app: string | null,
  boundary: BoundaryProps,
) =>
  createElement(
    AppContext.Provider,
    { value: app },
    createElement(Boundary, boundary, createElement(component, { ...props })),
  )
