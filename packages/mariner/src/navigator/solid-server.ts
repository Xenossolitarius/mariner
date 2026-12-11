// `mariner-fe/navigator/solid/server` (server rendering, experimental): the Solid adapter with `render`. The same
// `createSolidNavigator` as `mariner-fe/navigator/solid`, so a server build of the app takes this entry in its place and
// the app's code does not change. A server build resolves `solid-js` and `@solidjs/web` to Solid's server builds (the
// `worker` condition @solidjs/vite-plugin adds), which render the tree as HTML
import { type Component, createSignal } from 'solid-js'
import { renderToStream } from '@solidjs/web'
import { createSolidNavigator as createBrowserNavigator, type SolidNavigatorOptions } from './solid'
import { appTree, solidRenderId } from './solid-tree'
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
export type { SolidNavigatorOptions } from './solid'
export type { IslandTagOptions } from './island-tag'

// An island inside a Solid app: the browser's component, whose server render is its fallback
export { MarinerIsland, type MarinerIslandProps } from './solid'

/**
 * The component's HTML for `props` (and the head Solid gathered: `useHead`'s tags, its assets): the tree the browser
 * hydrates. Awaited whole (Solid's async resolved, `Loading` boundaries rendered with their content), without
 * Solid's scripts (no serialized values: what a component awaited it computes again while hydrating)
 */
const renderApp = async (
  component: Component<AnyProps>,
  options: SolidNavigatorOptions,
  props: AnyProps | undefined,
  context: RenderContext | undefined,
): Promise<RenderResult> => {
  const signal = context?.signal
  if (signal?.aborted) throw signal.reason
  const [current] = createSignal<AnyProps>({ ...props })
  // The browser's tree (the same owners: the same hydration keys), its boundary hearing nothing: Solid's `onError`
  // has the first error a boundary handled or the render failed with, which fails the render
  const tree = appTree(component, current, { app: options.name ?? null, hydrating: false })
  let failed: { error: unknown } | undefined
  let head = ''
  const renderId = solidRenderId(context?.id)
  const stream = renderToStream(tree, {
    noScripts: true,
    ...(renderId && { renderId }),
    ...(signal && { signal }),
    ...(context?.nonce && { nonce: context.nonce }),
    onHead: (html) => {
      head = html
    },
    onError: (error) => {
      failed ??= { error }
    },
  })
  // A thenable: the HTML once the render settled, `signal.reason` once it aborted
  const html = await new Promise<string>((resolve, reject) => {
    stream.then(resolve, reject)
  })
  if (failed) throw failed.error
  return { html, ...(head && { head }) }
}

/**
 * `createSolidNavigator` with `render` (server rendering, experimental): `mount` and `hydrate` as in
 * `mariner-fe/navigator/solid`, and `render(props, context)` resolving to the component's HTML for `props` (Solid's
 * `renderToStream`, awaited: its async resolved) and the head Solid gathered (`useHead`), its hydration keys and
 * `createUniqueId`s prefixed `solid-{context.id}-` (the island's `id`), so two islands of the app on a page differ and
 * `hydrate` claims them back. It rejects with the app's first error, and on `context.signal`'s abort
 */
export const createSolidNavigator = ((component: Component<AnyProps>, options?: SolidNavigatorOptions) => {
  // Once, not an empty object in every render
  const own = options ?? {}
  const navigator: Navigator<AnyProps> = {
    ...(createBrowserNavigator(component, options) as Navigator<AnyProps>),
    render: (props, context) => renderApp(component, own, props, context),
  }
  return navigator
}) as typeof createBrowserNavigator
