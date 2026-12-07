// `mariner-fe/lighthouse/vue`: Lighthouse in Vue components. Imports vue and the core by its package name (kept
// external in the build, so the app's copy of the core, or the page's shared one, is the one used), nothing else.
// What a component does is attributed to its app: the name `createVueNavigator` provides for each mount
import {
  computed,
  type ComputedRef,
  getCurrentScope,
  hasInjectionContext,
  inject,
  onScopeDispose,
  shallowRef,
} from 'vue'
import {
  type EventMeta,
  forApp,
  type Lighthouse,
  type StateBeacon,
  type Stop,
  type UndeclaredEvent,
  type UndeclaredKey,
  type ValueOf,
} from 'mariner-fe/lighthouse'

/** What `createVueNavigator` provides the mount's app name as (`Symbol.for`: the same key in every copy) */
const APP = Symbol.for('mariner.app')

/** Lighthouse as the component's app: the name its Vue app provides (`createVueNavigator`), else the page's */
const attributed = (): Lighthouse => forApp(hasInjectionContext() ? inject<string | null>(APP, null) : null)

/**
 * The value of the beacon `key` as a read-only ref (`select`: what the component uses of it, computed again only for
 * another value): reading `.value` makes it a dependency of the component's render, a `computed`, a `watch`. Write
 * through the beacon's actions (`lighthouse(key).add(item)`), or its `set` for its owners. The subscription ends with
 * the component (or the effect scope it was called in)
 */
export function useLighthouse<K extends keyof MarinerState>(key: K): ComputedRef<ValueOf<StateBeacon<K>>>
export function useLighthouse<K extends keyof MarinerState, S>(
  key: K,
  select: (value: ValueOf<StateBeacon<K>>) => S,
): ComputedRef<S>
export function useLighthouse<T = unknown, K extends string = string>(key: UndeclaredKey<K>): ComputedRef<T>
export function useLighthouse<T = unknown, S = T, K extends string = string>(
  key: UndeclaredKey<K>,
  select: (value: T) => S,
): ComputedRef<S>
export function useLighthouse(key: string, select?: (value: unknown) => unknown): ComputedRef<unknown> {
  const beacon = attributed().lighthouse<unknown>(key)
  // A shallow ref: the value as the beacon holds it (never made reactive), set again for each change
  const value = shallowRef(beacon.peek())
  const stop = beacon.subscribe((next) => {
    value.value = next
  })
  if (getCurrentScope()) onScopeDispose(stop)
  return computed(() => (select ? select(value.value) : value.value))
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
