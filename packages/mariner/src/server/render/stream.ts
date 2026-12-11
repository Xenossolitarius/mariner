import {
  checkRenderInput,
  type RenderedApp,
  type RenderedRest,
  type RenderIslandsInput,
  type RenderIslandsResult,
} from './call'
import { describeError, streamedMarkup, within } from './page'

// Server rendering (experimental): a call's parts as they come, for a streamed page (step 6). The render service's and
// `sail dev`'s `renderIslandsStream`, and the render endpoint's NDJSON lines (`Accept: application/x-ndjson`): first
// the start part (what the page's head can load before any island renders), then one part per app of the call in the
// order they finish, then the end part. No imports of Node

/**
 * The first part, before any render: each app's stylesheets (its CSS file, linked) and its island's pinned module
 * (`<link rel="modulepreload">` of exactly the island's `src`), with the call's nonce, per app in first-island order;
 * nothing for an app that cannot render (unknown, no `ssr`, no server module) or that an earlier call of the page view
 * gave (the context lists it). A page writes it before `</head>`, or where its stream is when it comes late; the app
 * parts then leave their stylesheets out
 */
export type RenderStreamStart = { type: 'start'; head: string }

/**
 * An app's result as it finished: its islands, its head part (without its stylesheets: the start part has them), and
 * both as a page streamed in any order appends them
 */
export type RenderStreamApp = RenderedApp & {
  type: 'app'
  /** `<template data-mariner-result>` and `<mariner-swap>`: what a page streamed in any order appends (`streamedMarkup`) */
  markup: string
}

/**
 * A call in order (`inOrder`): a piece of an island's HTML after its first part (React's Suspense parts), after the
 * island's app part, as it comes; the island's last one `last: true`. Write it right after the island, in order
 */
export type RenderStreamRest = { type: 'rest' } & RenderedRest

/**
 * The last part: the next call's `context`, and the response's `Cache-Control` and cookies (for a buffered page). After
 * every island's rest
 */
export type RenderStreamEnd = { type: 'end' } & Pick<RenderIslandsResult, 'context' | 'cacheControl' | 'cookies'>

export type RenderStreamPart = RenderStreamStart | RenderStreamApp | RenderStreamRest | RenderStreamEnd

/**
 * Where a streamed call's render gives its parts: the start part's head once, then each app's part as it finishes, and
 * in order each island's rest after its app's part
 */
export type PartsHooks = {
  onStart: (head: string) => void
  onApp: (part: RenderedApp) => void
  onRest: (part: RenderedRest) => void
}

/**
 * `run` one turn of the event loop later (`setImmediate`; `setTimeout` where there is none, and in Next's edge runtime,
 * as `render/page-view.ts` does): once the task running now ended, so what it wrote to a socket went out (Node writes a
 * response's chunks when the task that wrote them is over)
 */
export const afterTurn: (run: () => void) => void =
  typeof setImmediate === 'function' && typeof (globalThis as { EdgeRuntime?: unknown }).EdgeRuntime !== 'string'
    ? (run) => setImmediate(run)
    : (run) => setTimeout(run, 0)

/** Resolves with `promise`, or with undefined once the tasks queued now ran (what is in now, and no more) */
const soon = <T>(promise: Promise<T>) =>
  Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 0))])

/**
 * An island's rest (`RenderResult.rest`) given piece by piece as it comes; past `signal`'s abort, only what the render
 * gives at once (React writes what it hands to the browser as it aborts), then no more. Resolves with the error that
 * ended it, in words (undefined: it ended)
 */
export const drainRest = async (
  rest: AsyncIterable<string>,
  signal: AbortSignal,
  give: (html: string) => void,
): Promise<string | undefined> => {
  const iterator = rest[Symbol.asyncIterator]()
  let ended = false
  try {
    for (;;) {
      const next = iterator.next()
      const result = signal.aborted ? await soon(next) : await within(signal, next).catch(() => soon(next))
      if (!result) return describeError(signal.reason)
      if (result.done) {
        ended = true
        return undefined
      }
      give(result.value)
    }
  } catch (error) {
    ended = true
    return describeError(error)
  } finally {
    // Stopped early: the render stops too
    if (!ended) void Promise.resolve(iterator.return?.()).catch(() => {})
  }
}

/** A call rendered with its parts given to `hooks` as they come; `signal`'s abort ends its renders */
export type PartsRender = (hooks: PartsHooks, signal: AbortSignal) => Promise<RenderIslandsResult>

/**
 * A streamed call's input: `checkRenderInput`'s, and every island with an `id` of its own (the streamed page's
 * `<mariner-island id stream>` its result goes into). Throws a `TypeError`
 */
export const checkStreamInput = (input: unknown): RenderIslandsInput => {
  const checked = checkRenderInput(input)
  const ids = new Set<string>()
  for (let i = 0; i < checked.islands.length; i++) {
    const id = checked.islands[i]!.id
    if (!id) {
      throw new TypeError(
        `islands[${i}].id: a streamed call needs each island's id (the page's <mariner-island id stream>)`,
      )
    }
    if (ids.has(id)) throw new TypeError(`islands[${i}].id: ${id} is given twice`)
    ids.add(id)
  }
  return checked
}

/**
 * The parts of a call as they come: the start part first (an app part given before it waits for it; a render that
 * never gave one: an empty head before the end part), each app's (`type: 'app'`, with its `markup`) as it finishes,
 * in order each island's rest after it (`type: 'rest'`), then the end part. Leaving early
 * (`return()`, a `for await` left) or `signal`'s abort cancels the renders still running; a call that fails (never for
 * what an app does) throws from `next()`
 */
export const streamParts = (render: PartsRender, signal?: AbortSignal): AsyncIterableIterator<RenderStreamPart> => {
  const controller = new AbortController()
  let closed = false
  const stop = () => {
    signal?.removeEventListener('abort', stop)
    if (!controller.signal.aborted) controller.abort(signal?.reason ?? new Error('the call was cancelled'))
  }
  if (signal?.aborted) stop()
  else signal?.addEventListener('abort', stop, { once: true })

  const queue: RenderStreamPart[] = []
  let failure: { error: unknown } | undefined
  let finished = false
  let wake: (() => void) | undefined
  const add = (part: RenderStreamPart) => {
    if (closed) return
    queue.push(part)
    wake?.()
  }
  // The start part first: the app parts given before it wait for it
  let early: RenderStreamPart[] | null = []
  const start = (head: string) => {
    if (!early) return
    const held = early
    early = null
    add({ type: 'start', head })
    for (const part of held) add(part)
  }
  const hooks: PartsHooks = {
    onStart: start,
    onApp: (part) => {
      const app: RenderStreamApp = {
        type: 'app',
        app: part.app,
        islands: part.islands,
        head: part.head,
        markup: streamedMarkup(part),
      }
      if (early) early.push(app)
      else add(app)
    },
    onRest: (part) => {
      const rest: RenderStreamRest = { type: 'rest', ...part }
      if (early) early.push(rest)
      else add(rest)
    },
  }
  render(hooks, controller.signal)
    .then(
      ({ context, cacheControl, cookies }) => {
        start('')
        add({ type: 'end', context, cacheControl, cookies })
      },
      (error: unknown) => {
        // The parts it gave still go out, after an empty start part
        if (early?.length) start('')
        failure = { error }
      },
    )
    .finally(() => {
      finished = true
      signal?.removeEventListener('abort', stop)
      wake?.()
    })
    .catch(() => {})

  return {
    async next(): Promise<IteratorResult<RenderStreamPart>> {
      for (;;) {
        if (queue.length > 0) return { done: false, value: queue.shift()! }
        if (closed) return { done: true, value: undefined }
        if (failure) {
          closed = true
          throw failure.error
        }
        if (finished) {
          closed = true
          return { done: true, value: undefined }
        }
        await new Promise<void>((resolve) => (wake = resolve))
        wake = undefined
      }
    },
    async return(): Promise<IteratorResult<RenderStreamPart>> {
      if (!closed) {
        closed = true
        queue.length = 0
        stop()
      }
      return { done: true, value: undefined }
    },
    [Symbol.asyncIterator]() {
      return this
    },
  }
}
