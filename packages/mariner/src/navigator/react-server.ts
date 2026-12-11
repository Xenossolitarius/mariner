// `mariner-fe/navigator/react/server` (server rendering, experimental): the React adapter with `render`. The same
// `createReactNavigator` as `mariner-fe/navigator/react`, so a server build of the app takes this entry in its
// place and the app's code does not change. Only this entry imports `react-dom/server`: the browser's never does
import type { JSXElementConstructor } from 'react'
import { renderToReadableStream } from 'react-dom/server'
import { createReactNavigator as createBrowserNavigator, type ReactNavigatorOptions } from './react'
import { appTree, type BoundaryProps } from './react-tree'
import { reactIdPrefix } from './target'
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
export type { ReactNavigatorOptions } from './react'
export type { IslandTagOptions } from './island-tag'

// An island inside a React app: the browser's component, whose server render is its fallback
export { MarinerIsland, type MarinerIslandProps } from './react'

/** A server render never commits: the boundary's callbacks never run */
const serverBoundary: BoundaryProps = { onMount() {}, onUpdate() {}, onError() {} }

/** The text of a stream of UTF-8 bytes */
const readText = async (stream: ReadableStream<Uint8Array>) => {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    text += decoder.decode(value, { stream: true })
  }
}

type Reader = ReadableStreamDefaultReader<Uint8Array>
type Read = ReadableStreamReadResult<Uint8Array>

/** What `Promise.race` gives when the read is not in yet */
const LATER = Symbol('later')
const NOW = Promise.resolve(LATER)

/**
 * What React wrote in one flush, read from `next` on: the chunks queued now and no more. React writes a flush within
 * one task (the first one while the first read asks for it, each later one in a task of its own), so a read that is
 * not in once the reads queued now are taken is the next flush's. `next`: the read still waiting, unless `done`
 */
const flushed = async (reader: Reader, decoder: TextDecoder, first: Promise<Read>) => {
  let result = await first
  let text = ''
  for (;;) {
    if (result.done) return { text: text + decoder.decode(), done: true as const }
    text += decoder.decode(result.value, { stream: true })
    // A queued chunk's read is fulfilled already: its reaction runs before NOW's
    const next = reader.read()
    const now = await Promise.race([next, NOW])
    if (now === LATER) return { text, done: false as const, next }
    result = now
  }
}

/** What React writes after the shell, a flush at a time; then the first error after the shell, if any */
async function* restOf(
  reader: Reader,
  decoder: TextDecoder,
  next: Promise<Read>,
  late: () => { error: unknown } | undefined,
) {
  let done = false
  try {
    let pending = next
    for (;;) {
      const part = await flushed(reader, decoder, pending)
      if (part.text) yield part.text
      if (part.done) break
      pending = part.next
    }
    done = true
  } finally {
    // Left early (the page gone): React stops
    if (!done) await reader.cancel().catch(() => {})
  }
  const error = late()
  if (error) throw error.error
}

/** The component's HTML for `props`: the tree the browser hydrates, everything it waits for resolved */
const renderApp = async (
  component: JSXElementConstructor<AnyProps>,
  options: ReactNavigatorOptions,
  props: AnyProps | undefined,
  context: RenderContext | undefined,
): Promise<RenderResult> => {
  // React reports an error inside a Suspense boundary and renders that part in the browser instead: here the
  // first error fails the render, so the page keeps its fallback and the whole app renders in the browser. In parts,
  // only until the shell is out: a later one is the rest's (React hands that part to the browser)
  let failed: { error: unknown } | undefined
  let late: { error: unknown } | undefined
  let shell = false
  const parts = context?.stream === true
  const stream = await renderToReadableStream(appTree(component, props ?? {}, options.name ?? null, serverBoundary), {
    identifierPrefix: reactIdPrefix(options.root?.identifierPrefix, context?.id),
    signal: context?.signal,
    ...(parts && context.nonce && { nonce: context.nonce }),
    onError: (error) => {
      if (shell) late ??= { error }
      else failed ??= { error }
    },
  })
  if (!parts) await stream.allReady
  if (failed) {
    await stream.cancel().catch(() => {})
    throw failed.error
  }
  if (!parts) return { html: await readText(stream) }
  shell = true
  // The shell: React's first flush. The rest as React writes it
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const first = await flushed(reader, decoder, reader.read())
  if (first.done) {
    // All in one flush: an error is the whole render's, as without parts
    if (late) throw late.error
    return { html: first.text }
  }
  return { html: first.text, rest: restOf(reader, decoder, first.next, () => late) }
}

/**
 * `createReactNavigator` with `render` (server rendering, experimental): `mount` and `hydrate` as in
 * `mariner-fe/navigator/react`, and `render(props, context)` resolving to the component's HTML for `props`
 * (`renderToReadableStream`, read once everything it waits for is in: Suspense resolved), with the root
 * options' `identifierPrefix` and `context.id` (the island's `id`), so `useId` gives what `hydrate` gives on that
 * island. It rejects with the app's first error,
 * one inside a Suspense boundary too, and on `context.signal`'s abort.
 *
 * With `context.stream` (a page written in order) it resolves once the shell is ready, its Suspense boundaries still
 * waiting showing their fallbacks, with `rest`: each part React writes after it (the boundary's HTML, hidden, and
 * React's inline script putting it in place, with `context.nonce`), as it comes. An error before the shell rejects as
 * above; a later one is React's to handle (that part renders in the browser) and `rest` throws it at its end
 *
 * On the server the app's `mariner-fe/lighthouse` and `mariner-fe/helm` are still the process's one runtime
 * (every request shares it) until a later step gives each request its own graph: a render should not depend on
 * beacons or the route yet
 */
export const createReactNavigator = ((component: JSXElementConstructor<AnyProps>, options?: ReactNavigatorOptions) => {
  // Once, not an empty object in every render
  const own = options ?? {}
  const navigator: Navigator<AnyProps> = {
    ...(createBrowserNavigator(component, options) as Navigator<AnyProps>),
    render: (props, context) => renderApp(component, own, props, context),
  }
  return navigator
}) as typeof createBrowserNavigator
