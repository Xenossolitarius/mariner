// `mariner-fe/navigator/svelte/server` (server rendering, experimental): the Svelte adapter with `render`. The same
// `createSvelteNavigator` as `mariner-fe/navigator/svelte`, so a server build of the app takes this entry in its place
// and the app's code does not change. Only this entry imports `svelte/server`: the browser's never does
import type { Component } from 'svelte'
import { render as svelteRender } from 'svelte/server'
import MarinerRoot from 'mariner-fe/navigator/svelte/MarinerRoot.svelte'
import { createSvelteNavigator as createBrowserNavigator, type SvelteNavigatorOptions } from './svelte'
import { mountContext } from './svelte-app'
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
export type { SvelteNavigatorOptions } from './svelte'
export type { IslandTagOptions } from './island-tag'

// An island inside a Svelte app: the browser's component, whose server render is its fallback
export { MarinerIsland, type MarinerIslandProps } from './svelte'

/**
 * Svelte's `idPrefix` for one server render (`$props.id()`: `{prefix}-s1`; hydrating reads the server's ids from its
 * HTML): `S-` and the instance's id, without the `--` Svelte refuses in a prefix. None without an id (`s1`). Here, not
 * in the chunk every adapter shares
 */
const svelteIdPrefix = (id: string | undefined) => (id ? `S-${id.replace(/-{2,}/g, '-')}` : undefined)

const root = MarinerRoot as unknown as Component<{ app: Component<AnyProps>; initial: AnyProps }>

/** `promise`, or the signal's reason once it aborted (Svelte cannot stop a render: its result is dropped) */
const untilAborted = <T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> => {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/** The component's HTML for `props` (and its `<svelte:head>`): the tree the browser hydrates */
const renderApp = async (
  component: Component<AnyProps>,
  options: SvelteNavigatorOptions,
  props: AnyProps | undefined,
  context: RenderContext | undefined,
): Promise<RenderResult> => {
  if (context?.signal?.aborted) throw context.signal.reason
  // Mariner's root without its `onerror`: the app's first error rejects, the page keeps the island's fallback and the
  // app renders in the browser
  const idPrefix = svelteIdPrefix(context?.id)
  const output = svelteRender(root, {
    props: { app: component, initial: { ...props } },
    context: mountContext(options.context, { app: options.name ?? null, hydrating: false }),
    ...(idPrefix && { idPrefix }),
  })
  // Svelte renders at once, or (its async mode) once what the components await is in: either way a promise
  const { head, body } = await untilAborted(Promise.resolve(output), context?.signal)
  return { html: body, ...(head && { head }) }
}

/**
 * `createSvelteNavigator` with `render` (server rendering, experimental): `mount` and `hydrate` as in
 * `mariner-fe/navigator/svelte`, and `render(props, context)` resolving to the component's HTML for `props` (Svelte's
 * `render` from `svelte/server`, awaited: its async mode's `await`s resolved) and its `<svelte:head>` as the `head`,
 * its `$props.id()`s prefixed `S-{context.id}` (the island's `id`), so two islands of the app on a page differ and
 * `hydrate` reads them back. It rejects with the app's first error, and on `context.signal`'s abort
 */
export const createSvelteNavigator = ((component: Component<AnyProps>, options?: SvelteNavigatorOptions) => {
  // Once, not an empty object in every render
  const own = options ?? {}
  const navigator: Navigator<AnyProps> = {
    ...(createBrowserNavigator(component, options) as Navigator<AnyProps>),
    render: (props, context) => renderApp(component, own, props, context),
  }
  return navigator
}) as typeof createBrowserNavigator
