// `mariner-fe/lighthouse/vue`: Lighthouse in Vue components. Imports vue and the core by its package name (kept
// external in the build, so the app's copy of the core, or the page's shared one, is the one used), nothing else.
// What a component does is attributed to its app: the name `createVueNavigator` provides for each mount
import { customRef, getCurrentScope, hasInjectionContext, inject, onScopeDispose, type Ref } from 'vue'
import {
  type EventMeta,
  forApp,
  type Lighthouse,
  type Stop,
  type UndeclaredEvent,
  type UndeclaredKey,
} from 'mariner-fe/lighthouse'

/** What `createVueNavigator` provides the mount's app name as (`Symbol.for`: the same key in every copy) */
const APP = Symbol.for('mariner.app')

/** `useLighthouse`'s options: `init` gives the slice its first value when it has none, `owner` claims it */
export type UseLighthouseOptions<T> = { init?: () => T; owner?: true | string }

/** Lighthouse as the component's app: the name its Vue app provides (`createVueNavigator`), else the page's */
const attributed = (): Lighthouse => forApp(hasInjectionContext() ? inject<string | null>(APP, null) : null)

/**
 * The slice `key` as a writable ref: reading `.value` reads the slice (a dependency of the component's render, a
 * `computed`, a `watch`), assigning it sets the slice for the whole page. Shallow, as the slice: assign a new value,
 * never change the one it holds. The subscription ends with the component (or the effect scope it was called in)
 */
export function useLighthouse<K extends keyof MarinerState>(
  key: K,
  options: UseLighthouseOptions<MarinerState[K]> & { init: () => MarinerState[K] },
): Ref<MarinerState[K]>
export function useLighthouse<K extends keyof MarinerState>(
  key: K,
  options?: UseLighthouseOptions<MarinerState[K]>,
): Ref<MarinerState[K] | undefined>
export function useLighthouse<T = unknown, K extends string = string>(
  key: UndeclaredKey<K>,
  options: UseLighthouseOptions<T> & { init: () => T },
): Ref<T>
export function useLighthouse<T = unknown, K extends string = string>(
  key: UndeclaredKey<K>,
  options?: UseLighthouseOptions<T>,
): Ref<T | undefined>
export function useLighthouse(key: string, options: UseLighthouseOptions<unknown> = {}): Ref<unknown> {
  const owner = options.owner === undefined ? undefined : { owner: options.owner }
  const slice = attributed().lighthouse(key, options.init, owner)
  return customRef((track, trigger) => {
    let first = true
    const stop = slice.subscribe(() => {
      if (first) first = false
      else trigger()
    })
    if (getCurrentScope()) onScopeDispose(stop)
    return {
      get() {
        track()
        return slice.peek()
      },
      set: (value) => slice.set(value),
    }
  })
}

/**
 * Calls `listener` for each `emit(name, …)` on the page until the component (or the effect scope it was called in)
 * is gone. Returns the function that removes it sooner
 */
export function useLighthouseEvent<N extends keyof MarinerEvents>(
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): Stop
export function useLighthouseEvent<T = unknown, N extends string = string>(
  name: UndeclaredEvent<N>,
  listener: (payload: T, meta: EventMeta) => void,
): Stop
export function useLighthouseEvent(name: string, listener: (payload: unknown, meta: EventMeta) => void): Stop {
  const off = attributed().on(name, listener)
  if (getCurrentScope()) onScopeDispose(off)
  return off
}
