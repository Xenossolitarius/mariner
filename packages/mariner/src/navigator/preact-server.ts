// `mariner-fe/navigator/preact/server` (server rendering, experimental): the Preact adapter with `render`. The same
// `createPreactNavigator` as `mariner-fe/navigator/preact`, so a server build of the app takes this entry in its place
// and the app's code does not change. Only this entry imports `preact-render-to-string`: the browser's never does
import type { ComponentType } from 'preact'
import { renderToStringAsync } from 'preact-render-to-string'
import { createPreactNavigator as createBrowserNavigator, type PreactNavigatorOptions } from './preact'
import { appTree, IdRoot, preactIdPrefix } from './preact-tree'
import type { AnyProps, Navigator, RenderContext, RenderResult } from './types'

// The same types as the browser entry: a server build resolves the app's import of either to this one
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
export type { PreactNavigatorOptions } from './preact'
export type { IslandTagOptions } from './island-tag'

// An island inside a Preact app: the browser's component, whose server render is its fallback
export { MarinerIsland, type MarinerIslandProps } from './preact'

/** `promise`, or the signal's reason once it aborted (Preact cannot stop a render: its result is dropped) */
const untilAborted = <T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> => {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/** The component's HTML for `props`: the tree the browser hydrates, what it suspends on resolved */
const renderApp = async (
  component: ComponentType<AnyProps>,
  options: PreactNavigatorOptions,
  props: AnyProps | undefined,
  context: RenderContext | undefined,
): Promise<RenderResult> => {
  if (context?.signal?.aborted) throw context.signal.reason
  // The root has no error boundary: the app's first error rejects, the page keeps the island's fallback and the app
  // renders in the browser
  const tree = appTree(component, props ?? {}, { app: options.name ?? null, hydrating: false }, IdRoot, {
    ids: preactIdPrefix(context?.id),
  })
  return { html: await untilAborted(Promise.resolve(renderToStringAsync(tree)), context?.signal) }
}

/**
 * `createPreactNavigator` with `render` (server rendering, experimental): `mount` and `hydrate` as in
 * `mariner-fe/navigator/preact`, and `render(props, context)` resolving to the component's HTML for `props`
 * (`renderToStringAsync` from `preact-render-to-string`: what suspends, a lazy component, resolved first), its
 * `useId`s counted from `P-{context.id}` (the island's `id`), so `hydrate` finds them on that island. It rejects with
 * the app's first error, and on `context.signal`'s abort
 */
export const createPreactNavigator = ((component: ComponentType<AnyProps>, options?: PreactNavigatorOptions) => {
  // Once, not an empty object in every render
  const own = options ?? {}
  const navigator: Navigator<AnyProps> = {
    ...(createBrowserNavigator(component, options) as Navigator<AnyProps>),
    render: (props, context) => renderApp(component, own, props, context),
  }
  return navigator
}) as typeof createBrowserNavigator
