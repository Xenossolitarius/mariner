// `mariner-fe/navigator/lit/server` (server rendering, experimental): the Lit adapter with `render`. The same
// `createLitNavigator` as `mariner-fe/navigator/lit`, so a server build of the app takes this entry in its place and
// the app's code does not change. Only this entry imports `@lit-labs/ssr`: the browser's never does. It comes first:
// Lit evaluates before the browser adapter's hydration support, which a server has no use for. A server build
// resolves Lit's packages to their Node builds (their `node` condition: elements over Lit's DOM shim)
import { render as litRender } from '@lit-labs/ssr'
import { collectResult } from '@lit-labs/ssr/lib/render-result.js'
import { createLitNavigator as createBrowserNavigator, type LitNavigatorOptions } from './lit'
import { clonableShadowRoots, type LitComponent, ownTag, rootTagBase, rootTemplate } from './lit-root'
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
export type { LitComponent, LitNavigatorOptions, LitProps } from './lit'
export type { IslandTagOptions } from './island-tag'

// An island inside a Lit app: the browser's directive, whose server render is its fallback
export { MarinerIsland, type MarinerIslandProps } from './lit'

/** `promise`, or the signal's reason once it aborted (Lit cannot stop a render: its result is dropped) */
const untilAborted = <T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> => {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/**
 * The component's HTML for `props`: the root template the browser hydrates, its element under the tag this process
 * gave the component (`mariner-{name}`: the server's registry is the process's, so another app or release with the
 * same name takes `mariner-{name}-2`), each element's shadow DOM as a declarative shadow root, clonable
 */
const renderApp = async (
  component: LitComponent,
  options: LitNavigatorOptions,
  props: AnyProps | undefined,
  context: RenderContext | undefined,
): Promise<RenderResult> => {
  const signal = context?.signal
  if (signal?.aborted) throw signal.reason
  const tag = ownTag(component, rootTagBase(options.name))
  const result = litRender(rootTemplate(tag, { props: { ...props }, mount: { app: options.name ?? null } }))
  return { html: clonableShadowRoots(await untilAborted(collectResult(result), signal)) }
}

/**
 * `createLitNavigator` with `render` (server rendering, experimental): `mount` and `hydrate` as in
 * `mariner-fe/navigator/lit`, and `render(props, context)` resolving to the component's HTML for `props`
 * (`@lit-labs/ssr`'s `render`, collected whole: each element's shadow DOM a declarative shadow root, Lit's markers
 * for `hydrate`). It rejects with the app's first error, and on `context.signal`'s abort. Lit has no head
 */
export const createLitNavigator = ((component: LitComponent, options?: LitNavigatorOptions) => {
  // Once, not an empty object in every render
  const own = options ?? {}
  const navigator: Navigator<AnyProps> = {
    ...(createBrowserNavigator(component, options) as Navigator<AnyProps>),
    render: (props, context) => renderApp(component, own, props, context),
  }
  return navigator
}) as typeof createBrowserNavigator
